// Live updates (server-sent events): a stream ticket is single-use and bound to the caller; events carry ids
// only; each connection hears only what its CURRENT access allows (another property's staff hear nothing, a
// technician hears a property only while dispatched there); a switched-off account is cut off at once; the
// stream outlives the normal request and idle-socket timeouts.
// Usage: node --no-warnings test/test_events.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4380;
const ENV = { ...process.env, ...TD.fresh("test_events"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  // Short timeouts prove the stream is exempt from them; a long heartbeat proves it is not the heartbeat keeping it alive.
  MAIKI_SOCKET_TIMEOUT_MS: "1500", MAIKI_REQUEST_TIMEOUT_MS: "2000", MAIKI_HEADERS_TIMEOUT_MS: "1000", MAIKI_LIVE_HEARTBEAT_MS: "600000", MAIKI_LIVE_PER_USER: "3" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...headers, ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const K = "/v1/properties/prop_kilimani";

/** Open a stream with a fresh ticket. Collects parsed events; `.closed` turns true when the server ends it. */
async function open(token, name) {
  const t = (await call("POST", "/v1/events/ticket", {}, token)).j.ticket;
  return connect(t, name);
}
function connect(ticket, name, headers = {}) {
  return new Promise((resolve) => {
    const s = { name, events: [], closed: false, status: 0 };
    const req = http.get({ host: "localhost", port: PORT, path: "/v1/events?t=" + encodeURIComponent(ticket), headers }, (res) => {
      s.status = res.statusCode; s.type = res.headers["content-type"] || "";
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block), data = /^data: (.+)$/m.exec(block);
          if (ev) { let d = {}; try { d = JSON.parse(data ? data[1] : "{}"); } catch {} s.events.push({ event: ev[1], ...d }); }
        }
        if (!s.ready) { s.ready = true; resolve(s); }
      });
      res.on("end", () => { s.closed = true; if (!s.ready) { s.ready = true; resolve(s); } });
      res.on("close", () => { s.closed = true; });
    });
    req.on("error", () => { s.closed = true; if (!s.ready) { s.ready = true; resolve(s); } });
    s.req = req;
  });
}
const got = (s, pred) => s.events.some(pred);
let srv;

(async () => {
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  // This suite runs with 2-second request timeouts. A database still warming up (PostgreSQL under a busy machine) can
  // take longer for the first sign-ins, and the server then cuts them off. Wait until a sign-in answers before testing.
  for (let i = 0, t0 = Date.now(); Date.now() - t0 < 60000; i++) {
    const ok = await call("POST", "/v1/auth/login", { userId: "u_manager" }).then((r) => r.s === 200, () => false);
    if (ok) break; await sleep(500);
  }
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), hk = await tok("u_housekeeping"), joel = await tok("u_technician");

  // ---- tickets
  T("a stream ticket needs a sign-in", (await call("POST", "/v1/events/ticket", {})).s === 401);
  let r = await call("POST", "/v1/events/ticket", {}, front);
  T("a signed-in member of staff gets a stream ticket", r.s === 200 && typeof r.j.ticket === "string" && r.j.ticket.length >= 20);
  const once = r.j.ticket;
  const a = await connect(once, "first use");
  T("the ticket opens an event stream", a.status === 200 && /text\/event-stream/.test(a.type) && got(a, (e) => e.event === "hello"));
  const b = await connect(once, "second use");
  T("the same ticket cannot be used twice", b.status === 401);
  a.req.destroy();
  T("a made-up ticket is refused", (await connect("x".repeat(32), "fake")).status === 401);
  T("no ticket is refused", (await connect("", "none")).status === 401);
  const other = (await call("POST", "/v1/events/ticket", {}, front, { "x-forwarded-for": "10.9.8.7" })).j.ticket;
  T("a ticket only works from the address that asked for it", (await connect(other, "other address")).status === 401);

  // ---- set up a second property with its own front desk
  r = await call("POST", "/v1/properties", { name: "Live Test Hotel", kind: "hotel", city: "Nairobi", starter: { floors: 1, roomsPerFloor: 4, nightlyRateKes: 9000 } }, sup);
  const W_ID = r.j.property.id, W = `/v1/properties/${W_ID}`;
  const wfId = (await call("POST", "/v1/admin/users", { name: "Wanjiru Desk", role: "frontdesk", propertyId: W_ID }, sup)).j.user.id;
  const wFront = await tok(wfId);
  const wMgr = await tok((await call("POST", "/v1/admin/users", { name: "Wekesa Manager", role: "manager", propertyId: W_ID }, sup)).j.user.id);

  const kFrontS = await open(front, "Kilimani front desk");
  const wFrontS = await open(wFront, "other hotel front desk");
  const supS = await open(sup, "super admin");
  const joelS = await open(joel, "Joel");

  // ---- a Kilimani room change (empty rooms can be sent for cleaning)
  const vac = (await call("GET", `${K}/rooms`, null, mgr)).j.rooms.filter((x) => x.status === "vacant" && !x.arrivalAt).map((x) => String(x.number));
  T("enough empty rooms to test with", vac.length >= 4, String(vac.length));
  const [R1, R2, R3, R4] = vac;
  r = await call("POST", `${K}/rooms/${R1}/action`, { action: "needs_cleaning" }, hk);
  T("housekeeping changes a Kilimani room", r.s === 200);
  await sleep(300);
  T("Kilimani's front desk hears about the room", got(kFrontS, (e) => e.event === "room" && e.roomNumber === R1 && e.propertyId === "prop_kilimani"));
  T("the super admin hears it too", got(supS, (e) => e.event === "room" && e.roomNumber === R1));
  T("the other hotel's front desk hears nothing of Kilimani", !got(wFrontS, (e) => e.propertyId === "prop_kilimani" || e.event === "room"));
  T("an undispatched technician hears nothing of Kilimani", !got(joelS, (e) => e.propertyId === "prop_kilimani"));
  const ev = kFrontS.events.find((e) => e.event === "room");
  T("events carry ids only, no names or text", Object.keys(ev).every((k) => ["event", "type", "propertyId", "roomNumber", "change", "ticketId", "facilityId", "priority", "forYou"].includes(k)), JSON.stringify(ev));

  // ---- the other hotel's own changes reach only it
  const wRoom = (await call("GET", `${W}/rooms`, null, wFront)).j.rooms[0].number;
  await call("POST", `${W}/rooms/${wRoom}/action`, { action: "needs_cleaning" }, wMgr);
  await sleep(300);
  T("the other hotel hears its own room change", got(wFrontS, (e) => e.event === "room" && e.propertyId === W_ID));
  T("Kilimani does not hear the other hotel", !got(kFrontS, (e) => e.propertyId === W_ID));

  // ---- tickets: a new urgent ticket carries its priority (for the "new P1/P2" alert)
  const t = (await call("POST", `${K}/tickets`, { title: "Live test: lift stuck", category: "other", priority: "P2" }, front)).j.ticket;
  await sleep(300);
  T("a new ticket reaches Kilimani staff with its priority", got(kFrontS, (e) => e.event === "ticket" && e.ticketId === t.id && e.change === "created" && e.priority === "P2"));
  T("the other hotel never hears of it", !got(wFrontS, (e) => e.ticketId === t.id));
  T("ticket events carry no title", !kFrontS.events.some((e) => "title" in e || "body" in e));

  // ---- a technician hears a property only while dispatched there
  T("Joel hears nothing before he is sent", !got(joelS, (e) => e.ticketId === t.id));
  await call("POST", `/v1/tickets/${t.id}/dispatch`, { technicianId: "u_technician" }, mgr);
  await sleep(300);
  T("once sent, Joel hears the job, marked as his", got(joelS, (e) => e.event === "ticket" && e.ticketId === t.id && e.forYou === true));
  T("the dispatch also rings his bell", got(joelS, (e) => e.event === "inbox"));
  T("nobody else's event says it is for them", !got(kFrontS, (e) => e.forYou));
  await call("POST", `${K}/rooms/${R2}/action`, { action: "needs_cleaning" }, hk);
  await sleep(300);
  T("while dispatched, Joel hears Kilimani room changes too (the pages he can open refresh)", got(joelS, (e) => e.event === "room" && e.roomNumber === R2));
  await call("POST", `/v1/tickets/${t.id}/recall`, {}, mgr);
  await sleep(300);
  const before = joelS.events.length;
  await call("POST", `${K}/rooms/${R3}/action`, { action: "needs_cleaning" }, hk);
  await call("POST", `/v1/tickets/${t.id}/comments`, { body: "after recall" }, mgr);
  await sleep(300);
  T("after he is recalled, Joel hears nothing more from Kilimani", !joelS.events.slice(before).some((e) => e.propertyId === "prop_kilimani"), JSON.stringify(joelS.events.slice(before)));

  // ---- inbox events go only to their owner
  const hkS = await open(hk, "housekeeping");
  await call("POST", `${K}/rooms/${R4}/action`, { action: "book", arrivalAt: new Date(Date.now() + 3600000).toISOString() }, front);
  await call("POST", `${K}/rooms/${R4}/action`, { action: "needs_cleaning" }, hk);
  const hkBefore = hkS.events.length, frontBefore = kFrontS.events.length;
  await call("POST", `${K}/rooms/${R4}/action`, { action: "mark_clean" }, hk);
  await sleep(300);
  T("front desk's bell rings for a room ready for arrival", kFrontS.events.slice(frontBefore).some((e) => e.event === "inbox"));
  T("housekeeping's does not (it was not for them)", !hkS.events.slice(hkBefore).some((e) => e.event === "inbox"));
  T("an inbox event says nothing but 'inbox'", kFrontS.events.filter((e) => e.event === "inbox").every((e) => Object.keys(e).every((k) => k === "event" || k === "type")));

  // ---- facilities and undo
  const fac = (await call("GET", `${K}/facilities`, null, mgr)).j.facilities[0];
  const fb = kFrontS.events.length;
  r = await call("POST", `/v1/facilities/${fac.id}/status`, { status: fac.status === "open" ? "closed" : "open" }, mgr);
  await sleep(300);
  T("a facility change is heard", kFrontS.events.slice(fb).some((e) => e.event === "facility" && e.facilityId === fac.id));
  await call("POST", "/v1/undo", { token: r.j.undo }, mgr);
  await sleep(300);
  T("undoing it is heard too", kFrontS.events.slice(fb).some((e) => e.event === "facility" && e.change === "undone"));

  // ---- outlives the request (2 s) and idle-socket (1.5 s) timeouts, with no heartbeat in between
  await sleep(3500);
  const lb = kFrontS.events.length;
  await call("POST", `${K}/rooms/${R1}/action`, { action: "mark_clean" }, hk);
  await sleep(300);
  T("a quiet stream is still open after the normal timeouts", !kFrontS.closed && kFrontS.events.slice(lb).some((e) => e.roomNumber === R1 && e.change === "mark_clean"));

  // ---- at most N streams per person: the oldest gives way
  const m1 = await open(mgr, "mgr 1"), m2 = await open(mgr, "mgr 2"), m3 = await open(mgr, "mgr 3");
  const m4 = await open(mgr, "mgr 4");
  await sleep(300);
  T("a fourth tab closes the oldest stream (limit 3)", m1.closed && !m2.closed && !m3.closed && m4.status === 200);
  [m2, m3, m4].forEach((s) => s.req.destroy());

  // ---- switched off: cut off at the next event
  await call("POST", `/v1/admin/users/${wfId}/disable`, {}, sup);
  await call("POST", `${W}/rooms/${wRoom}/action`, { action: "mark_clean" }, wMgr);
  await sleep(500);
  T("a switched-off account's stream is closed", wFrontS.closed && got(wFrontS, (e) => e.event === "bye"));
  T("and it cannot get a new ticket", (await call("POST", "/v1/events/ticket", {}, wFront)).s === 401);

  [kFrontS, supS, joelS, hkS].forEach((s) => s.req.destroy());
  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  await sleep(400);
  try { TD.cleanup("test_events"); } catch { /* Windows may hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
