#!/usr/bin/env bash
# Sets up and starts Maiki OS inside the rehearsal VM, with its own PostgreSQL. See DEPLOY.md.
#   bash ~/maiki-os/deploy/vm-up.sh
# Safe to run again: it keeps existing settings and data, rebuilds the app and restarts it.
set -euo pipefail
cd "$(dirname "$0")"
DOMAIN="${MAIKI_DOMAIN:-maiki.internal}"
ENV_FILE=.env.production

if ! sudo docker compose version >/dev/null 2>&1; then
  echo "== Installing Docker"
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"   # "docker" without sudo works from the next sign-in
fi

if ! command -v age >/dev/null || ! command -v rclone >/dev/null; then
  echo "== Installing age and rclone (encrypted off-site backups)"
  sudo apt-get update -qq && sudo apt-get install -y -qq age rclone
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "== Writing $ENV_FILE with new random secrets"
  umask 077
  tmp=$(mktemp ./.env.new.XXXXXX)
  trap 'rm -f "$tmp"' EXIT
  cp .env.production.example "$tmp"
  put() { sed -i -E "/^#? ?$1=/d" "$tmp"; printf '%s=%s\n' "$1" "$2" >>"$tmp"; }
  app_pw=$(openssl rand -hex 32)
  printf '\n# --- set by vm-up.sh\n' >>"$tmp"
  put MAIKI_DOMAIN "$DOMAIN"
  put MAIKI_APP_URL "https://$DOMAIN"
  put MAIKI_SESSION_SECRET "$(openssl rand -hex 32)"
  put MAIKI_MASTER_KEY "$(openssl rand -hex 32)"
  put POSTGRES_PASSWORD "$(openssl rand -hex 32)"
  put MAIKI_APP_PASSWORD "$app_pw"
  put DATABASE_URL "postgresql://maiki_app:$app_pw@db:5432/maiki?sslmode=disable"
  mv "$tmp" "$ENV_FILE"
fi
DOMAIN=$(sed -n 's/^MAIKI_DOMAIN=//p' "$ENV_FILE")
# The owner's PC reaches this VM from a private address that changes with every Windows restart: never block it
# automatically (alerts and account lockouts still apply). Internet testers arrive with public addresses.
if grep -q '^MAIKI_NEVER_BLOCK=\s*$' "$ENV_FILE"; then sed -i 's/^MAIKI_NEVER_BLOCK=\s*$/MAIKI_NEVER_BLOCK=private/' "$ENV_FILE"
elif ! grep -q '^MAIKI_NEVER_BLOCK=' "$ENV_FILE"; then printf '\n# --- set by vm-up.sh: this PC is never blocked automatically\nMAIKI_NEVER_BLOCK=private\n' >>"$ENV_FILE"; fi
chmod 755 pg-init.sh
chmod 644 Caddyfile ../server/db/schema.postgres.sql   # read by other users inside the containers

dc() { sudo docker compose --env-file "$ENV_FILE" --profile local-db "$@"; }
echo "== Building and starting (several minutes the first time)"
dc build app
dc up -d db
for _ in $(seq 60); do dc exec -T db pg_isready -h 127.0.0.1 -U maiki_owner -d maiki >/dev/null 2>&1 && break; sleep 2; done
dc up -d
dc up -d --force-recreate --no-deps caddy   # a new Caddyfile is only read by a new container

echo "== Waiting for the app"
for _ in $(seq 60); do
  if curl -fsSk --max-time 3 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/v1/health" 2>/dev/null; then
    ip=$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')
    printf '\n\nMaiki OS is running.\n\nLine for C:\\Windows\\System32\\drivers\\etc\\hosts on Windows:\n  %s %s\nThen open https://%s\n\nFirst sign-in (shown only after the very first start):\n' "$ip" "$DOMAIN" "$DOMAIN"
    dc logs app 2>/dev/null | grep -E 'u_admin +[^ ]+ *$' | tail -1 || true
    exit 0
  fi
  sleep 3
done
echo "The app did not answer. Its last log lines:"; dc logs --tail 60 app db caddy; exit 1
