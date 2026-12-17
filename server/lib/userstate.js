// The live state of every account (role, property, switched off?, token version), kept in memory so each
// request can be checked without a database call. Sign-in tokens last 15 minutes; this makes an admin's
// change to a role, a property or "switch off" apply on the very next request instead of when the token runs out.
//
// Token version: every session token carries the account's version (claim `tv`). Bumping it (password change,
// authenticator reset, role change, switch off, "sign out everywhere") makes every older token useless at once,
// so a stolen or forgotten session dies the moment it should.
const db = require("../db/connection");

let byId = new Map();

const shape = (u) => ({ role: u.role, propertyId: u.property_id, disabled: !!u.disabled_at, tokenVersion: Number(u.token_version || 0) });

// Maiki service desk (members of central support teams) and active technician dispatches, also in memory so
// row-level security (lib/tenant.js) can decide a request's properties without a database call.
let central = new Set();
let byTicket = new Map(); // ticketId -> { ticketId, propertyId, technicianId, technicianName, since, byName, onWayAt, arrivedAt }

async function load() {
  const rows = await db.all("SELECT id, role, property_id, disabled_at, token_version FROM users");
  byId = new Map(rows.map((u) => [u.id, shape(u)]));
  await loadTeams();
  byTicket = new Map();
  const ds = await db.all(
    `SELECT d.ticket_id, d.property_id, d.technician_id, d.created_at, d.on_way_at, d.arrived_at, t.name AS tech_name, b.name AS by_name
       FROM dispatches d JOIN users t ON t.id = d.technician_id LEFT JOIN users b ON b.id = d.dispatched_by WHERE d.ended_at IS NULL`);
  for (const d of ds) addDispatch({ ticketId: d.ticket_id, propertyId: d.property_id, technicianId: d.technician_id, technicianName: d.tech_name, since: new Date(d.created_at).toISOString(), byName: d.by_name || null,
    onWayAt: d.on_way_at ? new Date(d.on_way_at).toISOString() : null, arrivedAt: d.arrived_at ? new Date(d.arrived_at).toISOString() : null });
}
async function loadTeams() {
  const rows = await db.all("SELECT DISTINCT m.user_id FROM team_members m JOIN support_teams t ON t.id = m.team_id WHERE t.kind = 'central'");
  central = new Set(rows.map((r) => r.user_id));
}
function addDispatch(info) { byTicket.set(info.ticketId, info); }
function endDispatch(ticketId) { byTicket.delete(ticketId); }
/** The active dispatch on a ticket, if any. */
const dispatchOf = (ticketId) => byTicket.get(ticketId) || null;
/** Tickets (id -> property) a technician is dispatched to right now. */
function dispatchedTo(techId) {
  const out = new Map();
  for (const d of byTicket.values()) if (d.technicianId === techId) out.set(d.ticketId, d.propertyId);
  return out;
}
const isCentral = (userId) => central.has(userId);

/** The properties a signed-in caller may touch: "*" or a list (lib/tenant.js). */
function scopeOf(auth) {
  if (!auth) return [];
  if (auth.role === "admin" && !auth.propertyId) return "*";
  if (auth.role !== "guest" && central.has(auth.sub)) return "*";
  const list = auth.propertyId ? [auth.propertyId] : [];
  for (const p of dispatchedTo(auth.sub).values()) list.push(p);
  return list;
}
/** Record a change (keeps the token version unless given). */
function set(id, state) { byId.set(id, { tokenVersion: 0, ...byId.get(id), ...state }); }

/** Signs the account out everywhere: every token issued before now stops working. Returns the new version. */
async function bump(userId) {
  await db.run("UPDATE users SET token_version = token_version + 1 WHERE id = ?", [userId]);
  // Phones subscribed under the old sessions stop getting alerts too; a phone still signed in re-subscribes itself.
  await require("./webpush").forget(userId);
  const u = await db.get("SELECT id, role, property_id, disabled_at, token_version FROM users WHERE id = ?", [userId]);
  if (u) byId.set(u.id, shape(u));
  return u ? Number(u.token_version) : 0;
}
const versionOf = (userId) => (byId.get(userId) || {}).tokenVersion || 0;

/**
 * Check a token against the account's live state.
 * Returns { auth } (claims brought up to date) or { reason: "disabled" | "revoked" }.
 * Accounts not yet known (made by a seed after start-up) and guests pass through unchanged.
 */
function check(payload) {
  if (!payload || payload.role === "guest") return { auth: payload };
  const u = byId.get(payload.sub);
  if (!u) return { auth: payload };
  if (u.disabled) return { reason: "disabled" };
  if (Number(payload.tv || 0) !== u.tokenVersion) return { reason: "revoked" };
  if (u.role === payload.role && u.propertyId === payload.propertyId) return { auth: payload };
  return { auth: { ...payload, role: u.role, propertyId: u.propertyId } };
}
/** Older interface: the up-to-date claims, or null when the token must not be accepted. */
function current(payload) { return check(payload).auth || null; }

module.exports = { load, loadTeams, set, bump, versionOf, check, current, scopeOf, isCentral, addDispatch, endDispatch, dispatchedTo, dispatchOf };
