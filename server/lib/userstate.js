// The live state of every account (role, property, switched off?, token version), kept in memory so each
// request can be checked without a database call. Sign-in tokens last 15 minutes; this makes an admin's
// change to a role, a property or "switch off" apply on the very next request instead of when the token runs out.
//
// Token version: every session token carries the account's version (claim `tv`). Bumping it (password change,
// authenticator reset, role change, switch off, "sign out everywhere") makes every older token useless at once,
// so a stolen or forgotten session dies the moment it should.
const db = require("../db/connection");

let byId = new Map();
// A change made by this process bumps the account's stamp; a refresh that started before it leaves that account
// alone, so a slow re-read can never bring back a token version this process has just retired.
const stamp = new Map();
const touch = (id) => stamp.set(id, (stamp.get(id) || 0) + 1);

const shape = (u) => ({ role: u.role, propertyId: u.property_id, disabled: !!u.disabled_at, tokenVersion: Number(u.token_version || 0),
  verifyAfter: u.verify_after ? new Date(u.verify_after).getTime() || 0 : 0 });

// Maiki service desk (members of central support teams) and active technician dispatches, also in memory so
// row-level security (lib/tenant.js) can decide a request's properties without a database call.
let central = new Set();
let byTicket = new Map(); // ticketId -> { ticketId, propertyId, technicianId, technicianName, since, byName, onWayAt, arrivedAt }

async function load() {
  const rows = await db.all("SELECT id, role, property_id, disabled_at, token_version, verify_after FROM users");
  byId = new Map(rows.map((u) => [u.id, shape(u)]));
  await loadTeams();
  byTicket = await readDispatches();
}
// Active dispatches as the database has them (ticketId -> info).
async function readDispatches() {
  const ds = await db.all(
    `SELECT d.ticket_id, d.property_id, d.technician_id, d.created_at, d.on_way_at, d.arrived_at, t.name AS tech_name, b.name AS by_name
       FROM dispatches d JOIN users t ON t.id = d.technician_id LEFT JOIN users b ON b.id = d.dispatched_by WHERE d.ended_at IS NULL`);
  return new Map(ds.map((d) => [d.ticket_id, { ticketId: d.ticket_id, propertyId: d.property_id, technicianId: d.technician_id, technicianName: d.tech_name, since: new Date(d.created_at).toISOString(), byName: d.by_name || null,
    onWayAt: d.on_way_at ? new Date(d.on_way_at).toISOString() : null, arrivedAt: d.arrived_at ? new Date(d.arrived_at).toISOString() : null }]));
}
async function loadTeams() {
  const rows = await db.all("SELECT DISTINCT m.user_id FROM team_members m JOIN support_teams t ON t.id = m.team_id WHERE t.kind = 'central'");
  central = new Set(rows.map((r) => r.user_id));
}
// Same guard as accounts: a dispatch started, updated or ended here while a refresh was reading keeps this process's view.
const dstamp = new Map();
const touchTicket = (id) => dstamp.set(id, (dstamp.get(id) || 0) + 1);
function addDispatch(info) { touchTicket(info.ticketId); byTicket.set(info.ticketId, info); }
function endDispatch(ticketId) { touchTicket(ticketId); byTicket.delete(ticketId); }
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
function set(id, state) { touch(id); byId.set(id, { tokenVersion: 0, ...byId.get(id), ...state }); }

/** Signs the account out everywhere: every token issued before now stops working. Returns the new version. */
async function bump(userId) {
  await db.run("UPDATE users SET token_version = token_version + 1 WHERE id = ?", [userId]);
  // Phones subscribed under the old sessions stop getting alerts too; a phone still signed in re-subscribes itself.
  await require("./webpush").forget(userId);
  const u = await db.get("SELECT id, role, property_id, disabled_at, token_version, verify_after FROM users WHERE id = ?", [userId]);
  touch(userId);
  if (u) byId.set(u.id, shape(u));
  return u ? Number(u.token_version) : 0;
}
/**
 * Re-reads every account from the database. With more than one server process (or a second machine on the same
 * PostgreSQL), a sign-out, switch-off or role change made by one of them reaches the others within one interval,
 * not at their next restart. Token versions only ever go up, so the higher one wins. Central teams and active
 * technician dispatches are re-read too.
 */
async function refresh() {
  await require("./tenant").system(async () => {
    const before = new Map(stamp);
    const rows = await db.all("SELECT id, role, property_id, disabled_at, token_version, verify_after FROM users");
    for (const u of rows) {
      if ((stamp.get(u.id) || 0) !== (before.get(u.id) || 0)) continue; // changed here while we were reading
      const next = shape(u), had = byId.get(u.id);
      if (had && had.tokenVersion > next.tokenVersion) next.tokenVersion = had.tokenVersion;
      byId.set(u.id, next);
    }
    await loadTeams();
    // Dispatches: a technician sent (or recalled) by another process gains (or loses) the property within one interval.
    const dBefore = new Map(dstamp);
    const fresh = await readDispatches();
    const moved = (id) => (dstamp.get(id) || 0) !== (dBefore.get(id) || 0);
    const next = new Map();
    for (const [id, d] of fresh) if (!moved(id)) next.set(id, d);
    for (const [id, d] of byTicket) if (moved(id)) next.set(id, d);
    byTicket = next;
  });
}
let timer = null;
/** Keeps refresh() running (MAIKI_STATE_REFRESH_MS, default 10 s; 0 turns it off for a single-process install). */
function schedule(ms = Number(process.env.MAIKI_STATE_REFRESH_MS ?? 10000)) {
  if (timer) clearInterval(timer);
  if (!(ms > 0)) return;
  timer = setInterval(() => refresh().catch((e) => console.error("[userstate] refresh:", e.message)), ms);
  timer.unref();
}
const versionOf = (userId) => (byId.get(userId) || {}).tokenVersion || 0;
/** When the account was last flagged by the threat detectors (ms), 0 when never: sessions proved before then must re-check. */
const verifyAfterOf = (userId) => (byId.get(userId) || {}).verifyAfter || 0;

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

module.exports = { load, loadTeams, refresh, schedule, set, bump, versionOf, verifyAfterOf, check, current, scopeOf, isCentral, addDispatch, endDispatch, dispatchedTo, dispatchOf };
