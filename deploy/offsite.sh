# Off-site copies and the backup status file. Sourced by backup.sh and drill.sh (not run on its own).
#
# Each good backup is encrypted with age to a PUBLIC key (the private key never sits on the server) and uploaded with
# rclone to object storage at another company: daily/ always, weekly/ on Sundays, monthly/ on the 1st. Each folder
# keeps 7, 4 and 3 copies. Tests replace the tools and the date: AGE, RCLONE, MAIKI_TODAY (YYYY-MM-DD), MAIKI_NOW.

AGE=${AGE:-age}
RCLONE=${RCLONE:-rclone}
KEEP_DAILY=${KEEP_DAILY:-7} KEEP_WEEKLY=${KEEP_WEEKLY:-4} KEEP_MONTHLY=${KEEP_MONTHLY:-3}

now_iso() { if [ -n "${MAIKI_NOW:-}" ]; then echo "$MAIKI_NOW"; else date -u +%Y-%m-%dT%H:%M:%SZ; fi; }
today() { echo "${MAIKI_TODAY:-$(date +%F)}"; }

# Is there room on DIR's disk for a backup that needs NEED_KB, keeping RESERVE_KB free for the database?
#   space_problem DIR NEED_KB RESERVE_KB   prints why not and returns 0; returns 1 when there is room.
# A backup that fills the disk stops PostgreSQL (the test VM, 2026-12-30), so the check comes before anything is written.
# Tests set MAIKI_FREE_KB instead of asking df.
space_problem() {
  local avail
  avail=${MAIKI_FREE_KB:-$(df -Pk "$1" 2>/dev/null | awk 'NR==2 {print $4}')}
  [ -n "$avail" ] || return 1
  if [ $(( avail - $2 )) -lt "$3" ]; then
    echo "not enough free space for a backup: it needs $(( $2 / 1024 )) MB and $(( $3 / 1024 )) MB must stay free for the database, but only $(( avail / 1024 )) MB is free"
    return 0
  fi
  return 1
}

# One setting from deploy/.env.production (only the line asked for: the file also holds secrets).
env_value() {
  local v
  v=$(grep -E "^$1=" "${ENV_FILE:-.env.production}" 2>/dev/null | tail -n 1 | cut -d= -f2-) || true
  v=${v%\"}; v=${v#\"}; v=${v%\'}; v=${v#\'}
  printf '%s' "$v"
}

# Which folders today's copy goes to.
offsite_folders() {
  local d dow dom
  d=$(today)
  dow=$(date -d "$d" +%u) dom=$(date -d "$d" +%d)
  printf 'daily'
  [ "$dow" = 7 ] && printf ' weekly'
  [ "$dom" = 01 ] && printf ' monthly'
  echo
}

keep_for() { case "$1" in daily) echo "$KEEP_DAILY" ;; weekly) echo "$KEEP_WEEKLY" ;; monthly) echo "$KEEP_MONTHLY" ;; esac; }

# offsite_upload <backup.tgz> <remote> <age public key>
# Sets OFFSITE_ERROR on failure (return 1). The local backup is never touched.
offsite_upload() {
  local file=$1 remote=${2%/} recipient=$3 enc name folder size remote_size old
  OFFSITE_ERROR=
  enc="$file.age" name=$(basename "$file").age
  if ! "$AGE" -r "$recipient" -o "$enc" "$file"; then OFFSITE_ERROR="encryption failed (check MAIKI_AGE_RECIPIENT)"; rm -f "$enc"; return 1; fi
  size=$(wc -c <"$enc" | tr -d ' ')
  for folder in $(offsite_folders); do
    # A partial or wrong copy is removed again, so it never counts as one of the copies kept.
    if ! "$RCLONE" copyto "$enc" "$remote/$folder/$name"; then
      OFFSITE_ERROR="upload to $folder/ failed"; "$RCLONE" deletefile "$remote/$folder/$name" >/dev/null 2>&1 || true; rm -f "$enc"; return 1
    fi
    remote_size=$("$RCLONE" lsjson "$remote/$folder/$name" 2>/dev/null | grep -o '"Size":[0-9]*' | head -n 1 | cut -d: -f2) || true
    if [ "$remote_size" != "$size" ]; then
      OFFSITE_ERROR="the copy in $folder/ has the wrong size (${remote_size:-none} of $size bytes)"
      "$RCLONE" deletefile "$remote/$folder/$name" >/dev/null 2>&1 || true; rm -f "$enc"; return 1
    fi
    # Oldest first by name (names carry the date), keep the newest N.
    "$RCLONE" lsf "$remote/$folder" 2>/dev/null | grep -E '^maiki-.*\.tgz\.age$' | sort | head -n -"$(keep_for "$folder")" | while read -r old; do
      "$RCLONE" deletefile "$remote/$folder/$old" || echo "Could not remove the old off-site copy $folder/$old" >&2
    done
  done
  rm -f "$enc"
}

# A small file through the same path, then removed: checks the remote, the key and the permissions during set-up.
offsite_test() {
  local remote=${1%/} recipient=$2 t
  t=$(mktemp -d)
  echo "maiki off-site test $(now_iso)" >"$t/probe.txt"
  "$AGE" -r "$recipient" -o "$t/probe.txt.age" "$t/probe.txt" || { rm -rf "$t"; echo "age could not encrypt to MAIKI_AGE_RECIPIENT"; return 1; }
  "$RCLONE" copyto "$t/probe.txt.age" "$remote/test/probe.txt.age" || { rm -rf "$t"; echo "rclone could not upload to $remote"; return 1; }
  "$RCLONE" lsf "$remote/test" | grep -qx 'probe.txt.age' || { rm -rf "$t"; echo "the test file was not listed after upload"; return 1; }
  "$RCLONE" deletefile "$remote/test/probe.txt.age" || { rm -rf "$t"; echo "rclone could not delete the test file (the key needs delete rights for pruning)"; return 1; }
  rm -rf "$t"
}

# ---- status file: flat JSON, one field per line, so bash can read it back without jq
json_str() { local s=${1//\\/\\\\}; s=${s//\"/\\\"}; s=${s//$'\n'/ }; s=${s//$'\r'/}; printf '"%s"' "$s"; }
# status_get <file> <key>: the value as written (strings without quotes; null as empty).
status_get() {
  [ -f "$1" ] || return 0
  sed -n "s/^  \"$2\": \(.*\)$/\1/p" "$1" | head -n 1 | sed 's/,$//; s/^"//; s/"$//; s/^null$//; s/\\"/"/g; s/\\\\/\\/g'
}
# status_write <file> key=value ... (values: true/false/null/numbers raw, everything else a string). Keys not given
# are carried over from the previous file, so a failed run keeps the last good time and the last drill.
status_write() {
  local file=$1; shift
  local keys="ok at lastGoodAt file size tables error offsiteState offsiteAt offsiteRemote offsiteError drillAt drillResult drillMinutes drillBackup"
  local k v line out="{" first=1 pair given
  for k in $keys; do
    given=0
    for pair in "$@"; do [ "${pair%%=*}" = "$k" ] && { v=${pair#*=}; given=1; }; done
    [ $given = 1 ] || v=$(status_get "$file" "$k")
    case "$v" in true|false) line=$v ;; '') line=null ;; *[!0-9]*) line=$(json_str "$v") ;; *) line=$v ;; esac
    [ $first = 1 ] || out+=","
    out+=$'\n'"  \"$k\": $line"; first=0
  done
  printf '%s\n}\n' "$out" >"$file.new" && chmod 644 "$file.new" && mv "$file.new" "$file"
}

age_hours() { # hours since an ISO time ("" if none)
  [ -n "$1" ] || return 0
  local then now
  then=$(date -d "$1" +%s 2>/dev/null) || return 0
  now=$(date -d "$(now_iso)" +%s)
  echo $(( (now - then) / 3600 ))
}

# status_health <file> [max hours]: 0 when healthy; otherwise prints the reason and returns 1.
status_health() {
  local file=$1 max=${2:-26} ok last age off offat offage
  [ -f "$file" ] || { echo "No backup has run yet ($file is missing)."; return 1; }
  ok=$(status_get "$file" ok) last=$(status_get "$file" lastGoodAt)
  [ "$ok" = true ] || { echo "The last backup failed: $(status_get "$file" error)"; return 1; }
  age=$(age_hours "$last")
  [ -n "$age" ] || { echo "No good backup has been made yet."; return 1; }
  [ "$age" -le "$max" ] || { echo "The last good backup is $age hours old (more than $max)."; return 1; }
  off=$(status_get "$file" offsiteState)
  if [ "$off" = failed ]; then echo "The off-site copy failed: $(status_get "$file" offsiteError)"; return 1; fi
  if [ "$off" = ok ]; then
    offat=$(status_get "$file" offsiteAt) offage=$(age_hours "$offat")
    [ -n "$offage" ] && [ "$offage" -le "$max" ] || { echo "The last off-site copy is ${offage:-?} hours old (more than $max)."; return 1; }
  fi
  echo "Backups are healthy: the last good copy is $age hours old${off:+, off-site: $off}."
}
