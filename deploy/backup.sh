#!/usr/bin/env bash
# One dated file with the database and the files (ticket photos, phone-alert keys). See DEPLOY.md, "Move to a real server".
#   bash deploy/backup.sh              make a backup now (kept in /var/backups/maiki, the last 7)
#   bash deploy/backup.sh --nightly    also do it every night at 02:30 (or at the next start, if the machine was off)
#   bash deploy/backup.sh --health     exit 1 (and say why) if the last backup failed or the last good one is over 26 h old
#   bash deploy/backup.sh --offsite-test   check the off-site settings with a small test file
# With MAIKI_OFFSITE_REMOTE and MAIKI_AGE_RECIPIENT in .env.production, each good copy is also encrypted and sent
# off-site (offsite.sh). Every run writes status.json, which the app shows on the Admin page and alerts on.
# Each copy is loaded into a scratch database and counted, table by table, before it is called good.
# For the bundled database only. A managed PostgreSQL has its own backups.
set -euo pipefail
self=$(realpath "$0")
[ "$(id -u)" = 0 ] || exec sudo bash "$self" "$@"
cd "$(dirname "$self")"
DIR=/var/backups/maiki KEEP=7 STATUS=/var/backups/maiki/status.json
dc() { docker compose --env-file .env.production --profile local-db "$@"; }
. ./offsite.sh
REMOTE=$(env_value MAIKI_OFFSITE_REMOTE) RECIPIENT=$(env_value MAIKI_AGE_RECIPIENT)
# The app reads the status from its data volume (MAIKI_BACKUP_STATUS_FILE). Not being able to copy it is not fatal.
publish() { dc exec -T app sh -c 'cat >/data/backup-status.json' <"$STATUS" >/dev/null 2>&1 || echo "(The app could not be given the backup status; is it running?)"; }

case "${1:-}" in
  --nightly)
    printf '[Unit]\nDescription=Maiki OS backup\nAfter=docker.service\n\n[Service]\nType=oneshot\nExecStart=/bin/bash "%s"\n' "$self" >/etc/systemd/system/maiki-backup.service
    printf '[Unit]\nDescription=Maiki OS backup, every night\n\n[Timer]\nOnCalendar=*-*-* 02:30\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n' >/etc/systemd/system/maiki-backup.timer
    systemctl daemon-reload
    systemctl enable --now maiki-backup.timer
    echo "A backup will be made every night." ;;
  --health) status_health "$STATUS"; exit ;;
  --offsite-test)
    [ -n "$REMOTE" ] && [ -n "$RECIPIENT" ] || { echo "Set MAIKI_OFFSITE_REMOTE and MAIKI_AGE_RECIPIENT in deploy/.env.production first (see DEPLOY.md)."; exit 1; }
    offsite_test "$REMOTE" "$RECIPIENT" && echo "Off-site works: a test file went to $REMOTE/test/ and was removed again."; exit ;;
  "") ;;
  *) echo "Unknown option: $1 (only --nightly, --health, --offsite-test)"; exit 2 ;;
esac

umask 077
mkdir -p "$DIR"
tmp=$(mktemp -d "$DIR/.making.XXXXXX")
stage="starting" done=
clean() {
  if [ -z "$done" ]; then # any failure on the way: record it, so --health and the Admin page show it
    status_write "$STATUS" ok=false at="$(now_iso)" error="failed while $stage"
    publish
  fi
  rm -rf "$tmp"
  dc exec -T db sh -c 'rm -rf /tmp/maiki-backup; dropdb -U maiki_owner --if-exists maiki_check' </dev/null >/dev/null 2>&1 || true
}
trap clean EXIT

echo "== Copying the database"
stage="copying the database"
dc exec -T db sh -c 'rm -rf /tmp/maiki-backup && mkdir -p /tmp/maiki-backup && cat >/tmp/maiki-backup/counts.sql' <count-rows.sql
# The copy and the row counts are taken from the same moment, while people keep working.
dc exec -T db psql -U maiki_owner -d maiki -qAt -v ON_ERROR_STOP=1 <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT pg_export_snapshot() AS snap \gset
\setenv SNAP :snap
\! pg_dump -U maiki_owner -d maiki -Fc --snapshot="$SNAP" -f /tmp/maiki-backup/db.dump
\o /tmp/maiki-backup/counts.txt
\i /tmp/maiki-backup/counts.sql
\o
COMMIT;
SQL

echo "== Checking the copy"
stage="checking the copy (it did not match the database)"
dc exec -T db sh -ec '
  cd /tmp/maiki-backup
  test -s db.dump && test -s counts.txt
  dropdb -U maiki_owner --if-exists maiki_check
  createdb -U maiki_owner -O maiki_app maiki_check
  pg_restore -U maiki_owner -d maiki_check --exit-on-error db.dump
  psql -U maiki_owner -d maiki_check -qAt -v ON_ERROR_STOP=1 -f counts.sql >restored.txt
  diff counts.txt restored.txt' </dev/null || { echo "The copy does not match the database. No backup was saved."; exit 1; }
dc exec -T db cat /tmp/maiki-backup/db.dump </dev/null >"$tmp/db.dump"
dc exec -T db cat /tmp/maiki-backup/counts.txt </dev/null >"$tmp/counts.txt"

echo "== Copying the files"
stage="copying the files"
dc exec -T app tar cf - --exclude=./keys/dev-key -C /data . </dev/null >"$tmp/files.tar"
tar tf "$tmp/files.tar" >/dev/null

file="$DIR/maiki-$(date +%Y-%m-%d-%H%M%S).tgz"
tar czf "$tmp/out.tgz" -C "$tmp" db.dump counts.txt files.tar
mv "$tmp/out.tgz" "$file"
chown --reference="$self" "$DIR" "$file"   # so the owner of the project can copy it away with scp
find "$DIR" -maxdepth 1 -name 'maiki-*.tgz' | sort | head -n -"$KEEP" | while read -r old; do rm -f "$old"; done
size=$(wc -c <"$file" | tr -d ' ') tables=$(wc -l <"$tmp/counts.txt" | tr -d ' ') at=$(now_iso)

offsite="state=off"
if [ -n "$REMOTE" ] && [ -n "$RECIPIENT" ]; then
  echo "== Sending an encrypted copy off-site"
  stage="sending the copy off-site"
  if offsite_upload "$file" "$REMOTE" "$RECIPIENT"; then
    status_write "$STATUS" ok=true at="$at" lastGoodAt="$at" file="$file" size="$size" tables="$tables" error= offsiteState=ok offsiteAt="$at" offsiteRemote="$REMOTE" offsiteError=
    offsite="off-site copy in $REMOTE ($(offsite_folders))"
  else
    status_write "$STATUS" ok=true at="$at" lastGoodAt="$at" file="$file" size="$size" tables="$tables" error= offsiteState=failed offsiteRemote="$REMOTE" offsiteError="$OFFSITE_ERROR"
    offsite="OFF-SITE COPY FAILED: $OFFSITE_ERROR (the copy on this server is fine)"
  fi
else
  status_write "$STATUS" ok=true at="$at" lastGoodAt="$at" file="$file" size="$size" tables="$tables" error= offsiteState=off offsiteRemote= offsiteError=
  offsite="no off-site copy: set MAIKI_OFFSITE_REMOTE and MAIKI_AGE_RECIPIENT (DEPLOY.md, section 6)"
fi
done=1
publish

echo
echo "Good copy: $file ($(du -h "$file" | cut -f1), $tables tables checked)"
echo "Off-site: $offsite"
echo "Backups do NOT contain MAIKI_MASTER_KEY, and without that key nobody can use their authenticator after a restore:"
echo "keep it in your password manager (it is in deploy/.env.production), apart from the off-site key."
