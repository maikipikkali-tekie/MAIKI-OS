#!/usr/bin/env bash
# Back into Maiki OS when nobody can reset the account from the app (see DEPLOY.md, "Locked out?").
#   bash deploy/reset-admin.sh                             u_admin gets a temporary password, shown once
#   bash deploy/reset-admin.sh --authenticator             ...and sets up a new authenticator (lost phone)
#   bash deploy/reset-admin.sh u_mary_wanjiku              another account
# The app is stopped for a few seconds, because it keeps sessions and the end of the audit trail in memory.
set -euo pipefail
cd "$(dirname "$0")"
dc() { sudo docker compose --env-file .env.production "$@"; }

trap 'echo "Starting the app again..."; dc start app' EXIT
dc stop app
dc run --rm --no-deps app node --no-warnings scripts/reset-account.js "$@"
