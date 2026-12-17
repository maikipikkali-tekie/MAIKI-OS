// The in-app inbox (the bell): alerts land there for everyone, whatever their SMS / WhatsApp setting;
// each person sees and marks only their own; a property's items never reach another property's staff.
// Usage: node --no-warnings test/test_inbox.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4360;
const ENV = { ...process.env, ...TD.fresh("test_inbox"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const K = "/v1/properties/prop_kilimani";
let W_ID, W;
let srv;

(async () => {
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), hk = await tok("u_housekeeping"), joel = await tok("u_technician");
  const box = async (t, q = "") => (await call("GET", "/v1/me/inbox" + q, null, t)).j;

  // ---- basics
  let r = await call("GET", "/v1/me/inbox", null, front);
  T("everyone has an inbox (empty to start is fine)", r.s === 200 && Array.isArray(r.j.items) && typeof r.j.unread === "number");
  T("no token: 401", (await call("GET", "/v1/me/inbox")).s === 401);

  // ---- a dispatch reaches the technician's inbox, with or without a phone
  const t = (await call("POST", `${K}/tickets`, { title: "Inbox test: no power in 204", category: "power", roomNumber: "204", priority: "P2" }, front)).j.ticket;
  await call("POST", `/v1/tickets/${t.id}/dispatch`, { technicianId: "u_technician" }, mgr);
  let j = await box(joel);
  const job = j.items.find((x) => x.ticketId === t.id && x.kind === "ticket_assigned");
  T("Joel gets the job in his inbox", !!job && !job.read && j.unread >= 1, JSON.stringify(j.items.slice(0, 2)));
  T("the person who sent him gets nothing for their own action", !(await box(mgr)).items.some((x) => x.ticketId === t.id && x.kind === "ticket_assigned"));

  // ---- marking read
  T("marking needs ids or all", (await call("POST", "/v1/me/inbox/read", {}, joel)).s === 400);
  r = await call("POST", "/v1/me/inbox/read", { ids: [job.id] }, front);
  T("someone else cannot mark your item read", r.s === 200 && r.j.marked === 0 && !(await box(joel)).items.find((x) => x.id === job.id).read);
  r = await call("POST", "/v1/me/inbox/read", { ids: [job.id] }, joel);
  T("you mark your own item read", r.s === 200 && r.j.marked === 1 && (await box(joel)).items.find((x) => x.id === job.id).read);
  T("?unread=1 leaves read items out", !(await box(joel, "?unread=1")).items.some((x) => x.id === job.id));

  // ---- recall: the technician is told, and can still read it after losing the property
  await call("POST", `/v1/tickets/${t.id}/recall`, {}, mgr);
  j = await box(joel);
  T("a recalled technician is told in his inbox", j.items.some((x) => x.kind === "recalled" && x.ticketId === t.id));
  T("his earlier job message is still readable after the dispatch ended", j.items.some((x) => x.id === job.id));

  // ---- a room ready for today's arrival tells the front desk
  await call("POST", `${K}/rooms/109/action`, { action: "book", arrivalAt: new Date(Date.now() + 3 * 3600000).toISOString() }, front);
  await call("POST", `${K}/rooms/109/action`, { action: "needs_cleaning" }, hk);
  r = await call("POST", `${K}/rooms/109/action`, { action: "mark_clean" }, hk);
  T("housekeeping finishes a booked room", r.s === 200);
  T("front desk and manager hear the room is ready", (await box(front)).items.some((x) => x.kind === "room_ready" && /Room 109/.test(x.title)) && (await box(mgr)).items.some((x) => x.kind === "room_ready"));
  T("housekeeping does not get their own message", !(await box(hk)).items.some((x) => x.kind === "room_ready"));

  // ---- another property never sees Kilimani's items
  r = await call("POST", "/v1/properties", { name: "Inbox Test Hotel", kind: "hotel", city: "Nairobi", starter: { floors: 1, roomsPerFloor: 4, nightlyRateKes: 9000 } }, sup);
  W_ID = r.j.property.id; W = `/v1/properties/${W_ID}`;
  const wf = (await call("POST", "/v1/admin/users", { name: "Wendy Desk", role: "frontdesk", propertyId: W_ID }, sup)).j.user.id;
  const wFront = await tok(wf);
  const wt = (await call("POST", `${W}/tickets`, { title: "Other hotel: TV dead", category: "tv_media", priority: "P2" }, wFront)).j.ticket;
  T("the other hotel raised a ticket", !!wt);
  // Give the other hotel an inbox item of its own: its manager finishes a booked room, its front desk is told.
  const wMgr = await tok((await call("POST", "/v1/admin/users", { name: "Wale Manager", role: "manager", propertyId: W_ID }, sup)).j.user.id);
  const wRoom = (await call("GET", `${W}/rooms`, null, wFront)).j.rooms[0].number;
  await call("POST", `${W}/rooms/${wRoom}/action`, { action: "book", arrivalAt: new Date(Date.now() + 2 * 3600000).toISOString() }, wFront);
  await call("POST", `${W}/rooms/${wRoom}/action`, { action: "needs_cleaning" }, wMgr);
  await call("POST", `${W}/rooms/${wRoom}/action`, { action: "mark_clean" }, wMgr);
  T("the other hotel's front desk is told its room is ready", (await box(wFront)).items.some((x) => x.kind === "room_ready" && x.propertyId === W_ID));
  j = await box(wFront);
  T("the other hotel's front desk sees no Kilimani items", j.items.every((x) => x.propertyId === W_ID || x.propertyId === null));
  j = await box(front);
  T("Kilimani front desk sees no items from the other hotel", j.items.every((x) => x.propertyId !== W_ID) && !j.items.some((x) => x.ticketId === wt.id));
  r = await call("POST", "/v1/me/inbox/read", { all: true }, front);
  T("mark all read clears your unread count", r.s === 200 && r.j.unread === 0);

  // ---- the database layer: Kilimani scope cannot read the other hotel's inbox rows
  const leak = await new Promise((resolve) => {
    const code = `
      const tenant = require("./lib/tenant"); const db = require("./db/connection");
      const q = () => db.all("SELECT * FROM inbox WHERE property_id = ?", [${JSON.stringify(W_ID)}]);
      (async () => {
        const all = (await q()).length; // system scope: every property
        const k = await tenant.run(async () => { tenant.set(["prop_kilimani"]); return (await q()).length; });
        console.log(JSON.stringify({ all, n: k })); process.exit(0);
      })();`;
    const p = spawn("node", ["--no-warnings", "-e", code], { env: ENV, cwd: ROOT });
    let out = ""; p.stdout.on("data", (c) => (out += c)); p.on("close", () => { try { resolve(JSON.parse(out.trim().split("\n").pop())); } catch { resolve({ n: -1, out }); } });
  });
  T("the database itself hides the other hotel's inbox rows from Kilimani", leak.all > 0 && leak.n === 0, JSON.stringify(leak));

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  await new Promise((res) => setTimeout(res, 400));
  try { TD.cleanup("test_inbox"); } catch { /* Windows may hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
