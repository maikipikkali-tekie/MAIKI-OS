#!/bin/sh
# Maiki OS: run the CCTV and TV site relay (MediaMTX) on this same server, next to the app.
# Use it when the Maiki server sits on the property's own network (a VM or small PC on site). A cloud server
# needs a relay box at each property instead: see docs/cctv-tv-enable.md.
#
#   cd ~/maiki-os/deploy && sh relay-setup.sh prop_hotel_1
#
# What it does (safe to run again; it never overwrites your camera list or password):
#   1. makes relay/password: a long random relay password, readable by you only. It is never printed.
#   2. makes relay/mediamtx.yml: the relay's settings, with a moving test picture (path cam-test) so live video and
#      recordings can be checked before any real camera is connected. Real cameras are added in the portal (CCTV ›
#      Cameras › Add a camera: make, IP address, channel, viewer account); Maiki sets them up on the relay itself.
#   3. sets MAIKI_RELAY_PROPERTY in .env.production (the property whose cameras these are) and starts the relay and
#      its reporter: docker compose --profile relay.
# Then, in the portal: CCTV > Cameras > Site relay, address http://relay and the password from relay/password.
#
# Recordings are kept RELAY_KEEP_HOURS (default 24) because a small server disk fills fast: a 1080p camera
# records 1 to 2 GB a day. Raise it in relay/mediamtx.yml (recordDeleteAfter) when the disk allows.
set -eu
cd "$(dirname "$0")"
PROP="${1:-}"
case "$PROP" in
  ""|*[!A-Za-z0-9_-]*) echo "Usage: sh relay-setup.sh <property id>   (e.g. prop_hotel_1; see Settings > Property in the portal)"; exit 1 ;;
esac
[ -f .env.production ] || { echo "No .env.production here: run this in ~/maiki-os/deploy on the server."; exit 1; }
DC="docker compose --env-file .env.production"
KEEP="${RELAY_KEEP_HOURS:-24}"
case "$KEEP" in ""|*[!0-9]*) echo "RELAY_KEEP_HOURS must be a whole number of hours"; exit 1 ;; esac

umask 077
mkdir -p relay
chmod 700 relay

if [ ! -s relay/password ]; then
  head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32 > relay/password
  echo "Made a new relay password in relay/password (not shown)."
else
  echo "Keeping the relay password in relay/password."
fi
PW="$(cat relay/password)"
[ "${#PW}" -ge 16 ] || { echo "relay/password is shorter than 16 characters: delete it and run this again."; exit 1; }

# Only the app may talk to the relay: allow the Docker network the app is on.
APP="$($DC ps -q app 2>/dev/null || true)"
SUBNET=""
if [ -n "$APP" ]; then
  NET="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$APP" | awk '{print $1}')"
  [ -n "$NET" ] && SUBNET="$(docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}} {{end}}' "$NET" | awk '{print $1}')"
fi
case "$SUBNET" in
  */*) ;;
  *) SUBNET="172.16.0.0/12"; echo "The app is not running, so the relay accepts the whole Docker range ($SUBNET)." ;;
esac

if [ ! -f relay/mediamtx.yml ]; then
  cat > relay/mediamtx.yml <<EOF
# Maiki OS site relay on this server. Made by relay-setup.sh; your changes here are kept when it runs again.
# The full template with every setting explained: ../mediamtx.yml. After a change: $DC --profile relay restart relay
logLevel: warn

authMethod: internal
authInternalUsers:
  # The Maiki app, from its Docker network only.
  - user: maiki
    pass: $PW
    ips: ["$SUBNET"]
    permissions:
      - action: read
      - action: playback
      - action: api
  # The test picture below, from inside the relay only.
  - user: any
    pass:
    ips: ["127.0.0.1/32", "::1/128"]
    permissions:
      - action: publish
        path: cam-test

rtsp: yes
rtspAddress: :8554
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
  # A moving test picture with a clock, recorded like a camera (about 0.9 GB a day). In the portal add a camera
  # with "Stream on the site relay" cam-test. Delete these lines when the real cameras work.
  cam-test:
    runOnInit: ffmpeg -hide_banner -loglevel error -re -f lavfi -i testsrc2=size=640x360:rate=5 -c:v libx264 -preset ultrafast -tune zerolatency -pix_fmt yuv420p -g 5 -b:v 80k -maxrate 80k -bufsize 160k -f rtsp rtsp://localhost:\$RTSP_PORT/\$MTX_PATH
    runOnInitRestart: yes
    record: yes

  # Cameras added in the portal need nothing here (Maiki sets them up as maiki/<camera id>; docs/connecting-cameras.md).
  # By hand, if you must: one path each, named cam-<something>, with the camera's RTSP address and a viewer account.
  # Hikvision: rtsp://viewer:PASSWORD@192.168.1.64:554/Streaming/Channels/101   Dahua: rtsp://.../cam/realmonitor?channel=1&subtype=0
  # cam-gate:
  #   source: rtsp://viewer:CAMERA_PASSWORD@192.168.1.64:554/Streaming/Channels/101
  #   record: yes

  # Live TV channels (IPTV): the provider's stream address. Not recorded, pulled only while a TV watches.
  # tv/news:
  #   source: https://iptv.example.net/news/index.m3u8
  #   sourceOnDemand: yes
EOF
  echo "Made relay/mediamtx.yml (test picture cam-test, recordings kept ${KEEP} hours, app network $SUBNET)."
else
  echo "Keeping relay/mediamtx.yml as it is."
fi
chmod 600 relay/password relay/mediamtx.yml

if grep -q '^MAIKI_RELAY_PROPERTY=' .env.production; then
  sed -i "s/^MAIKI_RELAY_PROPERTY=.*/MAIKI_RELAY_PROPERTY=$PROP/" .env.production
else
  printf '\n# CCTV and TV site relay on this server (relay-setup.sh)\nMAIKI_RELAY_PROPERTY=%s\n' "$PROP" >> .env.production
fi

$DC --profile relay up -d relay relay-reporter
echo
echo "The relay is running for $PROP. Next, in the portal (as an admin):"
echo "  CCTV > Cameras > Site relay: address http://relay, password: run  cat $(pwd)/relay/password"
echo "  press Test (it lists cam-test), then Save relay; then Add a camera with stream cam-test."
echo "From now on add --profile relay when you run docker compose up."
