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
- **The TV guide on the TV.** G on the remote (or the Guide/Info key) opens every channel with what is on now, how long is left, what is next and the details (genre, year, age rating, description). OK on a channel watches it.
- **Films on demand.** Off until the property switches it on in TV settings, with a top age rating. F on a room TV, or "Films on your TV" on the guest's phone, starts a film or an episode from the beginning, just for that room; pause, play, jump 30 seconds and Back to TV. Within one stay it remembers where the guest stopped; a new stay starts fresh. Any title can be kept off the list in its details in the Library. **Only offer films you are licensed to show on demand to guests** (the ordinary licence for a film channel in public areas usually does not cover it).
- **A lineup that cannot clash.** A programme at a set time that would run into another on the same channel (also across midnight, and in overlapping date ranges) is refused with the reason. If one becomes longer later, the guide shows which one will not be shown.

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
   - cameras need nothing here: you add them in the portal (step 6) and Maiki sets them up on the relay;
   - add one `tv/<name>` path per live channel;
   - start it with the `docker run` line at the top of the file.
3. **Start the reporter** on the box with [deploy/relay-reporter.js](../deploy/relay-reporter.js). Set `MAIKI_URL`, `MAIKI_PROPERTY` and `RELAY_PASSWORD`. It sends the disk use every 5 minutes, and passes on camera events posted to it locally (`POST 127.0.0.1:9990/event`). Point the cameras', the NVR's or a detector's alarm notifications at it.
4. **Switch the modules on.** On the server, remove `media,vision` from `MAIKI_MODULES_OFF` in `.env.production`, then restart the app (`docker compose … up -d app`). Their tables have been there all along; nothing is lost or reset.
5. **Enter the relay in the portal.** Go to CCTV › Cameras › Site relay. Type its address and password, then press **Test**: it lists the relay's streams. Then press **Save relay**.
6. **Add the cameras.** Go to CCTV › Cameras › Add a camera. Give each camera a name and zone, then under "How it connects" keep **Video stream**: pick the make, and type the IP address, the channel and a viewer account. Press **Test connection**, then **Add camera**: Maiki puts it on the relay, recorded and kept for its "Keep recordings (days)". What to set on each make, and what each test message means, is in [connecting-cameras.md](connecting-cameras.md).
7. **Add live channels.** Go to TV & media › Channels › a channel › Live channel, and type its stream name (`tv/news`).
8. **Pair the TVs.** Open `/tv` on each TV and pair it under Screens. Room TVs go in their room with "Guests can change the channel" on.
9. **Check it works:**
   - a camera plays live;
   - the timeline shows today's recording;
   - an event has a clip;
   - a room TV greets a checked-in guest;
   - the guest's phone changes the channel.

## A media server per property (recommended)

Run the relay on its own box: films and recordings then live on its disk, never on the app server's. On this PC
that is a second Hyper-V VM. Its address never changes (Tailscale), so it keeps working after the app moves to the
cloud. See [media-server.md](media-server.md).

## When the Maiki server is on the property network

If the Maiki server itself sits at the property (a VM or small PC on the same network as the cameras), it can be the relay too. One command sets it up:

```sh
cd ~/maiki-os/deploy && sh relay-setup.sh prop_hotel_1
```

- It makes a random relay password in `deploy/relay/password`. Only you can read the file, and the password is never printed.
- It writes the relay settings in `deploy/relay/mediamtx.yml`, with a moving test picture called `cam-test` so live video and recordings can be checked before any camera is connected.
- It starts the relay and the reporter next to the app (`docker compose --profile relay`). Nothing is opened on the server's ports. Only the app reaches the relay.
- Running it again keeps your password and your camera list. Recordings are kept 24 hours by default, because a server disk fills fast: set `RELAY_KEEP_HOURS` before the first run, or change `recordDeleteAfter` in the file.

Then, in the portal: CCTV › Cameras › Site relay, address `http://relay`, and the password from `cat ~/maiki-os/deploy/relay/password`. Press **Test** (it lists `cam-test`), then **Save relay**. To see the test picture, add a camera with "How it connects" set to "Snapshot address, or a stream set up on the relay by hand" and the stream `cam-test`.

Add real cameras in the portal, as in step 6: there is nothing to edit on the server. The server must be on the cameras' network (or routed to it). From now on, add `--profile relay` whenever you run `docker compose … up`.

## Safety notes

- Only the Maiki server talks to the relay. Browsers and TVs get short-lived signed links: live links last 30 minutes and are checked on every playlist refresh, segments 3 minutes, recordings 15 minutes. The relay's address and password never reach them.
- The relay's address must be private (10.x, 172.16–31.x, 192.168.x, or a Tailscale 100.64–127.x address). Its playlists are rewritten so that they can only name files of that one stream.
- The box's reports are signed with the relay password. They must arrive within 5 minutes and are never accepted twice. Refused reports are audited.
- There are never cameras in guest rooms. Zones are shared areas only.
- To switch off again, add `media,vision` back to `MAIKI_MODULES_OFF`. The routes, pages and background work stop, and the saved data stays.
