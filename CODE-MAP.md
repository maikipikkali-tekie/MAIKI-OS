# Code map

Where everything in Maiki OS lives, in plain words. Read the top half to find your way around. The file list at the
bottom is rebuilt from the note at the top of each file, so it always matches the code:

```
node scripts/codemap.js
```

Run it after adding, moving or renaming a file. Change only the part above the `file index` line by hand.

## How the system fits together

```
 phones, tablets, TVs              the Maiki server (one Node process)            the property's own network
 ┌────────────────────┐   HTTPS   ┌─────────────────────────────────────┐        ┌──────────────────────────┐
 │ portal  (staff)    │──────────▶│ server.js  routes every /v1/... call│        │ site relay (MediaMTX):   │
 │ tech    (technician)│          │ routes/    one file per area        │◀──────▶│   cameras, recordings,   │
 │ guest   (room code)│           │ lib/       shared rules and helpers │  signed│   live TV channels       │
 │ tv      (screens)  │           │ db/        database reads and writes│ reports│ network box (SNMP)       │
 └────────────────────┘           └───────────────┬─────────────────────┘        │ room hardware gateway    │
                                                  │                              └──────────────────────────┘
                                     SQLite (one property, development)
                                     PostgreSQL (the server, row-level security)
```

- **One server, four apps.** `client/` builds four web apps (portal, tech, guest, tv). In production the server
  serves them and the API from one port. In development Vite serves the apps on 5173 and forwards `/v1/...` to 4000.
- **Every request goes through `server/server.js`.** It checks the host, size and type of the request, signs the
  person in, finds the route, and hands over to a handler in `server/routes/`.
- **Handlers stay thin.** They check the input (`lib/validate.js`) and the permission (`lib/permissions.js`), call
  `server/db/` to read or write, and write the audit line.
- **Two databases, one set of queries.** `db/connection.js` hides the difference. Every migration comes as a
  `.sqlite.sql` and `.postgres.sql` twin. `test_schema_parity` fails if the two drift apart.
- **Every property is walled off.** Each query is limited to the caller's property (`lib/scope.js`, `lib/tenant.js`),
  and PostgreSQL enforces the same wall with row-level security.
- **Modules can be paused.** `MAIKI_MODULES_OFF=media,vision,energy` removes a module's routes, pages, permissions and
  background work without touching its data (`lib/modules.js`).

## The four apps

| App | Who uses it | Entry | Main file |
|---|---|---|---|
| Portal | owners, managers, front desk, finance, security staff | [client/index.html](client/index.html) | [PortalApp.tsx](client/src/apps/portal/PortalApp.tsx) |
| Tech | Maiki technicians sent to a ticket | [client/tech.html](client/tech.html) | [TechApp.tsx](client/src/apps/tech/TechApp.tsx) |
| Guest | guests and residents, with a room code | [client/guest.html](client/guest.html) | [GuestApp.tsx](client/src/apps/guest/GuestApp.tsx) |
| TV | room and lobby screens, paired once | [client/tv.html](client/tv.html) | [TvApp.tsx](client/src/apps/tv/TvApp.tsx) |

Shared client code: [client/src/api/](client/src/api/) (calls and types), [client/src/components/](client/src/components/)
(buttons, dialogs, tables), [client/src/auth/](client/src/auth/) (sign-in screens), [client/src/i18n/](client/src/i18n/)
(Kiswahili).

## Where each feature lives

| Feature | Server routes | Server rules | Database | Portal page | Tests |
|---|---|---|---|---|---|
| Sign-in, MFA, emailed codes, sessions | [auth.js](server/routes/auth.js), [me.js](server/routes/me.js) | auth, totp, emailcodes, stepup, passwords, userstate | repository | [auth/](client/src/auth/) | test_auth, test_email_codes, test_reset_account |
| People, roles and access | [users.js](server/routes/users.js), [access.js](server/routes/access.js) | permissions | repository | [AccessPage](client/src/apps/portal/AccessPage.tsx), [PeoplePanel](client/src/apps/portal/PeoplePanel.tsx) | test_access, test_people |
| Properties and setup | [properties.js](server/routes/properties.js), [property.js](server/routes/property.js), [setup.js](server/routes/setup.js) | propnames | property | [SetupPage](client/src/apps/portal/SetupPage.tsx), [PropertiesPanel](client/src/apps/portal/PropertiesPanel.tsx) | test_setup, test_properties |
| Support tickets, teams, dispatch | [support.js](server/routes/support.js), [dispatch.js](server/routes/dispatch.js), [requests.js](server/routes/requests.js) | events, live, inbox | support | [SupportPage](client/src/apps/portal/SupportPage.tsx), [TicketPage](client/src/apps/portal/TicketPage.tsx) | test_support, test_dispatch, test_teams, test_inbox |
| Rooms, stays, front desk, cleaning | [hospitality.js](server/routes/hospitality.js), [desk.js](server/routes/desk.js) | autoCheckout | stays, turnover, accommodation | [StayDesk](client/src/apps/portal/StayDesk.tsx), [RoomsPage](client/src/apps/portal/RoomsPage.tsx), [CleaningPage](client/src/apps/portal/CleaningPage.tsx) | test_rooms, test_room_states, test_room_upgrade, test_nightly |
| Residents | [residents.js](server/routes/residents.js) | pii | repository | [Residents](client/src/apps/portal/Residents.tsx) | test_residents_ui |
| Finance and payments | [finance.js](server/routes/finance.js), [payments.js](server/routes/payments.js) | payments/, billingDates | finance | [Finance](client/src/apps/portal/Finance.tsx) | test_room_states, test_nightly, test_payment_adapters |
| Room hardware (key cards, meters) | [roomHardware.js](server/routes/roomHardware.js) | roomGateway | repository | [RoomHardware](client/src/apps/portal/RoomHardware.tsx) | test_room_gateway |
| Energy | [energy.js](server/routes/energy.js) | energy, energyMonitor, nova | repository | [EnergyPage](client/src/apps/portal/EnergyPage.tsx) | test_energy, test_nova |
| Network | [network.js](server/routes/network.js), [netplatform.js](server/routes/netplatform.js) | netplatform | repository | [NetworkPage](client/src/apps/portal/NetworkPage.tsx) | test_network* |
| CCTV (Maiki Vision) | [vision.js](server/routes/vision.js) | vision, relay, camsync, camprofiles, rtsp | repository | [VisionPage](client/src/apps/portal/VisionPage.tsx) | test_vision* |
| TV (Maiki Media) | [media.js](server/routes/media.js) | media, relay | repository | [MediaPage](client/src/apps/portal/MediaPage.tsx) | test_media* |
| Guest page | [guest.js](server/routes/guest.js) | — | stays | guest app | test_guest, test_guest_extras |
| Reports and overview | [reports.js](server/routes/reports.js), [overview.js](server/routes/overview.js) | — | readiness | [ReportsPage](client/src/apps/portal/ReportsPage.tsx), [OverviewPage](client/src/apps/portal/OverviewPage.tsx) | test_reports, test_overview |
| Security and threats | [security.js](server/routes/security.js) | threats, ratelimit, hosts, auditchain, auditwitness | repository | [AuditPage](client/src/apps/portal/AuditPage.tsx), [ThreatPanel](client/src/apps/portal/ThreatPanel.tsx) | test_security, test_hardening to test_hardening5, test_audit, test_audit_coverage |
| Alerts (SMS, WhatsApp, email, push) | [me.js](server/routes/me.js) | notify, mailer, webpush, phone | repository | [SettingsPage](client/src/apps/portal/SettingsPage.tsx) | test_notify |
| Backups | — | backupStatus | backup | Overview status card | test_backups, test_recovery |

"Server rules" are files in [server/lib/](server/lib/); "Database" files are in [server/db/](server/db/).

## The audit trail rule

Every button that changes something writes one line to the audit trail: who, what, which record, when and from
which machine. The trail is hash-chained and sealed with a key (`lib/auditchain.js`), so a changed or deleted line
is caught by **Security › Verify integrity**.

- Write it with `repo.audit(...)` in the handler, after the change succeeds.
- Name the action `area.verb`, for example `vision.camera_tested` or `stay.checked_out`.
- Never put a password, key, code or full card number in the audit details.
- [server/test/test_audit_coverage.js](server/test/test_audit_coverage.js) reads `server.js` and fails if a new
  write route never reaches an audit call. A route that must not write a line (a TV asking for its next picture,
  an upload chunk) goes on its EXEMPT list with the reason.

## Coding rules

- Plain-language comments: say what the code is for, in words a new person on the team understands.
- Every file starts with a short note saying what it is. That note is what appears in the list below.
- Input is checked with `lib/validate.js`; errors are thrown as `HttpError` (`lib/errors.js`).
- Secrets are sealed with `lib/secrets.js`; guest and resident details with `lib/pii.js`.
- A new migration gets the next number and both twins. Never edit a migration that has already run on a server.
- Every change gets tests. A new test suite takes the next free port and is added to `server/package.json`.

<!-- file index -->

## Every file

Made by `node scripts/codemap.js` from the note at the top of each file (505 files). Migrations are numbered and run in order; each has a SQLite and a PostgreSQL twin.

### .claude/skills

| File | What it is |
|---|---|
| [SKILL.md](.claude/skills/maiki-harden/SKILL.md) | Maiki OS hardening pass |

### .vscode

| File | What it is |
|---|---|
| [extensions.json](.vscode/extensions.json) | Editor extensions suggested for this project. |
| [launch.json](.vscode/launch.json) | Editor debug settings for the server. |
| [maiki.http](.vscode/maiki.http) | ## Try the API from VS Code (needs the REST Client extension, and `npm run dev` running. |
| [settings.json](.vscode/settings.json) | Editor settings shared by the project. |
| [tasks.json](.vscode/tasks.json) | Editor tasks: start the dev server, run tests. |

### (top)

| File | What it is |
|---|---|
| [.dockerignore](.dockerignore) | Keep databases, uploads, keys, secrets and local tooling out of the image */node_modules |
| [.editorconfig](.editorconfig) | Spacing and line-ending rules for every editor. |
| [.gitattributes](.gitattributes) | Left out of the server package (git archive): |
| [.gitignore](.gitignore) | Files git never stores: secrets, databases, uploads, builds. |
| [.nvmrc](.nvmrc) | The Node version the project runs on (22). |
| [CHECKLIST.md](CHECKLIST.md) | Maiki OS go-live checklist |
| [CLAUDE.md](CLAUDE.md) | Notes for coding assistants: issue tracker, labels, domain docs. |
| [CODE-MAP.md](CODE-MAP.md) | Code map |
| [DEPLOY.md](DEPLOY.md) | Deploying Maiki OS (pilot: 1–5 properties) |
| [Dockerfile](Dockerfile) | Maiki OS: one image with the API and the built web apps. |
| [INSTALL.md](INSTALL.md) | Installing Maiki OS on a server |
| [MIGRATION.md](MIGRATION.md) | Moving to the system server |
| [README.md](README.md) | Maiki OS |
| [SETUP.md](SETUP.md) | Setting up Maiki OS after install |
| [START-HERE.md](START-HERE.md) | Maiki OS: run it on your computer |
| [package.json](package.json) | The workspace: server and client, and the dev, build and test commands. |

### client

| File | What it is |
|---|---|
| [guest.html](client/guest.html) | Entry page for the guest app (room code sign-in). |
| [index.html](client/index.html) | Entry page for the staff portal. |
| [package.json](client/package.json) | Client packages and its build commands. |
| [tech.html](client/tech.html) | Entry page for the technician app. |
| [tsconfig.json](client/tsconfig.json) | TypeScript settings for the client. |
| [tv.html](client/tv.html) | Entry page for room and lobby TV screens. |
| [vite.config.ts](client/vite.config.ts) | Vite builds the four web apps (multi-page React) and, in development, forwards API calls to the server. |

### client/public

| File | What it is |
|---|---|
| [manifest-portal.webmanifest](client/public/manifest-portal.webmanifest) | Install details for the staff portal. |
| [manifest.webmanifest](client/public/manifest.webmanifest) | Install details for the phone apps (name, icons, colours). |
| [sw.js](client/public/sw.js) | Keeps the technician app OPENABLE with no signal. |

### client/src

| File | What it is |
|---|---|
| [client.ts](client/src/api/client.ts) | The one way the apps talk to the Maiki API: |
| [types.ts](client/src/api/types.ts) | Shapes of what the Maiki API returns (see server/routes/*.js and server/db/support.js `shape`). |
| [GuestApp.tsx](client/src/apps/guest/GuestApp.tsx) | The guest's page on their own phone. No account: |
| [OrderTab.tsx](client/src/apps/guest/OrderTab.tsx) | Phase 36: the guest's Order tab. The menu, prices and stock come from Maiki POS through Maiki OS (GET /v1/guest/menu); |
| [AccessPage.tsx](client/src/apps/portal/AccessPage.tsx) | Roles & access (admins): what each role may see and do, as a grid. |
| [AccommodationReport.tsx](client/src/apps/portal/AccommodationReport.tsx) | The accommodation and turnover report card: |
| [AdminPage.tsx](client/src/apps/portal/AdminPage.tsx) | Admin: for a property admin, the property's details, tickets and people; |
| [AuditPage.tsx](client/src/apps/portal/AuditPage.tsx) | Audit & security (admins): every sensitive action with when, who, what and from which machine. |
| [CleaningPage.tsx](client/src/apps/portal/CleaningPage.tsx) | Cleaning: housekeeping's work list. Rooms waiting for a clean (guests arriving soonest first), occupied rooms due their daily service, and facilities. |
| [DeskRequests.tsx](client/src/apps/portal/DeskRequests.tsx) | Front office's list of guests' requests (longer stay, room change, visitor pass), to accept or decline. |
| [EnergyPage.tsx](client/src/apps/portal/EnergyPage.tsx) | Maiki Energy: where the property's power comes from right now (a live power-flow picture), what it costs and saves, how green it is, what the property uses (loads, rooms), the equipment and its health |
| [FacilitiesPage.tsx](client/src/apps/portal/FacilitiesPage.tsx) | Facilities: opening hours, capacity, prices and live status (open now follows Nairobi time) of the pool, gym, restaurant and the rest. |
| [Finance.tsx](client/src/apps/portal/Finance.tsx) | Finance: a stay's account (charges, payments, refunds and its statement), how it is billed (nightly or monthly rent), moving money between accounts, the day close (cash counted against the system, wit |
| [IntegrationsPage.tsx](client/src/apps/portal/IntegrationsPage.tsx) | Integrations: other apps connected to this property, both ways. |
| [MediaPage.tsx](client/src/apps/portal/MediaPage.tsx) | Maiki Media: the property's own TV. What is on air on each channel, the programme guide, the channels and their playlists, the library (the media folder on the property's server, plus uploads), advert |
| [NetworkPage.tsx](client/src/apps/portal/NetworkPage.tsx) | Maiki Connect: the property's network. Switches, router and access points with their ports, every device on the network with its VLAN and traffic, the VLANs, and the internet links with failover. |
| [OverviewPage.tsx](client/src/apps/portal/OverviewPage.tsx) | Overview: the property at a glance. Each panel loads on its own and is simply left out if this role may not see that data (for example the support queue is for support staff only). |
| [PeoplePanel.tsx](client/src/apps/portal/PeoplePanel.tsx) | Admin › People: everyone with a staff account. |
| [PortalApp.tsx](client/src/apps/portal/PortalApp.tsx) | The staff portal's frame: sign-in, the side navigation (what each role may open), the property picker, the jump-to search (Ctrl K) and keyboard shortcuts, and the page for the address after #/. |
| [PosLinkPanel.tsx](client/src/apps/portal/PosLinkPanel.tsx) | Phase 36: Admin → Maiki POS link. One link per property: |
| [PropertiesPanel.tsx](client/src/apps/portal/PropertiesPanel.tsx) | Admin › Properties. The super admin sees every property with its live health, a whole-system summary, and can add a property (ready to use: |
| [QuickJump.tsx](client/src/apps/portal/QuickJump.tsx) | Ctrl/⌘ K: type to jump to a page, a room, or start a ticket. |
| [RaisePage.tsx](client/src/apps/portal/RaisePage.tsx) | Raise a ticket: staff report a problem in a room or facility; |
| [ReportEnergy.tsx](client/src/apps/portal/ReportEnergy.tsx) | Reports › Energy: everything the property's power system did in the period. |
| [ReportsPage.tsx](client/src/apps/portal/ReportsPage.tsx) | Reports: how the property is doing over a date range. |
| [Residents.tsx](client/src/apps/portal/Residents.tsx) | Guests (Rooms → Guests): the property's guest book, for long stays, tenants and staff housing as much as a night. |
| [RoomHardware.tsx](client/src/apps/portal/RoomHardware.tsx) | Room hardware: what in-room devices report (locks, meters, sensors) and the key-card jobs left by check-ins and check-outs. |
| [RoomPanel.tsx](client/src/apps/portal/RoomPanel.tsx) | The selected room: what state it is in, what you can do next (one tap), and what is in it. |
| [RoomsPage.tsx](client/src/apps/portal/RoomsPage.tsx) | Rooms board: see every room's state at a glance, filter, and act on a room in one tap. |
| [RoutineSetup.tsx](client/src/apps/portal/RoutineSetup.tsx) | Routine maintenance in Prices & setup: jobs that come round on their own ("service the generator every 90 days"). |
| [SettingsPage.tsx](client/src/apps/portal/SettingsPage.tsx) | My account: name and role, password, the authenticator app, sign out of every device, alerts by phone. |
| [SetupChecklist.tsx](client/src/apps/portal/SetupChecklist.tsx) | "Getting this property ready": the steps a new property needs, each ticked off as it is done. |
| [SetupPage.tsx](client/src/apps/portal/SetupPage.tsx) | Prices & setup: room rates per room type, facility prices, and adding, editing, removing and restoring facilities. |
| [Shortcuts.tsx](client/src/apps/portal/Shortcuts.tsx) | Keyboard shortcuts for the staff portal. Single keys only act when you are not typing in a field, and never with Ctrl / ⌘ / Alt held (those belong to the browser), so they cannot get in the way. |
| [StatusCard.tsx](client/src/apps/portal/StatusCard.tsx) | Bottom of the sidebar: is this property's Maiki server reachable, and which internet link is it using? Honest: |
| [StayDesk.tsx](client/src/apps/portal/StayDesk.tsx) | The stay desk: front office's view of arrivals, guests in house and departures, with check-in, check-out, extend, move and add-a-charge for each stay. |
| [SupportPage.tsx](client/src/apps/portal/SupportPage.tsx) | Support: the service desk queue (most urgent first, clocks amber at 80% of a deadline and red when missed) and the property's tickets for everyone else. |
| [TeamsPanel.tsx](client/src/apps/portal/TeamsPanel.tsx) | Admin › Teams: who works the support tickets. |
| [ThreatPanel.tsx](client/src/apps/portal/ThreatPanel.tsx) | Threats & response: what the detectors found, linked into attack paths along the MITRE ATT&CK kill chain, with the stage each attacker reached, what usually comes next and what to do now. |
| [TicketPage.tsx](client/src/apps/portal/TicketPage.tsx) | One ticket: what was reported, photos, the conversation, and the work on it (assign, send a technician, change priority or status, escalate, reopen). |
| [TicketsDrawer.tsx](client/src/apps/portal/TicketsDrawer.tsx) | Admin › Tickets: every raised ticket and where it stands, in a drawer (full-screen sheet on phones). |
| [VisionPage.tsx](client/src/apps/portal/VisionPage.tsx) | Maiki Vision: the property's CCTV. A wall of live cameras (1, 4 or 9 at a time, by zone), one camera large with its recent events and a snapshot button, everything the cameras saw (people, vehicles, p |
| [WatchPage.tsx](client/src/apps/portal/WatchPage.tsx) | Movies & series for staff: the property's on-demand films and series, watched in the portal. |
| [context.ts](client/src/apps/portal/context.ts) | What every portal page shares: the signed-in person, the property picked, what they may do, and the teams. |
| [roomStates.tsx](client/src/apps/portal/roomStates.tsx) | One visual language for room states, used by the Rooms board, its legend and filters, the room panel and the technician app. |
| [TechApp.tsx](client/src/apps/tech/TechApp.tsx) | Maiki Jobs: the technician's phone view. Big buttons, one job at a time, and it keeps working when the signal drops (see outbox.ts). |
| [outbox.ts](client/src/apps/tech/outbox.ts) | The offline queue now lives in lib/outbox.ts (shared with the Cleaning page); |
| [TvApp.tsx](client/src/apps/tv/TvApp.tsx) | Maiki TV: the player that runs on room TVs, lobby and restaurant monitors (any browser: |
| [TvMenu.tsx](client/src/apps/tv/TvMenu.tsx) | The TV's menu, opened with the remote: the programme guide for every channel (what is on now, how long is left, what comes next, and a description), films on demand on room TVs that offer them, and "Y |
| [ChangePassword.tsx](client/src/auth/ChangePassword.tsx) | Change your password (forced at first sign-in, or by choice). |
| [LoginScreen.tsx](client/src/auth/LoginScreen.tsx) | Staff sign-in, shared by the portal and the technician app: |
| [Sparkline.tsx](client/src/components/Sparkline.tsx) | Small area chart (inline SVG, no library): |
| [account.tsx](client/src/components/account.tsx) | Account pieces shared by the portal's "My account" page and the technician app's account page: |
| [bulk.tsx](client/src/components/bulk.tsx) | Pick several rooms or tickets and act on them together. |
| [cast.tsx](client/src/components/cast.tsx) | "Watch your own apps": the guest casts Netflix, YouTube, Showmax or Prime Video from their own phone to the room TV. |
| [charts.tsx](client/src/components/charts.tsx) | Shared charts (Reports, Energy). They follow the data-viz rules: |
| [cinema.tsx](client/src/components/cinema.tsx) | Maiki Cinema: the shared look of TV & media and CCTV. |
| [clock.tsx](client/src/components/clock.tsx) | Live date and time, read from the server, shown in Nairobi time (EAT, UTC+3). |
| [inbox.tsx](client/src/components/inbox.tsx) | The bell: your in-app messages (new jobs, escalations, rooms ready, fixes to confirm, security alerts). |
| [incident.tsx](client/src/components/incident.tsx) | What kind of problem a ticket is, and how urgent, in a form a technician reads at a glance. |
| [lang.tsx](client/src/components/lang.tsx) | The English / Swahili switch. Staff: remembered on their account (follows them to any phone or computer). |
| [livealerts.tsx](client/src/components/livealerts.tsx) | Live alerts for the whole app (mounted once per app). |
| [livevideo.tsx](client/src/components/livevideo.tsx) | Live and recorded video for Maiki Vision (CCTV) and live TV channels. |
| [password.tsx](client/src/components/password.tsx) | Password fields used by every sign-in screen: |
| [photo.tsx](client/src/components/photo.tsx) | Photos on tickets, sent like WhatsApp: tap the camera, take or pick a picture, see it, add a caption, send. |
| [push.tsx](client/src/components/push.tsx) | "Allow phone alerts": one button that shows where this device stands and turns alerts on or off. |
| [qr.tsx](client/src/components/qr.tsx) | A QR code drawn in the browser as SVG. The text (an authenticator key) never leaves the page. |
| [sheet.tsx](client/src/components/sheet.tsx) | A sheet that slides up from the bottom of the screen, where a thumb reaches: |
| [stepup.tsx](client/src/components/stepup.tsx) | "Confirm it's you" dialog. The server asks for it (428 step_up_required) before the most dangerous admin actions when the password has not been checked in the last few minutes. |
| [theme.tsx](client/src/components/theme.tsx) | Light / dark appearance. "Auto" (the default) follows the device's setting and changes with it, for example when a phone switches to dark mode at sunset. |
| [toast.tsx](client/src/components/toast.tsx) | Short messages at the corner of the screen ("Saved", or what went wrong), with an Undo button where an action can be undone. |
| [ui.tsx](client/src/components/ui.tsx) | Shared building blocks for all three apps. |
| [underwater.tsx](client/src/components/underwater.tsx) | The "submerged" look: a moving water surface across the top of the screen and, behind every page, light and particles that make the content feel like it sits underwater. |
| [watch.tsx](client/src/components/watch.tsx) | Movies & series: the property's on-demand films and series, watched on this phone, tablet or laptop. |
| [hls-light.d.ts](client/src/hls-light.d.ts) | hls.js ships its light build (live and recorded video, no subtitles or DRM) without its own type file: |
| [index.ts](client/src/hooks/index.ts) | Shared React hooks: the page address, loading data (and reloading it on live updates or when the tab comes back), the clock, and settings remembered in this browser. |
| [index.ts](client/src/i18n/index.ts) | English and Swahili. Screens write English and wrap it: |
| [sw.ts](client/src/i18n/sw.ts) | Swahili (Kiswahili). Keyed by the English line the screen writes; |
| [index.css](client/src/index.css) | Maiki palette and type. Use as bg-panel, text-mute, border-line, text-gold, bg-red/15 … |
| [format.ts](client/src/lib/format.ts) | Times and dates in plain words, in Nairobi time: |
| [labels.ts](client/src/lib/labels.ts) | The words shown for codes: ticket priorities (P1 to P4, what each means and how fast it is answered), price units, facility kinds. |
| [live.ts](client/src/lib/live.ts) | Live updates: one server-sent-events connection per tab, shared by every page that wants it. |
| [offlineStore.ts](client/src/lib/offlineStore.ts) | Work kept on the device while there is no signal: |
| [outbox.ts](client/src/lib/outbox.ts) | "Act now, sync later" for people working where the signal drops: |
| [push.ts](client/src/lib/push.ts) | Phone alerts (Web Push) on this device: ask once, subscribe with the server's key, tell the server. |
| [storage.ts](client/src/lib/storage.ts) | Small JSON helpers over sessionStorage that never throw (private mode, full storage, blocked site data). |
| [main-guest.tsx](client/src/main-guest.tsx) | Entry for the guest page (guest.html). |
| [main-portal.tsx](client/src/main-portal.tsx) | Entry for the staff portal (index.html). |
| [main-tech.tsx](client/src/main-tech.tsx) | Entry for the technician phone app (tech.html). |
| [main-tv.tsx](client/src/main-tv.tsx) | Entry for the TV player (tv.html): room TVs, lobby and restaurant monitors. |

### deploy

| File | What it is |
|---|---|
| [.env.production.example](deploy/.env.production.example) | Maiki OS production settings. Copy to deploy/.env.production, fill in, and NEVER commit the filled-in copy. |
| [Caddyfile](deploy/Caddyfile) | HTTPS in front of Maiki OS. Caddy gets and renews the certificate by itself (ports 80 and 443 must reach this server, and MAIKI_DOMAIN must point at it in DNS). |
| [backup.sh](deploy/backup.sh) | One dated file with the database and the files (ticket photos, phone-alert keys). |
| [count-rows.sql](deploy/count-rows.sql) | Rows per table, to compare a copy with the original (backup.sh, restore.sh). |
| [create-media-vm.ps1](deploy/create-media-vm.ps1) | Creates the media server VM ("maiki-media") next to the app VM on this Hyper-V PC. |
| [create-vm.ps1](deploy/create-vm.ps1) | Creates the rehearsal VM on a Windows PC with Hyper-V. |
| [docker-compose.yml](deploy/docker-compose.yml) | Maiki OS on one server: the app behind Caddy (HTTPS). |
| [drill.sh](deploy/drill.sh) | Restore drill: prove a backup can be brought back, and time it. |
| [fix-vm-network.ps1](deploy/fix-vm-network.ps1) | Gives the test VM working internet and a fixed address. |
| [go-online.sh](deploy/go-online.sh) | Puts this test server on the internet through Tailscale Funnel: |
| [keep-vm-on.ps1](deploy/keep-vm-on.ps1) | Keeps the test VM running, so the app stays on the internet. |
| [mediamtx.yml](deploy/mediamtx.yml) | Maiki OS site relay: MediaMTX on the property's own video box (a small PC or NVR-class box on the property network). |
| [offsite.sh](deploy/offsite.sh) | Off-site copies and the backup status file. |
| [pg-init.sh](deploy/pg-init.sh) | Local/staging PostgreSQL only (the "local-db" profile). |
| [relay-reporter.js](deploy/relay-reporter.js) | Maiki OS site relay reporter: runs on the property's video box next to MediaMTX (deploy/mediamtx.yml). |
| [relay-setup.sh](deploy/relay-setup.sh) | Maiki OS: run the CCTV and TV site relay (MediaMTX) on this same server, next to the app. |
| [reset-admin.sh](deploy/reset-admin.sh) | Back into Maiki OS when nobody can reset the account from the app (see DEPLOY.md, "Locked out?"). |
| [restore.sh](deploy/restore.sh) | Loads a backup made by backup.sh into this server. |
| [security-gates.sh](deploy/security-gates.sh) | Security gates for a live Maiki OS, run on the server from the deploy folder before go-live and after each upgrade: |
| [unblock.sh](deploy/unblock.sh) | Lifts address blocks when the blocked address is your own and you cannot reach the app (see DEPLOY.md, "Blocked?"). |
| [update-hosts.ps1](deploy/update-hosts.ps1) | Points maiki.internal at the VM. Without -Address it uses the VM's current Default Switch address (it changes when Windows restarts; |
| [vm-static-ip.sh](deploy/vm-static-ip.sh) | Gives this VM its fixed address on the second network card that fix-vm-network.ps1 (Windows) added. |
| [vm-to-lan.ps1](deploy/vm-to-lan.ps1) | Connects the test VM straight to the home router, like any other device, so its internet does not depend on Windows' own NAT (which can stop working after a power cut). |
| [vm-up.sh](deploy/vm-up.sh) | Sets up and starts Maiki OS inside the rehearsal VM, with its own PostgreSQL. |
| [zap-rules.tsv](deploy/zap-rules.tsv) | OWASP ZAP baseline rules for deploy/security-gates.sh: |

### deploy/media-box

| File | What it is |
|---|---|
| [convert.sh](deploy/media-box/convert.sh) | The film converter on the media server: checks every file in the library, sets aside anything unsafe, and makes every film play in browsers and on room TVs, with sound. |
| [docker-compose.yml](deploy/media-box/docker-compose.yml) | The media server ("site box") of one property: |
| [setup.sh](deploy/media-box/setup.sh) | Sets up the media server ("site box") of one property, inside the maiki-media VM (deploy/create-media-vm.ps1) or any small Ubuntu machine on the property's network. |

### deploy/network-collector

| File | What it is |
|---|---|
| [README.md](deploy/network-collector/README.md) | Maiki network collector |
| [collector.js](deploy/network-collector/collector.js) | Maiki OS network collector: runs on the property's own box, inside its network. |
| [maiki-network.service](deploy/network-collector/maiki-network.service) | systemd unit for the Maiki network collector. |
| [network.example.json](deploy/network-collector/network.example.json) | Example equipment list for the on-site network box. |
| [package.json](deploy/network-collector/package.json) | The on-site network box's own packages. |

### docs

| File | What it is |
|---|---|
| [cctv-tv-enable.md](docs/cctv-tv-enable.md) | Switching on CCTV and TV at a property |
| [commissioning.md](docs/commissioning.md) | Commissioning a property: energy feed and mobile money |
| [connecting-cameras.md](docs/connecting-cameras.md) | Connecting IP cameras |
| [device-check.md](docs/device-check.md) | Checking Maiki on a real phone and a real TV |
| [guest-casting.md](docs/guest-casting.md) | Guests cast their own apps to the room TV |
| [integrations.md](docs/integrations.md) | Connecting other apps to Maiki OS |
| [maiki-pos-link.md](docs/maiki-pos-link.md) | The Maiki POS link |
| [media-server.md](docs/media-server.md) | The media server (site box) |
| [phase-15.md](docs/phase-15.md) | Phase 15 deployment and recovery |
| [room-hardware.md](docs/room-hardware.md) | Room equipment pilot |
| [rooms-rollout.md](docs/rooms-rollout.md) | Rooms rollout |
| [tbb-nova.md](docs/tbb-nova.md) | TBB NOVA measurements in Maiki |

### docs/adr

| File | What it is |
|---|---|
| [0001-licensed-content-and-guest-casting.md](docs/adr/0001-licensed-content-and-guest-casting.md) | 1. Films and series come only from licensed sources; guests bring their own through casting |

### docs/agents

| File | What it is |
|---|---|
| [domain.md](docs/agents/domain.md) | Domain Docs |
| [issue-tracker.md](docs/agents/issue-tracker.md) | Issue tracker: GitHub |
| [triage-labels.md](docs/agents/triage-labels.md) | Triage Labels |

### docs/architecture

| File | What it is |
|---|---|
| [maiki-infrastructure.html](docs/architecture/maiki-infrastructure.html) | Infrastructure picture: servers, sites, boxes and how they link. |
| [maiki-infrastructure.pdf](docs/architecture/maiki-infrastructure.pdf) | The same infrastructure picture as a PDF. |

### scripts

| File | What it is |
|---|---|
| [codemap.js](scripts/codemap.js) | Rebuilds the file index at the bottom of CODE-MAP.md from the note at the top of every file, so the map always matches the code. |
| [dev.js](scripts/dev.js) | One command for local development, on any OS: |

### server

| File | What it is |
|---|---|
| [.env.example](server/.env.example) | Maiki OS local settings. Copy to server/.env; |
| [README.md](server/README.md) | Maiki OS server (API), v0.6 |
| [media-store.js](server/media-store.js) | The media store: the film library and uploaded videos of one property, on its own media server (the "site box", deploy/media-box/). |
| [package.json](server/package.json) | Server packages and the full test command (every suite in order). |
| [server.js](server/server.js) | The Maiki OS server: one plain Node http server for every app (staff portal, technician app, guest page, TV). |

### server/db

| File | What it is |
|---|---|
| [accommodation.js](server/db/accommodation.js) | The room activity log behind the accommodation reports: |
| [backup.js](server/db/backup.js) | SQLite only. Execute in a separate process so snapshot I/O never blocks requests. |
| [connection.js](server/db/connection.js) | One driver-agnostic interface — db.all(), db.get(), db.run() — so repository.js is identical regardless of which database is behind it. |
| [finance.js](server/db/finance.js) | Money helpers shared by the finance routes and the nightly sweep: |
| [migrate.js](server/db/migrate.js) | Tiny migration runner. Each migration is a numbered file per driver; |
| [002_rooms_maintenance.{sqlite,postgres}.sql](server/db/migrations/002_rooms_maintenance.sqlite.sql) | New tables: rooms, maintenance_requests. |
| [003_support_tickets.{sqlite,postgres}.sql](server/db/migrations/003_support_tickets.sqlite.sql) | Support & ticketing: teams/tiers, SLA policy, tickets, append-only timeline. |
| [004_room_facility_details.{sqlite,postgres}.sql](server/db/migrations/004_room_facility_details.sqlite.sql) | Rooms and facilities: types, amenities, devices, facilities, and ticket links. |
| [005_auth.{sqlite,postgres}.sql](server/db/migrations/005_auth.sqlite.sql) | Real sign-in: password hashes, lockout, TOTP multi-factor, recovery codes. |
| [006_notifications.{sqlite,postgres}.sql](server/db/migrations/006_notifications.sqlite.sql) | Outbox for SMS / WhatsApp alerts. A row is written in the same step as the event, a worker delivers it, failures are retried with back-off, nothing is lost on restart. |
| [007_priority_guest.{sqlite,postgres}.sql](server/db/migrations/007_priority_guest.sqlite.sql) | 1) Allow a 'priority_change' timeline event (SQLite can't alter a CHECK, so rebuild the table, keeping every row and the append-only triggers). |
| [008_room_bookings.{sqlite,postgres}.sql](server/db/migrations/008_room_bookings.sqlite.sql) | Room bookings and state timing. "Booked" is not a new status: |
| [009_audit_context.{sqlite,postgres}.sql](server/db/migrations/009_audit_context.sqlite.sql) | Audit trail: which machine an action came from, and who the actor was at the time. |
| [010_role_permissions.{sqlite,postgres}.sql](server/db/migrations/010_role_permissions.sqlite.sql) | Roles & access: changes an admin made to a role's default permissions (lib/permissions.js holds the defaults). |
| [011_cleaning_and_people.{sqlite,postgres}.sql](server/db/migrations/011_cleaning_and_people.sqlite.sql) | Housekeeping: who is cleaning what now, and when it was last cleaned (rooms and facilities). |
| [012_photos_and_threats.{sqlite,postgres}.sql](server/db/migrations/012_photos_and_threats.sqlite.sql) | Photos on tickets (WhatsApp-style confirmation pictures). |
| [013_files_and_pricing.{sqlite,postgres}.sql](server/db/migrations/013_files_and_pricing.sqlite.sql) | Photos move out of the database into files (uploads/ next to the server, or MAIKI_UPLOADS_DIR). |
| [014_room_type_amenities.{sqlite,postgres}.sql](server/db/migrations/014_room_type_amenities.sqlite.sql) | What every room of a type comes with. New rooms copy it; |
| [015_hardening.{sqlite,postgres}.sql](server/db/migrations/015_hardening.sqlite.sql) | Session revocation: every token carries the account's token_version; |
| [016_properties.{sqlite,postgres}.sql](server/db/migrations/016_properties.sqlite.sql) | Properties get the details a super admin needs to tell them apart and set them up. |
| [017_rls.{sqlite,postgres}.sql](server/db/migrations/017_rls.sqlite.sql) | Row-level security: rows of one property can only be written by a request whose scope includes it (lib/tenant.js decides the scope; |
| [018_dispatch.{sqlite,postgres}.sql](server/db/migrations/018_dispatch.sqlite.sql) | Technicians belong to Maiki OS, not to a property. |
| [019_inbox.{sqlite,postgres}.sql](server/db/migrations/019_inbox.sqlite.sql) | The in-app inbox behind the bell: one row per person per thing that needs them (a new job, an escalation, a fix to confirm, a room ready). |
| [020_dispatch_progress.{sqlite,postgres}.sql](server/db/migrations/020_dispatch_progress.sqlite.sql) | A dispatched technician says when they set off and when they arrive, so the property knows someone is coming. |
| [021_guest_extras.{sqlite,postgres}.sql](server/db/migrations/021_guest_extras.sqlite.sql) | Guest page extras: the property's guest Wi-Fi card, a rating for each fix, and housekeeping requests (towels, a room clean…) a guest sends from their phone. |
| [022_schedules.{sqlite,postgres}.sql](server/db/migrations/022_schedules.sqlite.sql) | Routine maintenance: jobs that come round on their own (service the generator every 90 days, clean the AC filters in room 204 every 30). |
| [023_user_lang.{sqlite,postgres}.sql](server/db/migrations/023_user_lang.sqlite.sql) | The language each person uses the apps in (English or Swahili). |
| [024_push.{sqlite,postgres}.sql](server/db/migrations/024_push.sqlite.sql) | Phone alerts (Web Push): one row per phone that said "allow alerts". |
| [025_energy.{sqlite,postgres}.sql](server/db/migrations/025_energy.sqlite.sql) | Maiki Energy: solar, battery, inverter, generator and grid, plus the property's loads (smart devices that can be switched or shed), each room's power use and energy saver, readings every 10 minutes, d |
| [026_media.{sqlite,postgres}.sql](server/db/migrations/026_media.sqlite.sql) | Maiki Media: the property's own TV. Films, shows, adverts and pictures (from a folder on the property's server or uploaded in the portal), channels with a looping playlist and fixed-time programmes, a |
| [027_vision.{sqlite,postgres}.sql](server/db/migrations/027_vision.sqlite.sql) | Maiki Vision: the property's CCTV. Cameras (never in guest rooms), their health, what they saw (motion, people, vehicles, people after hours), saved snapshots, and a log of who watched which camera. |
| [028_camera_ticket.{sqlite,postgres}.sql](server/db/migrations/028_camera_ticket.sqlite.sql) | Maiki Vision: the monitoring ticket a camera that stays dark is attached to (one per property while open). |
| [029_temp_password.{sqlite,postgres}.sql](server/db/migrations/029_temp_password.sqlite.sql) | A temporary password handed out by an admin stops working after a few days (MAIKI_TEMP_PASSWORD_DAYS). |
| [030_energy_monitor.{sqlite,postgres}.sql](server/db/migrations/030_energy_monitor.sqlite.sql) | New tables: energy_samples, energy_alarms. |
| [031_room_stays.{sqlite,postgres}.sql](server/db/migrations/031_room_stays.sqlite.sql) | New tables: room_stays. Changes: guest_requests, room_access_codes, rooms, invoices. |
| [032_cleaning_policy.{sqlite,postgres}.sql](server/db/migrations/032_cleaning_policy.sqlite.sql) | Changes: rooms, properties. |
| [033_bed_units.{sqlite,postgres}.sql](server/db/migrations/033_bed_units.sqlite.sql) | A shared room is represented only by its individual bookable units. |
| [034_due_departures.{sqlite,postgres}.sql](server/db/migrations/034_due_departures.sqlite.sql) | 2 indexes. |
| [035_turnover.{sqlite,postgres}.sql](server/db/migrations/035_turnover.sqlite.sql) | Changes: rooms. |
| [036_residents.{sqlite,postgres}.sql](server/db/migrations/036_residents.sqlite.sql) | New tables: residents, academic_terms. Changes: room_stays. |
| [037_finance.{sqlite,postgres}.sql](server/db/migrations/037_finance.sqlite.sql) | New tables: stay_entries, finance_closes. Changes: room_stays, invoices. |
| [038_room_keys.{sqlite,postgres}.sql](server/db/migrations/038_room_keys.sqlite.sql) | New tables: room_key_tasks. |
| [039_activity.{sqlite,postgres}.sql](server/db/migrations/039_activity.sqlite.sql) | New tables: room_activity. Changes: maintenance_requests. |
| [040_desk_requests.{sqlite,postgres}.sql](server/db/migrations/040_desk_requests.sqlite.sql) | New tables: desk_requests. |
| [041_cleaning_breaks.{sqlite,postgres}.sql](server/db/migrations/041_cleaning_breaks.sqlite.sql) | New tables: cleaning_breaks. |
| [042_allocation_queue.{sqlite,postgres}.sql](server/db/migrations/042_allocation_queue.sqlite.sql) | New tables: allocation_queue. |
| [043_operations.{sqlite,postgres}.sql](server/db/migrations/043_operations.sqlite.sql) | 4 indexes. |
| [044_query_indexes.{sqlite,postgres}.sql](server/db/migrations/044_query_indexes.sqlite.sql) | Indexes found with scripts/explain.js on a year of data for 5 properties × 300 units (scripts/seed-volume.js). |
| [045_idempotency.{sqlite,postgres}.sql](server/db/migrations/045_idempotency.sqlite.sql) | Idempotency keys (lib/idempotency.js): the first answer to a request that carries an Idempotency-Key, kept 24 hours, so a phone that sends an action again after a lost reply gets that answer back inst |
| [046_email_codes.{sqlite,postgres}.sql](server/db/migrations/046_email_codes.sqlite.sql) | Emailed sign-in codes, the backup for a lost phone (routes/auth.js, routes/me.js, lib/mailer.js). |
| [047_payment_adapters.{sqlite,postgres}.sql](server/db/migrations/047_payment_adapters.sqlite.sql) | Payment adapters (lib/payments): M-Pesa Daraja and Airtel Money sandboxes next to the simulator, and the daily reconciliation. |
| [048_audit_seal.{sqlite,postgres}.sql](server/db/migrations/048_audit_seal.sqlite.sql) | 048: a keyed seal on every audit row (lib/auditchain.js) and an index for the payment replay check. |
| [049_vision_media_relay.{sqlite,postgres}.sql](server/db/migrations/049_vision_media_relay.sqlite.sql) | CCTV and TV, next parts: one on-site relay per property (MediaMTX on the property's own box) for live camera video, recordings and playback, events from the box, and live TV channels. |
| [050_network_platform.{sqlite,postgres}.sql](server/db/migrations/050_network_platform.sqlite.sql) | The network platform: what each property's on-site box reads from its switches, router and access points over SNMP (deploy/network-collector), sent signed with the collector password. |
| [051_network_vendor.{sqlite,postgres}.sql](server/db/migrations/051_network_vendor.sqlite.sql) | The network collector now says which brand each device is (from its description and sysObjectID) and what it did not share over SNMP (no MAC table, no VLANs, only 32-bit counters, ...), so the portal  |
| [052_network_live.{sqlite,postgres}.sql](server/db/migrations/052_network_live.sqlite.sql) | The network platform's live view: each device's health (CPU, memory, temperature) and the name it gives itself, the address of the neighbour behind each port (so the map can join equipment up), Wi-Fi  |
| [053_collector_box.{sqlite,postgres}.sql](server/db/migrations/053_collector_box.sqlite.sql) | Which box is sending a property's network reports. |
| [054_camera_connection.{sqlite,postgres}.sql](server/db/migrations/054_camera_connection.sqlite.sql) | How a real camera connects: its make (which decides the stream address), the camera or NVR channel, main or sub stream, RTSP port and transport. |
| [055_tv_on_demand.{sqlite,postgres}.sql](server/db/migrations/055_tv_on_demand.sqlite.sql) | Films on demand on room TVs: the guest picks a film or an episode and it starts from the beginning, just for them. |
| [056_verify_after.{sqlite,postgres}.sql](server/db/migrations/056_verify_after.sqlite.sql) | Risk-based re-check: when the threat detectors flag a sign-in on an account (a success after repeated failures, or a privileged sign-in from an unknown device and address), every change from that acco |
| [057_lockdown.{sqlite,postgres}.sql](server/db/migrations/057_lockdown.sqlite.sql) | Lockdown: during an attack a super admin can pause every sign-in except the super admins' own for a set time (at most a day), and optionally sign everyone else out. |
| [058_pos_link.{sqlite,postgres}.sql](server/db/migrations/058_pos_link.sqlite.sql) | Phase 36: the signed link with Maiki POS, one per property. |
| [059_integrations.{sqlite,postgres}.sql](server/db/migrations/059_integrations.sqlite.sql) | Integrations: Maiki fetches information from other apps (weather, exchange rates, booking-channel calendars, any app with a JSON address) and other apps read from Maiki (API keys with scopes, calendar |
| [060_media_store.{sqlite,postgres}.sql](server/db/migrations/060_media_store.sqlite.sql) | The media server: a second box on the property's network that keeps the films, uploads and camera recordings, so a full media disk can never stop the app or the database. |
| [061_media_watch.{sqlite,postgres}.sql](server/db/migrations/061_media_watch.sqlite.sql) | Films and series to watch on a phone or laptop ("Movies & series"): |
| [062_guest_cast.{sqlite,postgres}.sql](server/db/migrations/062_guest_cast.sqlite.sql) | Guests cast their own apps (Netflix, YouTube, Showmax, Prime...) from their phone to the room TV. |
| [063_guest_films.{sqlite,postgres}.sql](server/db/migrations/063_guest_films.sqlite.sql) | One switch per property: "Guests can see films and series". |
| [064_stay_waitlist.{sqlite,postgres}.sql](server/db/migrations/064_stay_waitlist.sqlite.sql) | Semesters are gone from the Rooms platform (2027-01-02): |
| [pgmini.js](server/db/pgmini.js) | Minimal PostgreSQL wire-protocol client (protocol v3) so the Postgres path can be exercised with ZERO npm dependencies. |
| [property.js](server/db/property.js) | Rooms and facilities: what a room is (type, size, beds, amenities), what is installed in it (TV, Wi-Fi access point, smart lock and their health), and what the property offers (restaurant, pool, gym,  |
| [readiness.js](server/db/readiness.js) | How ready each property's rooms are right now (units, occupied, blocked, cleaning nobody has taken, and rooms not ready for a guest arriving within 2 hours), in one query for all properties or one. |
| [repository.js](server/db/repository.js) | Shared database work used across the server: |
| [schema.{sqlite,postgres}.sql](server/db/schema.sqlite.sql) | Maiki Backend — SQLite schema (local dev / this sandbox only) Same tables and constraints as schema.postgres.sql, translated for SQLite's type system (TEXT timestamps in ISO 8601, JSON stored as TEXT, |
| [stays.js](server/db/stays.js) | A reservation becomes the stay at check-in. |
| [support.js](server/db/support.js) | Support & ticketing service. Telco-NOC style: |
| [turnover.js](server/db/turnover.js) | Turnover: who can clean, spreading new cleaning work across the cleaners on shift (without starting their clock for them), and the inspection check after a clean. |

### server/lib

| File | What it is |
|---|---|
| [apikeys.js](server/lib/apikeys.js) | API keys: how another app (an accounting link through Zapier or Make, a dashboard, a booking engine, a calendar) reads from Maiki. |
| [auditchain.js](server/lib/auditchain.js) | Tamper-evident audit trail: every new audit row carries a sequence number, the hash of the row before it and its own hash over all its fields. |
| [auditwitness.js](server/lib/auditwitness.js) | The audit trail's fingerprint, emailed off the server once a day. |
| [auth.js](server/lib/auth.js) | Minimal signed-token auth so the prototype needs zero external deps. |
| [autoCheckout.js](server/lib/autoCheckout.js) | Every minute: first bills nightly stays for the nights they have completed (db/finance.js sweep, each night once), then checks out stays past their departure time through the normal room action (which |
| [backupStatus.js](server/lib/backupStatus.js) | Are the backups healthy? One answer for both databases, for the Admin page and the super admin's alerts. |
| [billingDates.js](server/lib/billingDates.js) | Billing dates in property time (East Africa, UTC+3): |
| [camprofiles.js](server/lib/camprofiles.js) | How each make of IP camera (and NVR) gives its video stream: |
| [camsync.js](server/lib/camsync.js) | Cameras the portal connects (make + IP + channel + viewer account) and the site relay, kept in step. |
| [device.js](server/lib/device.js) | A short, human name for the machine behind a request, from its User-Agent: |
| [diskguard.js](server/lib/diskguard.js) | Keeps the server's disk from filling up. A full disk stops the database (PostgreSQL cannot write, falls into recovery and every sign-in answers "internal error"): |
| [emailcodes.js](server/lib/emailcodes.js) | Emailed one-time codes: confirming an address ("verify") and the lost-phone sign-in ("signin"). |
| [energy.js](server/lib/energy.js) | Maiki Energy: how power moves through a property, every step (10 minutes by default). |
| [energyMonitor.js](server/lib/energyMonitor.js) | One collector per configured site, independent of viewers. |
| [errors.js](server/lib/errors.js) | HttpError: thrown by handlers with a status, a short code and a plain-language detail; |
| [events.js](server/lib/events.js) | Live updates: an in-process bus. Writers publish small events (ids only, never data); |
| [filestore.js](server/lib/filestore.js) | Where ticket photos live: plain files on disk, not rows in the database. |
| [hosts.js](server/lib/hosts.js) | Which names this server answers to. A request naming any other host (the Host header) is refused with 421, which stops DNS-rebinding tricks (a hostile page whose name suddenly points at the server, th |
| [idempotency.js](server/lib/idempotency.js) | "Send it again" must never mean "do it twice". |
| [ids.js](server/lib/ids.js) | Ids for new rows: a prefix and 12 random hex characters (tkt_1a2b3c4d5e6f). |
| [inbox.js](server/lib/inbox.js) | The in-app inbox (the bell). Every alert that goes to a person also lands here, whatever their SMS / WhatsApp setting, so nothing is missed by someone who has no phone on file. |
| [integrations.js](server/lib/integrations.js) | Integrations: Maiki fetching information from other apps, on a schedule, for one property each. |
| [live.js](server/lib/live.js) | Live updates over server-sent events (SSE): |
| [lockdown.js](server/lib/lockdown.js) | Lockdown: the "panic button" for an attack in progress. |
| [mailer.js](server/lib/mailer.js) | Sends one plain-text email through the property's SMTP server (any provider: |
| [media.js](server/lib/media.js) | Maiki Media: the property's own TV. library films, shows, adverts and pictures. |
| [mediaprobe.js](server/lib/mediaprobe.js) | Lengths and types of video and picture files, read from their headers (no ffmpeg). |
| [mediastore.js](server/lib/mediastore.js) | The property's media server, from the app's side (the box runs media-store.js; |
| [modules.js](server/lib/modules.js) | Whole modules can be paused on a deployment: |
| [movefile.js](server/lib/movefile.js) | Moves a finished file into place. A rename is instant, but it only works inside one mount: |
| [netplatform.js](server/lib/netplatform.js) | The network platform: switches, router and access points with their ports, VLANs and traffic, and every device seen on the property's network. |
| [notify.js](server/lib/notify.js) | Alerts to people's phones (SMS and WhatsApp) for ticket events. |
| [nova.js](server/lib/nova.js) | Read a site snapshot from an installer-provided JSON endpoint. |
| [outbound.js](server/lib/outbound.js) | Calling other apps on the internet (integrations fetching weather, exchange rates, booking calendars, any app's JSON; |
| [passwords.js](server/lib/passwords.js) | Password rules for a person choosing their own password (on top of lib/secrets.js passwordProblem: |
| [airtel.js](server/lib/payments/airtel.js) | Airtel Money: the Airtel Africa Open API, Collections (USSD push) and Transaction Enquiry. |
| [config.js](server/lib/payments/config.js) | Which payment adapter each property uses, from MAIKI_PAYMENT_SITES (server settings only; |
| [daraja.js](server/lib/payments/daraja.js) | Safaricom M-Pesa Daraja: STK Push (Lipa na M-Pesa Online) and STK Push Query. |
| [http.js](server/lib/payments/http.js) | JSON over HTTPS to a payment provider. Plain http only to this machine itself (the stand-ins in the tests). |
| [index.js](server/lib/payments/index.js) | Mobile money through the adapters: start a payment, confirm it with the provider, settle it once. |
| [reconcile.js](server/lib/payments/reconcile.js) | Daily reconciliation of mobile money, per property: |
| [permissions.js](server/lib/permissions.js) | Who may do what: one catalog of permissions, a default set per role, and admin-made changes on top (stored in role_permissions). |
| [phone.js](server/lib/phone.js) | Phone-number and quiet-hours helpers (no database access). |
| [photos.js](server/lib/photos.js) | Photos sent on tickets. The app shrinks a picture to ~1600px JPEG before sending, which also drops the camera's EXIF data. |
| [pii.js](server/lib/pii.js) | Personal details of guests and residents (names, phone numbers, email addresses) are stored sealed with the master key (lib/secrets.js, AES-256-GCM), so a copied database or backup does not give them  |
| [poslink.js](server/lib/poslink.js) | Phase 36: the signed link with Maiki POS (one per property, table pos_links). |
| [production.js](server/lib/production.js) | What a real server (NODE_ENV=production) must and should have. |
| [propnames.js](server/lib/propnames.js) | Property names in memory, so a ticket can say where it is without a join on every query. |
| [provider.js](server/lib/provider.js) | Stands in for Safaricom Daraja / Airtel Open API in this prototype. |
| [ratelimit.js](server/lib/ratelimit.js) | Fixed-window rate limiter, in memory. One instance per edge node is fine for a single property; |
| [relay.js](server/lib/relay.js) | The site relay: one small video box on each property's own network (MediaMTX, see deploy/mediamtx.yml). |
| [reqctx.js](server/lib/reqctx.js) | Who is calling from where, for the audit trail. |
| [roomGateway.js](server/lib/roomGateway.js) | Read-only installer gateway. Equipment identifiers and credentials stay on the server. |
| [roomwifi.js](server/lib/roomwifi.js) | Room Wi-Fi keys: one Wi-Fi key per room, new for every stay, so guests can cast their own apps (Netflix, YouTube, Showmax, Prime...) from their phone to the Google TV in their room and to nobody else' |
| [rtsp.js](server/lib/rtsp.js) | Asking a camera about its stream (RTSP DESCRIBE), without taking any video: |
| [safejson.js](server/lib/safejson.js) | JSON.parse with guard rails, for every request body. |
| [scope.js](server/lib/scope.js) | Who oversees what. - Super admin: role "admin" with no property. |
| [secrets.js](server/lib/secrets.js) | Password hashing (scrypt) and at-rest encryption for small secrets (AES-256-GCM). |
| [servers.js](server/lib/servers.js) | Are all the servers OK? One answer for the super admin's Admin page (next to Backups): |
| [stepup.js](server/lib/stepup.js) | Step-up: the most dangerous admin actions (permissions, people, password / authenticator resets, unblocking addresses, prices and setup) need proof of identity from the last few minutes, not just a va |
| [storesign.js](server/lib/storesign.js) | How the app and the property's media server (media-store.js) trust each other. |
| [tenant.js](server/lib/tenant.js) | Row-level security: which properties the current request may read and write. |
| [testdb.js](server/lib/testdb.js) | Test helper: a throwaway database per suite, on SQLite (default) or on a real PostgreSQL server when DB_DRIVER=postgres (see scripts/pg-fresh.sh). |
| [threats.js](server/lib/threats.js) | Threat detection: watches what the audit trail records (and refused requests), recognises attack patterns, maps them to MITRE ATT&CK, links them into an attack path per source and answers back automat |
| [totp.js](server/lib/totp.js) | RFC 6238 time-based one-time passwords (what Google Authenticator, Authy, Microsoft Authenticator and 1Password all speak). |
| [undo.js](server/lib/undo.js) | Undo for routine changes (a room marked clean by mistake, a facility closed by the wrong tap). |
| [userstate.js](server/lib/userstate.js) | The live state of every account (role, property, switched off?, token version), kept in memory so each request can be checked without a database call. |
| [validate.js](server/lib/validate.js) | Input hygiene for anything a person can type. |
| [vision.js](server/lib/vision.js) | Maiki Vision: the property's CCTV. cameras never in guest rooms (the zone list has no "room"). |
| [webhooks.js](server/lib/webhooks.js) | Webhooks: Maiki telling other apps what just happened (a ticket opened, a guest checked in, an invoice made, a double booking found). |
| [webpush.js](server/lib/webpush.js) | Phone alerts (Web Push), with Node's built-in crypto only. |

### server/routes

| File | What it is |
|---|---|
| [access.js](server/routes/access.js) | Roles & access (admins): see and change what each role may do. |
| [auth.js](server/routes/auth.js) | Sign-in: password (+ authenticator-app code for staff), lockout, recovery codes, emailed codes for a lost phone, forgotten passwords. |
| [bulk.js](server/routes/bulk.js) | Doing the same thing to several rooms or tickets at once ("Mark 6 rooms clean", "Assign these 4 to me"). |
| [desk.js](server/routes/desk.js) | The guest's requests to reception, and reception's list of them. |
| [dispatch.js](server/routes/dispatch.js) | Maiki technicians: the pool, sending one to a ticket's property, and calling them back. |
| [energy.js](server/routes/energy.js) | Maiki Energy API: solar, battery, inverter, generator and grid; |
| [finance.js](server/routes/finance.js) | A stay's money: its account (charges, payments, refunds, the plan for nightly or term billing), the day close (the cash counted against what the system says, with the difference kept), and the cost of |
| [guest.js](server/routes/guest.js) | Guest self-service. A guest never has an account: |
| [hospitality.js](server/routes/hospitality.js) | Rooms and maintenance for staff: the rooms list with each room's state, open tickets and device problems, and maintenance requests (raise, assign to a technician, resolve). |
| [integrations.js](server/routes/integrations.js) | Integrations API: connecting other apps to a property, both ways. |
| [me.js](server/routes/me.js) | Your own alert settings, plus admin views of the alert outbox. |
| [media.js](server/routes/media.js) | Maiki Media API: the property's own TV channels, the library, advert campaigns, messages and the screens. |
| [netplatform.js](server/routes/netplatform.js) | The network platform's API: equipment, VLANs, devices on the network and traffic (lib/netplatform.js), the collector's password, and the signed reports the collector sends. |
| [network.js](server/routes/network.js) | Internet links (the property's ISPs): their health readings, switching to another link by hand, the history of switches, and automatic failover after several bad readings in a row. |
| [overview.js](server/routes/overview.js) | The property overview: the rooms board in numbers (occupied, cleaning, blocked, arriving soon) and the other modules' headline figures, for the portal's first page. |
| [payments.js](server/routes/payments.js) | Invoices and payments: raise an invoice, read it, pay it (M-Pesa, Airtel Money or the simulator), the providers' signed callbacks (checked, fresh, never accepted twice, and confirmed with the provider |
| [poslink.js](server/routes/poslink.js) | Phase 36: the Maiki POS link. Maiki POS → here (signed, no sign-in): |
| [properties.js](server/routes/properties.js) | Properties: the list a super admin oversees (with live health for each), adding a new property with everything it needs to work on day one, and editing a property's details. |
| [property.js](server/routes/property.js) | Rooms and facilities for people: staff see everything about their property; |
| [reports.js](server/routes/reports.js) | Reports: how the property is doing over a date range. |
| [requests.js](server/routes/requests.js) | Guest housekeeping requests, the staff side: |
| [residents.js](server/routes/residents.js) | Guests on the property's books (long-stay guests, tenants, staff housing): |
| [roomHardware.js](server/routes/roomHardware.js) | Room hardware: what the in-room devices report (locks, meters, sensors, through the read-only installer gateway, lib/roomGateway.js) and the key jobs left by check-ins and check-outs (cut or cancel a  |
| [schedules.js](server/routes/schedules.js) | Routine maintenance: jobs that come round on their own. |
| [security.js](server/routes/security.js) | Threats & response (admin only, through the audit.view permission which only admins hold). |
| [setup.js](server/routes/setup.js) | Prices & setup: room rates (per room type), facility prices, and adding, editing, removing and restoring facilities. |
| [support.js](server/routes/support.js) | Support portal API. Every route: authenticate -> authorise against the specific ticket -> validate input -> act -> audit. |
| [users.js](server/routes/users.js) | People (admins): add accounts, change name / role / property / phone, switch an account off and on. |
| [vision.js](server/routes/vision.js) | Maiki Vision API: the property's CCTV. "vision.view" to watch cameras (every look is logged), "vision.events" to see, acknowledge and act on what the cameras saw and to save snapshots, "vision.setup"  |

### server/scripts

| File | What it is |
|---|---|
| [check-live.js](server/scripts/check-live.js) | Check a running Maiki OS from outside, as a visitor's browser sees it: |
| [dev.js](server/scripts/dev.js) | Starts the API server in local demo mode and adds sample tickets on the first run. |
| [drill-check.js](server/scripts/drill-check.js) | Smoke checks for a restored copy: run by deploy/drill.sh inside the throwaway app container, next to the app it started (never against production). |
| [explain.js](server/scripts/explain.js) | Which queries do the busy pages run, how long do they take, and does each one use an index? SQLITE_PATH=db/volume.db node scripts/explain.js DB_DRIVER=postgres DATABASE_URL=... |
| [loadtest.js](server/scripts/loadtest.js) | Load test: many staff at once on the volume properties (scripts/seed-volume.js --staff). |
| [make-demo-media.js](server/scripts/make-demo-media.js) | Makes the demo films, shows, welcome videos, adverts and lobby pictures for Maiki Media (no ffmpeg needed). |
| [move-media-to-store.js](server/scripts/move-media-to-store.js) | Move a property's uploaded videos and pictures from this app server to its media server (docs/media-server.md). |
| [nova-sim.js](server/scripts/nova-sim.js) | A stand-in for a TBB NOVA site feed (docs/tbb-nova.md), with the faults a real installation shows, so Energy can be checked before the real feed is connected, and an installer can rehearse what each f |
| [pg-fresh.sh](server/scripts/pg-fresh.sh) | Create a fresh PostgreSQL database with the base schema. |
| [preflight.js](server/scripts/preflight.js) | Check a settings file before the server starts: |
| [reset-account.js](server/scripts/reset-account.js) | The way back in for whoever runs the server, when nobody can reset the account from the app (the only super admin forgot their password or lost their phone). |
| [seed-demo.js](server/scripts/seed-demo.js) | Fills a RUNNING demo server with realistic tickets so every screen has something to show. |
| [seed-volume.js](server/scripts/seed-volume.js) | Fill a test or staging database with a realistic year of data, for query plans (scripts/explain.js) and load tests. |
| [unblock.js](server/scripts/unblock.js) | Lifts address blocks from the server, for when the blocked address is the admin's own and nobody can reach the app. |

### server/test

| File | What it is |
|---|---|
| [relay_standin.js](server/test/relay_standin.js) | A stand-in for the property's site relay (MediaMTX) for the tests: |
| [rtsp_standin.js](server/test/rtsp_standin.js) | A stand-in IP camera for the tests: answers RTSP DESCRIBE like a Hikvision or Dahua does. |
| [smtp_standin.js](server/test/smtp_standin.js) | A stand-in mail server for the tests (test_email_codes, test_e2e): |
| [snmp_standin.js](server/test/snmp_standin.js) | A stand-in switch / router for tests: a real SNMP agent (net-snmp) on a local UDP port that answers the standard tables the network collector reads (system, IF-MIB, BRIDGE/Q-BRIDGE, IP-MIB ARP, LLDP). |
| [test_access.js](server/test/test_access.js) | Roles & access: each role reaches what its job needs and nothing else; |
| [test_audit.js](server/test/test_audit.js) | Audit trail: every entry records when, who (name and role at the time) and which machine (network address, device, browser string, device ID); |
| [test_audit_coverage.js](server/test/test_audit_coverage.js) | Every button that changes something must leave a line in the audit trail. |
| [test_auth.js](server/test/test_auth.js) | Sign-in tests: passwords, lockout, MFA (TOTP + recovery codes), replay, forced change, admin reset. |
| [test_backup_scripts.js](server/test/test_backup_scripts.js) | The backup shell scripts without Docker, root or a real storage account: |
| [test_backups.js](server/test/test_backups.js) | Backup health: the status written by deploy/backup.sh (or the app's own SQLite snapshots) becomes one state for the Admin page; |
| [test_bulk.js](server/test/test_bulk.js) | Bulk actions: several rooms or tickets at once. |
| [test_cast.js](server/test/test_cast.js) | Guests cast their own apps to the room TV, on a Wi-Fi key per room that follows the stay (lib/roomwifi.js). |
| [test_db.js](server/test/test_db.js) | Constraint, API-flow and persistence tests. |
| [test_design.js](server/test/test_design.js) | Browser design checks: screens read and work on a phone and a laptop (nothing cut off, fingers-sized controls, errors shown on the field they belong to). |
| [test_dispatch.js](server/test/test_dispatch.js) | Maiki technicians and dispatch: technicians belong to Maiki OS, not a property. |
| [test_e2e.js](server/test/test_e2e.js) | End-to-end journeys: several people, each in their own browser, working one piece of work through the real apps from start to finish. |
| [test_email_codes.js](server/test/test_email_codes.js) | Emailed sign-in codes, the backup for a lost phone: |
| [test_energy.js](server/test/test_energy.js) | Maiki Energy: the simulated inverter keeps energy in balance and follows its rules (battery reserve, load shedding, generator), and the API shows, switches and sets up only what each person may, at th |
| [test_events.js](server/test/test_events.js) | Live updates (server-sent events): a stream ticket is single-use and bound to the caller; |
| [test_gates.js](server/test/test_gates.js) | Security gates: the settings preflight (scripts/preflight.js, lib/production.js) and the live check (scripts/check-live.js) against the real app, behind a local HTTPS proxy set up like Caddy (private  |
| [test_guest.js](server/test/test_guest.js) | Priority change + guest self-reporting. Usage: |
| [test_guest_extras.js](server/test/test_guest_extras.js) | Guest page extras: the Wi-Fi card (set in Prices & setup), rating a fix, and housekeeping requests (towels, a room clean…) that reach housekeeping and are marked done. |
| [test_hardening.js](server/test/test_hardening.js) | Hardening: HTTP-layer limits, safe body parsing, session revocation, step-up re-authentication, payment-callback freshness and replay, password choice rules, the hash-chained audit trail, trap paths a |
| [test_hardening2.js](server/test/test_hardening2.js) | Hardening, pass 2: the keyed seal on the audit trail (a rewritten history can't be re-sealed without the master key), sign-outs and switch-offs reaching a second server process, the allowed-hosts chec |
| [test_hardening3.js](server/test/test_hardening3.js) | Hardening, pass 3: request bodies must say they are JSON, staff phone numbers are sealed at rest (and numbers stored before that are sealed at start), security.txt, the security headers on the web pag |
| [test_hardening4.js](server/test/test_hardening4.js) | Hardening, pass 4: guest and resident details sealed at rest (lib/pii.js). |
| [test_hardening5.js](server/test/test_hardening5.js) | Hardening pass 5: the boxes on site and what they fill up. |
| [test_hardening6.js](server/test/test_hardening6.js) | Hardening pass 6: answers to an attack in progress. |
| [test_idempotency.js](server/test/test_idempotency.js) | Idempotency-Key on the routes the technician outbox uses: |
| [test_inbox.js](server/test/test_inbox.js) | The in-app inbox (the bell): alerts land there for everyone, whatever their SMS / WhatsApp setting; |
| [test_integrations.js](server/test/test_integrations.js) | Integrations: other apps, both ways. In: weather, exchange rates, booking-channel calendars (double bookings with Maiki stays raised at once) and any app's JSON, fetched through the outward guard (pub |
| [test_isolation.js](server/test/test_isolation.js) | Row-level security between properties: staff of one property can never read, change or even learn about another property's data, through any endpoint, and the database layer itself refuses it. |
| [test_load.js](server/test/test_load.js) | A bounded, authenticated read workload against an isolated process only. |
| [test_loadtest.js](server/test/test_loadtest.js) | The load-test tooling itself: seed-volume --staff makes sign-in-able accounts on the volume properties only, and a short scripts/loadtest.js run signs them in with their password, holds live streams,  |
| [test_media.js](server/test/test_media.js) | Maiki Media: the media folder is scanned (kinds and lengths read from the files), channels build a running order with programmes and advert breaks, TVs pair with a 6-digit code and get a key that only |
| [test_media2.js](server/test/test_media2.js) | Maiki Media, next parts: room TVs that greet the guest, the guest's phone as the TV remote, and live TV channels (IPTV) through the property's site relay. |
| [test_media3.js](server/test/test_media3.js) | Maiki Media, the lineup and the room-TV experience: |
| [test_mediastore.js](server/test/test_mediastore.js) | The media server: a second box that keeps a property's films and uploads (media-store.js, lib/mediastore.js). |
| [test_modules.js](server/test/test_modules.js) | Deployment switches: whole modules can be paused (MAIKI_MODULES_OFF=media,vision) and a production start refuses demo settings. |
| [test_network.js](server/test/test_network.js) | Network (Maiki Connect) API: links, readings, failover history and who may switch. |
| [test_network2.js](server/test/test_network2.js) | The network platform: equipment, ports, VLANs, devices on the network and traffic, read by the on-site collector (deploy/network-collector) from real SNMP agents (test/snmp_standin.js) and sent signed |
| [test_network3.js](server/test/test_network3.js) | The network collector across brands: stand-in SNMP agents (test/snmp_standin.js) that behave the way Cisco IOS, older TP-Link switches, Ubiquiti UniFi and Huawei do where they differ from the standard |
| [test_network4.js](server/test/test_network4.js) | MikroTik, equipment health and the live map. |
| [test_nightly.js](server/test/test_nightly.js) | Catch up missed nights and race two scheduler passes on isolated data; |
| [test_notify.js](server/test/test_notify.js) | Alert tests: SMS + WhatsApp outbox against mock providers (no real network, no real SMS). |
| [test_nova.js](server/test/test_nova.js) | Run directly with Node. A local fixture stands in for the installer's feed, and scripts/nova-sim.js plays the faults a real NOVA installation shows (offline, slow, stale, wrong site, bad values, mains |
| [test_overview.js](server/test/test_overview.js) | Checks the support overview numbers: tickets per team, open and overdue counts, before and after new tickets. |
| [test_payment_adapters.js](server/test/test_payment_adapters.js) | Mobile money through the adapters, against stand-ins for the M-Pesa Daraja and Airtel Africa sandboxes in this process: |
| [test_people.js](server/test/test_people.js) | People (admin) and housekeeping cleaning: |
| [test_pg_rehearsal.js](server/test/test_pg_rehearsal.js) | Exercise the production PostgreSQL DDL and policies in a disposable engine. |
| [test_poslink.js](server/test/test_poslink.js) | Phase 36: the signed link with Maiki POS. |
| [test_properties.js](server/test/test_properties.js) | Properties and the super admin: the super admin (admin with no property) sees and adds properties and creates admins; |
| [test_push.js](server/test/test_push.js) | Phone alerts (Web Push): the encryption matches the RFC 8291 test vector, the VAPID signature verifies, only real push services can be subscribed (no pointing the server at internal addresses), alerts |
| [test_recovery.js](server/test/test_recovery.js) | Checks backup recovery: a snapshot with its photo files is taken, verified and restored into an empty folder; |
| [test_reports.js](server/test/test_reports.js) | Reports: the figures match what happened (raised, fixed, on time, repeat rooms, technicians, guest rating); |
| [test_reset_account.js](server/test/test_reset_account.js) | scripts/reset-account.js: the server owner's way back in when nobody can reset the account from the app. |
| [test_residents_ui.js](server/test/test_residents_ui.js) | Run after building the client. All data is held in an isolated SQLite database. |
| [test_room_gateway.js](server/test/test_room_gateway.js) | All requests use an isolated loopback fixture and an in-memory database. |
| [test_room_states.js](server/test/test_room_states.js) | Room states and the front-desk / housekeeping actions: |
| [test_room_upgrade.js](server/test/test_room_upgrade.js) | Rehearse upgrading an occupied property without opening an existing database. |
| [test_rooms.js](server/test/test_rooms.js) | Room and facility detail tests: what staff see, what a guest sees, open-now logic, status changes, ticket links and database rules. |
| [test_schedules.js](server/test/test_schedules.js) | Routine maintenance: a due schedule raises exactly one ticket; |
| [test_schema_parity.js](server/test/test_schema_parity.js) | Both databases must end up with the same shape. |
| [test_security.js](server/test/test_security.js) | Photos on tickets (WhatsApp-style) and threat intelligence: |
| [test_setup.js](server/test/test_setup.js) | Prices & setup (room rates, facility prices, add / edit / remove / restore facilities) and ticket photos stored as files on disk (checked by hash, old database-stored photos moved out at start-up). |
| [test_support.js](server/test/test_support.js) | Support module tests: access control, tenant isolation, workflow, SLA engine, tamper resistance, rate limiting. |
| [test_teams.js](server/test/test_teams.js) | Admin › Teams: who works the support tickets. |
| [test_ui.js](server/test/test_ui.js) | Browser end-to-end test: the real pages, real sign-in with MFA, a guest on a phone, a technician going offline. |
| [test_vision.js](server/test/test_vision.js) | Maiki Vision: watching the cameras is allowed only to the right roles and every look is logged; |
| [test_vision2.js](server/test/test_vision2.js) | Maiki Vision, next parts: the site relay (the property's video box), live video, recordings and playback, events reported by the box with their clips, and camera health that raises tickets. |
| [test_vision3.js](server/test/test_vision3.js) | Maiki Vision: connecting real IP cameras. |
