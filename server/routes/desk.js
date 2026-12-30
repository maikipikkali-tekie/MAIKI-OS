// The guest's requests to reception, and reception's list of them.
//   guest    POST /v1/guest/desk asks for a longer stay, a room change or a visitor pass (one open request per stay,
//            only while that stay is still the room's current one; audited desk.request).
//   desk     GET  /v1/properties/:pid/desk lists the open requests for front office; POST answers one (audited).
//            Needs rooms.front_office and the property in the person's reach.
const db = require("../db/connection");
const repo = require("../db/repository");
const stays = require("../db/stays");
const { id } = require("../lib/ids");
const { HttpError } = require("../lib/errors");
const { requireAuth } = require("../lib/auth");
const { can } = require("../lib/permissions");
const { canReach } = require("../lib/scope");
const V = require("../lib/validate");
const events = require("../lib/events");

async function submit(req, res, params, body) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (auth.role !== "guest" || !auth.scope?.stayId || auth.scope.invoiceId) throw new HttpError(403, "forbidden");
  const { roomId, stayId } = auth.scope;
  const pid = auth.propertyId;
  const kind = V.oneOf(body.kind, ["extension", "transfer", "visitor"], { field: "kind" });
  const detail = V.text(body.detail, { field: "details", required: true, min: 2, max: 120 });
  const key = id("desk");
  await db.atomic(async () => {
    await stays.lock(roomId);
    if ((await stays.active(roomId))?.id !== stayId) throw new HttpError(409, "stay_changed");
    const result = await db.run(
      "INSERT INTO desk_requests(id,property_id,stay_id,kind,detail,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING",
      [key, pid, stayId, kind, detail, new Date().toISOString()],
    );
    if (!result.changes) throw new HttpError(409, "pending", "A request is already open");
    await repo.audit(auth.sub, "desk.request", { propertyId: pid, key, kind });
  });
  events.publish({ type: "room", propertyId: pid, change: "desk_request" });
  res.end(JSON.stringify({ id: key }));
}

async function desk(req, res, { propertyId: pid }, body) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!can(auth, "rooms.front_office") || !canReach(auth, pid)) throw new HttpError(403, "forbidden");
  const source = " FROM desk_requests d JOIN room_stays s ON d.stay_id=s.id JOIN rooms r ON s.room_id=r.id WHERE d.property_id=?";
  if (req.method === "GET") {
    const rows = await db.all(
      "SELECT d.id,d.kind,d.detail,d.created_at,d.status,d.admitted_at,r.number,s.status AS stay_status" +
        source +
        " AND d.status IN ('pending','inside') ORDER BY d.created_at",
      [pid],
    );
    return res.end(JSON.stringify({ rows }));
  }
  const status = V.oneOf(body.status, ["handled", "declined", "inside", "left"], { field: "status" });
  const key = V.text(body.id, { field: "request", required: true, max: 100 });
  await db.atomic(async () => {
    const row = await db.get("SELECT d.kind,d.stay_id,s.room_id" + source + " AND d.id=?", [pid, key]);
    if (!row) throw new HttpError(404, "not_found");
    const admission = status === "inside";
    if ((status !== "declined" && (row.kind === "visitor") !== (status !== "handled")) || (admission && body.verified !== true))
      throw new HttpError(400, "invalid_request", "Verify the visitor and host at reception");
    if (admission || status === "handled") {
      await stays.lock(row.room_id);
      if ((await stays.active(row.room_id))?.id !== row.stay_id)
        throw new HttpError(409, "stay_changed", "Stay changed. Refresh before proceeding.");
    }
    const now = new Date().toISOString();
    const result = await db.run(
      "UPDATE desk_requests SET status=?,updated_at=?,updated_by=?" +
        (admission ? ",admitted_at=?,admitted_by=?" : "") +
        " WHERE property_id=? AND id=? AND status=?",
      [status, now, auth.sub, ...(admission ? [now, auth.sub] : []), pid, key, status === "left" ? "inside" : "pending"],
    );
    if (!result.changes) throw new HttpError(409, "changed", "Already processed");
    await repo.audit(auth.sub, "desk." + status, { propertyId: pid, key });
  });
  events.publish({ type: "room", propertyId: pid, change: "desk_request" });
  res.end(JSON.stringify({ ok: true }));
}
module.exports = { submit, desk };
