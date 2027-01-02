# Maiki OS server (API), v0.6

The API for payments, network, rooms and facilities, support ticketing, sign-in with MFA and SMS/WhatsApp alerts.
Node 22.13+. Its only runtime dependency is `pg` (for PostgreSQL); the pilot runs on the built-in SQLite.
In production it also serves the built web apps from `../client/dist` (or `MAIKI_CLIENT_DIST`).

Run commands from the repository root (see the root README). From this folder:
```
npm start          # API on http://localhost:4000 (and the built web apps, if client/dist exists)
npm run dev        # API in demo mode with sample tickets
npm test           # 2680 API checks on throwaway databases (SQLite)
npm run test:pg    # the same checks on a real PostgreSQL server
npm run test:ui    # 328 browser checks (build the client first; needs Playwright + Chromium)
npm run test:design # 112 design checks on phone, laptop and TV sizes (same needs)
npm run test:e2e   # 70 checks over 7 end-to-end journeys in several browsers (build the client first)
```
`MAIKI_DEV_LOGIN=1` lets anyone sign in with just a user ID. Demos and tests only, never on a real server.

## Apps
| URL | For | Notes |
|---|---|---|
| `/` | Front desk, managers, service desk, engineers, admin | queue, tickets, rooms, facilities, alerts settings, MFA, admin tools |
| `/tech` | On-site technicians | phone layout, big buttons, works offline (saves actions on the phone, sends when signal returns), installable |
| `/guest` | Guests | room code from reception; own room, guest facilities, report and follow problems |
| `/tv` | TVs and monitors (Maiki TV) | paired once with a 6-digit code from **TV & media → Screens**; plays the property's own channels, adverts, announcements and ticker full screen; remote keys ↑/↓, digits, **G** guide |

## Settings (environment variables)
| Variable | Purpose | Default |
|---|---|---|
| `PORT` | HTTP port | 4000 |
| `DB_DRIVER` / `DATABASE_URL` / `SQLITE_PATH` | `sqlite` (default) or `postgres` | sqlite, `db/maiki.db` |
| `MAIKI_SESSION_SECRET` | signs sessions; set it or everyone is signed out on restart | random per boot |
| `MAIKI_MASTER_KEY` | encrypts MFA secrets, staff phone numbers and guest/resident details at rest (32+ random characters). Keep OUT of the database and backups | dev key file |
| `MAIKI_SEED_PASSWORD` | initial password for seeded users | random, printed once |
| `MAIKI_MFA_ROLES` | roles that must use MFA | manager,admin,technician |
| `MAIKI_MAX_FAILED_LOGINS` / `MAIKI_LOCKOUT_MINUTES` | lockout | 5 / 15 |
| `MAIKI_SESSION_HOURS` | absolute session limit (token itself lasts 15 min and refreshes) | 8 |
| `MAIKI_LOGIN_RATE` / `MAIKI_TICKET_RATE` / `MAIKI_API_RATE` / `MAIKI_GUEST_TICKET_RATE` | rate limits | 20/min/IP, 20/10min/user, 600/min/IP, 3/30min/room |
| `NOTIFY_SMS_PROVIDER` | `log` (prints only) or `africastalking` | log |
| `AT_USERNAME`, `AT_API_KEY`, `AT_SENDER_ID`, `AT_BASE_URL` | Africa's Talking SMS | |
| `NOTIFY_WHATSAPP_PROVIDER` | `log` or `meta` | log |
| `WA_PHONE_ID`, `WA_TOKEN`, `WA_TEMPLATE`, `WA_LANG`, `WA_BASE_URL` | WhatsApp Cloud API (needs an approved template with one body variable) | template `maiki_ticket_alert` |
| `MAIKI_NOTIFY_INTERVAL_MS` | alert delivery cycle | 15000 |
| `MAIKI_TEMP_PASSWORD_DAYS` | how long a temporary password from an admin works (first-boot passwords do not expire) | 7 |
| `MAIKI_SMTP_HOST` / `MAIKI_SMTP_PORT` / `MAIKI_SMTP_SECURE` | the mail server for emailed sign-in codes (lost phone); `starttls` or `tls`, certificate checked. `none` works only to this machine itself | off / 587 / starttls |
| `MAIKI_SMTP_USER` / `MAIKI_SMTP_PASSWORD` / `MAIKI_MAIL_FROM` | the sending mailbox, and the address people see. The password is sent only over TLS | |
| `MAIKI_PAYMENT_SITES` | mobile-money adapters per property: M-Pesa Daraja and Airtel Money, **sandbox only** (`docs/commissioning.md`) | none: the simulator on development servers |
| `MAIKI_PAYMENTS_SANDBOX` | `1` lets a production-mode staging box use those sandboxes. Never on the live server | off |
| `MAIKI_PAYMENT_CHECK_MS` / `MAIKI_PAYMENT_TIMEOUT_MIN` | how often waiting payments are checked, and when one counts as timed out | 10000 / 15 |
| `MAIKI_ALLOWED_HOSTS` | comma list of the names this server answers to; any other `Host` gets 421 (stops DNS rebinding). Localhost always works | production: `MAIKI_DOMAIN` + the host of `MAIKI_APP_URL`; otherwise no check |
| `MAIKI_STATE_REFRESH_MS` | how often each process re-reads sign-outs, disabled accounts and teams from the database (`0` = off) | 10000 |
| `MAIKI_WEBHOOK_LOG_DAYS` | how long payment callbacks are kept as the replay store (at least 1) | 30 |
| `MAIKI_AUDIT_WITNESS_TO` / `MAIKI_AUDIT_WITNESS_HOURS` | mailboxes outside the server that get the audit trail's fingerprint (newest entry number and hash), and how often. Needs the SMTP settings | off / 24 |
| `MAIKI_TICKET_PHOTO_MAX` / `MAIKI_GUEST_PHOTO_MAX` | photos per ticket from staff, and from the guest's room | 30 / 10 |
| `MAIKI_PROPERTY_UPLOAD_MB` | total photo space per property, in MB; past it new photos are refused (409 `upload_quota_full`, audited) | 2048 |
| `MAIKI_SECURITY_CONTACT` | where security problems are reported, published in `/.well-known/security.txt` (`mailto:` or `https:`); unset means `security@` + `MAIKI_DOMAIN`, and with neither nothing is published | `security@` your domain |
| `MAIKI_STEPUP_SECONDS` | how long a password / code check counts as "fresh" for dangerous admin actions | 300 |
| `MAIKI_WEBHOOK_WINDOW_MS` | how old a signed payment callback may be | 300000 |
| `MAIKI_PAYMENT_SIMULATOR` | `0` stops the built-in M-Pesa / Airtel simulator from sending its own callback after a payment starts | on |
| `MAIKI_HEADERS_TIMEOUT_MS` / `MAIKI_REQUEST_TIMEOUT_MS` / `MAIKI_KEEPALIVE_TIMEOUT_MS` / `MAIKI_SOCKET_TIMEOUT_MS` | HTTP time limits (slow-loris) | 10000 / 30000 / 5000 / 60000 |
| `MAIKI_LIVE_PER_IP` / `MAIKI_LIVE_PER_USER` / `MAIKI_LIVE_HEARTBEAT_MS` | live update streams | 40 / 5 / 25000 |
| `MAIKI_SCHEDULE_INTERVAL_MS` | how often routine maintenance is checked | 60000 |
| `MAIKI_GUEST_REQUEST_RATE` | housekeeping requests per room | 6 / 30 min |
| `MAIKI_VAPID_PUBLIC_KEY` / `MAIKI_VAPID_PRIVATE_KEY` / `MAIKI_VAPID_SUBJECT` | phone alert keys (base64url P-256) and a `mailto:` or `https:` contact for the push services. Without keys a pair is made on first start and kept next to the dev key, the private half sealed with the master key | generated |
| `MAIKI_PUSH` | `off` stops phone alerts | on |
| `MAIKI_ENERGY_INTERVAL_MS` | how often energy readings are brought up to date | 60000 |
| `MAIKI_ENERGY_STEP_MS` / `MAIKI_ENERGY_BACKFILL_HOURS` / `MAIKI_ENERGY_KEEP_HOURS` | reading interval, history made on first view, how long raw readings are kept (daily totals are kept) | 600000 / 2160 / 192 |
| `MAIKI_ENERGY_SIM_GRID` | `up` or `down` forces the simulated mains (tests and demos) | simulated |
| `MAIKI_MEDIA_DIR` | the media root: each property's films, shows and adverts are in `<root>/<property id>` (or the folder chosen in TV settings) | `server/media` |
| `MAIKI_MEDIA_MAX_MB` / `MAIKI_MEDIA_UPLOAD_RATE` | largest upload (sent in 8 MB chunks) / uploads started per person per minute | 2048 / 20 |
| `MAIKI_PROPERTY_MEDIA_GB` | total space for uploaded videos and pictures per property, uploads under way included (409 `upload_quota_full`, audited `media.quota_full`); files found by scanning the media folder don't count | 100 |
| `MAIKI_DISK_RESERVE_MB` | space that must stay free on the server's disk for the database: an upload that would eat into it is refused (507 `insufficient_storage`, audited `media.disk_full`), checked at the start and for every piece (`lib/diskguard.js`) | 2048 |
| `MAIKI_DISK_ALERTS` / `MAIKI_DISK_SWEEP_MS` | inbox alert to the super admins when the disk is nearly full (90%, or under 1.5 times the reserve free) or full, at most once a day: on in production, `1` anywhere, `0` off / how often it is checked | production / 600000 |
| `MAIKI_INTEGRATIONS_INTERVAL_MS` / `MAIKI_WEBHOOK_INTERVAL_MS` | how often connected apps are checked for a due fetch / queued webhooks are sent | 60000 / 10000 |
| `MAIKI_STORE_PORT`, `MAIKI_STORE_DIR`, `MAIKI_STORE_PASSWORD_FILE` | the media server (`media-store.js`, on the property's box; docs/media-server.md): its port, its folder (library, uploads, tmp), and the file with its password (at least 24 characters; or `MAIKI_STORE_PASSWORD`) | 8890, /srv/maiki |
| `MAIKI_WEBHOOK_PAUSE_AFTER` | a webhook is paused (audited `webhook.paused`, managers told) after this many failed deliveries in a row | 20 |
| `MAIKI_WEATHER_URL` / `MAIKI_FX_URL` | other weather (Open-Meteo-shaped) and exchange-rate (open.er-api-shaped) services | Open-Meteo / open.er-api.com |
| `MAIKI_INTEGRATIONS_ALLOW_PRIVATE` | `1` lets connected apps and webhooks reach private and local addresses: **tests and local development only**, never on a real server | off |
| `MAIKI_ISP_READING_DAYS` | how long internet readings are kept (at least 31; a report covers up to a year) | 400 |
| `MAIKI_NET_BOX_WINDOW_S` | a second network box reporting with the same password within this many seconds of the known one is refused | 900 |
| `MAIKI_MEDIA_RATE` | requests per minute per address for video files, upload chunks, camera pictures and the TV player (kept apart from the API limit) | 6000 |
| `MAIKI_MEDIA_INTERVAL_MS` | how often room TVs that stopped checking in are marked offline | 60000 |
| `MAIKI_MEDIA_DEMO` / `MAIKI_VISION_DEMO` | `0` skips the demo TV channels / the 8 simulated demo cameras for Kilimani | on |
| `MAIKI_VISION_INTERVAL_MS` / `MAIKI_VISION_BACKFILL_HOURS` | how often cameras are checked and events made / demo history made at first start | 60000 / 24 |
| `MAIKI_VISION_SIM_OUTAGES` | `0` stops demo cameras from going offline now and then (tests) | on |
| `MAIKI_CAMERA_ALLOW_LOOPBACK` / `MAIKI_CAMERA_ALLOW_ANY_ADDRESS` | let cameras be on this machine / on any address. Tests and special set-ups only: by default cameras must be on a private network address | off / off |
| `NODE_ENV` | `production` on a real server: it then refuses to start with demo sign-in on, a missing or short `MAIKI_SESSION_SECRET` / `MAIKI_MASTER_KEY`, SQLite, or `MAIKI_SEED=demo` | |
| `MAIKI_SEED` | what a new, empty database is filled with: `demo` (Kilimani Residence, its people, rooms, tickets, energy kit, channels, cameras) or `clean` (only the platform admin `u_admin`, the support teams and SLA deadlines) | `clean` in production, else `demo` |
| `MAIKI_RECORDING_STALE_MIN` | a camera on the site relay set to record all the time with nothing new for this long gets a "not recording" event and a ticket | 10 |
| `MAIKI_NET_SIMULATOR` | `0` turns off the simulated network a development machine shows for a property with no network collector (never on in production) | on outside production |
| `MAIKI_NET_DOWN_TICKET_MIN` / `MAIKI_NET_SILENT_MIN` | minutes before a ticket for equipment that stopped answering / a collector that went quiet | `5` / `15` |
| `MAIKI_NET_ACTIVE_MIN` | a device counts as on the network if seen in this many minutes | `10` |
| `MAIKI_NET_TRAFFIC_DAYS` | days of network traffic history kept (devices unseen for 30 days are dropped) | `7` |
| `MAIKI_NET_SWEEP_MS` / `MAIKI_FAILOVER_SWEEP_MS` | how often the network tickets / automatic failover checks run | `60000` / `30000` |
| `MAIKI_MODULES_OFF` | pause whole modules, e.g. `media,vision` (also `energy`, `pos`): no permissions, routes (404), pages, demo data or background work; their data stays for when they are switched back on | none |
| `MAIKI_TRUST_PROXY` | `1` behind a reverse proxy on the private network (Caddy in another container): its `X-Forwarded-For` gives the visitor's address, and the proxy itself is not held to the per-address connection cap. A public address is never trusted | off (this machine only) |
| `MAIKI_SQLITE_BUSY_MS` | how long SQLite waits for a busy database before giving up | 3000 |
| `MAIKI_MAX_CONN_PER_IP` | open connections per address (this machine is exempt; `MAIKI_CONN_CAP_LOOPBACK=1` only in tests) | 60 |

## What is in it
- **Support**: tickets MKI-00xxxx, P1-P4 deadlines, tiers L1/L2/L3 + site teams, dispatch, escalation, pause while waiting on customer,
  80% warning, breach + auto-escalate, auto-close after 72 h, reopen, resolution codes, **priority change** (re-derives deadlines, keeps pause credit).
- **Guests**: reception issues a per-stay room code (shown once, stored hashed, one live code per room). The guest swaps it for a one-room, 4 h session
  and can report (always P3), reply, confirm or say "not fixed". Guests never see staff names, internal notes, priorities or deadlines.
- **Sign-in**: scrypt passwords, forced change of temporary passwords, lockout, TOTP (RFC 6238, verified against the RFC test vectors),
  replay protection, 8 single-use recovery codes, admin reset of MFA/password, sliding session with an absolute limit.
  There is no public sign-up: an admin creates each account.
- **Forgotten password**: `POST /v1/auth/recover {userId, code, recoveryCode, next}` (sign-in page → **Forgot password?**) needs a current
  authenticator code **and** an unused recovery code. Every refusal is the same 401 `invalid_recovery` and counts toward the lockout; a weak
  choice does not use the codes up. It ends every session, tells the person in their inbox, is audited `auth.password_recovered` and does not
  sign them in. Without an authenticator, an admin issues a temporary password. When no admin can, whoever runs the server uses
  `scripts/reset-account.js [user] [--authenticator]` with the app stopped (`deploy/reset-admin.sh` does it all; audited `auth.account_reset`).
- **Alerts**: outbox table + worker; retries at 1/5/15/60 min then `failed`; P3/P4 held until 07:00 Nairobi at night; one alert per event;
  internal notes and escalation reasons are never sent; phone numbers masked in every API output.
- **Rooms & facilities**: types, amenities, device health, open-now (Nairobi time), status changes audited, guest-safe views.
- **Network (Maiki Connect)**: links with their latest reading, `GET …/network/links/:id/readings?limit=` (up to 48, oldest first;
  simulated probes only top up missing history, so viewing never grows the table), failover history with who switched (by name),
  manual failover for managers/admins of that property. Network data is for the property's staff only.
  Readings come from the property's network collector; with none installed, production shows "not measured yet" and automatic
  failover waits (it only acts on stored readings under 5 minutes old). Only a development machine simulates readings.
- **Network platform** (`lib/netplatform.js`, `routes/netplatform.js`): the on-site collector (`deploy/network-collector`) reads every
  switch, router and access point over SNMP (any brand) and reports once a minute to `POST /v1/network/collector/:propertyId/report`.
  Where a brand differs from the standard MIBs it falls back by itself (Cisco: VTP VLANs, access/trunk VLANs, CDP, per-VLAN MAC
  tables; SNMP v1 and older switches: 32-bit counters with wrap-around; shared-learning MAC tables; equipment that drops GETBULK).
  Each device carries its brand (`vendor`) and what it did not share (`gaps`: ports, counters32, macs, vlans, port_vlans,
  neighbours, arp), shown on the Equipment tab; `node collector.js --check` on the box says what to change on each device.
  MikroTik: neighbours (with their address), Wi-Fi clients of its radios and CAPsMAN (signal, each device's own traffic) and
  temperature from MIKROTIK-MIB; CPU and memory on any brand from HOST-RESOURCES-MIB. `--discover` (MNDP) and
  `--mikrotik-setup <address> [--save]` (read-only SNMP v3 RouterOS commands) are for migration day.
  `GET …/network/topology` is the live map: equipment and the cables between them (matched by the neighbour's address, then name;
  an unread neighbour is an `unknown` node; the internet links hang off the router), each cable with speed and how full it is.
  `GET …/network/devices/:deviceId/health?hours=` (CPU, memory, temperature, kept as long as traffic) and
  `…/devices/:deviceId/ports/:ifIndex/traffic?hours=` (5-minute averages, kept `MAIKI_NET_PORT_DAYS`, default 2) feed the graphs.
  `GET …/network/overview` (equipment answering, devices on the network, traffic now, VLANs), `…/devices` (equipment with every port:
  state, speed, VLAN, rates, errors, uplinks), `…/vlans`, `…/clients?vlan=&q=&all=1` (each device: IP, MAC, maker, VLAN, the switch
  port or access point it is on, its own rates when it has a port to itself), `…/traffic?scope=total|vlan|link&key=&hours=` (up to 7
  days, about 300 points), `…/collector`, and `POST …/network/collector` `{action:"password"|"remove"}` (admin, step-up, audited; the
  password is shown once). Permissions: `network.view` (summary, links), `network.devices` (managers, technicians), `network.setup` (admin).
  Equipment that stops answering is shown at once and gets a ticket after 5 minutes; a collector quiet for 15 minutes gets one too.
- **People**: `GET/POST /v1/admin/users`, `POST /v1/admin/users/:id` (name, role, property, phone), `…/disable`, `…/enable`
  (admins only, `users.manage`). A new account gets a temporary password shown once and must change it at first sign-in.
- **Teams**: `GET /v1/admin/teams`, `POST /v1/admin/teams/:teamId/members` `{ userId, lead? }`, `POST /v1/admin/teams/:teamId/members/:userId/delete`
  (`users.manage`, step-up on POST, audited `team.*`). The super admin manages every team; a property admin only their own on-site team.
  Central teams take technicians; on-site teams take the property's manager, front desk and housekeeping. A team with people keeps a lead
  (409 `needs_lead`). Leaving hands open tickets back to the team's queue. A role or property change leaves teams the person no longer fits.
  `lib/userstate.js` keeps each account's live role, property and switched-off state in memory, so a change applies on the
  person's next request (not when their 15-minute token runs out). You cannot switch off or demote yourself; the last active
  super admin always stays. Audited as `user.created` / `user.updated` / `user.disabled` / `user.enabled`.
- **Super admin and property admins** (`lib/scope.js`): an admin with no property is the **super admin**: oversees every
  property and alone holds the system-wide powers (`SUPER_ONLY` in `lib/permissions.js`: audit trail, roles & access, alerts),
  adds properties and creates or edits admins. An admin tied to one property is a **property admin**: full powers there
  (prices & setup, rooms, tickets, people), nothing elsewhere. A property admin only sees and manages non-admin staff of their own
  property (other accounts answer 404), cannot place people at another property and cannot make admins. Every property route
  checks `scope.canReach(auth, propertyId)`. The last active super admin always stays. `GET /v1/me` returns `superAdmin`, `supportStaff` (the queue's own rule:
  super admin, a support team member or a Maiki technician) and `modulesOff`, so the portal's menu asks nothing it would
  be refused; `GET …/media/watch?check=1` answers `{on}` for the Movies & series menu entry.
- **Row-level security between properties** (`lib/tenant.js`, `db/connection.js`, migration `017_rls`): every request
  carries a property scope, set by `requireAuth` — `*` for the super admin and the Maiki service desk, the person's own
  property for property staff and guests, the properties of their active dispatches for a Maiki technician, and **nothing**
  before sign-in (fail closed). Work outside requests (start-up, SLA sweep, alert delivery) is the system. Enforced in the
  database layer, not per route: on **Postgres** by real `ROW LEVEL SECURITY` policies (`FORCE`d, `maiki_can()` reading
  `set_config('maiki.scope')`, set per query in a short transaction); on **SQLite** by `BEFORE INSERT/UPDATE/DELETE` triggers
  calling the `maiki_can()` function for writes, and for reads by turning every property table (and child table, through its
  parent) into a filtered sub-select. A refused write is a 404. Pre-sign-in handlers narrow themselves to the property they
  name (`tenant.narrow`: guest room codes, signed payment callbacks). Route checks (`scope.canReach`) stay as a second layer.
  `test_isolation.js` sweeps every endpoint as every role of one property against another, and hits the database layer directly.
- **Maiki technicians and dispatch** (`routes/dispatch.js`, migration `018_dispatch`): technicians belong to Maiki OS (no
  property; only the super admin adds them). `GET /v1/technicians` (the pool, with jobs and where they are now),
  `POST /v1/tickets/:id/dispatch { technicianId, note? }` and `POST /v1/tickets/:id/recall` — by the super admin, the ticket
  property's admin or manager, or a service-desk lead. A dispatch assigns the job and lets the technician reach that property
  until the ticket is resolved, closed, cancelled, handed to someone else or recalled (`dispatches` table, cached in
  `lib/userstate.js`, survives restarts). Audited `ticket.dispatched` / `ticket.recalled` / `ticket.dispatch_ended`.
  Tickets carry `propertyName` and `dispatch`. `GET /v1/admin/tickets?propertyId&status&priority&q` gives admins every ticket
  they oversee with counts per status and property. The dispatched technician reports `POST /v1/tickets/:id/progress
  { step: "on_the_way" | "arrived" }` (migration `020`): shown on the ticket, in its history, and sent to whoever dispatched
  them plus the property's front desk and managers; arriving starts the work.
- **Inbox (the bell)** (`lib/inbox.js`, migration `019_inbox`): every alert to a person also lands in their in-app inbox,
  whatever their SMS / WhatsApp setting — new / assigned / escalated / overdue tickets, fixes to confirm, a room ready for
  today's arrival, a technician on the way, serious security alerts (super admins). `GET /v1/me/inbox[?unread=1]`,
  `POST /v1/me/inbox/read { ids | all }` (your own rows only). Rows carry their property and obey RLS; a Maiki technician's
  own rows carry none (they keep reading them after a dispatch ends). Pruned after 60 days.
- **Undo** (`lib/undo.js`): routine room and facility changes (book, check in, start / finish cleaning, send for cleaning,
  daily service, facility status and cleaning) answer an `undo` token. `POST /v1/undo { token }` restores the previous values:
  same person, within 30 s, once, and only if nobody changed the row since (409). Check-out is not undoable. Audited.
- **Bulk** (`routes/bulk.js`): `POST /v1/properties/:id/rooms/bulk { numbers, action }` (housekeeping actions) and
  `POST /v1/tickets/bulk { ids, op: assign | priority | status, … }`, up to 100. Each item runs through the same single-item
  handler (same permissions, RLS, validation, audit) and gets its own result.
- **Live updates** (`lib/live.js`, `lib/events.js`): `POST /v1/events/ticket` gives staff a one-time stream ticket (30 s, bound
  to the caller's address); `GET /v1/events?t=` holds a server-sent event stream (heartbeat, ends when the session does).
  Ticket, room, facility, guest-request and inbox changes are published as ids only and each is checked against the
  connection's *current* scope (dispatch changes apply at once); the page then re-fetches through the normal API.
  At most `MAIKI_LIVE_PER_IP` streams per address and `MAIKI_LIVE_PER_USER` per person (the oldest closes).
- **Guest extras** (migration `021_guest_extras`): `GET /v1/guest/stay` (Wi-Fi name and password, the room's requests),
  `POST /v1/guest/requests { kind: towels | cleaning | toiletries | water, note? }` (one open request per kind, rate-limited;
  housekeeping get it in their inbox and on the Cleaning page: `GET /v1/properties/:id/guest-requests`,
  `POST /v1/guest-requests/:id/done`), `POST /v1/guest/tickets/:id/rate { stars 1-5, comment? }` once a fix is done
  (closes it; 2 stars or fewer tell the managers). Wi-Fi details: `POST /v1/properties/:id/guest-info` (`property.setup`, step-up).
- **Routine maintenance** (`routes/schedules.js`, migration `022_schedules`): `GET/POST /v1/properties/:id/schedules`,
  `POST /v1/schedules/:id`, `POST /v1/schedules/:id/delete` (`property.setup`, step-up). A sweep every
  `MAIKI_SCHEDULE_INTERVAL_MS` raises one "Routine: …" ticket per due schedule (never a second while the last is open) and
  moves the due date on; missed rounds are skipped, not stacked.
- **Reports** (`routes/reports.js`, permission `reports.view`): `GET /v1/reports?propertyId=<id>|all&from&to` (Nairobi dates,
  default last 30 days, at most 366): raised / resolved per day, share fixed on time, median fix time by kind of problem,
  rooms with repeat problems, technicians, guest ratings and internet uptime. `all` (super admin) adds a side-by-side comparison.
- **Language**: `POST /v1/me/lang { lang: "en" | "sw" }` (migration `023_user_lang`) keeps each person's choice on their
  account; `GET /v1/me` returns `lang`. Guests choose on their own phone.
- **Phone alerts (Web Push)** (`lib/webpush.js`, migration `024_push`): RFC 8291 encryption and RFC 8292 (VAPID) signing with
  Node's crypto only. `GET /v1/me/push` (the server's public key, your phone count), `POST /v1/me/push` (a browser
  `PushSubscription`), `POST /v1/me/push/delete { endpoint }`. Every inbox item also goes to the person's phones with a short
  line and a path on this site only (never a guest's own words). Only HTTPS push services on an allow-list are accepted, so a
  subscription cannot point the server at an internal address. Gone phones (404/410) and phones that keep failing are
  dropped; "sign out everywhere", a password change and switching someone off forget their phones (a phone still signed in
  re-subscribes itself). At most 10 phones per person.
- **Setup checklist**: `GET /v1/properties/:id/checklist` — rates, rooms, facilities, manager, front desk, housekeeping,
  internet monitoring, first guest code; for admins and people who set up the property.
- **Properties** (`routes/properties.js`): `GET /v1/properties` (super admin: every property with live health — rooms,
  occupancy, open / overdue / critical tickets, staff, leads, primary internet link — plus whole-system totals; others: their own);
  `POST /v1/properties` (super admin, step-up) `{ name, kind, city, address?, phone?, links?: ["starlink", …],
  starter?: { floors, roomsPerFloor, roomType, nightlyRateKes } }` creates the property with random payment webhook secrets,
  an on-site technician team, its internet links (first is primary) and starter rooms numbered by floor (101…, 201…) with a
  TV, Wi-Fi point and smart lock each (400 at most); `POST /v1/properties/:id` edits details (super admin or that property's
  admin). Audited `property.created` / `property.updated`.
- **Cleaning**: room actions `start_cleaning`, `mark_clean`, `needs_cleaning` (empty room back to cleaning) and `service_done`
  (occupied room serviced) record who is cleaning now and the last clean (`rooms.cleaning_started_*`, `last_cleaned_*`).
  `POST /v1/facilities/:id/cleaning { step: "start" | "done" }` does the same for facilities without opening or closing them
  (`facilities.cleaning`); guests see "being cleaned", not who.
- **Roles & access**: one catalog of permissions with defaults per role in `lib/permissions.js`; every route asks
  `perms.can(auth, "key")` instead of listing roles. Admins can change a role's permissions (`GET/POST /v1/admin/access`,
  `POST /v1/admin/access/reset`); only differences from the defaults are stored (`role_permissions`), each change is audited
  (`access.granted` / `access.revoked` / `access.reset`) and applies at once. Fixed: admins always have everything; guests never
  get a staff permission; platform powers (audit trail, access rules, account help, alert outbox) are admin-only and cannot be
  granted. `GET /v1/me` lists the person's `permissions` so the apps can show only what they may use. Ticket work (queue, status,
  assign) still follows support-team membership.
- **Audit trail**: every entry records when (UTC), who (account ID plus the name and role at the time) and which machine:
  network address, a readable device name ("Chrome on Windows (computer)"), the raw browser string and the per-browser device ID
  the web apps send (`X-Maiki-Device`, a hint, not proof). The request context is carried by `lib/reqctx.js`, so `repo.audit()`
  stamps it everywhere. `X-Forwarded-For` is only believed from a proxy on this machine, or from one on the private network with `MAIKI_TRUST_PROXY=1` (never from a public address).
- **Every button is audited**: `test/test_audit_coverage.js` reads `server.js` and follows each of the write routes (POST, PUT, PATCH,
  DELETE) into its handler, the helpers it calls and the modules it requires; it fails if one never reaches `audit(`. Seven routes
  are exempt on purpose, each with its reason (token refresh, a TV asking for its next pairing or play report, upload chunks, marking
  the inbox read, the live-ticket stream). Guest TV remote presses are audited once per stay and kind every 10 minutes
  (`guest.tv_command`), not every press.
  `GET /v1/audit-log?limit=&actor=&action=&q=&since=&until=` (admins only, up to 500). Demo sign-ins and attempts on a
  locked account are audited too.
- **Room states**: occupied, booked (a vacant room with an expected arrival, `rooms.arrival_at`), vacant, cleaning, maintenance.
  `POST /v1/properties/:id/rooms/:number/action` with `book` (+ `arrivalAt`), `cancel_booking`, `check_in`, `check_out` (also cancels the guest's
  room code), `mark_clean`, `start_maintenance`, `end_maintenance`. Role rules and allowed moves are in `db/property.js` (`ROOM_ACTIONS`);
  a move that does not fit the room's state is a 409, every action is audited. The room list adds each room's state, arrival, open-ticket
  and device-problem counts.
- **Photos on tickets**: `POST /v1/tickets/:id/photos` and `POST /v1/guest/tickets/:id/photos` with `{ image: "data:image/jpeg;base64,…", caption?, internal? }`
  (5 MB request limit on these two routes only; 3 MB per photo). The apps shrink photos to 1600px JPEG first, which drops EXIF/GPS; the server
  still checks the file by its first bytes (JPEG, PNG, WebP only), strips EXIF/XMP/IPTC/text blocks itself, and stores it in `attachments`
  with its SHA-256. The picture itself is a **file** (`server/uploads/photos/<2 hex>/<id>.jpg`, or `MAIKI_UPLOADS_DIR`), written atomically;
  the database keeps only the record. Every read is checked against the stored hash (a changed or missing file answers 410), photos stored
  in the database by earlier versions are moved to files at start-up, and `node db/backup.js` copies the uploads folder too.
  `GET /v1/attachments/:id` serves it only to someone who may see the ticket (guests: their own room, never internal photos),
  with the sniffed type, `nosniff` and a sandbox CSP. The apps fetch it with the sign-in and show it as a `blob:` image (allowed in the page CSP).
- **Prices & setup** (permission `property.setup`: admins, grantable to managers): `GET /v1/properties/:id/setup` (room types with rates and rooms,
  every facility including removed ones), `POST /v1/room-types/:id {nightlyRateKes?, name?, description?, beds?, maxGuests?, sizeSqm?}`,
  `POST /v1/properties/:id/facilities` (add), `POST /v1/facilities/:id/edit`, `/remove {reason?}` (hidden, history kept; 409 while open tickets),
  `/restore`. `POST /v1/rooms/:roomId/type {roomTypeId}` moves one room to another type of its property, and so to its price and
  amenities: **super admin only**, with a fresh sign-in, audited `room.type_changed` (old and new type and price). A stay already
  booked or in the room keeps the price it was given (`room_stays.rate_kes`); 409 `too_many_guests` when a stay has more guests than
  the new type takes. `POST /v1/properties/:id/room-types {name, beds, maxGuests, sizeSqm, nightlyRateKes, description?, amenities?}` adds a type;
  `POST /v1/room-types/:id/delete` only while no rooms use it; `amenities` on a type edit updates every room of that type (`room_type_amenities`).
  `POST /v1/properties/:id/rooms {number, roomTypeId, floor?, devices?}` adds a vacant room (floor read from 501 / 1203 / G02 if not given)
  with its type's amenities and the chosen devices. Facilities have `priceKes` (null = free) and `priceUnit` (per_visit, per_person, per_hour, per_day, per_night, per_kg, per_item);
  everyone, guests included, sees facility prices; room rates stay staff-only. Hours may run past midnight (18:00-02:00). Price changes are
  audited as `price.room_rate` / `price.facility` with before and after.
- **Threat detection** (`lib/threats.js`): every audit entry and every refused request (401/403/429) goes through detectors mapped to MITRE ATT&CK:
  password guessing on one account (T1110.001), password spraying (T1110.003), guest-code guessing, sign-in right after failures (T1078, critical),
  privileged sign-in from a new device and address, admin sign-in 00:00-05:00 EAT, probing bursts (T1595), opening tickets without access (T1213),
  permission changes and admin promotion (T1098), new admin accounts (T1136), forged payment callbacks (T1190), repeated manual failovers (T1489),
  a second box reporting with a property's network collector password (T1552.001).
  Alerts are stored in `security_alerts` (repeats raise a count). Alerts per source are linked into an **attack path** along the kill chain
  (reconnaissance → credential access → initial access → discovery → privilege escalation → persistence → collection → impact) with a 0-100 risk score,
  the stage reached, the usual next stage and advice. Spraying and guest-code guessing block the address for 30 minutes (`blocked_ips`, checked before
  any route; the server's own address is never blocked). `GET /v1/security/threats`, `POST /v1/security/alerts/:id {status}`,
  `POST /v1/security/blocks {ip, minutes?, reason?}`, `POST /v1/security/unblock {ip}` (admins only, all audited).
  **Traps**: paths only scanners ask for (`/.env`, `/.git/config`, `/wp-login.php`, `/phpmyadmin`, `/v1/admin/debug`, … in `threats.HONEYPOTS`)
  answer a normal 404, raise `honeypot` (T1595.003) and block the address. **Decoy accounts** (`root`, `administrator`, `u_sysadmin`, … in
  `threats.CANARY`) do not exist; any sign-in attempt on one raises `canary_account` (T1078, critical) and blocks the address. This machine is never blocked.
- **Sessions you can end**: every account has a token version (`users.token_version`, cached in `lib/userstate.js`); each token carries it
  (`tv`) and `requireAuth` refuses older ones with 401 `session_revoked`. It goes up on a password change (the device that changed it gets a new
  token), an authenticator or password reset by an admin, a role or property change, switching the account off, `POST /v1/auth/signout-all`
  (My account → **Sign out all my devices**) and `POST /v1/admin/users/:id/signout` (People → **Sign out**, `users.manage`, audited `auth.signout_all`).
- **Step-up** (`lib/stepup.js`): adding or changing people, switching accounts off/on, password and authenticator resets, role permissions,
  unblocking an address, and every Prices & setup change need a password (+ authenticator code when the person has one) checked in the last
  `MAIKI_STEPUP_SECONDS` (token claim `sat`). Otherwise the answer is **428** `step_up_required` (not 403, so it never counts as probing);
  the web app shows **Confirm it's you**, calls `POST /v1/auth/step-up {password, code?}` (wrong answers count toward the lockout; audited
  `auth.step_up`) and retries. Protective actions (blocking, signing someone out) stay one click. Permission checks come first: no permission
  is still 403. **Demo sign-ins** (`MAIKI_DEV_LOGIN=1`, token `amr: ["dev"]`) count as fresh, because there is no password to ask for; that
  mode is for demos and tests only.
- **Risk-based re-check** (`lib/threats.js` `requireRecheck`, migration 056): when the detectors flag a sign-in (`suspicious_login`: a success
  right after repeated failures; `new_device_privileged`: a privileged sign-in from an unknown device and address), `users.verify_after` is set.
  From then on every change (enforced at the first database write of any POST outside `/v1/auth/`, so a missing permission still answers
  403/404 first) from a session whose last proof is older answers **428** `step_up_required`
  ("we noticed an unusual sign-in"), including the flagged session itself and every session opened before it. Reading and signing out still
  work, so the real person is never locked out; one **Confirm it's you** (password + authenticator code) clears it. Audited
  `auth.recheck_required`; the person gets an inbox notice. Demo sign-ins are exempt, as for step-up.
- **Lockdown** (`lib/lockdown.js`, migration 057): `POST /v1/security/lockdown {on: true, minutes 5-1440, reason?, signOutOthers?}` / `{on: false}`
  (super admins only, step-up; audited `security.lockdown_started` / `security.lockdown_ended`), shown on the security page. While it is on,
  every sign-in (password, demo, authenticator code, set-up, recovery) except a super admin's answers **503** `lockdown`, decided before the
  password is checked; refused attempts are audited `auth.lockdown_refused` and never count as failed passwords, so they cannot be used to lock
  accounts or get addresses blocked. This machine (loopback) is never locked out; guests' room pages keep working. It ends by itself.
- **Integrations** (`lib/integrations.js`, `lib/apikeys.js`, `lib/webhooks.js`, `routes/integrations.js`, migration 059; portal page
  **Integrations**; permissions `integrations.view` (managers) and `integrations.manage` (admins, with a fresh sign-in)). Both ways:
  - *In*, on a schedule per app (5 min to 24 h, longer gaps after failures): weather now and for three days with sunshine for the solar
    forecast (Open-Meteo, no account), exchange rates (open.er-api.com, no account), any iCal (.ics) calendar (Booking.com, Airbnb, Expedia,
    Vrbo, Google/Outlook): bookings tied to a room, cancelled ones removed, guest names never stored (each is `reserved` or `blocked`), and a
    channel booking that overlaps a Maiki stay in the same room is raised at once (inbox to admin, manager and front desk; audited
    `integration.booking_clash`; webhook `booking.clash`); and any app with a JSON address (and token), keeping only the fields named.
    Three failures in a row tell the managers (audited `integration.failed`). Every run is kept 30 days (`GET /v1/integrations/:id/runs`).
  - *Room Wi-Fi keys* (`unifi_ppsk`, `lib/roomwifi.js`, migration 062; guide `docs/guest-casting.md`): the property's UniFi console, the
    one integration that takes **private addresses only** (like cameras; loopback only with `MAIKI_ROOMWIFI_ALLOW_LOOPBACK=1` for tests),
    with an API key (`X-API-KEY`), an optional pinned certificate fingerprint, no redirects, 8 s and 1 MB limits, one per property. A
    12-character key per in-house stay (31 letters and digits without look-alikes) goes to the guest Wi-Fi's private pre-shared keys with
    the room's network (VLAN) ID; check-in, check-out, moves and automatic check-outs start a run at once, and the schedule (every 5 min)
    puts the console in line with the stays. Only keys Maiki made are touched. A failed push shows the guest no key ("Ask reception") and
    tells admin, manager and front desk once per key (inbox `room_wifi_failed`, audited `roomwifi.push_failed`). Keys are sealed; never in
    the audit trail, integration history or portal lists; a guest gets only their own room's key (`/v1/guest/stay`, `/v1/guest/media/tv`),
    a TV only its room's (`/v1/tv/state`). Reception (`rooms.front_office`) sees the state on the room page; `GET .../rooms/:n/wifi-key`
    and `POST .../wifi-key/renew` need a fresh sign-in and are audited `roomwifi.key_viewed` / `roomwifi.key_renewed`. Removing the
    integration takes Maiki's keys off the console first. Casting (`media_settings.guest_cast`, off by default; `tv_screens.cast_name`)
    shows "Watch your own apps" only with the switch on, a Cast name and an active room key. Tested by `test/test_cast.js` (ports
    4542/4543, stand-in console; 77 checks on both databases); not yet run against a real console.
  - *The outward guard* (`lib/outbound.js`): the name is resolved once and the connection goes to that address; only public internet
    addresses (no loopback, private, carrier-NAT, link-local/cloud metadata, multicast or IPv6 local); no redirects; answers capped (2 MB,
    4 MB for calendars) and 15 s; https only on a real server; no user name or password inside an address. Addresses and tokens are sealed
    with the master key and never sent back.
  - *Out, read-only*: API keys `mk_…` (shown once, SHA-256 stored, 20 per property, step-up and audited `apikey.created` / `apikey.revoked`)
    with scopes `rooms.read`, `bookings.read`, `tickets.read`, `invoices.read`, `calendar.read`, for `GET /v1/open/rooms`, `/occupancy`,
    `/bookings`, `/tickets`, `/invoices` and `/calendar.ics` (the only one that takes `?key=`, for calendar apps; `&room=` gives a one-room
    "Not available" feed for booking channels to import). One property, no guest names, phones or written text. 120 calls a minute per key,
    20 wrong keys per address per 10 minutes then 429, refusals audited `api.key_refused` at most once a minute per address.
  - *Out, as it happens*: webhooks for ticket opened / changed / closed, booking made / cancelled, check-in and check-out, guest request,
    invoice made, payments checked, energy alert, double booking and integration failure. Format `maiki` is JSON signed
    `X-Maiki-Signature: v1=HMAC-SHA256(secret, "<X-Maiki-Timestamp>.<body>")` (secret shown once), for Zapier, Make, n8n and accounting
    links; `slack`, `teams`, `google_chat` and `discord` post one readable line and must use the chat service's own address. Only ids,
    room numbers, amounts and states travel. Queued from the audit trail (the action never waits), retried at 1/5/15/60/240 min (6 tries; a
    4xx other than 408/425/429 is not retried), paused after `MAIKI_WEBHOOK_PAUSE_AFTER` failures in a row; delivery log kept 14 days.
- **Disk guard** (`lib/diskguard.js`): a full disk stops PostgreSQL and every sign-in fails. Uploads keep `MAIKI_DISK_RESERVE_MB` free, the super
  admins are warned before it fills, and half-finished upload files left by a restart are deleted after 2 minutes.
- **Media server** (`media-store.js` on the property's box, `lib/mediastore.js`, `lib/storesign.js`, `lib/mediaprobe.js`, migration 060;
  portal **TV & media › TV settings › Media server**, admins with a fresh sign-in; docs/media-server.md). A property's films and uploads live
  on its own box, so a full media disk never stops the app or its database. Uploads pass through the app piece by piece (checked as before:
  type from the first bytes, SHA-256) straight to the box, and the box's SHA-256 must match; the library scan reads the box; films play
  through the app with seeking. The address must be private (Tailscale or the property network), sealed with the password; every call is
  signed (time, nonce, body SHA-256; stale, changed or repeated calls refused) and play links are signed and expire. A box that is down
  gives 503 `media_server_unreachable`, one inbox notice a day to the managers and super admins (audited `media.store_unreachable` when it
  goes down and `media.store_back_online` when it is back, not for every failed call), and nothing else stops. Every media server is
  checked every `MAIKI_STORE_CHECK_MS` (5 min). `scripts/move-media-to-store.js` moves old uploads, checked file by file.
  **Film converter** (`deploy/media-box/convert.sh`, service `converter`): checks every library file first (programs, scripts, archives
  and "videos" whose first bytes are something else go to `library/.quarantine`, flagged with the reason), then turns MKV, DTS/Dolby
  sound, x265 and end-index MP4s into H.264/AAC MP4. Where it runs, the box lists only files it has passed (`library/.convert/checked`,
  size and path), so the scan reports the rest as "waiting for their safety check". `GET /v1/properties/:id/media/convert`
  (`media.manage`) gives its progress for the property's folder only: films ready of all, the film being converted (percentage, time
  so far, time left), the time each took, and the flagged files; another property's films on the same box are never named.
- **Servers** (`lib/servers.js`; Admin page, next to Backups; super admin only): `GET /v1/admin/servers` says whether every server is OK:
  this one (disk, memory, load, uptime), the database (answers, and how fast), and each property's media server (online, free space),
  camera relay (online, recordings disk) and network box (reporting). Each is ok, warn, bad or off (not set up); nothing secret is
  returned. `POST /v1/admin/servers/check` checks every media server now (6 a minute, audited `servers.checked`).
- **Maiki POS link** (Phase 36; `lib/poslink.js`, `routes/poslink.js`, migration 058; docs/maiki-pos-link.md; module `pos`, off with
  `MAIKI_MODULES_OFF=pos`). Maiki OS keeps the rooms, guests and staff; Maiki POS keeps the money. Maiki POS reads, signed and with no
  sign-in, `GET /v1/link/hello | rooms | stays | cleaning?since= | staff`. Admins set it up at `GET/POST /v1/properties/:propertyId/pos-link`
  (step-up to save; the link ID `lnk_…` and the secret are shown once; audited `pos_link.save`), `POST …/pos-link/test` and
  `POST …/pos-link/switch {enabled}` (admins, step-up, audited `pos_link.off`/`pos_link.on`; off: check-out skips Maiki POS). Before a
  check-out the room bill in Maiki POS is asked: anything owed, or POS not answering, needs a manager with a reason. Guests order from the
  POS menu on their room page (`GET /v1/guest/menu`, `…/menu/image/:itemId`, `GET/POST /v1/guest/orders`; only their own stay, POS prices
  only, paid now by M-PESA into the hotel's POS till and never put on the room bill (`pay` other than `mpesa` is 400; the phone is
  required), 20 an hour, audited `guest.order`; the menu says `paused` while M-PESA is off at the till). Every call both ways is HMAC-SHA256 signed (time, nonce, body SHA-256; 5 minutes, no repeats)
  and every answer carries a signed `X-Maiki-Reply`.
- **Password storage** (`lib/secrets.js`): scrypt N=2^15, r=8, p=3 (OWASP), at most three at a time. Hashes made with weaker settings still
  work and are replaced at that person's next sign-in. Unknown and switched-off IDs take as long and lock with the same answers as real ones
  (the count for unknown IDs is in memory). Wrong tries are counted in one SQL statement, so parallel guesses cannot share a count.
- **Half-finished sign-ins**: the code and set-up steps carry the token version too, so a password or authenticator reset ends them (401
  `signin_expired`). Setting up an authenticator from a session needs a live session and a fresh password (428).
- **Choosing a password** (`lib/passwords.js`): besides length, refuses the passwords attackers try first (compared after removing digits,
  symbols and look-alike swaps, so `P@ssw0rd2026!` and `Welcome#1` are caught), keyboard runs, your user ID or name, the system's name, and
  your last 5 passwords (`password_history`, hashes only).
- **Payment callbacks**: HMAC signature compared in constant time on fixed-length digests; the payload must be a payment, dated within
  `MAIKI_WEBHOOK_WINDOW_MS` (and not more than a minute ahead), never accepted before (same bytes = `replayed`), for the invoice and provider
  of its payment attempt (`mismatch`), and a settled payment ignores a second, different result. Each refusal is audited `webhook.rejected`
  with its reason and raises `webhook_forgery`.
- **Tamper-evident audit trail** (`lib/auditchain.js`): every new entry carries a sequence number, the previous entry's hash and its own
  SHA-256 over all its fields. `GET /v1/security/audit-verify` (admins; Audit & security → **Verify integrity**) walks the chain and returns
  `{ok, checked, legacy, brokenAt, reason}`: an edited entry, a removed one or a broken link is named by its position. Entries from before
  this version (`legacy`) are not chained. This is on top of the database triggers that refuse UPDATE / DELETE.
  Each entry is also **sealed** (`row_mac`, migration 048): an HMAC of its hash with a key derived from `MAIKI_MASTER_KEY`, which is never
  in the database. Someone who can write to the database can recompute plain hashes but not the seals, so a rewritten history fails as
  "seal does not match". On upgrade the server writes one `audit.chain_sealed` entry; every entry from there on must carry a seal, so
  wiping the seals is caught too. Changing the master key makes older seals fail: keep it with the backups' key.
  Once a day the newest entry's number and fingerprint are **emailed off the server** (`lib/auditwitness.js`,
  `MAIKI_AUDIT_WITNESS_TO`, audited `audit.witness_sent`). Someone holding both the database and the master key could re-seal a
  rewritten history, but not change an email that already left: `GET /v1/security/audit-verify?seq=N&hash=H` (Audit & security →
  **Emailed fingerprint**, then **Verify integrity**) says whether entry N still has that fingerprint.
- **Host check**: in production only the server's own names are answered (`MAIKI_ALLOWED_HOSTS`, default `MAIKI_DOMAIN` and the
  `MAIKI_APP_URL` host, plus localhost); anything else gets 421 `misdirected_request`. This stops a hostile web page using DNS rebinding.
- **Sign-outs across processes**: every process re-reads token versions, disabled accounts and teams every 10 s
  (`MAIKI_STATE_REFRESH_MS`), and active technician dispatches with them, so a technician sent or recalled on one process gains
  or loses the property on the others too; a change made in this process is never overwritten by an older read.
- **Photo limits**: the server reads the width and height from PNG, JPEG and WebP headers and refuses pictures over 12000 px a side or
  50 megapixels (400 `image_too_large`, stops decompression bombs); a ticket holds at most 30 photos, 10 from the guest (409 `too_many_photos`),
  and a property at most `MAIKI_PROPERTY_UPLOAD_MB` (2 GB) of photos in all (409 `upload_quota_full`, audited as `ticket.photo_quota_full`).
- **Phone numbers sealed at rest**: staff phones (`users.phone`) and the number on each queued alert (`notifications.to_phone`) are
  stored AES-256-GCM sealed with `MAIKI_MASTER_KEY`, like authenticator secrets, and opened only to send a text or to show a masked
  `+254••••678`. Numbers stored before this are sealed at the next start. A copied database or backup gives no one's number away; under a
  different key a number reads as "no number" (alerts are skipped), never as an error.
- **Guest and resident details sealed at rest** (`lib/pii.js`): resident names, phone numbers and email addresses
  (`residents`) and the name on each stay (`room_stays.resident`) are sealed with `MAIKI_MASTER_KEY`. Search and sorting by
  name happen in the app after opening. Details stored before this are sealed at startup; under another key they read as
  unknown (null), never as an error. References stay plain (they are how records are matched). No programme or institution is
  kept: the field is ignored when sent, never returned, and values saved before were erased once at startup (audited
  `residents.programme_erased`).
- **Network collector reports signed** (`routes/netplatform.js`): each report carries an HMAC-SHA256 of `timestamp.body` with the
  collector's own password (24 random bytes, stored sealed with `MAIKI_MASTER_KEY`, shown once), a 5-minute freshness window and a
  replay refusal; 4 MB. Limits: 60 a minute per sender before the signature is checked (forged reports can't use up the box's
  allowance), then 30 a minute per property for signed ones (the CCTV relay's reports work the same way: 240 / 120). Every field is
  checked and bounded (MACs, IPs, VLAN 1–4094, rates up to 400 Gbit/s);
  refused reports are audited as `network.report_refused` with the reason. Equipment SNMP passwords stay on the property's box and
  never reach Maiki. Rotating or removing the password stops the old one at once.
- **One box per collector password**: the collector (1.3.0) sends an id worked out from its machine (`/etc/machine-id`). A second
  machine reporting with the same password while the known one still reports (within `MAIKI_NET_BOX_WINDOW_S`, 15 minutes) is refused
  (409 `box_conflict`), raises `collector_clone` (T1552.001, high) and is audited with both addresses. A box quiet longer may be
  replaced (audited `network.collector_box_changed`); a new password lets the next box in. Older collectors that send no id still work.
- **Internet readings bounded**: at most one a minute per link (a change of state is stored at once) and pruned after
  `MAIKI_ISP_READING_DAYS` (400); they used to grow without end.
- **security.txt** (RFC 9116) at `/.well-known/security.txt` and `/security.txt`: contact from `MAIKI_SECURITY_CONTACT` (or `security@` +
  `MAIKI_DOMAIN`), a 180-day expiry, languages and its canonical address. Not published at all without a real contact.
- **Payment callback log**: indexed by payload hash and time, and pruned hourly after `MAIKI_WEBHOOK_LOG_DAYS` (30) days, far beyond the
  5-minute freshness window, so the replay store stays fast and small.
- **HTTP layer**: 16 KB header limit (431), at most 100 headers, header / request / keep-alive / idle time limits against slow-loris,
  a cap on open connections per address, 414 for URLs over 2048 characters, 405 for methods other than GET / HEAD / POST,
  415 for bodies that are not `application/json`, including bodies sent with no Content-Type at all (stops cross-site form posts), and bodies parsed by `lib/safejson.js`: `__proto__` /
  `constructor` / `prototype` keys dropped, at most 8 levels deep and 2000 values (400 `too_complex`).
- **Security**: one access function for tickets, 404 for tickets you may not see, tenant isolation, append-only ticket history and audit log
  (database triggers), CHECK/FK constraints, input validation, 100 KB body cap, rate limits, Permissions-Policy, COOP/CORP same-origin, HSTS behind HTTPS (the same headers on the web pages, built files and security.txt as on API answers), strict CSP on the web apps (no inline scripts/styles,
  all user text rendered as text), path-traversal-safe static serving.

- **Maiki Energy** (`lib/energy.js`, `routes/energy.js`, migration `025_energy`): equipment (solar arrays, batteries, inverters, generator,
  mains, EV chargers, solar water heaters, smart meters), loads with priority (essential / comfort / can wait) and smart switches, per-room
  meters and energy savers, readings every 10 min, daily totals (source mix, self-sufficiency, green share, cost and savings, diesel,
  CO₂ emitted and avoided, outages), events, settings (tariff, diesel price, battery reserve, load-shedding and generator thresholds,
  grid CO₂ and renewable share). Until hardware is connected, readings come from a deterministic simulator driven by the equipment
  and the rooms board; `physics()` is pure and unit-tested (energy balance, reserve, shedding order, generator). Automatic load shedding
  in outages; mains lost / shedding / restored go to managers' and admins' messages; battery low or a blackout raises a P1 power ticket,
  a hot inverter a P3, equipment set to fault/offline a P2/P3. Permissions `energy.view` (manager, technician), `energy.control`
  (manager), `energy.setup` (admins; needs a fresh sign-in check). Every table is property-scoped under row-level security.
  `GET /v1/properties/:id/energy` (+ `/history`, `/days`, `/events`, `/loads`, `/rooms`, `/assets`), `POST …/loads`, `…/loads/typical`,
  `/v1/energy/loads/:id/switch`, `…/rooms/saver`, `…/assets`, `…/settings`, `…/panels-cleaned`, `…/insights/:key/ticket`, `GET /v1/energy/portfolio`.
- **Maiki Media / IPTV** (`lib/media.js`, `routes/media.js`, migration `026_media`): the property's own TV channels from files kept on the
  premises (until a Jellyfin or Plex server is added). **Library**: the media folder is scanned (no symlinks, 5 levels, 5000 files); kinds
  are guessed from names and folders (`Adverts/` → advert, `S01E02` → episode, `Title (2021)` → film); lengths are read from the MP4
  (`mvhd`) or WebM header, so no ffmpeg is needed; MKV/AVI/MOV are listed as "needs converting to MP4". Uploads come in 8 MB chunks
  (`start → chunk?offset= … → finish`; the portal sends 3 at once, and a chunk may arrive up to 4 ahead at a whole number of
  chunks: it is held in memory, 192 MB in all, and written in order once the gap is filled, or let go after
  `MAIKI_MEDIA_PIECE_WAIT_MS`, 2 minutes), are typed by their first bytes, hashed and stored under `uploads/media/`. Files play only through
  **signed, expiring links** (`/v1/media/file/:id?e=&s=`, HMAC, with Range/206 for seeking). **Channels** (TV or signage) loop a playlist;
  **programmes** are fixed times on set weekdays; **advert campaigns** (dates, channels, weight) fill breaks every `ad_every_min`; the
  running order is computed from the clock (East Africa Time), so every TV agrees without a scheduler. **Screens** pair with a 6-digit
  code (`POST /v1/tv/pair` → staff `POST …/media/screens {code}` → `POST /v1/tv/pair/poll` hands a `scr_` key over once; only its SHA-256
  is stored); a screen key (`X-Maiki-Screen`) reaches only `/v1/tv/*` for its own property. Room TVs show a welcome page (with Wi-Fi) and
  let guests switch TV channels unless locked; they feed the room's TV status on the Rooms board. The media overview also lists
  **every room's TV** (`roomTvs`: rooms joined to their `room_devices` TV row, with any paired screens; `roomTvsConnected` / `roomTvsTotal`),
  so rooms appear in TV & media before anyone pairs them, and the Media page refreshes on room events too. **Announcements** and **ticker** lines
  go to all screens, some places or chosen screens. TVs report advert plays (proof of play, de-duplicated) for the Adverts tab.
  Permissions `media.view` (manager, front desk), `media.manage` (manager), `media.setup` (admins, fresh sign-in: pairing, removing
  screens, the folder). `scripts/make-demo-media.js` makes the demo films (needs Playwright).
- **Maiki Vision / CCTV** (`lib/vision.js`, `routes/vision.js`, migrations `027_vision`, `028_camera_ticket`): cameras in shared areas only
  (no guest-room zone). Real cameras are generic IP cameras read by their **snapshot address** (Hikvision `/ISAPI/Streaming/channels/101/picture`,
  Dahua `/cgi-bin/snapshot.cgi`, …) with Basic or Digest sign-in, fetched by the server: private addresses only (10/8, 172.16/12,
  192.168/16, 100.64/10, fc00::/7; never 169.254 or public), the resolved address pinned, redirects not followed, 5 s and 8 MB limits.
  Address, user and password are sealed with the master key and never sent back; a saved sign-in is only ever sent to the camera's own
  address (changing the address needs the password typed again). One fetch serves all viewers for 0.8 s. Demo cameras
  draw a moving scene that follows the clock. **Events**: offline / back online and snapshots for every camera; movement, people,
  vehicles and after hours (critical, in watched areas) come from demo cameras only for now (no detection on snapshot cameras yet), snapshots (real pictures kept with a SHA-256, refused if changed on disk); acknowledge, "mark all seen", raise a CCTV
  ticket. A real camera dark for `offline_ticket_min` gets one P2 monitoring ticket; two or more real cameras (and a third of them) dark within 5 minutes
  raise the `cctv_blackout` threat (MITRE TA0005, defence evasion) and tell the managers. Every look at a camera is in the **viewing
  log** (once per 10 minutes per person and camera) and the audit log. Pictures are served with a sandboxing CSP (`default-src 'none'; sandbox`). Staff see ticket numbers and names, never internal ids.
  Demo cameras' planned outages never raise a ticket, alert or threat. Permissions
  `vision.view` and `vision.events` (manager), `vision.setup` (admins: cameras, settings and the viewing log; adding or changing anything needs a fresh sign-in).
- **Site relay, live video, recordings, TV next parts** (`lib/relay.js`, migration `049_vision_media_relay`, guide [docs/cctv-tv-enable.md](../docs/cctv-tv-enable.md)):
  one MediaMTX box per property ([deploy/mediamtx.yml](../deploy/mediamtx.yml)) takes the camera streams and IPTV channels in, records the
  cameras and serves HLS, playback and status. Only the server talks to it (private address only, resolved once, no redirects except
  MediaMTX 1.23's "cookieCheck" to the same playlist, followed once; Basic sign-in with the relay password stored sealed). MediaMTX 1.23's
  per-viewer `session` id travels inside the signed link, never from the browser's query; status reads `online`/`inboundBytes` or the older
  `ready`/`bytesReceived`. When the server itself is on the property network, [deploy/relay-setup.sh](../deploy/relay-setup.sh) runs the relay
  and its reporter next to the app (`docker compose --profile relay`, address `http://relay`, with a recorded test picture `cam-test`). Browsers and TVs get signed links (`/v1/vision/stream/…`, `/v1/vision/clip/…`, `/v1/tv/live/…`;
  live 30 min and re-checked on every playlist refresh, segments 3 min, recordings 15 min); playlists are rewritten so they only ever name
  files of that one stream. Routes: `GET /v1/vision/cameras/:id/live|recordings?day=|playback?start=&secs=|frame?at=`,
  `GET /v1/vision/events/:id/clip` (and `/clip/frame?at=`; also for anyone who may see the event's ticket, e.g. a dispatched technician),
  `GET|POST /v1/properties/:pid/vision/relay`, `POST …/vision/relay/test`, and the box's signed `POST /v1/vision/relay/:pid/report`
  (`X-Maiki-Timestamp` + `X-Maiki-Signature` = HMAC-SHA256(password, "ts.body"), 5 minutes, never twice; events deduped by their id;
  sent by [deploy/relay-reporter.js](../deploy/relay-reporter.js)). Health: stream down = offline; continuous recording stale = event + ticket;
  disk 85% warning / 95% ticket; tamper = critical + ticket (one open CCTV monitoring ticket per property, later problems added as notes).
  Viewing log kinds: live, playback (with the moment), clip. TV: room screens get the guest's first name (`greet_by_name`), check-out time
  and what is open now, reset on a new stay; `GET|POST /v1/guest/media/tv` lets the guest's phone send channel/next/prev/volume/mute to
  the TVs in their own room only (60 a minute), which wait on `GET /v1/tv/commands?after=&wait=25`; a channel with `livePath` plays the
  relay stream (`GET /v1/tv/channels/:id/live`), simulated on a development machine with no relay. All of it is off with `MAIKI_MODULES_OFF`.
- **Connecting IP cameras** (`lib/camprofiles.js`, `lib/rtsp.js`, `lib/camsync.js`, migration `054_camera_connection`, guide
  [docs/connecting-cameras.md](../docs/connecting-cameras.md)): a camera is added by make (Hikvision, Dahua, Uniview, Axis, Hanwha, Reolink,
  TP-Link, EZVIZ, UniFi Protect, Other), IP address, camera or NVR channel, main/sub stream and a viewer account; Maiki builds the maker's
  RTSP address (and still-picture address where there is one). `POST /v1/properties/:pid/vision/cameras/probe` asks the camera itself
  (RTSP DESCRIBE only, Digest or Basic, private addresses, 64 KB / 5 s; tries a make's model variants in turn, stops at once on a refused
  password so accounts are not locked) for exact reasons and the codec, then has the relay open it on a temporary `maiki-test/…` stream for
  the codec and picture size (always removed). Saving makes the relay stream `maiki/<camera id>` through the relay's API (source with the
  sign-in, TCP, recording on unless off, deleted after the camera's keep-days); every health check puts back what the relay lost, corrects
  what differs (durations compared as time: the relay writes `336h` as `14d`), never resends a stream that is right (that restarts it), and
  removes streams of removed cameras; hand-written relay paths are never touched and `maiki/` names cannot be typed. Passwords and UniFi
  share codes are sealed and never returned; a saved password is only tried on the camera's own address. `GET …/vision/brands` lists the
  makes for the form. H.265 is warned about, Motion JPEG refused.

## Deploying
See [`DEPLOY.md`](../DEPLOY.md): one Docker image (`Dockerfile`), Caddy for HTTPS and managed PostgreSQL (`deploy/`).

## PostgreSQL
Tested on PostgreSQL 16 with the bundled test client (`db/pgmini.js`: trust/md5 auth, no TLS, no SCRAM) against all 270 checks.
For production use the standard driver:
1. `pg` is already a dependency of this workspace (installed by `npm install` at the repository root), and the server uses it automatically.
2. Create a database and apply the base schema: `psql -f db/schema.postgres.sql`.
3. Start with `DB_DRIVER=postgres DATABASE_URL=postgresql://user:pass@host/db`. Migrations 002-007 apply themselves, each in one transaction.
To run the suite on your own Postgres: `server/scripts/pg-fresh.sh <dbname>` creates a fresh database (set `PGHOST/PGPORT/PGUSER`, and `PG_TEST_URL`), then `npm run test:pg`.
The pg driver path (`pg` package, TLS, SCRAM) is the one thing I could not run here; the SQL, migrations and application logic are what was tested.

## Known limits (honest list)
- With several server processes, a sign-out, switch-off or technician dispatch reaches the others within `MAIKI_STATE_REFRESH_MS` (10 s), not at once; the connection cap and step-up freshness stay per process.
- The audit fingerprint proves the history up to the last email; anything written after it is covered by the next one. Set `MAIKI_AUDIT_WITNESS_TO` to a mailbox the server's operators cannot quietly edit.
- Rate limits and guest-code attempt counters live in memory (reset on restart; per process).
- Real SMS/WhatsApp delivery is tested against mock providers only. You need provider accounts, an approved WhatsApp template, and a live test.
- The sign-in token is kept in the tab's `sessionStorage` (gone when the tab closes), not in an HttpOnly cookie; the strict content policy is what keeps scripts away from it.
- Offline mode (technician app, and Start / Done on the Cleaning page) keeps actions and photos on the device (IndexedDB) and sends them when the signal is back. Each carries an `Idempotency-Key`, so an action whose reply was lost is answered, not done twice. If someone else changed the ticket or room meanwhile, the server may refuse it and the app offers Retry or Discard. Only the technician app opens with no signal; the portal's Cleaning page works offline while it stays open. There is no full offline copy of the database. See `docs/phase-15.md`.
- A property that loses internet cannot reach the central service desk until the link returns (local work continues). Edge-to-cloud sync is not built.
- CCTV events from the box need something on site to raise them (the cameras' or NVR's alarms, or a detector) posting to the reporter; Maiki does not analyse video itself. Live video, recordings and clips are tested against a stand-in relay and were checked against a real MediaMTX 1.23 with a test picture on the pilot server; camera connections against stand-in Hikvision/Dahua/Reolink/UniFi cameras and MediaMTX's own RTSP server, not yet against each make's real hardware or an IPTV provider.
- Energy readings are simulated; no inverter or meter protocol (Modbus, SunSpec, vendor clouds) is connected yet, and load and room switching changes Maiki's records only, not real relays.
- Media server: films are streamed by the app, so once the app is in the cloud a film crosses the property's internet line twice (TVs
  cannot play straight from the box without a certificate they trust). Uploads under way are lost if the box restarts (start again).
  The films on the box are not in the app's backups.
- Integrations: accounting apps (QuickBooks, Xero, Zoho, Sage) are reached through the API keys and webhooks with Zapier, Make or similar; there is no direct sign-in (OAuth) link to them yet, and booking channels are calendar (iCal) sync, not a channel manager (no rates or availability pushed, and a channel imports Maiki's feed only as often as it chooses, often every few hours).
- Not built: on-call rotations and business-hours deadlines, per-tenant encryption keys, data-retention purge, payment webhook source verification beyond the HMAC already there, listing/inviting users (accounts are seeded).
