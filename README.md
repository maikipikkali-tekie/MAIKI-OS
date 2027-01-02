# Maiki OS

Africa's Smart Living Operating System: a local-first edge node for a property (rooms and facilities,
support ticketing, sign-in with MFA, SMS/WhatsApp alerts, payments and network).

New here? Read **START-HERE.md**. It gets you running in a few minutes.

Putting it on a server: **[INSTALL.md](INSTALL.md)** (install), **[SETUP.md](SETUP.md)** (first admin, properties, people),
**[CHECKLIST.md](CHECKLIST.md)** (tick-box go-live steps) and **[MIGRATION.md](MIGRATION.md)** (moving to the system server).
Finding your way in the code: **[CODE-MAP.md](CODE-MAP.md)**.

## Monorepo layout (npm workspaces)
| Folder | What | Tech |
|---|---|---|
| `client/` | The three web apps: staff portal, technician phone app, guest page | **React 19** + **TypeScript**, styled with **Tailwind CSS 4**, built with **Vite** (multi-page) |
| `server/` | The API, database, sign-in, alerts, tests | **Node.js 22.13+**, built-in SQLite, PostgreSQL via **pg** |

How they talk: in development Vite (port 5173) serves the apps and forwards every `/v1/...` call to the
server (port 4000). In production `npm run build` writes the apps to `client/dist`, and the server serves
them and the API from one port, under a strict content-security policy.

## Commands (run from this folder)
| Command | What it does |
|---|---|
| `npm install` | install everything for both workspaces (run once) |
| `npm run dev` | server in demo mode + Vite client with live reload. Open http://localhost:5173 |
| `npm run dev:reset` | same, after wiping the local demo database |
| `npm run build` | type-check, then build the web apps into `client/dist` |
| `npm run typecheck -w client` | type-check the web apps only |
| `npm start` | build, then run the server like production on http://localhost:4000 |
| `npm test` | 2651 API checks in 52 suites (SQLite) |
| `npm run test:readiness -w server` | schema parity between the two databases, the security gates (settings preflight, live HTTPS and header check), backup health and the backup scripts, PostgreSQL rehearsal, restore and load checks, and the load-test tooling (see `docs/phase-15.md`) |
| `npm run loadtest -w server -- --base <url>` | the pilot's peak against a running server: 300 live connections, 40 requests a second, with seven PASS/FAIL targets (see `docs/phase-15.md`) |
| `node server/scripts/nova-sim.js` | a stand-in TBB NOVA feed with 20 faults, for rehearsing Energy before the real feed (see `docs/commissioning.md`) |
| `npm run test:pg` | the same on PostgreSQL (see `server/README.md`) |
| `npm run browsers` then `npm run test:ui` | install Chromium once, then 325 browser checks against the built apps |
| `npm run test:design` | 112 design checks on phone, laptop and 1080p TV sizes: colour contrast in both themes, sentence-case labels, no card inside a card, the display face on big figures, the guest app's tab bar, choice sheet and M-PESA steps, server thumbnails, Movies & series, the technician app's 48 px controls, bottom action bar, note and fixed sheets and offline marks, toasts above the bottom bars, the TV's 24 px text, remote focus ring and title-safe margin, the TV's "Your apps" page and the guest's "Watch your own apps" card, no sideways scrolling from 360 to 1920 px, 44 px touch targets, focus rings, calm motion, nothing cut off, errors on the field they belong to |
| `npm run test:e2e` | 70 checks over 7 end-to-end journeys, several people each in their own browser (guest report to rating, checkout with a balance, strict turnover, property isolation, permissions, authenticator, recovery and emailed codes, password guessing) |
| `npm run deps:latest` | bump every dependency to its newest release and reinstall |

## Dependencies
| Package | Workspace | Why |
|---|---|---|
| `react`, `react-dom` | client | the user interface |
| `lucide-react` | client | icons |
| `@fontsource-variable/inter` | client | the Inter font, served from this server (the security policy blocks font CDNs) |
| `vite`, `@vitejs/plugin-react` | client (dev) | dev server with live reload, API proxy, production build |
| `tailwindcss`, `@tailwindcss/vite` | client (dev) | styling; the Maiki colours are defined in `client/src/index.css` |
| `typescript`, `@types/react`, `@types/react-dom` | client (dev) | type checking |
| `pg` | server | PostgreSQL driver with TLS and SCRAM sign-in for production |
| `playwright` | server (dev) | browser tests |

Server settings (port, database, secrets, SMS/WhatsApp providers): `server/.env.example` and `server/README.md`.

**Going live:** see [`DEPLOY.md`](DEPLOY.md): one Docker image, Caddy for HTTPS, managed PostgreSQL, and a server that refuses to start with demo settings.
