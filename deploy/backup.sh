#!/usr/bin/env bash
# One dated file with the database and the files (ticket photos, phone-alert keys). See DEPLOY.md, "Move to a real server".
#   bash deploy/backup.sh              make a backup now (kept in /var/backups/maiki, the last 7)
#   bash deploy/backup.sh --nightly    also do it every night at 02:30 (or at the next start, if the machine was off)
# Each copy is loaded into a scratch database and counted, table by table, before it is called good.
# For the bundled database only. A managed PostgreSQL has its own backups.
set -euo pipefail
self=$(realpath "$0")
[ "$(id -u)" = 0 ] || exec sudo bash "$self" "$@"
cd "$(dirname "$self")"
DIR=/var/backups/maiki KEEP=7
dc() { docker compose --env-file .env.production --profile local-db "$@"; }

case "${1:-}" in
  --nightly)
    printf '[Unit]\nDescription=Maiki OS backup\nAfter=docker.service\n\n[Service]\nType=oneshot\nExecStart=/bin/bash "%s"\n' "$self" >/etc/systemd/system/maiki-backup.service
    printf '[Unit]\nDescription=Maiki OS backup, every night\n\n[Timer]\nOnCalendar=*-*-* 02:30\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n' >/etc/systemd/system/maiki-backup.timer
    systemctl daemon-reload
    systemctl enable --now maiki-backup.timer
    echo "A backup will be made every night." ;;
  "") ;;
  *) echo "Unknown option: $1 (only --nightly)"; exit 2 ;;
esac

umask 077
mkdir -p "$DIR"
tmp=$(mktemp -d "$DIR/.making.XXXXXX")
clean() {
  rm -rf "$tmp"
  dc exec -T db sh -c 'rm -rf /tmp/maiki-backup; dropdb -U maiki_owner --if-exists maiki_check' </dev/null >/dev/null 2>&1 || true
}
trap clean EXIT

echo "== Copying the database"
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
dc exec -T app tar cf - --exclude=./keys/dev-key -C /data . </dev/null >"$tmp/files.tar"
tar tf "$tmp/files.tar" >/dev/null

file="$DIR/maiki-$(date +%Y-%m-%d-%H%M%S).tgz"
tar czf "$tmp/out.tgz" -C "$tmp" db.dump counts.txt files.tar
mv "$tmp/out.tgz" "$file"
chown --reference="$self" "$DIR" "$file"   # so the owner of the project can copy it away with scp
find "$DIR" -maxdepth 1 -name 'maiki-*.tgz' | sort | head -n -"$KEEP" | while read -r old; do rm -f "$old"; done

echo
echo "Good copy: $file ($(du -h "$file" | cut -f1), $(wc -l <"$tmp/counts.txt") tables checked)"
echo "Copy it to another machine as well. It does NOT contain MAIKI_MASTER_KEY, and without that key nobody can use their"
echo "authenticator after a restore: keep it in your password manager (it is in deploy/.env.production)."
