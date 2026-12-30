// The property overview: the rooms board in numbers (occupied, cleaning, blocked, arriving soon) and the other
// modules' headline figures, for the portal's first page. Read-only.
const db = require("../db/connection");
const { requireAuth } = require("../lib/auth");
const { can } = require("../lib/permissions");
const { canReach } = require("../lib/scope");
const { HttpError } = require("../lib/errors");
const sup = require("../db/support");
const gateway = require("../lib/roomGateway");
const { roomState } = require("../db/property");

async function rooms(pid) {
  const start = Math.floor((Date.now() + 10800000) / 86400000) * 86400000 - 10800000;
  const summary = await db.all(
    `SELECT state AS status,COUNT(*) AS n FROM (
    SELECT CASE WHEN status='vacant' AND arrival_at IS NOT NULL THEN 'booked' ELSE status END AS state
    FROM rooms WHERE property_id=?) AS inventory GROUP BY state`,
    [pid],
  );
  const arrivals = await db.all(
    `SELECT s.id,s.arrival_at AS expected,r.number,r.status,r.arrival_at,t.name AS type_name,COUNT(*) OVER () AS n
    FROM room_stays s JOIN rooms r ON r.id=s.room_id LEFT JOIN room_types t ON r.room_type_id=t.id
    WHERE s.property_id=? AND s.status IN ('confirmed','waiting') AND s.arrival_at>=? AND s.arrival_at<?
    ORDER BY s.arrival_at,r.number LIMIT 6`,
    [pid, new Date(start).toISOString(), new Date(start + 86400000).toISOString()],
  );
  const real = gateway.configured(pid) || process.env.NODE_ENV === "production" || process.env.MAIKI_SEED === "clean";
  const signals = gateway.issues(pid);
  const issues = await db.all(
    `SELECT r.id,r.number,r.shared_room,r.status,r.arrival_at,COUNT(*) AS n
    FROM room_devices d JOIN rooms r ON d.room_id=r.id WHERE r.property_id=? AND d.status<>'online'
    ${real ? "AND d.kind='tv' AND d.detail LIKE 'Maiki TV%'" : ""}
    GROUP BY r.id,r.number,r.shared_room,r.status,r.arrival_at ORDER BY r.number LIMIT 5`,
    [pid],
  );
  const deviceRooms = issues
    .filter((r) => !gateway.mappedTv(pid, r.shared_room || r.number))
    .map((r) => ({ id: r.id, number: r.number, state: roomState(r), deviceIssues: Number(r.n) }));
  if (signals.size) {
    const keys = [...signals.keys()].slice(0, 5);
    const mapped = await db.all(
      "SELECT id,number,shared_room,status,arrival_at FROM rooms WHERE property_id=? AND COALESCE(shared_room,number) IN (" +
        keys.map(() => "?").join(",") +
        ") ORDER BY number",
      [pid, ...keys],
    );
    for (const r of mapped) {
      const key = r.shared_room || r.number;
      if (!signals.has(key)) continue;
      const found = deviceRooms.find((x) => x.id === r.id);
      if (found) found.deviceIssues += signals.get(key);
      else deviceRooms.push({ id: r.id, number: r.number, state: roomState(r), deviceIssues: signals.get(key) });
      signals.delete(key);
    }
  }
  const readiness = (await require("../db/readiness").readiness(pid))(pid);
  return {
    readiness,
    total: summary.reduce((n, r) => n + Number(r.n), 0),
    summary: summary.map((r) => ({ status: r.status, count: Number(r.n) })),
    arrivalCount: Number(arrivals[0]?.n || 0),
    arrivals: arrivals.map((r) => ({ id: r.id, number: r.number, state: roomState(r), arrivalAt: r.expected, typeName: r.type_name })),
    deviceRooms: deviceRooms.slice(0, 5),
  };
}
async function overview(req, res, { propertyId: pid }) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (auth.role === "guest" || !canReach(auth, pid)) throw new HttpError(403, "forbidden");
  const board = can(auth, "rooms.view") ? await rooms(pid) : null;
  let tickets = null;
  if (!new URL(req.url, "http://local").searchParams.has("skipTickets")) {
    const memberships = await sup.membershipsOf(auth.sub);
    const rows = (await sup.openRows({ propertyId: pid })).filter((t) => sup.accessFor(auth, t, memberships).view);
    const stats = sup.countOpen(rows);
    const list = sup
      .sortByUrgency(rows.filter((t) => ["at_risk", "breached"].includes(sup.slaState(t))))
      .slice(0, 5)
      .map((t) => ({ id: t.id, title: t.title, number: t.number, roomNumber: t.room_id?.split("_").pop(), sla: sup.slaState(t) }));
    tickets = { stats, list };
  }
  res.end(JSON.stringify({ board, tickets }));
}
module.exports = { overview };
