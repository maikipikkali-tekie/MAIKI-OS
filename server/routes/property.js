// Rooms and facilities for people: staff see everything about their property;
// a guest sees only their own room (from their stay token) and the facilities
// meant for guests.
const repo = require("../db/repository");
const scope = require("../lib/scope");
const pd = require("../db/property");
const sup = require("../db/support");
const { requireAuth } = require("../lib/auth");
const perms = require("../lib/permissions");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");
const undo = require("../lib/undo");

// Routine changes a person may take back for a short while (check-out is not here: it ends the guest's room code).
const UNDOABLE_ROOM = new Set(["book", "cancel_booking", "check_in", "start_cleaning", "mark_clean", "needs_cleaning", "service_done"]);

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const sameProperty = (auth, pid) => scope.canReach(auth, pid);
const atFrom = (req) => { const q = new URL(req.url, "http://x").searchParams.get("at"); const d = q ? new Date(q) : new Date(); return isNaN(d) ? new Date() : d; };

const stateOf = (room) => { const s = pd.shapeRoom(room); return { state: s.state, arrivalAt: s.arrivalAt, statusChangedAt: s.statusChangedAt, cleaningStartedAt: s.cleaningStartedAt, lastCleanedAt: s.lastCleanedAt }; };
const nameOf = async (id) => (id ? ((await repo.findUser(id)) || {}).name || null : null);

// GET /v1/properties/:propertyId/rooms/:number
async function roomDetail(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  const isGuest = auth.role === "guest";
  if (!isGuest && !perms.can(auth, "rooms.view")) throw new HttpError(403, "forbidden", "your role cannot see rooms");
  if (!scope.canReach(auth, params.propertyId)) throw new HttpError(403, "forbidden", "different property");
  const d = await pd.roomDetail(params.propertyId, params.number);
  if (!d) throw new HttpError(404, "not_found");
  if (isGuest && !(auth.scope && auth.scope.roomId === d.room.id)) throw new HttpError(403, "forbidden", "you can only view your own room");

  const base = { number: d.room.number, floor: d.room.floor };
  if (isGuest) {
    // Guests get a friendly summary: no device internals, no tickets, no rates, no staff notes.
    return json(res, 200, { room: base, type: pd.shapeType(d.type, false), amenities: d.amenities });
  }
  const memberships = await sup.membershipsOf(auth.sub);
  const open = await sup.listTickets({ roomId: d.room.id, openOnly: true, limit: 20 });
  const visibleTickets = open.filter((t) => sup.accessFor(auth, t, memberships).view).map(sup.shape);
  const maintenance = await db_recent(d.room.id);
  json(res, 200, {
    room: { ...base, status: d.room.status, ...stateOf(d.room), checkoutAt: d.room.checkout_at,
      cleaningBy: d.room.cleaning_started_at ? await nameOf(d.room.cleaning_started_by) : null, lastCleanedBy: await nameOf(d.room.last_cleaned_by) },
    type: pd.shapeType(d.type, true), amenities: d.amenities, devices: d.devices, openTickets: visibleTickets, recentMaintenance: maintenance,
  });
}
// POST /v1/properties/:propertyId/rooms/:number/action   { action, arrivalAt? }
// book, cancel_booking, check_in, check_out, mark_clean, start_maintenance, end_maintenance (rules in db/property.js)
async function roomAction(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden"); // which actions a role may take: db/property.js + permissions
  if (!sameProperty(auth, params.propertyId)) throw new HttpError(403, "forbidden", "different property");
  const action = V.text(body.action, { field: "action", required: true, max: 40 });
  let token = null;
  const room = await pd.applyRoomAction({ propertyId: params.propertyId, number: params.number, action, arrivalAt: body.arrivalAt, actor: auth,
    onChanged: (before, after) => { if (UNDOABLE_ROOM.has(action)) token = undo.remember({ userId: auth.sub, table: "rooms", id: after.id, before, after, label: `Room ${params.number}`, audit: { action: `room.${action}`, roomId: after.id } }); } });
  if (action === "mark_clean" && room.arrivalAt && new Date(room.arrivalAt).getTime() - Date.now() < 24 * 3600000) {
    // A guest is due: tell the front desk and managers the room is ready.
    const db = require("../db/connection");
    const reception = (await db.all("SELECT id FROM users WHERE property_id = ? AND role IN ('frontdesk','manager') AND disabled_at IS NULL", [params.propertyId])).map((r) => r.id).filter((u) => u !== auth.sub);
    await require("../lib/inbox").add(reception, { propertyId: params.propertyId, kind: "room_ready", title: `Room ${params.number} is clean and ready for today's arrival`, link: `#/rooms/${params.number}`, dedupeKey: `ready:${room.id}:${room.arrivalAt}` });
  }
  json(res, 200, { room, ...(token ? { undo: token, undoMs: undo.UNDO_MS } : {}) });
}

async function db_recent(roomId) {
  const db = require("../db/connection");
  const rows = await db.all("SELECT id, title, priority, status, created_at FROM maintenance_requests WHERE room_id = ? ORDER BY created_at DESC LIMIT 3", [roomId]);
  return rows.map((r) => ({ id: r.id, title: r.title, priority: r.priority, status: r.status, createdAt: r.created_at }));
}

// GET /v1/properties/:propertyId/facilities[?at=ISO]
async function listFacilities(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  const isGuest = auth.role === "guest";
  if (!isGuest && !perms.can(auth, "facilities.view")) throw new HttpError(403, "forbidden", "your role cannot see facilities");
  if (!scope.canReach(auth, params.propertyId)) throw new HttpError(403, "forbidden", "different property");
  if (!(await repo.getProperty(params.propertyId))) throw new HttpError(404, "not_found");
  json(res, 200, { facilities: await pd.listFacilities(params.propertyId, { staff: !isGuest, at: atFrom(req) }) });
}

// GET /v1/facilities/:facilityId   (staff)
async function facilityDetail(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  const f = await pd.getFacility(params.facilityId);
  if (!f || !perms.can(auth, "facilities.view") || !sameProperty(auth, f.property_id)) throw new HttpError(auth.role === "guest" ? 403 : 404, auth.role === "guest" ? "forbidden" : "not_found");
  const memberships = await sup.membershipsOf(auth.sub);
  const open = await sup.listTickets({ facilityId: f.id, openOnly: true, limit: 20 });
  json(res, 200, { facility: pd.shapeFacility(f, atFrom(req), true), openTickets: open.filter((t) => sup.accessFor(auth, t, memberships).view).map(sup.shape) });
}

// POST /v1/facilities/:facilityId/status   { status, note? }   ("Change facility status")
async function setStatus(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.can(auth, "facilities.manage")) throw new HttpError(403, "forbidden", `role '${auth.role}' cannot change facility status`);
  const f = await pd.getFacility(params.facilityId);
  if (!f || !sameProperty(auth, f.property_id)) throw new HttpError(404, "not_found");
  const status = V.oneOf(body.status, pd.FACILITY_STATUSES, { field: "status" });
  const note = V.text(body.note, { field: "note", max: 200 });
  const updated = await pd.setFacilityStatus(f.id, status, note);
  await repo.audit(auth.sub, "facility.status", { facilityId: f.id, from: f.status, to: status });
  const token = undo.remember({ userId: auth.sub, table: "facilities", id: f.id, before: f, after: updated, label: f.name, audit: { action: "facility.status", facilityId: f.id } });
  json(res, 200, { facility: pd.shapeFacility(updated, new Date(), true), ...(token ? { undo: token, undoMs: undo.UNDO_MS } : {}) });
}

// POST /v1/facilities/:facilityId/cleaning   { step: "start" | "done" }   ("Record facility cleaning")
// Housekeeping records its work; this never opens or closes the facility (that is "Change facility status").
async function cleaning(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.can(auth, "facilities.cleaning")) throw new HttpError(403, "forbidden", `role '${auth.role}' cannot record facility cleaning`);
  const f = await pd.getFacility(params.facilityId);
  if (!f || !sameProperty(auth, f.property_id)) throw new HttpError(404, "not_found");
  const step = V.oneOf(body.step, ["start", "done"], { field: "step" });
  const updated = await pd.facilityCleaning(f.id, step, auth.sub);
  await repo.audit(auth.sub, step === "start" ? "facility.cleaning_started" : "facility.cleaned", { facilityId: f.id });
  const token = undo.remember({ userId: auth.sub, table: "facilities", id: f.id, before: f, after: updated, label: f.name, audit: { action: step === "start" ? "facility.cleaning_started" : "facility.cleaned", facilityId: f.id } });
  json(res, 200, { facility: pd.shapeFacility(updated, new Date(), true), ...(token ? { undo: token, undoMs: undo.UNDO_MS } : {}) });
}

// POST /v1/undo   { token }   Take back your own routine change from the last few seconds (see lib/undo.js).
async function undoChange(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden");
  const done = await undo.apply(auth.sub, body.token);
  await repo.audit(auth.sub, "change.undone", { ...done.audit });
  json(res, 200, { ok: true, label: done.label });
}

module.exports = { roomDetail, roomAction, listFacilities, facilityDetail, setStatus, cleaning, undoChange };
