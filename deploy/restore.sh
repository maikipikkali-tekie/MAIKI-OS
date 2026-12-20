#!/usr/bin/env bash
# Loads a backup made by backup.sh into this server. See DEPLOY.md, "Move to a real server".
#   1. Copy the project and the backup here. Run vm-up.sh once.
#   2. Put the OLD server's MAIKI_MASTER_KEY in deploy/.env.production.
#   3. bash deploy/restore.sh <backup.tgz>            refuses if this server already has properties
#      bash deploy/restore.sh <backup.tgz> --replace  backs this server up first, then replaces its data
# The backup is loaded and checked next to the current database; only then do they change places.
set -euo pipefail
self=$(realpath "$0")
[ $# -ge 1 ] && [ -f "$1" ] || { echo "Usage: bash deploy/restore.sh <backup.tgz> [--replace]"; exit 2; }
[ -z "${2:-}" ] || [ "$2" = --replace ] || { echo "Unknown option: $2 (only --replace)"; exit 2; }
file=$(realpath "$1") replace=${2:-}
[ "$(id -u)" = 0 ] || exec sudo bash "$self" "$file" ${replace:+"$replace"}
cd "$(dirname "$self")"
dc() { docker compose --env-file .env.production --profile local-db "$@"; }
pg() { dc exec -T db psql -U maiki_owner -d "$1" -qAt -v ON_ERROR_STOP=1 -c "$2" </dev/null; }
stop() { printf '\nNothing was changed: %s\n' "$*" >&2; exit 1; }

umask 077
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tar xzf "$file" -C "$tmp" db.dump counts.txt files.tar 2>/dev/null || stop "this is not a Maiki backup."
props=$(pg maiki 'SELECT count(*) FROM properties') || stop "the database is not running. Run vm-up.sh first."
if [ "$props" != 0 ] && [ -z "$replace" ]; then stop "this server already holds $props properties. To replace them, add --replace."; fi
echo "This replaces everything on this server ($props properties) with: $(basename "$file")"
read -r -p "Type RESTORE to go on: " answer || true
[ "${answer:-}" = RESTORE ] || stop "not confirmed."
if [ "$props" != 0 ]; then bash ./backup.sh; fi

echo "== Loading the backup"
dc exec -T db sh -c 'rm -rf /tmp/maiki-restore && mkdir -p /tmp/maiki-restore && cat >/tmp/maiki-restore/db.dump' <"$tmp/db.dump"
dc exec -T db sh -c 'cat >/tmp/maiki-restore/counts.sql' <count-rows.sql
dc exec -T db sh -c 'cat >/tmp/maiki-restore/counts.txt' <"$tmp/counts.txt"
dc exec -T db sh -ec '
  cd /tmp/maiki-restore
  dropdb -U maiki_owner --if-exists maiki_new
  createdb -U maiki_owner -O maiki_app maiki_new
  pg_restore -U maiki_owner -d maiki_new --exit-on-error db.dump
  psql -U maiki_owner -d maiki_new -qAt -v ON_ERROR_STOP=1 -f counts.sql >restored.txt
  diff counts.txt restored.txt
  rm -rf /tmp/maiki-restore' </dev/null || stop "the backup did not load completely."

echo "== Checking the master key"
dc run --rm --no-deps -T app node --no-warnings -e '
  const u = new URL(process.env.DATABASE_URL); u.pathname = "/maiki_new"; process.env.DATABASE_URL = u.href;
  const db = require("./db/connection"), tenant = require("./lib/tenant"), S = require("./lib/secrets");
  tenant.system(() => db.all("SELECT secret_enc FROM user_mfa")).then((rows) => { rows.forEach((r) => S.open(r.secret_enc)); process.exit(0); })
    .catch((e) => { console.error(e.message); process.exit(1); });' </dev/null \
  || stop "MAIKI_MASTER_KEY in deploy/.env.production is not the one of the old server."

echo "== Changing over"
old="maiki_before_$(date +%Y%m%d_%H%M%S)"
trap 'rm -rf "$tmp"; dc start app' EXIT
dc stop app
pg postgres "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname IN ('maiki','maiki_new')" >/dev/null
pg postgres "ALTER DATABASE maiki RENAME TO $old"
pg postgres "ALTER DATABASE maiki_new RENAME TO maiki" || { pg postgres "ALTER DATABASE $old RENAME TO maiki"; stop "the databases could not change places."; }
dc run --rm --no-deps -T app tar xf - -C /data <"$tmp/files.tar"

echo
echo "Restored. Everyone signs in with the passwords and authenticators from the old server."
echo "The data that was here is kept as database $old. When you are happy, remove it with:"
echo "  cd deploy && sudo docker compose --env-file .env.production --profile local-db exec db dropdb -U maiki_owner $old"
