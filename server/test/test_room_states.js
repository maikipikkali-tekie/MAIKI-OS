// Room states and the front-desk / housekeeping actions: book, check in, check out, mark clean, maintenance.
// Usage: node --no-warnings test/test_room_states.js
// Seeded rooms used here: 109 vacant, 106 cleaning, 101 occupied, 203 maintenance, 209 vacant.
const http = require("http");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4250;
const ENV = { ...process.env, ...TD.fresh("test_room_states"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const R = "/v1/properties/prop_kilimani/rooms";
const inHours = (h) => new Date(Date.now() + h * 3600000).toISOString();

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const front = await tok("u_frontdesk"), mgr = await tok("u_manager"), admin = await tok("u_admin"), tech = await tok("u_technician"), hk = await tok("u_housekeeping");
  const act = (n, action, token, extra = {}) => call("POST", `${R}/${n}/action`, { action, ...extra }, token);
  const board = async () => (await call("GET", R, null, front)).j;
  const roomOf = async (n) => (await board()).rooms.find((r) => r.number === n);

  // ---- the board
  T("a housekeeping account exists and can sign in", !!hk);
  let b = await board();
  T("every room carries a display state", b.rooms.length === 40 && b.rooms.every((r) => ["occupied", "booked", "vacant", "cleaning", "maintenance"].includes(r.state)));
  T("summary counts all five display states", b.summary.length === 5 && b.summary.reduce((a, s) => a + s.count, 0) === 40);
  T("rooms show their type name", (await roomOf("204")).typeName === "Standard Studio");
  T("device problems are counted per room (203 TV offline)", (await roomOf("203")).deviceIssues === 1 && (await roomOf("101")).deviceIssues === 0);
  await call("POST", "/v1/properties/prop_kilimani/tickets", { category: "network", priority: "P3", title: "Wi-Fi slow in 204", roomNumber: "204" }, front);
  T("open tickets are counted per room", (await roomOf("204")).openTickets === 1);

  // ---- booking
  let r = await act("109", "book", front, { arrivalAt: inHours(-5) });
  T("a booking in the past is refused", r.s === 400);
  r = await act("109", "book", front, { arrivalAt: "not a date" });
  T("a booking needs a real date", r.s === 400);
  r = await act("109", "book", front, { arrivalAt: inHours(24 * 400) });
  T("a booking more than a year out is refused", r.s === 400);
  const arrival = inHours(20);
  r = await act("109", "book", front, { arrivalAt: arrival });
  T("front desk books a vacant room", r.s === 200 && r.j.room.state === "booked" && r.j.room.arrivalAt === arrival, JSON.stringify(r.j).slice(0, 120));
  b = await board();
  T("booked rooms are counted separately", b.summary.find((s) => s.status === "booked").count === 1);
  T("room detail shows the booking", (await call("GET", `${R}/109`, null, front)).j.room.state === "booked");
  r = await act("109", "check_out", front);
  T("you cannot check out of a booked room (409)", r.s === 409 && r.j.error === "invalid_transition", r.j.detail);
  r = await act("109", "cancel_booking", front);
  T("front desk cancels a booking", r.s === 200 && r.j.room.state === "vacant" && r.j.room.arrivalAt === null);
  r = await act("109", "cancel_booking", front);
  T("cancelling with no booking is refused", r.s === 409);

  // ---- check in, check out, clean
  await act("109", "book", front, { arrivalAt: inHours(2) });
  r = await act("109", "check_in", tech);
  T("a technician cannot check guests in (403)", r.s === 403);
  r = await act("109", "check_in", front);
  T("check-in makes the room occupied and clears the booking", r.s === 200 && r.j.room.state === "occupied" && r.j.room.arrivalAt === null && !!r.j.room.statusChangedAt);
  r = await act("109", "check_in", front);
  T("checking in twice is refused", r.s === 409);
  const code = await call("POST", `${R}/109/access-code`, { hours: 24 }, front);
  T("guest code works while the guest is staying", (await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "109", code: code.j.code })).s === 200);
  r = await act("109", "check_out", front);
  T("check-out sends the room to cleaning", r.s === 200 && r.j.room.state === "cleaning");
  T("check-out cancels the guest's room code", (await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "109", code: code.j.code })).s === 401);
  r = await act("109", "book", hk, { arrivalAt: inHours(5) });
  T("housekeeping cannot take bookings", r.s === 403);
  r = await act("109", "book", front, { arrivalAt: inHours(5) });
  T("a room still being cleaned can be booked (and stays 'cleaning')", r.s === 200 && r.j.room.state === "cleaning" && !!r.j.room.arrivalAt);
  r = await act("109", "mark_clean", hk);
  T("housekeeping marks it clean; with a booking it becomes 'booked'", r.s === 200 && r.j.room.state === "booked");
  r = await act("106", "mark_clean", hk);
  T("a clean room with no booking becomes vacant", r.s === 200 && r.j.room.state === "vacant");
  r = await act("101", "mark_clean", hk);
  T("an occupied room cannot be marked clean", r.s === 409);

  // ---- maintenance (Joel is a Maiki technician: he reaches Kilimani once sent to a job there)
  T("a technician not sent here cannot touch the rooms", [403, 404].includes((await act("209", "start_maintenance", tech)).s));
  const job = (await call("POST", "/v1/properties/prop_kilimani/tickets", { title: "Shower leaking in 209", category: "other", roomNumber: "209" }, front)).j.ticket;
  T("the manager sends Joel to the job", (await call("POST", `/v1/tickets/${job.id}/dispatch`, { technicianId: "u_technician" }, mgr)).s === 200);
  r = await act("101", "start_maintenance", tech);
  T("an occupied room cannot be put under maintenance", r.s === 409);
  r = await act("209", "start_maintenance", tech);
  T("a technician puts a vacant room under maintenance", r.s === 200 && r.j.room.state === "maintenance");
  r = await act("209", "check_in", front);
  T("you cannot check in to a room under maintenance", r.s === 409);
  r = await act("209", "end_maintenance", hk);
  T("housekeeping cannot end maintenance", r.s === 403);
  r = await act("209", "end_maintenance", tech);
  T("ending maintenance sends the room to cleaning", r.s === 200 && r.j.room.state === "cleaning");

  // ---- bad requests and other properties
  T("an unknown action is refused (400)", (await act("101", "teleport", front)).s === 400);
  T("an unknown room is 404", (await act("999", "check_in", front)).s === 404);
  T("no token is 401", (await call("POST", `${R}/101/action`, { action: "check_out" })).s === 401);
  T("another property is refused (403)", (await call("POST", "/v1/properties/prop_other/rooms/101/action", { action: "check_out" }, mgr)).s === 403);
  T("admin can act on any property's room", (await act("101", "check_out", admin)).s === 200);

  // ---- undo (lib/undo.js): your own routine change, once, for a short while, only if nobody changed it since
  const before209 = await roomOf("209");
  r = await act("209", "mark_clean", hk);
  T("a routine change offers an undo token", r.s === 200 && typeof r.j.undo === "string" && r.j.undoMs > 0);
  const tok209 = r.j.undo;
  T("someone else cannot use your undo (404)", (await call("POST", "/v1/undo", { token: tok209 }, front)).s === 404);
  r = await call("POST", "/v1/undo", { token: tok209 }, hk);
  const after209 = await roomOf("209");
  T("undo puts the room back exactly (state and last cleaned)", r.s === 200 && after209.state === "cleaning" && after209.lastCleanedAt === before209.lastCleanedAt, JSON.stringify(r.j));
  T("an undo token works only once", (await call("POST", "/v1/undo", { token: tok209 }, hk)).s === 404);
  T("a made-up token is refused", (await call("POST", "/v1/undo", { token: "nope" }, hk)).s === 404);
  r = await act("209", "mark_clean", hk);
  const tok2 = r.j.undo;
  await act("209", "check_in", front);
  r = await call("POST", "/v1/undo", { token: tok2 }, hk);
  T("undo is refused when someone changed the room since (409)", r.s === 409 && (await roomOf("209")).state === "occupied");
  r = await act("209", "check_out", front);
  T("check-out cannot be undone (it ends the guest's room code)", r.s === 200 && !r.j.undo);
  const fac = (await call("GET", "/v1/properties/prop_kilimani/facilities", null, hk)).j.facilities[0];
  r = await call("POST", `/v1/facilities/${fac.id}/cleaning`, { step: "done" }, hk);
  const facUndo = await call("POST", "/v1/undo", { token: r.j.undo }, hk);
  const facAfter = (await call("GET", "/v1/properties/prop_kilimani/facilities", null, hk)).j.facilities.find((f) => f.id === fac.id);
  T("facility cleaning can be undone", r.s === 200 && facUndo.s === 200 && facAfter.lastCleanedAt === fac.lastCleanedAt);
  T("guests cannot call undo", (await call("POST", "/v1/undo", { token: "x" })).s === 401);

  // ---- audit
  const log = (await call("GET", "/v1/audit-log", null, admin)).j.entries.map((e) => e.action);
  T("every room action is in the audit log", ["room.book", "room.cancel_booking", "room.check_in", "room.check_out", "room.mark_clean", "room.start_maintenance", "room.end_maintenance"].every((a) => log.includes(a)));
  T("undos are in the audit log", log.includes("change.undone"));

  srv.kill("SIGKILL");
  await new Promise((res) => setTimeout(res, 400));
  console.log(`\n${pass} passed, ${fail} failed`);
  try { TD.cleanup("test_room_states"); } catch { /* Windows may still hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
