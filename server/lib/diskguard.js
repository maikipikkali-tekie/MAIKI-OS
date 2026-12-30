// Keeps the server's disk from filling up. A full disk stops the database (PostgreSQL cannot write, falls into
// recovery and every sign-in answers "internal error"): that happened on 2026-12-29 when three films filled a 19 GB
// test server. So:
//   - uploads are refused while they would leave less than the reserve free (MAIKI_DISK_RESERVE_MB, default 2048),
//     checked when an upload starts and again for every piece, so a long upload stops cleanly when space runs out;
//   - the super admins get an inbox alert, at most once a day, when the disk is nearly full (90%, or under 1.5 times
//     the reserve free) and when it is full (under the reserve): on a production server, or with MAIKI_DISK_ALERTS=1.
// The uploads folder (filestore root) is measured. In Docker it sits on the same disk as the database's volume, so the
// same number covers both; with SQLite the database's own folder is measured too.
const fs = require("node:fs");
const path = require("node:path");

const MB = 1024 * 1024;
const HOUR = 3600000;

/** Bytes that must stay free for the database and logs. */
function reserveBytes() {
  const n = Number(process.env.MAIKI_DISK_RESERVE_MB);
  return (Number.isFinite(n) && n >= 0 ? n : 2048) * MB;
}

/** { dir, freeBytes, totalBytes, usedPct } for the disk holding `dir`, or null when it cannot be read. */
function usage(dir) {
  try {
    const s = fs.statfsSync(dir);
    const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
    return { dir, freeBytes: free, totalBytes: total, usedPct: total ? Math.round((1 - free / total) * 1000) / 10 : 0 };
  } catch { return null; }
}

/** The folders worth measuring: uploads, and the SQLite database's folder. */
function dirs() {
  const list = [path.resolve(require("./filestore").root())];
  if (process.env.DB_DRIVER !== "postgres") {
    const f = process.env.SQLITE_PATH || path.join(__dirname, "..", "db", "maiki.db");
    if (f !== ":memory:") list.push(path.dirname(path.resolve(f)));
  }
  return [...new Set(list)];
}

const gb = (n) => `${Math.round((n / 1024 ** 3) * 10) / 10} GB`;

/** Throws { code: "disk_full", freeBytes, reserveBytes } when writing `needBytes` more into `dir` would eat the reserve. */
function ensureRoom(dir, needBytes = 0) {
  fs.mkdirSync(dir, { recursive: true });
  const u = usage(dir);
  if (!u) return; // unreadable (unusual file systems): do not block
  const reserve = reserveBytes();
  if (u.freeBytes - needBytes < reserve) {
    throw Object.assign(new Error("disk_full"), { code: "disk_full", freeBytes: u.freeBytes, reserveBytes: reserve, needBytes });
  }
}

/** The plain-language reason for a refused upload. */
function fullText(e) {
  return `the server's disk is nearly full (${gb(e.freeBytes)} free, ${gb(e.reserveBytes)} must stay free for the database): ` +
    "remove old videos or ask your administrator for more space";
}

/** The worst of the measured disks: { state: ok | low | full, ...usage }. */
function status() {
  const reserve = reserveBytes();
  let worst = null;
  for (const d of dirs()) {
    const u = usage(d);
    if (u && (!worst || u.freeBytes < worst.freeBytes)) worst = u;
  }
  if (!worst) return { state: "unknown", reserveBytes: reserve };
  const state = worst.freeBytes < reserve ? "full" : worst.usedPct >= 90 || worst.freeBytes < reserve * 1.5 ? "low" : "ok";
  return { state, ...worst, reserveBytes: reserve };
}

const alertsOn = () => process.env.MAIKI_DISK_ALERTS === "1" || (process.env.NODE_ENV === "production" && process.env.MAIKI_DISK_ALERTS !== "0");

/** Tell every active super admin when the disk is low or full: at most once a day per state. Never throws. */
async function sweep(now = Date.now()) {
  const s = status();
  if (!alertsOn() || !["low", "full"].includes(s.state)) return s;
  try {
    const db = require("../db/connection");
    const admins = await db.all("SELECT id FROM users WHERE role = 'admin' AND property_id IS NULL AND disabled_at IS NULL");
    const day = new Date(now + 3 * HOUR).toISOString().slice(0, 10); // the Nairobi date
    const title = s.state === "full" ? "Server disk full: uploads stopped" : "Server disk nearly full";
    const body = `${gb(s.freeBytes)} free of ${gb(s.totalBytes)} (${s.usedPct}% used). ` +
      (s.state === "full" ? "Video uploads are refused until space is freed. " : "") +
      "If the disk fills completely the database stops and nobody can sign in: remove old videos or recordings, or add disk space.";
    await require("./inbox").add(admins.map((a) => a.id), { kind: "disk_" + s.state, title, body, link: "#/admin", dedupeKey: `disk:${s.state}:${day}` });
  } catch (e) { console.error("[disk]", e.message); }
  return s;
}

module.exports = { reserveBytes, usage, dirs, ensureRoom, fullText, status, sweep };
