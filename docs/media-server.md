# The media server (site box)

A property's films, uploads and camera recordings can live on a second machine, the **media server**, instead of on
the app server. The app server then keeps only the app and its database, so a full media disk can never stop
sign-ins, tickets or payments. (That happened twice on the 19 GB test server: once from uploaded films, once from a
backup that copied them.)

| Runs on the media server | What it does |
|---|---|
| **relay** (MediaMTX) | takes the cameras' streams, records them, serves live video, recordings and live TV channels |
| **relay-reporter** | tells Maiki how full the recordings disk is (signed with the relay password) |
| **store** (`server/media-store.js`) | keeps the film library and uploaded videos and pictures; plays them with seeking |

The app keeps everything else: the list of films, the channels, the guide, and who may watch what. A property without a
media server works exactly as before.

## Addresses that never change

The app and the media server reach each other only on addresses that stay the same:

- **Tailscale `100.x`.** Each device gets one address and keeps it. This is the main link, and it works the same
  once the app runs in the cloud (the cloud server joins the same Tailscale network).
- **`192.168.200.11`.** This is the box's address on the PC-only `InternalNet` switch, set by `setup.sh` (the app VM
  is `.10`). Use it for SSH from this PC.
- **The home-network card.** It is only used to pull video from the cameras, so its address does not matter to the
  app. `create-media-vm.ps1` fixes the card's ID (MAC address), so a DHCP reservation on the router stays valid. A
  reservation is optional.

## Setting it up on this PC (a second Hyper-V VM)

1. **Create the VM.** In PowerShell **as Administrator**:
   ```powershell
   & "E:\MAIKI OS\maiki-os\deploy\create-media-vm.ps1" -DryRun   # look first
   & "E:\MAIKI OS\maiki-os\deploy\create-media-vm.ps1"
   ```
   This creates `maiki-media` with 2 processors and a 20 GB system disk, with one card on `MaikiLAN` and one on
   `InternalNet`, then starts the Ubuntu installer. The 100 GB data disk is added only after Ubuntu is installed (step
   2), so the installer shows one disk and the system cannot land on the media disk. Both disks grow as they fill. The
   VM starts by itself with the PC.

   Memory is dynamic: 1.5 GB at start, then 1 to 2 GB as needed, so it gives memory back to the PC when idle. The
   script starts the VM only when the PC has at least 2 GB free. If it stops with "Not enough free memory", close some
   browser tabs or programs and run it again. Running it again is safe: it keeps what is there and starts a VM that is
   off.

   Add `-PinAppVm` to fix the app VM's card IDs as well. That switches the app VM off for about a minute; it asks first.
2. **Install Ubuntu Server** in the window that opens:
   - tick *Install OpenSSH server*;
   - choose your own user name and password;
   - install onto the **20 GB** disk, the only one shown.

   When it has restarted, run the script from step 1 again (as Administrator). It adds the 100 GB data disk while the
   VM runs, and takes the installer out.

   If Ubuntu was installed onto the wrong disk, start over with
   `& "E:\MAIKI OS\maiki-os\deploy\create-media-vm.ps1" -Reinstall`. It asks first, shuts the VM down, deletes the
   data disk and boots the installer again. After a reinstall the box has a new identity, so on this PC run
   `ssh-keygen -R <box address>`, then `ssh-copy-id <you>@<box address>`.
3. **Copy the code onto the box and run the setup.** From this PC:
   ```bash
   scp /e/VMs/maiki.tgz <you>@<box address>:~        # the same package the app VM gets
   ssh <you>@<box address>
   mkdir -p ~/maiki-os && tar xzf maiki.tgz -C ~/maiki-os
   sudo bash ~/maiki-os/deploy/media-box/setup.sh prop_kilimani https://maiki.taile1ccd6.ts.net
   ```
   To find the box's first address, run `ip -4 addr` in the VM window. After the setup, use `192.168.200.11` or its
   Tailscale address. The setup:
   - formats only the empty data disk and mounts it at `/srv/maiki`;
   - sets `192.168.200.11`;
   - installs Docker and Tailscale. Open the link Tailscale prints and approve `maiki-media`;
   - opens the relay and store ports only to Tailscale and `192.168.200.x`;
   - makes the two passwords (never printed);
   - builds the Maiki image (10 to 20 minutes the first time) and starts everything.

   To save the image build, copy the app VM's image instead:
   ```bash
   ssh <you>@192.168.200.10 'docker save maiki-os:latest' | ssh <you>@192.168.200.11 'sudo docker load'
   ```
4. **Point the app at it.** In the portal, as an admin:
   - **TV & media › TV settings › Media server:** address `http://<box 100.x>:8890`. For the password, run
     `sudo cat /srv/maiki/secrets/store-password` on the box. Press **Test** (it shows the free space), then **Save**.
   - **CCTV › Cameras › Site relay:** address `http://<box 100.x>`. For the password, run
     `sudo cat /srv/maiki/secrets/relay-password`. Press **Test** (it lists `cam-test`), then **Save relay**.

From then on, new uploads go straight to the media server, and nothing is staged on the app server's disk.

**Upload speed.** The portal sends each file in 8 MB pieces, **3 at a time**, so the next piece is on its way while the
app server writes the one before to the box. The app still checks the first bytes for the type, writes the pieces in
order and compares its SHA-256 with the box's at the end. On the property network the box itself is not the limit
(about 50 MB/s from the app server). For a whole season or a large library, copying the files onto the box is still
quickest: see *Films in a scanned folder* below.

### One box for several properties
One media server can serve more than one property on the same site, while each waits for its own:
- **Films and uploads:**
  - enter the same address and store password on each property's **Media server** card;
  - each property's uploads go to their own folder (`/srv/maiki/uploads/<property>`);
  - give each property its own library folder in TV settings (for example its property ID).
- **Cameras:**
  - recordings and camera alarms go to one **home property**, the one named in the setup command;
  - only that property gets the **Site relay** card filled in.
- **Only for one owner:** the properties share the store password, so do this only when they have the same owner.
- **Splitting later:**
  1. set up the new box;
  2. run the move script for the property that leaves;
  3. change that property's Media server address in the portal.
The super admin's **Admin** page shows it under **Servers**, next to **Backups**, with its free space. It is checked every 5 minutes, and **Check now** checks it at once.

## Moving what is already on the app server

**Uploads** (videos and pictures added in the portal):
```bash
cd ~/maiki-os/deploy
docker compose --env-file .env.production exec app node --no-warnings scripts/move-media-to-store.js prop_kilimani --dry-run
docker compose --env-file .env.production exec app node --no-warnings scripts/move-media-to-store.js prop_kilimani
```
- Each file is checked against the SHA-256 recorded when it was uploaded, then sent to the media server. The media
  server's own SHA-256 must match before the item plays from there.
- The first file that does not match stops the run. Running it again carries on where it stopped.
- The copies on the app server are kept until you run the script with `--delete-local`. That deletes a local copy only
  where the media server's copy has the recorded SHA-256.

**Films in a scanned folder** (copied onto the server by hand): copy them into `/srv/maiki/library/<folder>` on the
box. `<folder>` is the folder named in TV settings, or the property ID. Then press **Scan the folder**. Films already
in the list keep their channels and programmes, because they are matched by their path in the folder.
- From Windows: WinSCP (SFTP to the box's address, its user and password), or in Git Bash
  `scp -r "Season 1" <you>@<box address>:/srv/maiki/library/<folder>/`.
- Name films `Title (Year).mp4` and episodes `Show S01E03 Title.mp4`, optionally inside a folder named after the show.
  Downloaded names work too: release tags such as `1080p.WEBRip.x264-GROUP` are left out of the title.

### The film converter
Films from a disk or a download often do not play in a browser or on a room TV:
- **MKV** files do not play in any browser.
- **DTS and Dolby sound** (AC-3, E-AC-3, "DD5.1", "DDP5.1") play silently.
- **x265 10-bit** pictures cannot be decoded by many TVs and browsers.
- **An index at the end of the file** makes a film slow to start and to seek.

The box's `converter` service (`deploy/media-box/convert.sh`) checks every file first, then fixes all four.

**The safety check.** Each file is checked before anyone can see it. A file that fails is moved to
`/srv/maiki/library/.quarantine/` (never deleted) and shown as **Flagged** in the portal, with the reason:
- programs, scripts, shortcuts and archives (`.exe .scr .bat .lnk .js .ps1 .apk .zip .rar .7z` and the like), the usual
  passengers of downloaded films, also as `Film.mp4.exe`;
- a "video" whose first bytes are something else: a Windows or Linux program, an archive, a web page, a PDF or a script;
- a video that cannot be opened or has no picture.

The media server lists a film to the app only after it has passed, so nothing unchecked or flagged reaches the library,
a channel or a TV programme. Converting also keeps only the picture and the sound: attachments and anything else
carried inside a file are left out. This is not a virus scanner: an antivirus (ClamAV) needs about 1 GB of memory more
than the box has.

**Progress in the portal.** **TV & media › Library** shows a *Film converter* card while a media server is set:
- how many films are ready, out of how many;
- the film being converted, by its name ("Sinners (2025)", not the downloaded file name): percentage and the time left, with the time so far, speed and the exact file under *Details*;
- the time each film took;
- the flagged files.

It refreshes every 5 seconds while a film converts. A property sees only its own folder's films, even when it
shares the box with another property.

**The conversion:**
- **When it runs:** every 10 minutes it looks through `/srv/maiki/library`, one film at a time, at the lowest priority.
- **Pictures:**
  - already H.264 8-bit: copied as they are. That is quick, a few minutes a film.
  - anything else: made into H.264, at most 1920 wide. That is slow on a 2-core box: about the film's length or longer.
- **Sound:** AAC is copied. DTS and Dolby become AAC stereo.
- **The new file** is an MP4 with the index at the front, put in the film's place: same folder, same name, `.mp4`.
  - Press **Scan the folder** afterwards.
  - A film already listed as an MP4 keeps its channels and programmes.
- **The original** moves to `/srv/maiki/library/.originals/`. Once you are happy, set `KEEP_ORIGINALS=no` in
  `deploy/media-box/.env`; after that, each original is deleted once its MP4 has opened and its length matches.
  The `.originals` folder you empty by hand.
- **It leaves a film alone:**
  - while it is still being copied (changed in the last 2 minutes);
  - while the disk lacks room for one more copy plus the 2 GB reserve.
- **A film that fails** is listed in `library/.convert/failed`. It is not tried again until its size changes.
- **Subtitle tracks** are not carried over. They stay in the original.

### Thumbnails

The converter also makes one small picture (a 480 px JPEG) of every ready film and every video uploaded in the
portal, about a tenth of the way in (the most typical of 60 frames there, so not a black frame between scenes):

- `library/.thumbs/<same path>.jpg` for films, `uploads/.thumbs/<property>/<file>.jpg` for uploads;
- made again only when the film is newer than its picture; films already on the box get theirs on the next pass;
- sent by the store only through a signed link of its own (`/thumb/...`): a thumbnail link never plays the film,
  and a film's play link never opens its picture. Only a real JPEG up to 2 MB is ever sent.

The portal (Library, On air, the guide), Movies & series, the guest app and the room TVs' film menu show these
pictures at once. Where a film has none yet, the portal falls back to a still cut from the video in the browser.
The `.thumbs` folders are hidden from the library list, like `.originals`.

## Hiding films from guests (until they are licensed)
**TV & media → TV settings → Films and series for guests**: untick *Guests can see films and series*. Then:
- **Hidden from guests:** the channels on every TV skip every film and episode, in the playlists and the timetable. A
  channel with only films shows "Nothing is scheduled right now". The room TVs' On demand list, the TV guide, and the
  guest app's TV remote and Watch tab leave them out. The TVs follow within about 15 seconds.
- **Nothing is removed:** the files on the box, the library, the channels' playlists and timetables, and staff viewing
  (Movies & series in the portal, if switched on) stay as they are. Pictures, clips, adverts and live channels still play.
- **Turning it back on** brings everything back at once. The change is audited (`media.settings_changed`, `guestFilms`).
- **Not covered:** a play link already handed out keeps working until it expires (at most 36 hours), so a guest who
  copied one could still open it.

```bash
cd ~/maiki-os/deploy/media-box
docker compose logs -f converter            # what it is doing
cat /srv/maiki/library/.convert/last-pass   # when it last looked
```

**The relay on the app server:** after the box's relay is registered, start the app VM without `--profile relay`. Its
test recordings are not moved. (Done on the pilot VM on 1 January 2027: its relay, reporter and test recordings were
removed; `deploy/relay/` is kept, so `--profile relay` brings it back.)

### Films shared between properties

The same film copied into two properties' folders is kept on the disk once. At the end of each pass the converter
compares ready films of the same size byte for byte, and a true copy becomes a hard link to the first (its picture
too). Each property still lists and plays it under its own name, and deleting it in one property leaves it for the
other. Nothing needs doing: copy the film into each property's folder as before. How many films are shared and the
space saved are in `library/.convert/status.json` (`"shared"`) and the converter's log ("shared: …"). Other
properties' film names never reach a property's portal.

### Reserving the home-network address (optional)

The app never uses this address (see *Addresses that never change*), so nothing breaks if it changes. Reserving it
keeps it predictable for anyone reaching the box on the property network, and for camera or firewall rules written
with it. In the router's settings (usually *LAN → DHCP → Address reservation*), reserve the address it has now for its
network card:

| | Pilot media server |
|---|---|
| Network card (MAC) | `00:15:5d:b3:8c:37` |
| Address to reserve | `192.168.100.21` |
| Name | `maiki-media` |

Nothing changes on the media server itself. On another site, read the two values with `ip -br link` and
`ip -br addr` on the media server (the card with the default route, `ip route`).

## When the media server is down

- New uploads answer *"the media server cannot be reached"*.
- Films kept there do not play until it is back. Films still on the app server play as normal.
- The property's managers and the super admins get one inbox notice a day while it stays down, and the problem is
  in the audit trail.
- Nothing else is affected: sign-in, rooms, tickets and payments carry on.

## After the app moves to the cloud

1. Join the cloud server to the same Tailscale network.
2. Keep the media server address in the portal: the box's `100.x` address does not change.
3. On the box, put the new app address in `~/maiki-os/deploy/media-box/.env` (`MAIKI_APP_URL=`), then run
   `sudo docker compose up -d` there.

**Use the box's local address when the app is on the same network.** Films reach viewers through the app, one Range
request at a time, so the app-to-box hop is paid on every piece of a film. Measured on the pilot (2027-01-02, from
inside the app, 100 requests each):

| App to media box | Typical | 95% under | Worst |
|---|---|---|---|
| Tailscale address (`100.x`), new connection each time | 3.6 ms | 6.3 ms | 23.4 ms |
| Local address (`192.168.200.11`), new connection each time | 2.5 ms | 5.9 ms | 6.7 ms |
| Local address, connection kept open (the app does this since 2027-01-02) | 1.0 ms | 2.3 ms | 2.8 ms |

So on the same network, set the **Media server** card to `http://192.168.200.11:8890` (the box's local address), not
its `100.x` address: no Tailscale encryption on the box's two small CPUs, and under 5 ms. Changing the address asks for
the store password again (`sudo cat /srv/maiki/secrets/store-password` on the box), by design. Keep the `100.x`
address only for an app server that is not on the property's network (below). The app keeps up to 32 connections
to the box open and drops idle ones after 4 s, before the store's own 5 s.

Films are streamed by the app, so each film crosses the property's internet line twice: once up to the cloud server
and once back down to the TV. Sending TVs straight to the box would need the box to have a certificate that the TVs
trust. That is a later step.

## Safety

- The address must be on the property's own network or its Tailscale network (a private address). It is resolved
  once, redirects are never followed, and every call has a time limit.
- The address and password are sealed with the master key and never sent to a browser.
- Every call from the app is signed with the store password: the time, a one-time nonce and the body's SHA-256. The
  store refuses a stale time, a changed body and anything it has seen before.
- Play links are signed, name one file, and expire.
- Paths never leave their folder. The store keeps `MAIKI_DISK_RESERVE_MB` (default 2048) free.
- Saving and removing the media server needs a fresh sign-in (step-up) and is audited, and so is every test.
