---
name: maiki-harden
description: Security hardening pass for Maiki OS. Finds and fixes the next most valuable weaknesses (auth, sessions, input handling, uploads, HTTP layer, audit integrity, detection and response), each with tests. Use for "harden", "make it unhackable", "security pass", "continue improving security", or when run on a loop.
---

# Maiki OS hardening pass

Goal: make the system as hard to break into as practical, one verified improvement at a time.
Each run picks the most valuable open items from the backlog below, implements them with tests,
and records what was done at the bottom of this file so the next run continues instead of repeating.

## Ground rules (do not skip)
- The repo is `e:\MAIKI OS\maiki-os` (npm workspaces: `server/` Node 22 plain http + SQLite/Postgres, `client/` React 19 + TS + Vite + Tailwind 4). Not a git repo: never commit.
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
- **Anchor the audit hash chain**: the chain (`lib/auditchain.js`) uses plain SHA-256, so someone with write access to the database can rewrite a row AND recompute every later hash. Key it (HMAC with a key kept outside the database, like `MAIKI_MASTER_KEY`) and/or publish the head hash regularly (alert outbox / daily digest) so a rewritten chain no longer matches what was sent out.
- **Revocation across processes**: token versions are in the database but cached per process (`lib/userstate.js`); with more than one server process a sign-out only reaches the others on restart. Re-read `token_version` on a short timer or on each refresh, or move the cache to a shared store, before scaling out.

### Medium
- **Bigger common-password list**: `lib/passwords.js` has ~200 bases plus leet/tail normalisation; ship a hashed top-10k list (k-anonymity style prefix file) for better coverage.
- **Guest tokens and revocation**: guest sessions skip the token-version check (they have no user row); confirm check-out / code revoke kills a live guest token at once, or give guest sessions their own version.
- **Bodies without a Content-Type**: `server.js` refuses non-JSON types (415) but still accepts a body with no Content-Type at all; require `application/json` once every client is known to send it.
- **Webhook log growth**: `payment_webhook_log` is also the replay store; prune rows older than the freshness window plus a margin.
- **Active sessions list**: show each person their signed-in devices (device, address, last seen) with "sign out this device".
- **Login anomaly → forced MFA**: after a `suspicious_login` or `new_device_privileged` alert, require MFA on that account's next request.
- **Host header / DNS rebinding**: in production refuse requests whose `Host` is not in `MAIKI_ALLOWED_HOSTS`.
- **Secrets at rest**: confirm phone numbers and TOTP secrets are encrypted with `MAIKI_MASTER_KEY` (`lib/secrets.js`); encrypt backups (`db/backup.js`) when a key is set.
- **Upload hardening**: per-ticket photo cap (e.g. 30), total uploads quota per property, reject images with absurd declared dimensions (decompression bombs) by reading the header.
- **Rate limits survive restarts / multiple processes**: move counters to the database or document the single-process limit.
- **Dependency audit**: run `npm audit --omit=dev` in both workspaces; fix or document findings.

### Lower / polish
- `/.well-known/security.txt` with a contact placeholder and policy.
- Security headers on static files: add `Permissions-Policy`, COOP/CORP (currently only on API replies), `X-Content-Type-Options` everywhere.
- Guest sessions: bind to the room code's expiry and revoke on check-out (verify), shorten idle timeout.
- Admin "panic button": block all non-loopback sign-ins except admins for N minutes during an active attack.
- Weekly security digest in the alert outbox: threat level, top attack paths, blocked addresses.

## Done log
- 2026-12-16 (before this skill): roles & permissions; audit trail with person/time/machine; threat detectors mapped to MITRE ATT&CK with attack paths, risk score, auto-block, admin response UI; Permissions-Policy, COOP/CORP, HSTS behind HTTPS; photo uploads with magic-byte check, EXIF/GPS stripping, file storage with SHA-256 verification; prices & setup permission. 475 API checks, 91 browser checks.
- 2026-12-16 (pass 1): HTTP limits (header size 431, max headers, header/request/keep-alive/idle timeouts, per-IP connection cap with loopback exempt, 414 long URLs, 405 unknown methods, 415 non-JSON bodies); safe body parsing (`lib/safejson.js`: prototype keys dropped, depth 8, 2000 values); session revocation (`users.token_version` + `tv` claim checked in `requireAuth`, bumped on password change, MFA/password reset, role/property change, disable, self "Sign out all my devices", admin "Sign out" on a person); step-up re-auth (`lib/stepup.js`, `sat` claim, 428 `step_up_required`, `POST /v1/auth/step-up` with password + TOTP, "Confirm it's you" dialog in the portal; on people, access, resets, unblock, prices & setup; dev sign-ins count as fresh only with MAIKI_DEV_LOGIN=1); payment callbacks (fixed-length constant-time compare, 5-min freshness window, replay refusal, invoice/provider must match the attempt, settled attempts can't be flipped); password choice (`lib/passwords.js`: common/leet/keyboard/name/user-ID/system-name, last 5 reused); hash-chained audit trail (`lib/auditchain.js`, `GET /v1/security/audit-verify`, "Verify integrity" button); trap paths and decoy accounts (alerts `honeypot` T1595.003 and `canary_account` T1078, auto-block). Migration 015. New suite `test/test_hardening.js` (port 4320). 549 API checks, 98 browser checks.
