#!/usr/bin/env bash
# Lifts address blocks when the blocked address is your own and you cannot reach the app (see DEPLOY.md, "Blocked?").
#   bash deploy/unblock.sh               lift every block
#   bash deploy/unblock.sh 41.90.1.2     lift only this address
# The app is stopped for a few seconds, because it keeps the blocks in memory.
set -euo pipefail
cd "$(dirname "$0")"
dc() { sudo docker compose --env-file .env.production "$@"; }

trap 'echo "Starting the app again..."; dc start app' EXIT
dc stop app
dc run --rm --no-deps app node --no-warnings scripts/unblock.js "$@"
