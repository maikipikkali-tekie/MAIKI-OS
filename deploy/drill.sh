#!/usr/bin/env bash
# Restore drill: prove a backup can be brought back, and time it. Production is never touched. See DEPLOY.md, section 6.
#   bash deploy/drill.sh --latest-offsite      the newest off-site copy (asks for the age private key)
#   bash deploy/drill.sh <maiki-....tgz.age>   an encrypted copy you downloaded (asks for the key)
#   bash deploy/drill.sh <maiki-....tgz>       a local copy from /var/backups/maiki
# It loads the copy into a throwaway PostgreSQL and a throwaway app (own names, own network, own volume, nothing
# published to the internet; SMS, WhatsApp, push and hardware switched off), checks row counts, the app's health,
# the master key and every stored file, writes the result to /var/backups/maiki/drills.log and the Admin page,
# and removes everything it made.
set -euo pipefail
self=$(realpath "$0")
[ $# = 1 ] || { echo "Usage: bash deploy/drill.sh --latest-offsite | <backup.tgz[.age]>"; exit 2; }
src=$1
[ "$src" = --latest-offsite ] || src=$(realpath "$src")
[ "$(id -u)" = 0 ] || exec sudo bash "$self" "$src"
cd "$(dirname "$self")"
. ./offsite.sh
DIR=/var/backups/maiki STATUS=/var/backups/maiki/status.json LOG=/var/backups/maiki/drills.log
dc() { docker compose --env-file .env.production --profile local-db "$@"; }
started=$(date +%s) id="drill$$" result=fail used=$(basename "$src") key=
net="maiki-$id-net" dbc="maiki-$id-db" app="maiki-$id-app" vol="maiki-$id-data"
umask 077
tmp=$(mktemp -d)

finish() {
  local minutes=$(( ($(date +%s) - started + 59) / 60 ))
  [ -n "$key" ] && rm -f "$key"
  docker rm -f "$app" "$dbc" >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
  docker volume rm "$vol" >/dev/null 2>&1 || true
  rm -rf "$tmp"
  mkdir -p "$DIR"
  printf '%s\t%s\t%s min\t%s\t%s\n' "$(now_iso)" "$result" "$minutes" "$used" "${detail:-}" >>"$LOG"
  status_write "$STATUS" drillAt="$(now_iso)" drillResult="$result" drillMinutes="$minutes" drillBackup="$used"
  dc exec -T app sh -c 'cat >/data/backup-status.json' <"$STATUS" >/dev/null 2>&1 || true
  echo
  if [ "$result" = pass ]; then echo "DRILL PASSED in $minutes min (target: back within 120 min). Logged in $LOG."
  else echo "DRILL FAILED after $minutes min: ${detail:-see above}. Logged in $LOG."; fi
}
trap finish EXIT
fail() { detail=$*; echo "$*" >&2; exit 1; }

# ---- 1. get the copy
if [ "$src" = --latest-offsite ]; then
  REMOTE=$(env_value MAIKI_OFFSITE_REMOTE)
  [ -n "$REMOTE" ] || fail "MAIKI_OFFSITE_REMOTE is not set in deploy/.env.production"
  newest=$("$RCLONE" lsf "${REMOTE%/}/daily" | grep -E '^maiki-.*\.tgz\.age$' | sort | tail -n 1) || true
  [ -n "$newest" ] || fail "no copy found in ${REMOTE%/}/daily"
  echo "== Downloading $newest"
  used=$newest
  "$RCLONE" copyto "${REMOTE%/}/daily/$newest" "$tmp/$newest" || fail "download failed"
  src="$tmp/$newest"
fi
[ -f "$src" ] || fail "no such file: $src"
if [[ "$src" == *.age ]]; then
  echo "== Decrypting"
  key=$(mktemp -p /dev/shm maiki-key.XXXXXX 2>/dev/null || mktemp)   # memory only where possible; removed at the end
  read -r -s -p "Paste the age private key (AGE-SECRET-KEY-1...), then Enter: " line; echo
  printf '%s\n' "$line" >"$key"; line=
  "$AGE" -d -i "$key" -o "$tmp/backup.tgz" "$src" || fail "could not decrypt: wrong key, or not an age file"
  rm -f "$key"; key=
  src="$tmp/backup.tgz"
fi
tar xzf "$src" -C "$tmp" db.dump counts.txt files.tar 2>/dev/null || fail "this is not a Maiki backup"

# ---- 2. throwaway database and app
image=$(dc config --images 2>/dev/null | grep -m1 '^maiki-os' || echo maiki-os:latest)
docker image inspect "$image" >/dev/null 2>&1 || fail "the app image $image is not on this server (run vm-up.sh first)"
pw=$(openssl rand -hex 24)
echo "== Starting a throwaway database"
docker network create --internal "$net" >/dev/null
docker run -d --name "$dbc" --network "$net" -e POSTGRES_USER=maiki_owner -e POSTGRES_PASSWORD="$pw" postgres:16-alpine >/dev/null
for _ in $(seq 60); do docker exec "$dbc" pg_isready -h 127.0.0.1 -U maiki_owner >/dev/null 2>&1 && break; sleep 2; done
sleep 2 # the image's first start restarts the server once
for _ in $(seq 30); do docker exec "$dbc" pg_isready -h 127.0.0.1 -U maiki_owner >/dev/null 2>&1 && break; sleep 2; done
docker exec -i "$dbc" psql -U maiki_owner -d postgres -qAt -v ON_ERROR_STOP=1 >/dev/null <<SQL || fail "could not prepare the throwaway database"
CREATE ROLE maiki_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '$pw';
CREATE DATABASE maiki OWNER maiki_app;
SQL

echo "== Loading the backup"
docker exec "$dbc" mkdir -p /tmp/r
docker cp "$tmp/db.dump" "$dbc:/tmp/r/db.dump" >/dev/null
docker cp count-rows.sql "$dbc:/tmp/r/counts.sql" >/dev/null
docker cp "$tmp/counts.txt" "$dbc:/tmp/r/counts.txt" >/dev/null
docker exec "$dbc" sh -ec '
  cd /tmp/r
  pg_restore -U maiki_owner -d maiki --exit-on-error db.dump
  psql -U maiki_owner -d maiki -qAt -v ON_ERROR_STOP=1 -f counts.sql >restored.txt
  diff counts.txt restored.txt' || fail "the backup did not load completely (row counts differ)"
echo "   all $(wc -l <"$tmp/counts.txt" | tr -d ' ') tables have the same row counts as when the backup was made"

echo "== Starting a throwaway app"
docker volume create "$vol" >/dev/null
docker run --rm -i --network none -v "$vol:/data" --user root --entrypoint sh "$image" -c 'tar xf - -C /data && chown -R node:node /data' <"$tmp/files.tar" \
  || fail "the files in the backup could not be unpacked"
# The production settings (and so its real MAIKI_MASTER_KEY), but nothing that reaches people or equipment.
docker run -d --name "$app" --network "$net" -v "$vol:/data" --env-file .env.production \
  -e DATABASE_URL="postgresql://maiki_app:$pw@$dbc:5432/maiki?sslmode=disable" -e MAIKI_UPLOADS_DIR=/data/uploads \
  -e NOTIFY_SMS_PROVIDER=log -e NOTIFY_WHATSAPP_PROVIDER=log -e MAIKI_PUSH=off -e MAIKI_NOTIFY_INTERVAL_MS=86400000 \
  -e MAIKI_NOVA_SITES='{}' -e MAIKI_ROOM_SITES='{}' -e MAIKI_PAYMENT_SIMULATOR=0 -e MAIKI_BACKUP_ALERTS=0 \
  -e MAIKI_BACKUP_STATUS_FILE=/data/drill-status.json -e PORT=4000 "$image" >/dev/null

echo "== Checking the restored app (health, master key, stored files)"
out=$(docker exec "$app" node --no-warnings scripts/drill-check.js) && ok=1 || ok=
echo "   $out"
[ -n "$ok" ] || { docker logs --tail 30 "$app" >&2 || true; fail "smoke checks failed: $(echo "$out" | sed -n 's/.*"problems":\[\([^]]*\)\].*/\1/p')"; }
detail=$(echo "$out" | sed -n 's/.*"authenticators":{\([^}]*\)}.*"files":{"expected":\([0-9]*\).*/authenticators \1; files \2/p')
result=pass
