// Backup health: the status written by deploy/backup.sh (or the app's own SQLite snapshots) becomes one state for the
// Admin page; only the super admin may see it; failing, stale or missing backups reach the super admins' inbox once a day.
// Usage: node --no-warnings test/test_backups.js
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4472;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maiki-backups-"));
const STATUS = path.join(tmp, "backup-status.json");
const FIX = TD.fresh("test_backups");
const ENV = { ...process.env, ...FIX, PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  MAIKI_BACKUP_STATUS_FILE: STATUS, MAIKI_BACKUP_ALERTS: "1", MAIKI_BACKUP_SWEEP_MS: "250" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = 3600000, ago = (h) => new Date(Date.now() - h * H).toISOString();
const write = (s) => fs.writeFileSync(STATUS, JSON.stringify(s));
const good = (extra = {}) => ({ ok: true, at: ago(2), lastGoodAt: ago(2), file: "/var/backups/maiki/maiki-x.tgz", size: 123456, tables: 60, offsiteState: "off", ...extra });

const BS = require("../lib/backupStatus");
let srv;

(async () => {
  // ---- the shape, without a server
  const f = BS.fromStatusFile;
  T("a recent good backup without off-site is ok, and says there is no off-site copy", f(good()).state === "ok" && /No off-site/.test(f(good()).message));
  T("...with a recent off-site copy it is ok too", f(good({ offsiteState: "ok", offsiteAt: ago(2), offsiteRemote: "b2:x" })).state === "ok");
  T("27 hours old is stale", f(good({ lastGoodAt: ago(27) })).state === "stale");
  T("25 hours old is still ok", f(good({ lastGoodAt: ago(25) })).state === "ok");
  const failed = f(good({ ok: false, error: "the copy does not match the database", lastGoodAt: ago(20) }));
  T("a failed run is failed, keeps the last good time and says why", failed.state === "failed" && failed.lastGoodAt && /does not match/.test(failed.message));
  T("never a good backup: missing", f({ ok: true, at: ago(1) }).state === "missing");
  T("a failed off-site upload is failed, and says the server copy is fine", f(good({ offsiteState: "failed", offsiteError: "403" })).state === "failed" && /server is fine/.test(f(good({ offsiteState: "failed" })).message));
  T("an off-site copy 30 hours old is stale", f(good({ offsiteState: "ok", offsiteAt: ago(30) })).state === "stale");
  const card = f(good({ drillAt: ago(48), drillResult: "pass", drillMinutes: 23, drillBackup: "maiki-y.tgz.age" }));
  T("the card gets size, tables, age and the last drill", card.sizeBytes === 123456 && card.tables === 60 && card.ageHours === 2 && card.drill.result === "pass" && card.drill.minutes === 23);

  // ---- when alerts go out
  const envWas = { NODE_ENV: process.env.NODE_ENV, A: process.env.MAIKI_BACKUP_ALERTS };
  delete process.env.MAIKI_BACKUP_ALERTS;
  process.env.NODE_ENV = "development"; T("development: no backup alerts", !BS.alertsOn());
  T("...and the sweep does nothing there", (await BS.sweep()) === null);
  process.env.NODE_ENV = "production"; T("production: backup alerts on", BS.alertsOn());
  process.env.MAIKI_BACKUP_ALERTS = "0"; T("...unless switched off on purpose", !BS.alertsOn());
  if (envWas.NODE_ENV === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = envWas.NODE_ENV;
  delete process.env.MAIKI_BACKUP_ALERTS;

  // ---- through the API
  write(good());
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), tech = await tok("u_technician");
  let r = await call("GET", "/v1/admin/backups", null, sup);
  T("the super admin sees the backup state", r.s === 200 && r.j.state === "ok" && r.j.sizeBytes === 123456, JSON.stringify(r.j));
  T("no token: 401", (await call("GET", "/v1/admin/backups")).s === 401);
  for (const [who, t] of [["a property manager", mgr], ["front desk", front], ["a technician", tech]]) T(`${who}: 403`, (await call("GET", "/v1/admin/backups", null, t)).s === 403);

  const box = async (t) => (await call("GET", "/v1/me/inbox", null, t)).j.items || [];
  await sleep(800);
  T("a good backup sends no alert", !(await box(sup)).some((x) => /^backup_/.test(x.kind)));

  write(good({ ok: false, error: "pg_dump: connection refused" }));
  await sleep(1200);
  let items = (await box(sup)).filter((x) => x.kind === "backup_failed");
  T("a failed backup reaches the super admin's inbox", items.length === 1 && /connection refused/.test(items[0].body) && items[0].link === "#/admin", JSON.stringify(items));
  await sleep(1000);
  T("...once a day, however many checks run", (await box(sup)).filter((x) => x.kind === "backup_failed").length === 1);
  T("...and not to property staff", !(await box(mgr)).some((x) => /^backup_/.test(x.kind)) && !(await box(front)).some((x) => /^backup_/.test(x.kind)));
  T("the page shows it failed", (await call("GET", "/v1/admin/backups", null, sup)).j.state === "failed");

  write(good({ lastGoodAt: ago(40), at: ago(40) }));
  await sleep(1200);
  T("stale backups are a separate alert", (await box(sup)).filter((x) => x.kind === "backup_stale").length === 1);

  fs.rmSync(STATUS);
  await sleep(800);
  r = await call("GET", "/v1/admin/backups", null, sup);
  T("no status file outside production: off, and no alert", r.j.state === "off" && !(await box(sup)).some((x) => x.kind === "backup_missing"), JSON.stringify(r.j));

  fs.writeFileSync(STATUS, "{ not json");
  T("an unreadable status file is reported, not hidden", (await call("GET", "/v1/admin/backups", null, sup)).j.state === "failed");

  // ---- the restore drill's smoke checks (scripts/drill-check.js), against this running copy
  const seg = (m, p) => { const b = Buffer.alloc(4); b[0] = 0xff; b[1] = m; b.writeUInt16BE(p.length + 2, 2); return Buffer.concat([b, p]); };
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")),
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]), Buffer.alloc(200, 0x55), Buffer.from([0xff, 0xd9])]);
  const tk = (await call("POST", "/v1/properties/prop_kilimani/tickets", { title: "Drill photo", category: "network", roomNumber: "204", priority: "P3" }, mgr)).j.ticket;
  r = await call("POST", `/v1/tickets/${tk.id}/photos`, { image: `data:image/jpeg;base64,${jpeg.toString("base64")}`, caption: "drill" }, mgr);
  T("setup: a ticket with a photo", r.s === 201, JSON.stringify(r.j).slice(0, 200));
  const drill = () => {
    const x = require("child_process").spawnSync(process.execPath, ["--no-warnings", "scripts/drill-check.js"], { env: { ...ENV, DRILL_PORT: String(PORT), DRILL_WAIT_MS: "5000" }, encoding: "utf8" });
    let j = {}; try { j = JSON.parse(x.stdout.trim().split("\n").pop()); } catch {}
    return { code: x.status, j, raw: x.stdout + x.stderr };
  };
  let d = drill();
  T("the drill check passes on a healthy copy", d.code === 0 && d.j.ok && d.j.health && d.j.files.expected >= 1 && d.j.files.missing === 0, d.raw.slice(0, 400));
  T("...and lists each property with rooms, open tickets and invoices", d.j.properties?.some((p) => p.id === "prop_kilimani" && p.rooms > 0 && p.open_tickets >= 1));
  if (!TD.PG) { // an enrolled authenticator, sealed with the key this test server uses
    const { DatabaseSync } = require("node:sqlite");
    const lite = new DatabaseSync(FIX.SQLITE_PATH);
    lite.prepare("INSERT INTO user_mfa (user_id, secret_enc, confirmed) VALUES ('u_frontdesk', ?, 1)").run(require("../lib/secrets").seal("JBSWY3DPEHPK3PXP"));
    lite.close();
    d = drill();
    T("the drill check opens the stored authenticator with the right master key", d.code === 0 && d.j.authenticators.stored === 1 && d.j.authenticators.opened === 1, d.raw.slice(0, 300));
    const x = require("child_process").spawnSync(process.execPath, ["--no-warnings", "scripts/drill-check.js"], { env: { ...ENV, DRILL_PORT: String(PORT), DRILL_WAIT_MS: "5000", MAIKI_MASTER_KEY: "not-the-key-of-this-backup-0123456789abcdef" }, encoding: "utf8" });
    const j = JSON.parse(x.stdout.trim().split("\n").pop());
    T("...and fails with the wrong one, saying so", x.status === 1 && j.authenticators.opened === 0 && /MAIKI_MASTER_KEY/.test(j.problems.join(" ")), x.stdout.slice(0, 300));
  }
  // the photo this run uploaded: the newest one (a reused uploads folder may still hold older files)
  const photos = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((n) => { const f = path.join(dir, n.name); return n.isDirectory() ? photos(f) : /^att_.*\.jpg$/.test(n.name) ? [f] : []; });
  const pf = photos(FIX.MAIKI_UPLOADS_DIR).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  fs.renameSync(pf, pf + ".away");
  d = drill();
  T("a missing photo fails the drill and is named", d.code === 1 && d.j.files.missing === 1 && /missing or damaged/.test(d.j.problems.join(" ")), d.raw.slice(0, 400));
  fs.renameSync(pf + ".away", pf);
  srv.kill("SIGKILL");
  await sleep(500);
  d = drill();
  T("an app that does not answer fails the drill", d.code === 1 && d.j.health === false && /health/.test(d.j.problems.join(" ")), d.raw.slice(0, 400));

  // ---- SQLite: the app's own snapshots (db/backup.js)
  if (!TD.PG) {
    delete process.env.MAIKI_BACKUP_STATUS_FILE;
    const root = path.join(tmp, "snapshots");
    process.env.MAIKI_BACKUP_DIR = root; fs.mkdirSync(root);
    BS._resetCache();
    T("SQLite with an empty backup folder: missing", (await BS.read()).state === "missing");
    execFileSync(process.execPath, ["--no-warnings", "db/backup.js", root], { env: { ...process.env, ...FIX }, stdio: "ignore" });
    BS._resetCache();
    let s = await BS.read();
    T("a fresh, verified snapshot: ok", s.state === "ok" && s.ageHours !== null && s.ageHours < 1, JSON.stringify(s));
    const snap = fs.readdirSync(root).find((n) => n.startsWith("maiki-"));
    const man = path.join(root, snap, "manifest.json"), m = JSON.parse(fs.readFileSync(man, "utf8"));
    fs.writeFileSync(man, JSON.stringify({ ...m, createdAt: ago(30) }));
    BS._resetCache();
    T("a snapshot older than the interval: stale", (await BS.read()).state === "stale");
    fs.writeFileSync(man, JSON.stringify(m));
    fs.appendFileSync(path.join(root, snap, "maiki.db"), "tampered");
    BS._resetCache();
    T("a snapshot that does not verify: failed", (await BS.read()).state === "failed");
    delete process.env.MAIKI_BACKUP_DIR;
    BS._resetCache();
    T("no MAIKI_BACKUP_DIR outside production: off", (await BS.read()).state === "off");
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_backups");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
