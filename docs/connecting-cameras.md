# Connecting IP cameras

How a camera reaches Maiki, what to set on each make of camera, and what each "Test connection" message means. Read [cctv-tv-enable.md](cctv-tv-enable.md) first for the site relay and switching CCTV on.

## How it connects

```
camera ──RTSP (554)──▶ site relay (MediaMTX) ──▶ Maiki server ──signed links──▶ browser
         property network      records to its disk      checks who may watch, logs every view
```

- **The relay pulls each camera's video over RTSP.** It records the video to its own disk and turns it into web video. Browsers never talk to a camera or the relay.
- **You never type an RTSP address.** In CCTV › Cameras › Add a camera you pick the **make** and type the **IP address**, the **channel** and a **viewer account**. Maiki builds the maker's exact address and tests it. When you save, Maiki sets the camera up on the relay itself.
- **Maiki keeps the relay matched to the portal.** Every check (once a minute), Maiki compares the relay with the portal:
  - cameras the relay lost, for example after a restart, are put back;
  - streams someone changed on the relay are put back as the portal has them;
  - streams of removed cameras are taken off.

  A camera that is already right is never sent again, because that would restart its stream and leave a gap in the recording. Streams written by hand in the relay's own settings file are never touched.
- **Passwords stay on the server.** They are stored encrypted, sent only to the relay, and never shown in the portal again. A saved password is only ever tried on that camera's own address.

## Before you connect a camera

1. **Give it a fixed address.** Set a static IP on the camera, or reserve one in the router's DHCP list, so the address you type does not change.
2. **Make a viewer account** on the camera or recorder, with live view only. Do not use the admin account.
3. **Switch RTSP on**, where the make has a switch (see the table).
4. **Set the stream's video encoding to H.264.** H.265 plays in Safari and in recent Chrome and Edge on most computers, but not everywhere. Motion JPEG cannot be recorded or played. The test warns you about both.
5. **Check the relay can reach the camera.** The relay box must be on the cameras' network or VLAN, or routed to it, with TCP 554 open from the relay to the camera.

## Each make

| Make | What Maiki uses (main / sub) | Account and settings on the camera |
|---|---|---|
| **Hikvision** (HiLook, HiWatch) | `/Streaming/Channels/101` / `102`. On an NVR, channel 3 is `301` / `302` | A viewer user. Turn on **RTSP Digest authentication** (Configuration › System › Security). Still pictures: `/ISAPI/Streaming/channels/101/picture` |
| **Dahua** (Amcrest, Lorex, Imou) | `/cam/realmonitor?channel=1&subtype=0` / `subtype=1` | A viewer user. Imou: the password is the safety code on the label. Still pictures: `/cgi-bin/snapshot.cgi?channel=1` |
| **Uniview** | Camera `/media/video1` / `video2` (then `/unicast/c1/s0/live`). NVR `/unicast/c<n>/s0/live` / `s1` | A viewer user |
| **Axis** | `/axis-media/media.amp` (sub: 640×360) | A viewer user (System › Users). Still pictures: `/axis-cgi/jpg/image.cgi` |
| **Hanwha Vision** (Wisenet) | `/profile2/media.smp`; multi-sensor `/<sensor-1>/profile2/media.smp` | A viewer user. Profile 2 is the H.264 stream by default |
| **Reolink** | `/h264Preview_01_main` / `_sub` (then `/Preview_01_main`, `/h265Preview_01_main`) | Turn RTSP on: Settings › Network › Advanced. 8 MP (4K) models send their main stream as H.265: use the sub stream if a browser shows no picture |
| **TP-Link VIGI / Tapo** | `/stream1` / `/stream2` | The **camera account** made in the app, not your TP-Link ID. Tapo: Camera settings › Advanced › Camera account |
| **EZVIZ** | `/h264/ch1/main/av_stream` (then `/ch1/main`, `/Streaming/Channels/101`) | User `admin`, and the verification code on the label as the password. Switch RTSP on in the EZVIZ app (LAN live view › local service settings). Not every model has it |
| **UniFi Protect** | Paste the address Protect gives: `rtsps://<console>:7441/<code>`. Maiki uses `rtsp://<console>:7447/<code>` | In Protect: the camera › Settings › Advanced › RTSP. Switch on a quality and copy its address. No user or password; the code is the secret and is never shown again |
| **Other** (any ONVIF or RTSP camera) | The path you type, from the manual or ONVIF settings (`/stream1`, `/live/main`…) | A viewer user |

When a make has more than one known address, **Test connection** tries each in turn and keeps the first that answers. Saving then uses that one. A wrong password stops the search at once, because many cameras lock an account after a few wrong attempts.

**Recorder (NVR/DVR) channels.** For Hikvision, Dahua, Uniview and Reolink you can connect through the recorder instead of each camera. Choose "A recorder (NVR/DVR)" and type the recorder's address and the channel number. This is handy when the cameras sit on the recorder's own PoE ports, where nothing else can reach them.

**Main or sub stream.** The main stream is full quality, and the sub stream is smaller (about 640×360). Use the sub stream for a camera on a slow link, or to save disk.

## What "Test connection" tells you

The test asks the camera itself first. It sends an RTSP DESCRIBE request, which takes no video. Then the relay opens the stream for a few seconds, on a temporary stream that is always removed.

| Message | What to do |
|---|---|
| **Camera: answers · H.264** and **Site relay: receives the video · 1920×1080** | Ready: save it |
| the camera refused the user name or password | Check the viewer account. Hikvision: turn on RTSP Digest authentication |
| the camera needs a user name and password | Type the viewer account |
| the camera has no stream at that address | Wrong make, channel or stream. On an NVR, check the channel number |
| the camera refused the connection: RTSP may be switched off, or the RTSP port is not 554 | Switch RTSP on, or type the camera's RTSP port |
| that port does not speak RTSP | The port is a web or other port: use the RTSP port (usually 554) |
| the camera cannot be reached from the Maiki server | The camera is off, the address is wrong, or the Maiki server is not on the cameras' network. When the relay still receives the video, this is fine: save it |
| the camera answers the Maiki server, but the site relay could not open its stream | The relay box cannot reach the camera's network: check its VLAN and routing |
| cameras must be on the property's own network | Only private addresses (10.x, 172.16–31.x, 192.168.x, 100.64–127.x) are allowed |
| a warning about H.265 or Motion JPEG | Change the stream's encoding to H.264 in the camera |

After saving, the camera's row shows how it is connected: make, address, channel, stream, codec and picture size, and either "on the site relay" or "waiting for the site relay". A camera saved before the relay exists goes onto the relay the moment the relay is saved.

## Sizing (a rough guide)

| | 1080p (2 MP) H.264 | 4 MP H.264 | Sub stream |
|---|---|---|---|
| Network per camera | 2–4 Mbit/s | 4–8 Mbit/s | 0.3–0.5 Mbit/s |
| Disk per camera per day, recording all the time | 20–40 GB | 40–80 GB | 3–5 GB |

Multiply by the cameras and the "Keep recordings (days)" setting to size the relay disk. Maiki warns at 85% full and raises a ticket at 95%. A camera's recordings are deleted on the relay after its "Keep recordings (days)".

## Sources

The stream addresses follow the makers' own guides where they publish one (Hikvision, Dahua and Axis use their long-standing, widely documented formats):
- [Uniview IPC and NVR URLs](https://www.uniview.com/res/202310/26/20231026_1890323_How%20to%20Get%20the%20URLs%20for%20Uniview%20IPC%20and%20NVR_975509_168459_0.pdf)
- [Uniview camera RTSP](https://www.uniview.com/res/202310/26/20231026_1890310_How%20to%20Get%20a%20Uniview%20Camera's%20RTSP%20Stream_974039_168459_0.pdf)
- [Hanwha Vision RTSP URLs](https://support.hanwhavision.com/hc/en-001/articles/47257361792659-What-are-the-RTSP-URLs-of-Hanwha-Devices)
- [TP-Link VIGI RTSP](https://www.tp-link.com/support/faq/3718/)
- [Reolink RTSP](https://support.reolink.com/hc/en-us/articles/360007010473-How-to-Set-up-Reolink-Cameras-via-RTSP/)
- [EZVIZ (Home Assistant notes)](https://www.home-assistant.io/integrations/ezviz/)

The relay part (setting up, changing and removing streams through its API, and its codec and picture-size report) was checked against the real MediaMTX 1.23 relay on the pilot server. The camera check was run against MediaMTX's own RTSP server: right and wrong passwords, a missing stream, a web port and a closed port. Each make's addresses were tested with stand-in cameras, not with every make's hardware: run **Test connection** on each camera when you install it.
