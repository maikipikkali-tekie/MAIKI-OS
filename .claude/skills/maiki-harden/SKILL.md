---
name: maiki-harden
description: Security hardening pass for Maiki OS. Finds and fixes the next most valuable weaknesses (auth, sessions, input handling, uploads, HTTP layer, audit integrity, detection and response), each with tests. Use for "harden", "make it unhackable", "security pass", "continue improving security", or when run on a loop.
---

# Maiki OS hardening pass

Goal: make the system as hard to break into as practical, one verified improvement at a time.
Each run picks the most valuable open items from the backlog below, implements them with tests,
and records what was done at the bottom of this file so the next run continues instead of repeating.

## Ground rules (do not skip)
- The repo is `e:\MAIKI OS\maiki-os` (npm workspaces: `server/` Node 22 plain http + SQLite/Postgres, `client/` React 19 + TS + Vite + Tailwind 4). It is a git repo: commit only when the user asks.
- Read before changing. Keep the existing style: plain-language comments, `HttpError`, `V.text/oneOf`, `perms.can`, `repo.audit` for every sensitive action, migrations in `server/db/migrations/NNN_name.{sqlite,postgres}.sql` (Postgres uses TIMESTAMPTZ).
- Never weaken anything that exists: strict CSP (no inline script/style), 404-not-403 for tickets you may not see, admin-only permissions, threat detectors and auto-block, EXIF stripping, hash-checked photo files.
- Never lock out the operator: loopback (127.0.0.1) is never blocked; any new block/lockout must have an admin way out and be audited.
- Never break the demo flows: `MAIKI_DEV_LOGIN=1` sign-in, the seeded users, `npm run dev`.
- Every change gets API tests (and browser checks when it touches UI). New suites use their own port (next free after 4310) and are added to the `test` script in `server/package.json`.
- **Run tests from the C: copy**: SQLite on drive E: is slow. Sync with
  `robocopy "E:\MAIKI OS\maiki-os\server" "C:\Users\BATCAVE INNIT\AppData\Local\Temp\claude\s\918063393322\scratchpad\maiki-copy\server" /MIR /XD node_modules uploads /XF *.db *.db-* /NFL /NDL /NJH /NJS`
  (and the same for `client` with `/XD node_modules` after `npm run build` in `client/`). Run each suite with `node --no-warnings test/test_X.js`; browser suite `test/test_ui.js` needs the built client. `EBUSY` on cleanup at the end of a suite on Windows is harmless; the `&&` chain in `npm test` stops on it, so run suites one by one.
- `npx tsc -b` and `npm run build` in `client/` must pass.
- Only stop processes you started. Do not restart the user's dev server; say it needs a restart.
- Update `server/README.md` (Security / Threat detection sections), `START-HERE.md` where users see a change, and the test counts in `README.md`, `START-HERE.md`, `server/README.md`.

## How to run a pass
1. Read the **Done log** at the bottom. Pick 3 to 6 open backlog items, highest severity first, that fit together.
2. For each: confirm the weakness in the code (quote the file and line to yourself), fix it, write the test that would have caught it.
3. Run every API suite plus the browser suite. Fix anything you broke. No item is done with a failing test.
4. Append to the Done log: date, items, files, new test counts. Add any new weaknesses you noticed to the backlog.
5. Report in plain words: what an attacker could do before, what stops them now, anything left open.

## Threat model (who we defend against)
- Internet attackers hitting the public API: credential stuffing, spraying, scanners, forged payment callbacks.
- Guests on the hotel Wi-Fi: same network as staff tablets; guessing room codes, poking other rooms' data.
- A stolen or shoulder-surfed staff session on a shared front-desk tablet.
- A curious or malicious insider with a low role trying to reach admin powers or other properties' data.
- Someone with brief access to the server's disk or a backup.

## Backlog (severity order; strike through or move to Done when finished)
### Critical / high
- (none open)

### Medium
- **Bigger common-password list**: `lib/passwords.js` has ~200 bases plus leet/tail normalisation; ship a hashed top-10k list (k-anonymity style prefix file) for better coverage.
- **Active sessions list**: show each person their signed-in devices (device, address, last seen) with "sign out this device".
- **Login anomaly → forced MFA**: after a `suspicious_login` or `new_device_privileged` alert, require MFA on that account's next request.
- **Sealed-name search at scale**: residents and stays are searched by opening every row of the property in the app (fine to a few thousand). Past ~5000 per property add a blind index (HMAC of the normalised name with a key derived from `MAIKI_MASTER_KEY`) for exact and prefix lookups.
- **Network collector password on the box**: it sits in a root-only file; consider binding it to the box (rotate on reinstall, warn when two boxes report with the same password from different addresses).
- **Local SQLite snapshots**: `db/backup.js` snapshots are not encrypted (production PostgreSQL backups already are, with age in `deploy/backup.sh`); encrypt them when a key is set.
- **Media library quota**: uploaded videos for Maiki Media (paused) have no per-property total yet, unlike ticket photos.
- **Rate limits survive restarts / multiple processes**: move counters to the database or document the single-process limit.

### Lower / polish
- Guest sessions: bind to the room code's expiry and revoke on check-out (verify), shorten idle timeout.
- Admin "panic button": block all non-loopback sign-ins except admins for N minutes during an active attack.
- Weekly security digest in the alert outbox: threat level, top attack paths, blocked addresses.

## Done log
- 2026-12-16 (before this skill): roles & permissions; audit trail with person/time/machine; threat detectors mapped to MITRE ATT&CK with attack paths, risk score, auto-block, admin response UI; Permissions-Policy, COOP/CORP, HSTS behind HTTPS; photo uploads with magic-byte check, EXIF/GPS stripping, file storage with SHA-256 verification; prices & setup permission. 475 API checks, 91 browser checks.
- 2026-12-16 (pass 1): HTTP limits (header size 431, max headers, header/request/keep-alive/idle timeouts, per-IP connection cap with loopback exempt, 414 long URLs, 405 unknown methods, 415 non-JSON bodies); safe body parsing (`lib/safejson.js`: prototype keys dropped, depth 8, 2000 values); session revocation (`users.token_version` + `tv` claim checked in `requireAuth`, bumped on password change, MFA/password reset, role/property change, disable, self "Sign out all my devices", admin "Sign out" on a person); step-up re-auth (`lib/stepup.js`, `sat` claim, 428 `step_up_required`, `POST /v1/auth/step-up` with password + TOTP, "Confirm it's you" dialog in the portal; on people, access, resets, unblock, prices & setup; dev sign-ins count as fresh only with MAIKI_DEV_LOGIN=1); payment callbacks (fixed-length constant-time compare, 5-min freshness window, replay refusal, invoice/provider must match the attempt, settled attempts can't be flipped); password choice (`lib/passwords.js`: common/leet/keyboard/name/user-ID/system-name, last 5 reused); hash-chained audit trail (`lib/auditchain.js`, `GET /v1/security/audit-verify`, "Verify integrity" button); trap paths and decoy accounts (alerts `honeypot` T1595.003 and `canary_account` T1078, auto-block). Migration 015. New suite `test/test_hardening.js` (port 4320). 549 API checks, 98 browser checks.
- 2026-12-25 (pass 2): keyed audit seal (`audit_log.row_mac`, HMAC from `secrets.derive("audit-chain")`, `audit.chain_sealed` marker anchors where seals become mandatory, so wiping seals is caught; `lib/auditchain.js`); revocation across processes (`userstate.refresh()` every `MAIKI_STATE_REFRESH_MS`=10 s, local changes win over older reads); Host check (`lib/hosts.js`, 421 `misdirected_request`, production default `MAIKI_DOMAIN` + `MAIKI_APP_URL` host, localhost always); webhook log indexes + hourly prune (`MAIKI_WEBHOOK_LOG_DAYS`=30, min 1); photo dimension check (PNG/JPEG/WebP headers, 12000 px side, 50 MP; 400 `image_too_large`) and per-ticket cap (30 staff / 10 guest; 409 `too_many_photos`). Verified guest sessions already revoke on check-out/code revoke (`routes/guest.js` `validateSession`). `npm audit`: 0 vulnerabilities. Migration 048. New suite `test/test_hardening2.js` (ports 4493/4494), 30 checks. 1630 API checks in 36 suites, 260 browser checks.
- 2026-12-25 (pass 2, continued): audit fingerprint emailed off the server daily (`lib/auditwitness.js`, `MAIKI_AUDIT_WITNESS_TO`/`_HOURS`, audited `audit.witness_sent`; `GET /v1/security/audit-verify?seq&hash` and the portal's "Emailed fingerprint" fields check it; a re-sealed rewrite by someone holding the master key is caught); active dispatches re-read across processes with the same local-change guard (`userstate.refresh`); guest Reception card translated. test_hardening2: 42 checks (33 on PostgreSQL). 1642 API checks, 262 browser checks.
- 2026-12-25 (pass 3): request bodies must declare `application/json` (a body with no Content-Type is now 415 too; every app, the relay box and payment providers send it); staff phones and queued-alert numbers sealed at rest with the master key (`lib/phone.js` `sealPhone`/`openPhone`, `notify.sealStoredPhones()` seals old rows at start, opened only to send or to mask; another key reads as "no number"); `/.well-known/security.txt` (RFC 9116, `MAIKI_SECURITY_CONTACT` or `security@` + `MAIKI_DOMAIN`, nothing published without a real contact, not a trap path); verified the security headers already reach pages, built files and security.txt (test added); photo space per property (`MAIKI_PROPERTY_UPLOAD_MB`, 2048; 409 `upload_quota_full`, audited). Verified TOTP secrets were already sealed and production backups already age-encrypted. test_notify's masking check now uses the real numbers (+1 check). New suite `test/test_hardening3.js` (ports 4504/4505, stand-in SMS 4506), 37 checks on both databases. 1824 API checks in 39 suites, 273 browser checks.
- 2026-12-27 (pass 3, devices): every app checked at 15 screen sizes (Android 360/412, iPhone SE/15/Max, iPad mini and Pro both ways, Android tablet, laptop to 4K) in Chromium and WebKit: no sideways scroll or clipped controls left. Fixes: phone header brand vs clock, technician job header at 412 px, Access table and note on phones/iPads, TV pairing at 4K, `zoom` on 2560+/3200+ screens, 36/24 px touch targets and 20 px checkboxes on touch screens. Playwright's Windows WebKit stops responding on any page with a service-worker fetch listener in desktop mode (even an empty one); device runs block service workers in WebKit (not an app bug). The Reports power-log browser check no longer depends on the date (it logs a staff switch first).
- 2026-12-27 (pass 4): guest and resident details sealed at rest (`lib/pii.js`: `residents` name/phone/email and `room_stays.resident`, AES-256-GCM with `MAIKI_MASTER_KEY`; old rows sealed at start; search, sorting, the board, finance search/account, room pages and the TV welcome open them in the app; another key reads as null). Network platform reports signed: HMAC-SHA256 with a per-property collector password (sealed, shown once, step-up and audited to create/rotate/remove), 5-minute window, replay refusal, 30/min, 4 MB, every field bounded, refusals audited `network.report_refused`; equipment SNMP passwords never leave the box. Production no longer shows simulated internet readings (only real stored ones; automatic failover waits for readings under 5 minutes old). New suites `test/test_hardening4.js` (4507/4508, 35 checks) and `test/test_network2.js` (4509/4510, SNMP stand-ins on UDP 16161-16163, 70 checks), both on both databases. Fixed on the way: a TV channel's day stopped after 5000 entries, so picture channels went blank late in the evening (now 40000, enough for a day of 3-second pictures; 4 checks in test_media). Two checks that failed only just after midnight (test_vision2 asked for today's recordings made 3 hours ago; the browser timeline check wanted a moment over an hour ago) now ask for the right day and the exact moment clicked. The simulated network's first day of history is written as traffic points only (26 s to 4 s on PostgreSQL for the first look, and no made-up internet readings). 1933 API checks in 41 suites, 285 browser checks.
