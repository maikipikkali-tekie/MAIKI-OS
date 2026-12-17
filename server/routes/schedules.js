// Routine maintenance: jobs that come round on their own. "Service the generator every 90 days", "clean the AC
// filters in room 204 every 30". When one falls due, the sweep (server.js, every minute) raises an ordinary
// ticket for it, so it is assigned, tracked against its deadline and closed like any other job.
//
// Rules: one ticket per due date (the claim on next_due is atomic, so two servers or two sweeps never both
// raise it); a schedule whose last ticket is still open is skipped for that round instead of piling up; after
// downtime only one ticket is raised and the missed rounds are skipped. Managed in Prices & setup (permission
// "property.setup", fresh sign-in for changes), and every change is audited.
const scope = require("../lib/scope");
const tenant = require("../lib/tenant");
const db = require("../db/connection");
const repo = require("../db/repository");
const sup = require("../db/support");
const { requireAuth } = require("../lib/auth");
const stepup = require("../lib/stepup");
const perms = require("../lib/permissions");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");
const { id: newId } = require("../lib/ids");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const DAY = 86400000;
const PRIORITIES = ["P2", "P3", "P4"];
const OPEN = ["new", "assigned", "in_progress", "pending_customer"];
const MAX_PER_PROPERTY = 200;

function allowed(req, res, propertyId) {
  const auth = requireAuth(req, res); if (!auth) return null;
  if (!perms.can(auth, "property.setup")) throw new HttpError(403, "forbidden", "your role cannot set up routine maintenance");
  if (propertyId && !scope.canReach(auth, propertyId)) throw new HttpError(404, "not_found");
  if (req.method === "POST") stepup.requireFresh(auth);
  return auth;
}

function shape(s, lastTicket) {
  return {
    id: s.id, propertyId: s.property_id, title: s.title, description: s.description || "", category: s.category, priority: s.priority,
    roomNumber: s.room_number || null, facilityId: s.facility_id || null, everyDays: Number(s.every_days),
    nextDue: new Date(s.next_due).toISOString(), active: !!Number(s.active),
    lastRunAt: s.last_run_at ? new Date(s.last_run_at).toISOString() : null,
    lastTicket: lastTicket ? { id: lastTicket.id, number: lastTicket.number, status: lastTicket.status } : null,
  };
}

/** Where the job is: a room, a facility, or the property as a whole. Checked against this property. */
async function target(propertyId, body) {
  const room = body.roomNumber ? V.text(String(body.roomNumber), { field: "roomNumber", max: 8 }) : null;
  const facility = body.facilityId ? V.text(String(body.facilityId), { field: "facilityId", max: 60 }) : null;
  if (room && facility) throw new HttpError(400, "invalid_request", "choose a room or a facility, not both");
  if (room && !(await db.get("SELECT 1 AS x FROM rooms WHERE id = ?", [`room_${propertyId}_${room}`]))) throw new HttpError(400, "invalid_request", "unknown room");
  if (facility) {
    const f = await db.get("SELECT property_id FROM facilities WHERE id = ? AND removed_at IS NULL", [facility]);
    if (!f || f.property_id !== propertyId) throw new HttpError(400, "invalid_request", "unknown facility");
  }
  return { room, facility };
}
function everyDays(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 366) throw new HttpError(400, "invalid_request", "everyDays must be a whole number of days, 1 to 366");
  return n;
}
function dueDate(v, field = "firstDue") {
  if (v === undefined || v === null || v === "") return null;
  const d = new Date(String(v));
  if (isNaN(d)) throw new HttpError(400, "invalid_request", `${field} must be a date`);
  if (d.getTime() > Date.now() + 400 * DAY) throw new HttpError(400, "invalid_request", `${field} must be within about a year`);
  return d.toISOString();
}

async function lastTickets(rows) {
  const ids = rows.map((r) => r.last_ticket_id).filter(Boolean);
  if (!ids.length) return new Map();
  const ts = await db.all(`SELECT id, number, status FROM tickets WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  return new Map(ts.map((t) => [t.id, t]));
}

// GET /v1/properties/:propertyId/schedules
async function list(req, res, params) {
  if (!allowed(req, res, params.propertyId)) return;
  const rows = await db.all("SELECT * FROM maintenance_schedules WHERE property_id = ? AND removed_at IS NULL ORDER BY active DESC, next_due ASC", [params.propertyId]);
  const last = await lastTickets(rows);
  json(res, 200, { schedules: rows.map((r) => shape(r, last.get(r.last_ticket_id))), categories: sup.CATEGORIES, priorities: PRIORITIES });
}

// POST /v1/properties/:propertyId/schedules  { title, category, priority, everyDays, firstDue?, roomNumber?, facilityId?, description? }
async function create(req, res, params, body) {
  const auth = allowed(req, res, params.propertyId); if (!auth) return;
  if (!(await repo.getProperty(params.propertyId))) throw new HttpError(404, "not_found");
  const n = await db.get("SELECT COUNT(*) AS n FROM maintenance_schedules WHERE property_id = ? AND removed_at IS NULL", [params.propertyId]);
  if (Number(n.n) >= MAX_PER_PROPERTY) throw new HttpError(409, "too_many", `a property can have up to ${MAX_PER_PROPERTY} routine jobs`);
  const title = V.text(body.title, { field: "title", min: 3, max: 80, required: true });
  const description = V.text(body.description, { field: "description", max: 500 });
  const category = V.oneOf(body.category, sup.CATEGORIES, { field: "category" });
  const priority = V.oneOf(body.priority, PRIORITIES, { field: "priority", fallback: "P3" });
  const days = everyDays(body.everyDays);
  const { room, facility } = await target(params.propertyId, body);
  const first = dueDate(body.firstDue) || new Date(Date.now() + days * DAY).toISOString();
  const row = { id: newId("sch"), at: new Date().toISOString() };
  await db.run(
    `INSERT INTO maintenance_schedules (id, property_id, title, description, category, priority, room_number, facility_id, every_days, next_due, active, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [row.id, params.propertyId, title, description, category, priority, room, facility, days, first, auth.sub, row.at]);
  await repo.audit(auth.sub, "schedule.created", { scheduleId: row.id, propertyId: params.propertyId, title, everyDays: days, firstDue: first });
  json(res, 201, { schedule: shape(await db.get("SELECT * FROM maintenance_schedules WHERE id = ?", [row.id])) });
}

async function own(req, res, params) {
  const auth = allowed(req, res); if (!auth) return {};
  const s = await db.get("SELECT * FROM maintenance_schedules WHERE id = ? AND removed_at IS NULL", [String(params.scheduleId)]);
  if (!s || !scope.canReach(auth, s.property_id)) throw new HttpError(404, "not_found");
  return { auth, s };
}

// POST /v1/schedules/:scheduleId  { active?, title?, description?, priority?, everyDays?, nextDue? }   (pause / resume / edit)
async function update(req, res, params, body) {
  const { auth, s } = await own(req, res, params); if (!auth) return;
  const set = {};
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") throw new HttpError(400, "invalid_request", "active must be true or false");
    set.active = body.active ? 1 : 0;
  }
  if (body.title !== undefined) set.title = V.text(body.title, { field: "title", min: 3, max: 80, required: true });
  if (body.description !== undefined) set.description = V.text(body.description, { field: "description", max: 500 });
  if (body.priority !== undefined) set.priority = V.oneOf(body.priority, PRIORITIES, { field: "priority" });
  if (body.everyDays !== undefined) set.every_days = everyDays(body.everyDays);
  if (body.nextDue !== undefined) set.next_due = dueDate(body.nextDue, "nextDue") || s.next_due;
  // Resuming a schedule that fell due while paused: run it at the next sweep, once.
  const keys = Object.keys(set);
  if (!keys.length) throw new HttpError(400, "invalid_request", "nothing to change");
  await db.run(`UPDATE maintenance_schedules SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...keys.map((k) => set[k]), s.id]);
  const changes = {};
  for (const k of keys) if (String(s[k]) !== String(set[k])) changes[k] = { from: s[k], to: set[k] };
  await repo.audit(auth.sub, body.active === false ? "schedule.paused" : body.active === true ? "schedule.resumed" : "schedule.updated", { scheduleId: s.id, propertyId: s.property_id, ...changes });
  const after = await db.get("SELECT * FROM maintenance_schedules WHERE id = ?", [s.id]);
  json(res, 200, { schedule: shape(after, (await lastTickets([after])).get(after.last_ticket_id)) });
}

// POST /v1/schedules/:scheduleId/delete   (tickets it already raised are kept)
async function remove(req, res, params) {
  const { auth, s } = await own(req, res, params); if (!auth) return;
  await db.run("UPDATE maintenance_schedules SET removed_at = ?, active = 0 WHERE id = ?", [new Date().toISOString(), s.id]);
  await repo.audit(auth.sub, "schedule.deleted", { scheduleId: s.id, propertyId: s.property_id, title: s.title });
  json(res, 200, { ok: true });
}

/**
 * Raise tickets for schedules that are due. Runs as the system (outside any request), then narrows to each
 * schedule's own property while it works on it. Returns { raised, skipped }.
 */
async function sweep(at = new Date()) {
  const now = at.getTime();
  const due = await db.all("SELECT * FROM maintenance_schedules WHERE active = 1 AND removed_at IS NULL AND next_due <= ? ORDER BY next_due ASC LIMIT 100", [at.toISOString()]);
  const out = { raised: 0, skipped: 0 };
  for (const s of due) {
    await tenant.narrow(s.property_id, async () => {
      // Next round: the first one after now (missed rounds during downtime are skipped, not all raised at once).
      const step = Number(s.every_days) * DAY;
      let next = new Date(s.next_due).getTime();
      while (next <= now) next += step;
      const nextIso = new Date(next).toISOString();
      // Claim this round: only one sweep wins.
      const claim = await db.run("UPDATE maintenance_schedules SET next_due = ?, last_run_at = ? WHERE id = ? AND next_due = ? AND active = 1",
        [nextIso, at.toISOString(), s.id, s.next_due]);
      if (claim.changes !== 1) return;
      const prev = s.last_ticket_id ? await db.get("SELECT status FROM tickets WHERE id = ?", [s.last_ticket_id]) : null;
      if (prev && OPEN.includes(prev.status)) { out.skipped++; return; } // last round's job is not done yet: no pile-up
      try {
        const t = await sup.createTicket({
          propertyId: s.property_id, roomNumber: s.room_number || undefined, facilityId: s.facility_id || undefined,
          category: s.category, title: `Routine: ${s.title}`.slice(0, 120),
          description: `${s.description ? s.description + "\n\n" : ""}Raised automatically: this job repeats every ${s.every_days} day${Number(s.every_days) === 1 ? "" : "s"}.`,
          priority: s.priority, channel: "app", requesterId: null,
        });
        await db.run("UPDATE maintenance_schedules SET last_ticket_id = ? WHERE id = ?", [t.id, s.id]);
        await repo.audit("system", "schedule.ran", { scheduleId: s.id, propertyId: s.property_id, ticketId: t.id, number: t.number, nextDue: nextIso });
        out.raised++;
      } catch (e) {
        // A room or facility removed since: pause the schedule rather than fail every minute.
        console.error("[schedules]", s.id, e.message);
        await db.run("UPDATE maintenance_schedules SET active = 0 WHERE id = ?", [s.id]);
        await repo.audit("system", "schedule.paused", { scheduleId: s.id, propertyId: s.property_id, reason: e.message });
      }
    });
  }
  return out;
}

module.exports = { list, create, update, remove, sweep };
