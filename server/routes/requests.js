// Guest housekeeping requests, the staff side: the Cleaning page lists what rooms have asked for (towels, a
// room clean, toiletries, drinking water) and housekeeping marks each one done. The guest sees it change.
const db = require("../db/connection");
const repo = require("../db/repository");
const scope = require("../lib/scope");
const perms = require("../lib/permissions");
const { requireAuth } = require("../lib/auth");
const { HttpError } = require("../lib/errors");
const { REQUEST_KINDS, shapeRequest } = require("./guest");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const staffOnly = (auth) => { if (auth.role === "guest") throw new HttpError(403, "forbidden"); };

// GET /v1/properties/:propertyId/guest-requests   open ones, plus those done in the last 12 hours
async function list(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  staffOnly(auth);
  if (!perms.can(auth, "rooms.view") && !perms.can(auth, "rooms.mark_clean")) throw new HttpError(403, "forbidden", "your role cannot see rooms");
  if (!scope.canReach(auth, params.propertyId)) throw new HttpError(404, "not_found");
  const since = new Date(Date.now() - 12 * 3600000).toISOString();
  const rows = await db.all(
    `SELECT g.*, u.name AS done_by_name FROM guest_requests g LEFT JOIN users u ON u.id = g.done_by
      WHERE g.property_id = ? AND (g.stay_id IS NULL OR g.done_at IS NOT NULL OR EXISTS (SELECT 1 FROM room_stays s WHERE s.id=g.stay_id AND s.status='in_house')) AND (g.done_at IS NULL OR g.done_at > ?) ORDER BY g.done_at IS NOT NULL, g.created_at ASC LIMIT 200`, [params.propertyId, since]);
  json(res, 200, { requests: rows.map((r) => ({ ...shapeRequest(r), roomNumber: String(r.room_id).split("_").pop(), doneBy: r.done_by_name || null })), kinds: REQUEST_KINDS });
}

// POST /v1/guest-requests/:requestId/done
async function done(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  staffOnly(auth);
  if (!perms.can(auth, "rooms.mark_clean")) throw new HttpError(403, "forbidden", "your role cannot record housekeeping work");
  const r = await db.get("SELECT * FROM guest_requests WHERE id = ?", [String(params.requestId)]);
  if (!r || !scope.canReach(auth, r.property_id)) throw new HttpError(404, "not_found");
  if (r.done_at) throw new HttpError(409, "already_done", "someone already marked this done");
  const at = new Date().toISOString();
  const u = await db.run("UPDATE guest_requests SET done_at = ?, done_by = ? WHERE id = ? AND done_at IS NULL", [at, auth.sub, r.id]);
  if (u.changes !== 1) throw new HttpError(409, "already_done", "someone already marked this done");
  const number = String(r.room_id).split("_").pop();
  await repo.audit(auth.sub, "guest.request_done", { requestId: r.id, kind: r.kind, room: number });
  require("../lib/events").publish({ type: "room", propertyId: r.property_id, roomNumber: number, change: "guest_request_done" });
  json(res, 200, { request: { ...shapeRequest({ ...r, done_at: at }), roomNumber: number } });
}

module.exports = { list, done };
