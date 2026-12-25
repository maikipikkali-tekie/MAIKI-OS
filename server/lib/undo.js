// Undo for routine changes (a room marked clean by mistake, a facility closed by the wrong tap).
// After such a change the server keeps the row's previous values for a short time and hands the person who
// made it a random token. POST /v1/undo { token } puts those values back, but only:
//   - for the same person, within UNDO_MS,
//   - once (the token is used up),
//   - if nobody changed the row since (otherwise 409: undoing would overwrite someone else's work).
// The restore runs inside the caller's request, so property isolation (RLS) still applies. Kept in memory:
// a restart simply forgets pending undos, which is the safe direction.
const crypto = require("crypto");
const db = require("../db/connection");
const { HttpError } = require("./errors");

const UNDO_MS = 30_000;
const MAX = 5000;
// Only these tables and columns can ever be written by an undo.
const TABLES = {
  rooms: ["revision", "status", "status_changed_at", "cleaning_started_at", "cleaning_started_by", "cleaning_assignee", "turnover_check", "last_cleaned_at", "last_cleaned_by", "arrival_at"],
  facilities: ["status", "note", "cleaning_started_at", "cleaning_started_by", "last_cleaned_at", "last_cleaned_by"],
};
const store = new Map();

const pick = (row, cols) => Object.fromEntries(cols.map((c) => [c, row[c] === undefined ? null : row[c]]));
const same = (a, b) => (a == null && b == null) || String(a) === String(b);

function sweep(now = Date.now()) {
  for (const [k, v] of store) if (v.expires <= now) store.delete(k);
  while (store.size > MAX) store.delete(store.keys().next().value);
}

/** Remember `before` (the row as it was) and `after` (as it is now). Returns the token, or null if nothing changed. */
function remember({ userId, table, id, before, after, label, audit }) {
  const cols = TABLES[table];
  if (!cols || !before || !after) return null;
  const b = pick(before, cols), a = pick(after, cols);
  if (cols.every((c) => same(b[c], a[c]))) return null;
  sweep();
  const token = crypto.randomBytes(18).toString("base64url");
  store.set(token, { userId, table, id, before: b, after: a, label, audit, propertyId: before.property_id || null, number: before.number || null, expires: Date.now() + UNDO_MS });
  return token;
}

/** Put the row back. Returns { label, audit, table, id }. Throws 404 (unknown / expired / not yours) or 409 (changed since). */
async function apply(userId, token) {
  sweep();
  const u = typeof token === "string" ? store.get(token) : null;
  if (!u || u.userId !== userId) throw new HttpError(404, "not_found", "this change can no longer be undone");
  store.delete(token); // one try only
  const cols = TABLES[u.table];
  const row = await db.get(`SELECT ${cols.join(", ")} FROM ${u.table} WHERE id = ?`, [u.id]);
  if (!row) throw new HttpError(404, "not_found", "this change can no longer be undone");
  if (!cols.every((c) => same(row[c], u.after[c]))) throw new HttpError(409, "changed", "someone changed it since; it was not undone");
  if (u.table === "rooms") {
    const changes = cols.filter(c => c !== "revision");
    const updated = await db.atomic(async()=>{
      const result=await db.run("UPDATE rooms SET revision = revision + 1, " + changes.map(c => c + " = ?").join(", ") + " WHERE id = ? AND revision = ?", [...changes.map(c => u.before[c]),u.id,u.after.revision]);
      if(result.changes)await db.run("DELETE FROM room_activity WHERE room_id=? AND revision=? AND action<>'baseline'",[u.id,u.after.revision]);
      return result;
    });
    if (!updated.changes) throw new HttpError(409,"changed","Room changed since this action");
    require("./events").publish({ type: "room", propertyId: u.propertyId, roomNumber: u.number, change: "undone" });
    return { label: u.label, audit: u.audit };
  }
  const statusGuard = cols.includes("status") ? " AND status = ?" : "";
  const r = await db.run(`UPDATE ${u.table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?${statusGuard}`,
    [...cols.map((c) => u.before[c]), u.id, ...(statusGuard ? [u.after.status] : [])]);
  if (r.changes !== 1) throw new HttpError(409, "changed", "someone changed it since; it was not undone");
  const pid = u.propertyId;
  if (pid) require("./events").publish(u.table === "rooms" ? { type: "room", propertyId: pid, roomNumber: String(u.number || ""), change: "undone" }
    : { type: "facility", propertyId: pid, facilityId: u.id, change: "undone" });
  return { label: u.label, audit: u.audit, table: u.table, id: u.id };
}

module.exports = { remember, apply, UNDO_MS, _store: store };
