// Reports: how the property is doing over a date range. Tickets raised and fixed per day, the share fixed within
// the deadline, time to fix by kind of problem, rooms with repeat problems, each technician's jobs, guest
// ratings and internet uptime. The super admin can also compare every property side by side.
//
// GET /v1/reports?propertyId=<id>|all&from=YYYY-MM-DD&to=YYYY-MM-DD   (Nairobi dates, both inclusive; default: last 30 days)
// Permission "reports.view" (managers by default; admins always). Every query runs under row-level security,
// so a property's figures never include another property's rows.
const db = require("../db/connection");
const repo = require("../db/repository");
const scope = require("../lib/scope");
const perms = require("../lib/permissions");
const { requireAuth } = require("../lib/auth");
const { HttpError } = require("../lib/errors");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const DAY = 86400000;
const EAT = 3 * 3600000; // Nairobi is UTC+3 all year
const OPEN = ["new", "assigned", "in_progress", "pending_customer"];
const ms = (v) => new Date(v).getTime();
const nairobiDate = (t) => new Date(t + EAT).toISOString().slice(0, 10);
const startOfNairobiDay = (ymd) => Date.parse(`${ymd}T00:00:00Z`) - EAT;

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
}
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);

function range(q) {
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  const today = nairobiDate(Date.now());
  const to = q.get("to") || today;
  if (!ymd.test(to) || !Number.isFinite(Date.parse(to)) || new Date(to).toISOString().slice(0,10)!==to)
    throw new HttpError(400,"invalid_request","Invalid end date");
  const from = q.get("from") || nairobiDate(startOfNairobiDay(to) - 29 * DAY);
  if (!ymd.test(from) || !ymd.test(to) || isNaN(Date.parse(from)) || isNaN(Date.parse(to))) throw new HttpError(400, "invalid_request", "from and to must be dates (YYYY-MM-DD)");
  if(new Date(from).toISOString().slice(0,10)!==from)throw new HttpError(400,"invalid_request","Invalid start date");
  const a = startOfNairobiDay(from), b = startOfNairobiDay(to) + DAY;
  if (b <= a) throw new HttpError(400, "invalid_request", "from must be on or before to");
  if (b - a > 366 * DAY) throw new HttpError(400, "invalid_request", "a report covers at most a year");
  return { from, to, start: a, end: b, days: Math.round((b - a) / DAY) };
}

/** Readings are stored as "YYYY-MM-DD HH:MM:SS" (UTC) by SQLite and as timestamps by Postgres; this bound suits both. */
const readingBound = (t) => new Date(t).toISOString().replace("T", " ").slice(0, 19);

async function figures(pid, r) {
  const A = new Date(r.start).toISOString(), B = new Date(r.end).toISOString();
  const raised = await db.all("SELECT id, room_id, category, priority, created_at, guest_ref FROM tickets WHERE property_id = ? AND created_at >= ? AND created_at < ?", [pid, A, B]);
  const fixed = await db.all("SELECT id, category, created_at, resolved_at, resolve_due, assignee_id FROM tickets WHERE property_id = ? AND resolved_at IS NOT NULL AND resolved_at >= ? AND resolved_at < ?", [pid, A, B]);
  const rated = await db.all("SELECT guest_rating FROM tickets WHERE property_id = ? AND guest_rating IS NOT NULL AND rated_at >= ? AND rated_at < ?", [pid, A, B]);
  const openNow = await db.get(`SELECT COUNT(*) AS n FROM tickets WHERE property_id = ? AND status IN (${OPEN.map(() => "?").join(",")})`, [pid, ...OPEN]);

  // per day (Nairobi dates)
  const byDay = new Map();
  for (let t = r.start; t < r.end; t += DAY) byDay.set(nairobiDate(t), { date: nairobiDate(t), raised: 0, resolved: 0 });
  for (const t of raised) { const d = byDay.get(nairobiDate(ms(t.created_at))); if (d) d.raised++; }
  for (const t of fixed) { const d = byDay.get(nairobiDate(ms(t.resolved_at))); if (d) d.resolved++; }

  const fixMin = (t) => Math.max(0, Math.round((ms(t.resolved_at) - ms(t.created_at)) / 60000));
  const onTime = fixed.filter((t) => ms(t.resolved_at) <= ms(t.resolve_due)).length;

  const cats = new Map();
  for (const t of fixed) { if (!cats.has(t.category)) cats.set(t.category, []); cats.get(t.category).push(fixMin(t)); }
  const byCategory = [...cats].map(([category, xs]) => ({ category, resolved: xs.length, medianFixMinutes: median(xs) })).sort((a, b) => b.medianFixMinutes - a.medianFixMinutes);

  const rooms = new Map();
  for (const t of raised) if (t.room_id) { const x = rooms.get(t.room_id) || { roomNumber: String(t.room_id).split("_").pop(), tickets: 0, categories: new Set() }; x.tickets++; x.categories.add(t.category); rooms.set(t.room_id, x); }
  const repeatRooms = [...rooms.values()].filter((x) => x.tickets >= 2).sort((a, b) => b.tickets - a.tickets || a.roomNumber.localeCompare(b.roomNumber)).slice(0, 10)
    .map((x) => ({ roomNumber: x.roomNumber, tickets: x.tickets, categories: [...x.categories] }));

  const techs = new Map();
  for (const t of fixed) if (t.assignee_id) { if (!techs.has(t.assignee_id)) techs.set(t.assignee_id, []); techs.get(t.assignee_id).push(fixMin(t)); }
  const people = techs.size ? await db.all(`SELECT id, name, role FROM users WHERE id IN (${[...techs.keys()].map(() => "?").join(",")})`, [...techs.keys()]) : [];
  const nameOf = new Map(people.map((u) => [u.id, u]));
  const technicians = [...techs].map(([id, xs]) => ({ name: (nameOf.get(id) || {}).name || "Former staff", role: (nameOf.get(id) || {}).role || null, jobs: xs.length, medianFixMinutes: median(xs) }))
    .sort((a, b) => b.jobs - a.jobs || a.name.localeCompare(b.name));

  const dist = [1, 2, 3, 4, 5].map((s) => ({ stars: s, count: rated.filter((x) => Number(x.guest_rating) === s).length }));
  const guestRating = { count: rated.length, average: rated.length ? Math.round((rated.reduce((n, x) => n + Number(x.guest_rating), 0) / rated.length) * 10) / 10 : null, distribution: dist };

  const links = await db.all("SELECT id, provider, label FROM isp_links WHERE property_id = ?", [pid]);
  let wifi = { uptimePct: null, links: [] };
  if (links.length) {
    const counts = await db.all(`SELECT isp_link_id, status, COUNT(*) AS n FROM isp_readings WHERE isp_link_id IN (${links.map(() => "?").join(",")}) AND timestamp >= ? AND timestamp < ? GROUP BY isp_link_id, status`,
      [...links.map((l) => l.id), readingBound(r.start), readingBound(r.end)]);
    let up = 0, all = 0;
    const per = links.map((l) => {
      const rows = counts.filter((c) => c.isp_link_id === l.id);
      const total = rows.reduce((n, c) => n + Number(c.n), 0), down = rows.filter((c) => c.status === "down").reduce((n, c) => n + Number(c.n), 0);
      up += total - down; all += total;
      return { provider: l.provider, label: l.label, readings: total, uptimePct: pct(total - down, total) };
    });
    wifi = { uptimePct: pct(up, all), links: per };
  }

  return {
    totals: { raised: raised.length, resolved: fixed.length, onTimePct: pct(onTime, fixed.length), medianFixMinutes: median(fixed.map(fixMin)), openNow: Number(openNow.n), fromGuests: raised.filter((t) => t.guest_ref).length },
    daily: [...byDay.values()], byCategory, repeatRooms, technicians, guestRating, wifi,
  };
}

// GET /v1/reports
async function report(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest" || !perms.can(auth, "reports.view")) throw new HttpError(403, "forbidden", "your role cannot see reports");
  const q = new URL(req.url, "http://x").searchParams;
  const r = range(q);
  const pid = q.get("propertyId") || auth.propertyId;
  const period = { from: r.from, to: r.to, days: r.days };

  if (pid === "all") {
    // Side by side: the super admin only (it spans every property).
    if (!(auth.role === "admin" && !auth.propertyId)) throw new HttpError(403, "forbidden", "only the super admin compares properties");
    const props = await db.all("SELECT id, name FROM properties ORDER BY name");
    const readiness=await require("../db/readiness").readiness();
    const rows = [];
    for (const p of props) {
      const f = await figures(p.id, r);
      const e = perms.can(auth, "energy.view") ? await require("./energy").reportFor(p.id, r.from, r.to) : null;
      rows.push({ propertyId: p.id, name: p.name, readiness:readiness(p.id), ...f.totals, averageRating: f.guestRating.average, ratings: f.guestRating.count, wifiUptimePct: f.wifi.uptimePct,
        energy: e && { solarKwh: e.total.solarKwh, loadKwh: e.total.loadKwh, renewablePct: e.total.renewablePct, savingsKes: e.total.savingsKes, co2KgAvoided: e.total.co2KgAvoided, outageMinutes: e.total.outageMinutes } });
    }
    return json(res, 200, { period, compare: rows });
  }
  if (!pid || !scope.canReach(auth, pid)) throw new HttpError(404, "not_found");
  const p = await repo.getProperty(pid);
  if (!p) throw new HttpError(404, "not_found");
  // Energy is included for people who may see it (managers, admins) at properties that have it set up.
  const energy = perms.can(auth, "energy.view") ? await require("./energy").reportFor(pid, r.from, r.to) : null;
  const accommodation=perms.can(auth,"rooms.view")?await require("../db/accommodation").report(pid,r,perms.can(auth,"payments.view")):null;
  json(res, 200, { period, property: { id: p.id, name: p.name }, ...(await figures(pid, r)), energy,accommodation });
}

module.exports = { report, _median: median };
