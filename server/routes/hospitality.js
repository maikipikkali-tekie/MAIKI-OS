// Rooms and maintenance for staff: the rooms list with each room's state, open tickets and device problems, and
// maintenance requests (raise, assign to a technician, resolve). Property-scoped and audited.
const repo = require("../db/repository");
const tenant = require("../lib/tenant");
const db = require("../db/connection");
const scope = require("../lib/scope");
const { requireAuth } = require("../lib/auth");
const { requirePerm } = require("../lib/permissions");

function sameProperty(auth, propertyId) {
  return scope.canReach(auth, propertyId);
}

function maintenanceView(row,auth){
  if(!row||require("../lib/permissions").can(auth,"payments.view"))return row;
  const {cost_kes,cost_at,...details}=row;
  return details;
}

// GET /v1/properties/:propertyId/rooms
async function listRooms(req, res, params) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!requirePerm(auth, res, "rooms.view")) return;
  if (!sameProperty(auth, params.propertyId)) {
    res.statusCode = 403;
    return res.end(JSON.stringify({ error: "forbidden", detail: "different property" }));
  }
  // Each room with its display state (occupied / booked / vacant / cleaning / maintenance), open-ticket and
  // device-problem counts; summary counts rooms per display state.
  const board = await require("../db/property").roomBoard(params.propertyId);
  if (require("../lib/permissions").can(auth, "rooms.front_office")) {
    board.stays = (await db.all("SELECT s.*, r.number FROM room_stays s JOIN rooms r ON r.id=s.room_id WHERE s.property_id=? AND s.status IN ('confirmed','waiting','in_house') ORDER BY s.arrival_at, r.number", [params.propertyId])).map(require("../lib/pii").openStay);
  }
  if (require("../lib/permissions").can(auth,"payments.view") && board.stays) {
    // Starts from the unpaid invoices (index invoices_open, migration 044), not from every stay the property ever had.
    board.due = (await db.all("SELECT s.id, s.resident, s.status, r.number, SUM(i.amount-i.received) AS due FROM invoices i JOIN room_stays s ON s.id=i.stay_id JOIN rooms r ON r.id=s.room_id WHERE i.property_id=? AND i.status IN ('pending','failed') AND s.property_id=? GROUP BY s.id,s.resident,s.status,r.number ORDER BY due DESC",[params.propertyId,params.propertyId])).map(require("../lib/pii").openStay);
  }
  if (require("../lib/permissions").can(auth,"maintenance.assign")) board.cleaners = await require("../db/turnover").cleaners(params.propertyId);
  res.end(JSON.stringify(board));
}

// POST /v1/properties/:propertyId/maintenance   body: { roomNumber, title, description, priority }
async function createMaintenance(req, res, params, body) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!requirePerm(auth, res, "maintenance.create")) return;
  if (!sameProperty(auth, params.propertyId)) {
    res.statusCode = 403;
    return res.end(JSON.stringify({ error: "forbidden", detail: "different property" }));
  }
  const room = await repo.getRoom(`room_${params.propertyId}_${body.roomNumber}`);
  const PRIORITIES = ["low", "normal", "high", "urgent"];
  if (body.priority && !PRIORITIES.includes(body.priority)) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: "invalid_request", detail: "priority must be one of " + PRIORITIES.join(", ") }));
  }
  if (!room || !body.title) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: "invalid_request", detail: "unknown room or missing title" }));
  }
  const reqRow = await repo.createMaintenance({
    propertyId: params.propertyId, roomId: room.id, title: body.title,
    description: body.description, priority: body.priority, createdBy: auth.sub,
  });
  await repo.audit(auth.sub, "maintenance.create", { requestId: reqRow.id, room: body.roomNumber });
  res.statusCode = 201;
  res.end(JSON.stringify({ request: reqRow }));
}

// POST /v1/maintenance/:requestId/assign   body: { technicianId }   (manager/admin)
async function assign(req, res, params, body) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!requirePerm(auth, res, "maintenance.assign")) return;
  const tech = await repo.findUser(body.technicianId);
  if (!tech || tech.role !== "technician") {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: "invalid_request", detail: "technicianId is not a technician" }));
  }
  const row = await repo.assignMaintenance(params.requestId, tech.id);
  await repo.audit(auth.sub, "maintenance.assign", { requestId: params.requestId, to: tech.id });
  res.end(JSON.stringify({ request: maintenanceView(row,auth) }));
}

// POST /v1/maintenance/:requestId/resolve   (technician/manager/admin)
async function resolve(req, res, params) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!requirePerm(auth, res, "maintenance.resolve")) return;
  // A Maiki technician belongs to no property: the request assigned to them is their way in (like a dispatch).
  const mine = auth.role === "technician"
    ? await tenant.system(() => db.get("SELECT property_id FROM maintenance_requests WHERE id = ? AND assigned_to = ? AND status <> 'resolved'", [params.requestId, auth.sub]))
    : null;
  const row = mine ? await tenant.narrow(mine.property_id, () => repo.resolveMaintenance(params.requestId)) : await repo.resolveMaintenance(params.requestId);
  if (!row) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: "not_found" }));
  }
  await repo.audit(auth.sub, "maintenance.resolve", { requestId: params.requestId });
  res.end(JSON.stringify({ request: maintenanceView(row,auth) }));
}

// GET /v1/properties/:propertyId/maintenance
async function list(req, res, params) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!requirePerm(auth, res, "maintenance.view")) return;
  if (!sameProperty(auth, params.propertyId)) {
    res.statusCode = 403;
    return res.end(JSON.stringify({ error: "forbidden", detail: "different property" }));
  }
  const url = new URL(req.url, "http://x");
  res.end(JSON.stringify({ requests: (await repo.listMaintenance(params.propertyId, url.searchParams.get("status"))).map(r=>maintenanceView(r,auth)) }));
}

module.exports = { listRooms, createMaintenance, assign, resolve, list };
