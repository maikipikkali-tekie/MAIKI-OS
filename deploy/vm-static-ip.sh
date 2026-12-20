#!/usr/bin/env bash
# Gives this VM its fixed address on the second network card that fix-vm-network.ps1 (Windows) added. That card is only
# for reaching the VM from this PC. Internet goes through the first card, which vm-to-lan.ps1 connects to the router.
#   sudo bash deploy/vm-static-ip.sh [address]     default 192.168.200.10 (Windows is the .1 of the same range)
#   sudo bash deploy/vm-static-ip.sh --undo        remove it again
set -euo pipefail
DIR=${NETPLAN_DIR:-/etc/netplan}
FILE="$DIR/60-maiki-static.yaml"
SLOG=${MAIKI_STATIC_LOG:-/var/log/maiki-static-ip.log}
# Once the network changes, the SSH session that started this may drop: from then on every line also goes to $SLOG,
# and writing to a screen that is gone must not stop the script
say() { [ -z "${logging:-}" ] || printf '%s %s\n' "$(date '+%F %T')" "$*" >>"$SLOG"; printf '%s\n' "$*" 2>/dev/null || true; }
stop() { say ""; say "Stopped: $*"; exit 1; }
[ "$(id -u)" = 0 ] || stop "run it with sudo."

case "${1:-}" in
  --undo) rm -f "$FILE"; netplan apply; echo "Removed the fixed address."; exit 0 ;;
  -*) echo "Unknown option: $1 (only --undo)"; exit 2 ;;
esac
ADDR=${1:-192.168.200.10}
[[ "$ADDR" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || stop "not an address: $ADDR"
for o in "${BASH_REMATCH[@]:1}"; do [ "$o" -le 255 ] || stop "not an address: $ADDR"; done
GW="${ADDR%.*}.1"
[ "$ADDR" != "$GW" ] || stop "the address cannot be the gateway ($GW)."

# ---- which card: the one set up before, else the only one that has no address and no default route
iface=
if [ -f "$FILE" ]; then iface=$(sed -n 's/^    \([A-Za-z0-9_.-]*\):$/\1/p' "$FILE" | head -1); fi
if [ -z "$iface" ]; then
  defaults=$(ip -o route show default | awk '{for (i = 1; i < NF; i++) if ($i == "dev") print $(i+1)}' | sort -u)
  cands=()
  for d in $(ip -o link show | awk -F': ' '{print $2}' | sed 's/@.*//'); do
    case "$d" in lo|docker*|br-*|veth*|tailscale*|virbr*) continue ;; esac
    grep -qx "$d" <<<"$defaults" && continue
    [ -z "$(ip -o -4 addr show dev "$d")" ] || continue
    cands+=("$d")
  done
  case ${#cands[@]} in
    1) iface=${cands[0]} ;;
    0) stop "this VM has no free second network card. Run fix-vm-network.ps1 on Windows (as Administrator) first." ;;
    *) stop "more than one free network card (${cands[*]}); expected just the one fix-vm-network.ps1 added." ;;
  esac
fi
mac=$(ip -o link show dev "$iface" 2>/dev/null | sed -n 's#.*link/ether \([0-9a-f:]\{17\}\).*#\1#p')
[ -n "$mac" ] || stop "cannot read the network card $iface."
say "== Network card $iface ($mac) gets $ADDR; internet through the other card"

umask 077
cat > "$FILE" <<YAML
# Written by maiki-os/deploy/vm-static-ip.sh: the fixed address on the card fix-vm-network.ps1 added.
network:
  version: 2
  ethernets:
    $iface:
      match:
        macaddress: "$mac"
      dhcp4: false
      addresses: [$ADDR/24]
YAML
chmod 600 "$FILE"
logging=1; : >"$SLOG"; chmod 600 "$SLOG"
say "Your SSH session may drop now; that is expected. Reconnect with  ssh pikkali@$ADDR  and read the result with"
say "  sudo cat $SLOG"
trap '' HUP PIPE
netplan apply

# the other card may have moved to another network: ask there for an address again
for d in $(ip -o link show | awk -F': ' '{print $2}' | sed 's/@.*//'); do
  case "$d" in lo|docker*|br-*|veth*|tailscale*|virbr*|"$iface") continue ;; esac
  networkctl renew "$d" >/dev/null 2>&1 || true
done

# ---- prove it (a ping to Windows would prove nothing: its firewall normally ignores them)
has_addr() { ip -o -4 addr show dev "$iface" | grep -qF " $ADDR/"; }
for _ in $(seq 10); do has_addr && break; sleep 1; done
has_addr || stop "$iface did not get $ADDR.
  To go back: sudo bash $0 --undo"
code=
for _ in $(seq 12); do
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 https://controlplane.tailscale.com/key 2>/dev/null || true)
  [ "$code" = 200 ] && break
  sleep 5
done
[ "$code" = 200 ] || stop "the fixed address is set, but the internet does not answer (got '${code:-nothing}').
  On Windows, as Administrator, run vm-to-lan.ps1, then this again."
say "OK: fixed address $ADDR, and the internet answers. From Windows use  ssh pikkali@$ADDR  and https://maiki.internal"
