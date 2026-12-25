// Properties: the list a super admin oversees (with live health for each), adding a new property with
// everything it needs to work on day one, and editing a property's details.
//  - GET  /v1/properties                 super admin: every property; anyone else: their own
//  - POST /v1/properties                 super admin only, fresh step-up
//  - POST /v1/properties/:propertyId     super admin, or that property's own admin; fresh step-up
// A new property gets its own payment webhook secrets (random, never shown), an on-site technician team
// (so tickets have somewhere to go), optional internet links and optional starter rooms of one room type.
const crypto = require("crypto");
const db = require("../db/connection");
const repo = require("../db/repository");
const scope = require("../lib/scope");
const propnames = require("../lib/propnames");
const stepup = require("../lib/stepup");
const { requireAuth } = require("../lib/auth");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const KINDS = ["hotel", "serviced_apartments", "residence", "guest_house", "hostel", "office", "estate"];
const PROVIDERS = { safaricom: "Safaricom Home Fibre", airtel: "Airtel 5G", faiba: "Faiba (JTL)", starlink: "Starlink", liquid: "Liquid Home" };
const OPEN = ["new", "assigned", "in_progress", "pending_customer"];
const MAX_STARTER_ROOMS = 400;
const STARTER_AMENITIES = ["wifi", "tv", "hot_water"];
const DEVICES = [["tv", "Smart TV", "tv"], ["wifi_ap", "Wi-Fi access point", "ap"], ["smart_lock", "Smart lock", "lock"]];

function int(v, { field, min, max }) {
  const n = typeof v === "string" && /^\s*\d+\s*$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, "invalid_request", `${field} must be a whole number from ${min} to ${max.toLocaleString("en")}`);
  return n;
}
function phoneOf(v) {
  if (v === undefined || v === null || v === "") return null;
  const p = String(v).replace(/[\s-]/g, "");
  if (!/^\+?\d{9,13}$/.test(p)) throw new HttpError(400, "invalid_request", "phone must look like 0712 345 678 or +254712345678");
  return p;
}

/** One summary per property: what a super admin needs to see at a glance. Few queries, grouped by property. */
async function summaries(ids) {
  if (!ids.length) return [];
  const marks = ids.map(() => "?").join(",");
  const props = await db.all(`SELECT * FROM properties WHERE id IN (${marks}) ORDER BY created_at, name`, ids);
  const by = (rows) => Object.fromEntries(rows.map((r) => [r.property_id, r]));
  const rooms = by(await db.all(
    `SELECT property_id, COUNT(*) AS total, SUM(CASE WHEN status = 'occupied' THEN 1 ELSE 0 END) AS occupied,
            SUM(CASE WHEN status = 'maintenance' THEN 1 ELSE 0 END) AS maintenance
       FROM rooms WHERE property_id IN (${marks}) GROUP BY property_id`, ids));
  const tickets = by(await db.all(
    `SELECT property_id, COUNT(*) AS open,
            SUM(CASE WHEN resolve_breached = 1 OR response_breached = 1 THEN 1 ELSE 0 END) AS breached,
            SUM(CASE WHEN priority = 'P1' THEN 1 ELSE 0 END) AS p1
       FROM tickets WHERE property_id IN (${marks}) AND status IN (${OPEN.map(() => "?").join(",")}) GROUP BY property_id`, [...ids, ...OPEN]));
  const people = by(await db.all(
    `SELECT property_id, COUNT(*) AS n FROM users WHERE property_id IN (${marks}) AND role <> 'guest' AND disabled_at IS NULL GROUP BY property_id`, ids));
  const admins = await db.all(`SELECT property_id, name FROM users WHERE property_id IN (${marks}) AND role IN ('admin','manager') AND disabled_at IS NULL ORDER BY role, name`, ids);
  const links = await db.all(`SELECT property_id, label, is_primary FROM isp_links WHERE property_id IN (${marks}) ORDER BY is_primary DESC, label`, ids);
  return props.map((p) => {
    const r = rooms[p.id] || {}, t = tickets[p.id] || {};
    const total = Number(r.total || 0), occupied = Number(r.occupied || 0);
    const mine = links.filter((l) => l.property_id === p.id);
    const primary = mine.find((l) => Number(l.is_primary) === 1 || l.is_primary === true);
    return {
      id: p.id, name: p.name, kind: p.kind || "residence", city: p.city || "", address: p.address || "", phone: p.phone || null,
      createdAt: p.created_at ? new Date(String(p.created_at).replace(" ", "T") + (/Z|[+-]\d\d:?\d\d$/.test(String(p.created_at)) ? "" : "Z")).toISOString() : null,
      rooms: total, occupied, maintenance: Number(r.maintenance || 0), occupancyPct: total ? Math.round((occupied / total) * 100) : 0,
      openTickets: Number(t.open || 0), breachedTickets: Number(t.breached || 0), p1Tickets: Number(t.p1 || 0),
      people: Number((people[p.id] || {}).n || 0),
      leads: admins.filter((a) => a.property_id === p.id).map((a) => a.name).slice(0, 3),
      links: mine.length, primaryLink: primary ? primary.label : null,
    };
  });
}

// GET /v1/properties
async function list(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden");
  const ids = scope.isSuper(auth)
    ? (await db.all("SELECT id FROM properties")).map((r) => r.id)
    : auth.propertyId ? [auth.propertyId] : [];
  const properties = await summaries(ids);
  const sum = (k) => properties.reduce((a, p) => a + p[k], 0);
  json(res, 200, {
    superAdmin: scope.isSuper(auth),
    properties,
    totals: { properties: properties.length, rooms: sum("rooms"), occupied: sum("occupied"), openTickets: sum("openTickets"), breachedTickets: sum("breachedTickets"), people: sum("people") },
    kinds: KINDS, providers: Object.keys(PROVIDERS),
  });
}

function details(body, base) {
  const has = (k) => body[k] !== undefined;
  const out = {};
  if (!base || has("name")) out.name = V.text(body.name, { field: "name", min: 2, max: 80, required: true });
  if (!base || has("kind")) out.kind = body.kind === undefined && !base ? "residence" : V.oneOf(body.kind, KINDS, { field: "kind" });
  if (!base || has("city")) out.city = V.text(body.city, { field: "city", min: 2, max: 60, required: true });
  if (!base || has("address")) out.address = V.text(body.address, { field: "address", max: 160 }) || "";
  if (!base || has("phone")) out.phone = phoneOf(body.phone);
  return out;
}

// POST /v1/properties  { name, kind, city, address?, phone?, links?: ["safaricom","starlink"],
//                        starter?: { floors, roomsPerFloor, roomType, nightlyRateKes } }
async function create(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!scope.isSuper(auth)) throw new HttpError(403, "forbidden", "only the super admin can add properties");
  stepup.requireFresh(auth);
  const d = details(body, null);
  if (await db.get("SELECT 1 AS x FROM properties WHERE LOWER(name) = LOWER(?)", [d.name])) throw new HttpError(409, "name_taken", "a property with that name already exists");

  const links = body.links === undefined ? [] : body.links;
  if (!Array.isArray(links) || links.length > 5 || links.some((l) => !PROVIDERS[l])) throw new HttpError(400, "invalid_request", `links: any of ${Object.keys(PROVIDERS).join(", ")}`);
  let starter = null;
  if (body.starter) {
    const s = body.starter;
    starter = {
      floors: int(s.floors, { field: "floors", min: 1, max: 40 }),
      perFloor: int(s.roomsPerFloor, { field: "roomsPerFloor", min: 1, max: 99 }),
      typeName: V.text(s.roomType, { field: "roomType", min: 2, max: 60 }) || "Standard room",
      rate: int(s.nightlyRateKes, { field: "nightlyRateKes", min: 0, max: 10000000 }),
    };
    if (starter.floors * starter.perFloor > MAX_STARTER_ROOMS) throw new HttpError(400, "invalid_request", `at most ${MAX_STARTER_ROOMS} starter rooms; add more later in Prices & setup`);
  }

  // A readable ID from the name: "Westlands Suites" -> prop_westlands_suites (prop_westlands_suites_2 if taken).
  const base = "prop_" + (d.name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "site");
  let id = base;
  for (let n = 2; await repo.getProperty(id); n++) id = `${base}_${n}`;
  const slug = id.slice(5);

  await db.run("INSERT INTO properties (id, name, kind, city, address, phone, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)", [id, d.name, d.kind, d.city, d.address, d.phone, auth.sub]);
  // Webhook secrets: random per property, never returned by any API.
  await db.run("INSERT INTO property_secrets (property_id, mpesa_webhook_secret, airtel_webhook_secret) VALUES (?, ?, ?)",
    [id, crypto.randomBytes(24).toString("base64url"), crypto.randomBytes(24).toString("base64url")]);
  await db.run("INSERT INTO support_teams (id, name, kind, tier, property_id) VALUES (?, ?, 'site', NULL, ?)", [`team_site_${slug}`, `${d.name} On-site Technicians`.slice(0, 120), id]);
  for (const [i, p] of [...new Set(links)].entries())
    await db.run("INSERT INTO isp_links (id, property_id, provider, label, is_primary) VALUES (?, ?, ?, ?, ?)", [`isp_${slug}_${p}`, id, p, PROVIDERS[p], i === 0 ? 1 : 0]);

  let roomsMade = 0;
  if (starter) {
    const typeId = `rt_${slug.slice(0, 20)}_${crypto.randomBytes(3).toString("hex")}`;
    await db.run("INSERT INTO room_types (id, property_id, name, description, beds, max_guests, size_sqm, nightly_rate_kes) VALUES (?, ?, ?, '', '1 double bed', 2, 20, ?)", [typeId, id, starter.typeName, starter.rate]);
    for (const c of STARTER_AMENITIES) await db.run("INSERT INTO room_type_amenities (room_type_id, code) VALUES (?, ?)", [typeId, c]);
    const t0 = new Date().toISOString();
    for (let f = 1; f <= starter.floors; f++) {
      for (let n = 1; n <= starter.perFloor; n++) {
        const number = String(f * 100 + n);
        const roomId = `room_${id}_${number}`;
        await db.run("INSERT INTO rooms (id, property_id, number, floor, status, room_type_id) VALUES (?, ?, ?, ?, 'vacant', ?)", [roomId, id, number, f, typeId]);
        await require("../db/accommodation").record(roomId,"created",auth.sub);
        for (const c of STARTER_AMENITIES) await db.run("INSERT INTO room_amenities (room_id, code) VALUES (?, ?)", [roomId, c]);
        for (const [kind, label, short] of DEVICES)
          await db.run("INSERT INTO room_devices (id, room_id, kind, label, status, detail, updated_at) VALUES (?, ?, ?, ?, 'online', 'Added with the property', ?)", [`dev_${slug.slice(0, 20)}_${number}_${short}_${crypto.randomBytes(3).toString("hex")}`, roomId, kind, label, t0]);
        roomsMade++;
      }
    }
  }
  propnames.set(id, d.name);
  await repo.audit(auth.sub, "property.created", { propertyId: id, name: d.name, kind: d.kind, city: d.city, links: [...new Set(links)], starterRooms: roomsMade, nightlyRateKes: starter ? starter.rate : undefined });
  const [summary] = await summaries([id]);
  json(res, 201, { property: summary });
}

// POST /v1/properties/:propertyId  { name?, kind?, city?, address?, phone? }
async function update(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role !== "admin" || !scope.canReach(auth, params.propertyId)) throw new HttpError(404, "not_found");
  stepup.requireFresh(auth);
  const p = await repo.getProperty(params.propertyId);
  if (!p) throw new HttpError(404, "not_found");
  const d = details(body, p);
  if (d.name && d.name.toLowerCase() !== p.name.toLowerCase() && (await db.get("SELECT 1 AS x FROM properties WHERE LOWER(name) = LOWER(?) AND id <> ?", [d.name, p.id])))
    throw new HttpError(409, "name_taken", "a property with that name already exists");
  const changed = {};
  for (const [k, v] of Object.entries(d)) if ((p[k] ?? null) !== (v ?? null)) changed[k] = k === "phone" ? "changed" : { from: p[k] ?? null, to: v };
  if (Object.keys(changed).length) {
    const keys = Object.keys(d);
    await db.run(`UPDATE properties SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...keys.map((k) => d[k]), p.id]);
    await repo.audit(auth.sub, "property.updated", { propertyId: p.id, ...changed });
    if (d.name) propnames.set(p.id, d.name);
  }
  const [summary] = await summaries([p.id]);
  json(res, 200, { property: summary });
}

// GET /v1/properties/:propertyId/checklist
// Is this property ready to run? A short list of steps for a new property, each done or not, with where to do it.
// Admins (super, or that property's own), and anyone who may set up prices and facilities there.
async function checklist(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  const perms = require("../lib/permissions");
  if (!(auth.role === "admin" || perms.can(auth, "property.setup"))) throw new HttpError(403, "forbidden", "only admins and people who set up the property see this");
  if (!scope.canReach(auth, params.propertyId)) throw new HttpError(404, "not_found");
  const pid = params.propertyId;
  if (!(await repo.getProperty(pid))) throw new HttpError(404, "not_found");
  const n = async (sql, args = [pid]) => Number(((await db.get(sql, args)) || {}).n || 0);
  const staff = async (role) => n("SELECT COUNT(*) AS n FROM users WHERE property_id = ? AND role = ? AND disabled_at IS NULL", [pid, role]);
  const [types, rooms, facilities, managers, front, housekeeping, links, codes] = await Promise.all([
    n("SELECT COUNT(*) AS n FROM room_types WHERE property_id = ? AND nightly_rate_kes > 0"),
    n("SELECT COUNT(*) AS n FROM rooms WHERE property_id = ?"),
    n("SELECT COUNT(*) AS n FROM facilities WHERE property_id = ? AND removed_at IS NULL"),
    staff("manager"), staff("frontdesk"), staff("housekeeping"),
    n("SELECT COUNT(*) AS n FROM isp_links WHERE property_id = ?"),
    n("SELECT COUNT(*) AS n FROM room_access_codes c JOIN rooms r ON r.id = c.room_id WHERE r.property_id = ?"),
  ]);
  const steps = [
    { key: "rates", label: "Room types with a nightly rate", done: types > 0, count: types, href: "#/setup" },
    { key: "rooms", label: "Rooms added", done: rooms > 0, count: rooms, href: "#/setup" },
    { key: "facilities", label: "Facilities (pool, gym, restaurant…)", done: facilities > 0, count: facilities, href: "#/setup" },
    { key: "manager", label: "A manager", done: managers > 0, count: managers, href: "#/admin" },
    { key: "frontdesk", label: "Front desk staff", done: front > 0, count: front, href: "#/admin" },
    { key: "housekeeping", label: "Housekeeping staff", done: housekeeping > 0, count: housekeeping, href: "#/admin" },
    { key: "network", label: "Internet monitoring (Maiki installs this)", done: links > 0, count: links, href: "#/network", byMaiki: true },
    { key: "guestcode", label: "First guest room code issued", done: codes > 0, count: codes, href: "#/rooms" },
  ];
  json(res, 200, { propertyId: pid, steps, done: steps.filter((s) => s.done).length, total: steps.length });
}

module.exports = { list, create, update, checklist, KINDS, PROVIDERS };
