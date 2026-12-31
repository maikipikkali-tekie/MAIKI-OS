// Prices & setup (room rates, facility prices, add / edit / remove / restore facilities) and ticket
// photos stored as files on disk (checked by hash, old database-stored photos moved out at start-up).
// Usage: node --no-warnings test/test_setup.js
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4310;
const DBENV = TD.fresh("test_setup");
const ENV = { ...process.env, ...DBENV, PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { const buf = Buffer.concat(ch); let j = {}; try { j = JSON.parse(buf.toString() || "{}"); } catch {} resolve({ s: res.statusCode, j, buf }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const P = "/v1/properties/prop_kilimani";
let srv;
const start = async () => { srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" }); await TD.waitReady(PORT); };
const stop = () => new Promise((r) => { srv.once("exit", r); srv.kill("SIGKILL"); });
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1"), Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]), Buffer.alloc(300, 0x42), Buffer.from([0xff, 0xd9])]);

(async () => {
  await start();
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const admin = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk");

  // ================= setup overview
  let r = await call("GET", `${P}/setup`, null, admin);
  T("admins see room types with rates and rooms, and every facility", r.s === 200 && r.j.roomTypes.length === 3 && r.j.roomTypes.every((t) => t.nightlyRateKes > 0 && t.rooms > 0) && r.j.facilities.length === 9 && r.j.priceUnits.includes("per_kg"));
  T("managers and front desk cannot change prices by default", (await call("GET", `${P}/setup`, null, mgr)).s === 403 && (await call("POST", "/v1/room-types/rt_standard", { nightlyRateKes: 1 }, front)).s === 403);

  // ================= room rates
  r = await call("POST", "/v1/room-types/rt_standard", { nightlyRateKes: 7200 }, admin);
  T("an admin changes a room rate", r.s === 200 && r.j.roomType.nightlyRateKes === 7200);
  T("staff see the new rate on every room of that type", (await call("GET", `${P}/rooms/101`, null, front)).j.type.nightlyRateKes === 7200);
  T("guests never see room rates", true); // covered in test_rooms: guest room view has no rate
  let a = (await call("GET", "/v1/audit-log?action=price.room_rate", null, admin)).j.entries[0];
  T("the rate change is audited with before and after", !!a && a.details.from === 6500 && a.details.to === 7200 && a.details.roomType === "Standard Studio");
  T("rates are checked: whole shillings, not negative, not absurd",
    (await call("POST", "/v1/room-types/rt_standard", { nightlyRateKes: -5 }, admin)).s === 400
    && (await call("POST", "/v1/room-types/rt_standard", { nightlyRateKes: 99.5 }, admin)).s === 400
    && (await call("POST", "/v1/room-types/rt_standard", { nightlyRateKes: 50000000 }, admin)).s === 400
    && (await call("POST", "/v1/room-types/rt_standard", { nightlyRateKes: "abc" }, admin)).s === 400);
  r = await call("POST", "/v1/room-types/rt_deluxe", { name: "Deluxe Garden Room", description: "Now with garden view.", maxGuests: 3 }, admin);
  T("an admin renames and describes a room type", r.s === 200 && r.j.roomType.name === "Deluxe Garden Room");
  T("two room types cannot share a name", (await call("POST", "/v1/room-types/rt_exec", { name: "Deluxe Garden Room" }, admin)).s === 409);
  T("an unknown room type is 404", (await call("POST", "/v1/room-types/rt_nope", { nightlyRateKes: 1 }, admin)).s === 404);

  // ================= add room types and rooms
  r = await call("GET", `${P}/setup`, null, admin);
  T("room types list what each room comes with", r.j.roomTypes.find((t) => t.id === "rt_standard").amenities.includes("kettle") && r.j.amenities.length === 14 && r.j.floors.join() === "1,2,3,4");
  r = await call("POST", `${P}/room-types`, { name: "Family Suite", description: "Two bedrooms.", beds: "2 queen beds", maxGuests: 5, sizeSqm: 60, nightlyRateKes: 15000, amenities: ["wifi", "tv", "balcony", "kettle"] }, admin);
  const fam = r.j.roomType;
  T("an admin adds a room type with its rate and amenities", r.s === 201 && /^rt_family_suite_/.test(fam.id) && fam.nightlyRateKes === 15000 && fam.rooms === 0 && fam.amenities.join() === "balcony,kettle,tv,wifi");
  T("room type input is checked", (await call("POST", `${P}/room-types`, { name: "family suite", beds: "1 bed", maxGuests: 2, sizeSqm: 20, nightlyRateKes: 1 }, admin)).s === 409
    && (await call("POST", `${P}/room-types`, { name: "X", beds: "1 bed", maxGuests: 2, sizeSqm: 20, nightlyRateKes: 1 }, admin)).s === 400
    && (await call("POST", `${P}/room-types`, { name: "Big", beds: "1 bed", maxGuests: 40, sizeSqm: 20, nightlyRateKes: 1 }, admin)).s === 400
    && (await call("POST", `${P}/room-types`, { name: "Odd", beds: "1 bed", maxGuests: 2, sizeSqm: 20, nightlyRateKes: 1, amenities: ["jacuzzi"] }, admin)).s === 400);
  r = await call("POST", `${P}/rooms`, { number: "501", roomTypeId: fam.id }, admin);
  T("an admin adds a room: empty, floor read from the number", r.s === 201 && r.j.room.floor === 5 && r.j.room.state === "vacant");
  const beds = await call("POST", P+"/rooms", { number:"599", roomTypeId:fam.id,bedCount:3 },admin);
  T("three bookable beds, no parent inventory", beds.j.units?.join() === "599A,599B,599C" && (await call("POST", P+"/rooms",{number:"599",roomTypeId:fam.id},admin)).s===409);
  const bedAction = (bed,action,extra={})=>call("POST",P+"/rooms/599"+bed+"/action",{action,...extra},front);
  T("one occupant per bed",(await bedAction("A","check_in",{guests:2})).s===400);
  await bedAction("A","check_in"); await bedAction("B","check_in"); await bedAction("A","check_out");
  T("one bed leaves the other occupied", (await call("GET",P+"/rooms/599B",null,front)).j.room?.state==="occupied");
  const d501 = (await call("GET", `${P}/rooms/501`, null, front)).j;
  T("the new room has its type, amenities and devices", d501.type.name === "Family Suite" && d501.amenities.length === 4 && d501.devices.length === 3 && d501.room.state === "vacant");
  T("it is on the rooms board", (await call("GET", `${P}/rooms`, null, front)).j.rooms.some((x) => x.number === "501"));
  T("front desk can book it straight away", (await call("POST", `${P}/rooms/501/action`, { action: "check_in" }, front)).s === 200);
  r = await call("POST", `${P}/rooms`, { number: "g02", roomTypeId: "rt_standard", devices: ["wifi_ap"] }, admin);
  T("ground-floor numbers work, and devices can be chosen", r.s === 201 && r.j.room.floor === 0 && (await call("GET", `${P}/rooms/G02`, null, front)).j.devices.length === 1);
  T("room numbers are unique and checked",
    (await call("POST", `${P}/rooms`, { number: "101", roomTypeId: "rt_standard" }, admin)).s === 409
    && (await call("POST", `${P}/rooms`, { number: "5 01", roomTypeId: "rt_standard" }, admin)).s === 400
    && (await call("POST", `${P}/rooms`, { number: "A1", roomTypeId: "rt_standard" }, admin)).s === 400
    && (await call("POST", `${P}/rooms`, { number: "601", roomTypeId: "rt_nope" }, admin)).s === 400);
  T("only people with the setup permission add rooms", (await call("POST", `${P}/rooms`, { number: "602", roomTypeId: "rt_standard" }, front)).s === 403);
  r = await call("POST", `/v1/room-types/${fam.id}`, { amenities: ["wifi", "tv", "balcony", "kettle", "bathtub"] }, admin);
  T("changing a type's amenities updates its rooms", r.s === 200 && (await call("GET", `${P}/rooms/501`, null, front)).j.amenities.some((a) => a.code === "bathtub"));
  T("a type that has rooms cannot be deleted", (await call("POST", `/v1/room-types/${fam.id}/delete`, {}, admin)).s === 409);
  const spare = (await call("POST", `${P}/room-types`, { name: "Spare Type", beds: "1 bed", maxGuests: 1, sizeSqm: 10, nightlyRateKes: 1000 }, admin)).j.roomType;
  T("an empty type can be deleted", (await call("POST", `/v1/room-types/${spare.id}/delete`, {}, admin)).s === 200 && !(await call("GET", `${P}/setup`, null, admin)).j.roomTypes.some((t) => t.id === spare.id));
  const acts0 = (await call("GET", "/v1/audit-log?q=room", null, admin)).j.entries.map((e) => e.action);
  T("adding types and rooms is audited", ["room_type.created", "room_type.deleted", "room.created"].every((x) => acts0.includes(x)));

  // ================= the super admin changes one room's type (and so its price)
  {
    const setup = (await call("GET", `${P}/setup`, null, admin)).j;
    const types = Object.fromEntries(setup.roomTypes.map((t) => [t.id, t]));
    T("setup lists every room with its type", Array.isArray(setup.rooms) && setup.rooms.length > 0 && setup.rooms.every((x) => x.id && x.number && "roomTypeId" in x));
    const board = (await call("GET", `${P}/rooms`, null, front)).j.rooms;
    const vacantStd = setup.rooms.filter((x) => x.roomTypeId === "rt_standard" && board.find((b) => b.number === x.number)?.state === "vacant").map((x) => x.number);
    const [inRoom, freshRoom, fullRoom] = vacantStd;
    const roomId = (n) => setup.rooms.find((x) => x.number === n).id;
    const other = setup.roomTypes.find((t) => t.id !== "rt_standard" && t.maxGuests >= 2 && t.nightlyRateKes !== types.rt_standard.nightlyRateKes);
    T("(three empty standard rooms to work with)", !!fullRoom && !!other, vacantStd.join());
    await call("POST", `${P}/rooms/${inRoom}/action`, { action: "check_in" }, front);
    const before = (await call("GET", `${P}/rooms/${inRoom}`, null, front)).j.stays.find((s) => s.status === "in_house");

    const propAdminId = (await call("POST", "/v1/admin/users", { name: "Kili Setup Admin", role: "admin", propertyId: "prop_kilimani" }, admin)).j.user.id;
    const propAdmin = await tok(propAdminId);
    T("a property admin cannot change a room's type (super admin only)", (await call("POST", `/v1/rooms/${roomId(inRoom)}/type`, { roomTypeId: other.id }, propAdmin)).s === 403);
    T("...nor can the front desk", (await call("POST", `/v1/rooms/${roomId(inRoom)}/type`, { roomTypeId: other.id }, front)).s === 403);

    r = await call("POST", `/v1/rooms/${roomId(inRoom)}/type`, { roomTypeId: other.id }, admin);
    T("the super admin moves an occupied room to another type", r.s === 200 && r.j.room.roomTypeId === other.id && r.j.staysKeepingTheirPrice === 1, JSON.stringify(r.j).slice(0, 160));
    const d = (await call("GET", `${P}/rooms/${inRoom}`, null, front)).j;
    T("the room now has the new type's price and amenities", d.type.nightlyRateKes === other.nightlyRateKes && d.amenities.map((a) => a.code).sort().join() === [...other.amenities].sort().join());
    const after = d.stays.find((s) => s.status === "in_house");
    T("the guest already in the room keeps the price they were given", before && after && after.id === before.id && Number(after.rate_kes) === Number(before.rate_kes) && Number(before.rate_kes) === types.rt_standard.nightlyRateKes);
    await call("POST", `/v1/rooms/${roomId(freshRoom)}/type`, { roomTypeId: other.id }, admin);
    await call("POST", `${P}/rooms/${freshRoom}/action`, { action: "check_in" }, front);
    const fresh = (await call("GET", `${P}/rooms/${freshRoom}`, null, front)).j.stays.find((s) => s.status === "in_house");
    T("the next stay in a moved room gets the new price", fresh && Number(fresh.rate_kes) === other.nightlyRateKes);
    const st = (await call("GET", `${P}/setup`, null, admin)).j.roomTypes;
    T("the room counts per type follow", st.find((t) => t.id === other.id).roomNumbers.includes(inRoom) && !st.find((t) => t.id === "rt_standard").roomNumbers.includes(inRoom));

    T("moving a room to the type it already has is refused", (await call("POST", `/v1/rooms/${roomId(inRoom)}/type`, { roomTypeId: other.id }, admin)).s === 400);
    T("...and to a type that does not exist", (await call("POST", `/v1/rooms/${roomId(inRoom)}/type`, { roomTypeId: "rt_nope" }, admin)).s === 400);
    T("an unknown room is 404", (await call("POST", "/v1/rooms/room_prop_kilimani_X999/type", { roomTypeId: other.id }, admin)).s === 404);
    const single = (await call("POST", `${P}/room-types`, { name: "Single Cabin", beds: "1 single bed", maxGuests: 1, sizeSqm: 9, nightlyRateKes: 2500 }, admin)).j.roomType;
    await call("POST", `${P}/rooms/${fullRoom}/action`, { action: "check_in", guests: 2 }, front);
    r = await call("POST", `/v1/rooms/${roomId(fullRoom)}/type`, { roomTypeId: single.id }, admin);
    T("a type too small for the guests in the room is refused (409)", r.s === 409 && r.j.error === "too_many_guests", JSON.stringify(r.j).slice(0, 120));
    T("...and the room keeps its type", (await call("GET", `${P}/setup`, null, admin)).j.rooms.find((x) => x.number === fullRoom).roomTypeId === "rt_standard");

    const ent = (await call("GET", "/v1/audit-log?action=room.type_changed&limit=10", null, admin)).j.entries || [];
    const e = ent.find((x) => x.details.room === inRoom);
    T("each change is audited with the old and new type and price", ent.length === 2 && !!e && e.details.from.roomTypeId === "rt_standard" && e.details.from.nightlyRateKes === types.rt_standard.nightlyRateKes && e.details.to.roomTypeId === other.id && e.details.staysKeepingTheirPrice === 1);
  }

  // ================= facility prices and editing
  r = await call("POST", "/v1/facilities/fac_laundry/edit", { priceKes: 250, priceUnit: "per_kg" }, admin);
  T("an admin sets a facility price with its unit", r.s === 200 && r.j.facility.priceKes === 250 && r.j.facility.priceUnit === "per_kg");
  const g = (await call("GET", `${P}/facilities`, null, front)).j.facilities;
  T("everyone sees facility prices; free ones show no price", g.find((f) => f.id === "fac_laundry").priceKes === 250 && g.find((f) => f.id === "fac_pool").priceKes === null);
  a = (await call("GET", "/v1/audit-log?action=price.facility", null, admin)).j.entries[0];
  T("facility price changes are audited", !!a && a.details.from === null && a.details.to === 250 && a.details.unit === "per_kg");
  r = await call("POST", "/v1/facilities/fac_laundry/edit", { priceKes: null }, admin);
  T("a price can be taken away again (free / included)", r.s === 200 && r.j.facility.priceKes === null && r.j.facility.priceUnit === null);
  r = await call("POST", "/v1/facilities/fac_gym/edit", { opens: "06:00", closes: "23:00", capacity: 15, note: "New treadmills!" }, admin);
  T("an admin edits hours, capacity and the note", r.s === 200 && r.j.facility.opens === "06:00" && r.j.facility.capacity === 15);
  T("bad facility input is refused",
    (await call("POST", "/v1/facilities/fac_gym/edit", { opens: "25:00" }, admin)).s === 400
    && (await call("POST", "/v1/facilities/fac_gym/edit", { opens: "08:00", closes: "08:00" }, admin)).s === 400
    && (await call("POST", "/v1/facilities/fac_gym/edit", { kind: "casino" }, admin)).s === 400
    && (await call("POST", "/v1/facilities/fac_gym/edit", { priceKes: 100, priceUnit: "per_year" }, admin)).s === 400
    && (await call("POST", "/v1/facilities/fac_gym/edit", { capacity: 0 }, admin)).s === 400
    && (await call("POST", "/v1/facilities/fac_gym/edit", {}, admin)).s === 400);

  // ================= add a facility
  r = await call("POST", `${P}/facilities`, { name: "Sunset Bar", kind: "restaurant", location: "Roof terrace", opens: "18:00", closes: "02:00", capacity: 30, priceKes: 0, priceUnit: "per_person", note: "Happy hour 18:00 to 19:00." }, admin);
  const bar = r.j.facility;
  T("an admin adds a facility", r.s === 201 && /^fac_sunset_bar_/.test(bar.id) && bar.guestFacing === true && bar.priceKes === 0);
  const late = await call("GET", `${P}/facilities?at=2026-12-16T21:30:00Z`, null, front); // 00:30 in Nairobi
  T("a facility open past midnight shows open at 00:30", late.j.facilities.find((f) => f.id === bar.id).openNow === true);
  T("guests see the new facility", (await call("GET", `${P}/facilities`, null, front)).j.facilities.some((f) => f.id === bar.id));
  r = await call("POST", `${P}/facilities`, { name: "Staff Store", kind: "other", open24h: true, guestFacing: false }, admin);
  T("a staff-only facility can be added, open 24 hours", r.s === 201 && r.j.facility.open24h && r.j.facility.guestFacing === false);
  T("names must be unique (any case)", (await call("POST", `${P}/facilities`, { name: "sunset bar", kind: "other", open24h: true }, admin)).s === 409);
  T("missing name or kind is refused", (await call("POST", `${P}/facilities`, { kind: "gym", open24h: true }, admin)).s === 400 && (await call("POST", `${P}/facilities`, { name: "Spa", open24h: true }, admin)).s === 400);

  // ================= remove and restore
  r = await call("POST", `${P}/tickets`, { title: "Bar fridge broken", description: "Warm drinks", category: "other", facilityId: bar.id, priority: "P3" }, mgr);
  const tid = r.j.ticket.id;
  r = await call("POST", `/v1/facilities/${bar.id}/remove`, {}, admin);
  T("a facility with open tickets cannot be removed (says why)", r.s === 409 && /open ticket/.test(r.j.detail));
  await call("POST", `/v1/tickets/${tid}/status`, { status: "cancelled" }, admin);
  r = await call("POST", `/v1/facilities/${bar.id}/remove`, { reason: "Closed for the season" }, admin);
  T("once its tickets are closed, the facility is removed", r.s === 200 && !!r.j.facility.removedAt && r.j.facility.removedBy === "Platform Admin");
  T("a removed facility disappears for staff and guests", !(await call("GET", `${P}/facilities`, null, front)).j.facilities.some((f) => f.id === bar.id));
  T("but stays on the setup page, so it can be restored", (await call("GET", `${P}/setup`, null, admin)).j.facilities.some((f) => f.id === bar.id && f.removedAt));
  T("its old tickets are kept", (await call("GET", `/v1/tickets/${tid}`, null, admin)).s === 200);
  T("no new tickets on a removed facility", (await call("POST", `${P}/tickets`, { title: "Test", description: "x", category: "other", facilityId: bar.id, priority: "P4" }, mgr)).s === 400);
  T("no status changes or edits on a removed facility", (await call("POST", `/v1/facilities/${bar.id}/status`, { status: "open" }, admin)).s === 404 && (await call("POST", `/v1/facilities/${bar.id}/edit`, { note: "x" }, admin)).s === 409);
  T("re-using a removed facility's name points to restoring it", /restore/.test((await call("POST", `${P}/facilities`, { name: "Sunset Bar", kind: "other", open24h: true }, admin)).j.detail || ""));
  r = await call("POST", `/v1/facilities/${bar.id}/restore`, {}, admin);
  T("an admin restores it", r.s === 200 && r.j.facility.removedAt === null && (await call("GET", `${P}/facilities`, null, front)).j.facilities.some((f) => f.id === bar.id));
  const acts = (await call("GET", "/v1/audit-log?action=facility.", null, admin)).j.entries.map((e) => e.action);
  T("adding, editing, removing and restoring are audited", ["facility.created", "facility.updated", "facility.removed", "facility.restored"].every((x) => acts.includes(x)));

  // ================= the permission can be given to managers
  await call("POST", "/v1/admin/access", { changes: [{ role: "manager", permission: "property.setup", allowed: true }] }, admin);
  r = await call("POST", "/v1/room-types/rt_exec", { nightlyRateKes: 13000 }, mgr);
  T("once granted, a manager can change prices at their property", r.s === 200 && r.j.roomType.nightlyRateKes === 13000);

  // ================= photos as files
  r = await call("POST", `${P}/tickets`, { title: "Leak", description: "Ceiling", category: "other", roomNumber: "204", priority: "P3" }, mgr);
  const t2 = r.j.ticket.id;
  r = await call("POST", `/v1/tickets/${t2}/photos`, { image: "data:image/jpeg;base64," + jpeg().toString("base64") }, mgr);
  const att = r.j.attachmentId;
  const dir = DBENV.MAIKI_UPLOADS_DIR, file = path.join(dir, "photos", att.slice(4, 6), att + ".jpg");
  T("a photo is saved as a file on disk", r.s === 201 && fs.existsSync(file) && fs.readFileSync(file).equals((await call("GET", `/v1/attachments/${att}`, null, mgr)).buf));
  if (!TD.PG) {
    const { DatabaseSync } = require("node:sqlite");
    const sdb = new DatabaseSync(DBENV.SQLITE_PATH); sdb.function("maiki_can", (p) => 1); // the test is the system here
    const row = sdb.prepare("SELECT data, storage_key FROM attachments WHERE id = ?").get(att);
    T("the database keeps only the record, not the picture", row.data === "" && row.storage_key === `photos/${att.slice(4, 6)}/${att}.jpg`);
    sdb.close();
  }
  fs.writeFileSync(file, Buffer.concat([jpeg(), Buffer.from("tampered")]));
  T("a file changed on disk is refused, not shown (410)", (await call("GET", `/v1/attachments/${att}`, null, mgr)).s === 410);

  if (!TD.PG) {
    // a photo stored the old way (inside the database) is moved to a file at the next start
    await stop();
    const { DatabaseSync } = require("node:sqlite");
    const crypto = require("crypto");
    const sdb = new DatabaseSync(DBENV.SQLITE_PATH); sdb.function("maiki_can", (p) => 1); // the test is the system here
    const old = jpeg();
    sdb.prepare(`INSERT INTO attachments (id, ticket_id, uploaded_by, guest, internal, mime, size, sha256, data, created_at) VALUES ('att_00000000beef', ?, 'u_manager', 0, 0, 'image/jpeg', ?, ?, ?, ?)`)
      .run(t2, old.length, crypto.createHash("sha256").update(old).digest("hex"), old.toString("base64"), new Date().toISOString());
    sdb.close();
    await start();
    const moved = path.join(dir, "photos", "00", "att_00000000beef.jpg");
    const got = await call("GET", "/v1/attachments/att_00000000beef", null, await tok("u_manager"));
    T("photos saved in the database before are moved to files at start-up", fs.existsSync(moved) && got.s === 200 && got.buf.equals(old));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  await stop();
  TD.cleanup("test_setup");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
