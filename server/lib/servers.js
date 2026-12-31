// Are all the servers OK? One answer for the super admin's Admin page (next to Backups):
//
//   app        this server: its disk (lib/diskguard.js), memory, load and how long it has been up
//   database   answers a query, and how fast
//   per property, the boxes on the property's own network:
//     media server    films and uploads (lib/mediastore.js), checked every MAIKI_STORE_CHECK_MS (5 min) by sweep()
//     site relay      live video, recordings, live TV (lib/relay.js; checked by the CCTV tick)
//     network box     the SNMP collector (lib/netplatform.js; it reports every minute)
//
// state for each: ok | warn (low space, not checked yet, slow) | bad (down, full, silent) | off (not set up).
// Nothing secret is returned: addresses are shown as their host only, as on the settings cards.
const os = require("node:os");
const db = require("../db/connection");

const MIN = 60000;
const iso = (v) => (v == null ? null : v instanceof Date ? v.toISOString() : /Z$|[+-]\d\d:?\d\d$/.test(String(v)) ? String(v) : String(v).replace(" ", "T") + "Z");
const ageMin = (v, now) => { const t = Date.parse(iso(v) || ""); return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / MIN)) : null; };
const checkEvery = () => Math.max(60000, Number(process.env.MAIKI_STORE_CHECK_MS) || 5 * MIN);
const silentMin = () => Math.max(2, Number(process.env.MAIKI_NET_SILENT_MIN) || 15);

function appServer() {
  const disk = require("./diskguard").status();
  const mem = { totalBytes: os.totalmem(), freeBytes: os.freemem() };
  const load = os.loadavg()[0], cpus = os.cpus().length || 1;
  let state = "ok", message = "Running normally.";
  if (disk.state === "full") { state = "bad"; message = "The disk is full: uploads are refused and the database is at risk."; }
  else if (disk.state === "low") { state = "warn"; message = "The disk is nearly full."; }
  else if (load > cpus * 2) { state = "warn"; message = "The server is very busy."; }
  return {
    state, message, host: os.hostname(), uptimeSeconds: Math.round(process.uptime()), node: process.version,
    disk: disk.state === "unknown" ? null : { state: disk.state, freeBytes: disk.freeBytes, totalBytes: disk.totalBytes, usedPct: disk.usedPct },
    memory: { ...mem, usedPct: Math.round((1 - mem.freeBytes / mem.totalBytes) * 1000) / 10 },
    load: Math.round(load * 100) / 100, cpus,
  };
}

async function database() {
  const driver = process.env.DB_DRIVER === "postgres" ? "PostgreSQL" : "SQLite";
  const started = Date.now();
  try {
    await db.get("SELECT 1 AS ok");
    const ms = Date.now() - started;
    return { state: ms > 1000 ? "warn" : "ok", message: ms > 1000 ? "Answering slowly." : "Answering normally.", driver, ms };
  } catch (e) {
    return { state: "bad", message: `Not answering: ${String(e.message).slice(0, 160)}`, driver, ms: null };
  }
}

function mediaShape(r, now) {
  if (!r) return null;
  const free = r.free_bytes == null ? null : Number(r.free_bytes), total = r.total_bytes == null ? null : Number(r.total_bytes);
  const base = { host: r.host, lastCheckAt: iso(r.last_check_at), checkedMinutesAgo: ageMin(r.last_check_at, now), freeBytes: free, totalBytes: total, error: r.last_error || "" };
  if (r.status === "offline") return { ...base, state: "bad", message: `Cannot be reached${r.last_error ? ": " + r.last_error : ""}.` };
  if (r.status !== "online") return { ...base, state: "warn", message: "Not checked yet." };
  if (free != null && total && (free < 5 * 1024 ** 3 || free / total < 0.1)) return { ...base, state: "warn", message: "Space is running low." };
  if (base.checkedMinutesAgo != null && base.checkedMinutesAgo * MIN > checkEvery() * 3) return { ...base, state: "warn", message: "Not checked recently." };
  return { ...base, state: "ok", message: "Online." };
}

function relayShape(r, now) {
  if (!r) return null;
  const base = { host: r.host, lastCheckAt: iso(r.last_check_at), checkedMinutesAgo: ageMin(r.last_check_at, now), diskPct: r.disk_pct == null ? null : Number(r.disk_pct), reportedAt: iso(r.reported_at), error: r.last_error || "" };
  if (r.status === "offline") return { ...base, state: "bad", message: `Cannot be reached${r.last_error ? ": " + r.last_error : ""}.` };
  if (r.status !== "online") return { ...base, state: "warn", message: "Not checked yet." };
  if (base.diskPct != null && base.diskPct >= 90) return { ...base, state: "warn", message: `Its recordings disk is ${base.diskPct}% full.` };
  return { ...base, state: "ok", message: "Online." };
}

function collectorShape(r, now) {
  if (!r) return null;
  const since = ageMin(r.reported_at, now);
  const base = { reportedAt: iso(r.reported_at), reportedMinutesAgo: since, version: r.version || "", error: r.last_error || "" };
  if (since == null) return { ...base, state: "warn", message: "Has not reported yet." };
  if (r.status === "offline" || since >= silentMin()) return { ...base, state: "bad", message: `Silent for ${since} minutes.` };
  return { ...base, state: "ok", message: "Reporting." };
}

const RANK = { ok: 0, off: 0, warn: 1, bad: 2 };
const worst = (list) => list.reduce((w, s) => (s && RANK[s.state] > RANK[w] ? s.state : w), "ok");

/** Every server's health now. Reads stored checks; the app server and the database are measured live. Never throws. */
async function overview(now = Date.now()) {
  const app = appServer();
  const database_ = await database();
  let properties = [];
  try {
    const [props, stores, relays, collectors] = await Promise.all([
      db.all("SELECT id, name FROM properties ORDER BY name"),
      db.all("SELECT * FROM media_stores"),
      db.all("SELECT * FROM site_relays"),
      db.all("SELECT * FROM net_collectors"),
    ]);
    const by = (rows) => new Map(rows.map((r) => [r.property_id, r]));
    const s = by(stores), rl = by(relays), c = by(collectors);
    properties = props.map((p) => {
      const media = mediaShape(s.get(p.id), now), relay = relayShape(rl.get(p.id), now), collector = collectorShape(c.get(p.id), now);
      return { id: p.id, name: p.name, state: worst([media, relay, collector]), media, relay, collector };
    });
  } catch (e) { console.error("[servers]", e.message); }
  const all = [app, database_, ...properties.flatMap((p) => [p.media, p.relay, p.collector])].filter(Boolean);
  const count = (st) => all.filter((x) => x.state === st).length;
  const state = worst(all);
  return {
    checkedAt: new Date(now).toISOString(), state,
    summary: { servers: all.length, ok: count("ok"), warn: count("warn"), bad: count("bad") },
    app, database: database_, properties,
  };
}

/** Check every media server now (in parallel, a short time limit each). Marks each online or offline; down ones alert. */
async function checkMediaServers() {
  const MS = require("./mediastore");
  const rows = await db.all("SELECT property_id FROM media_stores");
  const out = await Promise.all(rows.map(async ({ property_id: pid }) => {
    let t;
    try { t = await MS.target(pid); } catch (e) { await MS.noteDown(pid, e).catch(() => {}); return false; } // its address no longer resolves
    try { await MS.info(pid, t, { timeout: 8000 }); return true; } catch { return false; } // info() notes it down itself
  }));
  return { checked: out.length, online: out.filter(Boolean).length };
}

let sweeping = false;
/** The background check (server.js): every MAIKI_STORE_CHECK_MS. Never throws, never overlaps itself. */
async function sweep() {
  if (sweeping) return null;
  sweeping = true;
  try { return await checkMediaServers(); } catch (e) { console.error("[servers] sweep:", e.message); return null; } finally { sweeping = false; }
}

module.exports = { overview, checkMediaServers, sweep, checkEvery };
