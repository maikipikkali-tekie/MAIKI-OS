// Reports: the figures match what happened (raised, fixed, on time, repeat rooms, technicians, guest rating);
// one property's report never counts another's tickets; only people with "See reports" get one; only the
// super admin compares properties side by side; dates are checked.
// Usage: node --no-warnings test/test_reports.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4410;
const ENV = { ...process.env, ...TD.fresh("test_reports"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000", MAIKI_TICKET_RATE: "100" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
let srv;

(async () => {
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), lead = await tok("u_l1_lead");

  // ---- a fresh property with a known history
  let r = await call("POST", "/v1/properties", { name: "Reports Test Hotel", kind: "hotel", city: "Nairobi", starter: { floors: 1, roomsPerFloor: 4, nightlyRateKes: 9000 } }, sup);
  const X = r.j.property.id;
  const mk = async (role, name) => tok((await call("POST", "/v1/admin/users", { name, role, propertyId: X }, sup)).j.user.id);
  const xAdmin = await mk("admin", "Xavier Admin"), xMgr = await mk("manager", "Xena Manager"), xFront = await mk("frontdesk", "Ximena Desk");
  const rooms = (await call("GET", `/v1/properties/${X}/rooms`, null, xFront)).j.rooms.map((x) => String(x.number));
  const raise = async (body) => (await call("POST", `/v1/properties/${X}/tickets`, { category: "other", priority: "P3", ...body }, xFront)).j.ticket;
  const a = await raise({ title: "Report test: shower drips", roomNumber: rooms[0], category: "other" });
  const b = await raise({ title: "Report test: TV dead", roomNumber: rooms[0], category: "tv_media" });
  const c = await raise({ title: "Report test: lamp out", roomNumber: rooms[1], category: "power" });
  T("three tickets raised at the test hotel", !!(a && b && c));
  const fix = async (t) => {
    await call("POST", `/v1/tickets/${t.id}/assign`, { assigneeId: "u_l1_lead" }, lead);
    await call("POST", `/v1/tickets/${t.id}/status`, { status: "in_progress" }, lead);
    return call("POST", `/v1/tickets/${t.id}/status`, { status: "resolved", resolutionCode: "fixed" }, lead);
  };
  T("two of them fixed by the service desk lead", (await fix(a)).s === 200 && (await fix(c)).s === 200);
  // a guest reports one, it is fixed, the guest rates it 4
  await call("POST", `/v1/properties/${X}/rooms/${rooms[2]}/action`, { action: "check_in" }, xFront);
  const code = (await call("POST", `/v1/properties/${X}/rooms/${rooms[2]}/access-code`, {}, xFront)).j.code;
  const G = (await call("POST", "/v1/guest/session", { propertyId: X, roomNumber: rooms[2], code })).j.token;
  const g = (await call("POST", "/v1/guest/tickets", { category: "network", title: "Wi-Fi keeps dropping" }, G)).j.ticket;
  await fix(g);
  T("the guest rates the fix 4/5", (await call("POST", `/v1/guest/tickets/${g.id}/rate`, { stars: 4 }, G)).s === 200);
  // Kilimani has its own, unrelated tickets
  await call("POST", "/v1/properties/prop_kilimani/tickets", { title: "Kilimani only: AC", category: "other", priority: "P3", roomNumber: "204" }, front);

  // ---- the figures
  r = await call("GET", `/v1/reports?propertyId=${X}`, null, xMgr);
  T("the test hotel's manager gets the report", r.s === 200 && r.j.property.id === X, JSON.stringify(r.j).slice(0, 200));
  const f = r.j;
  T("it covers the last 30 days by default", f.period.days === 30 && f.daily.length === 30);
  T("4 raised, 3 fixed, 1 still open", f.totals.raised === 4 && f.totals.resolved === 3 && f.totals.openNow === 1, JSON.stringify(f.totals));
  T("all 3 fixed within their deadline", f.totals.onTimePct === 100);
  T("one came from a guest", f.totals.fromGuests === 1);
  T("the days add up to the totals", f.daily.reduce((n, d) => n + d.raised, 0) === 4 && f.daily.reduce((n, d) => n + d.resolved, 0) === 3);
  T("today's row holds today's tickets", f.daily[f.daily.length - 1].raised === 4);
  T("time to fix per kind of problem", f.byCategory.length === 3 && f.byCategory.every((x) => x.resolved === 1 && typeof x.medianFixMinutes === "number"));
  T("the room with two problems is listed as a repeat", f.repeatRooms.length === 1 && f.repeatRooms[0].roomNumber === rooms[0] && f.repeatRooms[0].tickets === 2);
  T("the lead is credited with 3 jobs", f.technicians.length === 1 && f.technicians[0].jobs === 3 && f.technicians[0].name !== "Former staff");
  T("guest rating: 1 rating, average 4", f.guestRating.count === 1 && f.guestRating.average === 4 && f.guestRating.distribution[3].count === 1);
  T("no Kilimani ticket leaks into the test hotel's figures", !JSON.stringify(f).includes("204") || f.repeatRooms.every((x) => x.roomNumber !== "204"));
  r = await call("GET", "/v1/reports", null, mgr);
  T("Kilimani's manager gets Kilimani by default", r.s === 200 && r.j.property.id === "prop_kilimani" && r.j.totals.raised >= 1);
  T("...with internet uptime from its links", r.j.wifi.links.length >= 1 && (r.j.wifi.uptimePct === null || (r.j.wifi.uptimePct >= 0 && r.j.wifi.uptimePct <= 100)));
  r = await call("GET", `/v1/reports?propertyId=${X}&from=2020-01-01&to=2020-01-31`, null, xMgr);
  T("an old date range has nothing in it", r.s === 200 && r.j.totals.raised === 0 && r.j.daily.length === 31 && r.j.totals.medianFixMinutes === null);

  // ---- who may
  T("no sign-in: 401", (await call("GET", "/v1/reports")).s === 401);
  T("front desk cannot see reports", (await call("GET", "/v1/reports", null, front)).s === 403);
  T("a guest cannot", (await call("GET", "/v1/reports", null, G)).s === 403);
  T("Kilimani's manager cannot see the test hotel", (await call("GET", `/v1/reports?propertyId=${X}`, null, mgr)).s === 404);
  T("the test hotel's admin cannot see Kilimani", (await call("GET", "/v1/reports?propertyId=prop_kilimani", null, xAdmin)).s === 404);
  T("only the super admin compares properties", (await call("GET", "/v1/reports?propertyId=all", null, xAdmin)).s === 403 && (await call("GET", "/v1/reports?propertyId=all", null, mgr)).s === 403);
  r = await call("GET", "/v1/reports?propertyId=all", null, sup);
  const row = r.s === 200 && r.j.compare.find((x) => x.propertyId === X);
  T("the super admin sees every property side by side", r.s === 200 && r.j.compare.length >= 2 && row && row.raised === 4 && row.resolved === 3 && row.averageRating === 4);

  // ---- dates
  T("a bad date is refused", (await call("GET", "/v1/reports?from=yesterday", null, mgr)).s === 400);
  T("from after to is refused", (await call("GET", "/v1/reports?from=2026-02-01&to=2026-01-01", null, mgr)).s === 400);
  T("more than a year is refused", (await call("GET", "/v1/reports?from=2024-01-01&to=2025-12-31", null, mgr)).s === 400);

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  await new Promise((res) => setTimeout(res, 400));
  try { TD.cleanup("test_reports"); } catch { /* Windows may hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
