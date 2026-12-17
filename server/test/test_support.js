// Support module tests: access control, tenant isolation, workflow, SLA engine,
// tamper resistance, rate limiting. Starts the real server on a throwaway DB.
// Usage: node --no-warnings test_support.js
const http = require("http");
const path = require("path");
const fs = require("fs");
const { spawn, execFileSync } = require("child_process");

const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, ".."); // tests run with the server folder as the working directory
process.chdir(ROOT);
const ENV = { ...process.env, ...TD.fresh("test_support"), PORT: "4100", MAIKI_TICKET_RATE: "40", MAIKI_DEV_LOGIN: "1" };
let pass = 0, fail = 0;
const T = (name, cond, extra = "") => { cond ? pass++ : fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); };

const call = (method, p, body, token, raw) => new Promise((resolve, reject) => {
  const data = raw !== undefined ? raw : body ? JSON.stringify(body) : null;
  const r = http.request({ host: "localhost", port: 4100, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j, h: res.headers }); }); });
  r.on("error", reject); if (data) r.write(data); r.end();
});
// Direct DB access (for backdating clocks and tamper attempts) in a child process.
function sql(q, params = []) {
  const out = execFileSync("node", ["--no-warnings", "-e", `
    const db=require('./db/connection');
    (async()=>{try{const q=process.env.Q,p=JSON.parse(process.env.P);
      const rows=/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]);
      console.log('@@'+JSON.stringify({rows}))}catch(e){console.log('@@'+JSON.stringify({error:e.message}))}})()`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  return JSON.parse(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
}
function inproc(code) {
  const out = execFileSync("node", ["--no-warnings", "-e", `(async()=>{${code}})().then(r=>console.log('@@'+JSON.stringify(r)))`], { env: ENV, cwd: ROOT }).toString();
  return JSON.parse(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const minsAgo = (m) => new Date(Date.now() - m * 60000).toISOString();

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(4100);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const front = await tok("u_frontdesk"), mgr = await tok("u_manager"), site = await tok("u_technician"), admin = await tok("u_admin");
  const l1 = await tok("u_l1_agent"), lead = await tok("u_l1_lead"), l2 = await tok("u_l2_eng"), l3 = await tok("u_l3_eng");
  // A second tenant, to prove isolation.
  sql("INSERT INTO properties (id, name) VALUES (?, ?)", ["prop_other", "Other Hotel"]);
  sql("INSERT INTO users (id, role, name, property_id) VALUES (?, ?, ?, ?)", ["u_other_mgr", "manager", "Other Manager", "prop_other"]);
  const other = await tok("u_other_mgr");
  const P = "/v1/properties/prop_kilimani/tickets";
  const mk = async (token, over = {}) => call("POST", P, { title: "Wi-Fi down in room 204", description: "Guest cannot connect", category: "network", roomNumber: "204", ...over }, token);

  // ---------- raising tickets & input validation
  let r = await mk(front);
  const t1 = r.j.ticket;
  T("front desk raises a ticket", r.s === 201 && /^MKI-\d{6}$/.test(t1.number) && t1.status === "new" && t1.teamId === "team_l1" && t1.priority === "P3", t1 && t1.number);
  const r2 = await mk(front, { title: "Second ticket" });
  T("ticket numbers are sequential and unique", Number(r2.j.ticket.number.slice(4)) === Number(t1.number.slice(4)) + 1);
  T("unauthenticated create -> 401", (await call("POST", P, { title: "x" })).s === 401);
  T("garbage token -> clean 401 (not 500)", (await call("GET", "/v1/support/queue", null, "abc.def")).s === 401 && (await call("GET", "/v1/support/queue", null, "x")).s === 401);
  T("unknown category -> 400", (await mk(front, { category: "plumbing" })).s === 400);
  T("title too short -> 400", (await mk(front, { title: "hi" })).s === 400);
  T("control characters rejected -> 400", (await mk(front, { title: "bad\u0000title" })).s === 400);
  T("non-text title -> 400", (await mk(front, { title: { $ne: 1 } })).s === 400);
  T("oversized description -> 400", (await mk(front, { description: "x".repeat(4001) })).s === 400);
  T("unknown room -> 400", (await mk(front, { roomNumber: "999" })).s === 400);
  T("front desk cannot set P1 -> 400", (await mk(front, { priority: "P1" })).s === 400);
  T("JSON array body -> 400", (await call("POST", P, null, front, "[1,2]")).s === 400);
  T("oversized request body -> 413", (await call("POST", P, null, front, JSON.stringify({ title: "x".repeat(150000) }))).s === 413);
  const hdr = (await call("GET", "/v1/health")).h;
  T("security headers present", hdr["x-content-type-options"] === "nosniff" && hdr["cache-control"] === "no-store" && hdr["x-frame-options"] === "DENY");

  // ---------- tenant isolation (IDOR)
  T("other property's manager cannot read the ticket (404, not 403)", (await call("GET", `/v1/tickets/${t1.id}`, null, other)).s === 404);
  T("other property's manager cannot raise tickets for this property", (await mk(other)).s === 403);
  T("other property's list is empty", (await call("GET", P, null, other)).j.tickets.length === 0);
  T("site technician (not the owning team) cannot read it -> 404", (await call("GET", `/v1/tickets/${t1.id}`, null, site)).s === 404);
  T("requester can read their own ticket", (await call("GET", `/v1/tickets/${t1.id}`, null, front)).s === 200);
  T("manager of the property can read it", (await call("GET", `/v1/tickets/${t1.id}`, null, mgr)).s === 200);

  // ---------- internal notes
  T("service desk posts an internal note", (await call("POST", `/v1/tickets/${t1.id}/comments`, { body: "Looks like AP port 7 flapping", internal: true }, l1)).s === 201);
  T("front desk cannot post internal notes -> 403", (await call("POST", `/v1/tickets/${t1.id}/comments`, { body: "x", internal: true }, front)).s === 403);
  let d = await call("GET", `/v1/tickets/${t1.id}`, null, front);
  T("requester does NOT see internal notes", !d.j.timeline.some((e) => e.visibility === "internal") && d.j.permissions.internalNote === false);
  d = await call("GET", `/v1/tickets/${t1.id}`, null, l1);
  T("support staff DO see internal notes", d.j.timeline.some((e) => e.type === "internal_note") && d.j.permissions.internalNote === true);

  // ---------- assignment rules
  r = await call("POST", `/v1/tickets/${t1.id}/assign`, { assigneeId: "u_l1_agent" }, l1);
  T("agent claims a ticket (self-assign)", r.s === 200 && r.j.ticket.status === "assigned" && r.j.ticket.assigneeId === "u_l1_agent" && r.j.ticket.firstResponseAt);
  T("agent cannot assign to someone else -> 403", (await call("POST", `/v1/tickets/${t1.id}/assign`, { assigneeId: "u_l1_lead" }, l1)).s === 403);
  T("team lead can assign to a member", (await call("POST", `/v1/tickets/${t1.id}/assign`, { assigneeId: "u_l1_agent" }, lead)).s === 200);
  T("assignee must belong to the team -> 400", (await call("POST", `/v1/tickets/${t1.id}/assign`, { assigneeId: "u_l2_eng" }, lead)).s === 400);
  T("front desk cannot assign -> 403", (await call("POST", `/v1/tickets/${t1.id}/assign`, { assigneeId: "u_l1_agent" }, front)).s === 403);

  // ---------- dispatch to the site team, work, SLA pause, resolve, close
  // Technicians are Maiki OS staff: they reach a property only when sent to a job there.
  T("a Maiki technician cannot open the job before being sent", (await call("GET", `/v1/tickets/${t1.id}`, null, site)).s === 404);
  r = await call("POST", `/v1/tickets/${t1.id}/dispatch`, { technicianId: "u_technician", note: "Please check AP port 7 on floor 2" }, lead);
  T("the service-desk lead sends a Maiki technician", r.s === 200 && r.j.ticket.assigneeId === "u_technician" && r.j.ticket.dispatch && r.j.ticket.dispatch.technicianId === "u_technician" && r.j.ticket.propertyName === "Kilimani Residence");
  T("the dispatched technician can now open it", (await call("GET", `/v1/tickets/${t1.id}`, null, site)).s === 200);
  T("and finds it in My jobs", (await call("GET", "/v1/support/queue?mine=1", null, site)).j.tickets.some((x) => x.id === t1.id));
  T("illegal transition assigned -> closed -> 409", (await call("POST", `/v1/tickets/${t1.id}/status`, { status: "closed" }, site)).s === 409);
  T("start work -> in_progress", (await call("POST", `/v1/tickets/${t1.id}/status`, { status: "in_progress" }, site)).j.ticket.status === "in_progress");
  const before = (await call("GET", `/v1/tickets/${t1.id}`, null, site)).j.ticket.resolveDue;
  r = await call("POST", `/v1/tickets/${t1.id}/status`, { status: "pending_customer", note: "Waiting for guest to confirm room access" }, site);
  T("waiting on customer -> clock pauses", r.s === 200 && r.j.ticket.sla === "paused");
  sql("UPDATE tickets SET paused_at = ? WHERE id = ?", [minsAgo(100), t1.id]);
  await call("POST", `/v1/tickets/${t1.id}/status`, { status: "in_progress" }, site);
  const after = (await call("GET", `/v1/tickets/${t1.id}`, null, site)).j.ticket.resolveDue;
  const shift = (new Date(after) - new Date(before)) / 60000;
  T("resuming pushes the resolve deadline out by the paused time", Math.abs(shift - 100) < 2, `(shifted ${shift.toFixed(1)} min)`);
  T("resolve without a code -> 400", (await call("POST", `/v1/tickets/${t1.id}/status`, { status: "resolved" }, site)).s === 400);
  T("resolve with a bad code -> 400", (await call("POST", `/v1/tickets/${t1.id}/status`, { status: "resolved", resolutionCode: "magic" }, site)).s === 400);
  r = await call("POST", `/v1/tickets/${t1.id}/status`, { status: "resolved", resolutionCode: "hardware_replaced" }, site);
  T("resolve with a code", r.s === 200 && r.j.ticket.status === "resolved" && r.j.ticket.resolutionCode === "hardware_replaced");
  T("resolving ends the dispatch: the technician loses the property", r.j.ticket.dispatch === null && (await call("GET", `/v1/tickets/${t1.id}`, null, site)).s === 404 && (await call("GET", "/v1/properties/prop_kilimani/rooms", null, site)).s === 403);
  T("unrelated front desk-level user cannot close for others", (await call("POST", `/v1/tickets/${t1.id}/status`, { status: "closed" }, other)).s === 404);
  T("property manager confirms and closes", (await call("POST", `/v1/tickets/${t1.id}/status`, { status: "closed" }, mgr)).j.ticket.status === "closed");
  T("closed ticket cannot be reopened -> 409", (await call("POST", `/v1/tickets/${t1.id}/reopen`, {}, mgr)).s === 409);
  T("closed ticket rejects comments -> 409", (await call("POST", `/v1/tickets/${t1.id}/comments`, { body: "hello" }, front)).s === 409);

  // ---------- reopen
  const t3 = (await mk(front, { title: "TV not turning on", category: "tv_media" })).j.ticket;
  await call("POST", `/v1/tickets/${t3.id}/assign`, { assigneeId: "u_l1_agent" }, l1);
  await call("POST", `/v1/tickets/${t3.id}/status`, { status: "resolved", resolutionCode: "fixed" }, l1);
  r = await call("POST", `/v1/tickets/${t3.id}/reopen`, { note: "Still not working" }, front);
  T("requester reopens a resolved ticket", r.s === 200 && r.j.ticket.status === "in_progress" && r.j.ticket.resolutionCode === null);

  // ---------- escalation
  const t4 = (await mk(front, { title: "Payments not reconciling", category: "payments" })).j.ticket;
  T("escalate needs a real reason -> 400", (await call("POST", `/v1/tickets/${t4.id}/escalate`, { reason: "no" }, l1)).s === 400);
  r = await call("POST", `/v1/tickets/${t4.id}/escalate`, { reason: "Needs router-level diagnosis" }, l1);
  T("L1 escalates to L2 engineers", r.s === 200 && r.j.ticket.tier === 2 && r.j.ticket.teamId === "team_l2" && r.j.ticket.status === "new");
  T("L2 sees it in their queue", (await call("GET", "/v1/support/queue", null, l2)).j.tickets.some((x) => x.id === t4.id));
  T("L1 agent keeps visibility after escalating", (await call("GET", `/v1/tickets/${t4.id}`, null, l1)).s === 200);
  T("L1 can no longer work it -> 403", (await call("POST", `/v1/tickets/${t4.id}/assign`, { assigneeId: "u_l1_agent" }, l1)).s === 403);
  T("L2 escalates to L3", (await call("POST", `/v1/tickets/${t4.id}/escalate`, { reason: "Platform bug in webhook handler" }, l2)).j.ticket.tier === 3);
  T("L3 cannot escalate further -> 409", (await call("POST", `/v1/tickets/${t4.id}/escalate`, { reason: "nowhere to go" }, l3)).s === 409);
  T("front desk cannot see the queue -> 403", (await call("GET", "/v1/support/queue", null, front)).s === 403);

  // ---------- SLA engine
  const t5 = (await call("POST", P, { title: "All internet down", category: "network", priority: "P1" }, mgr)).j.ticket;
  T("manager can raise P1", t5 && t5.priority === "P1");
  sql("UPDATE tickets SET created_at = ?, response_due = ? WHERE id = ?", [minsAgo(20), minsAgo(5), t5.id]);
  T("sweep is admin-only", (await call("POST", "/v1/admin/support/sla-sweep", {}, mgr)).s === 403);
  let sw = (await call("POST", "/v1/admin/support/sla-sweep", {}, admin)).j;
  const t5d = (await call("GET", `/v1/tickets/${t5.id}`, null, l2)).j;
  T("response breach is recorded and the ticket auto-escalates to L2", sw.responseBreaches >= 1 && t5d.ticket.tier === 2 && t5d.ticket.responseBreached === true, JSON.stringify(sw));
  T("breach events are internal only", !(await call("GET", `/v1/tickets/${t5.id}`, null, mgr)).j.timeline.some((e) => e.type === "sla_breach") && t5d.timeline.some((e) => e.type === "sla_breach"));
  sw = (await call("POST", "/v1/admin/support/sla-sweep", {}, admin)).j;
  T("sweep is idempotent (no duplicate breach)", sw.responseBreaches === 0 && t5d.timeline.filter((e) => e.type === "sla_breach").length === 1);
  const t6 = (await mk(front, { title: "Slow Wi-Fi", priority: "P3" })).j.ticket;
  sql("UPDATE tickets SET created_at = ?, resolve_due = ?, response_due = ?, first_response_at = ? WHERE id = ?", [minsAgo(1200), new Date(Date.now() + 200 * 60000).toISOString(), new Date(Date.now() + 1000 * 60000).toISOString(), minsAgo(1100), t6.id]);
  sw = (await call("POST", "/v1/admin/support/sla-sweep", {}, admin)).j;
  T("80% warning raised internally", sw.warned >= 1 && (await call("GET", `/v1/tickets/${t6.id}`, null, l1)).j.timeline.some((e) => e.type === "sla_warning"));
  const t7 = (await mk(front, { title: "Old resolved ticket" })).j.ticket;
  await call("POST", `/v1/tickets/${t7.id}/assign`, { assigneeId: "u_l1_agent" }, l1);
  await call("POST", `/v1/tickets/${t7.id}/status`, { status: "resolved", resolutionCode: "fixed" }, l1);
  sql("UPDATE tickets SET resolved_at = ? WHERE id = ?", [minsAgo(80 * 60), t7.id]);
  sw = (await call("POST", "/v1/admin/support/sla-sweep", {}, admin)).j;
  T("unconfirmed resolved tickets auto-close after 72h", sw.autoClosed >= 1 && (await call("GET", `/v1/tickets/${t7.id}`, null, front)).j.ticket.status === "closed");

  // ---------- machine-raised tickets
  const mon = inproc(`const s=require('./db/support');const a=await s.raiseMonitoringTicket({propertyId:'prop_kilimani',category:'network',title:'Internet down',description:'auto'});const b=await s.raiseMonitoringTicket({propertyId:'prop_kilimani',category:'network',title:'Internet down',description:'auto'});return {c1:a.created,c2:b.created,team:a.ticket.team_id,pri:a.ticket.priority,same:a.ticket.id===b.ticket.id}`);
  T("monitoring alert raises one P1 ticket straight to L2 (deduplicated)", mon.c1 === true && mon.c2 === false && mon.same && mon.team === "team_l2" && mon.pri === "P1");

  // ---------- tamper resistance
  const ev = sql("SELECT id FROM ticket_events LIMIT 1").rows[0].id;
  T("DB rejects editing a ticket event", !!sql("UPDATE ticket_events SET body = 'edited' WHERE id = ?", [ev]).error);
  T("DB rejects deleting a ticket event", !!sql("DELETE FROM ticket_events WHERE id = ?", [ev]).error);
  T("DB rejects editing the audit log", !!sql("UPDATE audit_log SET action = 'nothing happened'").error);
  T("DB rejects deleting from the audit log", !!sql("DELETE FROM audit_log").error);
  T("DB rejects 'resolved' with no resolution code", !!sql("UPDATE tickets SET status = 'resolved', resolution_code = NULL WHERE id = ?", [t5.id]).error);
  T("DB rejects an unknown priority", !!sql("UPDATE tickets SET priority = 'P9' WHERE id = ?", [t5.id]).error);

  // ---------- audit
  const audit = (await call("GET", "/v1/audit-log", null, admin)).j.entries.map((e) => e.action);
  T("audit log records creates, escalations, breaches and denied access", ["ticket.create", "ticket.escalate", "ticket.sla_breach", "ticket.access_denied", "ticket.status"].every((a) => audit.includes(a)));

  // ---------- rate limiting
  let last = 0, ok = 0;
  for (let i = 0; i < 43; i++) { const x = await call("POST", P, { title: "Flood ticket " + i, category: "other" }, admin); last = x.s; if (x.s === 201) ok++; }
  T("ticket creation is rate-limited per user", last === 429 && ok === 40, `(${ok} accepted, last status ${last})`);
  const hit429 = await call("POST", P, { title: "Flood again", category: "other" }, admin);
  T("rate-limited reply carries a clear error", hit429.j.error === "rate_limited");

  srv.kill("SIGKILL");
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_support");
  process.exit(fail ? 1 : 0);
})();
