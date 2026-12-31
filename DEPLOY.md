# Deploying Maiki OS (pilot: 1–5 properties)

What runs:

```
visitors ──HTTPS──> Caddy (certificates, compression) ──> Maiki OS app (one Node process, API + web apps)
                                                              │            └─ /data volume: ticket photos, push keys
                                                              └─TLS──> managed PostgreSQL 16 (backups, point-in-time restore)
```

- **One app process.** Live updates, timers and rate limits live in its memory: do not run two copies until that is shared (see "Later").
- **TV & media and CCTV are paused** for the pilot (`MAIKI_MODULES_OFF=media,vision`). They need equipment on each property's own network, which a cloud server cannot reach.

## 1. What you need
- **A Linux server** (2 vCPU, 4 GB RAM, 40 GB disk) with Docker and the Compose plugin. Ports 80 and 443 must be open to the internet.
- **A domain name** (e.g. `maiki.example.co.ke`) whose DNS A/AAAA record points at that server.
- **A managed PostgreSQL 16** in the same region, with automatic backups and point-in-time restore.
- **The region:** closest to Kenya that your data-protection advice allows. Kenya's Data Protection Act covers guest and staff data, so check whether it must stay in Kenya. If not, the South Africa regions of the large clouds are close.

## 2. The database
Connect to the managed database as its admin user and create the app's own role. The app must **not** connect as a superuser or a role with `BYPASSRLS`: row-level security keeps each property's data apart, and those roles skip it.

```sql
CREATE ROLE maiki_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '<long random password>';
CREATE DATABASE maiki OWNER maiki_app;
\c maiki
ALTER SCHEMA public OWNER TO maiki_app;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
```

Then apply the base schema **as `maiki_app`**, so it owns the tables. Later updates migrate themselves when the app starts.

```sh
psql "postgresql://maiki_app:<password>@<db-host>:5432/maiki?sslmode=verify-full" -f server/db/schema.postgres.sql
```

Some providers sign their database certificate with their own authority (AWS RDS, for example). In that case download their CA bundle to `/data/keys/db-ca.pem` and set `NODE_EXTRA_CA_CERTS` (see step 3).

**Before go-live, prove the real driver once.** This is the one path never run during development: the `pg` package with TLS and SCRAM.
- Run it from a development machine against a **scratch** PostgreSQL server, never the production database: the tests create and drop databases.
- You need `psql` and a user allowed to create databases.

```sh
cd server
PGHOST=<scratch-host> PGUSER=<admin> PGPASSWORD=<pw> PGSSLMODE=verify-full \
PG_TEST_URL=postgresql://<admin>:<pw>@<scratch-host>:5432 MAIKI_PG_MINI=0 npm run test:pg
```

## 3. Settings
1. Copy the project to the server, e.g. to `/opt/maiki`.
2. Create your settings file:
   ```sh
   cd /opt/maiki/deploy
   cp .env.production.example .env.production
   chmod 600 .env.production
   ```
3. Fill it in:
   - **`MAIKI_DOMAIN` and `MAIKI_APP_URL`:** your web address.
   - **`DATABASE_URL`:** the `maiki_app` connection, with `?sslmode=verify-full`.
   - **`MAIKI_SESSION_SECRET` and `MAIKI_MASTER_KEY`:** 32+ random characters each. Make each with:
     ```sh
     node -e "console.log(require('crypto').randomBytes(36).toString('base64url'))"
     ```
     **Store `MAIKI_MASTER_KEY` in your password manager as well.** It encrypts sign-in secrets, so without it a restored database cannot check authenticator codes. Never put it in the same place as database backups.
   - **`MAIKI_SEED_PASSWORD`:** the first password for the platform admin. Leave it empty and one is printed once in the logs.
   - **Email (`MAIKI_SMTP_HOST`, `MAIKI_SMTP_USER`, `MAIKI_SMTP_PASSWORD`, `MAIKI_MAIL_FROM`):** lets staff who lost their phone sign in with a code sent to their confirmed email. Use any SMTP provider, with a mailbox made for this server only. Port 587 uses STARTTLS; for port 465 set `MAIKI_SMTP_SECURE=tls`. Type the password here on the server, never in a chat or an email. Without these, staff who lose their phone need a recovery code or an admin.
   - **Mobile money:** in this version only the providers' sandboxes can be connected, on a staging box, with `MAIKI_PAYMENT_SITES` and `MAIKI_PAYMENTS_SANDBOX=1` (docs/commissioning.md, section 2). Leave both unset on the live server: bills there are paid at the desk or the bank.
   - **Leave as they are:** `MAIKI_DEV_LOGIN=0`, `MAIKI_PAYMENT_SIMULATOR=0`, `MAIKI_TRUST_PROXY=1` and `MAIKI_MODULES_OFF=media,vision`.

The server refuses to start, and says why, if `NODE_ENV=production` is combined with any of:
- demo sign-in on;
- a missing or short secret;
- SQLite;
- `MAIKI_SEED=demo`.

## 4. Start
```sh
cd /opt/maiki/deploy
docker compose --env-file .env.production build app
bash security-gates.sh preflight                           # the settings: no demo settings, and what to improve
docker compose --env-file .env.production up -d --build
docker compose --env-file .env.production logs -f app     # wait for "listening on http://localhost:4000"
curl https://maiki.example.co.ke/v1/health                 # {"status":"ok",...}
```

A new database starts **clean**: only the platform admin (`u_admin`), the support teams (L1/L2/L3) and the SLA deadlines. There is no demo property, no demo people and no made-up payment secrets.

### Security gates: before go-live, and after each upgrade
```sh
bash security-gates.sh            # all three; or: preflight | live | zap
```
1. **preflight** reads `.env.production`. It fails on the settings the server refuses to start with. It also lists warnings, for example `MAIKI_TRUST_PROXY` not set, off-site backups not set up, or a key that looks made up. It never prints a value.
2. **live** checks the site from outside, as a browser sees it:
   - a trusted certificate with 14 or more days left (Caddy renews it; a short one means renewal is failing);
   - TLS 1.2 or newer, with 1.0 and 1.1 refused;
   - plain http sent on to https;
   - HSTS, the content-security policy and the other headers on pages and API answers;
   - no software version given away.
3. **zap** runs the OWASP ZAP baseline scan (Docker image `ghcr.io/zaproxy/zaproxy:stable`) against your domain only. It is passive: it looks at the answers, it does not attack. The report goes to `deploy/zap/zap-report.html`.
   - Any warning fails the gate. Fix it, or accept it in `deploy/zap-rules.tsv` with the rule id, `IGNORE` and the reason.
   - The scan makes many requests, and Maiki may block the scanner's address as probing. If the report shows `403`s, lift the block (`bash unblock.sh <address>`) and run the scan from an address listed in `MAIKI_NEVER_BLOCK` for that run.

Also, on a developer machine before each release: `npm audit --omit=dev` (at the repository root, 0 vulnerabilities expected) and `npm run test:e2e` (the end-to-end journeys).

**Before real guests and payments,** have an independent penetration test done: sign-in and recovery, isolation between properties, guest codes, payment callbacks and uploads. These gates catch configuration mistakes, not every flaw in the code.

## 5. First sign-in and set-up
1. Open `https://<your domain>/`.
2. Sign in as `u_admin` with the first password.
3. Scan the QR code with an authenticator app (admins must use one) and **save the eight recovery codes** in a password manager. Then choose
   your own password.

   **Locked out?** On the sign-in page, **Forgot password?** takes an authenticator code and one recovery code. If you have neither, run this on the server:
   ```sh
   bash deploy/reset-admin.sh                    # forgotten password: prints a temporary one
   bash deploy/reset-admin.sh --authenticator    # lost phone as well: also sets up a new authenticator
   ```
   The app stops for a few seconds. Both are recorded in the audit trail. Add a second super admin early, so this is rarely needed.

   **Blocked?** After repeated failed sign-ins from one network, the app blocks that *address* for 30 minutes, whoever
   is signed in. The message says when it ends. To lift it sooner, run on the server:
   ```sh
   bash deploy/unblock.sh                  # lift every block
   bash deploy/unblock.sh <address>        # lift one
   ```
   `MAIKI_NEVER_BLOCK` lists addresses or ranges that are never blocked automatically (alerts and account lockouts still
   apply). Keep it empty on a real server. The test VM sets it to `private`, because your PC's address there changes.
4. **Admin → Add property:** for each pilot property, with its floors, rooms and internet links. Each property gets its own random payment-callback secrets.
5. **People:** add each property's manager, front desk and housekeeping, and Maiki's own service-desk staff and technicians.
6. **Admin → Teams:** put each person in their support team, so tickets reach them.
   - **Central teams** (L1 service desk, L2 engineers, L3 platform) take Maiki **Technicians** and reach every property.
   - Each property's **on-site team** takes that property's manager, front desk and housekeeping. A property admin can
     manage their own on-site team.
   - The first person added becomes the **lead** (they hand out work and get escalations). Use **Make lead** to change it.
     A team with people always keeps a lead.
   - It applies at once; no restart. Removing someone hands their open tickets back to the team's queue.
7. **Prices & setup:** room rates and facilities, then work through each property's set-up checklist.
8. **SMS / WhatsApp alerts:** they stay `log` (printed only) until you have Africa's Talking and Meta accounts. Then set the provider keys and send yourself a test alert.

## 6. Backups and disaster recovery

**Targets:**
- lose at most **24 hours** of data (one backup a night);
- be running again within **2 hours** of losing the server.

### What is backed up, and where
`deploy/backup.sh --nightly` makes a backup every night at 02:30. Each backup holds:
- the database (`pg_dump`);
- the files in the `maiki-data` volume: ticket photos, camera frames and push keys.

The TV film library (`uploads/media`) is left out, because it is large and the property still has the original files. To include it, set `MAIKI_BACKUP_MEDIA=1` in `.env.production`, but only on a disk with room for seven copies of it.

Before writing anything, the script checks that the backup fits and still leaves `MAIKI_DISK_RESERVE_MB` (2048) free for the database. If it doesn't fit, no backup is made, the reason is recorded as a failed backup, and the super admins are told. A run that fails for any reason deletes its unfinished copy first. On the test VM a backup with the films filled the disk and stopped PostgreSQL.

The script then checks each backup before calling it good: it loads the copy into a scratch database and compares every table's row count.

| Copy | Where | Kept |
|---|---|---|
| On the server | `/var/backups/maiki` | the last 7 |
| Off-site, encrypted | object storage at **another company** than the server | 7 daily, 4 weekly (Sundays), 3 monthly (the 1st) |

Every run writes `status.json`, whether it succeeded or failed. The **Admin** page then shows the age of the last good backup, the off-site state and the last restore drill.

If a backup fails, or the last good one is more than 26 hours old, every super admin gets an inbox and push alert, at most once a day per problem. To check the same from the shell (it exits with 1 and says why):

```sh
sudo bash deploy/backup.sh --health
```

Point your uptime monitor at that command too.

### Keys: two, kept apart, never on the server's disk
- **`MAIKI_MASTER_KEY`** (in `deploy/.env.production`) encrypts sign-in secrets. Backups do not contain it. Without it, nobody's authenticator works after a restore. Keep it in your password manager.
- **The age private key** (`AGE-SECRET-KEY-1…`) decrypts the off-site copies. Only its public half (`age1…`) is on the server. Keep it as a separate entry in your password manager, and also on paper somewhere away from the server. **Without it the off-site copies cannot be read.**

### Set up off-site copies (once)
Any storage that rclone supports works. Backblaze B2 is shown here (10 GB free).
1. **On your own PC:** install age and run `age-keygen -o maiki-backup.key`.
   - Store the `AGE-SECRET-KEY-1…` line as described above, then delete the file.
   - Note the `Public key: age1…` line.
2. **In B2:**
   - Create a **private** bucket, for example `maiki-backups`.
   - Create an application key limited to that bucket, with read, write and delete rights. Delete is needed to remove old copies.
3. **On the server:** run `rclone config`.
   - Choose `n` (new remote), name it `b2maiki`, type `b2`, and paste the key ID and the application key. Type them in yourself; never put them in a chat.
   - Check it with `rclone lsd b2maiki:`.
4. **In `deploy/.env.production`**, set these two lines:
   ```
   MAIKI_OFFSITE_REMOTE=b2maiki:maiki-backups/<this-server's-name>
   MAIKI_AGE_RECIPIENT=age1...
   ```
5. **Test it, then make a real backup:**
   ```sh
   sudo bash deploy/backup.sh --offsite-test
   sudo bash deploy/backup.sh
   ```
   The backup should end with `Off-site: off-site copy in …`.

### Restore drill: before go-live, then every quarter
```sh
sudo bash deploy/drill.sh --latest-offsite
```
The drill:
1. asks for the age private key (typed in, not saved);
2. downloads and decrypts the newest off-site copy;
3. loads it into a throwaway database and app on a private network, with SMS, WhatsApp, push and hardware switched off;
4. checks the row counts, the app's health, that `MAIKI_MASTER_KEY` opens every authenticator, and that every stored photo and file is there unchanged;
5. removes everything it made.

The time it took is written to `/var/backups/maiki/drills.log` and shown on the Admin page.

**Record your first time here:** ______ minutes. It must stay well under the 2-hour target, which also includes setting up a new server (`vm-up.sh`).

### Bringing a backup back for real
- The steps are under "Move to a real server" below.
- Use `deploy/restore.sh` with the old server's `MAIKI_MASTER_KEY`.
- For an off-site copy, decrypt it first on a machine that has the key: `age -d -i maiki-backup.key -o maiki.tgz maiki-….tgz.age`.

### With a managed PostgreSQL instead (later, for real clients)
- Use the provider's daily backups and point-in-time restore.
- Still keep the files volume and a weekly `pg_dump -Fc` at another company.
- Run the drill against a copy restored by the provider.

## 7. Upgrades and rollback
```sh
cd /opt/maiki && <copy in the new version>
docker tag maiki-os:latest maiki-os:previous                 # keep the running version
cd deploy && docker compose --env-file .env.production up -d --build
```
- Database migrations run by themselves at start-up and only move forwards.
- **To roll back:**
  1. Restore the database to just before the upgrade (point-in-time restore).
  2. Run the previous image: `docker tag maiki-os:previous maiki-os:latest && docker compose --env-file .env.production up -d`.

## 8. Keeping an eye on it
- **Uptime:** an uptime check on `https://<domain>/v1/health` every minute, alerting you by SMS or email.
- **Disk space:** the database and the photos volume.
- **Logs:** `docker compose logs app`. Every sensitive action is also in the portal's **Audit & security** page, with threat alerts.

## 9. Turning TV & media or CCTV back on
1. Remove the name from `MAIKI_MODULES_OFF`.
2. Restart:
   ```sh
   docker compose --env-file .env.production up -d
   ```

Their pages, permissions and background work come back, and nothing was lost meanwhile.

Real cameras and room TVs sit on each property's own network, so plan a small on-site box per property for them, linked to this server over a VPN.

### The media server (a box per property for films and recordings)
Films, uploads and camera recordings can live on a second machine, so a full media disk never stops the app or its
database. On this PC it is a second Hyper-V VM, made by `deploy/create-media-vm.ps1` and set up with
`deploy/media-box/setup.sh`. In the portal: **TV & media › TV settings › Media server**, and the box as the **Site relay**.
Old uploads move with `scripts/move-media-to-store.js` (SHA-256 checked). The full steps are in [docs/media-server.md](docs/media-server.md).

## 10. Network collector (accurate network figures)
Maiki shows a property's network (equipment, every device with its VLAN, traffic per port, VLAN and device, and the internet links)
from a small collector on the property's own box. Until one is installed, the Network page says "not measured yet": a real server
never makes network figures up, and automatic failover waits for real readings.
1. In the portal as Platform Admin: **Network → Collector → Set up the collector**. Copy the password (shown once).
2. On the property's box, follow [deploy/network-collector/README.md](deploy/network-collector/README.md): switch on SNMP read-only
   (v3 where the equipment has it) for the box's address only, install the collector, put the password in
   `/etc/maiki/network-password`, list the equipment in `/etc/maiki/network.json`, run `--check`, then start `maiki-network`.
   `--check` says for each device whether it answered, its brand, and what to change on it where something is missing.
   Cisco, Huawei, TP-Link, Ubiquiti and other brands are handled, including Cisco's per-VLAN MAC tables and SNMP v1 equipment.
   For a MikroTik, `node collector.js --discover` finds it on the network and `--mikrotik-setup <address> --save` prints the
   RouterOS commands for a read-only SNMP v3 user (keys made on the box, never sent to Maiki) and adds it to the settings.
3. Within two minutes the Collector tab shows "Collector reporting". Equipment that stops answering gets a ticket after 5 minutes;
   a collector quiet for 15 minutes gets one too (`journalctl -u maiki-network` on the box shows why).

To change the password: **Make a new password**, then replace the file on the box and `sudo systemctl restart maiki-network`.

## Later, past about 5 properties
- **Run two or more app copies:** share the sign-out cache, the rate limits and the live-update streams first, through Redis or PostgreSQL. Then run several copies behind a load balancer.
- **Photos:** move them to object storage (S3-compatible).
- **Each property:** an on-site box that keeps working through internet outages and syncs to the centre.

## Staging box with its own database
For a test server without a managed database:

```sh
docker compose --env-file .env.production --profile local-db up -d --build
```

Set `POSTGRES_PASSWORD` and `MAIKI_APP_PASSWORD` in `.env.production`, plus:

```
DATABASE_URL=postgresql://maiki_app:<MAIKI_APP_PASSWORD>@db:5432/maiki?sslmode=disable
```

`deploy/pg-init.sh` creates the `maiki_app` role and the schema the first time.

When this server is on the property's own network it can also be the CCTV and TV site relay: `sh deploy/relay-setup.sh <property id>`, then add `--profile relay` to the `up` commands. See [docs/cctv-tv-enable.md](docs/cctv-tv-enable.md).

### Load test on the staging box (before go-live)
Make the volume data and the load-test accounts on the staging database, then run the pilot's peak against it from another machine: 300 live connections and 40 requests a second for 2 minutes.

Use a staging database of its own (above), never the live one. The seed copies room types from the demo property, and a production server will not create that. So start the app once on the empty staging database in development mode, then as normal:

```sh
docker compose --env-file .env.production --profile local-db run --rm -e NODE_ENV=development -e MAIKI_SEED=demo app   # stop it (Ctrl+C) once it says it is listening
docker compose --env-file .env.production --profile local-db up -d
docker compose --env-file .env.production exec -e MAIKI_LOAD_PASSWORD -e NODE_ENV=development app node scripts/seed-volume.js --staff 12
MAIKI_LOAD_PASSWORD=... node server/scripts/loadtest.js --base https://<staging domain>    # on the load machine
```

- These Docker steps have not been run yet: this PC has no Docker. Check them on the first staging run.
- Type `MAIKI_LOAD_PASSWORD` in each shell. Make one up for the test (12+ characters), never a real person's.
- For the run, set `MAIKI_LIVE_PER_IP=300`, `MAIKI_API_RATE=3000` and `MAIKI_LOGIN_RATE=100`, and put the load machine's address in `MAIKI_NEVER_BLOCK`. Put all four back afterwards.
- The seed refuses `NODE_ENV=production`. The `-e NODE_ENV=development` above applies to the seed alone, so the app keeps running as in production. Never seed the live server: this is invented data.

All seven targets must pass. Write the result in `docs/phase-15.md`, which also explains each target.

## Rehearsal on a Windows PC (Hyper-V VM)

The same setup in an Ubuntu VM with its own PostgreSQL. For trying things out, not for guests: only this PC can reach it.

1. **Turn on Hyper-V** (PowerShell as Administrator), then restart the PC:
   ```powershell
   Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V -All
   ```
2. **Create the VM.** Save the Ubuntu Server 24.04 ISO as `E:\VMs\ubuntu.iso`, then in PowerShell as Administrator:
   ```powershell
   & "E:\MAIKI OS\maiki-os\deploy\create-vm.ps1"
   ```
   It makes a VM with 2 processors, 3 GB of memory and a 40 GB disk on E:, and opens its screen. In the Ubuntu installer
   keep the defaults and tick **Install OpenSSH server**. After the restart, sign in and run `hostname -I`: the first
   address is `<vm-ip>` below.
3. **Copy the project** from Git Bash on Windows:
   ```sh
   cd "/e/MAIKI OS"
   tar --exclude=node_modules --exclude=.git --exclude=dist --exclude='*.db*' --exclude='.maiki-*' --exclude='.env' --exclude='.env.production' --exclude=maiki-os/server/uploads --exclude=maiki-os/server/media -czf /e/VMs/maiki.tgz maiki-os
   scp /e/VMs/maiki.tgz <user>@<vm-ip>:
   ```
4. **Install and start** in the VM (`ssh <user>@<vm-ip>`):
   ```sh
   tar xzf maiki.tgz && bash maiki-os/deploy/vm-up.sh
   ```
   `vm-up.sh` installs Docker, writes `.env.production` with new random secrets, builds and starts everything, then prints the
   first `u_admin` password and the line for step 5. Running it again keeps the settings and data; do that after copying
   a newer version of the project.
5. **Name the VM on Windows.** Open Notepad as Administrator and add the printed line to `C:\Windows\System32\drivers\etc\hosts`:
   ```
   <vm-ip> maiki.internal
   ```
   Use the name, not the bare address: Caddy makes its own certificate for `.internal` names. The VM's address can change
   when Windows restarts; then change only this line.
6. Open `https://maiki.internal`, accept the certificate warning, and go on with step 5 (First sign-in and set-up).

The database passwords are only read when the database is first created. To wipe the VM's data and start over, in `deploy/`:
run `docker compose --env-file .env.production --profile local-db down -v`, then delete `.env.production`, then run `vm-up.sh` again.

## Test on the internet from the VM
Testers reach the VM through **Tailscale Funnel**: a fixed HTTPS address like `https://maiki.<your-network>.ts.net`, with no
domain and no router changes. They install nothing. Only the web app is exposed; SSH and the database stay private.
For tests only: use made-up guest names and phone numbers. It is online only while this PC is on, and Funnel has a speed limit.

1. Open `https://maiki.internal`, sign in as `u_admin`, choose your own password, set up the authenticator and save the recovery codes.
2. Make a free account at https://tailscale.com. In its admin page, under **DNS**, switch on **MagicDNS** and
   **HTTPS Certificates** (Funnel refuses without them; `go-online.sh` tells you if they are off).
3. In the VM:
   ```sh
   bash ~/maiki-os/deploy/go-online.sh          # shows links to open the first time, then the public address
   bash ~/maiki-os/deploy/backup.sh --nightly   # a checked backup now and every night
   ```
   `go-online.sh` refuses if demo sign-in is on or `u_admin` is not set up. It also checks from outside that the app sees
   each visitor's own address, and goes offline again if it does not.
4. In the Tailscale admin page, open this machine's menu and choose **Disable key expiry**.
5. On Windows, in PowerShell **as Administrator**, keep the VM running and `maiki.internal` pointing at it, even after its address changes:
   ```powershell
   & "E:\MAIKI OS\maiki-os\deploy\keep-vm-on.ps1"       # add -VmAddress 192.168.200.10 after the fix below; -Undo puts the earlier settings back
   ```
6. Add a test property and one account per tester (**Admin → Add property**, then **People**).
7. Check from a phone on mobile data: sign in, raise a ticket, and see it appear on the PC without refreshing. In
   **Audit & security** the phone must show its own address, not one starting with `172.` or `10.`.

`bash ~/maiki-os/deploy/go-online.sh --off` takes it off the internet.

**Site down after the VM restarts?** (`docker ps` shows `deploy-caddy-1` as `Created`, not `Up`, and its log says
"failed to bind host port 0.0.0.0:443/tcp: address already in use".) Funnel listens on port 443 on the VM's Tailscale
address and passes the public site to Caddy on `127.0.0.1:8088`. Caddy normally takes 443 on every address, so whichever
of the two starts second fails. After a restart that is often Caddy, which takes the public site down too. Fix it once:
make Caddy take 80 and 443 only on the VM's own addresses and leave the Tailscale address to Funnel.
1. In the VM, list its addresses: `ip -4 addr show | grep -oE "inet [0-9.]+"`. Keep `127.0.0.1` and the LAN ones
   (such as `192.168.200.10`). Leave out the Tailscale one (`100.…`) and Docker's (`172.…`).
2. Create `~/maiki-os/deploy/docker-compose.override.yml`, with one set of three lines for each address you kept:
   ```yaml
   # This machine only. Caddy takes 80/443 on these addresses; Tailscale Funnel keeps 443 on the Tailscale address.
   services:
     caddy:
       ports: !override
         - "127.0.0.1:80:80"
         - "127.0.0.1:443:443"
         - "127.0.0.1:443:443/udp"
         - "192.168.200.10:80:80"
         - "192.168.200.10:443:443"
         - "192.168.200.10:443:443/udp"
         - "127.0.0.1:8088:8088"      # keep this line: Funnel reaches the site through it
   ```
   Docker Compose reads this file by itself next to `docker-compose.yml`. Copying a new package over the project
   leaves it alone, because the package does not contain it.
3. In `~/maiki-os/deploy`, start Caddy again:
   `docker compose --env-file .env.production --profile local-db up -d --no-deps caddy`, then
   `curl -sk --resolve maiki.internal:443:127.0.0.1 https://maiki.internal/v1/health` must answer `"status":"ok"`.

If the VM's LAN address changes, add the new one to the file, or `maiki.internal` stops answering on the home network.
Deleting the file goes back to the normal setup.

**VM has no internet?** (`go-online.sh` says Tailscale is `NoState`, its log says "network is unreachable" or "context
deadline exceeded".) Usually another Hyper-V network on Windows uses the same range as the home network, so the
VM's answers never come back. Fix it once, and the VM also gets a fixed address, **192.168.200.10**:
1. On Windows, PowerShell **as Administrator** (add `-DryRun` first to only see what it would change):
   `& "E:\MAIKI OS\maiki-os\deploy\fix-vm-network.ps1"`. It moves the clashing network to 192.168.200.0/24, adds a
   second network card to the VM and points `maiki.internal` at 192.168.200.10. A record goes to `deploy\fix-vm-network.log`.
2. In normal PowerShell: copy the package as usual, then
   `ssh -t pikkali@maikios.mshome.net "tar xzf maiki.tgz && sudo bash maiki-os/deploy/vm-static-ip.sh"`. It ends with
   "OK … the internet answers" (`--undo` removes it).
3. From then on use `ssh pikkali@192.168.200.10`, and run `keep-vm-on.ps1 -VmAddress 192.168.200.10` if you use it.
4. Still no internet? Windows' own NAT may have stopped working (`sc.exe query winnat` says `STOPPED`, exit code 1168; seen
   after a power cut). Connect the VM straight to the router instead, PowerShell **as Administrator**:
   `& "E:\MAIKI OS\maiki-os\deploy\vm-to-lan.ps1"` (`-Undo` takes it back), then run `vm-static-ip.sh` in the VM again. The PC
   needs a network cable. Other devices on the home network can then reach the VM's SSH and web ports, so keep its
   password strong. `maikios.mshome.net` stops working; use 192.168.200.10.

**After a power cut** the app comes back by itself if:
- the PC switches itself on: in its BIOS/UEFI set-up, set **After Power Loss** to **Power On** (names differ by maker);
- the VM starts with Windows: `keep-vm-on.ps1 -VmAddress 192.168.200.10` has been run;
- the VM's internet does not depend on Windows' NAT: `vm-to-lan.ps1` has been run (step 4 above).

A small UPS avoids the cut in the first place. Copy backups to another machine: the nightly ones sit on this same PC.

## Move to a real server
This carries the data of the VM (or any server with the bundled database) to another one.

1. On the old server: `bash deploy/go-online.sh --off`, then `bash deploy/backup.sh`. Copy the file it names, and the project, to the new server.
2. On the new server: `MAIKI_DOMAIN=<your domain> bash maiki-os/deploy/vm-up.sh`. The domain must already point there.
3. Put the **old** server's `MAIKI_MASTER_KEY` in `deploy/.env.production`. Without it nobody can use their authenticator.
4. `bash deploy/restore.sh <backup file>`. It loads and checks the backup first; only then does it replace the new server's data.
5. Sign in, check a ticket with a photo, then set `bash deploy/backup.sh --nightly` there too. Copy backups to a second place.

For real clients, do not move the test data: start clean with a managed PostgreSQL, from step 1 of this guide.

**With a media server** ([docs/media-server.md](docs/media-server.md)): it stays where it is. Join the new server to the
same Tailscale network; the media server's `100.x` address in the portal does not change. On the box, put the new app
address in `deploy/media-box/.env` (`MAIKI_APP_URL=`) and run `sudo docker compose up -d` there. The films are not in
the app's backups, because they are on the box: copy `/srv/maiki/library` and `/srv/maiki/uploads` somewhere safe too.
