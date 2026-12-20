#!/usr/bin/env bash
# Puts this test server on the internet through Tailscale Funnel: a fixed HTTPS address, no domain, no router changes.
# See DEPLOY.md, "Test on the internet from the VM". Safe to run again.
#   bash deploy/go-online.sh           go online and print the address
#   bash deploy/go-online.sh --off     take the app off the internet (it keeps running)
set -euo pipefail
cd "$(dirname "$0")"
ENV_FILE=.env.production
LOCAL=http://127.0.0.1:8088
dc() { sudo docker compose --env-file "$ENV_FILE" --profile local-db "$@"; }
stop() { printf '\nNot online: %s\n' "$*" >&2; exit 1; }
# A value from Tailscale's own status: ts BackendState, ts Self.DNSName
ts() { sudo tailscale status --json 2>/dev/null | python3 -c '
import json, sys
v = json.load(sys.stdin)
for k in sys.argv[1].split("."): v = (v or {}).get(k)
print(v or "")' "$1" 2>/dev/null || true; }

case "${1:-}" in
  --off) sudo tailscale funnel reset; echo "Off the internet. Run this again without --off to go back online."; exit 0 ;;
  "") ;;
  *) echo "Unknown option: $1 (only --off)"; exit 2 ;;
esac

# ---- only a server that is ready for strangers
[ -f "$ENV_FILE" ] || stop "there is no $ENV_FILE yet. Run vm-up.sh first."
grep -qE '^MAIKI_DEV_LOGIN=(0|)\s*$' "$ENV_FILE" || stop "demo sign-in is not switched off (MAIKI_DEV_LOGIN=0 in $ENV_FILE)."
curl -fsS --max-time 5 "$LOCAL/v1/health" >/dev/null 2>&1 || stop "the app does not answer on $LOCAL. Run vm-up.sh, then this again."
[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$LOCAL/v1/auth/dev-users")" = 404 ] || stop "demo sign-in still answers."
ready=$(dc exec -T db psql -U maiki_owner -d maiki -qAtc "
  SELECT count(*) FROM users u JOIN user_mfa m ON m.user_id = u.id AND m.confirmed = 1
   WHERE u.id = 'u_admin' AND u.must_change_password = 0" </dev/null | tr -d '[:space:]')
[ "$ready" = 1 ] || stop "u_admin has not finished the first sign-in. Open the app, set your own password and the authenticator, then run this again."

# ---- Tailscale
if ! command -v tailscale >/dev/null 2>&1; then
  echo "== Installing Tailscale"
  curl -fsSL https://tailscale.com/install.sh | sh
fi
# Right after Tailscale (re)starts it reports Starting/NoState for a few seconds; wait, so that is not taken for "signed out"
state=$(ts BackendState); waited=
for _ in $(seq 45); do
  case "$state" in ""|NoState|Starting) [ -n "$waited" ] || { echo "== Waiting for Tailscale to connect (up to 90 seconds)"; waited=1; }
                                       sleep 2; state=$(ts BackendState) ;;
                   *) break ;; esac
done
case "$state" in
  Running) ;;
  NeedsLogin)
    # "tailscale up" refuses unless it repeats earlier settings; keep Tailscale SSH if it was on
    flags=(--hostname=maiki)
    sudo tailscale debug prefs 2>/dev/null | grep -q '"RunSSH": *true' && flags+=(--ssh)
    echo "== Open the link below in your browser and sign in to Tailscale (a free account is enough)"
    sudo tailscale up "${flags[@]}" || stop "Tailscale did not sign in. If it printed a 'tailscale up ...' line above, run that
  line with sudo, then this script again." ;;
  *) printf '\n-- tailscale status:\n%s\n-- last lines of its log:\n%s\n' \
       "$(sudo tailscale status 2>&1 | head -15)" "$(sudo journalctl -u tailscaled -n 10 --no-pager 2>&1)" >&2
     stop "Tailscale is '${state:-not answering}', not running (details above; nothing was changed).
  - If it mentions the control server or DNS, this machine cannot reach the internet: check  ping -c2 1.1.1.1
  - Otherwise run  sudo tailscale up  with the settings Tailscale lists (or check this machine in the Tailscale
    admin page), then run this script again." ;;
esac
name=$(ts Self.DNSName); name=${name%.}
[ -n "$name" ] || stop "Tailscale gave this machine no name. In the Tailscale admin page, under DNS, switch on MagicDNS."
# Funnel needs HTTPS certificates switched on for the whole Tailscale network; say which network, since people often have two accounts
if [ -z "$(ts CertDomains)" ]; then
  stop "HTTPS is off in the Tailscale network '$(ts CurrentTailnet.Name)' (this machine is $name).
  1. Open https://login.tailscale.com/admin/dns signed in to that account (the network name shows at the top left).
  2. Under 'HTTPS Certificates', click Enable HTTPS.
  3. Wait a minute, then run this script again."
fi

if ! grep -qx "MAIKI_APP_URL=https://$name" "$ENV_FILE"; then
  sed -i "s#^MAIKI_APP_URL=.*#MAIKI_APP_URL=https://$name#" "$ENV_FILE"
  dc up -d app
  for _ in $(seq 40); do curl -fsS --max-time 3 "$LOCAL/v1/health" >/dev/null 2>&1 && break; sleep 3; done
fi

echo "== Going online (the first time, open the link it shows and allow Funnel)"
sudo tailscale funnel --bg "$LOCAL"

# ---- Prove it from outside. The app must see each visitor's own address: if everyone looked like one address, one
# person's wrong guesses would block all of them. A made-up address sent along must not be believed either.
undo() { sudo tailscale funnel reset || true; stop "$*"; }
trap 'undo "interrupted."' INT TERM
echo "== Checking https://$name from the internet (a new name can take 10 minutes to appear)"
mark="online-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
fake=203.0.113.7
ok=
for _ in $(seq 60); do
  # ask a public name server, so the request really goes out and comes back in through the tunnel
  if curl -fsS --max-time 10 --doh-url https://1.1.1.1/dns-query -H "X-Forwarded-For: $fake" "https://$name/v1/health?check=$mark" >/dev/null 2>&1; then ok=1; break; fi
  sleep 10
done
[ -n "$ok" ] || undo "https://$name did not answer from the internet in 10 minutes. Check that Funnel is allowed for this machine in Tailscale."
sleep 1
seen=$(dc exec -T caddy grep -h "$mark" /data/access.log </dev/null | tail -1 | python3 -c '
import json, sys
print(json.loads(sys.stdin.readline() or "{}").get("request", {}).get("client_ip", ""))')
python3 - "$seen" "$fake" <<'PY' || undo "the app would see every visitor as '$seen'. Please report this; nothing is exposed now."
import ipaddress, sys
seen, fake = sys.argv[1:]
try: ip = ipaddress.ip_address(seen)
except ValueError: sys.exit(1)
sys.exit(0 if ip.is_global and seen != fake else 1)
PY
trap - INT TERM

cat <<DONE

Maiki OS is on the internet (it sees visitors by their own address, e.g. $seen).

  Staff portal:    https://$name/
  Technician app:  https://$name/tech
  Guest page:      https://$name/guest

Use made-up guest names and phone numbers only. It is online while this machine is on.
In the Tailscale admin page, open this machine's menu and choose "Disable key expiry", so it does not drop offline later.
To go offline:  bash deploy/go-online.sh --off
DONE
