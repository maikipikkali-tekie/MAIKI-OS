// Bulk actions: several rooms or tickets at once. Each item gets the same checks as a single change, and
// the answer says what happened to each one.
// Usage: node --no-warnings test/test_bulk.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4370;
const ENV = { ...process.env, ...TD.fresh("test_bulk"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const K = "/v1/properties/prop_kilimani";
let srv;

(async () => {
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), front = await tok("u_frontdesk"), hk = await tok("u_housekeeping"), lead = await tok("u_l1_lead"), mgr = await tok("u_manager");
  const board = async () => (await call("GET", `${K}/rooms`, null, front)).j.rooms;

  // ---- rooms
  let rooms = await board();
  const dirty = rooms.filter((r) => r.state === "cleaning").map((r) => r.number);
  const vacant = rooms.find((r) => r.state === "vacant").number;
  T("there are rooms waiting for cleaning to try this on", dirty.length >= 1, dirty.join(","));
  let r = await call("POST", `${K}/rooms/bulk`, { numbers: [...dirty, vacant], action: "mark_clean" }, hk);
  T("housekeeping marks several rooms clean in one go", r.s === 200 && r.j.done === dirty.length && r.j.failed === 1, JSON.stringify(r.j).slice(0, 200));
  const bad = r.j.results.find((x) => x.number === vacant);
  T("a room that does not fit gets its own reason (409), the rest still go through", bad && !bad.ok && bad.status === 409 && /empty|cannot/i.test(bad.error));
  rooms = await board();
  T("the rooms really are clean now", dirty.every((n) => rooms.find((x) => x.number === n).state === "vacant"));
  r = await call("POST", `${K}/rooms/bulk`, { numbers: [vacant], action: "needs_cleaning" }, lead);
  T("someone without the right gets 403 per room, nothing changes", r.s === 200 && r.j.done === 0 && r.j.results[0].status === 403 && (await board()).find((x) => x.number === vacant).state === "vacant");
  T("only housekeeping actions are allowed in bulk", (await call("POST", `${K}/rooms/bulk`, { numbers: [vacant], action: "check_out" }, mgr)).s === 400);
  T("at most 100 at a time", (await call("POST", `${K}/rooms/bulk`, { numbers: Array.from({ length: 101 }, (_, i) => String(100 + i)), action: "mark_clean" }, hk)).s === 400);
  T("an empty list is refused", (await call("POST", `${K}/rooms/bulk`, { numbers: [], action: "mark_clean" }, hk)).s === 400);
  T("odd room numbers are refused", (await call("POST", `${K}/rooms/bulk`, { numbers: ["1 OR 1=1"], action: "mark_clean" }, hk)).s === 400);
  T("no token: 401", (await call("POST", `${K}/rooms/bulk`, { numbers: [vacant], action: "mark_clean" })).s === 401);

  // ---- another property's rooms
  const p = (await call("POST", "/v1/properties", { name: "Bulk Test Lodge", kind: "hotel", city: "Nairobi", starter: { floors: 1, roomsPerFloor: 3, nightlyRateKes: 8000 } }, sup)).j.property;
  r = await call("POST", `/v1/properties/${p.id}/rooms/bulk`, { numbers: ["101", "102"], action: "needs_cleaning" }, hk);
  T("Kilimani housekeeping cannot touch another property's rooms in bulk", r.s === 200 && r.j.done === 0 && r.j.results.every((x) => [403, 404].includes(x.status)));

  // ---- tickets
  const mk = async (title, t = front, base = K) => (await call("POST", `${base}/tickets`, { title, category: "network", priority: "P3" }, t)).j.ticket;
  const a = await mk("Bulk A: Wi-Fi slow"), b = await mk("Bulk B: Wi-Fi drops");
  const pFront = await tok((await call("POST", "/v1/admin/users", { name: "Lodge Desk", role: "frontdesk", propertyId: p.id }, sup)).j.user.id);
  const other = await mk("Other lodge ticket", pFront, `/v1/properties/${p.id}`);
  r = await call("POST", "/v1/tickets/bulk", { ids: [a.id, b.id], op: "priority", priority: "P2", reason: "Many guests affected" }, mgr);
  T("the manager raises the priority of several tickets", r.s === 200 && r.j.done === 2, JSON.stringify(r.j).slice(0, 200));
  T("both tickets changed", (await call("GET", `/v1/tickets/${a.id}`, null, mgr)).j.ticket.priority === "P2" && (await call("GET", `/v1/tickets/${b.id}`, null, mgr)).j.ticket.priority === "P2");
  r = await call("POST", "/v1/tickets/bulk", { ids: [a.id, other.id], op: "priority", priority: "P4", reason: "Not so urgent" }, mgr);
  const o = r.j.results.find((x) => x.id === other.id);
  T("another property's ticket in the list is simply not found (404)", r.j.done === 1 && o && o.code === 404);
  T("...and was not changed", (await call("GET", `/v1/tickets/${other.id}`, null, sup)).j.ticket.priority === "P3");
  r = await call("POST", "/v1/tickets/bulk", { ids: [a.id, b.id], op: "status", status: "resolved", resolutionCode: "fixed" }, front);
  T("front desk cannot resolve tickets in bulk any more than one by one (403 each)", r.s === 200 && r.j.done === 0 && r.j.results.every((x) => x.code === 403));
  r = await call("POST", "/v1/tickets/bulk", { ids: [a.id], op: "priority", priority: "P1", reason: "Trying P1" }, front);
  T("bulk does not let anyone set P1 who could not do it singly", r.j.done === 0);
  T("an unknown op is refused", (await call("POST", "/v1/tickets/bulk", { ids: [a.id], op: "delete" }, mgr)).s === 400);
  T("guests cannot use bulk", (await call("POST", "/v1/tickets/bulk", { ids: [a.id], op: "status", status: "closed" })).s === 401);

  // ---- audit: a summary and every single change
  const log = (await call("GET", "/v1/audit-log?limit=200", null, sup)).j.entries.map((e) => e.action);
  T("the audit trail has the bulk summaries and each change", ["rooms.bulk", "tickets.bulk", "room.mark_clean", "ticket.priority"].every((x) => log.some((l) => l.startsWith(x))), [...new Set(log)].slice(0, 20).join(","));

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  await new Promise((res) => setTimeout(res, 400));
  try { TD.cleanup("test_bulk"); } catch { /* Windows may hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
