// Guest page extras: the Wi-Fi card (set in Prices & setup), rating a fix, and housekeeping requests
// (towels, a room clean…) that reach housekeeping and are marked done. Guests only ever touch their own room;
// another property's staff never see these requests.
// Usage: node --no-warnings test/test_guest_extras.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4390;
const ENV = { ...process.env, ...TD.fresh("test_guest_extras"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const PID = "prop_kilimani", K = `/v1/properties/${PID}`;
let srv;

(async () => {
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), hk = await tok("u_housekeeping"), lead = await tok("u_l1_lead");
  const guest = async (room) => {
    const c = (await call("POST", `${K}/rooms/${room}/access-code`, {}, front)).j.code;
    return (await call("POST", "/v1/guest/session", { propertyId: PID, roomNumber: room, code: c })).j.token;
  };
  const G = await guest("204"), G5 = await guest("205");

  // ---- Wi-Fi card
  let r = await call("GET", "/v1/guest/stay", null, G);
  T("the stay card loads for a guest", r.s === 200 && r.j.roomNumber === "204" && !!r.j.propertyName && Array.isArray(r.j.requestKinds));
  T("no Wi-Fi card until the property sets one", r.j.wifi === null);
  T("staff cannot load a guest's stay card", (await call("GET", "/v1/guest/stay", null, front)).s === 403);
  T("front desk cannot set the Wi-Fi details (needs Prices & setup)", (await call("POST", `${K}/guest-info`, { wifiName: "x" }, front)).s === 403);
  T("a manager cannot either, unless given Prices & setup", (await call("POST", `${K}/guest-info`, { wifiName: "x" }, mgr)).s === 403);
  r = await call("POST", `${K}/guest-info`, { wifiName: "Kilimani-Guest", wifiPassword: "karibu2026" }, sup);
  T("an admin sets the guest Wi-Fi in Prices & setup", r.s === 200 && r.j.guestInfo.wifiName === "Kilimani-Guest");
  T("setup shows it back", (await call("GET", `${K}/setup`, null, sup)).j.guestInfo.wifiPassword === "karibu2026");
  r = await call("GET", "/v1/guest/stay", null, G);
  T("the guest sees the Wi-Fi name and password", r.j.wifi && r.j.wifi.name === "Kilimani-Guest" && r.j.wifi.password === "karibu2026");
  const audit = (await call("GET", "/v1/audit-log?action=property.guest_info", null, sup)).j.entries || [];
  T("the change is audited without the password", audit.length >= 1 && !JSON.stringify(audit).includes("karibu2026"));

  // ---- housekeeping requests
  T("an unknown request kind is refused", (await call("POST", "/v1/guest/requests", { kind: "champagne" }, G)).s === 400);
  r = await call("POST", "/v1/guest/requests", { kind: "towels", note: "two bath towels please" }, G);
  T("a guest asks for towels", r.s === 201 && r.j.request.kind === "towels" && !r.j.request.doneAt);
  const reqId = r.j.request.id;
  T("asking again while it is on its way is refused", (await call("POST", "/v1/guest/requests", { kind: "towels" }, G)).s === 409);
  T("staff cannot send a guest request", (await call("POST", "/v1/guest/requests", { kind: "towels" }, front)).s === 403);
  const hkBox = (await call("GET", "/v1/me/inbox", null, hk)).j.items;
  T("housekeeping hears it in their inbox", hkBox.some((x) => x.kind === "guest_request" && /Room 204/.test(x.title)));
  r = await call("GET", `${K}/guest-requests`, null, hk);
  T("the Cleaning page lists it with the room", r.s === 200 && r.j.requests.some((x) => x.id === reqId && x.roomNumber === "204" && x.note === "two bath towels please"));
  T("the guest's own card shows it on its way", (await call("GET", "/v1/guest/stay", null, G)).j.requests.some((x) => x.id === reqId && !x.doneAt));
  T("the room next door does not see it", !(await call("GET", "/v1/guest/stay", null, G5)).j.requests.some((x) => x.id === reqId));
  T("someone without housekeeping rights cannot mark it done", (await call("POST", `/v1/guest-requests/${reqId}/done`, {}, lead)).s === 403);
  r = await call("POST", `/v1/guest-requests/${reqId}/done`, {}, hk);
  T("housekeeping marks it done", r.s === 200 && !!r.j.request.doneAt);
  T("twice is refused", (await call("POST", `/v1/guest-requests/${reqId}/done`, {}, hk)).s === 409);
  r = await call("GET", "/v1/guest/stay", null, G);
  T("the guest sees it done", r.j.requests.some((x) => x.id === reqId && !!x.doneAt));
  T("and can ask for towels again", (await call("POST", "/v1/guest/requests", { kind: "towels" }, G)).s === 201);

  // ---- another property never sees these
  r = await call("POST", "/v1/properties", { name: "Extras Test Hotel", kind: "hotel", city: "Nairobi", starter: { floors: 1, roomsPerFloor: 4, nightlyRateKes: 9000 } }, sup);
  const W = r.j.property.id;
  const wHk = await tok((await call("POST", "/v1/admin/users", { name: "Wairimu Housekeeping", role: "housekeeping", propertyId: W }, sup)).j.user.id);
  T("another property's housekeeping cannot list Kilimani's requests", (await call("GET", `${K}/guest-requests`, null, wHk)).s === 404);
  T("nor mark one done", (await call("POST", `/v1/guest-requests/${reqId}/done`, {}, wHk)).s === 404);
  T("their own list is empty", (await call("GET", `/v1/properties/${W}/guest-requests`, null, wHk)).j.requests.length === 0);
  T("nor did they hear about Room 204", !(await call("GET", "/v1/me/inbox", null, wHk)).j.items.some((x) => x.kind === "guest_request"));

  // ---- rate the fix
  r = await call("POST", "/v1/guest/tickets", { category: "other", title: "Air conditioning not working" }, G);
  T("the guest reports the air conditioning (an 'other' problem with its own title)", r.s === 201);
  const t1 = r.j.ticket.id;
  T("a second, different 'other' problem is allowed", (await call("POST", "/v1/guest/tickets", { category: "other", title: "No hot water" }, G)).s === 201);
  T("the same one twice is not", (await call("POST", "/v1/guest/tickets", { category: "other", title: "air conditioning not working" }, G)).s === 409);
  T("a fix cannot be rated before it is done", (await call("POST", `/v1/guest/tickets/${t1}/rate`, { stars: 5 }, G)).s === 409);
  await call("POST", `/v1/tickets/${t1}/status`, { status: "in_progress" }, lead);
  await call("POST", `/v1/tickets/${t1}/status`, { status: "resolved", resolutionCode: "fixed" }, lead);
  T("stars must be 1 to 5", (await call("POST", `/v1/guest/tickets/${t1}/rate`, { stars: 9 }, G)).s === 400);
  T("another room cannot rate it", (await call("POST", `/v1/guest/tickets/${t1}/rate`, { stars: 1 }, G5)).s === 404);
  r = await call("POST", `/v1/guest/tickets/${t1}/rate`, { stars: 2, comment: "took three hours" }, G);
  T("the guest rates the fix, which also confirms it", r.s === 200 && r.j.ticket.rating.stars === 2 && r.j.ticket.status === "closed");
  T("rating twice is refused", (await call("POST", `/v1/guest/tickets/${t1}/rate`, { stars: 5 }, G)).s === 409);
  const staff = (await call("GET", `/v1/tickets/${t1}`, null, lead)).j;
  T("staff see the rating on the ticket", staff.ticket.guestRating && staff.ticket.guestRating.stars === 2 && staff.ticket.guestRating.comment === "took three hours");
  T("and in its history", (staff.timeline || staff.events || []).some((e) => /Rated the fix 2\/5/.test(e.body || "")));
  T("a low rating tells the manager", (await call("GET", "/v1/me/inbox", null, mgr)).j.items.some((x) => x.kind === "low_rating" && x.ticketId === t1));

  // ---- language (English / Swahili)
  T("staff start in English", (await call("GET", "/v1/me", null, hk)).j.lang === "en");
  T("housekeeping switch to Swahili", (await call("POST", "/v1/me/lang", { lang: "sw" }, hk)).s === 200);
  T("and it is remembered on the account", (await call("GET", "/v1/me", null, hk)).j.lang === "sw");
  T("only English or Swahili", (await call("POST", "/v1/me/lang", { lang: "fr" }, hk)).s === 400);
  T("guests keep their language on their own phone", (await call("POST", "/v1/me/lang", { lang: "sw" }, G)).s === 403);
  T("one person's choice does not change another's", (await call("GET", "/v1/me", null, mgr)).j.lang === "en");

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  await new Promise((res) => setTimeout(res, 400));
  try { TD.cleanup("test_guest_extras"); } catch { /* Windows may hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
