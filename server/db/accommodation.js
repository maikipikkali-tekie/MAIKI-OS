// The room activity log behind the accommodation reports: every room change is recorded with its state and the
// night's rate at that moment (record), a starting row per room (baseline), and the report over a period
// (occupancy, nights sold, turnover time, revenue per room) built from it.
const db = require("./connection");
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString();
const date = (t) => iso(t + 10800000).slice(0, 10);
const ratio = (a, b) => (b ? Math.round((a / b) * 100) / 100 : null);
const sum = (rows, key) => rows.reduce((n, r) => n + Number(r[key] || 0), 0);

async function baseline() {
  await db.run(
    `INSERT INTO room_activity(property_id,room_id,revision,status,action,at,rate_kes)
    SELECT r.property_id,r.id,r.revision,r.status,'baseline',?,t.nightly_rate_kes
    FROM rooms r LEFT JOIN room_types t ON r.room_type_id=t.id WHERE NOT EXISTS
    (SELECT 1 FROM room_activity a WHERE a.room_id=r.id) ON CONFLICT DO NOTHING`,
    [iso(Date.now())],
  );
}
async function record(roomId, action, actor, at = iso(Date.now()), minutes = null) {
  await db.run(
    `INSERT INTO room_activity(property_id,room_id,revision,status,action,actor,at,rate_kes,turnover_minutes)
    SELECT r.property_id,r.id,r.revision,r.status,?,?,?,t.nightly_rate_kes,?
    FROM rooms r LEFT JOIN room_types t ON r.room_type_id=t.id WHERE r.id=?`,
    [action, actor, at, minutes, roomId],
  );
}

async function report(pid, range, finance) {
  const now = Date.now(),
    start = iso(range.start),
    end = iso(range.end);
  // One carry-in state per unit (its last change before the period: one index step per unit, however long the
  // history) plus all changes during the requested period.
  const changes = await db.all(
    `SELECT a.*,r.shared_room,r.number,u.name AS staff FROM rooms r
    JOIN room_activity a ON a.room_id=r.id AND a.revision=(
      SELECT b.revision FROM room_activity b WHERE b.room_id=r.id AND b.at<? ORDER BY b.revision DESC LIMIT 1)
    LEFT JOIN users u ON u.id=a.actor
    WHERE r.property_id=? AND a.property_id=?
    UNION ALL
    SELECT a.*,r.shared_room,r.number,u.name AS staff FROM room_activity a
    JOIN rooms r ON r.id=a.room_id LEFT JOIN users u ON u.id=a.actor
    WHERE a.property_id=? AND a.at>=? AND a.at<?
    ORDER BY at,revision`,
    [start, pid, pid, pid, start, end],
  );
  const daily = [],
    units = new Map(),
    workers = new Map(),
    turns = [];
  let index = 0;
  for (let t = range.start; t < range.end; t += DAY) {
    const cutoff = Math.min(now + 1, t + DAY);
    while (index < changes.length && Date.parse(changes[index].at) < cutoff) {
      const row = changes[index++];
      units.set(row.room_id, row);
      if (Date.parse(row.at) < range.start) continue;
      if (row.turnover_minutes != null) turns.push(Number(row.turnover_minutes));
      if (["mark_clean", "submit_clean", "service_done"].includes(row.action)) {
        const w = workers.get(row.actor) || { name: row.staff || "Former staff", cleans: 0, services: 0 };
        if (row.action === "service_done") w.services++;
        else w.cleans++;
        workers.set(row.actor, w);
      }
    }
    const occupied = new Set(),
      available = new Set();
    let beds = 0,
      usedBeds = 0,
      blocked = 0,
      capacity = 0,
      whole = 0,
      missingRates = 0;
    const covered = t <= now && units.size > 0;
    if (covered)
      for (const r of units.values()) {
        if (r.status === "maintenance") {
          blocked++;
          if (r.rate_kes == null) missingRates++;
          else capacity += Number(r.rate_kes);
          continue;
        }
        const physical = r.shared_room || r.number;
        available.add(physical);
        if (r.shared_room) beds++;
        else whole++;
        if (r.status === "occupied") {
          occupied.add(physical);
          if (r.shared_room) usedBeds++;
        }
      }
    daily.push({
      date: date(t),
      arrivals: 0,
      departures: 0,
      rooms: covered ? available.size : null,
      occupied: covered ? occupied.size : null,
      beds: covered ? beds : null,
      usedBeds: covered ? usedBeds : null,
      whole: covered ? whole : null,
      blocked: covered ? blocked : null,
      ...(finance ? { capacity: covered && !missingRates ? capacity : null, charges: 0 } : {}),
    });
  }
  const byDay = new Map(daily.map((d) => [d.date, d]));
  const stays = await db.all(
    `SELECT s.checked_in_at,s.checked_out_at,t.name AS term FROM room_stays s
    LEFT JOIN academic_terms t ON t.id=s.term_id WHERE s.property_id=? AND
    ((s.checked_in_at>=? AND s.checked_in_at<?) OR (s.checked_out_at>=? AND s.checked_out_at<?))`,
    [pid, start, end, start, end],
  );
  const terms = new Map();
  let duration = 0,
    completed = 0;
  for (const stay of stays) {
    const a = Date.parse(stay.checked_in_at),
      b = Date.parse(stay.checked_out_at);
    const arrival = Number.isFinite(a) && byDay.get(date(a)),
      departure = Number.isFinite(b) && byDay.get(date(b));
    if (arrival) arrival.arrivals++;
    if (departure) {
      departure.departures++;
      if (Number.isFinite(a) && b >= a) {
        duration += (Date.parse(date(b)) - Date.parse(date(a))) / DAY;
        completed++;
      }
    }
    if (stay.term) {
      const item = terms.get(stay.term) || { name: stay.term, arrivals: 0, departures: 0 };
      if (arrival) item.arrivals++;
      if (departure) item.departures++;
      terms.set(stay.term, item);
    }
  }
  let money = null;
  if (finance) {
    const bound = (v) => (db.driver === "sqlite" ? v.slice(0, 19).replace("T", " ") : v);
    const invoices = await db.all(
      `SELECT i.created_at,i.amount,r.shared_room FROM invoices i JOIN rooms r ON r.id=i.room_id
      WHERE i.property_id=? AND i.stay_id IS NOT NULL AND i.category='room_charge' AND i.status<>'void'
      AND i.created_at>=? AND i.created_at<?`,
      [pid, bound(start), bound(end)],
    );
    let bedCharges = 0,
      wholeCharges = 0;
    for (const i of invoices) {
      const key = date(Date.parse(i.created_at.includes("T") ? i.created_at : i.created_at.replace(" ", "T") + "Z"));
      const d = byDay.get(key);
      if (!d) continue;
      d.charges += Number(i.amount);
      if (d.rooms === null) continue;
      if (i.shared_room) bedCharges += Number(i.amount);
      else wholeCharges += Number(i.amount);
    }
    const due = await db.get(
      "SELECT SUM(amount-received) AS amount FROM invoices WHERE property_id=? AND stay_id IS NOT NULL AND status IN ('pending','failed')",
      [pid],
    );
    const repairs = await db.all(
      `SELECT r.number,SUM(m.cost_kes) AS amount,COUNT(*) AS jobs FROM maintenance_requests m
      JOIN rooms r ON r.id=m.room_id WHERE m.property_id=? AND m.cost_at>=? AND m.cost_at<? GROUP BY r.number ORDER BY SUM(m.cost_kes) DESC`,
      [pid, start, end],
    );
    money = {
      outstanding: Number(due.amount || 0),
      charges: sum(daily, "charges"),
      perBed: ratio(bedCharges, sum(daily, "beds")),
      perWhole: ratio(wholeCharges, sum(daily, "whole")),
      capacity:
        daily.some((d) => d.rooms !== null && d.capacity === null) || !daily.some((d) => d.rooms !== null) ? null : sum(daily, "capacity"),
      repairs,
    };
  }
  return {
    daily,
    covered: daily.filter((d) => d.rooms !== null).length,
    roomPct: ratio(sum(daily, "occupied") * 100, sum(daily, "rooms")),
    bedPct: ratio(sum(daily, "usedBeds") * 100, sum(daily, "beds")),
    avgNights: ratio(duration, completed),
    arrivals: sum(daily, "arrivals"),
    departures: sum(daily, "departures"),
    turns: turns.length,
    minutes: ratio(
      turns.reduce((a, b) => a + b, 0),
      turns.length,
    ),
    workers: [...workers.values()],
    terms: [...terms.values()],
    money,
  };
}
module.exports = { report, record, baseline };
