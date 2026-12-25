// Priority change + guest self-reporting. Usage: node --no-warnings test_guest.js
const http = require("http");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, ".."); // tests run with the server folder as the working directory
process.chdir(ROOT);
const ENV = { ...process.env, ...TD.fresh("test_guest"), PORT: "4700", MAIKI_DEV_LOGIN: "1", MAIKI_API_RATE: "3000", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_TICKET_RATE: "60" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({ host: "localhost", port: 4700, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (data) r.write(data); r.end();
});
function sql(q, params = []) {
  const out = execFileSync("node", ["--no-warnings", "-e", `const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
    const rows=/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]);console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  return JSON.parse(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
}
const PID = "prop_kilimani", TP = `/v1/properties/${PID}/tickets`;

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(4700);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const front = await tok("u_frontdesk"), mgr = await tok("u_manager"), site = await tok("u_technician"), admin = await tok("u_admin"), l1 = await tok("u_l1_agent"), lead = await tok("u_l1_lead");
  const mk = async (token, over = {}) => (await call("POST", TP, { title: "Wi-Fi slow on floor 2", description: "Several rooms", category: "network", roomNumber: "204", priority: "P3", ...over }, token)).j.ticket;

  // ================= priority change
  const t = await mk(front);
  const pr = (id, priority, reason, token) => call("POST", `/v1/tickets/${id}/priority`, { priority, reason }, token);
  T("front desk cannot change priority", (await pr(t.id, "P2", "now affects the whole floor", front)).s === 403);
  T("a reason is required", (await pr(t.id, "P2", "", lead)).s === 400 && (await pr(t.id, "P2", "ok", lead)).s === 400);
  T("unknown priority is rejected", (await pr(t.id, "P9", "whole floor affected", lead)).s === 400);
  T("same priority is refused", (await pr(t.id, "P3", "no change really", lead)).s === 409);
  const up = await pr(t.id, "P2", "now affects the whole floor", lead);
  T("service desk can raise P3 to P2", up.s === 200 && up.j.ticket.priority === "P2");
  const created = new Date(up.j.ticket.createdAt).getTime();
  T("deadlines are re-derived from the original raise time (30 min reply, 8 h fix)", new Date(up.j.ticket.responseDue).getTime() === created + 30 * 60000 && new Date(up.j.ticket.resolveDue).getTime() === created + 480 * 60000);
  const tl = (await call("GET", `/v1/tickets/${t.id}`, null, mgr)).j;
  T("the manager sees the change and the reason in the public timeline", JSON.stringify(tl).includes("Priority changed P3 → P2: now affects the whole floor"));
  T("site technician cannot set P1", (await pr(t.id, "P1", "total outage at the property", site)).s === 403 || (await pr(t.id, "P1", "total outage at the property", site)).s === 404);
  T("manager can set P1 on their own property's ticket", (await pr(t.id, "P1", "total outage at the property", mgr)).s === 200);
  const down = await pr(t.id, "P4", "resolved by workaround, cosmetic now", lead);
  T("priority can go down too, with new longer deadlines", down.s === 200 && new Date(down.j.ticket.resolveDue).getTime() === created + 4320 * 60000);
  T("a priority change is audited", (await call("GET", "/v1/audit-log", null, admin)).j.entries.some((e) => e.action === "ticket.priority"));
  // pause credit survives a change: paused ticket keeps the time it was already credited
  const t2 = await mk(front);
  sql("UPDATE tickets SET resolve_due = ? WHERE id = ?", [new Date(new Date(t2.resolveDue).getTime() + 75 * 60000).toISOString(), t2.id]); // 75 min credited
  const sh = await pr(t2.id, "P2", "guests are affected now", lead);
  T("time credited while waiting on the customer is kept after a priority change", sh.s === 200 && new Date(sh.j.ticket.resolveDue).getTime() === new Date(t2.createdAt).getTime() + 480 * 60000 + 75 * 60000);
  await call("POST", `/v1/tickets/${t2.id}/assign`, { assigneeId: "u_l1_agent" }, lead);
  await call("POST", `/v1/tickets/${t2.id}/status`, { status: "resolved", resolutionCode: "fixed" }, l1);
  T("a resolved ticket's priority cannot be changed", (await pr(t2.id, "P4", "too late to change this", lead)).s === 409);

  // ================= room codes
  const roomCodeUrl = (n) => `/v1/properties/${PID}/rooms/${n}/access-code`;
  T("a technician cannot issue room codes", (await call("POST", roomCodeUrl("204"), {}, site)).s === 403);
  T("an unknown room gets 404", (await call("POST", roomCodeUrl("999"), {}, front)).s === 404);
  const c1 = await call("POST", roomCodeUrl("204"), { hours: 48 }, front);
  T("front desk issues a code shown once, in a readable format", c1.s === 201 && /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(c1.j.code));
  T("the code is stored hashed, never in clear", !JSON.stringify(sql("SELECT * FROM room_access_codes").rows).includes(c1.j.code.replace("-", "")));
  const ses = (code, room = "204") => call("POST", "/v1/guest/session", { propertyId: PID, roomNumber: room, code }, undefined);
  T("a wrong code is refused", (await ses("AAAA-BBBB")).s === 401);
  T("the code does not work for another room", (await ses(c1.j.code, "205")).s === 401);
  const g1 = await ses(c1.j.code.toLowerCase().replace("-", " "));
  T("the right code (even typed in lower case, with a space) gives a guest session", g1.s === 200 && !!g1.j.token);
  const c2 = await call("POST", roomCodeUrl("204"), {}, front);
  T("issuing a new code cancels the old one (one live code per room)", (await ses(c1.j.code)).s === 401 && (await ses(c2.j.code)).s === 200);
  sql("UPDATE room_access_codes SET expires_at = ? WHERE revoked_at IS NULL", [new Date(Date.now() - 1000).toISOString()]);
  T("an expired code is refused", (await ses(c2.j.code)).s === 401);
  const c3 = await call("POST", roomCodeUrl("204"), {}, front); const G = (await ses(c3.j.code)).j.token;
  const c5 = await call("POST", roomCodeUrl("205"), {}, front); const G5 = (await ses(c5.j.code, "205")).j.token;
  let last; for (let i = 0; i < 10; i++) last = await ses("ZZZZ-ZZZZ", "210");
  T("guessing codes gets blocked after a few tries", last.s === 429);

  // ================= guest tickets
  const GT = "/v1/guest/tickets";
  T("a guest cannot use staff ticket routes", (await call("POST", TP, { title: "x y z", category: "network" }, G)).s === 403 && (await call("GET", "/v1/support/queue", null, G)).s === 403 && (await call("GET", "/v1/audit-log", null, G)).s === 403);
  T("staff cannot use guest routes", (await call("POST", GT, { title: "hello", category: "network" }, front)).s === 403);
  T("no token, no entry", (await call("POST", GT, { title: "hello", category: "network" })).s === 401);
  T("guests cannot pick payment or camera categories", (await call("POST", GT, { title: "Card problem", category: "payments" }, G)).s === 400);
  T("too-short title is rejected", (await call("POST", GT, { title: "x", category: "network" }, G)).s === 400);
  const gt = await call("POST", GT, { title: "Wi-Fi not working", description: "Cannot connect since this morning", category: "network", priority: "P1" }, G);
  T("a guest can report a problem", gt.s === 201 && gt.j.ticket.status === "received" && /^MKI-\d{6}$/.test(gt.j.ticket.number));
  const raw = sql("SELECT * FROM tickets WHERE number = ?", [gt.j.ticket.number]).rows[0];
  T("guest tickets are always normal priority; the guest cannot self-escalate", raw.priority === "P3" && raw.room_id === "room_prop_kilimani_204" && raw.guest_ref === "guest:seed_room_prop_kilimani_204");
  T("reporting the same kind of problem twice points to the first", (await call("POST", GT, { title: "Wi-Fi again", category: "network" }, G)).j.error === "already_reported");
  const staffView = (await call("GET", `/v1/tickets/${raw.id}`, null, front)).j;
  T("reception sees it as a guest report for room 204", staffView.ticket && staffView.ticket.guestRef === "guest:seed_room_prop_kilimani_204" && JSON.stringify(staffView).includes('"actor":"Guest"'));
  T("reception is alerted to the guest report", (await call("GET", "/v1/admin/notifications", null, admin)).j.notifications.some((n) => n.template === "guest_ticket" && n.ticket_id === raw.id));
  T("another room's guest cannot see or touch it", (await call("GET", `${GT}/${raw.id}`, null, G5)).s === 404 && (await call("POST", `${GT}/${raw.id}/comments`, { body: "hi" }, G5)).s === 404 && (await call("GET", GT, null, G5)).j.tickets.length === 0);
  T("a guest cannot open a ticket through the staff route", (await call("GET", `/v1/tickets/${raw.id}`, null, G)).s === 404);

  // staff work it; guest sees a friendly, private view
  await call("POST", `/v1/tickets/${raw.id}/comments`, { body: "SECRET-INTERNAL AP port 7 is dying", internal: true }, l1);
  await call("POST", `/v1/tickets/${raw.id}/assign`, { assigneeId: "u_l1_agent" }, lead);
  await call("POST", `/v1/tickets/${raw.id}/comments`, { body: "Hello, we are checking the Wi-Fi in your room." }, l1);
  const gv = (await call("GET", `${GT}/${raw.id}`, null, G)).j;
  const gs = JSON.stringify(gv);
  T("the guest sees public replies from support", gv.ticket.timeline.some((e) => e.by === "support" && /checking the Wi-Fi/.test(e.text)));
  T("the guest never sees staff names, internal notes, assignments or deadlines", !/Wanjiru|Otieno|SECRET|assigned|escalat|resolveDue|priority|P3|L1|Service Desk/i.test(gs), gs.slice(0, 300));
  await call("POST", `/v1/tickets/${raw.id}/status`, { status: "pending_customer" }, l1);
  const rep = await call("POST", `${GT}/${raw.id}/comments`, { body: "I am in the room now, it is still down." }, G);
  T("the guest can reply, and their reply restarts a ticket that was waiting on them", rep.s === 201 && sql("SELECT status FROM tickets WHERE id = ?", [raw.id]).rows[0].status === "in_progress");
  T("an over-long reply is rejected", (await call("POST", `${GT}/${raw.id}/comments`, { body: "x".repeat(600) }, G)).s === 400);
  T("confirming before it is fixed is refused", (await call("POST", `${GT}/${raw.id}/confirm`, {}, G)).s === 409);
  await call("POST", `/v1/tickets/${raw.id}/status`, { status: "resolved", resolutionCode: "hardware_replaced" }, l1);
  const afterRes = (await call("GET", `${GT}/${raw.id}`, null, G)).j.ticket;
  T("the guest is told it is fixed and asked to confirm (no resolution code shown)", afterRes.status === "resolved" && JSON.stringify(afterRes).includes("Please confirm") && !/hardware_replaced/.test(JSON.stringify(afterRes)));
  T("replying to a resolved ticket is refused (use 'not fixed')", (await call("POST", `${GT}/${raw.id}/comments`, { body: "hello again" }, G)).s === 409);
  const nf = await call("POST", `${GT}/${raw.id}/not-fixed`, { note: "Dropped again at 9pm" }, G);
  T("'not fixed' reopens it", nf.s === 200 && sql("SELECT status FROM tickets WHERE id = ?", [raw.id]).rows[0].status !== "resolved");
  await call("POST", `/v1/tickets/${raw.id}/status`, { status: "resolved", resolutionCode: "fixed" }, l1);
  const cf = await call("POST", `${GT}/${raw.id}/confirm`, {}, G);
  T("the guest can confirm and close it", cf.s === 200 && cf.j.ticket.status === "closed");
  T("the reception alert for the fix was queued", (await call("GET", "/v1/admin/notifications", null, admin)).j.notifications.some((n) => n.template === "guest_resolved"));
  T("the guest's own list shows their ticket", (await call("GET", GT, null, G)).j.tickets.length === 1);

  // limits
  await call("POST", GT, { title: "TV has no signal", category: "tv_media" }, G);
  await call("POST", GT, { title: "Light is flickering", category: "power" }, G);
  const flood = await call("POST", GT, { title: "Door sticks a bit", category: "access" }, G);
  T("guests are rate-limited (3 reports per 30 minutes per room)", flood.s === 429);
  T("guest-made ticket events carry no user account (guests are rooms, not users)", sql("SELECT COUNT(*) AS c FROM ticket_events WHERE actor_id LIKE 'guest_%'").rows[0].c === 0);
  T("guest actions are audited", (await call("GET", "/v1/audit-log", null, admin)).j.entries.filter((e) => /^guest\./.test(e.action)).length >= 4);
  T("revoking a code ends new sessions", (await call("POST", roomCodeUrl("205") + "/revoke", {}, front)).j.revoked === 1 && (await ses(c5.j.code, "205")).s === 401);
  T("guest still sees only their own room detail", (await call("GET", `/v1/properties/${PID}/rooms/204`, null, G)).s === 200 && [403, 404].includes((await call("GET", `/v1/properties/${PID}/rooms/205`, null, G)).s));

  srv.kill("SIGKILL");
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_guest");
  process.exit(fail ? 1 : 0);
})();
