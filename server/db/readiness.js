// How ready each property's rooms are right now (units, occupied, blocked, cleaning nobody has taken, and rooms not
// ready for a guest arriving within 2 hours), in one query for all properties or one.
const db = require("./connection");

// One row per property. Count each room or bed once even if it has several arrivals.
async function readiness(pid) {
  const until = new Date(Date.now() + 2 * 3600000).toISOString();
  const rows = await db.all(
    `SELECT r.property_id,COUNT(*) AS units,
    SUM(CASE WHEN r.status='occupied' THEN 1 ELSE 0 END) AS occupied,
    SUM(CASE WHEN r.status='maintenance' THEN 1 ELSE 0 END) AS blocked,
    SUM(CASE WHEN r.status='cleaning' AND r.cleaning_assignee IS NULL AND r.cleaning_started_by IS NULL AND r.inspection_pending=0 THEN 1 ELSE 0 END) AS unassigned,
    SUM(CASE WHEN r.status<>'vacant' AND EXISTS (
      SELECT 1 FROM room_stays s WHERE s.room_id=r.id AND s.property_id=r.property_id AND s.status IN ('confirmed','waiting') AND s.arrival_at<=?
    ) THEN 1 ELSE 0 END) AS urgent
    FROM rooms r ${pid ? "WHERE r.property_id=?" : ""} GROUP BY r.property_id`,
    pid ? [until, pid] : [until],
  );
  const index = new Map(
    rows.map((r) => [
      r.property_id,
      {
        units: Number(r.units),
        occupied: Number(r.occupied),
        blocked: Number(r.blocked),
        unassigned: Number(r.unassigned),
        urgent: Number(r.urgent),
      },
    ]),
  );
  return (propertyId) => index.get(propertyId) || { units: 0, occupied: 0, blocked: 0, unassigned: 0, urgent: 0 };
}
module.exports = { readiness };
