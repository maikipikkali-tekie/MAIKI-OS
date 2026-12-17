// Room and facility detail tests: what staff see, what a guest sees, open-now
// logic, status changes, ticket links and database rules.
// Usage: node --no-warnings test_rooms.js
const http = require("http");
const path = require("path");
const fs = require("fs");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, ".."); // tests run with the server folder as the working directory
process.chdir(ROOT);
const ENV = { ...process.env, ...TD.fresh("test_rooms"), PORT: "4200", MAIKI_DEV_LOGIN: "1" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: 4200, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
function sql(q, params = []) {
  const out = execFileSync("node", ["--no-warnings", "-e", `
    const db=require('./db/connection');
    (async()=>{try{const q=process.env.Q,p=JSON.parse(process.env.P);
      const rows=/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]);
      console.log('@@'+JSON.stringify({rows}))}catch(e){console.log('@@'+JSON.stringify({error:e.message}))}})()`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  return JSON.parse(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(4200);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const front = await tok("u_frontdesk"), mgr = await tok("u_manager"), admin = await tok("u_admin"), tech = await tok("u_technician");
  sql("INSERT INTO properties (id, name) VALUES (?, ?)", ["prop_other", "Other Hotel"]);
  sql("INSERT INTO users (id, role, name, property_id) VALUES (?, ?, ?, ?)", ["u_other_mgr", "manager", "Other Manager", "prop_other"]);
  const other = await tok("u_other_mgr");
  const R = "/v1/properties/prop_kilimani";

  // ---------- seed completeness
  const cnt = (t, w = "") => Number(sql(`SELECT COUNT(*) AS c FROM ${t} ${w}`).rows[0].c);
  T("every one of the 40 rooms has a room type", cnt("rooms", "WHERE room_type_id IS NOT NULL") === 40 && cnt("room_types") === 3);
  T("every room has amenities and 3 installed devices", cnt("room_amenities") >= 40 * 8 && cnt("room_devices") === 120);
  T("9 facilities seeded (7 for guests, 2 staff-only)", cnt("facilities") === 9 && cnt("facilities", "WHERE guest_facing = 1") === 7);

  // ---------- staff room detail
  let r = await call("GET", `${R}/rooms/203`, null, front);
  T("front desk sees full room detail", r.s === 200 && r.j.type.name === "Standard Studio" && r.j.type.beds === "1 queen bed" && r.j.type.nightlyRateKes === 6500 && r.j.amenities.some((a) => a.code === "wifi"));
  const tv = r.j.devices.find((d) => d.kind === "tv");
  T("device health shows the offline TV with its port and VLAN", tv.status === "offline" && /VLAN 30/.test(tv.detail) && /port 7/.test(tv.detail));
  T("a low smart-lock battery is visible", (await call("GET", `${R}/rooms/305`, null, front)).j.devices.find((d) => d.kind === "smart_lock").status === "low_battery");
  T("higher floors get bigger room types", (await call("GET", `${R}/rooms/410`, null, front)).j.type.name === "Executive Suite" && (await call("GET", `${R}/rooms/301`, null, front)).j.type.name === "Deluxe Room");
  T("executive suites include balcony and bathtub", (await call("GET", `${R}/rooms/401`, null, front)).j.amenities.map((a) => a.code).filter((c) => ["balcony", "bathtub"].includes(c)).length === 2);
  T("unknown room -> 404", (await call("GET", `${R}/rooms/999`, null, front)).s === 404);
  T("unauthenticated -> 401", (await call("GET", `${R}/rooms/203`)).s === 401);
  T("other property's manager -> 403", (await call("GET", `${R}/rooms/203`, null, other)).s === 403);

  // ---------- room detail links to support tickets
  const tk = (await call("POST", `${R}/tickets`, { title: "TV not connecting", category: "tv_media", roomNumber: "203", priority: "P3" }, front)).j.ticket;
  r = await call("GET", `${R}/rooms/203`, null, front);
  T("room detail lists its open support ticket", r.j.openTickets.length === 1 && r.j.openTickets[0].number === tk.number);
  T("a Maiki technician not sent to this property cannot open its rooms", [403, 404].includes((await call("GET", `${R}/rooms/203`, null, tech)).s));
  T("tickets can be filtered to a room via the list view", (await call("GET", `${R}/tickets`, null, mgr)).j.tickets.some((t) => t.roomId === "room_prop_kilimani_203"));

  // ---------- guest view (privacy)
  const inv = await call("POST", `${R}/invoices`, { roomId: "room_prop_kilimani_204", category: "room_charge", amount: 15600, description: "2 nights" }, front);
  const guest = inv.j.guestToken;
  r = await call("GET", `${R}/rooms/204`, null, guest);
  T("a guest can see their own room", r.s === 200 && r.j.type.name === "Standard Studio" && r.j.amenities.length >= 8);
  T("guest view hides rates, devices, tickets and status", r.j.type.nightlyRateKes === undefined && r.j.devices === undefined && r.j.openTickets === undefined && r.j.room.status === undefined);
  T("a guest cannot view a different room -> 403", (await call("GET", `${R}/rooms/205`, null, guest)).s === 403);
  r = await call("GET", `${R}/facilities`, null, guest);
  T("a guest sees only guest-facing facilities", r.s === 200 && r.j.facilities.length === 7 && !r.j.facilities.some((f) => f.kind === "generator" || f.kind === "solar") && r.j.facilities.every((f) => f.guestFacing === undefined));
  T("a guest cannot open facility detail or change status", (await call("GET", "/v1/facilities/fac_pool", null, guest)).s === 403 && (await call("POST", "/v1/facilities/fac_pool/status", { status: "closed" }, guest)).s === 403);

  // ---------- facilities and opening hours
  r = await call("GET", `${R}/facilities?at=2026-11-28T10:00:00Z`, null, front);
  const byId = (x) => r.j.facilities.find((f) => f.id === x);
  T("staff see all 9 facilities, including staff-only", r.j.facilities.length === 9 && byId("fac_generator").guestFacing === false);
  T("at 13:00 Nairobi time: restaurant, pool, gym, meeting room open", ["fac_restaurant", "fac_pool", "fac_gym", "fac_conference"].every((x) => byId(x).openNow));
  r = await call("GET", `${R}/facilities?at=2026-11-28T20:30:00Z`, null, front); // 23:30 local
  T("at 23:30 Nairobi time: only 24-hour services are open", r.j.facilities.find((f) => f.id === "fac_reception").openNow && r.j.facilities.find((f) => f.id === "fac_parking").openNow && !r.j.facilities.find((f) => f.id === "fac_restaurant").openNow && !r.j.facilities.find((f) => f.id === "fac_pool").openNow);
  r = await call("GET", `${R}/facilities?at=2026-11-28T02:15:00Z`, null, front); // 05:15 local, gym opens 05:30
  T("opening time is respected to the minute (gym closed at 05:15)", !r.j.facilities.find((f) => f.id === "fac_gym").openNow);
  T("other property's manager cannot list facilities -> 403", (await call("GET", `${R}/facilities`, null, other)).s === 403);

  // ---------- changing a facility's status
  T("front desk marks the laundry under maintenance", (await call("POST", "/v1/facilities/fac_laundry/status", { status: "maintenance", note: "Machine 3 leaking" }, front)).j.facility.status === "maintenance");
  r = await call("GET", `${R}/facilities?at=2026-11-28T10:00:00Z`, null, guest);
  const laundry = r.j.facilities.find((f) => f.id === "fac_laundry");
  T("guests immediately see it closed with the reason", laundry.status === "maintenance" && laundry.openNow === false && laundry.note === "Machine 3 leaking");
  T("invalid status -> 400", (await call("POST", "/v1/facilities/fac_laundry/status", { status: "haunted" }, front)).s === 400);
  T("technician cannot change facility status -> 403", [403, 404].includes((await call("POST", "/v1/facilities/fac_laundry/status", { status: "open" }, tech)).s));
  T("other property's manager cannot change it (404)", (await call("POST", "/v1/facilities/fac_laundry/status", { status: "open" }, other)).s === 404);
  T("status changes are audited", (await call("GET", "/v1/audit-log", null, admin)).j.entries.some((e) => e.action === "facility.status"));

  // ---------- tickets about a facility
  const ft = await call("POST", `${R}/tickets`, { title: "Laundry machine 3 leaking", category: "other", facilityId: "fac_laundry", priority: "P3" }, mgr);
  T("a ticket can be raised against a facility", ft.s === 201 && ft.j.ticket.facilityId === "fac_laundry");
  T("unknown facility -> 400", (await call("POST", `${R}/tickets`, { title: "Bad facility", category: "other", facilityId: "fac_nope" }, mgr)).s === 400);
  T("a facility from another property cannot be attached -> 400", (await call("POST", "/v1/properties/prop_other/tickets", { title: "Cross tenant", category: "other", facilityId: "fac_laundry" }, other)).s === 400);
  r = await call("GET", "/v1/facilities/fac_laundry", null, mgr);
  T("facility detail lists its open ticket", r.s === 200 && r.j.openTickets.length === 1 && r.j.openTickets[0].title === "Laundry machine 3 leaking");

  // ---------- database rules
  T("DB rejects an unknown amenity code", !!sql("INSERT INTO room_amenities (room_id, code) VALUES (?, ?)", ["room_prop_kilimani_101", "jacuzzi"]).error);
  T("DB rejects a duplicate amenity", !!sql("INSERT INTO room_amenities (room_id, code) VALUES (?, ?)", ["room_prop_kilimani_101", "wifi"]).error);
  T("DB rejects an invalid device status", !!sql("UPDATE room_devices SET status = 'on_fire' WHERE id = 'dev_101_tv'").error);
  T("DB rejects a second TV in the same room", !!sql("INSERT INTO room_devices (id, room_id, kind, label, status, updated_at) VALUES (?, ?, 'tv', 'x', 'online', ?)", ["dev_x", "room_prop_kilimani_101", new Date().toISOString()]).error);
  T("DB rejects a bad opening time", !!sql("UPDATE facilities SET opens = '9am' WHERE id = 'fac_pool'").error);
  T("DB rejects an unknown facility status", !!sql("UPDATE facilities SET status = 'exploded' WHERE id = 'fac_pool'").error);
  T("DB rejects a room type with zero guests", !!sql("INSERT INTO room_types (id, property_id, name, beds, max_guests, size_sqm, nightly_rate_kes) VALUES ('x','prop_kilimani','Zero','none',0,10,1)").error);

  srv.kill("SIGKILL");
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_rooms");
  process.exit(fail ? 1 : 0);
})();
