#!/bin/sh
# The film converter on the media server: makes every film in the library play in browsers and on room TVs, with sound.
# Runs in its own container (docker-compose.yml, service "converter"), one film at a time at the lowest priority.
#
# Why: films copied onto the box are often MKV (no browser plays it), have DTS or Dolby (AC-3, E-AC-3) sound (no
# browser plays it: the picture moves, but silently), are x265 10-bit (many TVs and browsers cannot decode it), or keep
# the MP4 index at the end (slow to start and to seek). Each film becomes an MP4 with
#   - the picture copied as it is when it is already H.264 8-bit (quick: a few minutes a film), otherwise H.264
#     (CRF 21, at most 1920 wide; slow on a small box, about the film's own length or longer);
#   - the first sound track copied when it is AAC, otherwise AAC stereo 192 kb/s;
#   - the index at the front (+faststart), and a "maiki-ready" mark so it is never done twice.
# Subtitle tracks are not carried over (the players do not show them yet); they stay in the original.
#
# Files are left alone while they are still being copied (changed in the last 2 minutes), and when the disk lacks room
# for one more copy plus the reserve. The new MP4 replaces the film in its folder (same name, .mp4), so "Scan the
# folder" in the portal finds it; a film already listed as an MP4 keeps its channels and programmes. The original is
# moved to /srv/maiki/library/.originals/<same path> (KEEP_ORIGINALS=yes, the default), or deleted (KEEP_ORIGINALS=no) only
# after the new file has been opened and its length matches. A film that fails is listed in
# /srv/maiki/library/.convert/failed and not tried again until its size changes.
#
# By hand: docker compose run --rm converter once   (one pass, then stops)
#          docker compose logs -f converter          (what it is doing)
set -u
LIB=${LIBRARY_DIR:-/srv/maiki/library}
ORIG="$LIB/.originals"   # hidden: the scan and the store skip names starting with "."
STATE="$LIB/.convert"
EVERY_MIN=${CONVERT_EVERY_MIN:-10}
RESERVE_MB=${MAIKI_DISK_RESERVE_MB:-2048}
KEEP=${KEEP_ORIGINALS:-yes}
MARK=maiki-ready
mkdir -p "$STATE" "$ORIG"
touch "$STATE/failed"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }
first() { ffprobe -v error -select_streams "$2" -show_entries "$3" -of default=nw=1:nk=1 "$1" 2>/dev/null | head -n 1; }
mark() { ffprobe -v error -show_entries format_tags=comment -of default=nw=1:nk=1 "$1" 2>/dev/null | head -n 1; }
secs() { ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$1" 2>/dev/null | head -n 1 | cut -d. -f1; }
free_mb() { df -Pm "$LIB" | awk 'NR==2 { print $4 }'; }

# convert_one <file>: 0 converted or nothing to do, 1 failed, 2 skipped for now
convert_one() {
  f=$1
  size=$(stat -c %s "$f" 2>/dev/null) || return 2
  grep -qxF "$size $f" "$STATE/failed" && return 2
  [ "$(mark "$f")" = "$MARK" ] && return 0
  vcodec=$(first "$f" V:0 stream=codec_name); pix=$(first "$f" V:0 stream=pix_fmt)
  acodec=$(first "$f" a:0 stream=codec_name)
  if [ -z "$vcodec" ]; then log "not a film (no picture): $f"; echo "$size $f" >> "$STATE/failed"; return 1; fi
  need=$(( size / 1048576 + RESERVE_MB ))
  if [ "$(free_mb)" -lt "$need" ]; then log "waiting for room ($need MB needed): $f"; return 2; fi

  if [ "$vcodec" = h264 ] && [ "$pix" = yuv420p ]; then vargs="-c:v copy"; how="picture copied"
  else vargs="-c:v libx264 -preset veryfast -crf 21 -pix_fmt yuv420p -vf scale=w='min(1920,iw)':h=-2 -threads 2"; how="picture $vcodec/$pix to H.264"; fi
  if [ -z "$acodec" ]; then aargs="-an"; how="$how, no sound track"
  elif [ "$acodec" = aac ]; then aargs="-map 0:a:0 -c:a copy"; how="$how, sound copied"
  else aargs="-map 0:a:0 -c:a aac -b:a 192k -ac 2"; how="$how, sound $acodec to AAC"; fi

  dir=$(dirname "$f"); base=$(basename "$f"); stem=${base%.*}
  dest="$dir/$stem.mp4"
  if [ "$dest" != "$f" ] && [ -e "$dest" ]; then log "skipped: $dest is already there"; echo "$size $f" >> "$STATE/failed"; return 1; fi
  tmp="$dir/.maiki-convert-$$.mp4"
  log "converting ($how): $f"
  echo "$f" > "$STATE/now"
  # shellcheck disable=SC2086 # vargs and aargs are lists of words on purpose
  if ! nice -n 19 ffmpeg -nostdin -hide_banner -loglevel error -y -i "$f" -map 0:V:0 $vargs $aargs -sn -dn \
      -map_metadata -1 -map_chapters -1 -metadata comment="$MARK" -movflags +faststart -f mp4 "$tmp"; then
    log "failed: $f"; rm -f "$tmp" "$STATE/now"; echo "$size $f" >> "$STATE/failed"; return 1
  fi
  rm -f "$STATE/now"
  a=$(secs "$f"); b=$(secs "$tmp")
  if [ -z "$b" ] || [ "$b" -le 0 ] || { [ -n "$a" ] && [ $(( a - b )) -gt 5 ]; }; then
    log "failed: the new file is ${b:-?} s long, the film ${a:-?} s: $f"; rm -f "$tmp"; echo "$size $f" >> "$STATE/failed"; return 1
  fi
  if [ "$KEEP" = no ]; then rm -f "$f"
  else rel=${f#"$LIB"/}; mkdir -p "$ORIG/$(dirname "$rel")"; mv "$f" "$ORIG/$rel"; fi
  mv "$tmp" "$dest"
  log "ready: $dest ($b s)"
  return 0
}

pass() {
  find "$LIB" -mindepth 1 -name '.*' -prune -o -type f -mmin +2 \( -iname '*.mp4' -o -iname '*.m4v' -o -iname '*.mkv' -o -iname '*.mov' -o -iname '*.avi' \) -print > "$STATE/list" 2>/dev/null
  failed_n=0
  while IFS= read -r f; do
    convert_one "$f"
    [ $? -eq 1 ] && failed_n=$((failed_n + 1))
  done < "$STATE/list"
  echo "$(date '+%Y-%m-%d %H:%M:%S') checked $(wc -l < "$STATE/list") file(s), $failed_n failed" > "$STATE/last-pass"
}

# leftovers from a pass that was stopped half way
find "$LIB" -path "$ORIG" -prune -o -type f -name '.maiki-convert-*.mp4' -exec rm -f {} + 2>/dev/null
rm -f "$STATE/now"
if [ "${1:-}" = once ]; then pass; exit 0; fi
log "film converter started: every $EVERY_MIN min, originals ${KEEP}"
while :; do pass; sleep $(( EVERY_MIN * 60 )); done
