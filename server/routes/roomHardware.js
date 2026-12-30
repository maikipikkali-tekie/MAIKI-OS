// Room hardware: what the in-room devices report (locks, meters, sensors, through the read-only installer gateway,
// lib/roomGateway.js) and the key jobs left by check-ins and check-outs (cut or cancel a key card for a room).
//   list      staff only (rooms.view, the property in reach, never a guest); meters only with energy.view, lock
//             states only for front office and maintenance; key jobs only for front office.
//   complete  front office confirms a key job by typing back the room and the action; audited room.key_verified.
const db = require("../db/connection");
const gateway = require("../lib/roomGateway");
const { can } = require("../lib/permissions");
const scope = require("../lib/scope");
const { requireAuth } = require("../lib/auth");
const { HttpError } = require("../lib/errors");

function requireSite(req, res, pid) {
  const actor = requireAuth(req, res);
  if (!actor) return;
  if (actor.role === "guest" || !scope.canReach(actor, pid) || !can(actor, "rooms.view")) throw new HttpError(403, "forbidden");
  return actor;
}
async function list(req, res, { propertyId: pid }) {
  const actor = requireSite(req, res, pid);
  if (!actor) return;
  const desk = can(actor, "rooms.front_office");
  const energy = can(actor, "energy.view");
  const rows = await gateway.dashboard(pid);
  for (const row of rows) {
    if (!energy) {
      row.devices = row.devices.filter((d) => d.kind !== "meter");
      delete row.highLoad;
    }
    if (!desk && !can(actor, "rooms.maintenance")) for (const d of row.devices) delete d.locked;
  }
  const tasks = desk
    ? await db.all(
        `SELECT k.id,k.stay_id,k.physical_room,k.operation,k.created_at,r.number FROM room_key_tasks k
    JOIN rooms r ON r.id=k.room_id WHERE k.property_id=? AND k.completed_at IS NULL AND k.cancelled_at IS NULL
    ORDER BY k.created_at,k.operation DESC`,
        [pid],
      )
    : [];
  res.end(JSON.stringify({ rows: rows.filter((r) => r.devices.length), tasks, configured: gateway.configured(pid) }));
}

async function complete(req, res, { propertyId: pid, taskId }, body) {
  const actor = requireSite(req, res, pid);
  if (!actor) return;
  if (!can(actor, "rooms.front_office")) throw new HttpError(403, "forbidden");
  const task = await db.get(
    `SELECT k.*,r.number FROM room_key_tasks k JOIN rooms r ON r.id=k.room_id
    WHERE k.property_id=? AND k.id=?`,
    [pid, taskId],
  );
  if (!task) throw new HttpError(404, "not_found");
  if (body.operation !== task.operation || body.number !== task.number || body.confirmed !== true)
    throw new HttpError(400, "invalid_request", "Verify the unit and completed action");
  const r = await db.run(
    `UPDATE room_key_tasks SET completed_at=?,completed_by=?
    WHERE property_id=? AND id=? AND room_id=? AND completed_at IS NULL AND cancelled_at IS NULL`,
    [new Date().toISOString(), actor.sub, pid, taskId, task.room_id],
  );
  if (!r.changes) throw new HttpError(409, "changed", "Task changed. Refresh the queue.");
  await require("../db/repository").audit(actor.sub, "room.key_verified", {
    propertyId: pid,
    taskId,
    stayId: task.stay_id,
    operation: task.operation,
    room: task.number,
  });
  require("../lib/events").publish({ type: "room", propertyId: pid, roomNumber: task.number, change: "key_verified" });
  res.end(JSON.stringify({ ok: true }));
}
module.exports = { list, complete };
