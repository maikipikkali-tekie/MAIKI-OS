// Prices & setup: room rates (per room type), facility prices, and adding, editing, removing and
// restoring facilities. Permission "property.setup": admins always; an admin can give it to managers.
// Every change is audited with what it was before and after; price changes get their own action
// (price.room_rate, price.facility) so they are easy to find in the audit trail.
const crypto = require("crypto");
const scope = require("../lib/scope");
const db = require("../db/connection");
const repo = require("../db/repository");
const pd = require("../db/property");
const { requireAuth } = require("../lib/auth");
const stepup = require("../lib/stepup");
const perms = require("../lib/permissions");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const iso = (v) => (v ? new Date(v).toISOString() : null);
const MAX_PRICE = 10000000; // KES 10 million: well above any real price, stops a slipped key from storing nonsense
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const OPEN_TICKETS = ["new", "assigned", "in_progress", "pending_customer"];

function allowed(req, res, propertyId) {
  const auth = requireAuth(req, res); if (!auth) return null;
  if (!perms.can(auth, "property.setup")) throw new HttpError(403, "forbidden", "your role cannot change prices or set up facilities");
  if (propertyId && !scope.canReach(auth, propertyId)) throw new HttpError(404, "not_found");
  if (req.method === "POST") stepup.requireFresh(auth); // prices and what exists: changes need a fresh proof of identity
  return auth;
}

function int(v, { field, min, max, nullable = false }) {
  if (v === null || v === "") { if (nullable) return null; throw new HttpError(400, "invalid_request", `${field} is required`); }
  const n = typeof v === "string" && /^\s*\d+\s*$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, "invalid_request", `${field} must be a whole number from ${min} to ${max.toLocaleString("en")}`);
  return n;
}
const bool = (v, field) => { if (typeof v !== "boolean") throw new HttpError(400, "invalid_request", `${field} must be true or false`); return v; };

function shapeType(t) {
  return { id: t.id, name: t.name, description: t.description, beds: t.beds, maxGuests: Number(t.max_guests), sizeSqm: Number(t.size_sqm), nightlyRateKes: Number(t.nightly_rate_kes), rooms: Number(t.rooms || 0), roomNumbers: t.room_numbers ? String(t.room_numbers).split(",").sort() : [], amenities: t.amenities || [] };
}
const AMENITY_CODES = Object.keys(pd.AMENITIES);
function amenityList(v) {
  if (!Array.isArray(v) || v.length > AMENITY_CODES.length) throw new HttpError(400, "invalid_request", "amenities must be a list");
  const out = [...new Set(v)];
  for (const c of out) if (!AMENITY_CODES.includes(c)) throw new HttpError(400, "invalid_request", `unknown amenity: ${String(c).slice(0, 30)}`);
  return out.sort();
}
async function setTypeAmenities(typeId, codes) {
  await db.run("DELETE FROM room_type_amenities WHERE room_type_id = ?", [typeId]);
  for (const c of codes) await db.run("INSERT INTO room_type_amenities (room_type_id, code) VALUES (?, ?)", [typeId, c]);
}
async function copyAmenitiesToRoom(roomId, codes) {
  await db.run("DELETE FROM room_amenities WHERE room_id = ?", [roomId]);
  for (const c of codes) await db.run("INSERT INTO room_amenities (room_id, code) VALUES (?, ?)", [roomId, c]);
}
async function typeAmenities(typeId) {
  return (await db.all("SELECT code FROM room_type_amenities WHERE room_type_id = ? ORDER BY code", [typeId])).map((r) => r.code);
}
function shapeSetupFacility(f) {
  return { ...pd.shapeFacility(f, new Date(), true), openTickets: Number(f.open_tickets || 0), removedAt: iso(f.removed_at), removedBy: f.removed_by_name || null };
}

async function loadTypes(propertyId) {
  const types = await db.all("SELECT * FROM room_types WHERE property_id = ? ORDER BY nightly_rate_kes, name", [propertyId]);
  const rooms = await db.all("SELECT room_type_id, number FROM rooms WHERE property_id = ?", [propertyId]);
  const amen = await db.all(`SELECT a.room_type_id, a.code FROM room_type_amenities a JOIN room_types t ON t.id = a.room_type_id WHERE t.property_id = ? ORDER BY a.code`, [propertyId]);
  return types.map((t) => {
    const mine = rooms.filter((r) => r.room_type_id === t.id).map((r) => r.number);
    return shapeType({ ...t, rooms: mine.length, room_numbers: mine.join(","), amenities: amen.filter((a) => a.room_type_id === t.id).map((a) => a.code) });
  });
}
async function loadFacilities(propertyId, facilityId) {
  const rows = await db.all(
    `SELECT f.*, rb.name AS removed_by_name,
            (SELECT COUNT(*) FROM tickets t WHERE t.facility_id = f.id AND t.status IN (${OPEN_TICKETS.map(() => "?").join(",")})) AS open_tickets
       FROM facilities f LEFT JOIN users rb ON rb.id = f.removed_by
      WHERE f.property_id = ? ${facilityId ? "AND f.id = ?" : ""} ORDER BY f.removed_at IS NOT NULL, f.name`,
    [...OPEN_TICKETS, propertyId, ...(facilityId ? [facilityId] : [])]);
  return rows.map(shapeSetupFacility);
}

// GET /v1/properties/:propertyId/setup
async function overview(req, res, params) {
  if (!allowed(req, res, params.propertyId)) return;
  const prop = await repo.getProperty(params.propertyId);
  if (!prop) throw new HttpError(404, "not_found");
  const rooms = await db.all("SELECT id, number, floor, room_type_id FROM rooms WHERE property_id = ?", [params.propertyId]);
  json(res, 200, {
    rooms: rooms.map((r) => ({ id: r.id, number: r.number, roomTypeId: r.room_type_id || null })).sort((a, b) => a.number.localeCompare(b.number, "en", { numeric: true })),
    roomTypes: await loadTypes(params.propertyId), facilities: await loadFacilities(params.propertyId), kinds: pd.FACILITY_KINDS, priceUnits: pd.PRICE_UNITS,
    amenities: Object.entries(pd.AMENITIES).map(([code, label]) => ({ code, label })),
    roomNumbers: rooms.map((r) => r.number).sort(), floors: [...new Set(rooms.map((r) => Number(r.floor)))].sort((a, b) => a - b),
    guestInfo: { wifiName: prop.wifi_name || "", wifiPassword: prop.wifi_password || "" },
  });
}

// POST /v1/room-types/:typeId   { nightlyRateKes?, name?, description?, beds?, maxGuests?, sizeSqm? }
async function updateRoomType(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const t = await db.get("SELECT * FROM room_types WHERE id = ?", [params.typeId]);
  if (!t) throw new HttpError(404, "not_found");
  if (!allowed(req, res, t.property_id)) return;
  const next = { name: t.name, description: t.description, beds: t.beds, max_guests: Number(t.max_guests), size_sqm: Number(t.size_sqm), nightly_rate_kes: Number(t.nightly_rate_kes) };
  if (body.name !== undefined) next.name = V.text(body.name, { field: "name", min: 2, max: 60, required: true });
  if (body.description !== undefined) next.description = V.text(body.description, { field: "description", max: 300 }) || "";
  if (body.beds !== undefined) next.beds = V.text(body.beds, { field: "beds", min: 2, max: 60, required: true });
  if (body.maxGuests !== undefined) next.max_guests = int(body.maxGuests, { field: "maxGuests", min: 1, max: 12 });
  if (body.sizeSqm !== undefined) next.size_sqm = int(body.sizeSqm, { field: "sizeSqm", min: 1, max: 2000 });
  if (body.nightlyRateKes !== undefined) next.nightly_rate_kes = int(body.nightlyRateKes, { field: "nightlyRateKes", min: 0, max: MAX_PRICE });
  if (next.name !== t.name && (await db.get("SELECT 1 AS x FROM room_types WHERE property_id = ? AND name = ? AND id <> ?", [t.property_id, next.name, t.id])))
    throw new HttpError(409, "name_taken", "another room type already has that name");

  const amenities = body.amenities !== undefined ? amenityList(body.amenities) : null;
  await db.run("UPDATE room_types SET name = ?, description = ?, beds = ?, max_guests = ?, size_sqm = ?, nightly_rate_kes = ? WHERE id = ?",
    [next.name, next.description, next.beds, next.max_guests, next.size_sqm, next.nightly_rate_kes, t.id]);
  let amenChange = null;
  if (amenities) {
    const before = await typeAmenities(t.id);
    if (before.join() !== amenities.join()) {
      await setTypeAmenities(t.id, amenities);
      // Every room of the type gets the new list, so guests see what is really in their room.
      for (const r of await db.all("SELECT id FROM rooms WHERE room_type_id = ?", [t.id])) await copyAmenitiesToRoom(r.id, amenities);
      amenChange = { added: amenities.filter((c) => !before.includes(c)), removed: before.filter((c) => !amenities.includes(c)) };
    }
  }
  if (next.nightly_rate_kes !== Number(t.nightly_rate_kes))
    await repo.audit(auth.sub, "price.room_rate", { roomTypeId: t.id, roomType: next.name, from: Number(t.nightly_rate_kes), to: next.nightly_rate_kes });
  const changed = {};
  for (const k of ["name", "description", "beds", "max_guests", "size_sqm"]) if (String(next[k]) !== String(t[k])) changed[k] = { from: t[k], to: next[k] };
  if (amenChange) changed.amenities = amenChange;
  if (Object.keys(changed).length) await repo.audit(auth.sub, "setup.room_type", { roomTypeId: t.id, ...changed });
  json(res, 200, { roomType: (await loadTypes(t.property_id)).find((x) => x.id === t.id) });
}

// POST /v1/properties/:propertyId/room-types   { name, description?, beds, maxGuests, sizeSqm, nightlyRateKes, amenities? }
async function createRoomType(req, res, params, body) {
  const auth = allowed(req, res, params.propertyId); if (!auth) return;
  if (!(await repo.getProperty(params.propertyId))) throw new HttpError(404, "not_found");
  const name = V.text(body.name, { field: "name", min: 2, max: 60, required: true });
  const description = V.text(body.description, { field: "description", max: 300 }) || "";
  const beds = V.text(body.beds, { field: "beds", min: 2, max: 60, required: true });
  const maxGuests = int(body.maxGuests, { field: "maxGuests", min: 1, max: 12 });
  const sizeSqm = int(body.sizeSqm, { field: "sizeSqm", min: 1, max: 2000 });
  const rate = int(body.nightlyRateKes, { field: "nightlyRateKes", min: 0, max: MAX_PRICE });
  const amenities = body.amenities === undefined ? ["wifi"] : amenityList(body.amenities);
  if (await db.get("SELECT 1 AS x FROM room_types WHERE property_id = ? AND LOWER(name) = LOWER(?)", [params.propertyId, name]))
    throw new HttpError(409, "name_taken", "a room type with that name already exists");
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 24) || "type";
  const id = `rt_${slug}_${crypto.randomBytes(3).toString("hex")}`;
  await db.run("INSERT INTO room_types (id, property_id, name, description, beds, max_guests, size_sqm, nightly_rate_kes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [id, params.propertyId, name, description, beds, maxGuests, sizeSqm, rate]);
  await setTypeAmenities(id, amenities);
  await repo.audit(auth.sub, "room_type.created", { roomTypeId: id, name, nightlyRateKes: rate });
  json(res, 201, { roomType: (await loadTypes(params.propertyId)).find((x) => x.id === id) });
}

// POST /v1/room-types/:typeId/delete   Only a type with no rooms (move or add rooms elsewhere first).
async function deleteRoomType(req, res, params) {
  const auth0 = requireAuth(req, res); if (!auth0) return;
  const t = await db.get("SELECT * FROM room_types WHERE id = ?", [params.typeId]);
  if (!t) throw new HttpError(404, "not_found");
  const auth = allowed(req, res, t.property_id); if (!auth) return;
  const n = await db.get("SELECT COUNT(*) AS c FROM rooms WHERE room_type_id = ?", [t.id]);
  if (Number(n.c) > 0) throw new HttpError(409, "has_rooms", `${n.c} room(s) are of this type; it can only be deleted when it has no rooms`);
  await db.run("DELETE FROM room_type_amenities WHERE room_type_id = ?", [t.id]);
  await db.run("DELETE FROM room_types WHERE id = ?", [t.id]);
  await repo.audit(auth.sub, "room_type.deleted", { roomTypeId: t.id, name: t.name, nightlyRateKes: Number(t.nightly_rate_kes) });
  json(res, 200, { ok: true });
}

// POST /v1/properties/:propertyId/rooms   { number, roomTypeId, floor?, devices?: ["tv","wifi_ap","smart_lock"] }
// A new room starts empty (vacant), with its type's amenities.
const ROOM_NUMBER_RE = /^[0-9A-Z]{1,6}$/;
const DEVICE_LABEL = { tv: "Smart TV", wifi_ap: "Wi-Fi access point", smart_lock: "Smart lock" };
async function createRoom(req, res, params, body) {
  const auth = allowed(req, res, params.propertyId); if (!auth) return;
  if (!(await repo.getProperty(params.propertyId))) throw new HttpError(404, "not_found");
  const number = String(body.number || "").trim().toUpperCase();
  if (!ROOM_NUMBER_RE.test(number)) throw new HttpError(400, "invalid_request", "room number: 1 to 6 letters or digits, e.g. 501 or G02");
  const type = await db.get("SELECT * FROM room_types WHERE id = ? AND property_id = ?", [String(body.roomTypeId || ""), params.propertyId]);
  if (!type) throw new HttpError(400, "invalid_request", "choose a room type of this property");
  // Floor: given, or read from the number (501 -> 5, 1203 -> 12, G02 -> 0).
  const guess = /^G/.test(number) ? 0 : /^\d{3,4}$/.test(number) ? Number(number.slice(0, number.length - 2)) : null;
  const floor = body.floor !== undefined && body.floor !== null && body.floor !== "" ? int(body.floor, { field: "floor", min: -5, max: 200 }) : guess;
  if (floor === null) throw new HttpError(400, "invalid_request", "give the floor for this room number");
  const devices = body.devices === undefined ? Object.keys(DEVICE_LABEL) : body.devices;
  if (!Array.isArray(devices) || devices.some((d) => !DEVICE_LABEL[d])) throw new HttpError(400, "invalid_request", "devices: tv, wifi_ap, smart_lock");
  const beds = body.bedCount ?? 1;
  if (!Number.isInteger(beds) || beds < 1 || beds > Number(type.max_guests) || (beds > 1 && number.length > 5))
    throw new HttpError(400,"invalid_request","Choose a bed count within the room capacity and a room number of up to five characters for shared rooms");
  const units = Array.from({length:beds}, (_,i) => beds === 1 ? number : number + String.fromCharCode(65+i));
  await db.atomic(async () => {
    if (db.driver === "postgres") await db.get("SELECT id FROM properties WHERE id=? FOR UPDATE",[params.propertyId]);
    const existing = await db.all("SELECT number,shared_room FROM rooms WHERE property_id=?",[params.propertyId]);
    const taken = new Set(existing.flatMap(r=>[r.number,r.shared_room]));
    if ([number,...units].some(n=>taken.has(n))) throw new HttpError(409,"number_taken","Room or bed number already exists");
    const amenities = await typeAmenities(type.id);
    for (const unit of units) {
      const roomId = "room_" + params.propertyId + "_" + unit;
      await db.run("INSERT INTO rooms (id,property_id,number,floor,status,room_type_id,shared_room,bed_label) VALUES (?,?,?,?,'vacant',?,?,?)",
        [roomId,params.propertyId,unit,floor,type.id,beds>1 ? number : null,beds>1 ? unit.slice(-1) : null]);
      await copyAmenitiesToRoom(roomId,amenities);
      await require("../db/accommodation").record(roomId,"created",auth.sub);
      // Shared hardware is registered once, on the first bed.
      if (unit === units[0]) for (const d of new Set(devices))
        await db.run("INSERT INTO room_devices (id,room_id,kind,label,status,detail,updated_at) VALUES (?,?,?,?,'online','Added in setup',?)",
          ["dev_"+crypto.randomBytes(8).toString("hex"),roomId,d,DEVICE_LABEL[d],new Date().toISOString()]);
    }
  });
  await repo.audit(auth.sub, "room.created", {room:number,floor,roomTypeId:type.id,roomType:type.name,units});
  require("../lib/events").publish({type:"room",propertyId:params.propertyId,change:"created"});
  json(res,201,{room:{number,floor,roomTypeId:type.id,roomType:type.name,state:"vacant"},units});
}

// POST /v1/rooms/:roomId/type   { roomTypeId }
// Moves one room to another room type of its property, and so to that type's price and amenities. Super admin only,
// with a fresh sign-in. A stay already booked or in the room keeps the price it was given (room_stays.rate_kes); the
// new price applies from the next booking. Refused when a stay has more guests than the new type allows.
async function changeRoomType(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const room = await db.get("SELECT * FROM rooms WHERE id = ?", [params.roomId]);
  if (!room || !scope.canReach(auth, room.property_id)) throw new HttpError(404, "not_found");
  if (!scope.isSuper(auth)) throw new HttpError(403, "forbidden", "only the super admin can change a room's type");
  stepup.requireFresh(auth);
  const to = await db.get("SELECT * FROM room_types WHERE id = ? AND property_id = ?", [String(body.roomTypeId || ""), room.property_id]);
  if (!to) throw new HttpError(400, "invalid_request", "choose a room type of this property");
  if (to.id === room.room_type_id) throw new HttpError(400, "invalid_request", `room ${room.number} is already ${to.name}`);
  const from = room.room_type_id ? await db.get("SELECT * FROM room_types WHERE id = ?", [room.room_type_id]) : null;
  const stays = await db.all("SELECT guests FROM room_stays WHERE room_id = ? AND status IN ('confirmed','waiting','in_house')", [room.id]);
  const most = Math.max(0, ...stays.map((s) => Number(s.guests || 1)));
  if (!room.bed_label && most > Number(to.max_guests))
    throw new HttpError(409, "too_many_guests", `a stay in room ${room.number} has ${most} guests; ${to.name} takes up to ${to.max_guests}`);
  await db.atomic(async () => {
    await db.run("UPDATE rooms SET room_type_id = ?, revision = revision + 1 WHERE id = ?", [to.id, room.id]);
    await copyAmenitiesToRoom(room.id, await typeAmenities(to.id));
    await require("../db/accommodation").record(room.id, "type_changed", auth.sub);
  });
  await repo.audit(auth.sub, "room.type_changed", {
    propertyId: room.property_id, roomId: room.id, room: room.number,
    from: from ? { roomTypeId: from.id, roomType: from.name, nightlyRateKes: Number(from.nightly_rate_kes) } : null,
    to: { roomTypeId: to.id, roomType: to.name, nightlyRateKes: Number(to.nightly_rate_kes) },
    staysKeepingTheirPrice: stays.length,
  });
  require("../lib/events").publish({ type: "room", propertyId: room.property_id, change: "type" });
  json(res, 200, { room: { id: room.id, number: room.number, roomTypeId: to.id, roomType: to.name, nightlyRateKes: Number(to.nightly_rate_kes) }, staysKeepingTheirPrice: stays.length });
}

// Reads and checks facility fields. `base` is the current row when editing (missing fields keep their value).
function facilityFields(body, base) {
  const out = {};
  const has = (k) => body[k] !== undefined;
  if (!base || has("name")) out.name = V.text(body.name, { field: "name", min: 2, max: 60, required: true });
  if (!base || has("kind")) out.kind = V.oneOf(body.kind, pd.FACILITY_KINDS, { field: "kind" });
  if (!base || has("location")) out.location = V.text(body.location, { field: "location", max: 80 }) || "";
  if (!base || has("note")) out.note = V.text(body.note, { field: "note", max: 200 }) || "";
  if (!base || has("guestFacing")) out.guest_facing = (body.guestFacing === undefined ? true : bool(body.guestFacing, "guestFacing")) ? 1 : 0;
  if (!base || has("capacity")) out.capacity = body.capacity === undefined ? null : int(body.capacity, { field: "capacity", min: 1, max: 10000, nullable: true });
  if (has("open24h") || has("opens") || has("closes") || !base) {
    if (body.open24h === true) { out.opens = "00:00"; out.closes = "24:00"; }
    else {
      const opens = body.opens !== undefined ? body.opens : base && base.opens;
      const closes = body.closes !== undefined ? body.closes : base && base.closes;
      if (!TIME_RE.test(String(opens || "")) || !(TIME_RE.test(String(closes || "")) || closes === "24:00")) throw new HttpError(400, "invalid_request", "opening hours must look like 07:00 and 22:00, or choose open 24 hours");
      if (opens === closes) throw new HttpError(400, "invalid_request", "opening and closing time are the same; choose open 24 hours instead");
      out.opens = opens; out.closes = closes;
    }
  }
  if (!base || has("priceKes") || has("priceUnit")) {
    const price = body.priceKes !== undefined ? int(body.priceKes, { field: "priceKes", min: 0, max: MAX_PRICE, nullable: true }) : base ? (base.price_kes == null ? null : Number(base.price_kes)) : null;
    out.price_kes = price;
    out.price_unit = price == null ? null : V.oneOf(body.priceUnit !== undefined ? body.priceUnit : (base && base.price_unit) || "per_visit", pd.PRICE_UNITS, { field: "priceUnit" });
  }
  if (!base && body.status !== undefined) out.status = V.oneOf(body.status, pd.FACILITY_STATUSES, { field: "status" });
  return out;
}
async function nameFree(propertyId, name, exceptId) {
  const clash = await db.get("SELECT id, removed_at FROM facilities WHERE property_id = ? AND LOWER(name) = LOWER(?) AND id <> ?", [propertyId, name, exceptId || ""]);
  if (clash) throw new HttpError(409, "name_taken", clash.removed_at ? "a removed facility has this name; restore it instead" : "another facility already has that name");
}

// POST /v1/properties/:propertyId/facilities   { name, kind, location?, opens, closes | open24h, capacity?, guestFacing?, priceKes?, priceUnit?, note?, status? }
async function createFacility(req, res, params, body) {
  const auth = allowed(req, res, params.propertyId); if (!auth) return;
  if (!(await repo.getProperty(params.propertyId))) throw new HttpError(404, "not_found");
  const f = facilityFields(body, null);
  await nameFree(params.propertyId, f.name);
  const slug = f.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 24) || "facility";
  const id = `fac_${slug}_${crypto.randomBytes(3).toString("hex")}`;
  await db.run(
    `INSERT INTO facilities (id, property_id, name, kind, location, opens, closes, capacity, status, note, guest_facing, price_kes, price_unit)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, params.propertyId, f.name, f.kind, f.location, f.opens, f.closes, f.capacity, f.status || "open", f.note, f.guest_facing, f.price_kes, f.price_unit]);
  await repo.audit(auth.sub, "facility.created", { facilityId: id, name: f.name, kind: f.kind, priceKes: f.price_kes, priceUnit: f.price_unit });
  json(res, 201, { facility: (await loadFacilities(params.propertyId, id))[0] });
}

// POST /v1/facilities/:facilityId/edit   (any of the create fields)
async function editFacility(req, res, params, body) {
  const auth0 = requireAuth(req, res); if (!auth0) return;
  const cur = await pd.getFacility(params.facilityId, { withRemoved: true });
  if (!cur) throw new HttpError(404, "not_found");
  const auth = allowed(req, res, cur.property_id); if (!auth) return;
  if (cur.removed_at) throw new HttpError(409, "removed", "this facility was removed; restore it first");
  const f = facilityFields(body, cur);
  if (f.name !== undefined && f.name !== cur.name) await nameFree(cur.property_id, f.name, cur.id);
  const cols = Object.keys(f);
  if (!cols.length) throw new HttpError(400, "invalid_request", "nothing to change");
  await db.run(`UPDATE facilities SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [...cols.map((c) => f[c]), cur.id]);

  const was = (k) => (cur[k] == null ? null : typeof f[k] === "number" ? Number(cur[k]) : cur[k]);
  if ("price_kes" in f && (f.price_kes !== was("price_kes") || (f.price_kes != null && f.price_unit !== cur.price_unit)))
    await repo.audit(auth.sub, "price.facility", { facilityId: cur.id, facility: f.name || cur.name, from: was("price_kes"), to: f.price_kes, unitFrom: cur.price_kes == null ? null : cur.price_unit, unit: f.price_unit });
  const changed = {};
  for (const k of cols) if (k !== "price_kes" && k !== "price_unit" && String(f[k]) !== String(cur[k] == null ? null : cur[k])) changed[k] = { from: cur[k], to: f[k] };
  if (Object.keys(changed).length) await repo.audit(auth.sub, "facility.updated", { facilityId: cur.id, ...changed });
  json(res, 200, { facility: (await loadFacilities(cur.property_id, cur.id))[0] });
}

// POST /v1/facilities/:facilityId/remove   { reason? }   Hidden everywhere; tickets and history stay.
async function removeFacility(req, res, params, body) {
  const auth0 = requireAuth(req, res); if (!auth0) return;
  const cur = await pd.getFacility(params.facilityId, { withRemoved: true });
  if (!cur) throw new HttpError(404, "not_found");
  const auth = allowed(req, res, cur.property_id); if (!auth) return;
  if (cur.removed_at) throw new HttpError(409, "removed", "already removed");
  const open = await db.get(`SELECT COUNT(*) AS c FROM tickets WHERE facility_id = ? AND status IN (${OPEN_TICKETS.map(() => "?").join(",")})`, [cur.id, ...OPEN_TICKETS]);
  if (Number(open.c) > 0) throw new HttpError(409, "open_tickets", `${open.c} open ticket(s) are about this facility; resolve or close them first`);
  const reason = V.text(body.reason, { field: "reason", max: 200 });
  await db.run("UPDATE facilities SET removed_at = ?, removed_by = ?, cleaning_started_at = NULL, cleaning_started_by = NULL WHERE id = ?", [new Date().toISOString(), auth.sub, cur.id]);
  await repo.audit(auth.sub, "facility.removed", { facilityId: cur.id, name: cur.name, reason: reason || null });
  json(res, 200, { facility: (await loadFacilities(cur.property_id, cur.id))[0] });
}

// POST /v1/facilities/:facilityId/restore
async function restoreFacility(req, res, params) {
  const auth0 = requireAuth(req, res); if (!auth0) return;
  const cur = await pd.getFacility(params.facilityId, { withRemoved: true });
  if (!cur) throw new HttpError(404, "not_found");
  const auth = allowed(req, res, cur.property_id); if (!auth) return;
  if (!cur.removed_at) throw new HttpError(409, "not_removed", "this facility is in use");
  await db.run("UPDATE facilities SET removed_at = NULL, removed_by = NULL WHERE id = ?", [cur.id]);
  await repo.audit(auth.sub, "facility.restored", { facilityId: cur.id, name: cur.name });
  json(res, 200, { facility: (await loadFacilities(cur.property_id, cur.id))[0] });
}

// POST /v1/properties/:propertyId/guest-info   { wifiName, wifiPassword }
// What the guest page shows on its Wi-Fi card. Leave the name empty to hide the card.
async function guestInfo(req, res, params, body) {
  const auth = allowed(req, res, params.propertyId); if (!auth) return;
  const p = await repo.getProperty(params.propertyId);
  if (!p) throw new HttpError(404, "not_found");
  const name = V.text(body.wifiName, { field: "wifiName", max: 64 }) || null;
  const pass = name ? V.text(body.wifiPassword, { field: "wifiPassword", max: 64 }) || null : null;
  await db.run("UPDATE properties SET wifi_name = ?, wifi_password = ? WHERE id = ?", [name, pass, p.id]);
  // The password itself is never written to the audit trail.
  await repo.audit(auth.sub, "property.guest_info", { propertyId: p.id, wifiName: name, passwordChanged: (p.wifi_password || null) !== pass });
  json(res, 200, { guestInfo: { wifiName: name || "", wifiPassword: pass || "" } });
}

module.exports = { guestInfo, overview, updateRoomType, createRoomType, deleteRoomType, createRoom, changeRoomType, createFacility, editFacility, removeFacility, restoreFacility };
