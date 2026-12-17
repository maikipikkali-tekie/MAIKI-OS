// Roles & access: each role reaches what its job needs and nothing else; admins can change a role's
// permissions (audited), platform powers stay admin-only, and changes apply at once.
// Usage: node --no-warnings test/test_access.js
const http = require("http");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4280;
const ENV = { ...process.env, ...TD.fresh("test_access"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "5000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const P = "/v1/properties/prop_kilimani";

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const admin = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), hk = await tok("u_housekeeping"), tech = await tok("u_technician"), l1 = await tok("u_l1_agent");
  const code = (await call("POST", `${P}/rooms/204/access-code`, { hours: 2 }, front)).j.code;
  const guest = (await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "204", code })).j.token;

  // ---- what each role is told it may do
  const permsOf = async (t) => (await call("GET", "/v1/me", null, t)).j.permissions || [];
  const pa = await permsOf(admin), pm = await permsOf(mgr), pf = await permsOf(front), ph = await permsOf(hk), pt = await permsOf(tech);
  T("admin has every permission", pa.includes("access.manage") && pa.includes("audit.view") && pa.length >= 23, String(pa.length));
  T("manager: runs the property, but no platform powers", ["network.failover", "rooms.front_office", "tickets.manage_property", "maintenance.assign", "payments.view"].every((p) => pm.includes(p)) && !pm.includes("audit.view") && !pm.includes("access.manage"));
  T("front desk: bookings, guest codes, facilities; no failover", ["rooms.front_office", "guests.codes", "facilities.manage", "network.view"].every((p) => pf.includes(p)) && !pf.includes("network.failover") && !pf.includes("maintenance.assign"));
  T("housekeeping: rooms and cleaning only", ph.includes("rooms.view") && ph.includes("rooms.mark_clean") && !ph.includes("network.view") && !ph.includes("rooms.front_office") && !ph.includes("guests.codes") && !ph.includes("payments.view"));
  T("technician: repairs, no front office or money", pt.includes("rooms.maintenance") && pt.includes("maintenance.resolve") && !pt.includes("rooms.front_office") && !pt.includes("payments.invoice") && !pt.includes("facilities.manage"));

  // ---- the server enforces it
  T("housekeeping cannot see the internet links (403)", (await call("GET", `${P}/network/links`, null, hk)).s === 403);
  T("housekeeping cannot issue guest codes or check guests in", (await call("POST", `${P}/rooms/105/access-code`, { hours: 2 }, hk)).s === 403 && (await call("POST", `${P}/rooms/109/action`, { action: "check_in" }, hk)).s === 403);
  T("housekeeping cannot see payments", (await call("GET", `${P}/transactions`, null, hk)).s === 403);
  T("housekeeping can see the rooms board", (await call("GET", `${P}/rooms`, null, hk)).s === 200);
  T("technician cannot change facility status", (await call("POST", "/v1/facilities/fac_gym/status", { status: "open" }, tech)).s === 403);
  T("technician cannot raise a P1 (nor any ticket at a property they were not sent to)", [400, 403].includes((await call("POST", `${P}/tickets`, { title: "Lift stuck", category: "other", priority: "P1" }, tech)).s));
  T("front desk cannot switch the internet link", (await call("POST", `${P}/network/failover`, { toLinkId: "isp_starlink" }, front)).s === 403);
  T("front desk cannot assign maintenance", (await call("POST", "/v1/maintenance/x/assign", { technicianId: "u_technician" }, front)).s === 403);
  T("nobody but admins reads the audit trail or the access rules", (await call("GET", "/v1/audit-log", null, mgr)).s === 403 && (await call("GET", "/v1/admin/access", null, mgr)).s === 403 && (await call("POST", "/v1/admin/access", { changes: [{ role: "manager", permission: "audit.view", allowed: true }] }, mgr)).s === 403);
  T("only admins help someone sign in", (await call("POST", "/v1/admin/users/u_frontdesk/reset-password", {}, mgr)).s === 403);
  T("a guest has no staff permissions at all", (await permsOf(guest)).length === 0 && (await call("GET", `${P}/rooms`, null, guest)).s === 403 && (await call("GET", `${P}/network/links`, null, guest)).s === 403);
  T("payments of another property are refused", (await call("GET", "/v1/properties/prop_other/transactions", null, front)).s === 403);

  // ---- the grid
  let r = await call("GET", "/v1/admin/access", null, admin);
  T("admins see the grid: roles, permissions, who holds them", r.s === 200 && r.j.roles.length === 5 && r.j.permissions.length >= 23 && r.j.grants.housekeeping.includes("rooms.mark_clean") && r.j.roles.find((x) => x.role === "manager").people >= 1);

  // give housekeeping the network page, take mark-clean away
  r = await call("POST", "/v1/admin/access", { changes: [{ role: "housekeeping", permission: "network.view", allowed: true }, { role: "housekeeping", permission: "rooms.mark_clean", allowed: false }] }, admin);
  T("an admin changes a role's permissions", r.s === 200 && r.j.applied === 2 && r.j.grants.housekeeping.includes("network.view") && !r.j.grants.housekeeping.includes("rooms.mark_clean"));
  T("the change applies at once, without signing in again", (await call("GET", `${P}/network/links`, null, hk)).s === 200 && (await call("POST", `${P}/rooms/106/action`, { action: "mark_clean" }, hk)).s === 403);
  T("'me' reflects the change", (await permsOf(hk)).includes("network.view"));
  T("customised permissions are listed with who changed them", r.j.overrides.length === 2 && r.j.overrides.every((o) => o.role === "housekeeping" && o.updated_by === "u_admin"));
  const log = (await call("GET", "/v1/audit-log?action=access.", null, admin)).j.entries;
  T("every change is in the audit trail", log.some((e) => e.action === "access.granted" && e.details.permission === "network.view") && log.some((e) => e.action === "access.revoked" && e.details.permission === "rooms.mark_clean"));

  // setting a permission back to its default removes the custom rule
  r = await call("POST", "/v1/admin/access", { changes: [{ role: "housekeeping", permission: "rooms.mark_clean", allowed: true }] }, admin);
  T("going back to the default clears the custom rule", r.j.overrides.length === 1);

  // safety rails
  T("platform powers cannot be given to other roles", (await call("POST", "/v1/admin/access", { changes: [{ role: "manager", permission: "access.manage", allowed: true }] }, admin)).s === 400 && (await call("POST", "/v1/admin/access", { changes: [{ role: "frontdesk", permission: "audit.view", allowed: true }] }, admin)).s === 400);
  T("the admin and guest roles cannot be edited", (await call("POST", "/v1/admin/access", { changes: [{ role: "admin", permission: "rooms.view", allowed: false }] }, admin)).s === 400 && (await call("POST", "/v1/admin/access", { changes: [{ role: "guest", permission: "rooms.view", allowed: true }] }, admin)).s === 400);
  T("unknown permissions and bad requests are refused", (await call("POST", "/v1/admin/access", { changes: [{ role: "manager", permission: "launch.rockets", allowed: true }] }, admin)).s === 400 && (await call("POST", "/v1/admin/access", { changes: [] }, admin)).s === 400 && (await call("POST", "/v1/admin/access", { changes: [{ role: "manager", permission: "rooms.view", allowed: "yes" }] }, admin)).s === 400);
  T("a refused batch changes nothing", !(await permsOf(mgr)).includes("access.manage"));

  // a change survives a restart
  srv.kill("SIGKILL"); await new Promise((res) => setTimeout(res, 500));
  const srv2 = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv2.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const hk2 = await tok("u_housekeeping"), admin2 = await tok("u_admin");
  T("changes survive a restart", (await call("GET", `${P}/network/links`, null, hk2)).s === 200);
  r = await call("POST", "/v1/admin/access/reset", { role: "housekeeping" }, admin2);
  T("reset puts a role back on its defaults (audited)", r.s === 200 && r.j.removed === 1 && (await call("GET", `${P}/network/links`, null, hk2)).s === 403
    && (await call("GET", "/v1/audit-log?action=access.reset", null, admin2)).j.entries.length === 1);
  T("resetting the admin role is refused", (await call("POST", "/v1/admin/access/reset", { role: "admin" }, admin2)).s === 400);

  srv2.kill("SIGKILL");
  await new Promise((res) => setTimeout(res, 400));
  console.log(`\n${pass} passed, ${fail} failed`);
  try { TD.cleanup("test_access"); } catch { /* Windows may still hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
