#!/usr/bin/env bash
# Sets up the media server ("site box") of one property, inside the maiki-media VM (deploy/create-media-vm.ps1) or
# any small Ubuntu machine on the property's network. See docs/media-server.md. Safe to run again.
#
#   sudo bash ~/maiki-os/deploy/media-box/setup.sh <property id> <app address>
#   e.g.  sudo bash ~/maiki-os/deploy/media-box/setup.sh prop_kilimani https://maiki.taile1ccd6.ts.net
#
#   1. the data disk: the empty second disk becomes /srv/maiki (formatted only when it has no partitions and nothing
#      on it; a disk this script prepared before is just mounted again). Films, uploads and recordings live there.
#   2. the fixed address 192.168.200.11 on the PC-only card (../vm-static-ip.sh; skipped on a machine without one)
#   3. Docker and Tailscale (Tailscale prints a sign-in link: open it and approve this machine). The Tailscale address
#      (100.x) never changes: the app reaches the box there, also after the app moves to the cloud.
#   4. the firewall: the relay (8888, 9996, 9997) and the store (8890) only over Tailscale and from 192.168.200.x;
#      SSH stays open; everything else coming in is refused.
#   5. the relay and store passwords, made once, readable by root only, never printed
#   6. the relay's settings (a moving test picture, cam-test; recordings kept RELAY_KEEP_HOURS, default 72) and the
#      Maiki image (built here when it is missing), then starts the relay, its reporter and the store.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
DATA=/srv/maiki
say() { printf '%s\n' "$*"; }
stop() { say ""; say "Stopped: $*"; exit 1; }
[ "$(id -u)" = 0 ] || stop "run it with sudo."
PROP="${1:-}"; APP="${2:-}"
[[ "$PROP" =~ ^[A-Za-z0-9_-]{1,64}$ ]] || stop "usage: sudo bash setup.sh <property id> <app address>   (e.g. prop_kilimani https://maiki.example.co.ke)"
[[ "$APP" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?/?$ ]] || stop "the app address must look like https://maiki.example.co.ke"
APP="${APP%/}"
KEEP="${RELAY_KEEP_HOURS:-72}"
[[ "$KEEP" =~ ^[0-9]+$ ]] || stop "RELAY_KEEP_HOURS must be a whole number of hours"
OWNER="${SUDO_USER:-}"

# ---------------------------------------------------------------- 0. the system disk
# Ubuntu's installer gives the system only part of its LVM disk (10 of 17 GB on a 20 GB disk): give it the rest, so
# Docker's images and logs have room. Only grows; nothing is formatted.
rootdev="$(findmnt -no SOURCE /)"
if command -v lvs >/dev/null && lvs "$rootdev" >/dev/null 2>&1; then
  vg="$(lvs --noheadings -o vg_name "$rootdev" | tr -d ' ')"
  vgfree="$(vgs --noheadings --units b --nosuffix -o vg_free "$vg" | tr -d ' ')"
  if [ "${vgfree:-0}" -gt $((1024 ** 3)) ]; then
    say "== 0. Giving the system the rest of its disk ($((vgfree / 1024 ** 3)) GB more)"
    lvextend -q -r -l +100%FREE "$rootdev"
  fi
fi

# ---------------------------------------------------------------- 1. the data disk
say "== 1. Data disk"
if mountpoint -q "$DATA"; then
  say "$DATA is already mounted ($(df -h --output=size "$DATA" | tail -1 | tr -d ' ') disk)."
else
  dev="$(blkid -L maiki-data 2>/dev/null || true)"
  if [ -z "$dev" ]; then
    rootdisk="$(lsblk -no PKNAME "$(findmnt -no SOURCE /)" 2>/dev/null | head -1)"
    cands=()
    while read -r name size type; do
      [ "$type" = disk ] || continue
      [ "$(basename "$name")" = "$rootdisk" ] && continue
      [ "$(lsblk -no NAME "$name" | wc -l)" = 1 ] || continue          # has partitions: not ours to touch
      [ -z "$(lsblk -no FSTYPE "$name" | tr -d '[:space:]')" ] || continue  # has a file system: not ours either
      [ "$size" -ge $((50 * 1024 ** 3)) ] || continue                     # smaller than 50 GB: not the data disk
      cands+=("$name")
    done < <(lsblk -dpbno NAME,SIZE,TYPE)
    case ${#cands[@]} in
      1) dev="${cands[0]}"
         say "Formatting the empty disk $dev ($(lsblk -dno SIZE "$dev")) as the data disk."
         mkfs.ext4 -q -L maiki-data -m 1 "$dev" ;;
      0) stop "no empty data disk found (a disk of 50 GB or more with nothing on it). create-media-vm.ps1 adds one." ;;
      *) stop "more than one empty disk (${cands[*]}): not guessing which one to format." ;;
    esac
  else
    say "Found the data disk this script prepared before ($dev)."
  fi
  uuid="$(blkid -s UUID -o value "$dev")"
  mkdir -p "$DATA"
  grep -q "UUID=$uuid" /etc/fstab || printf 'UUID=%s %s ext4 defaults,nofail,noatime 0 2\n' "$uuid" "$DATA" >> /etc/fstab
  systemctl daemon-reload || true
  mount "$DATA"
fi
mkdir -p "$DATA"/{library,uploads,tmp,recordings,relay,secrets}
# the store and the reporter run as the image's user (1000); the library is where films are copied in by hand
chown 1000:1000 "$DATA"/{library,uploads,tmp}; chmod 2775 "$DATA/library"; chmod 750 "$DATA"/{uploads,tmp}
chmod 700 "$DATA"/{relay,secrets}

# ---------------------------------------------------------------- 2. the fixed address on the PC-only card
say "== 2. Fixed address"
if ip -o -4 addr show | grep -q ' 192\.168\.200\.11/'; then say "192.168.200.11 is already set."
elif bash "$REPO/deploy/vm-static-ip.sh" 192.168.200.11; then :
else say "(no PC-only card here: skipped. The box is reached over Tailscale.)"; fi

# ---------------------------------------------------------------- 3. Docker and Tailscale
say "== 3. Docker and Tailscale"
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
[ -n "$OWNER" ] && usermod -aG docker "$OWNER" || true
command -v tailscale >/dev/null || curl -fsSL https://tailscale.com/install.sh | sh
if ! tailscale ip -4 >/dev/null 2>&1; then
  say "Tailscale: open the link it prints and approve this machine (name maiki-media)."
  tailscale up --hostname maiki-media || stop "Tailscale did not sign in; run  sudo tailscale up --hostname maiki-media  and then this script again."
fi
TSIP="$(tailscale ip -4 | head -1)"
say "Tailscale address: $TSIP (fixed)"

# ---------------------------------------------------------------- 4. the firewall
say "== 4. Firewall"
command -v ufw >/dev/null || apt-get install -y ufw
ufw allow OpenSSH >/dev/null
for p in 8888 9996 9997 8890; do
  ufw allow in on tailscale0 to any port "$p" proto tcp >/dev/null
  ufw allow from 192.168.200.0/24 to any port "$p" proto tcp >/dev/null
done
ufw default deny incoming >/dev/null
ufw --force enable >/dev/null
say "Relay and store reachable only over Tailscale and from 192.168.200.x; SSH open."

# ---------------------------------------------------------------- 5. passwords (never printed)
say "== 5. Passwords"
umask 077
mk() { [ -s "$1" ] || { head -c 96 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "$2" > "$1"; say "Made $1 (not shown)."; }; }
mk "$DATA/secrets/relay-password" 32
mk "$DATA/secrets/store-password" 40
chown 1000:1000 "$DATA/secrets/relay-password" "$DATA/secrets/store-password"
chmod 400 "$DATA/secrets/relay-password" "$DATA/secrets/store-password"

# ---------------------------------------------------------------- 6. relay settings, image, start
say "== 6. Relay settings and start"
if [ ! -f "$DATA/relay/mediamtx.yml" ]; then
  PW="$(cat "$DATA/secrets/relay-password")"
  cat > "$DATA/relay/mediamtx.yml" <<EOF
# Maiki OS media server: the camera relay. Made by setup.sh; your changes here are kept when it runs again.
# Every setting explained: ~/maiki-os/deploy/mediamtx.yml. After a change: cd $HERE && sudo docker compose restart relay
logLevel: warn

authMethod: internal
authInternalUsers:
  # The Maiki app: over Tailscale, or from this PC's network.
  - user: maiki
    pass: $PW
    ips: ["100.64.0.0/10", "192.168.200.0/24", "127.0.0.1/32"]
    permissions:
      - action: read
      - action: playback
      - action: api
  # The test picture below, from this box only.
  - user: any
    pass:
    ips: ["127.0.0.1/32", "::1/128"]
    permissions:
      - action: publish
        path: cam-test

rtsp: yes
rtspAddress: 127.0.0.1:8554
rtmp: no
webrtc: no
srt: no
moq: no

hls: yes
hlsAddress: :8888
hlsVariant: lowLatency
hlsSegmentCount: 7
hlsSegmentDuration: 1s
hlsPartDuration: 200ms
hlsAlwaysRemux: yes
hlsAllowOrigins: []

playback: yes
playbackAddress: :9996

api: yes
apiAddress: :9997

pathDefaults:
  record: no
  recordPath: /recordings/%path/%Y-%m-%d_%H-%M-%S-%f_%z
  recordFormat: fmp4
  recordPartDuration: 1s
  recordSegmentDuration: 1h
  recordDeleteAfter: ${KEEP}h
  sourceOnDemand: no

paths:
  # A moving test picture with a clock, recorded like a camera. In the portal add a camera with "Stream on the site
  # relay" cam-test. Delete these lines when the real cameras work. Cameras added in the portal need nothing here.
  cam-test:
    runOnInit: ffmpeg -hide_banner -loglevel error -re -f lavfi -i testsrc2=size=640x360:rate=5 -c:v libx264 -preset ultrafast -tune zerolatency -pix_fmt yuv420p -g 5 -b:v 80k -maxrate 80k -bufsize 160k -f rtsp rtsp://localhost:\$RTSP_PORT/\$MTX_PATH
    runOnInitRestart: yes
    record: yes
EOF
  chmod 600 "$DATA/relay/mediamtx.yml"
  say "Made $DATA/relay/mediamtx.yml (test picture cam-test, recordings kept $KEEP hours)."
else say "Keeping $DATA/relay/mediamtx.yml as it is."; fi

cat > "$HERE/.env" <<EOF
# Written by setup.sh. After the app moves (a new address): change MAIKI_APP_URL, then  sudo docker compose up -d
MAIKI_PROPERTY=$PROP
MAIKI_APP_URL=$APP
EOF
chmod 600 "$HERE/.env"

# A copy of the app server's image saves the build (and a small box may not have the memory for one):
#   ssh <you>@<app server> 'docker save maiki-os:latest | gzip' | ssh <you>@<box> 'cat > ~/maiki-image.tar.gz'
if ! docker image inspect maiki-os:latest >/dev/null 2>&1; then
  home="$( [ -n "$OWNER" ] && getent passwd "$OWNER" | cut -d: -f6 || true)"
  tarball="${home:-/root}/maiki-image.tar.gz"
  if [ -f "$tarball" ]; then
    say "Loading the Maiki image from $tarball…"
    gunzip -c "$tarball" | docker load
  fi
fi
if ! docker image inspect maiki-os:latest >/dev/null 2>&1; then
  say "Building the Maiki image here (10 to 20 minutes the first time)…"
  docker build -t maiki-os:latest "$REPO"
fi
cd "$HERE"
docker compose up -d
say ""
say "The media server is running. In the portal (as an admin):"
say "  TV & media > TV settings > Media server: address http://$TSIP:8890"
say "      password: run  sudo cat $DATA/secrets/store-password   (Test, then Save)"
say "  CCTV > Cameras > Site relay: address http://$TSIP"
say "      password: run  sudo cat $DATA/secrets/relay-password   (Test lists cam-test, then Save)"
say "Copy films into $DATA/library/<folder> (the folder named in TV settings, or $PROP) and press Scan the folder."
