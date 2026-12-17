// Maiki technicians and dispatch: technicians belong to Maiki OS, not a property. A manager, property admin,
// super admin or service-desk lead sends one to a ticket; the technician reaches that property until the job
// is resolved, closed, handed to someone else or they are recalled. Admins see all tickets in one view.
// Usage: node --no-warnings test/test_dispatch.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4350;
const DBENV = TD.fresh("test_dispatch");
const ENV = { ...process.env, ...DBENV, PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const W_ID = "prop_watervibe_hotel", W = `/v1/properties/${W_ID}`;
let srv;

(async () => {
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), kMgr = await tok("u_manager"), joel = await tok("u_technician"), lead = await tok("u_l1_lead");

  // ---- technicians are Maiki staff
  let r = await call("GET", "/v1/me", null, joel);
  T("technicians belong to Maiki OS, not a property", r.j.propertyId === null && r.j.role === "technician");
  await call("POST", "/v1/properties", { name: "WaterVibe Hotel", kind: "hotel", city: "Nairobi", links: ["safaricom"], starter: { floors: 2, roomsPerFloor: 4, nightlyRateKes: 12000 } }, sup);
  const mk = async (name, role, propertyId = W_ID) => (await call("POST", "/v1/admin/users", { name, role, propertyId }, sup)).j.user.id;
  const wMgr = await tok(await mk("Wanjiku Manager", "manager")), wFront = await tok(await mk("Peter Desk", "frontdesk")), wAdminId = await mk("Wv Property Admin", "admin"), wAdmin = await tok(wAdminId);
  r = await call("POST", "/v1/admin/users", { name: "Musa Fundi", role: "technician", propertyId: W_ID }, sup);
  T("a new technician is created as Maiki staff even if a property is given", r.s === 201 && r.j.user.propertyId === null);
  const musa = r.j.user.id;
  T("a property admin cannot hire technicians", (await call("POST", "/v1/admin/users", { name: "Own Fundi", role: "technician" }, wAdmin)).s === 403);

  // ---- before dispatch
  const t = (await call("POST", `${W}/tickets`, { title: "No hot water in 203", category: "power", roomNumber: "203", priority: "P2" }, wFront)).j.ticket;
  T("a WaterVibe ticket is raised", !!t && t.propertyName === "WaterVibe Hotel" && t.dispatch === null);
  T("Joel cannot see it or the property before being sent", (await call("GET", `/v1/tickets/${t.id}`, null, joel)).s === 404 && [403, 404].includes((await call("GET", `${W}/rooms/203`, null, joel)).s));
  T("his queue is empty, not an error", (await call("GET", "/v1/support/queue?mine=1", null, joel)).j.tickets.length === 0);

  // ---- the pool and who may dispatch
  r = await call("GET", "/v1/technicians", null, wMgr);
  T("managers see the Maiki technician pool", r.s === 200 && r.j.technicians.some((x) => x.id === "u_technician" && x.activeJobs === 0) && r.j.technicians.some((x) => x.id === musa));
  T("front desk does not", (await call("GET", "/v1/technicians", null, wFront)).s === 403);
  T("front desk cannot send a technician", (await call("POST", `/v1/tickets/${t.id}/dispatch`, { technicianId: "u_technician" }, wFront)).s === 403);
  T("another property's manager cannot (the ticket does not exist for them)", (await call("POST", `/v1/tickets/${t.id}/dispatch`, { technicianId: "u_technician" }, kMgr)).s === 404);
  T("only real Maiki technicians can be sent", (await call("POST", `/v1/tickets/${t.id}/dispatch`, { technicianId: "u_frontdesk" }, wMgr)).s === 400);

  // ---- dispatch
  r = await call("POST", `/v1/tickets/${t.id}/dispatch`, { technicianId: "u_technician", note: "Check the boiler on floor 2" }, wMgr);
  T("the property's manager sends Joel", r.s === 200 && r.j.ticket.assigneeId === "u_technician" && r.j.ticket.status === "assigned" && r.j.ticket.dispatch.technicianName === "Joel (Technician)" && r.j.ticket.dispatch.byName === "Wanjiku Manager");
  T("sending him twice is refused", (await call("POST", `/v1/tickets/${t.id}/dispatch`, { technicianId: "u_technician" }, wMgr)).s === 409);
  r = await call("GET", "/v1/support/queue?mine=1", null, joel);
  T("the job is in Joel's queue with its property", r.j.tickets.some((x) => x.id === t.id && x.propertyName === "WaterVibe Hotel"));
  T("Joel can open the job and its room", (await call("GET", `/v1/tickets/${t.id}`, null, joel)).s === 200 && (await call("GET", `${W}/rooms/203`, null, joel)).s === 200);
  T("...but not Kilimani's rooms or tickets", [403, 404].includes((await call("GET", "/v1/properties/prop_kilimani/rooms", null, joel)).s));
  T("the pool shows where he is", (await call("GET", "/v1/technicians", null, wMgr)).j.technicians.find((x) => x.id === "u_technician").at.join() === "WaterVibe Hotel");
  // ---- on my way / arrived
  T("only the technician sent can say he is on the way", (await call("POST", `/v1/tickets/${t.id}/progress`, { step: "on_the_way" }, wMgr)).s === 403);
  T("an unknown step is refused", (await call("POST", `/v1/tickets/${t.id}/progress`, { step: "teleported" }, joel)).s === 400);
  r = await call("POST", `/v1/tickets/${t.id}/progress`, { step: "on_the_way" }, joel);
  T("Joel says he is on the way: it shows on the ticket", r.s === 200 && !!r.j.ticket.dispatch.onWayAt && !r.j.ticket.dispatch.arrivedAt && r.j.ticket.status === "assigned");
  const told = (await call("GET", "/v1/me/inbox", null, wMgr)).j.items;
  T("the manager who sent him and the front desk are told", told.some((x) => x.kind === "tech_on_the_way" && /Joel.*on the way to room 203/.test(x.title)) && (await call("GET", "/v1/me/inbox", null, wFront)).j.items.some((x) => x.kind === "tech_on_the_way"));
  r = await call("POST", `/v1/tickets/${t.id}/progress`, { step: "arrived" }, joel);
  T("arriving starts the work", r.s === 200 && !!r.j.ticket.dispatch.arrivedAt && r.j.ticket.status === "in_progress");
  T("both steps are in the ticket's history", (await call("GET", `/v1/tickets/${t.id}`, null, wMgr)).j.timeline.filter((e) => e.meta && e.meta.progress).length === 2);
  T("he works it: notes, puts the room under maintenance",
    (await call("POST", `/v1/tickets/${t.id}/comments`, { body: "Boiler element replaced" }, joel)).s === 201
    && (await call("POST", `${W}/rooms/203/action`, { action: "start_maintenance" }, joel)).s === 200);
  r = await call("POST", `/v1/tickets/${t.id}/status`, { status: "resolved", resolutionCode: "hardware_replaced" }, joel);
  T("resolving ends the dispatch", r.s === 200 && r.j.ticket.dispatch === null);
  T("...and Joel loses WaterVibe at once", (await call("GET", `/v1/tickets/${t.id}`, null, joel)).s === 404 && [403, 404].includes((await call("GET", `${W}/rooms/203`, null, joel)).s));
  r = await call("GET", "/v1/audit-log?action=ticket.dispatched", null, sup);
  T("dispatch is audited", r.j.entries.some((e) => e.details.ticketId === t.id && e.details.technicianId === "u_technician"));

  // ---- recall and hand-over
  const t2 = (await call("POST", `${W}/tickets`, { title: "TV no signal in 104", category: "tv_media", roomNumber: "104" }, wFront)).j.ticket;
  T("the service-desk lead can send technicians anywhere", (await call("POST", `/v1/tickets/${t2.id}/dispatch`, { technicianId: "u_technician" }, lead)).s === 200);
  r = await call("POST", `/v1/tickets/${t2.id}/dispatch`, { technicianId: musa }, wAdmin);
  T("the property admin hands the job to Musa", r.s === 200 && r.j.ticket.dispatch.technicianId === musa);
  T("Joel loses it, Musa has it", (await call("GET", `/v1/tickets/${t2.id}`, null, joel)).s === 404 && (await call("GET", `/v1/tickets/${t2.id}`, null, await tok(musa))).s === 200);
  r = await call("POST", `/v1/tickets/${t2.id}/recall`, null, wMgr);
  T("recalling sends the job back to waiting", r.s === 200 && r.j.ticket.dispatch === null && r.j.ticket.assigneeId === null && r.j.ticket.status === "new");
  T("Musa loses access", (await call("GET", `/v1/tickets/${t2.id}`, null, await tok(musa))).s === 404);
  T("recalling with nobody sent is refused", (await call("POST", `/v1/tickets/${t2.id}/recall`, null, wMgr)).s === 409);
  T("recalls are audited", (await call("GET", "/v1/audit-log?action=ticket.recalled", null, sup)).j.entries.length === 1);

  // ---- a restart keeps active dispatches
  await call("POST", `/v1/tickets/${t2.id}/dispatch`, { technicianId: "u_technician" }, wMgr);
  await call("POST", `/v1/tickets/${t2.id}/progress`, { step: "on_the_way" }, joel);
  srv.kill("SIGKILL"); await new Promise((res) => setTimeout(res, 300));
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  await TD.waitReady(PORT);
  r = await call("GET", `/v1/tickets/${t2.id}`, null, await tok("u_technician"));
  T("after a restart the dispatch still holds, with his progress", r.s === 200 && !!r.j.ticket.dispatch.onWayAt);

  // ---- admin tickets view
  const sup2 = await tok("u_admin");
  await call("POST", "/v1/properties/prop_kilimani/tickets", { title: "Kilimani lift noise", category: "other" }, await tok("u_frontdesk"));
  r = await call("GET", "/v1/admin/tickets", null, sup2);
  T("the super admin's tickets view covers both properties with counts", r.s === 200 && r.j.superAdmin && r.j.counts.byProperty.length === 2 && r.j.tickets.some((x) => x.propertyId === W_ID) && r.j.tickets.some((x) => x.propertyId === "prop_kilimani"));
  r = await call("GET", "/v1/admin/tickets?status=resolved", null, sup2);
  T("it filters by status", r.j.tickets.length >= 1 && r.j.tickets.every((x) => x.status === "resolved"));
  r = await call("GET", `/v1/admin/tickets?propertyId=${W_ID}&q=tv`, null, sup2);
  T("it filters by property and search", r.j.tickets.length === 1 && r.j.tickets[0].id === t2.id && r.j.tickets[0].assigneeName === "Joel (Technician)");
  r = await call("GET", "/v1/admin/tickets", null, await tok(wAdminId));
  T("a property admin's view has only their property", r.s === 200 && !r.j.superAdmin && r.j.tickets.every((x) => x.propertyId === W_ID) && r.j.counts.byProperty.length === 1);
  T("managers and staff have no admin tickets view", (await call("GET", "/v1/admin/tickets", null, await tok("u_manager"))).s === 403);

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
