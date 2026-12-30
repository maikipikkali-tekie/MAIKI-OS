# Installing Maiki OS on a server

This puts Maiki OS on one Linux server, with an **empty database**. Nothing is made up: no demo property, no demo
people, no demo payments. The only account at the start is the platform admin, `u_admin`, and you set it up in
[SETUP.md](SETUP.md).

Tick the boxes in [CHECKLIST.md](CHECKLIST.md) as you go. [DEPLOY.md](DEPLOY.md) has the longer explanations
(managed databases, backups, upgrades, the test VM).

## What you need

| Item | Size or detail |
|---|---|
| Server | Ubuntu Server 24.04, 2 processors, 4 GB memory, 40 GB disk or more (add space if you will record CCTV) |
| Network | ports 80 and 443 open to the people who will use it; SSH for you only |
| Name | a domain such as `maiki.yourcompany.co.ke` pointing at the server; or, on a private network only, a name like `maiki.internal` |
| Your PC | Git Bash (or any shell with `git`, `ssh` and `scp`) |
| Password manager | for the master key, the backup key and the admin's recovery codes |

## 1. Make the package on your PC

The package is made from the committed code only, so no database, upload, password or settings file can slip in.

```sh
cd "/e/MAIKI OS 2026"
git status                       # must say "nothing to commit"; commit or undo changes first
git archive --format=tar.gz --prefix=maiki-os/ -o /e/maiki.tgz HEAD
```

## 2. Copy it to the server

```sh
scp /e/maiki.tgz <user>@<server>:
ssh <user>@<server>
```

## 3. Install and start

On the server:

```sh
tar xzf maiki.tgz
MAIKI_DOMAIN=<your domain> bash maiki-os/deploy/vm-up.sh
```

`vm-up.sh` does all of this, and is safe to run again later (it keeps the settings and the data):

1. installs Docker, `age` and `rclone` if they are missing;
2. writes `maiki-os/deploy/.env.production` with new random secrets (session secret, master key, database passwords),
   readable by its owner only;
3. builds the app and starts it with its own PostgreSQL 16 database and Caddy for HTTPS;
4. waits until the app answers, then prints the **first password for `u_admin`**. It is shown once. Write it down
   for [SETUP.md](SETUP.md).

The app's database is created empty, and the app connects as a limited user (`maiki_app`) so row-level security
keeps each property's data apart.

## 4. Settings to check before anyone else uses it

Open `maiki-os/deploy/.env.production` on the server (`nano maiki-os/deploy/.env.production`). Never copy its
values into a chat, an email or a ticket.

| Setting | What to do |
|---|---|
| `MAIKI_MASTER_KEY` | copy it into your password manager now. Without it a restored backup cannot open sign-in secrets or guest details. Keep it away from the backups. |
| `MAIKI_NEVER_BLOCK` | `vm-up.sh` sets `private` (good for a test VM). On a real server, empty it, so nobody is exempt from automatic blocking. |
| `MAIKI_DEV_LOGIN`, `MAIKI_PAYMENT_SIMULATOR` | leave at `0`. The server refuses to start in production with demo sign-in on. |
| `MAIKI_MODULES_OFF` | `media,vision` keeps TV and CCTV off until each property has its on-site relay box ([docs/cctv-tv-enable.md](docs/cctv-tv-enable.md)). |
| `MAIKI_SMTP_HOST`, `MAIKI_SMTP_USER`, `MAIKI_SMTP_PASSWORD`, `MAIKI_MAIL_FROM` | optional: emailed sign-in codes for staff who lose their phone. Type the password on the server yourself. |

After a change, restart the app:

```sh
cd ~/maiki-os/deploy
sudo docker compose --env-file .env.production --profile local-db up -d
```

## 5. Check it works

```sh
cd ~/maiki-os/deploy
bash security-gates.sh preflight          # settings: fails on anything unsafe, never prints a value
curl -sk https://<your domain>/v1/health  # {"status":"ok",...}
bash security-gates.sh live               # from outside: certificate, TLS, headers (a public domain only)
```

## 6. Backups, the same day

```sh
sudo bash ~/maiki-os/deploy/backup.sh --nightly   # a checked backup now, then every night at 02:30
sudo bash ~/maiki-os/deploy/backup.sh --health    # says whether the last good backup is recent
```

Then set up the encrypted off-site copy and run a restore drill: [DEPLOY.md](DEPLOY.md), section 6. A backup kept only
on the same server is lost with the server.

## If something goes wrong

| What you see | What to do |
|---|---|
| `vm-up.sh` says "The app did not answer" | it prints the last log lines. Usually a setting: fix `.env.production` and run `vm-up.sh` again. |
| The server refuses to start and lists problems | each line names the unsafe setting. Fix it and start again. |
| Forgot the `u_admin` password, or lost the phone | `bash ~/maiki-os/deploy/reset-admin.sh` (add `--authenticator` for a lost phone). Recorded in the audit trail. |
| Your own address got blocked | `bash ~/maiki-os/deploy/unblock.sh <address>` |
| Site down after a restart, port 443 "already in use" | see DEPLOY.md, "Site down after the VM restarts?" |

## Using a managed PostgreSQL instead

For real clients a managed database (automatic backups, point-in-time restore) is better than the bundled one.
Follow [DEPLOY.md](DEPLOY.md) sections 1 to 4 instead of step 3 above. The rest of this guide stays the same.
