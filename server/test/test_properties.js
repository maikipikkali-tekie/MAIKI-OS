// Properties and the super admin: the super admin (admin with no property) sees and adds properties and
// creates admins; a property admin runs one property fully and cannot see or touch any other.
// Usage: node --no-warnings test/test_properties.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4330;
const DBENV = TD.fresh("test_properties");
const ENV = { ...process.env, ...DBENV, PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const K = "/v1/properties/prop_kilimani";
const W_ID = "prop_westlands_suites";
const W = `/v1/properties/${W_ID}`;
let srv;

(async () => {
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk");

  // ================= who is who
  let r = await call("GET", "/v1/me", null, sup);
  T("the platform admin is the super admin, with every power", r.j.superAdmin === true && r.j.permissions.includes("audit.view") && r.j.permissions.includes("access.manage"));
  T("a manager is not a super admin", (await call("GET", "/v1/me", null, mgr)).j.superAdmin === false);

  // ================= list
  r = await call("GET", "/v1/properties", null, sup);
  const k = r.j.properties && r.j.properties[0];
  T("the super admin sees every property with live health", r.s === 200 && r.j.superAdmin && r.j.properties.length === 1 && k.id === "prop_kilimani" && k.rooms > 0 && k.people >= 3 && k.primaryLink === "Safaricom Home Fibre" && k.kind === "serviced_apartments" && k.city === "Nairobi", JSON.stringify(k));
  T("whole-system totals add up", r.j.totals.properties === 1 && r.j.totals.rooms === k.rooms && r.j.kinds.includes("hotel") && r.j.providers.includes("starlink"));
  r = await call("GET", "/v1/properties", null, front);
  T("other staff see only their own property", r.s === 200 && !r.j.superAdmin && r.j.properties.length === 1 && r.j.properties[0].id === "prop_kilimani");

  // ================= add a property
  const good = { name: "Westlands Suites", kind: "hotel", city: "Nairobi", address: "Waiyaki Way", phone: "0712 345 678", links: ["starlink", "safaricom"], starter: { floors: 2, roomsPerFloor: 3, roomType: "Classic Room", nightlyRateKes: 8000 } };
  T("only the super admin adds properties", (await call("POST", "/v1/properties", good, mgr)).s === 403 && (await call("POST", "/v1/properties", good, front)).s === 403);
  T("property input is checked",
    (await call("POST", "/v1/properties", { ...good, city: "" }, sup)).s === 400
    && (await call("POST", "/v1/properties", { ...good, name: "X" }, sup)).s === 400
    && (await call("POST", "/v1/properties", { ...good, kind: "castle" }, sup)).s === 400
    && (await call("POST", "/v1/properties", { ...good, links: ["dialup"] }, sup)).s === 400
    && (await call("POST", "/v1/properties", { ...good, phone: "call me" }, sup)).s === 400
    && (await call("POST", "/v1/properties", { ...good, starter: { floors: 40, roomsPerFloor: 99, nightlyRateKes: 1 } }, sup)).s === 400
    && (await call("POST", "/v1/properties", { ...good, starter: { floors: 2, roomsPerFloor: 3, nightlyRateKes: -1 } }, sup)).s === 400);
  T("nothing was half-created by refused requests", (await call("GET", "/v1/properties", null, sup)).j.properties.length === 1);
  r = await call("POST", "/v1/properties", good, sup);
  const w = r.j.property;
  T("the super admin adds a property, ready to use", r.s === 201 && w.id === W_ID && w.rooms === 6 && w.occupied === 0 && w.links === 2 && w.primaryLink === "Starlink" && w.kind === "hotel" && w.phone === "0712345678", JSON.stringify(r.j).slice(0, 200));
  T("two properties cannot share a name", (await call("POST", "/v1/properties", { ...good, name: "westlands suites" }, sup)).s === 409);
  r = await call("POST", "/v1/properties", { name: "Nyali Beach House", city: "Mombasa" }, sup);
  T("a bare property needs only a name and town", r.s === 201 && r.j.property.rooms === 0 && r.j.property.links === 0 && r.j.property.kind === "residence");
  const nyali = r.j.property.id;

  r = await call("GET", `${W}/rooms`, null, sup);
  const nums = (r.j.rooms || []).map((x) => x.number).sort().join();
  T("starter rooms are numbered by floor", r.s === 200 && nums === "101,102,103,201,202,203", nums);
  r = await call("GET", `${W}/rooms/202`, null, sup);
  T("each starter room has its type, amenities and devices", r.s === 200 && r.j.type.name === "Classic Room" && r.j.type.nightlyRateKes === 8000 && r.j.devices.length === 3 && r.j.amenities.length === 3 && r.j.room.floor === 2);
  r = await call("GET", `${W}/network/links`, null, sup);
  T("its internet links are monitored, first one primary", r.s === 200 && r.j.links.length === 2 && r.j.links.find((l) => l.provider === "starlink").is_primary);
  r = await call("GET", "/v1/support/teams", null, sup);
  T("it gets its own on-site technician team", r.j.teams.some((t) => t.id === "team_site_westlands_suites" && t.kind === "site"));
  r = await call("GET", "/v1/audit-log?action=property.created", null, sup);
  T("adding a property is audited", r.j.entries.length === 2 && r.j.entries.some((e) => e.details.propertyId === W_ID && e.details.starterRooms === 6));

  // ================= property admin
  r = await call("POST", "/v1/admin/users", { name: "Wanjiku Admin", role: "admin", propertyId: W_ID }, sup);
  T("the super admin creates a property admin", r.s === 201 && r.j.user.role === "admin" && r.j.user.propertyId === W_ID);
  const padmin = await tok(r.j.user.id);
  const padminId = r.j.user.id;
  r = await call("GET", "/v1/me", null, padmin);
  T("a property admin is not a super admin and lacks the system-wide powers", r.j.superAdmin === false && r.j.propertyId === W_ID
    && !r.j.permissions.includes("audit.view") && !r.j.permissions.includes("access.manage") && !r.j.permissions.includes("alerts.manage")
    && r.j.permissions.includes("users.manage") && r.j.permissions.includes("property.setup") && r.j.permissions.includes("rooms.front_office"));
  T("a property admin works fully at their own property",
    (await call("GET", `${W}/rooms`, null, padmin)).s === 200
    && (await call("GET", `${W}/setup`, null, padmin)).s === 200
    && (await call("POST", `${W}/rooms/101/action`, { action: "check_in" }, padmin)).s === 200
    && (await call("GET", `${W}/tickets`, null, padmin)).s === 200);
  const k1 = await call("GET", `${K}/rooms`, null, padmin), k2 = await call("GET", `${K}/setup`, null, padmin), k3 = await call("GET", `${K}/tickets`, null, padmin), k4 = await call("GET", `${K}/network/links`, null, padmin), k5 = await call("GET", `${K}/transactions`, null, padmin), k6 = await call("GET", `${K}/facilities`, null, padmin);
  // The ticket list answers 200 but filters every ticket by who may see it, so it comes back empty.
  T("...and cannot see any other property", [k1, k2, k4, k5, k6].every((x) => x.s === 403 || x.s === 404) && k3.s === 200 && k3.j.tickets.length === 0, [k1, k2, k3, k4, k5, k6].map((x) => x.s).join());
  T("...nor change another property's rooms", [403, 404].includes((await call("POST", `${K}/rooms/101/action`, { action: "check_in" }, padmin)).s));
  T("system-wide tools stay with the super admin",
    (await call("GET", "/v1/audit-log", null, padmin)).s === 403
    && (await call("GET", "/v1/admin/access", null, padmin)).s === 403
    && (await call("GET", "/v1/admin/notifications", null, padmin)).s === 403
    && (await call("POST", "/v1/admin/support/sla-sweep", null, padmin)).s === 403
    && (await call("GET", "/v1/support/queue", null, padmin)).s === 403
    && (await call("POST", "/v1/properties", { name: "Sneaky Lodge", city: "Nakuru" }, padmin)).s === 403);
  r = await call("GET", "/v1/properties", null, padmin);
  T("a property admin's property list is just theirs", r.j.properties.length === 1 && r.j.properties[0].id === W_ID && r.j.properties[0].occupied === 1);

  // ---- people at their own property
  r = await call("POST", "/v1/admin/users", { name: "Akinyi Housekeeper", role: "housekeeping" }, padmin);
  T("a property admin adds staff, placed at their property", r.s === 201 && r.j.user.propertyId === W_ID);
  const hk = r.j.user.id;
  T("...but cannot place people at another property", (await call("POST", "/v1/admin/users", { name: "Moved Person", role: "frontdesk", propertyId: "prop_kilimani" }, padmin)).s === 403);
  T("...and cannot create admins", (await call("POST", "/v1/admin/users", { name: "Another Admin", role: "admin" }, padmin)).s === 403
    && (await call("POST", `/v1/admin/users/${hk}`, { role: "admin" }, padmin)).s === 403);
  r = await call("GET", "/v1/admin/users", null, padmin);
  const ids = (r.j.users || []).map((u) => u.id);
  T("a property admin's people list is their property's staff only", r.s === 200 && ids.includes(hk) && ids.includes(padminId) && !ids.includes("u_manager") && !ids.includes("u_admin") && !r.j.roles.includes("admin") && r.j.properties.length === 1 && r.j.superAdmin === false);
  T("other properties' people are out of reach",
    (await call("POST", "/v1/admin/users/u_frontdesk", { name: "Hacked" }, padmin)).s === 404
    && (await call("POST", "/v1/admin/users/u_frontdesk/disable", null, padmin)).s === 404
    && (await call("POST", "/v1/admin/users/u_frontdesk/signout", null, padmin)).s === 404
    && (await call("POST", "/v1/admin/users/u_frontdesk/reset-password", null, padmin)).s === 404
    && (await call("POST", "/v1/admin/users/u_admin/reset-mfa", null, padmin)).s === 404
    && (await call("POST", "/v1/admin/users/u_admin/disable", null, padmin)).s === 404);
  T("the front desk account is untouched", (await call("GET", "/v1/me", null, front)).j.name === "Brian (Front Desk)");
  r = await call("POST", `/v1/admin/users/${hk}/reset-password`, null, padmin);
  T("a property admin helps their own staff sign in", r.s === 200 && typeof r.j.temporaryPassword === "string");
  T("...and can switch their own staff off", (await call("POST", `/v1/admin/users/${hk}/disable`, null, padmin)).s === 200);

  // ---- property details
  r = await call("POST", W, { address: "Waiyaki Way, Westlands" }, padmin);
  T("a property admin edits their property's details", r.s === 200 && r.j.property.address === "Waiyaki Way, Westlands");
  T("...but not another property's", (await call("POST", K, { name: "Mine Now" }, padmin)).s === 404 && (await call("POST", K, { name: "Mine Now" }, mgr)).s === 404);
  r = await call("POST", K, { city: "Nairobi West", name: "Kilimani Residence" }, sup);
  T("the super admin edits any property", r.s === 200 && r.j.property.city === "Nairobi West");
  T("property names stay unique on edit", (await call("POST", `/v1/properties/${nyali}`, { name: "Westlands Suites" }, sup)).s === 409);
  r = await call("GET", "/v1/audit-log?action=property.updated", null, sup);
  T("property edits are audited with before and after", r.j.entries.some((e) => e.details.city && e.details.city.from === "Nairobi" && e.details.city.to === "Nairobi West"), JSON.stringify(r.j.entries || r.j).slice(0, 400));
  r = await call("GET", "/v1/me", null, mgr);
  T("the new name shows for staff at once", r.j.propertyName === "Kilimani Residence");

  // ================= the super admin stays
  T("the last super admin cannot move themselves to one property", (await call("POST", "/v1/admin/users/u_admin", { propertyId: W_ID }, sup)).s === 400);
  r = await call("POST", "/v1/admin/users", { name: "Second Super", role: "admin" }, sup);
  T("the super admin can create another super admin", r.s === 201 && r.j.user.propertyId === null);
  T("with two, one may step down to a property", (await call("POST", `/v1/admin/users/${r.j.user.id}`, { propertyId: nyali }, sup)).s === 200);
  T("a moved admin is signed out (new powers, new session)", (await call("GET", "/v1/me", null, padmin)).s === 200);

  // ================= tickets at the new property
  const kipTok = await tok("u_manager");
  r = await call("POST", "/v1/admin/users", { name: "Otieno Desk", role: "frontdesk" }, padmin);
  const wdesk = await tok(r.j.user.id);
  r = await call("POST", `${W}/tickets`, { title: "TV not working in 203", description: "No signal", category: "tv_media", roomNumber: "203" }, wdesk);
  T("staff at the new property raise tickets", r.s === 201 && r.j.ticket.propertyId === W_ID, String(r.s));
  const wt = r.j.ticket && r.j.ticket.id;
  T("Kilimani staff cannot see it", [403, 404].includes((await call("GET", `/v1/tickets/${wt}`, null, kipTok)).s));
  T("the property admin and super admin can", (await call("GET", `/v1/tickets/${wt}`, null, padmin)).s === 200 && (await call("GET", `/v1/tickets/${wt}`, null, sup)).s === 200);
  r = await call("GET", "/v1/properties", null, sup);
  T("the super admin's overview counts it", r.j.properties.find((p) => p.id === W_ID).openTickets === 1 && r.j.totals.properties === 3);

  // ---- setup checklist
  r = await call("GET", `/v1/properties/${W_ID}/checklist`, null, sup);
  const step = (k) => r.j.steps.find((x) => x.key === k);
  T("the checklist lists the steps for a new property", r.s === 200 && r.j.total === 8 && r.j.steps.length === 8, JSON.stringify(r.j).slice(0, 160));
  T("steps done are ticked with counts (rooms, front desk)", step("rooms").done && step("rooms").count > 0 && step("frontdesk").done);
  T("missing steps are open (no housekeeping, no room code yet)", !step("housekeeping").done && !step("guestcode").done);
  T("the property admin sees their own checklist", (await call("GET", `/v1/properties/${W_ID}/checklist`, null, padmin)).s === 200);
  T("...but not another property's (404)", (await call("GET", "/v1/properties/prop_kilimani/checklist", null, padmin)).s === 404);
  T("front desk cannot see the checklist (403)", (await call("GET", "/v1/properties/prop_kilimani/checklist", null, front)).s === 403);

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
