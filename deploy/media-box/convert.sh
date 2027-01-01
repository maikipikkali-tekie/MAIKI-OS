#!/bin/sh
# The film converter on the media server: checks every file in the library, sets aside anything unsafe, and makes every
# film play in browsers and on room TVs, with sound. Runs in its own container (docker-compose.yml, service
# "converter"), one film at a time at the lowest priority, with no network.
#
# 1. The check (every file, before anyone can see it). A file that fails is moved to library/.quarantine/<same path>
#    (never deleted) and listed as flagged, with the reason:
#    - programs, scripts, shortcuts and archives (.exe .scr .bat .lnk .js .ps1 .apk .zip .rar .7z …), the usual
#      passengers of downloaded films, also as "Film.mp4.exe";
#    - a "video" whose first bytes are something else (a Windows or Linux program, an archive, a web page, a PDF, a
#      script), whatever its name says;
#    - a video that ffprobe cannot open, or that has no picture.
#    The media server lists a file to the app only after it has passed (library/.convert/checked), so nothing unchecked
#    or flagged reaches the library, a channel or a TV programme.
# 2. The conversion. MKV (no browser plays it), DTS or Dolby sound (AC-3, E-AC-3: plays silently), x265 10-bit (many TVs
#    and browsers cannot decode it) and MP4s with the index at the end (slow to start and to seek) become an MP4 with
#    - the picture copied when it is already H.264 8-bit (quick: minutes a film), otherwise H.264 (CRF 21, at most
#      1920 wide; slow on a small box: about the film's length or longer);
#    - the first sound track copied when it is AAC, otherwise AAC stereo 192 kb/s;
#    - only the picture and the sound: attachments, subtitles and anything else carried in the file are left out;
#    - the index at the front (+faststart), and a "maiki-ready" mark so it is never done twice.
#    It replaces the film in its folder (same name, .mp4), so "Scan the folder" finds it, and a film already listed as
#    an MP4 keeps its channels and programmes. The original moves to library/.originals (KEEP_ORIGINALS=yes, the
#    default) or is deleted (KEEP_ORIGINALS=no), only after the new file has opened and its length matches.
#
# Files still being copied (changed in the last 2 minutes) are left for the next pass, and a conversion waits while the
# disk lacks room for one more copy plus the reserve. A film whose conversion fails is listed in library/.convert/failed
# and not tried again until its size changes. What it is doing, with the percentage and the time taken, is in
# library/.convert/status.json, which the portal shows (TV & media > Library).
#
# 3. Thumbnails. Every ready film, and every video uploaded in the portal, gets one small picture (480 px JPEG), taken
#    about a tenth of the way in: library/.thumbs/<same path>.jpg and uploads/.thumbs/<property>/<file>.jpg. The
#    media server sends them (signed links), so the portal, the guest app and the TVs show pictures at once instead of
#    each browser cutting its own out of the video.
#
# 4. Films shared between properties. The same film copied into two properties' folders is kept on the disk once: at
#    the end of each pass, ready films of the same size are compared byte for byte (cmp), and a true copy becomes a hard
#    link to the first one (so are their pictures). Both properties still list and play it under their own name;
#    deleting it in one property removes only that name, and the film stays for the other. A file changed in the last
#    10 minutes is left alone, and the swap is atomic (a film playing keeps playing). The films and the space saved
#    are in status.json ("shared").
#
# By hand: docker compose run --rm converter once   (one pass, then stops)
#          docker logs -f media-box-converter-1       (what it is doing)
set -u
LIB=${LIBRARY_DIR:-/srv/maiki/library}
ORIG="$LIB/.originals"     # hidden: the store and the app skip names starting with "."
QUAR="$LIB/.quarantine"
THUMBS="$LIB/.thumbs"      # one picture a film, made here (see thumbs below)
UPLOADS=${UPLOADS_DIR:-/srv/maiki/uploads}
STATE="$LIB/.convert"
EVERY_MIN=${CONVERT_EVERY_MIN:-10}
RESERVE_MB=${MAIKI_DISK_RESERVE_MB:-2048}
KEEP=${KEEP_ORIGINALS:-yes}
MARK=maiki-ready
mkdir -p "$STATE" "$ORIG" "$QUAR" "$THUMBS"
touch "$STATE/failed" "$STATE/checked" "$STATE/flagged" "$STATE/history" "$STATE/files"
TAB=$(printf '\t')

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }
now() { date +%s; }
iso() { date -u -d "@$1" '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date -u '+%Y-%m-%dT%H:%M:%SZ'; }
first() { ffprobe -v error -select_streams "$2" -show_entries "$3" -of default=nw=1:nk=1 "$1" 2>/dev/null | head -n 1; }
mark() { ffprobe -v error -show_entries format_tags=comment -of default=nw=1:nk=1 "$1" 2>/dev/null | head -n 1; }
secs() { ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$1" 2>/dev/null | head -n 1 | cut -d. -f1; }
free_mb() { df -Pm "$LIB" | awk 'NR==2 { print $4 }'; }
rel_of() { printf '%s' "${1#"$LIB"/}"; }
js() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\000-\037'; }
lower() { printf '%s' "$1" | tr 'A-Z' 'a-z'; }

# ------------------------------------------------------------------ the check
# What the first bytes say a file really is (hex of the first 16 bytes).
kind_of() {
  h=$(head -c 16 "$1" | od -An -tx1 | tr -d ' \n')
  case $h in
    ????????66747970*|????????6d6f6f76*|????????6d646174*|????????66726565*|????????77696465*|????????736b6970*) echo mp4 ;;
    1a45dfa3*) echo mkv ;;
    52494646????????41564920*) echo avi ;;
    52494646????????57454250*) echo webp ;;
    ffd8ff*) echo jpeg ;;
    89504e47*) echo png ;;
    4d5a*) echo "a Windows program" ;;
    7f454c46*) echo "a Linux program" ;;
    504b0304*|52617221*|377abcaf*|1f8b*) echo "an archive" ;;
    25504446*) echo "a PDF" ;;
    2321*) echo "a script" ;;
    3c*|efbbbf3c*) echo "a web page or text" ;;
    *) echo unknown ;;
  esac
}
DANGER="exe scr bat cmd com msi msp pif cpl lnk url js jse vbs vbe wsf wsh hta ps1 psm1 jar apk app dmg sh bash run bin dll sys reg iso img zip rar 7z gz tgz tar cab"
is_danger() { e=$(lower "${1##*.}"); for d in $DANGER; do [ "$e" = "$d" ] && return 0; done; return 1; }
is_media() { case $(lower "${1##*.}") in mp4|m4v|mkv|mov|avi|webm) return 0 ;; *) return 1 ;; esac; }
is_picture() { case $(lower "${1##*.}") in jpg|jpeg|png|webp) return 0 ;; *) return 1 ;; esac; }

flag() { # flag <file> <reason>: set it aside, never deleted
  r=$(rel_of "$1"); mkdir -p "$QUAR/$(dirname "$r")"
  mv "$1" "$QUAR/$r" 2>/dev/null || mv "$1" "$QUAR/$r.$(now)"
  printf '%s\t%s\t%s\n' "$(iso "$(now)")" "$2" "$r" >> "$STATE/flagged"
  log "FLAGGED and set aside ($2): $r"
}
checked() { grep -qxF "$(stat -c %s "$1" 2>/dev/null)$TAB$(rel_of "$1")" "$STATE/checked"; }
pass_check() { printf '%s\t%s\n' "$(stat -c %s "$1")" "$(rel_of "$1")" >> "$STATE/checked"; }

# check <file>: 0 safe (listed from now on), 1 flagged
check() {
  f=$1
  if is_danger "$f"; then flag "$f" "a program, script, shortcut or archive, not a film"; return 1; fi
  is_media "$f" || is_picture "$f" || return 0   # subtitles, posters' notes …: never listed, left as they are
  checked "$f" && return 0
  k=$(kind_of "$f"); e=$(lower "${f##*.}")
  case "$e:$k" in
    mp4:mp4|m4v:mp4|mov:mp4|mkv:mkv|webm:mkv|avi:avi|jpg:jpeg|jpeg:jpeg|png:png|webp:webp) ;;
    *) flag "$f" "named .$e but it is really $( [ "$k" = unknown ] && echo "not a video" || echo "$k")"; return 1 ;;
  esac
  if is_media "$f"; then
    if [ -z "$(first "$f" V:0 stream=codec_name)" ]; then flag "$f" "damaged or unreadable: no picture found"; return 1; fi
    n=$(ffprobe -v error -show_entries stream=codec_type -of csv=p=0 "$f" 2>/dev/null | grep -c attachment)
    [ "$n" -gt 0 ] && log "note: $n attached file(s) inside, left out when converted: $(rel_of "$f")"
  fi
  pass_check "$f"
  return 0
}

# ------------------------------------------------------------------ the status the portal shows
STARTED=0; CUR=""; CUR_HOW=""; CUR_LEN=0; CUR_DONE=0; CUR_SPEED=""; STATE_NOW=idle; PASS_AT=0; SHARED_FILMS=0; SHARED_BYTES=0
write_status() {
  out="$STATE/status.json.tmp"
  {
    printf '{"version":1,"updatedAt":"%s","state":"%s","keepOriginals":%s,' "$(iso "$(now)")" "$STATE_NOW" "$([ "$KEEP" = no ] && echo false || echo true)"
    printf '"passAt":"%s","everyMin":%s,"shared":{"films":%s,"savedBytes":%s},' "$(iso "$PASS_AT")" "$EVERY_MIN" "$SHARED_FILMS" "$SHARED_BYTES"
    if [ -n "$CUR" ]; then
      el=$(( $(now) - STARTED )); pct=0; eta=null
      [ "$CUR_LEN" -gt 0 ] && pct=$(( CUR_DONE * 100 / CUR_LEN ))
      [ "$pct" -gt 100 ] && pct=100
      [ "$CUR_DONE" -gt 0 ] && [ "$CUR_LEN" -gt "$CUR_DONE" ] && eta=$(( el * (CUR_LEN - CUR_DONE) / CUR_DONE ))
      printf '"current":{"file":"%s","how":"%s","startedAt":"%s","elapsedS":%s,"lengthS":%s,"doneS":%s,"pct":%s,"etaS":%s,"speed":"%s"},' \
        "$(js "$CUR")" "$(js "$CUR_HOW")" "$(iso "$STARTED")" "$el" "$CUR_LEN" "$CUR_DONE" "$pct" "$eta" "$(js "$CUR_SPEED")"
    else printf '"current":null,'; fi
    printf '"files":['; sep=""
    while IFS="$TAB" read -r st r; do printf '%s{"file":"%s","state":"%s"}' "$sep" "$(js "$r")" "$st"; sep=","; done < "$STATE/files"
    printf '],"recent":['; sep=""
    tail -n 40 "$STATE/history" | while IFS="$TAB" read -r at took len how r; do printf '%s{"at":"%s","tookS":%s,"lengthS":%s,"how":"%s","file":"%s"}' "$sep" "$at" "$took" "${len:-0}" "$(js "$how")" "$(js "$r")"; sep=","; done
    printf '],"flagged":['; sep=""
    tail -n 100 "$STATE/flagged" | while IFS="$TAB" read -r at why r; do printf '%s{"at":"%s","reason":"%s","file":"%s"}' "$sep" "$at" "$(js "$why")" "$(js "$r")"; sep=","; done
    printf ']}\n'
  } > "$out" && mv "$out" "$STATE/status.json"
}
set_state() { # set_state <file> <state>: its line in the list the portal shows
  r=$(rel_of "$1")
  awk -F "$TAB" -v r="$r" -v s="$2" 'BEGIN { OFS = FS } $2 == r { $1 = s } { print }' "$STATE/files" > "$STATE/files.tmp" && mv "$STATE/files.tmp" "$STATE/files"
}

# ------------------------------------------------------------------ the conversion
# convert_one <file>: 0 converted or nothing to do, 1 failed, 2 skipped for now
convert_one() {
  f=$1
  size=$(stat -c %s "$f" 2>/dev/null) || return 2
  grep -qxF "$size $f" "$STATE/failed" && return 1
  [ "$(mark "$f")" = "$MARK" ] && return 0
  vcodec=$(first "$f" V:0 stream=codec_name); pix=$(first "$f" V:0 stream=pix_fmt)
  acodec=$(first "$f" a:0 stream=codec_name)
  need=$(( size / 1048576 + RESERVE_MB ))
  if [ "$(free_mb)" -lt "$need" ]; then log "waiting for room ($need MB needed): $f"; set_state "$f" room; return 2; fi

  if [ "$vcodec" = h264 ] && [ "$pix" = yuv420p ]; then vargs="-c:v copy"; how="picture copied"
  else vargs="-c:v libx264 -preset veryfast -crf 21 -pix_fmt yuv420p -vf scale=w='min(1920,iw)':h=-2 -threads 2"; how="picture $vcodec $pix to H.264"; fi
  if [ -z "$acodec" ]; then aargs="-an"; how="$how, no sound track"
  elif [ "$acodec" = aac ]; then aargs="-map 0:a:0 -c:a copy"; how="$how, sound copied"
  else aargs="-map 0:a:0 -c:a aac -b:a 192k -ac 2"; how="$how, sound $acodec to AAC"; fi

  dir=$(dirname "$f"); base=$(basename "$f"); stem=${base%.*}
  dest="$dir/$stem.mp4"
  if [ "$dest" != "$f" ] && [ -e "$dest" ]; then log "skipped: $dest is already there"; echo "$size $f" >> "$STATE/failed"; return 1; fi
  tmp="$dir/.maiki-convert-$$.mp4"
  log "converting ($how): $f"
  CUR=$(rel_of "$f"); CUR_HOW=$how; CUR_LEN=$(secs "$f"); CUR_LEN=${CUR_LEN:-0}; CUR_DONE=0; CUR_SPEED=""; STARTED=$(now); STATE_NOW=converting
  set_state "$f" converting
  rm -f "$STATE/progress"
  # shellcheck disable=SC2086 # vargs and aargs are lists of words on purpose
  nice -n 19 ffmpeg -nostdin -hide_banner -loglevel error -y -i "$f" -map 0:V:0 $vargs $aargs -sn -dn \
    -map_metadata -1 -map_chapters -1 -metadata comment="$MARK" -movflags +faststart \
    -progress "$STATE/progress" -stats_period 5 -f mp4 "$tmp" &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    us=$(grep '^out_time_us=' "$STATE/progress" 2>/dev/null | tail -n 1 | cut -d= -f2)
    case $us in ''|*[!0-9]*) ;; *) CUR_DONE=$(( us / 1000000 )) ;; esac
    CUR_SPEED=$(grep '^speed=' "$STATE/progress" 2>/dev/null | tail -n 1 | cut -d= -f2 | tr -d ' ')
    write_status
    ticks=$(( ${ticks:-0} + 1 )); [ $(( ticks % 36 )) -eq 0 ] && check_new   # every 3 minutes
    sleep 5
  done
  wait "$pid"; rc=$?
  took=$(( $(now) - STARTED )); CUR=""; STATE_NOW=working; rm -f "$STATE/progress"
  if [ "$rc" -ne 0 ] && [ "$(free_mb)" -lt $(( RESERVE_MB + 1024 )) ]; then
    # the disk filled up (other files were copied in meanwhile): not the film's fault, so it is tried again once there is room
    log "stopped: the disk is full; tried again when there is room: $f"; rm -f "$tmp"; set_state "$f" room; return 2
  fi
  if [ "$rc" -ne 0 ]; then
    log "failed: $f"; rm -f "$tmp"; echo "$size $f" >> "$STATE/failed"; set_state "$f" failed; return 1
  fi
  a=$(secs "$f"); b=$(secs "$tmp")
  if [ -z "$b" ] || [ "$b" -le 0 ] || { [ -n "$a" ] && [ $(( a - b )) -gt 5 ]; }; then
    log "failed: the new file is ${b:-?} s long, the film ${a:-?} s: $f"; rm -f "$tmp"; echo "$size $f" >> "$STATE/failed"; set_state "$f" failed; return 1
  fi
  old=$(rel_of "$f")
  if [ "$KEEP" = no ]; then rm -f "$f"
  else mkdir -p "$ORIG/$(dirname "$old")"; mv "$f" "$ORIG/$old"; fi
  mv "$tmp" "$dest"
  pass_check "$dest"
  new=$(rel_of "$dest")
  awk -F "$TAB" -v o="$old" -v n="$new" 'BEGIN { OFS = FS } $2 == o { $1 = "ready"; $2 = n } { print }' "$STATE/files" > "$STATE/files.tmp" && mv "$STATE/files.tmp" "$STATE/files"
  printf '%s\t%s\t%s\t%s\t%s\n' "$(iso "$(now)")" "$took" "$b" "$how" "$new" >> "$STATE/history"
  tail -n 200 "$STATE/history" > "$STATE/history.tmp" && mv "$STATE/history.tmp" "$STATE/history"
  log "ready in ${took} s: $dest ($b s)"
  return 0
}

# list_file <file>: after its check, put a film in the list the portal shows
list_file() {
  is_media "$1" || return 0
  if [ "$(mark "$1")" = "$MARK" ]; then st=ready
  elif grep -qxF "$(stat -c %s "$1") $1" "$STATE/failed"; then st=failed
  else st=waiting; fi
  printf '%s\t%s\n' "$st" "$(rel_of "$1")" >> "$STATE/files"
}
# check_new: files copied in since the pass began are checked (and so listed) at once; converted on the next pass
check_new() {
  find "$LIB" -mindepth 1 -name '.*' -prune -o -type f -mmin +2 -print 2>/dev/null | while IFS= read -r f; do
    if is_danger "$f"; then flag "$f" "a program, script, shortcut or archive, not a film"; continue; fi
    { is_media "$f" || is_picture "$f"; } || continue
    checked "$f" && continue
    check "$f" && list_file "$f"
  done
}

# thumb_one <film> <picture>: one small still (480 px wide, JPEG) of a ready film, taken about a tenth of the way in
# (the "thumbnail" filter picks the most typical of 60 frames there, so it is not a black frame between scenes). Made
# again only when the film is newer than its picture. A film that gives no picture keeps none: the portal falls back.
thumb_one() {
  f=$1; t=$2
  [ -s "$t" ] && [ "$t" -nt "$f" ] && return 0
  len=$(secs "$f"); len=${len:-0}; at=$(( len / 10 ))
  [ "$at" -lt 5 ] && at=5; [ "$len" -gt 0 ] && [ "$at" -ge "$len" ] && at=$(( len / 2 ))
  mkdir -p "$(dirname "$t")" || return 1
  if nice -n 19 ffmpeg -nostdin -hide_banner -loglevel error -y -ss "$at" -i "$f" -map 0:V:0 -an -sn -dn \
       -vf "thumbnail=60,scale=480:-2" -frames:v 1 -q:v 5 -c:v mjpeg -f mjpeg "$t.part" 2>/dev/null && [ -s "$t.part" ]; then
    mv -f "$t.part" "$t"
  else rm -f "$t.part"; return 1; fi
}
# thumbs: a picture for every ready film (library/.thumbs/<same path>.jpg) and every uploaded video
# (uploads/.thumbs/<property>/<file>.jpg); the media server sends them to the portal, the guest app and the TVs
thumbs() {
  grep "^ready$TAB" "$STATE/files" | cut -f2- | while IFS= read -r r; do [ -f "$LIB/$r" ] && thumb_one "$LIB/$r" "$THUMBS/$r.jpg"; done
  [ -d "$UPLOADS" ] || return 0
  find "$UPLOADS" -mindepth 2 -maxdepth 2 -path "$UPLOADS/.*" -prune -o -type f \( -name '*.mp4' -o -name '*.webm' -o -name '*.mov' -o -name '*.m4v' \) -print 2>/dev/null |
    while IFS= read -r f; do thumb_one "$f" "$UPLOADS/.thumbs/${f#"$UPLOADS"/}.jpg"; done
}

# dedupe: a film that is a byte-for-byte copy of another ready film becomes a hard link to it (see 4. above)
share_one() { # share_one <keep> <copy>: <copy> becomes another name for <keep>, atomically
  k=$1; c=$2; tmp="$(dirname "$c")/.maiki-link-$(basename "$c")"
  ln "$k" "$tmp" 2>/dev/null && mv -f "$tmp" "$c" || { rm -f "$tmp"; return 1; }
}
dedupe() {
  grep "^ready$TAB" "$STATE/files" | cut -f2- | while IFS= read -r r; do
    [ -f "$LIB/$r" ] && printf '%s\t%s\t%s\n' "$(stat -c %s "$LIB/$r")" "$(stat -c %i "$LIB/$r")" "$r"
  done | sort -n -k1,1 -s > "$STATE/sizes"
  last=""; : > "$STATE/keep"
  while IFS="$TAB" read -r size ino r; do
    [ "$size" = "$last" ] || { : > "$STATE/keep"; last=$size; }
    c="$LIB/$r"; done_one=""
    while IFS="$TAB" read -r kino kr; do
      [ -n "$done_one" ] && break
      [ "$kino" = "$ino" ] && { done_one=same; break; }
      k="$LIB/$kr"
      [ -n "$(find "$c" "$k" -mmin -10 2>/dev/null)" ] && continue
      if cmp -s "$k" "$c" && share_one "$k" "$c"; then
        log "shared: $r is the same film as $kr, kept once ($(( size / 1048576 )) MB saved)"
        [ -f "$THUMBS/$kr.jpg" ] && mkdir -p "$(dirname "$THUMBS/$r.jpg")" && share_one "$THUMBS/$kr.jpg" "$THUMBS/$r.jpg"
        done_one=linked
      fi
    done < "$STATE/keep"
    [ -z "$done_one" ] && printf '%s\t%s\n' "$ino" "$r" >> "$STATE/keep"
  done < "$STATE/sizes"
  # what is shared now: every extra name of a film in the library is a film's worth of disk saved
  set -- $(grep "^ready$TAB" "$STATE/files" | cut -f2- | while IFS= read -r r; do [ -f "$LIB/$r" ] && stat -c '%i %s' "$LIB/$r"; done |
    sort | awk '{ n[$1]++; s[$1] = $2 } END { f = 0; b = 0; for (i in n) if (n[i] > 1) { f += n[i]; b += s[i] * (n[i] - 1) } print f, b }')
  SHARED_FILMS=${1:-0}; SHARED_BYTES=${2:-0}
}

pass() {
  PASS_AT=$(now); STATE_NOW=checking
  find "$LIB" -mindepth 1 -name '.*' -prune -o -type f -mmin +2 -print > "$STATE/list" 2>/dev/null
  : > "$STATE/files"
  while IFS= read -r f; do check "$f" && list_file "$f"; done < "$STATE/list"
  STATE_NOW=working; write_status
  thumbs
  grep "^waiting$TAB" "$STATE/files" | cut -f2- > "$STATE/todo"
  while IFS= read -r r; do
    [ -f "$LIB/$r" ] && convert_one "$LIB/$r"
    # the new MP4 gets its picture straight away, not at the end of a long pass
    d="$LIB/${r%.*}.mp4"; [ -f "$d" ] && [ "$(mark "$d")" = "$MARK" ] && thumb_one "$d" "$THUMBS/$(rel_of "$d").jpg"
    check_new; write_status
  done < "$STATE/todo"
  thumbs
  dedupe
  STATE_NOW=idle; write_status
}

# leftovers from a pass that was stopped half way
find "$LIB" \( -path "$ORIG" -o -path "$QUAR" \) -prune -o -type f \( -name '.maiki-convert-*.mp4' -o -name '.maiki-link-*' \) -exec rm -f {} + 2>/dev/null
rm -f "$STATE/progress"
if [ "${1:-}" = once ]; then pass; exit 0; fi
log "film converter started: every $EVERY_MIN min, originals ${KEEP}"
while :; do pass; sleep $(( EVERY_MIN * 60 )); done
