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
   - **Leave as they are:** `MAIKI_DEV_LOGIN=0`, `MAIKI_PAYMENT_SIMULATOR=0`, `MAIKI_TRUST_PROXY=1` and `MAIKI_MODULES_OFF=media,vision`.

The server refuses to start, and says why, if `NODE_ENV=production` is combined with any of:
- demo sign-in on;
- a missing or short secret;
- SQLite;
- `MAIKI_SEED=demo`.

## 4. Start
```sh
cd /opt/maiki/deploy
docker compose --env-file .env.production up -d --build
docker compose --env-file .env.production logs -f app     # wait for "listening on http://localhost:4000"
curl https://maiki.example.co.ke/v1/health                 # {"status":"ok",...}
```

A new database starts **clean**: only the platform admin (`u_admin`), the support teams (L1/L2/L3) and the SLA deadlines. There is no demo property, no demo people and no made-up payment secrets.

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

## 6. Backups and a restore drill
- **Database:**
  - the provider's daily backups and point-in-time restore;
  - also a weekly copy kept somewhere else: `pg_dump -Fc "$DATABASE_URL" > maiki-$(date +%F).dump`.
- **Files:** the `maiki-data` Docker volume (ticket photos, push keys). Snapshot it with the server's disk snapshots, or copy it:
  ```sh
  docker run --rm -v deploy_maiki-data:/data -v $PWD:/out alpine tar czf /out/maiki-data-$(date +%F).tgz -C /data .
  ```
- **Restore drill, once before go-live:**
  1. Restore last night's database into a new database.
  2. Start a second copy of the app against it, on a staging domain.
  3. Sign in and open a ticket with a photo.
  4. Write down how long it took.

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
