# Maiki OS: run it on your computer

Two folders, one project:
- **`client/`** is the frontend: the staff portal, the technician phone app and the guest page.
- **`server/`** is the backend: the API, the database and sign-in.

## 1. Install once
- **Node.js 22.13 or newer** (the LTS from https://nodejs.org). Check: `node -v`
- **VS Code** (https://code.visualstudio.com)

## 2. Open, install, start
1. Unzip, then in VS Code: **File > Open Folder…** and pick the `maiki-os` folder.
2. Open the terminal (**Terminal > New Terminal**) and run:
   ```
   npm install
   npm run dev
   ```
   (Or after `npm install`, press **F5** and pick **"Maiki OS: dev (client + server)"**.)
3. Open **http://localhost:5173**.

`npm run dev` starts both halves:
- the **server** on port 4000, in demo mode. The first run creates `server/db/dev.db` with 40 rooms, facilities, staff and sample tickets.
- the **client** on port 5173 (Vite). It reloads the page as soon as you save a file in `client/`.

The terminal prints the links and a guest room code.

## 3. What to try
| Open | Do this |
|---|---|
| http://localhost:5173 | Click **Amina (Property Manager)**. You land on the **Overview**: occupancy, open tickets, internet, arrivals, what needs attention, power now, a mini camera wall and what is on TV now on each channel. Press **Ctrl+K** to jump to any page or room. |
| Network | **Maiki Connect**: tabs for **Overview** (equipment answering, devices on the network, traffic now and over 24 hours, VLANs), **Map** (the live network map: internet, router, switches and access points joined by their cables, each cable coloured by how full it is, beads moving along busy ones; pick a piece of equipment for its CPU, memory, temperature and port traffic graphs, or a cable for its traffic; it redraws with each report), **Equipment** (each router, switch and access point with its brand, its CPU, memory and temperature, and its ports: state, VLAN, traffic, errors; **Graphs** for its health and any port over time; a note on any device that does not share something, such as its MAC table), **Devices** (every active device with its IP, MAC, VLAN and the port or access point it is on, and its Wi-Fi signal where the access point shares it; search, VLAN filter, CSV), **VLANs** (devices and traffic per VLAN), **Internet** (each link's latency, failover history, and as a manager **Switch to** a backup link) and, for the Platform Admin, **Collector** (set up the on-site box that reads the equipment). On this PC a property with no collector shows a simulated network, marked as such. Front desk sees only Overview and Internet. |
| Support | See the queue, open a ticket, assign it, change its priority. **What do P1 to P4 mean?** opens a key: P1 Critical (whole property or safety; reply 15 min, fix 4 h), P2 High (many guests or money), P3 Normal (one room or device), P4 Low (requests). Raising a ticket shows the same as cards with examples. |
| Rooms | Every room's state at a glance: **occupied**, **booked**, **empty**, **being cleaned**, **under maintenance**. Click a state card to filter. Open room **109**: **Book…** it, **Check in**, **Check out**. Room **203** (TV offline) and **204** (Wi-Fi ticket) show device health and open tickets. Issue a **New guest code**. |
| Guests (in Rooms) | **Rooms → Guests**: the guest book. Add a guest or import a CSV, then on a profile **Check in now** (a guest at the desk: pick a clean, empty room, and the stay is linked to the profile in one step) or **Book a room** for chosen dates (the departure may stay open) or join the **Waiting list** for those dates. **Group booking** reserves up to 100 guests for the same dates in one go, after a preview. There are no semesters: a longer stay is an **Extend** on the room. In **Finance**, a manager bills a stay nightly at the booked rate or by **monthly rent** (the first month at once, then one a month until departure). |
| Facilities | Pool, gym, laundry (limited), restaurant and more. |
| Admin › Properties | As **Platform Admin** (the **super admin**): every property with its live health (occupancy, open and overdue tickets, staff, internet) and whole-system totals. **Add property** (name, kind, town, internet links, and optional starter rooms: floors × rooms per floor, room type and nightly rate, previewed before saving); the new property opens at once. **Open** one, or use **Viewing property** at the top of the sidebar, to work in it. **Edit details** any time. Add a **property admin** under People (role Admin, pick the property): they run that property fully but never see another one, the audit trail or Roles & access. |
| Admin › Tickets | **Tickets** (top right of Admin) opens a drawer with every raised ticket: tabs per status with counts, filter by property (super admin), priority or search; tap a row to see room, incident, team, who is on it, the deadline and **Open ticket**. Esc closes it. |
| Send a technician | Technicians (Joel and the service desk) work for Maiki OS, not one property. On a ticket, **Maiki technician** → choose one → **Send technician**: they get the job and can reach that property until it is fixed, handed on or **Recall**ed. Sign in as **Joel (Technician)** on `/tech`: jobs are grouped by priority, each card shows the **room**, the **incident type** and the **priority**, and the job opens with a job sheet. |
| Messages (the bell) | The bell in the sidebar (and at the top on phones and in the technician app) collects everything meant for you: new jobs, escalations, a room ready for today's guest, a technician on the way. Tap one to open it. |
| Undo and many at once | After marking a room clean (or similar), the message has **Undo** for a few seconds. On **Cleaning** and **Support**, tick several rooms or tickets and act on them together. |
| Shortcuts | Press **?** for keyboard shortcuts: **N** new ticket, **/** search, **G** then **R** for Rooms, and more. Lists say when they were last updated and refresh when you come back to the tab. |
| New property checklist | **Overview** shows what a new property still needs (rates, rooms, staff, a first guest code…), and **Admin → Properties** shows it per property. |
| Separate properties | Switch between Kilimani and WaterVibe with **Viewing property**: each shows only its own rooms, tickets, facilities, prices and payments. The separation is enforced by the database itself (row-level security), not only by the pages. |
| Admin › People | As **Platform Admin**: **Add person** (name, role, property), copy the one-time password; edit role or property, issue a new password, **Switch off** an account (signed out at once), **Sign out** a person on every device (lost phone, left the job). |
| Admin › Teams | Below People: each support team with its people and **Lead**. **Add someone…** offers only who fits (technicians for the central L1/L2/L3 teams, the property's own staff for its on-site team); **Make lead**, or remove (their open tickets go back to the team's queue). A property admin sees only their own on-site team. |
| Cleaning | As **Grace (Housekeeping)**: rooms to clean (guests arriving soonest first) with **Start** and **Done**, daily service for occupied rooms, and facilities. Everyone sees who cleaned what and when. |
| Prices & setup | As **Platform Admin**: **Add room type** (name, beds, guests, size, price per night, what the rooms come with), then **Add room** (number, type, floor read from the number, devices); the room appears on the board, empty and ready to book. Delete a type once no rooms use it. **Change a room's type** (super admin only): pick a room and its new type to move it to that type's price and amenities; a guest already booked or in the room keeps their price. Change each room type's **price per night** (shows the change in % and asks twice for very big changes), set facility prices (**Free** or **Guests pay**: KES and per visit / person / hour / day / night / kg / item), **Add facility**, **Edit**, **Remove** (hidden but kept; refused while it has open tickets) and **Restore**. Admins can give this to managers under Roles & access. |
| Roles & access | As **Platform Admin**: a grid of what each role (Manager, Front desk, Housekeeping, Technician) may see and do. Flip a switch, review, **Save changes**; it applies at once and is audited. Admin and Guest are fixed. Sign in as **Grace (Housekeeping)** to see a smaller menu: no Network, no guest codes. |
| Audit & security | Sign in as **Platform Admin**. At the top, **Threats**: a live threat level, each attacker's **attack path** along the MITRE ATT&CK kill chain (how far they got, what usually comes next, what to do now), detections with their ATT&CK technique, and blocked addresses. Attackers guessing passwords or guest codes are blocked for 30 minutes automatically; **Block address**, **Unblock**, **Switch off** an account, **Acknowledge** or **Resolve** from here. Below: every sensitive action with the exact time, the person, what changed and the machine it came from (device, network address, device ID). Filter by period, category, person or address; failed sign-ins are flagged red; **Export CSV**; **Verify integrity** re-checks the audit trail's hash chain and names the first entry that was edited or removed. |
| Forgot password? | On the sign-in page: your user ID, the 6-digit code from your authenticator app and one saved recovery code let you choose a new password. No authenticator? An admin gives you a temporary password under People; it works for 7 days. |
| My account | **Sign out all my devices** ends every sign-in of yours at once (this one too). Changing your password does the same for your other devices. Passwords attackers try first, your name or user ID, and your last 5 passwords are refused. |
| Confirm it's you | Signed in with a password, the most dangerous admin changes (people, password resets, role permissions, unblocking, prices & setup) ask for your password again (and your authenticator code) if you last proved it more than 5 minutes ago. The one-click demo sign-in skips this. |
| Live | Open the same page in two windows (say **Rooms** as Amina and **Cleaning** as Grace). Mark a room clean in one: the other shows it within a second, marked **Live**. A new urgent ticket pops up as a message with **Open**. |
| Reports | As Amina or **Platform Admin**: tickets raised and fixed per day, the share fixed on time, fix time by kind of problem, rooms with repeat problems, technicians, guest ratings and internet uptime. **Table** under each chart, **CSV** downloads, **Print / Save as PDF**. An **Energy** section shows the period's solar, use, green share, savings, power cuts, generator runs, load saving, the full power log, equipment and loads. The super admin can compare every property (energy included). |
| Energy | As Amina or **Platform Admin**: **Maiki Energy**. A live system-flow picture (solar, mains, battery, loads, generator around the inverter, beads moving the way power flows) with a tile each for solar, battery, mains, generator and loads; **Save as PDF** at the top. A live picture of where the power comes from right now (solar, mains, generator, battery) and where it goes; the battery's charge and how long it lasts; today's solar, use, green share, money saved, diesel and CO₂ avoided; the last 24 hours and each day's mix (7 / 30 / 90 days, with **Table** and **CSV**). **What to do** suggests actions (clean dusty panels, turn on room energy savers, raise a job for a hot inverter) with one-tap buttons. Switch **smart loads** (pool pump, laundry, EV chargers…) on and off; tap a room to switch its **energy saver**; equipment with make, model, size, health and warranty. When mains go off and the battery runs low, loads marked "can wait" switch off by themselves, then comfort loads; essential ones never. The admin adds equipment, loads and prices. |
| TV & media | As Amina or **Platform Admin**: **Maiki TV**, the property's own channels. **On air** opens like a streaming app: a big live picture of what is playing now (it changes channel every 14 s; **Listen in** for sound, **On every screen** to switch all TVs to it), then rows of films, shows, welcome videos, adverts and screens. Click any title for its details sheet: a preview, which loops it is in, **Add to its loop** or **Schedule** it every day at a time. Below, you can push an **announcement** (fire drill, pool closed) or a **ticker** line to all screens or some places. **Guide** is each channel's running order for a day. **Channels**: click a channel to edit everything in one panel: number, name, kind, picture time, adverts, its playlist (reorder, seconds per picture) and its set times (add, list, remove). **Library**: films, shows and adverts from the media folder (`server/media/prop_kilimani`) plus uploads; click **Edit** on any title. **Adverts**: campaigns with dates, channels and plays per day; click a campaign to change any part of it. **Screens**: the TV in every room is listed by itself, floor by floor (green on, amber off, dashed not yet connected; filter All / On / Off / Not connected). Tap a room that is not connected and **Connect** opens pairing with that room already chosen: only the TV's code is left to type. Other screens (lobby, restaurant…) open in the same editor (name, place, room, channel, guest switching, unpair). Every editor asks before throwing away unsaved changes; **Ctrl+Enter** saves. |
| Maiki TV on a screen | Open http://localhost:5173/tv in another window (or on a smart TV's browser on the same network). It shows a 6-digit code. As **Platform Admin**, **TV & media → Screens → Pair a screen**: type the code, name it, pick where it is. The window starts playing by itself. Remote keys: **↑/↓** or digits change channel, **G** the guide, **OK/Enter** sound on. A room TV first shows a welcome page with the Wi-Fi. |
| CCTV | As Amina or **Platform Admin**: **Vision**. It opens on one large live camera that patrols the online cameras every 8 s (**Hold this camera** stops it, the numbers pick one), then **Moments**: people, vehicles and after-hours movement as pictures; click one to see the frame, mark it seen or raise a ticket. Below that, a wall of live cameras (1, 4 or 9 at a time, by zone); tap one to open it large and save a snapshot. **Events**: people, vehicles, after-hours movement in watched areas, cameras going offline; mark them seen or raise a ticket. As **Platform Admin**: **Cameras** to add or edit a camera in one panel (Basics, Connection with **Test the picture**, Recording and alerts), move cameras up or down to set the order on the wall, and change the after-hours and offline rules (a save bar appears once something changed); **Viewing log**: who watched which camera, when. |
| Integrations | As **Platform Admin**: **Integrations → Add an app**. Connect **Weather** (latitude and longitude) or **Exchange rates** and see them on **Connected apps**; a **Booking channel calendar** (an Airbnb or Booking.com .ics address and the room number) brings in that room's bookings and raises a double booking with a Maiki stay at once. **API keys** let an accounting app, dashboard or Google Calendar read rooms, bookings, tickets or invoices (never guest names); **Webhooks** post new tickets, check-ins and double bookings to Slack, Teams, Google Chat, Discord or Zapier. See [docs/integrations.md](docs/integrations.md). |
| Servers | As **Platform Admin**: **Admin**, under **Backups**. One line per server with its state in words: this one (disk, memory, up time), the database, and each property's media server, camera relay and network box. **Check now** checks the media servers again; they are also checked every 5 minutes. |
| Maiki POS link | As an admin: **Admin → Maiki POS link**. Give the Maiki POS address and press **Make the link**: the link ID, property ID and secret are shown once, to type into Maiki POS → Settings → Connections. Check-out then asks Maiki POS what is owed, and guests get an **Order** tab on their room page. A property not using Maiki POS yet: **Switch the link off** there (admins only); check-out then goes ahead without it. See [docs/maiki-pos-link.md](docs/maiki-pos-link.md). |
| Hide films from guests | As **Platform Admin**: **TV & media → TV settings → Films and series for guests**, untick *Guests can see films and series*. Every film and episode disappears for guests (the channels skip them; On demand, the TV guide and the guest app leave them out) while nothing is removed and staff still watch in the portal. Tick it again to bring them back. |
| Movies & series | As **Platform Admin**: **TV & media → TV settings → Movies & series on phones and laptops**. Switch it on for guests (a **Watch** tab in the guest app) and for staff (**Movies & series** in the menu), each on its own. The titles are the ones marked **On demand**, up to the on-demand age rating. Movies and Series (seasons and episodes) with pictures (made once on the media server by its converter: see `docs/media-server.md` › Thumbnails), a search, and a full-screen player with no download button; where you stopped is kept on that device. |
| Guests cast their own apps | As **Platform Admin**: connect the property's UniFi console under **Integrations → UniFi room Wi-Fi keys** (a Wi-Fi key per room, new for every stay, made at check-in and removed at check-out), give each room TV its **Cast name** (**TV & media → Screens**), then switch on **TV & media → TV settings → Guests cast their own apps**. Guests see **Watch your own apps** in the guest app's Room tab (their room's key with Copy) and on the TV (**Menu → Your apps**, a QR code that joins the room's Wi-Fi), then cast Netflix, YouTube, Showmax or Prime Video from their phone. Reception sees each room's key state on the room page, with **Show the key** and **Make a new key** (both ask you to confirm it's you). Needs Google TV / Android TV in the rooms. See [docs/guest-casting.md](docs/guest-casting.md); checked against a stand-in controller, not yet a real one. |
| Media server | As **Platform Admin**: **TV & media → TV settings → Media server**. A second box (on this PC a second Hyper-V VM) keeps the films, uploads and camera recordings, so a full media disk can never stop sign-ins. Give its Tailscale address and password, press **Test** (it shows the free space) and **Save**; new uploads then go there and play from there. See [docs/media-server.md](docs/media-server.md). |
| Routine jobs | **Prices & setup → Routine maintenance** (Platform Admin): "Service the pool pump every 30 days". A ticket is raised by itself when it's due. |
| Kiswahili | **SW** at the top of the technician app and the guest page, or **My account → Language**: the technician app, the Cleaning page and the guest page switch to Swahili (a first translation: please have a native speaker check it). |
| Phone alerts | **My account → Allow phone alerts** (or the card under the technician's jobs): new jobs and messages arrive on the phone even when Maiki is closed. Needs HTTPS or localhost; on iPhone, add Maiki to the Home Screen first. |
| http://localhost:5173/tech | Click **Joel (Technician)**. Open a job: one-tap updates (**On my way**, **Arrived**, **Waiting for parts**…), **Send a photo** (camera or gallery, preview and caption, like WhatsApp), **Put room under maintenance** / **End maintenance**, add a note, mark it fixed (both open as a sheet from the bottom). The next step is the one filled button in the bar along the bottom. Works with no signal: the bar at the top says **Offline · 1 waiting to send**, and the job and its card show what is still on the phone until the signal returns. |
| http://localhost:5173/guest?r=204 | Type the room code from the terminal, see the room as a guest, report a problem (add a photo with the camera button), then find it in the staff queue. On a phone the tabs sit along the bottom, in thumb reach; every control is at least 48 px tall. **Order** (where Maiki POS is linked): a dish's choices open as a sheet from the bottom, the basket bar stays above the tabs, and paying by M-PESA shows its three steps (number, PIN on your phone, paid). |
| **Brian (Front Desk)** | See what front desk can and can't do. |
| **Grace (Housekeeping)** | Rooms only: mark rooms clean when they are ready. |

**Real sign-in** also works: user ID such as `u_manager`, password `Maiki-Local-2026!`. You'll be asked to
change the password, and managers, admins and technicians must add an authenticator app.

Alerts (SMS and WhatsApp) print in the server's output as `[notify:dry-run]` instead of being sent.

## 4. Where to edit
```
maiki-os/
├─ package.json              workspaces + the commands below
├─ scripts/dev.js            starts server + client together
├─ client/                   FRONTEND
│  ├─ index.html             staff portal page
│  ├─ tech.html              technician phone app page
│  ├─ guest.html             guest page
│  ├─ vite.config.ts         dev server, /v1 proxy to the API, React + Tailwind, build settings
│  ├─ tsconfig.json          TypeScript settings
│  ├─ public/                copied as-is: icon, app manifest, offline service worker (sw.js)
│  └─ src/                   React + TypeScript, styled with Tailwind classes
│     ├─ main-portal.tsx     one entry per page (also main-tech.tsx, main-guest.tsx)
│     ├─ index.css           Tailwind + the Maiki colours (bg-panel, text-gold, border-line …)
│     ├─ api/                client.ts (API calls, sign-in token), types.ts (what the API returns)
│     ├─ auth/               sign-in, authenticator setup, change password
│     ├─ components/         shared pieces: buttons, cards, fields, timeline, toasts
│     ├─ hooks/              routing (#/…), data loading, keeping the session alive
│     ├─ lib/                labels, time formatting, storage helpers
│     └─ apps/               portal/ (staff screens), tech/ (technician + offline outbox), guest/
└─ server/                   BACKEND
   ├─ server.js              API routes; serves client/dist in production
   ├─ routes/                auth, me, property (rooms), support, guest, payments, network, hospitality
   ├─ db/                    schema, migrations (SQLite + PostgreSQL), repository, backups
   ├─ lib/                   tokens, MFA codes, encryption, alerts, rate limits, validation
   ├─ scripts/               dev.js (demo server), seed-demo.js, pg-fresh.sh
   ├─ test/                  automated tests
   └─ .env.example           settings (copy to server/.env)
```
- Edit in `client/`: save, and the browser updates by itself.
- Edit in `server/`: stop with Ctrl+C and run `npm run dev` again.

## 5. Other commands
| Command | What it does |
|---|---|
| `npm run dev:reset` | wipe the local data and start fresh |
| `npm test` | 2680 automated API checks |
| `npm run build` | build the web apps into `client/dist` |
| `npm start` | build, then run like a real server: everything on http://localhost:4000 |
| `npm run browsers`, then `npm run test:ui` | browser checks (installs Chromium once) |
| `npm run deps:latest` | update every package to its newest version |

`.vscode/maiki.http` lets you call the API straight from VS Code (REST Client extension).

## 6. The look
**Modern Maiki.** Deep teal and gold, solid cards with a fine edge, one main action per screen (gold), and quiet motion.
Page titles and big figures use *Plus Jakarta Sans*, everything else *Inter*; both are bundled with the app (no outside
fonts). The sidebar is grouped: **Operations**, **Property systems**, **Insight**, **Account**. On phones every control is
at least 44 px tall, and every text colour reads at 4.5:1 or better in both themes. Labels are in sentence case (no
spaced capitals), a card inside a card is flat (no second shadow), and big figures use the display face
(`npm run test:design` checks all of this).

**The technician app** is made for one hand and gloves: every control is at least 48 px tall (the header's round
buttons 44 px), each job card is one big target, and a job's actions sit in a bar along the bottom with the next step
as the only filled button. Notes and "fixed" open as sheets from the bottom (the shared `BottomSheet` in
`client/src/components/sheet.tsx`, also used by the guest's dish choices). On phones under 380 px wide the language and
theme buttons move out of the header; they are in **My account → Language and look**.

**Maiki TV** is read from across a room: no text smaller than 24 px on a 1080p screen (1.25vw), titles in the display
face, sentence case, a thick gold ring where the remote is, and everything inside a title-safe margin
(`--tv-safe`, 3.5% of the width) so a TV that crops its edges still shows it all. Films on demand show four a row.

**On real devices:** [docs/device-check.md](docs/device-check.md) is a 20-minute check for a real Android phone and
a smart TV (the automatic checks use simulated ones). Toasts come up above any bar fixed to the bottom of the screen
(`useToastClearance` in `client/src/components/toast.tsx`).

**The water.** A slow wave surface across the top and soft moving light behind the pages. The guest's screens also have
light rays and a few bubbles; the staff portal and the technician app stay calm. The water pauses while the tab is hidden and
stops for the operating system's *reduce motion* setting, or **My account → Motion** (per browser). The styles are in
`client/src/index.css` (`.surface`, `.uw`, and the shape, shadow and motion values in `@theme`), the components in
`client/src/components/underwater.tsx` and `client/src/components/ui.tsx`.

**Light and dark.** Appearance is **Auto** by default: it follows the device's light or dark setting and switches with it.
Pick Light or Dark with the switch at the bottom of the sidebar (or **My account → Appearance**, the round button in the
technician and guest headers, and on the sign-in page). The choice is kept per browser. Colours are variables in
`client/src/index.css`; the light palette is the `[data-theme="light"]` block, so use the theme colours (`text-fg`, `bg-panel`,
`border-edge/10` …) rather than fixed ones like `white/10`.

## 7. Be aware
- **Demo mode is for your computer only**: anyone can click a name and sign in. A real server follows [`DEPLOY.md`](DEPLOY.md): `NODE_ENV=production`, PostgreSQL and strong secrets. It refuses to start with demo sign-in on, and a new database starts clean (only the platform admin, no demo property). For the pilot, TV & media and CCTV are paused with `MAIKI_MODULES_OFF=media,vision`. To let testers reach the test VM over the internet, see "Test on the internet from the VM" there; if your own address gets blocked after failed sign-ins, see "Blocked?"; if the VM has no internet, see "VM has no internet?".
- Room device status (lock, TV, Wi-Fi) is sample data until it's connected to the MikroTik and access points.
- Payments (M-Pesa, Airtel) are simulated. The network (equipment, devices, VLANs, traffic and link readings) is simulated on this PC only, until a network collector is set up; a real server never makes network figures up and shows "not measured yet" instead.
- **Energy readings are simulated** from each property's equipment, loads and rooms (sun, Nairobi rainy seasons, dust, mains outages) until the inverters and meters are connected. The first visit to Energy fills in 90 days of history, which takes a few seconds.
- **The 8 demo cameras are simulated** (drawn pictures and made-up events) until real cameras are added under **Vision → Cameras**. Real cameras must be on the property's own network.
- **TV & media plays MP4 (H.264) and WebM** files, plus JPEG/PNG/WebP pictures. MKV, AVI and MOV files are listed but must be converted to MP4 first. A media server does that by itself (and fixes DTS or Dolby sound, which browsers play silently): see [docs/media-server.md](docs/media-server.md). Without one, use HandBrake. The demo films in `server/media` are made by `node server/scripts/make-demo-media.js`.
- Phone alerts go through Google's, Mozilla's, Apple's or Microsoft's push service (encrypted so they can't read them). Set `MAIKI_VAPID_*` on a real server so alerts keep working if it moves.
