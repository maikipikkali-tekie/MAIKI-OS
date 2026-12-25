// Tamper-evident audit trail: every new audit row carries a sequence number, the hash of the row
// before it and its own hash over all its fields. Editing, deleting or inserting a row anywhere in
// the middle breaks the chain, and verify() says exactly where.
//
// The database triggers already refuse UPDATE / DELETE on audit_log; the chain is the second line,
// for someone who gets around them (direct file access, a dropped trigger, a restored backup).
// Rows written before the chain existed (seq IS NULL) are counted as "legacy" and not checked.
//
// The seal: plain hashes can be recomputed by anyone who can write to the database, so a careful intruder could
// rewrite a row and every row after it. Each row also carries row_mac, an HMAC of its hash with a key derived
// from MAIKI_MASTER_KEY, which is never stored in the database or in backups. Without that key a rewritten row
// can't be sealed again. verify() insists that every row from where sealing began is sealed (see verify), so
// wiping the seals is caught as well.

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

let KEY = null;
const key = () => (KEY ||= require("./secrets").derive("audit-chain"));
/** The keyed seal of one row's hash. */
const sealOf = (rowHash) => crypto.createHmac("sha256", key()).update(String(rowHash)).digest("hex");
const same = (a, b) => typeof a === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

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
    `INSERT INTO audit_log (id, actor_id, action, details, timestamp, actor_name, actor_role, ip, device, user_agent, device_id, seq, prev_hash, row_hash, row_mac)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [row.id, row.actor_id, row.action, row.details, row.timestamp, row.actor_name ?? null, row.actor_role ?? null,
      row.ip ?? null, row.device ?? null, row.user_agent ?? null, row.device_id ?? null, seq, prev, rowHash, sealOf(rowHash)]);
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

/** Walks the whole chain. Returns { ok, checked, sealed, legacy, brokenAt, reason }. */
async function verify(anchor = null) {
  const legacy = Number((await db.get("SELECT COUNT(*) AS n FROM audit_log WHERE seq IS NULL")).n || 0);
  const rows = await db.all("SELECT * FROM audit_log WHERE seq IS NOT NULL ORDER BY seq ASC");
  // Where sealing began: the one "audit.chain_sealed" row written on the first start after the upgrade, or the
  // very first row on an install that always had the seal. From there on every row must carry a valid seal, the
  // marker included, so removing it, moving it or rewriting anything before it breaks a seal too.
  const marker = rows.find((r) => r.action === "audit.chain_sealed");
  const from = marker ? Number(marker.seq) : 1;
  let prev = "", expect = 1, sealed = 0;
  const broken = (brokenAt, reason, id) => ({ ok: false, checked: expect - 1, sealed, legacy, brokenAt, reason, ...(id ? { id } : {}) });
  for (const r of rows) {
    const seq = Number(r.seq);
    if (seq !== expect) return broken(expect, seq > expect ? "rows missing (deleted)" : "sequence out of order");
    if ((r.prev_hash || "") !== prev) return broken(seq, "link to the previous row broken", r.id);
    if (hashRow(seq, prev, r) !== r.row_hash) return broken(seq, "row contents changed", r.id);
    if (seq >= from) {
      if (!r.row_mac) return broken(seq, "seal missing: this row is not sealed with the server's key", r.id);
      if (!same(r.row_mac, sealOf(r.row_hash))) return broken(seq, "seal does not match: rewritten without the server's key (or the master key changed)", r.id);
      sealed++;
    }
    prev = r.row_hash; expect++;
  }
  const out = { ok: true, checked: rows.length, sealed, legacy, brokenAt: null, reason: null };
  // A fingerprint sent out earlier (lib/auditwitness.js): the entry it names must still have exactly that hash.
  // Someone holding the database AND the master key can re-seal a rewritten history, but cannot change an email
  // that already left the server.
  if (anchor) {
    const at = rows.find((r) => Number(r.seq) === anchor.seq);
    const ok = !!at && at.row_hash === anchor.hash;
    out.anchor = { seq: anchor.seq, ok, reason: ok ? null : at ? "the entry no longer has the fingerprint that was sent out: history was rewritten" : "that entry is missing" };
    if (!ok) out.ok = false;
  }
  return out;
}

/** The newest entry's number and fingerprint (what lib/auditwitness.js sends out). */
async function head() {
  const r = await db.get("SELECT seq, row_hash, timestamp AS at FROM audit_log WHERE seq IS NOT NULL ORDER BY seq DESC LIMIT 1");
  return r ? { seq: Number(r.seq), hash: r.row_hash, at: r.at instanceof Date ? r.at.toISOString() : String(r.at) } : null;
}

/** Right after migration 048 adds the seal: older rows can't be sealed in place (the triggers refuse UPDATE),
 *  so one new row seals the chain as it stands. Only then: wiping the seals later is caught, not re-sealed. */
async function sealAfterUpgrade(justMigrated) {
  if (!justMigrated) return false;
  const last = await db.get("SELECT row_mac FROM audit_log WHERE seq IS NOT NULL ORDER BY seq DESC LIMIT 1");
  if (!last || last.row_mac) return false;
  await require("../db/repository").audit("system", "audit.chain_sealed", { note: "audit rows from here on carry a keyed seal" });
  return true;
}

function _reset() { tail = null; KEY = null; }

module.exports = { append, verify, head, hashRow, canonical, sealOf, sealAfterUpgrade, _reset };
