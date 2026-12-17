// Tamper-evident audit trail: every new audit row carries a sequence number, the hash of the row
// before it and its own hash over all its fields. Editing, deleting or inserting a row anywhere in
// the middle breaks the chain, and verify() says exactly where.
//
// The database triggers already refuse UPDATE / DELETE on audit_log; the chain is the second line,
// for someone who gets around them (direct file access, a dropped trigger, a restored backup).
// Rows written before the chain existed (seq IS NULL) are counted as "legacy" and not checked.

const crypto = require("crypto");
const db = require("../db/connection");

// Sorted-key JSON, so the hash is the same whether the database hands details back as text or JSON.
function canonical(v) {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (typeof v === "object") return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
  return JSON.stringify(v);
}
function parseDetails(d) {
  if (d === null || d === undefined) return {};
  if (typeof d === "string") { try { return JSON.parse(d); } catch { return d; } }
  return d;
}
const isoOf = (t) => (t ? new Date(t).toISOString() : null);
const s = (v) => (v === undefined || v === null ? null : String(v));

function hashRow(seq, prev, r) {
  const parts = [Number(seq), prev || "", s(r.id), s(r.actor_id), s(r.action), canonical(parseDetails(r.details)), isoOf(r.timestamp),
    s(r.actor_name), s(r.actor_role), s(r.ip), s(r.device), s(r.user_agent), s(r.device_id)];
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

let tail = null; // { seq, hash } of the newest chained row, loaded lazily
let queue = Promise.resolve(); // one append at a time in this process

async function loadTail() {
  const r = await db.get("SELECT seq, row_hash FROM audit_log WHERE seq IS NOT NULL ORDER BY seq DESC LIMIT 1");
  tail = r ? { seq: Number(r.seq), hash: r.row_hash } : { seq: 0, hash: "" };
}

async function insertOnce(row) {
  if (!tail) await loadTail();
  const seq = tail.seq + 1, prev = tail.hash;
  const rowHash = hashRow(seq, prev, row);
  await db.run(
    `INSERT INTO audit_log (id, actor_id, action, details, timestamp, actor_name, actor_role, ip, device, user_agent, device_id, seq, prev_hash, row_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [row.id, row.actor_id, row.action, row.details, row.timestamp, row.actor_name ?? null, row.actor_role ?? null,
      row.ip ?? null, row.device ?? null, row.user_agent ?? null, row.device_id ?? null, seq, prev, rowHash]);
  tail = { seq, hash: rowHash };
}

/** row: { id, actor_id, action, details (JSON text), timestamp (ISO), actor_name, actor_role, ip, device, user_agent, device_id } */
function append(row) {
  const run = queue.then(async () => {
    try { await insertOnce(row); }
    catch (e) {
      // Another process wrote first (shared Postgres): re-read the tail and try once more.
      if (!/unique|duplicate|constraint/i.test(String(e && e.message))) throw e;
      tail = null; await insertOnce(row);
    }
  });
  queue = run.catch(() => {});
  return run;
}

/** Walks the whole chain. Returns { ok, checked, legacy, brokenAt, reason }. */
async function verify() {
  const legacy = Number((await db.get("SELECT COUNT(*) AS n FROM audit_log WHERE seq IS NULL")).n || 0);
  const rows = await db.all("SELECT * FROM audit_log WHERE seq IS NOT NULL ORDER BY seq ASC");
  let prev = "", expect = 1;
  for (const r of rows) {
    const seq = Number(r.seq);
    if (seq !== expect) return { ok: false, checked: expect - 1, legacy, brokenAt: expect, reason: seq > expect ? "rows missing (deleted)" : "sequence out of order" };
    if ((r.prev_hash || "") !== prev) return { ok: false, checked: expect - 1, legacy, brokenAt: seq, reason: "link to the previous row broken", id: r.id };
    if (hashRow(seq, prev, r) !== r.row_hash) return { ok: false, checked: expect - 1, legacy, brokenAt: seq, reason: "row contents changed", id: r.id };
    prev = r.row_hash; expect++;
  }
  return { ok: true, checked: rows.length, legacy, brokenAt: null, reason: null };
}

function _reset() { tail = null; }

module.exports = { append, verify, hashRow, canonical, _reset };
