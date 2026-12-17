// Rooms and facilities: what a room is (type, size, beds, amenities), what is
// installed in it (TV, Wi-Fi access point, smart lock and their health), and
// what the property offers (restaurant, pool, gym, parking...) with opening
// hours and live status.
const db = require("./connection");
const repo = require("./repository");
const { HttpError } = require("../lib/errors");

const AMENITIES = {
  wifi: "Wi-Fi", tv: "Smart TV", hot_water: "Hot water", kettle: "Kettle", work_desk: "Work desk", smart_lock: "Smart lock", safe: "In-room safe",
  minibar: "Minibar", iron: "Iron", balcony: "Balcony", bathtub: "Bathtub", coffee_machine: "Coffee machine", sofa_bed: "Sofa bed", ceiling_fan: "Ceiling fan",
};
const FACILITY_STATUSES = ["open", "limited", "closed", "maintenance"];
const FACILITY_KINDS = ["reception", "restaurant", "pool", "gym", "parking", "laundry", "conference", "generator", "solar", "other"];
const PRICE_UNITS = ["per_visit", "per_person", "per_hour", "per_day", "per_night", "per_kg", "per_item"];
const TZ_OFFSET_MIN = 180; // East Africa Time, no daylight saving

const TYPES = [
  ["rt_standard", "Standard Studio", "Bright studio with a queen bed, work desk and a kettle for tea.", "1 queen bed", 2, 24, 6500, ["wifi", "tv", "hot_water", "kettle", "work_desk", "smart_lock", "safe", "ceiling_fan"]],
  ["rt_deluxe", "Deluxe Room", "Larger room with a king bed, sofa bed and minibar. Good for small families.", "1 king bed + sofa bed", 3, 32, 8500, ["wifi", "tv", "hot_water", "kettle", "work_desk", "smart_lock", "safe", "minibar", "iron", "sofa_bed"]],
  ["rt_exec", "Executive Suite", "Top-floor suite with a balcony, bathtub and coffee machine.", "1 king bed + sofa bed", 4, 45, 12000, ["wifi", "tv", "hot_water", "kettle", "work_desk", "smart_lock", "safe", "minibar", "iron", "sofa_bed", "balcony", "bathtub", "coffee_machine"]],
];
const FACILITIES = [
  ["fac_reception", "Reception", "reception", "Ground floor", "00:00", "24:00", null, "open", "24-hour front desk, luggage storage and airport transfers.", 1],
  ["fac_restaurant", "Jacaranda Café", "restaurant", "Ground floor, garden side", "06:30", "22:00", 40, "open", "Breakfast 06:30 to 10:30. Order to your room from the app.", 1],
  ["fac_pool", "Rooftop Pool", "pool", "Roof terrace", "07:00", "20:00", 20, "open", "Towels at the poolside. No glass containers.", 1],
  ["fac_gym", "Fitness Room", "gym", "First floor", "05:30", "22:00", 12, "limited", "Treadmill 2 is out of service.", 1],
  ["fac_laundry", "Laundry", "laundry", "Basement", "07:00", "19:00", 6, "open", "Self-service machines. Wash and fold at reception.", 1],
  ["fac_parking", "Basement Parking", "parking", "Basement", "00:00", "24:00", 40, "open", "40 bays, CCTV covered. Show your room number at the gate.", 1],
  ["fac_conference", "Mara Meeting Room", "conference", "First floor", "08:00", "18:00", 25, "open", "Projector, whiteboard and Wi-Fi. Book at reception.", 1],
  ["fac_generator", "Generator Room", "generator", "Basement, plant room", "00:00", "24:00", null, "open", "Standby. Starts automatically when battery drops below 20%.", 0],
  ["fac_solar", "Rooftop Solar Array", "solar", "Roof", "00:00", "24:00", null, "open", "Hybrid inverter and battery bank.", 0],
];

async function seedPropertyDetailsIfEmpty(propertyId) {
  const have = await db.get("SELECT COUNT(*) AS c FROM room_types WHERE property_id = ?", [propertyId]);
  if (Number(have.c) > 0) return false;
  const t0 = new Date().toISOString();
  for (const [tid, name, desc, beds, guests, sqm, rate, amen] of TYPES) {
    await db.run("INSERT INTO room_types (id, property_id, name, description, beds, max_guests, size_sqm, nightly_rate_kes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [tid, propertyId, name, desc, beds, guests, sqm, rate]);
    for (const code of amen) await db.run("INSERT INTO room_type_amenities (room_type_id, code) VALUES (?, ?)", [tid, code]);
  }
  const rooms = await repo.listRooms(propertyId);
  for (const r of rooms) {
    const type = r.floor <= 2 ? TYPES[0] : r.floor === 3 ? TYPES[1] : TYPES[2];
    await db.run("UPDATE rooms SET room_type_id = ? WHERE id = ?", [type[0], r.id]);
    for (const code of type[7]) await db.run("INSERT INTO room_amenities (room_id, code) VALUES (?, ?)", [r.id, code]);
    const idx = Number(r.number.slice(1)); // 1..10 within the floor
    const tvDown = r.number === "203", lockLow = r.number === "305";
    await db.run("INSERT INTO room_devices (id, room_id, kind, label, status, detail, updated_at) VALUES (?, ?, 'tv', 'Smart TV', ?, ?, ?)",
      [`dev_${r.number}_tv`, r.id, tvDown ? "offline" : "online", `VLAN 30 · AP port ${idx + 4}`, t0]);
    await db.run("INSERT INTO room_devices (id, room_id, kind, label, status, detail, updated_at) VALUES (?, ?, 'wifi_ap', 'Wi-Fi access point', 'online', ?, ?)",
      [`dev_${r.number}_ap`, r.id, `Floor ${r.floor} · signal strong`, t0]);
    await db.run("INSERT INTO room_devices (id, room_id, kind, label, status, detail, updated_at) VALUES (?, ?, 'smart_lock', 'Smart lock', ?, ?, ?)",
      [`dev_${r.number}_lock`, r.id, lockLow ? "low_battery" : "online", lockLow ? "Battery 12%" : "Battery 86%", t0]);
  }
  for (const f of FACILITIES)
    await db.run("INSERT INTO facilities (id, property_id, name, kind, location, opens, closes, capacity, status, note, guest_facing) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [f[0], propertyId, f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8], f[9]]);
  console.log("[db] seeded room types, amenities, devices and facilities");
  return true;
}

// ---- room detail
async function roomDetail(propertyId, number) {
  const room = await repo.getRoom(`room_${propertyId}_${number}`);
  if (!room) return null;
  const type = room.room_type_id ? await db.get("SELECT * FROM room_types WHERE id = ?", [room.room_type_id]) : null;
  const amenities = (await db.all("SELECT code FROM room_amenities WHERE room_id = ? ORDER BY code", [room.id])).map((a) => ({ code: a.code, label: AMENITIES[a.code] }));
  const devices = (await db.all("SELECT * FROM room_devices WHERE room_id = ? ORDER BY kind", [room.id])).map((d) => ({ kind: d.kind, label: d.label, status: d.status, detail: d.detail, updatedAt: new Date(d.updated_at).toISOString() }));
  return { room, type, amenities, devices };
}
function shapeType(t, withRate) {
  if (!t) return null;
  const o = { name: t.name, description: t.description, beds: t.beds, maxGuests: t.max_guests, sizeSqm: t.size_sqm };
  if (withRate) o.nightlyRateKes = t.nightly_rate_kes;
  return o;
}

// ---- room states and front-desk / housekeeping actions
// "booked" is not stored as a status: it is a vacant room with an expected arrival (rooms.arrival_at).
const ROOM_STATES = ["occupied", "booked", "vacant", "cleaning", "maintenance"];
const OPEN_TICKET_STATUSES = ["new", "assigned", "in_progress", "pending_customer"];
const isoOrNull = (v) => (v ? new Date(v).toISOString() : null);

function roomState(r) {
  return r.status === "vacant" && r.arrival_at ? "booked" : r.status;
}

/** Staff view of one room row: the raw columns plus display state, timings and cleaning progress. */
function shapeRoom(r, extra = {}) {
  return {
    ...r,
    state: roomState(r),
    arrivalAt: isoOrNull(r.arrival_at),
    statusChangedAt: isoOrNull(r.status_changed_at),
    cleaningStartedAt: isoOrNull(r.cleaning_started_at),
    lastCleanedAt: isoOrNull(r.last_cleaned_at),
    ...extra,
  };
}

/** Everything the Rooms board needs in three queries: rooms + type, open tickets per room, device problems per room. */
async function roomBoard(propertyId) {
  const rows = await db.all(
    `SELECT r.*, t.name AS type_name, cs.name AS cleaning_by_name, lc.name AS cleaned_by_name
       FROM rooms r LEFT JOIN room_types t ON t.id = r.room_type_id
       LEFT JOIN users cs ON cs.id = r.cleaning_started_by LEFT JOIN users lc ON lc.id = r.last_cleaned_by
      WHERE r.property_id = ? ORDER BY r.number ASC`, [propertyId]);
  const tickets = await db.all(
    `SELECT room_id, COUNT(*) AS c FROM tickets
      WHERE property_id = ? AND room_id IS NOT NULL AND status IN (${OPEN_TICKET_STATUSES.map(() => "?").join(", ")})
      GROUP BY room_id`, [propertyId, ...OPEN_TICKET_STATUSES]);
  const devices = await db.all(
    `SELECT d.room_id, COUNT(*) AS c FROM room_devices d JOIN rooms r ON r.id = d.room_id
      WHERE r.property_id = ? AND d.status <> 'online' GROUP BY d.room_id`, [propertyId]);
  const ticketsBy = Object.fromEntries(tickets.map((x) => [x.room_id, Number(x.c)]));
  const devicesBy = Object.fromEntries(devices.map((x) => [x.room_id, Number(x.c)]));
  const rooms = rows.map(({ type_name, cleaning_by_name, cleaned_by_name, ...r }) => shapeRoom(r, {
    typeName: type_name || null, openTickets: ticketsBy[r.id] || 0, deviceIssues: devicesBy[r.id] || 0,
    cleaningBy: r.cleaning_started_at ? cleaning_by_name || null : null, lastCleanedBy: cleaned_by_name || null,
  }));
  const summary = ROOM_STATES.map((s) => ({ status: s, count: rooms.filter((r) => r.state === s).length }));
  return { rooms, summary };
}

/** What each action needs and does. `from` lists stored statuses (a booked room is stored as vacant). */
const ROOM_ACTIONS = {
  book:              { from: ["vacant", "cleaning"],     to: null,          perm: "rooms.front_office", label: "book" },
  cancel_booking:    { from: null,                       to: null,          perm: "rooms.front_office", label: "cancel the booking for" },
  check_in:          { from: ["vacant"],                 to: "occupied",    perm: "rooms.front_office", label: "check in to" },
  check_out:         { from: ["occupied"],               to: "cleaning",    perm: "rooms.front_office", label: "check out of" },
  // housekeeping: start a clean, finish it (ready for a guest), flag an empty room that needs one, service an occupied room
  start_cleaning:    { from: ["cleaning"],               to: null,          perm: "rooms.mark_clean",   label: "start cleaning" },
  mark_clean:        { from: ["cleaning"],               to: "vacant",      perm: "rooms.mark_clean",   label: "mark clean" },
  needs_cleaning:    { from: ["vacant"],                 to: "cleaning",    perm: "rooms.mark_clean",   label: "send for cleaning" },
  service_done:      { from: ["occupied"],               to: null,          perm: "rooms.mark_clean",   label: "record a service of" },
  start_maintenance: { from: ["vacant", "cleaning"],     to: "maintenance", perm: "rooms.maintenance",  label: "put under maintenance" },
  end_maintenance:   { from: ["maintenance"],            to: "cleaning",    perm: "rooms.maintenance",  label: "end maintenance on" },
};
const STATE_WORDS = { occupied: "occupied", booked: "booked", vacant: "empty", cleaning: "being cleaned", maintenance: "under maintenance" };

/**
 * Apply one room action for `actor` ({ sub, role }). Throws HttpError on a bad request, a role that may not
 * do it, or a move that does not fit the room's current state. Every change is audited.
 */
async function applyRoomAction({ propertyId, number, action, arrivalAt, actor, onChanged }) {
  const rule = ROOM_ACTIONS[action];
  if (!rule) throw new HttpError(400, "invalid_request", `action must be one of: ${Object.keys(ROOM_ACTIONS).join(", ")}`);
  if (!require("../lib/permissions").can(actor, rule.perm)) throw new HttpError(403, "forbidden", `role '${actor.role}' cannot ${rule.label} a room`);
  const roomId = `room_${propertyId}_${number}`;
  const room = await repo.getRoom(roomId);
  if (!room || room.property_id !== propertyId) throw new HttpError(404, "not_found");

  const state = roomState(room);
  const refuse = (why) => { throw new HttpError(409, "invalid_transition", `Room ${number} is ${STATE_WORDS[state]}: ${why}`); };
  if (rule.from && !rule.from.includes(room.status)) refuse(`you cannot ${rule.label} it now`);
  if (action === "cancel_booking" && !room.arrival_at) refuse("there is no booking to cancel");

  const now = new Date().toISOString();
  const sets = [], vals = [];
  let arrival;
  if (action === "book") {
    const t = typeof arrivalAt === "string" ? new Date(arrivalAt) : null;
    if (!t || isNaN(t)) throw new HttpError(400, "invalid_request", "arrivalAt must be a date and time");
    if (t.getTime() < Date.now() - 60000) throw new HttpError(400, "invalid_request", "the arrival must be in the future");
    if (t.getTime() > Date.now() + 366 * 86400000) throw new HttpError(400, "invalid_request", "the arrival must be within a year");
    arrival = t.toISOString();
    sets.push("arrival_at = ?"); vals.push(arrival);
  }
  if (action === "cancel_booking" || action === "check_in") { sets.push("arrival_at = ?"); vals.push(null); }
  if (rule.to) { sets.push("status = ?", "status_changed_at = ?"); vals.push(rule.to, now); }
  // Cleaning progress: who is on it now, and when it was last cleaned. A status change ends a clean in progress.
  if (action === "start_cleaning") { sets.push("cleaning_started_at = ?", "cleaning_started_by = ?"); vals.push(now, actor.sub); }
  else if (rule.to) { sets.push("cleaning_started_at = ?", "cleaning_started_by = ?"); vals.push(null, null); }
  if (action === "mark_clean" || action === "service_done") { sets.push("last_cleaned_at = ?", "last_cleaned_by = ?"); vals.push(now, actor.sub); }

  // Only apply if nobody changed the room meanwhile (two people tapping at once).
  const r = await db.run(`UPDATE rooms SET ${sets.join(", ")} WHERE id = ? AND status = ?`, [...vals, roomId, room.status]);
  if (r.changes !== 1) throw new HttpError(409, "invalid_transition", `Room ${number} changed just now; refresh and try again`);

  let codesRevoked = 0;
  if (action === "check_out") {
    // The stay is over: the guest's room code stops working.
    codesRevoked = (await db.run("UPDATE room_access_codes SET revoked_at = ? WHERE room_id = ? AND revoked_at IS NULL", [now, roomId])).changes;
  }
  await repo.audit(actor.sub, `room.${action}`, { roomId, from: state, ...(rule.to ? { to: rule.to } : {}), ...(arrival ? { arrivalAt: arrival } : {}), ...(codesRevoked ? { codesRevoked } : {}) });
  const after = await repo.getRoom(roomId);
  require("../lib/events").publish({ type: "room", propertyId, roomNumber: String(number), change: action });
  if (onChanged) onChanged(room, after);
  return shapeRoom(after);
}

// ---- facilities
function minutes(hhmm) { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; }
function isOpenNow(f, at = new Date()) {
  if (!["open", "limited"].includes(f.status)) return false;
  const local = new Date(at.getTime() + TZ_OFFSET_MIN * 60000);
  const now = local.getUTCHours() * 60 + local.getUTCMinutes();
  const o = minutes(f.opens), c = minutes(f.closes);
  return c > o ? now >= o && now < c : now >= o || now < c; // closes after midnight, e.g. 18:00-02:00
}
function shapeFacility(f, at, staff) {
  const o = { id: f.id, name: f.name, kind: f.kind, location: f.location, opens: f.opens, closes: f.closes === "24:00" && f.opens === "00:00" ? "24:00" : f.closes,
    open24h: f.opens === "00:00" && f.closes === "24:00", capacity: f.capacity, status: f.status, note: f.note, openNow: isOpenNow(f, at) };
  o.cleaningNow = !!f.cleaning_started_at; // guests see "being cleaned" too
  o.priceKes = f.price_kes == null ? null : Number(f.price_kes); // null = free / included in the stay
  o.priceUnit = f.price_kes == null ? null : f.price_unit || "per_visit";
  if (staff) {
    o.guestFacing = !!f.guest_facing;
    o.cleaningStartedAt = isoOrNull(f.cleaning_started_at);
    o.cleaningBy = f.cleaning_by_name || null;
    o.lastCleanedAt = isoOrNull(f.last_cleaned_at);
    o.lastCleanedBy = f.cleaned_by_name || null;
  }
  return o;
}
async function listFacilities(propertyId, { staff, at }) {
  const rows = await db.all(
    `SELECT f.*, cs.name AS cleaning_by_name, lc.name AS cleaned_by_name FROM facilities f
       LEFT JOIN users cs ON cs.id = f.cleaning_started_by LEFT JOIN users lc ON lc.id = f.last_cleaned_by
      WHERE f.property_id = ? AND f.removed_at IS NULL ${staff ? "" : "AND f.guest_facing = 1"} ORDER BY f.guest_facing DESC, f.name`, [propertyId]);
  return rows.map((f) => shapeFacility(f, at, staff));
}
/** A facility in use (removed ones answer null). withRemoved: also removed ones (setup page). */
async function getFacility(facilityId, { withRemoved = false } = {}) {
  return db.get(`SELECT * FROM facilities WHERE id = ? ${withRemoved ? "" : "AND removed_at IS NULL"}`, [facilityId]);
}
/** Housekeeping on a facility: "start" (someone is cleaning it now) or "done" (cleaned; records when and by whom). */
async function facilityCleaning(facilityId, step, actorId) {
  const now = new Date().toISOString();
  if (step === "start") await db.run("UPDATE facilities SET cleaning_started_at = ?, cleaning_started_by = ? WHERE id = ?", [now, actorId, facilityId]);
  else await db.run("UPDATE facilities SET cleaning_started_at = NULL, cleaning_started_by = NULL, last_cleaned_at = ?, last_cleaned_by = ? WHERE id = ?", [now, actorId, facilityId]);
  const rows = await db.all(
    `SELECT f.*, cs.name AS cleaning_by_name, lc.name AS cleaned_by_name FROM facilities f
       LEFT JOIN users cs ON cs.id = f.cleaning_started_by LEFT JOIN users lc ON lc.id = f.last_cleaned_by WHERE f.id = ?`, [facilityId]);
  if (rows[0]) require("../lib/events").publish({ type: "facility", propertyId: rows[0].property_id, facilityId, change: step === "start" ? "cleaning_started" : "cleaned" });
  return rows[0];
}
async function setFacilityStatus(facilityId, status, note) {
  await db.run("UPDATE facilities SET status = ?, note = ? WHERE id = ?", [status, note, facilityId]);
  const f = await getFacility(facilityId);
  if (f) require("../lib/events").publish({ type: "facility", propertyId: f.property_id, facilityId, change: "status" });
  return f;
}

module.exports = {
  FACILITY_KINDS, PRICE_UNITS,
  AMENITIES, FACILITY_STATUSES, ROOM_STATES, ROOM_ACTIONS, seedPropertyDetailsIfEmpty, roomDetail, shapeType, roomState, shapeRoom, roomBoard, applyRoomAction,
  listFacilities, getFacility, setFacilityStatus, facilityCleaning, shapeFacility, isOpenNow,
};
