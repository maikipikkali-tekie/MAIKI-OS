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
   This creates `maiki-media` with 2 processors, 2 GB of memory, a 20 GB system disk and a 100 GB data disk (both
   disks grow as they fill), with one card on `MaikiLAN` and one on `InternalNet`. The VM starts by itself with the PC.

   Add `-PinAppVm` to fix the app VM's card IDs as well. That switches the app VM off for about a minute; it asks first.
2. **Install Ubuntu Server** in the window that opens:
   - tick *Install OpenSSH server*;
   - choose your own user name and password;
   - install onto the **20 GB** disk and leave the 100 GB disk empty.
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

**The relay on the app server:** after the box's relay is registered, start the app VM without `--profile relay`. Its
test recordings are not moved.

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
