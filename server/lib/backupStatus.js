// Are the backups healthy? One answer for both databases, for the Admin page and the super admin's alerts.
//
//   PostgreSQL  deploy/backup.sh writes a status file after every run (good or failed) and copies it into the app's
//               data volume: MAIKI_BACKUP_STATUS_FILE, default /data/backup-status.json.
//   SQLite      the app makes its own snapshots (db/backup.js, MAIKI_BACKUP_DIR); health() checks the newest one.
//
// state: ok | stale (the last good copy, or the last off-site upload, is too old) | failed (the last run failed)
//        | missing (backups are expected but none was ever made) | off (not set up: development).
const fs = require("node:fs");

const HOUR = 3600000;
const maxAgeHours = () => {
  const n = Number(process.env.MAIKI_BACKUP_MAX_AGE_HOURS);
  return Number.isFinite(n) && n > 0 ? n : 26; // a nightly backup plus two hours' grace
};
const ageOf = (iso, now) => { const t = Date.parse(iso || ""); return Number.isFinite(t) ? Math.round(((now - t) / HOUR) * 10) / 10 : null; };
const production = () => process.env.NODE_ENV === "production";

/** The status file written by deploy/backup.sh, turned into the shared shape. Exported for tests. */
function fromStatusFile(s, now = Date.now()) {
  const max = maxAgeHours();
  const ageHours = ageOf(s.lastGoodAt, now);
  const offsite = { state: s.offsiteState || "off", lastGoodAt: s.offsiteAt || null, ageHours: ageOf(s.offsiteAt, now), remote: s.offsiteRemote || null, error: s.offsiteError || null };
  const drill = s.drillAt ? { at: s.drillAt, result: s.drillResult || null, minutes: s.drillMinutes ?? null, backup: s.drillBackup || null } : null;
  const base = { lastGoodAt: s.lastGoodAt || null, ageHours, lastRunAt: s.at || null, file: s.file || null, sizeBytes: s.size ?? null, tables: s.tables ?? null, offsite, drill, maxAgeHours: max };
  if (s.ok === false) return { ...base, state: "failed", message: `The last backup failed${s.error ? ": " + s.error : ""}.` };
  if (ageHours === null) return { ...base, state: "missing", message: "No good backup has been made yet." };
  if (ageHours > max) return { ...base, state: "stale", message: `The last good backup is ${Math.floor(ageHours)} hours old.` };
  if (offsite.state === "failed") return { ...base, state: "failed", message: `The off-site copy failed${offsite.error ? ": " + offsite.error : ""}. The copy on the server is fine.` };
  if (offsite.state === "ok" && (offsite.ageHours === null || offsite.ageHours > max)) return { ...base, state: "stale", message: `The last off-site copy is ${Math.floor(offsite.ageHours ?? 0)} hours old.` };
  return { ...base, state: "ok", message: offsite.state === "ok" ? "Backed up, with an off-site copy." : "Backed up on this server. No off-site copy is set up." };
}

async function fromStatusPath(now) {
  const file = process.env.MAIKI_BACKUP_STATUS_FILE || "/data/backup-status.json";
  let s;
  try { s = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) {
    if (e.code !== "ENOENT") return { state: "failed", message: `The backup status could not be read: ${e.message}`, lastGoodAt: null, ageHours: null, offsite: { state: "off" }, drill: null };
    return production()
      ? { state: "missing", message: "No backup has run on this server. Set up deploy/backup.sh --nightly.", lastGoodAt: null, ageHours: null, offsite: { state: "off" }, drill: null }
      : { state: "off", message: "Backups are not set up here (development).", lastGoodAt: null, ageHours: null, offsite: { state: "off" }, drill: null };
  }
  return fromStatusFile(s, now);
}

let cache = null; // SQLite health checks every file's hash: keep the answer for five minutes
async function fromSqlite(now) {
  const root = process.env.MAIKI_BACKUP_DIR;
  const off = { offsite: { state: "off" }, drill: null };
  if (!root) return production()
    ? { state: "missing", message: "MAIKI_BACKUP_DIR is not set, so no snapshots are made.", lastGoodAt: null, ageHours: null, ...off }
    : { state: "off", message: "Backups are not set up here (development).", lastGoodAt: null, ageHours: null, ...off };
  if (cache && now - cache.at < 5 * 60000) return cache.value;
  let value;
  try {
    const h = await require("../db/backup").health(root);
    value = { state: "ok", message: "The newest snapshot is recent and verified.", lastGoodAt: h.createdAt, ageHours: ageOf(h.createdAt, now), file: h.latest, ...off };
  } catch (e) {
    const msg = String(e.message || e);
    value = /No completed snapshots|ENOENT/.test(msg) ? { state: "missing", message: "No snapshot has been made yet.", lastGoodAt: null, ageHours: null, ...off }
      : /stale/i.test(msg) ? { state: "stale", message: "The newest snapshot is older than the backup interval allows.", lastGoodAt: null, ageHours: null, ...off }
      : { state: "failed", message: `The newest snapshot did not verify: ${msg}`, lastGoodAt: null, ageHours: null, ...off };
  }
  cache = { at: now, value };
  return value;
}

/** The backup state now. Never throws. */
async function read(now = Date.now()) {
  // backup.sh's status file wherever one is configured (always on PostgreSQL), else the app's own SQLite snapshots.
  try { return process.env.DB_DRIVER === "postgres" || process.env.MAIKI_BACKUP_STATUS_FILE ? await fromStatusPath(now) : await fromSqlite(now); }
  catch (e) { return { state: "failed", message: `The backup state could not be checked: ${e.message}`, lastGoodAt: null, ageHours: null, offsite: { state: "off" }, drill: null }; }
}

/** Alerts go out on a production server, or anywhere with MAIKI_BACKUP_ALERTS=1 (tests, staging). */
const alertsOn = () => process.env.MAIKI_BACKUP_ALERTS === "1" || (production() && process.env.MAIKI_BACKUP_ALERTS !== "0");

/** Tell every active super admin when backups are failing, stale or missing: at most once a day per problem. */
async function sweep(now = Date.now()) {
  if (!alertsOn()) return null;
  const s = await read(now);
  if (!["failed", "stale", "missing"].includes(s.state)) return s;
  const db = require("../db/connection");
  const admins = await db.all("SELECT id FROM users WHERE role = 'admin' AND property_id IS NULL AND disabled_at IS NULL");
  const day = new Date(now + 3 * HOUR).toISOString().slice(0, 10); // the Nairobi date
  const title = { failed: "Backup failed", stale: "Backups have stopped", missing: "No backups are being made" }[s.state];
  await require("./inbox").add(admins.map((a) => a.id), { kind: "backup_" + s.state, title, body: s.message, link: "#/admin", dedupeKey: `backup:${s.state}:${day}` });
  return s;
}

module.exports = { read, sweep, fromStatusFile, alertsOn, _resetCache: () => { cache = null; } };
