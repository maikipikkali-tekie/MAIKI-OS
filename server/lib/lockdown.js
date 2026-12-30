// Lockdown: the "panic button" for an attack in progress. A super admin pauses every staff sign-in except the super
// admins' own, for a set time (5 minutes to a day), and may sign everyone else out at the same moment. It ends by
// itself; a super admin can end it sooner. Turning it on or off needs "Confirm it's you" and is audited.
//
// What still works: super admins signing in, anything from this machine (loopback: the operator on the server is
// never locked out), sessions that were not signed out, and the guests' room pages (hotel service goes on).
// A refused sign-in is audited as auth.lockdown_refused, not as a failed password, so it never counts toward
// account lockouts or automatic address blocks.
//
// The state lives in the database (security_lockdown, one row) and is re-read at most every 10 seconds, so every
// server process agrees within that time.
const db = require("../db/connection");
const { HttpError } = require("./errors");

const MAX_MIN = 24 * 60;
let cache = { at: 0, row: null };

const iso = (v) => (v ? new Date(v).toISOString() : null);
const shape = (r) => (r && new Date(r.until).getTime() > Date.now()
  ? { on: true, until: iso(r.until), reason: r.reason || "", setBy: r.set_by || null, setAt: iso(r.set_at) }
  : { on: false });

/** { on, until?, reason?, setBy?, setAt? }. Fresh from the database when `fresh`, else at most 10 seconds old. */
async function state(fresh = false) {
  if (fresh || Date.now() - cache.at > 10000) {
    const row = await db.get("SELECT * FROM security_lockdown WHERE id = 1");
    cache = { at: Date.now(), row: row || null };
  }
  return shape(cache.row);
}

async function start({ minutes, reason, by }) {
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > MAX_MIN) throw new HttpError(400, "invalid_request", `minutes must be a whole number from 5 to ${MAX_MIN}`);
  const until = new Date(Date.now() + minutes * 60000).toISOString(), at = new Date().toISOString();
  await db.run("DELETE FROM security_lockdown WHERE id = 1");
  await db.run("INSERT INTO security_lockdown (id, until, reason, set_by, set_at) VALUES (1, ?, ?, ?, ?)", [until, reason || "", by || null, at]);
  return state(true);
}
async function end() {
  const was = await state(true);
  await db.run("DELETE FROM security_lockdown WHERE id = 1");
  cache = { at: Date.now(), row: null };
  return was.on;
}

const isSuper = (u) => !!u && u.role === "admin" && !u.property_id;
const loopback = (ip) => ["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"].includes(String(ip || ""));

/** Throws 503 lockdown when a sign-in for account `u` (or an unknown account: null) must wait. Call before checking the password. */
async function gate(u, userIdTried) {
  const s = await state();
  if (!s.on || isSuper(u)) return;
  const ip = (require("./reqctx").current() || {}).ip;
  if (loopback(ip)) return;
  await require("../db/repository").audit(u ? u.id : "unknown", "auth.lockdown_refused", { userId: u ? u.id : String(userIdTried || "").slice(0, 80) });
  throw new HttpError(503, "lockdown", "sign-in is paused by the administrators for a security check; try again later");
}

/** Signs out every account except the super admins. Returns how many accounts were signed out. */
async function signOutOthers() {
  const rows = await db.all("SELECT id FROM users WHERE NOT (role = 'admin' AND property_id IS NULL) AND disabled_at IS NULL");
  const us = require("./userstate");
  for (const r of rows) await us.bump(r.id);
  return rows.length;
}

module.exports = { state, start, end, gate, signOutOthers, isSuper, MAX_MIN };
