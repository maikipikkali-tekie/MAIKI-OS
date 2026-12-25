# Phase 15 deployment and recovery

## Release checks

Use Node 22.13 or newer and install the locked workspace dependencies and Playwright Chromium. Run these commands from the repository root against test fixtures, with production credentials and hardware configuration unset.

```sh
npm run build
npm test
npm run test:finance --workspace @maiki/server
npm run test:readiness --workspace @maiki/server
npm run test:hardware --workspace @maiki/server
npm run test:ui --workspace @maiki/server
npm run test:e2e --workspace @maiki/server
npm audit --omit=dev
```

The readiness suite checks schema parity, the security gates (settings preflight and live check), backup health and the backup scripts. It also runs the PostgreSQL schema and migrations in PGlite, tests a restricted role, restores an SQLite snapshot and runs 256 authenticated local reads with 16 concurrent clients against a demo property. Measure production capacity separately with representative data, physical storage, network latency and write traffic. Also run staging checks against the actual PostgreSQL server version, app role and connection pool. The existing PostgreSQL test helper drops and recreates its named test databases. Use a dedicated disposable test cluster.

Deploy migration 043 before enabling the updated client. The indexes cover arrival searches, per-unit stays and reception queues. Allow for index creation time on large properties.

Deploy migration 044 with the reports and Finance query changes. It adds two indexes: unpaid invoices per property, and tickets by last update.

Deploy migration 045 before the updated client. It adds the `idempotency_keys` table, which lets the server recognise an action that a phone sends a second time.

Deploy migration 046 before the updated client. It adds a confirmed email to each account and the `email_codes` table, for emailed sign-in codes.

## PostgreSQL limits and query plans

`test/test_schema_parity.js` is the first step of `test:readiness`. It fails if a migration lacks its SQLite or PostgreSQL file, or if the two databases end up with different tables or columns. It also fails if a table holding a property's rows has no row-level security or no policy.

The `users` table is the one deliberate exception: sign-in reads an account before any property scope exists. Account changes are checked in `routes/auth.js` and `routes/users.js`.

The app sets these limits on each PostgreSQL connection. 0 turns a time limit off. Migrations are exempt from the query limit.

| Setting | Default | What it does |
|---|---|---|
| `PG_POOL_MAX` | 10 | Connections open at once. Keep it under the server's `max_connections`. |
| `PG_CONNECT_TIMEOUT_MS` | 10000 | Give up waiting for a free connection. |
| `PG_IDLE_TIMEOUT_MS` | 30000 | Close a connection left unused. |
| `PG_STATEMENT_TIMEOUT_MS` | 30000 | The database stops a query that runs longer. |
| `PG_IDLE_IN_TX_TIMEOUT_MS` | 60000 | The database ends a transaction left open and idle. |

PGlite takes the settings but cannot stop a running query. Check on staging that a long query is really stopped, for example with `SELECT pg_sleep(40)`.

The Docker PostgreSQL loads `pg_stat_statements` and logs queries over 500 ms. A database created before this change needs the extension added once:

```sh
docker compose --profile local-db exec db psql -U maiki_owner -d maiki -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
```

The command above only adds the extension. To list the queries that took the most total time:

```sh
docker compose --profile local-db exec db psql -U maiki_owner -d maiki -c "SELECT calls, round(total_exec_time) AS ms, left(query, 120) FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 20"
```

To check query plans with a year of data, run these from the server directory. Use a test or staging database, never production; both scripts refuse `NODE_ENV=production`.

```sh
node server.js                     # once, with MAIKI_SEED=demo, then stop it
node scripts/seed-volume.js        # 5 properties x 300 units, 12 months: about 470,000 rows, 95 s on SQLite
node scripts/explain.js            # opens 20 busy pages as the platform admin, prints each statement's time and plan
```

Use the same `SQLITE_PATH`, or `DB_DRIVER=postgres` and `DATABASE_URL`, for all three. `explain.js` exits with 1 if a page fails, or if a full scan of a table with 5,000+ rows takes 10 ms or more. It lists quicker full scans as ones to watch.

Results on SQLite on the development PC (2026-12-21), after migration 044:

| Page | Before | After |
|---|---|---|
| Reports, 30 days | 363 ms | 81 ms |
| Finance "money owed" query | 104 ms | 21 ms |
| Every other page | — | 50 ms or less |

The energy portfolio's first visit after a restore takes 2.7 s, while the simulator fills in the demo property's missing readings. Properties with a real feed are not simulated.

## Automated SQLite recovery

Set MAIKI_BACKUP_DIR to a protected absolute directory outside the application and static web roots, preferably on separate storage. MAIKI_BACKUP_HOURS defaults to 24 and accepts 1 to 168. Configure one scheduler per database. It starts a worker at startup and on this interval, skipping overlapping runs. No snapshots run automatically until the directory is configured.

Run the following from the server directory with the same SQLITE_PATH and MAIKI_UPLOADS_DIR settings as the service.

```sh
node db/backup.js "BACKUP_ROOT"
node db/backup.js --health "BACKUP_ROOT"
node db/backup.js --verify "SNAPSHOT_DIRECTORY"
node db/backup.js --restore "SNAPSHOT_DIRECTORY" "NEW_RECOVERY_DIRECTORY"
```

Each snapshot directory has a manifest, maiki.db and any referenced ticket photos, uploaded media and saved camera frames. Keep the directory together. Verification checks SQLite integrity, foreign keys and file hashes. The manifest detects accidental corruption. Restrict access to prevent replacement of the manifest and its files. Archive external media folders, configuration and encryption keys separately. Keep recovery keys apart from database copies.

Monitor the health command's exit code. A missing snapshot, a verification failure or a snapshot older than the configured interval plus 15 minutes gives a nonzero result. Review worker errors and disk space. Failed jobs can leave hidden partial directories. No automatic deletion is enabled. Set storage retention and off-site replication according to each property owner's policy, including visitor records and camera evidence.

Restore drills use a new destination. Stop writes before production cutover, retain the previous installation, check the recovered database and uploads in isolation, and reconcile bookings and payment receipts since the snapshot. Point SQLITE_PATH to the restored maiki.db and MAIKI_UPLOADS_DIR to its sibling uploads directory. Verify sign-in, guest isolation, checkout, invoices, attachments and camera evidence before resuming service. To roll back, stop the service and restore the previous configuration and matching application version.

SQLite scheduling does not run on PostgreSQL.

## PostgreSQL backups, off-site copies and drills

On a server with the bundled PostgreSQL, `deploy/backup.sh --nightly` backs up the database and the files. DEPLOY.md section 6 has the set-up steps.

- **Off-site:** each verified copy is encrypted with age to a public key, uploaded with rclone, and its size checked. A copy of the wrong size, or a partial upload, is removed again.
- **Retention:** 7 daily, 4 weekly and 3 monthly copies.
- **Status:** every run writes `status.json`, which the app reads as `MAIKI_BACKUP_STATUS_FILE`.
- **Admin page:** `GET /v1/admin/backups` (super admin only) shows one state: `ok`, `stale`, `failed`, `missing` or `off`.
- **Alerts:** every 30 minutes, a failed, stale or missing state sends an inbox and push alert to every super admin, once per day per problem. Alerts are on in production. `MAIKI_BACKUP_ALERTS=1` turns them on anywhere and `0` turns them off.
- **Restore drill:** `deploy/drill.sh` restores into throwaway containers and runs `server/scripts/drill-check.js`. That checks health, the master key against every authenticator secret, and every stored photo, media file and camera frame by its hash. It logs the time to `drills.log`.

The two test suites are in `test:readiness`:
- `test_backups.js` covers the states, access, alerts, SQLite snapshots and the drill checks against a live server.
- `test_backup_scripts.js` runs `offsite.sh` with stand-in age and rclone, checks placement, pruning, failures, `--health` and the status file round trip, and runs `bash -n` on every deploy script.

**Not checked on the development PC,** which has no Docker, age or rclone:
- a real pg_dump backup;
- an upload to real storage;
- a full drill.

Run all three on the cloud server before go-live, and record the drill time in DEPLOY.md.

## Offline work: technicians and housekeeping

**What is kept on the device.** Work done with no signal is kept in the browser's IndexedDB, under the person's account. That covers technician actions (status, notes, quick updates, photos, assignment, room actions) and housekeeping Start, Done and Submit. Photos are kept as picture files, not as text. Copies of the pages a person needs offline are kept too: the technician's own jobs and their rooms, and the Cleaning list. Page copies are removed when that account signs out, and after 3 days. Waiting actions stay until they are sent or discarded. The app asks the browser not to clear its storage (`navigator.storage.persist`). The technician app shows how many actions and how many MB of photos are waiting.

**Sent once, even if a reply is lost.** Every action gets an `Idempotency-Key` when it is first tried, and keeps it until it is sent. The server stores the first answer for each key, per account, in `idempotency_keys` (migration 045, see `server/lib/idempotency.js`). If a phone sends the same key again, the server returns that first answer with `Idempotent-Replayed: true` and does not do the action a second time. This covers the case where the server took the action but the phone lost the reply.
- The same key with a different body is refused (422).
- A repeat that arrives while the first is still running waits (409, and the phone tries again).
- Failures are not stored, so a fixed problem can be sent again.
- A signed-out session is refused (401), never answered from storage.
- Keys are deleted after 24 hours. An action whose sending was interrupted more than 20 hours ago is not sent automatically: the person checks the job first.

**Housekeeping.** On the Cleaning page, Start and Done made offline show on the list at once. Each action carries the room revision it will find on the server once the earlier saved actions have run, so Start then Done on one room offline goes through when the signal returns. If someone else changed the room meanwhile, the server refuses the action and the page offers Retry or Discard.

**Limits.**
- The technician app (`/tech`) opens with no signal. The staff portal does not, so offline Start and Done on the Cleaning page work only while that page stays open. Reload it only with a signal.
- Use HTTPS or localhost; durable storage and the lock across tabs depend on it. In a private window, or a browser without IndexedDB, work is kept in memory only and the app says "keep this tab open".
- Treat phones as sensitive: waiting comments and photos are on the device until sent. Give each person their own browser profile.
- Nothing is sent while the app is closed. Reopen it, signed in to the same account, with a signal.
- Clearing site data, or a full device, loses work that has not been sent.
- Queues saved by earlier versions (`localStorage` or `sessionStorage`) are moved into the device store the first time the app opens. They get new keys, and a queue that was marked for review stays marked.

**Tests.** `test_idempotency` (API, both databases) covers replays, per-account keys, reuse, failures, revoked sessions, runs that are still in progress or were interrupted, and the 24-hour expiry. `test_ui` covers the offline replay in a browser:
- a reply lost after the server took the update, sent once;
- a photo and an update made offline, kept through a reload with no signal, and each arriving once and in order;
- housekeeping Start then Done offline on the same room.

`test_residents_ui` covers moving an earlier queue, keeping a refused action for review, and keeping technicians' queues apart.

## End-to-end journeys and security gates

**Journeys** (`test_e2e`, 70 checks, on SQLite and on PostgreSQL). Each person has their own browser window, and the work goes from one to the next through the real apps. The server checks every outcome as well as the screen. Set-up that has no screen yet is done through the API: the people for journeys 4 and 7, and the cleaning rule.
1. A guest reports a problem from their phone. It appears in the service desk queue without a reload. The lead sends a technician, who starts work offline; both actions arrive once. The technician marks it fixed, the guest rates it, and the manager's Reports count the rating.
2. Walk-in, guest code, the guest's phone, a room charge. Front desk cannot check out with a balance, on screen or through the API. The manager checks out with a reason of 5+ characters, which goes into the audit trail. The bill stays open, and the guest's phone and code stop working.
3. Strict turnover: Submit waits for Start. Housekeeping cannot approve their own clean, and front desk cannot check in while it awaits inspection. The manager sends it back, then approves the second clean.
4. A second property, added on the Admin page. Its manager sees only its rooms, and opening a Kilimani ticket by its address shows nothing. Six reads and writes on Kilimani's data are refused by the server, as are three going the other way, and none of them changed anything.
5. A permission given on Roles & access works at once for the same sign-in and shows on the Audit page. Taking it back works at once too. Both are in the audit trail, which still verifies.
6. A new manager added on the Admin page: authenticator set-up (a wrong code is refused), 8 recovery codes, own password. Then a sign-in with a code, and one with a recovery code. The same recovery code does not work twice. On My account they add an email and confirm it with the code sent to it. Then "Lost your phone? Email me a code" on the sign-in page gets them in. All of it is in the audit trail.
7. Password guessing:
   - one account locks after 5 tries, for its real owner too, and a brute-force alert names it;
   - trying three accounts from one address blocks that address, and even a right password is then refused, with the reason shown;
   - the same from the server itself (loopback) is never blocked;
   - an address on `MAIKI_NEVER_BLOCK` raises the alert but is not blocked;
   - an admin lifts the block on the Security page, and that address can sign in again.

The suite also checks the security headers on pages and API answers, and that no page threw a script error.

**Gates**

| Gate | Where | What |
|---|---|---|
| `npm audit --omit=dev` | developer machine, before a release | known vulnerabilities in what ships (0 at the end of Phase 15, dev tools included) |
| `scripts/preflight.js` | server, before starting (`security-gates.sh preflight`) | the demo settings the server refuses to start with (`lib/production.js`, one list for both), and warnings for risky but legal settings |
| `scripts/check-live.js` | server or any machine (`security-gates.sh live`) | certificate trusted, 14+ days left, TLS 1.2+ with 1.0/1.1 refused, http sent on to https, HSTS, CSP and the other headers, no version given away |
| OWASP ZAP baseline | server (`security-gates.sh zap`, Docker) | passive scan of the public address; any warning fails the gate unless `deploy/zap-rules.tsv` accepts it with a reason |

`test_gates` (17 checks) runs the preflight on good, demo, risky, weak and Windows-format settings. It also runs the live check against the real app behind a local HTTPS proxy set up like Caddy, using a private test certificate: once with a trusted certificate, once with an untrusted one, once with one about to expire, and once over plain http.

**Not run here, and why:**
- The ZAP scan and the live check against the real domain need the cloud server and its certificate.
- The ZAP scan needs Docker, which this PC does not have.

Run `bash deploy/security-gates.sh` there before go-live. Then have an independent penetration test done before real guests and payments: sign-in and recovery, isolation between properties, guest codes, payment callbacks and uploads.

**Found and noted:** there is no screen to choose a property's cleaning rule (basic, standard or strict). Today an admin sets it through `POST /v1/properties/:id/cleaning-policy`. It belongs on Prices & setup.

## Emailed sign-in codes: the backup for a lost phone

The authenticator app stays the everyday second step. An emailed code is the backup when the phone is lost, next to the recovery codes. Sign-in is still the password first, then the code.

**Adding an email** (My account, "Email for a lost phone"; technicians use My account in the portal):
1. The person types their own address. This needs their password from the last few minutes (the usual "confirm it's you"), so a stolen session cannot add its own address.
2. A 6-digit code goes to that address. The address counts only after the code is typed back.
3. Each person needs their own address: one already confirmed on another account is refused.
4. Changing or removing it needs the password again. The old address gets an email saying so, and the inbox says it too.

**Signing in with it:** after the right password, the code step offers "Lost your phone? Email me a code". An 8-digit code goes to the confirmed address. It has 8 digits so it is never mistaken for a 6-digit authenticator code, and it is typed in the same box. After that sign-in, the inbox says an emailed code was used and asks them to get the authenticator reset.

**Limits**, all in `server/lib/emailcodes.js`:
- A code works once, for 10 minutes.
- Asking again replaces the earlier code.
- A code is stored only as a hash and dies after 5 wrong tries.
- Each wrong sign-in code counts toward the same account lock as a wrong password (5 tries).
- Sign-in codes: 1 a minute and 5 an hour per person, on top of the sign-in limit per address. Confirming codes: 3 in 10 minutes.
- Every step is in the audit trail (`auth.email_code_sent`, `auth.email_confirmed`, `auth.email_removed`, `auth.login` with `mfa: email`), and no code ever is.

A session from an emailed code is marked `email`, not `otp`. Actions that need the authenticator again ("confirm it's you" for an enrolled account) still ask for its code, so after a lost phone those wait until an admin resets the authenticator.

**The sender** (`server/lib/mailer.js`, no extra package):
- It works with any SMTP provider, set in `.env.production` (DEPLOY.md section 3).
- It uses STARTTLS on port 587 or TLS on 465, with the mail server's certificate checked and TLS 1.2 or newer.
- It refuses to send the mailbox password over plain text. A mail server without STARTTLS gets neither the password nor the message.
- `MAIKI_SMTP_SECURE=none` works only to this machine itself, for tests.
- The preflight warns when email is not set up.

`test_email_codes` (40 checks, in `npm test`, on SQLite and PostgreSQL) runs the sender against a stand-in mail server, `test/smtp_standin.js`:
- STARTTLS with a test certificate, an untrusted certificate, a server without STARTTLS, TLS from the start, and a header that cannot be smuggled in through the subject;
- every rule above, through the API.

Journey 6 of `test_e2e` does the same through the screens.

**Not run here:** a real provider. Set the four settings on the server, add your own email on My account, and sign in once with "Email me a code" before go-live. Check that the email does not land in spam; if it does, set up SPF and DKIM for the sender's domain with your provider.

## Load test: 300 live connections and 40 requests a second

`scripts/loadtest.js` runs the expected peak for a 5-property pilot against a running server:
- it signs in every load-test account at a limited rate (`--login-rate`, default 2 a second), with real passwords;
- it holds 300 live-update streams open (`--streams`, at most 5 per account, as the server allows);
- for 120 seconds (`--duration`) it sends mixed work at 40 requests a second (`--rate`), spread over everyone. The work is the rooms board, room detail, overview, tickets, front desk, inbox and facilities, plus housekeeping cleans, sending rooms to cleaning, new tickets, comments, and a photo of about 250 KB every 10 seconds.

The requests are sent at the asked rate whatever the server does, so a slow server builds a queue instead of being given time.

It reports p50, p95 and p99 for each operation, the errors by answer, and seven PASS/FAIL targets:
- p95 of reads under 300 ms;
- p95 of writes under 800 ms;
- at least 90 % of the asked rate sent;
- errors under 0.1 %;
- everyone signed in;
- every stream opened and stayed open;
- at least 90 % of the streams heard the changes being made.

A conflict (409, someone else changed the room first) is counted separately, not as an error. It exits 0 when every target passes, 1 when one fails and 2 when it cannot run. `--json <file>` saves the full report.

It signs in only as the `u_load_*` accounts on the `vol_*` properties, never as a real person. Make them with the volume data:

```sh
node server.js                                              # once, with MAIKI_SEED=demo, then stop it
MAIKI_LOAD_PASSWORD=<12+ characters> node scripts/seed-volume.js --staff 12
#   (on a database that already has the volume data: add --staff-only)
MAIKI_LOAD_PASSWORD=<the same> npm run loadtest -w server -- --base https://staging.example
```

The password is one you make up for the test, typed on the server. It is never a real person's password. The seed refuses `NODE_ENV=production`, so those accounts and their invented properties never exist on a live server, and the load test has no one else to sign in as.

**On cloud staging** (the real test), set these on the staging server for the run, then put them back:
- `MAIKI_LIVE_PER_IP` to at least the number of streams (300). Every stream comes from the one load machine, and the default is 40 an address.
- `MAIKI_API_RATE` above 40 × 60 = 2400 a minute, and `MAIKI_LOGIN_RATE` above the sign-ins (60), for the same reason.
- the load machine's address in `MAIKI_NEVER_BLOCK`, so a burst of sign-ins is not taken for password spraying.

Run it from a machine outside the server, so the network is part of the test.

**Found and fixed on the way** (on the development PC, SQLite, 5 properties × 300 units, a year of data, 60 accounts):
- With the default rollback journal, each SQLite write held the server for about 9 ms, because the SQLite driver blocks while it writes. At 300 streams and 31 requests a second, reads took 10 to 14 s at p95, and connections were reset. Every file database now uses a write-ahead log (WAL) with full sync, so each write takes about 2.5 ms and a commit still survives a power cut. Backups were already WAL-safe (`VACUUM INTO` reads a consistent snapshot).
- The load generator waited a fixed time after each request, and Windows timers round that up. It sent 31 a second when asked for 40. It now keeps time against the clock, and the "asked rate" target catches a shortfall.
- The volume seed gave the rooms the demo property's room types and the wrong ids, so room detail and every room write answered 404. Activity revisions clashed between properties. All three are fixed, and `explain.js` now opens a room detail page too.

**Result on the development PC (2026-12-22)**, loopback, so no network:

| Target | Result |
|---|---|
| Reads, p95 | 220 ms (under 300) |
| Writes, p95 | 225 ms (under 800) |
| Rate | 4,805 requests in 120 s, 40 a second |
| Errors | 0 |
| Sign-ins | 60 of 60, p95 619 ms at 4 a second |
| Streams | 300 of 300 open at the end, all heard the changes |

This is not the staging result. It ran on SQLite, on a desktop, with the load generator on the same machine and no network between them, so it is neither better nor worse than staging in any way that can be relied on. Run it on cloud staging with PostgreSQL before go-live, and write that result here.

Sign-ins are slow on purpose: each one is a memory-hard password hash, at most 3 at once. At 4 a second the p95 was 619 ms; at 10 a second it reached 7 to 22 s. A whole shift signing in at the same second will wait, which is the price of hashes that are hard to crack.

`test_loadtest` (14 checks, in `test:readiness`) checks that a file database writes ahead with full sync, then runs the tooling itself on one small property: the seed's refusals, accounts not added twice, and a short run with 12 streams and photos. It checks that the report is right, not how fast the run was.

## Mobile money adapters (sandbox) and the NOVA simulator

**Adapters** (`server/lib/payments/`), chosen per property and provider in `MAIKI_PAYMENT_SITES`, typed on the server (docs/commissioning.md has the format):
- **simulator:** the built-in stand-in with signed callbacks. Development servers only, as before.
- **daraja:** M-Pesa through Safaricom Daraja: a sign-in token, STK Push, STK Push Query.
- **airtel:** Airtel Money through the Airtel Africa Open API: a sign-in token, Collections, Transaction Enquiry.

Sandbox only in this version. A setting that points at a live address is refused at start-up. On a production server the sandbox works only with `MAIKI_PAYMENTS_SANDBOX=1` (a staging box). Sandbox receipts are recorded with method `simulated` and a `sandbox:` reference, so no Finance total counts them. Live collection is a separate decision for later.

**What settles a bill.** Only our own question to the provider settles a bill: STK Push Query, or Transaction Enquiry. It must name the request id we sent, the invoice it was for, and its full amount. Daraja does not sign its callbacks, so a callback only makes Maiki ask sooner:
- it must come to the property's own address, `/v1/webhooks/mpesa/<property>/<secret>`, with the secret part derived from the property's webhook secret;
- it must name a payment Maiki started;
- if it says paid, its amount must match.

Anything else changes nothing and is audited.

**Background checks.** Payments still waiting are asked about at 20 s, 45 s, 90 s and 3 min, then every 5 min. After 15 minutes with no final answer an attempt is marked timed out, and the bill can be paid another way.

**Reconciliation**, every night at about 02:30 Nairobi time, or on demand with Finance, Mobile money, Run now:
- it asks the provider again about every attempt from the last 2 days that has no final answer, including timed-out ones;
- it settles those that did go through;
- it lists: money taken but not applied; money taken twice (a late success after the bill was paid another way is recorded, never applied twice); receipts with no confirmed payment; and payments with no final answer;
- managers get an inbox item when anything is listed.

It cannot yet compare with the provider's own statement, because Daraja's account statement and Airtel's reports need their own approvals. Until then, compare the weekly totals by hand.

Migration 047 adds the request id, adapter, amount and last check to each attempt, and the `payment_reconciliations` table, which has row-level security like every property table.

`test_payment_adapters` (36 checks, on SQLite and PostgreSQL) runs against stand-ins for both sandboxes in the test process:
- the prompt, signed with the passkey and for the whole bill;
- the callback address;
- paid with a callback, and paid with no callback (found by the background check);
- cancelled, and never answered (timed out);
- a forged "paid" callback, a wrong amount, a guessed address, and another property's address;
- whole shillings only, a refused prompt, an expired token;
- Airtel in progress then paid, and failed;
- paid twice;
- the reconciliation and its Finance view and permissions;
- no key in the audit trail or the logs;
- production off without the sandbox flag.

**Not run here:** the real sandboxes. The adapters follow the providers' published APIs, but no request has gone to Safaricom or Airtel from this PC: there are no keys here, and keys are never sent in a chat. On the staging box, work through docs/commissioning.md section 2. Check against the provider's current documentation if a request is refused. The Airtel v1 endpoints are used, and some Airtel accounts now require the v2 signed requests.

**NOVA simulator** (`server/scripts/nova-sim.js`): a stand-in for a NOVA site feed, with a Nairobi day of readings and 20 faults, switched while it runs (`POST /control`) or one per address (`/snapshot/<fault>`). The faults cover:
- offline, connection cut, too slow, token refused;
- stale, frozen, clock going back, clock ahead;
- wrong site, half a JSON document;
- W sent as kW, negative solar, battery over 100 %;
- mains down, generator running, inverter fault, low battery;
- channels missing, and flapping.

`test_nova` now runs 20 of them through Maiki's NOVA reader and alarms. A wrong unit (W as kW) passes every check a feed can make, so only the on-site comparison in docs/commissioning.md catches it.

**Installer commissioning checklist:** `docs/commissioning.md`. It covers rehearsing with the simulator, comparing readings against the NOVA app and the meters, real faults, the sandbox payments, and the sign-off.

## Site acceptance

Check meter mapping and timestamps against actual TBB NOVA and gateway readings. Rehearse stale readings, a network interruption and manual key control. Reconcile a provider-authorized payment and reversal against a statement in a controlled pilot. Fixture tests do not commission hardware or enable live mobile collection.

## After Phase 15: the technician's account page, and glowing icon tiles

**My account in Maiki Jobs.** Technicians open it from the round initials button at the top right
(`#/account`). Everything on it works in English and Kiswahili.

| Section | What it does |
|---|---|
| Profile | Name, role and where they work ("Maiki staff · sent to properties as needed" when no property), phone and alert method |
| Today | Open, urgent (P1/P2) and overdue jobs, from the same saved list as the job screen |
| Account safety | A "N of 4 protections on" meter: authenticator, email for a lost phone, alerts on this phone, own password. Each row says why it matters and offers the next step |
| Password and sign-out | Change password, sign out of this phone, sign out of every device |
| Text and WhatsApp alerts | Phone number and channel |
| This phone and no signal | Whether work is kept on the phone, what is waiting to send, the connection, and "Send now" |
| Language and look | English or Kiswahili, light or dark, reduce motion |
| Help | Lost phone, no signal, wrong job or property |

With no signal the page still opens from what the phone saved, and anything that needs the server is
greyed out with a note. The "confirm it's you" dialog is now mounted in the technician app too, so
setting the sign-in email works there. The account pieces are shared with the portal's My account page
(`client/src/components/account.tsx`), so both behave the same.

**Icon tiles and living buttons.** The technician app and the guest page put their icons in rounded
glass tiles with a soft glow in the icon's colour (`IconTile` in `client/src/components/ui.tsx`).
Buttons there get a shine on hover, a ripple from where the finger touched, and a slightly deeper
press. The effects only apply inside `.fx` (the technician and guest apps); the portal keeps its calmer
look. Reduced motion (the device setting or the app's switch) stops all of it.

`npm run test:ui` covers both: 16 new browser checks, 260 in all.

**The password screen in Kiswahili.** The change-password screen, its hints and its error messages now
follow the language switch (`client/src/auth/ChangePassword.tsx`, `client/src/components/password.tsx`).

## Hardening pass: audit seal, host check, sign-outs across processes, photo limits

| Weakness | What an attacker could do | What stops it now |
|---|---|---|
| Audit chain used plain SHA-256 | With write access to the database, rewrite an entry and recompute every later hash, so "Verify integrity" still passed | Each entry is sealed with an HMAC keyed from `MAIKI_MASTER_KEY` (migration 048, `lib/auditchain.js`). A marker entry written on upgrade means wiped seals are caught too |
| Any `Host` header answered | A hostile web page could use DNS rebinding to talk to the server from a visitor's browser | In production only the server's own names are answered; others get 421 (`lib/hosts.js`, `MAIKI_ALLOWED_HOSTS`) |
| Sign-outs cached per process | With two server processes, "sign out all my devices" or switching an account off reached the other process only on restart | Every process re-reads token versions, disabled accounts and teams every 10 s (`lib/userstate.js`) |
| Photo size by bytes only | A small, highly compressed picture with huge dimensions could exhaust memory wherever it is decoded; a ticket could take unlimited photos | Width and height are read from the header (12000 px a side, 50 megapixels at most); 30 photos per ticket, 10 from the guest |
| Payment callback log grew forever | The replay store slowed down with every callback | Indexed by payload hash and time, pruned hourly after 30 days |

| Someone with the database and the master key | Could rewrite history and re-seal it | The newest entry's number and fingerprint are emailed off the server daily (`lib/auditwitness.js`, `MAIKI_AUDIT_WITNESS_TO`). Audit & security → **Emailed fingerprint** checks that entry still matches |
| Dispatches cached per process | A technician sent on one process got "not found" on another, and a recalled one kept access there | Active dispatches are re-read with sign-outs every 10 s |

The guest page's Reception card (later checkout, room change, expected visitor) now follows the language switch too. Its request lines read in words ("Expected visitor · Waiting for reception") instead of codes.

The TV player now marks only the element actually on screen with the programme's entry. When a channel showed a picture, the hidden video kept the picture's entry too, which made a browser check fail depending on the time of day.

New suite `server/test/test_hardening2.js`: 42 checks on SQLite (33 on PostgreSQL; the database-file attacks need SQLite). 1642 API checks in 36 suites, 262 browser checks.

## CCTV and TV next parts, built switched off (2026-12-25)

Built now so that turning them on later takes a few steps (see `docs/cctv-tv-enable.md`). The server keeps `MAIKI_MODULES_OFF=media,vision`; on a development machine both run with simulated cameras and channels.

- One on-site relay box per property (MediaMTX, template in `deploy/mediamtx.yml`). Maiki talks to it; browsers only get short-lived signed links, so its address and password never reach a browser. Settings under CCTV > Cameras > Site relay. Migration 049.
- CCTV: live video, recordings on a day timeline, event clips (10 seconds before to 20 after) that a ticket's technician can play, and health that raises tickets (stream down, recording stopped, relay disk at 95%, tampering). The box reports events signed with its token (`deploy/relay-reporter.js`). Every live view, playback and clip is in the viewing log.
- TV: a room TV greets the checked-in guest by first name (switch in Media settings), shows check-out and what is open now, and resets on check-out. The guest's phone is the remote (own room only, rate-limited). Live channels play from the relay.

New suites `server/test/test_vision2.js` (93 checks) and `server/test/test_media2.js` (49), with a stand-in relay (`server/test/relay_standin.js`); `test_modules` +2 and 11 new browser checks. 1786 API checks in 38 suites, 273 browser checks.
