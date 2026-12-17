// People (admin) and housekeeping cleaning: add / change / switch off accounts with immediate effect;
// housekeepers record room and facility cleaning, which everyone (guests included) can see.
// Usage: node --no-warnings test/test_people.js
const http = require("http");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4290;
const ENV = { ...process.env, ...TD.fresh("test_people"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const P = "/v1/properties/prop_kilimani";
const U = "/v1/admin/users";

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const admin = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), hk = await tok("u_housekeeping"), tech = await tok("u_technician");

  // ================= people
  let r = await call("GET", U, null, admin);
  T("admins list everyone with role, property and status", r.s === 200 && r.j.users.length >= 9 && r.j.users.some((u) => u.id === "u_housekeeping" && u.propertyName === "Kilimani Residence" && u.disabled === false) && r.j.properties.length >= 1);
  T("only admins manage people", (await call("GET", U, null, mgr)).s === 403 && (await call("POST", U, { name: "Eve", role: "admin" }, mgr)).s === 403);

  r = await call("POST", U, { name: "Mary Wanjiku", role: "housekeeping", propertyId: "prop_kilimani", phone: "0712 345 678" }, admin);
  T("an admin adds a person and gets a one-time temporary password", r.s === 201 && r.j.user.id === "u_mary_wanjiku" && r.j.user.mustChangePassword && typeof r.j.temporaryPassword === "string" && r.j.temporaryPassword.length >= 10, r.j.user && r.j.user.id);
  T("the phone is stored masked in lists", r.j.user && /^\+254.+678$/.test(r.j.user.phone || "") && !/345/.test(r.j.user.phone), r.j.user && r.j.user.phone);
  const mary = r.j.user.id, maryPw = r.j.temporaryPassword;
  r = await call("POST", "/v1/auth/login", { userId: mary, password: maryPw });
  T("the new person signs in with it and must choose their own password", r.s === 200 && r.j.mustChangePassword === true && r.j.role === "housekeeping");
  T("a second person with the same name gets their own ID", (await call("POST", U, { name: "Mary Wanjiku", role: "frontdesk", propertyId: "prop_kilimani" }, admin)).j.user.id === "u_mary_wanjiku_2");
  T("a chosen user ID that is taken is refused (409)", (await call("POST", U, { name: "X Y", role: "frontdesk", propertyId: "prop_kilimani", userId: "u_frontdesk" }, admin)).s === 409);
  T("bad input is refused: guest role, missing property, bad phone, bad ID",
    (await call("POST", U, { name: "G", role: "guest", propertyId: "prop_kilimani" }, admin)).s === 400
    && (await call("POST", U, { name: "No Place", role: "frontdesk" }, admin)).s === 400
    && (await call("POST", U, { name: "Bad Phone", role: "frontdesk", propertyId: "prop_kilimani", phone: "12" }, admin)).s === 400
    && (await call("POST", U, { name: "Bad Id", role: "frontdesk", propertyId: "prop_kilimani", userId: "DROP TABLE" }, admin)).s === 400);
  // An admin with a property is a property admin; without one, a super admin (see test_properties.js).
  T("an admin given a property becomes that property's admin", (await call("POST", U, { name: "Second Admin", role: "admin", propertyId: "prop_kilimani" }, admin)).j.user.propertyId === "prop_kilimani");

  // a role change ends the old sign-ins (new powers need a fresh sign-in; a stolen token never gains them)
  let maryTok = await tok(mary);
  T("before: a housekeeper cannot check guests in", (await call("POST", `${P}/rooms/109/action`, { action: "check_in" }, maryTok)).s === 403);
  r = await call("POST", `${U}/${mary}`, { role: "frontdesk", name: "Mary W." }, admin);
  T("an admin changes the role and name", r.s === 200 && r.j.user.role === "frontdesk" && r.j.user.name === "Mary W.");
  const stale = await call("GET", "/v1/me", null, maryTok);
  T("a role change signs the person out everywhere (old token revoked)", stale.s === 401 && stale.j.error === "session_revoked");
  maryTok = await tok(mary);
  T("the new role applies on the next sign-in", (await call("GET", "/v1/me", null, maryTok)).j.role === "frontdesk" && (await call("GET", `${P}/network/links`, null, maryTok)).s === 200);

  // switch off / on
  r = await call("POST", `${U}/${mary}/disable`, {}, admin);
  T("switching an account off signs them out at once", r.s === 200 && r.j.user.disabled && (await call("GET", "/v1/me", null, maryTok)).s === 401);
  T("a switched-off account cannot sign in or refresh", !(await call("POST", "/v1/auth/login", { userId: mary })).j.token && (await call("POST", "/v1/auth/refresh", {}, maryTok)).s === 401);
  T("a switched-off account is not offered on the demo sign-in list", !(await call("GET", "/v1/auth/dev-users")).j.users.some((u) => u.id === mary));
  T("switching on again lets them sign in", (await call("POST", `${U}/${mary}/enable`, {}, admin)).s === 200 && !!(await tok(mary)));

  // rails
  T("you cannot switch yourself off or change your own role", (await call("POST", `${U}/u_admin/disable`, {}, admin)).s === 400 && (await call("POST", `${U}/u_admin`, { role: "manager" }, admin)).s === 400);
  const second = (await call("GET", U, null, admin)).j.users.find((u) => u.name === "Second Admin").id;
  T("another admin can be switched off while one remains", (await call("POST", `${U}/${second}/disable`, {}, admin)).s === 200);
  const log = (await call("GET", "/v1/audit-log?action=user.", null, admin)).j.entries.map((e) => e.action);
  T("every account change is audited", ["user.created", "user.updated", "user.disabled", "user.enabled"].every((a) => log.includes(a)));

  // ================= cleaning: rooms
  const board = async () => (await call("GET", `${P}/rooms`, null, hk)).j.rooms;
  let room = (await board()).find((x) => x.state === "cleaning");
  T("there is a room waiting for cleaning", !!room, room && room.number);
  r = await call("POST", `${P}/rooms/${room.number}/action`, { action: "start_cleaning" }, hk);
  T("a housekeeper starts cleaning a room", r.s === 200 && r.j.room.state === "cleaning" && !!r.j.room.cleaningStartedAt);
  let b = (await board()).find((x) => x.number === room.number);
  T("the board shows who is cleaning it", b.cleaningBy === "Grace (Housekeeping)", b.cleaningBy);
  r = await call("POST", `${P}/rooms/${room.number}/action`, { action: "mark_clean" }, hk);
  b = (await board()).find((x) => x.number === room.number);
  T("finishing makes it ready and records when and by whom", r.s === 200 && b.state === "vacant" && !b.cleaningStartedAt && b.lastCleanedBy === "Grace (Housekeeping)" && !!b.lastCleanedAt);
  r = await call("POST", `${P}/rooms/${room.number}/action`, { action: "needs_cleaning" }, hk);
  T("a housekeeper can send an empty room back for cleaning", r.s === 200 && r.j.room.state === "cleaning");
  const occ = (await board()).find((x) => x.state === "occupied");
  r = await call("POST", `${P}/rooms/${occ.number}/action`, { action: "service_done" }, hk);
  b = (await board()).find((x) => x.number === occ.number);
  T("servicing an occupied room keeps the guest in and records it", r.s === 200 && b.state === "occupied" && b.lastCleanedBy === "Grace (Housekeeping)");
  T("cleaning steps follow the room's state (409 otherwise)", (await call("POST", `${P}/rooms/${occ.number}/action`, { action: "start_cleaning" }, hk)).s === 409 && (await call("POST", `${P}/rooms/${occ.number}/action`, { action: "needs_cleaning" }, hk)).s === 409);
  T("a technician cannot record cleaning", (await call("POST", `${P}/rooms/${occ.number}/action`, { action: "service_done" }, tech)).s === 403);
  const detail = (await call("GET", `${P}/rooms/${occ.number}`, null, front)).j.room;
  T("the room panel shows the last clean", detail.lastCleanedBy === "Grace (Housekeeping)" && !!detail.lastCleanedAt);

  // ================= cleaning: facilities
  r = await call("POST", "/v1/facilities/fac_pool/cleaning", { step: "start" }, hk);
  T("a housekeeper starts cleaning a facility", r.s === 200 && r.j.facility.cleaningNow === true && r.j.facility.cleaningBy === "Grace (Housekeeping)", r.j.facility && r.j.facility.cleaningBy);
  const fl = (await call("GET", `${P}/facilities`, null, hk)).j.facilities.find((f) => f.id === "fac_pool");
  T("staff see who is cleaning it; the facility stays open", fl.cleaningNow && fl.cleaningBy === "Grace (Housekeeping)" && fl.status === "open");
  const code = (await call("POST", `${P}/rooms/204/access-code`, { hours: 2 }, front)).j.code;
  const guest = (await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "204", code })).j.token;
  const gf = (await call("GET", `${P}/facilities`, null, guest)).j.facilities.find((f) => f.id === "fac_pool");
  T("guests see 'being cleaned' but not who", gf.cleaningNow === true && gf.cleaningBy === undefined);
  r = await call("POST", "/v1/facilities/fac_pool/cleaning", { step: "done" }, hk);
  T("finishing records the clean", r.s === 200 && r.j.facility.cleaningNow === false && !!r.j.facility.lastCleanedAt);
  T("housekeeping still cannot open or close facilities", (await call("POST", "/v1/facilities/fac_pool/status", { status: "closed" }, hk)).s === 403);
  T("a technician cannot record facility cleaning; bad steps are refused", (await call("POST", "/v1/facilities/fac_pool/cleaning", { step: "start" }, tech)).s === 403 && (await call("POST", "/v1/facilities/fac_pool/cleaning", { step: "sparkle" }, hk)).s === 400);
  const clog = (await call("GET", "/v1/audit-log?actor=u_housekeeping", null, admin)).j.entries.map((e) => e.action);
  T("cleaning is audited", ["room.start_cleaning", "room.mark_clean", "room.service_done", "facility.cleaning_started", "facility.cleaned"].every((a) => clog.includes(a)), clog.join(","));

  srv.kill("SIGKILL");
  await new Promise((res) => setTimeout(res, 400));
  console.log(`\n${pass} passed, ${fail} failed`);
  try { TD.cleanup("test_people"); } catch { /* Windows may still hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
