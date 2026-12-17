// Routine maintenance: a due schedule raises exactly one ticket; nothing piles up while the last job is open;
// missed rounds after downtime give one ticket, not many; pause / resume / delete; only people with
// "Prices & setup" manage them; another property can neither see nor change them.
// Usage: node --no-warnings test/test_schedules.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4400;
const ENV = { ...process.env, ...TD.fresh("test_schedules"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000", MAIKI_SCHEDULE_INTERVAL_MS: "300" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 86400000;
const K = "/v1/properties/prop_kilimani";
let srv;

(async () => {
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), lead = await tok("u_l1_lead");
  const routine = async (title) => (await call("GET", `${K}/tickets?limit=100`, null, sup)).j.tickets.filter((t) => t.title === `Routine: ${title}`);
  const sched = async (id) => (await call("GET", `${K}/schedules`, null, sup)).j.schedules.find((x) => x.id === id);

  // ---- who may
  T("needs a sign-in", (await call("GET", `${K}/schedules`)).s === 401);
  T("front desk cannot see routine jobs", (await call("GET", `${K}/schedules`, null, front)).s === 403);
  T("a manager cannot either, unless given Prices & setup", (await call("POST", `${K}/schedules`, { title: "x", category: "other", everyDays: 7 }, mgr)).s === 403);
  let r = await call("GET", `${K}/schedules`, null, sup);
  T("an admin sees the list", r.s === 200 && Array.isArray(r.j.schedules) && r.j.priorities.includes("P3"));

  // ---- checks on what is typed
  const base = { title: "Clean AC filters", category: "other", priority: "P3", everyDays: 30, roomNumber: "204" };
  T("every 0 days is refused", (await call("POST", `${K}/schedules`, { ...base, everyDays: 0 }, sup)).s === 400);
  T("an unknown room is refused", (await call("POST", `${K}/schedules`, { ...base, roomNumber: "999" }, sup)).s === 400);
  T("a room and a facility together is refused", (await call("POST", `${K}/schedules`, { ...base, facilityId: "fac_pool" }, sup)).s === 400);
  T("P1 is not a routine priority", (await call("POST", `${K}/schedules`, { ...base, priority: "P1" }, sup)).s === 400);

  // ---- a due schedule raises one ticket
  r = await call("POST", `${K}/schedules`, { ...base, firstDue: new Date(Date.now() - 60000).toISOString() }, sup);
  T("an admin adds a routine job that is due now", r.s === 201 && r.j.schedule.everyDays === 30);
  const s1 = r.j.schedule;
  await sleep(1500);
  let ts = await routine("Clean AC filters");
  T("the sweep raises exactly one ticket for it", ts.length === 1 && ts[0].roomNumber === "204" && ts[0].priority === "P3", String(ts.length));
  let now = await sched(s1.id);
  T("the next round moves a month on", new Date(now.nextDue).getTime() > Date.now() + 29 * DAY && now.lastTicket && now.lastTicket.id === ts[0].id);
  await sleep(1000);
  T("later sweeps do not raise it again", (await routine("Clean AC filters")).length === 1);

  // ---- the last job still open: skip this round instead of piling up
  await call("POST", `/v1/schedules/${s1.id}`, { nextDue: new Date(Date.now() - 1000).toISOString() }, sup);
  await sleep(1200);
  T("while last round's job is open, no second ticket is raised", (await routine("Clean AC filters")).length === 1);
  T("...and the round still moves on", new Date((await sched(s1.id)).nextDue).getTime() > Date.now());
  await call("POST", `/v1/tickets/${ts[0].id}/status`, { status: "in_progress" }, lead);
  await call("POST", `/v1/tickets/${ts[0].id}/status`, { status: "resolved", resolutionCode: "fixed" }, lead);
  await call("POST", `/v1/schedules/${s1.id}`, { nextDue: new Date(Date.now() - 1000).toISOString() }, sup);
  await sleep(1200);
  T("once the last job is done, the next round raises a new ticket", (await routine("Clean AC filters")).length === 2);

  // ---- downtime: several missed rounds give one ticket
  r = await call("POST", `${K}/schedules`, { title: "Test the generator", category: "power", priority: "P4", everyDays: 3, firstDue: new Date(Date.now() - 10 * DAY).toISOString() }, sup);
  const s2 = r.j.schedule;
  await sleep(1500);
  T("three missed rounds raise one ticket, not three", (await routine("Test the generator")).length === 1);
  const nd = new Date((await sched(s2.id)).nextDue).getTime();
  T("...and the next round is the next one after now", nd > Date.now() && nd <= Date.now() + 3 * DAY);
  T("a property-wide job has no room", (await routine("Test the generator"))[0].roomNumber === null);

  // ---- pause, resume, delete
  r = await call("POST", `${K}/schedules`, { title: "Flush water heaters", category: "other", everyDays: 14, firstDue: new Date(Date.now() + DAY).toISOString() }, sup);
  const s3 = r.j.schedule;
  r = await call("POST", `/v1/schedules/${s3.id}`, { active: false, nextDue: new Date(Date.now() - 1000).toISOString() }, sup);
  T("an admin pauses a routine job", r.s === 200 && r.j.schedule.active === false);
  await sleep(1000);
  T("a paused job raises nothing when due", (await routine("Flush water heaters")).length === 0);
  await call("POST", `/v1/schedules/${s3.id}`, { active: true }, sup);
  await sleep(1000);
  T("resumed, it raises its ticket", (await routine("Flush water heaters")).length === 1);
  T("active must be true or false", (await call("POST", `/v1/schedules/${s3.id}`, { active: "yes" }, sup)).s === 400);
  r = await call("POST", `/v1/schedules/${s3.id}/delete`, {}, sup);
  T("an admin deletes it", r.s === 200 && !(await sched(s3.id)));
  T("the ticket it raised is kept", (await routine("Flush water heaters")).length === 1);
  T("a deleted job cannot be changed", (await call("POST", `/v1/schedules/${s3.id}`, { active: true }, sup)).s === 404);

  // ---- another property
  r = await call("POST", "/v1/properties", { name: "Schedules Test Hotel", kind: "hotel", city: "Nairobi", starter: { floors: 1, roomsPerFloor: 4, nightlyRateKes: 9000 } }, sup);
  const W = r.j.property.id;
  const wAdmin = await tok((await call("POST", "/v1/admin/users", { name: "Wambui Admin", role: "admin", propertyId: W }, sup)).j.user.id);
  T("another property's admin cannot list Kilimani's routine jobs", (await call("GET", `${K}/schedules`, null, wAdmin)).s === 404);
  T("...nor pause one", (await call("POST", `/v1/schedules/${s1.id}`, { active: false }, wAdmin)).s === 404);
  T("...nor delete one", (await call("POST", `/v1/schedules/${s1.id}/delete`, {}, wAdmin)).s === 404);
  T("...nor point their own at a Kilimani facility", (await call("POST", `/v1/properties/${W}/schedules`, { title: "Pool pump", category: "other", everyDays: 7, facilityId: "fac_pool" }, wAdmin)).s === 400);
  T("their own list starts empty", (await call("GET", `/v1/properties/${W}/schedules`, null, wAdmin)).j.schedules.length === 0);

  // ---- audit
  const audit = (await call("GET", "/v1/audit-log?action=schedule.&limit=100", null, sup)).j.entries || [];
  T("adding, running, pausing and deleting are audited", ["schedule.created", "schedule.ran", "schedule.paused", "schedule.deleted"].every((a) => audit.some((e) => e.action === a)));

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  await sleep(400);
  try { TD.cleanup("test_schedules"); } catch { /* Windows may hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
