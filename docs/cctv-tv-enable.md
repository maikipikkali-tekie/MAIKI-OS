# Switching on CCTV and TV at a property

Maiki Vision (CCTV) and Maiki Media (TV) are built and tested, and switched off on the live server for the pilot (`MAIKI_MODULES_OFF=media,vision`). On a development machine they run with simulated cameras and channels, so every screen can be tried without hardware.

This page is the checklist for switching them on. Nothing in the code needs to change.

## What is built

**CCTV**
- **Live video.** Open a camera to watch it. Real cameras play as video through the site relay; demo cameras are drawn.
- **Recordings and playback.** Pick a day and click the timeline to watch from any moment. You can go back as far as the camera's "Keep recordings (days)".
- **Events and clips.** The relay reports movement, people, vehicles, line crossings and tampering. Each event has a 30-second clip, starting 10 seconds before the event. When an event is put on a ticket, anyone who may see that ticket can watch that one clip, including a dispatched technician. They still cannot watch the cameras.
- **Health and tickets.** Each of these becomes an event, and the property's one open CCTV ticket collects them (new problems are added to it as notes):
  - a stream that stops;
  - a camera set to record all the time that stops recording for 10 minutes;
  - a relay disk at 85% (a warning) or 95% (a ticket);
  - a covered or moved camera (a ticket straight away).
- **Viewing log.** Every look is logged: live viewing, recordings (with the moment watched) and clips.

**TV**
- **Room TVs.** A room TV greets the in-house guest by first name, with the check-out time and what is open now. A property can turn the name off in TV settings. At check-out the TV goes back to its own channel and volume.
- **The guest's phone as the remote.** The guest page shows a "Your TV" card when the room's TV allows switching. It offers channels, next and previous, volume and mute. Commands only reach TVs in the guest's own room.
- **Live channels (IPTV).** A channel with a "Live channel" stream plays that stream through the site relay, with a LIVE badge.

## What you need on site

- One small always-on box on the property network (a mini PC is enough for about 16 cameras), with a disk sized for the recordings. A rough guide is 1 to 2 GB per camera per day at 1080p.
- Docker on that box.
- Cameras that give an RTSP stream (most IP cameras do), on the same network.
- For live TV: the provider's stream addresses.
- The Maiki server must reach the box on a private address. Tailscale is easiest: install it on the box and use its `100.x` address.

## Steps

1. **Pick the relay password.** Use 16 or more random characters, and keep it in your password manager. You will type it in three places, and never in a chat or email.
2. **Set up the relay** on the box with [deploy/mediamtx.yml](../deploy/mediamtx.yml):
   - put in the password and the Maiki server's address;
   - add one `cam-<name>` path per camera, using its RTSP address and a viewer account;
   - add one `tv/<name>` path per live channel;
   - start it with the `docker run` line at the top of the file.
3. **Start the reporter** on the box with [deploy/relay-reporter.js](../deploy/relay-reporter.js). Set `MAIKI_URL`, `MAIKI_PROPERTY` and `RELAY_PASSWORD`. It sends the disk use every 5 minutes, and passes on camera events posted to it locally (`POST 127.0.0.1:9990/event`). Point the cameras', the NVR's or a detector's alarm notifications at it.
4. **Switch the modules on.** On the server, remove `media,vision` from `MAIKI_MODULES_OFF` in `.env.production`, then restart the app (`docker compose … up -d app`). Their tables have been there all along; nothing is lost or reset.
5. **Enter the relay in the portal.** Go to CCTV › Cameras › Site relay. Type its address and password, then press **Test**: it lists the relay's streams. Then press **Save relay**.
6. **Add the cameras.** Go to CCTV › Cameras › Add a camera. Give each camera a name and zone, and its "Stream on the site relay" (`cam-gate`). Add a snapshot address if you also want still pictures on the camera wall. Set "Keep recordings (days)" no longer than the relay keeps (30 days by default).
7. **Add live channels.** Go to TV & media › Channels › a channel › Live channel, and type its stream name (`tv/news`).
8. **Pair the TVs.** Open `/tv` on each TV and pair it under Screens. Room TVs go in their room with "Guests can change the channel" on.
9. **Check it works:**
   - a camera plays live;
   - the timeline shows today's recording;
   - an event has a clip;
   - a room TV greets a checked-in guest;
   - the guest's phone changes the channel.

## Safety notes

- Only the Maiki server talks to the relay. Browsers and TVs get short-lived signed links: live links last 30 minutes and are checked on every playlist refresh, segments 3 minutes, recordings 15 minutes. The relay's address and password never reach them.
- The relay's address must be private (10.x, 172.16–31.x, 192.168.x, or a Tailscale 100.64–127.x address). Its playlists are rewritten so that they can only name files of that one stream.
- The box's reports are signed with the relay password. They must arrive within 5 minutes and are never accepted twice. Refused reports are audited.
- There are never cameras in guest rooms. Zones are shared areas only.
- To switch off again, add `media,vision` back to `MAIKI_MODULES_OFF`. The routes, pages and background work stop, and the saved data stays.
