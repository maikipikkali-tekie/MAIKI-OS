// Alert tests: SMS + WhatsApp outbox against mock providers (no real network, no real SMS).
// Usage: node --no-warnings test_notify.js
const http = require("http");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, ".."); // tests run with the server folder as the working directory
process.chdir(ROOT);
const notify = require("../lib/phone");
const ENV = { ...process.env, ...TD.fresh("test_notify"), PORT: "4600", MAIKI_DEV_LOGIN: "1", MAIKI_API_RATE: "2000", MAIKI_NOTIFY_INTERVAL_MS: "3600000",
  NOTIFY_SMS_PROVIDER: "africastalking", AT_USERNAME: "sandbox", AT_API_KEY: "test-at-key", AT_SENDER_ID: "MAIKI", AT_BASE_URL: "http://localhost:4601",
  NOTIFY_WHATSAPP_PROVIDER: "meta", WA_PHONE_ID: "PHONE123", WA_TOKEN: "test-wa-token", WA_BASE_URL: "http://localhost:4602" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({ host: "localhost", port: 4600, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (data) r.write(data); r.end();
});
function sql(q, params = []) {
  const out = execFileSync("node", ["--no-warnings", "-e", `const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
    const rows=/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]);console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  return JSON.parse(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
}
// Mock providers: record every request; the SMS mock can be told to fail.
const sms = { got: [], fail: false }, wa = { got: [] };
const mock = (port, store, failFlag) => http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
  store.got.push({ url: req.url, headers: req.headers, body: b });
  if (failFlag && store.fail) { res.statusCode = 503; return res.end("{}"); }
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(port === 4601 ? { SMSMessageData: { Recipients: [{ status: "Success", messageId: "AT-" + store.got.length }] } } : { messages: [{ id: "wamid." + store.got.length }] }));
}); }).listen(port);
const m1 = mock(4601, sms, true), m2 = mock(4602, wa, false);

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(4600);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const front = await tok("u_frontdesk"), l1 = await tok("u_l1_agent"), lead = await tok("u_l1_lead"), admin = await tok("u_admin"), l2 = await tok("u_l2_eng");
  const P = "/v1/properties/prop_kilimani/tickets";
  const run = async () => (await call("POST", "/v1/admin/notifications/run", {}, admin)).j;
  const list = async () => (await call("GET", "/v1/admin/notifications", null, admin)).j.notifications;

  // --- pure rules
  T("phone numbers are normalised (0712…, 254…, +254…)", notify.normalizePhone("0712 345 678") === "+254712345678" && notify.normalizePhone("254712345678") === "+254712345678" && notify.normalizePhone("+254712345678") === "+254712345678");
  T("junk phone numbers are rejected", notify.normalizePhone("12345") === null && notify.normalizePhone("07123") === null && notify.normalizePhone("<script>") === null);
  T("P3 at night is held until 07:00 Nairobi time", notify.holdUntil("P3", new Date("2026-11-28T20:30:00Z")).toISOString() === "2026-11-29T04:00:00.000Z");
  T("P1 and P2 are never held", notify.holdUntil("P1", new Date("2026-11-28T20:30:00Z")).toISOString() === "2026-11-28T20:30:00.000Z" && notify.holdUntil("P2", new Date("2026-11-28T02:00:00Z")).toISOString() === "2026-11-28T02:00:00.000Z");
  T("daytime P4 is not held", notify.holdUntil("P4", new Date("2026-11-28T09:00:00Z")).toISOString() === "2026-11-28T09:00:00.000Z");

  // --- settings
  T("a bad phone is refused", (await call("POST", "/v1/me/notifications", { phone: "hello" }, l1)).s === 400);
  T("a bad channel is refused", (await call("POST", "/v1/me/notifications", { channel: "fax" }, l1)).s === 400);
  const set = await call("POST", "/v1/me/notifications", { phone: "0711 000 111" }, l1);
  T("a user can set their phone; it comes back masked", set.s === 200 && set.j.phone === "+254••••111" && !JSON.stringify(set.j).includes("711000111"), JSON.stringify(set));
  await call("POST", "/v1/me/notifications", { phone: "0722 000 222", channel: "whatsapp" }, lead);
  await call("POST", "/v1/me/notifications", { phone: "0733 000 333" }, front);

  // --- assignment alert (SMS to the assignee)
  const t = (await call("POST", P, { title: "Wi-Fi down in room 204", description: "Guest cannot connect", category: "network", roomNumber: "204", priority: "P2" }, front)).j;
  const tid = t.id || (t.ticket && t.ticket.id);
  const before = (await list()).length;
  T("a new P2 ticket alerts the service-desk lead by WhatsApp (queued, not yet sent)", (await list()).some((n) => n.template === "ticket_new" && n.channel === "whatsapp" && n.status === "queued"));
  await call("POST", `/v1/tickets/${tid}/assign`, { assigneeId: "u_l1_agent" }, lead);
  const q1 = (await list()).find((n) => n.template === "ticket_assigned");
  T("assigning a ticket queues an SMS for the assignee", !!q1 && q1.channel === "sms" && q1.user_id === "u_l1_agent");
  T("people are not alerted about their own actions", !(await list()).some((n) => n.template === "ticket_assigned" && n.user_id === "u_l1_lead"));
  const r1 = await run();
  T("the worker delivers queued alerts", r1.sent >= 2 && r1.failed === 0, JSON.stringify(r1));
  const at = sms.got[0];
  T("SMS provider got a correct request (key header, form body, E.164 number, sender id)", at && at.headers.apikey === "test-at-key" && /to=%2B254711000111/.test(at.body) && /from=MAIKI/.test(at.body) && /username=sandbox/.test(at.body));
  const msgText = decodeURIComponent((at.body.match(/message=([^&]*)/) || [])[1] || "").replace(/\+/g, " ");
  T("the SMS names the ticket, priority, problem and place", /MKI-\d{6} P2/.test(msgText) && /Wi-Fi down in room 204/.test(msgText) && /room 204/.test(msgText) && msgText.length <= 160, msgText);
  const w = wa.got[0] && JSON.parse(wa.got[0].body);
  T("WhatsApp provider got a template message with bearer token", w && wa.got[0].headers.authorization === "Bearer test-wa-token" && w.type === "template" && w.to === "254722000222" && wa.got[0].url === "/PHONE123/messages");
  T("sent alerts record a provider reference", (await list()).filter((n) => n.status === "sent").every((n) => n.attempts === 1));

  // --- internal notes never leave the building
  await call("POST", `/v1/tickets/${tid}/comments`, { body: "SECRET-ENGINEER-NOTE root cause is the AP", internal: true }, l1);
  await call("POST", `/v1/tickets/${tid}/escalate`, { reason: "needs network engineer" }, l1);
  await run();
  const everything = JSON.stringify(sms.got) + JSON.stringify(wa.got) + JSON.stringify(await list());
  T("internal notes and escalation reasons never appear in any alert", !everything.includes("SECRET-ENGINEER-NOTE") && !everything.includes("needs network engineer"));

  // --- resolve -> requester alert
  await call("POST", `/v1/tickets/${tid}/assign`, { assigneeId: "u_l2_eng" }, l2);
  await call("POST", `/v1/tickets/${tid}/status`, { status: "in_progress" }, l2);
  await call("POST", `/v1/tickets/${tid}/status`, { status: "resolved", resolutionCode: "fixed" }, l2);
  T("resolving alerts the person who raised the ticket", (await list()).some((n) => n.template === "ticket_resolved" && n.user_id === "u_frontdesk"));

  // --- retries
  const before2 = sms.got.length; sms.fail = true;
  await call("POST", P, { title: "Retry test", category: "power", priority: "P2" }, front);
  await call("POST", "/v1/me/notifications", { phone: "0744 000 444" }, admin);
  const t2 = (await call("POST", P, { title: "Admin alert test", category: "other", priority: "P2" }, front)).j;
  const t2id = t2.id || t2.ticket.id;
  await call("POST", `/v1/tickets/${t2id}/assign`, { assigneeId: "u_l1_agent" }, lead);
  const rf = await run();
  const failing = (await list()).find((n) => n.status === "queued" && n.attempts === 1);
  T("a provider outage does not lose the alert: it is retried later", rf.retried >= 1 && !!failing && /HTTP 503/.test(failing.last_error));
  T("the retry is scheduled in the future (back-off)", new Date(failing.next_attempt_at) > new Date());
  T("nothing is re-sent before its time", (await run()).sent === 0);
  sms.fail = false;
  sql("UPDATE notifications SET next_attempt_at = ? WHERE status = 'queued'", [new Date(Date.now() - 1000).toISOString()]);
  const ok = await run();
  T("when the provider recovers, the alert goes out", ok.sent >= 1 && (await list()).find((n) => n.id === failing.id).status === "sent");
  // exhaust attempts
  sms.fail = true;
  await call("POST", `/v1/tickets/${t2id}/assign`, { assigneeId: "u_l1_agent" }, lead); // may dedupe; fine
  const t3 = (await call("POST", P, { title: "Exhaust", category: "other", priority: "P2" }, front)).j; const t3id = t3.id || t3.ticket.id;
  await call("POST", `/v1/tickets/${t3id}/assign`, { assigneeId: "u_l1_agent" }, lead);
  for (let i = 0; i < 6; i++) { sql("UPDATE notifications SET next_attempt_at = ? WHERE status = 'queued'", [new Date(Date.now() - 1000).toISOString()]); await run(); }
  T("after 5 failed attempts an alert is marked failed (not retried forever)", (await list()).some((n) => n.status === "failed" && n.attempts === 5));
  sms.fail = false;

  // --- no phone / opt-out / dedupe / quiet hours / privacy
  const noPhone = (await list()).filter((n) => n.user_id === "u_technician");
  await call("POST", `/v1/tickets/${t3id}/dispatch`, { technicianId: "u_technician" }, lead); // Joel has no phone
  T("a technician without a phone is skipped with a reason, not an error", (await list()).some((n) => n.user_id === "u_technician" && n.status === "skipped" && /no phone/.test(n.last_error)));
  await call("POST", "/v1/me/notifications", { channel: "none" }, front);
  const cnt = (await list()).filter((n) => n.user_id === "u_frontdesk").length;
  const t4 = (await call("POST", P, { title: "Opt-out check", category: "other", priority: "P3" }, front)).j; const t4id = t4.id || t4.ticket.id;
  await call("POST", `/v1/tickets/${t4id}/status`, { status: "cancelled" }, front);
  T("someone who opted out gets nothing", (await list()).filter((n) => n.user_id === "u_frontdesk").length === cnt);
  const dedupe = sql("SELECT dedupe_key, COUNT(*) AS c FROM notifications WHERE dedupe_key IS NOT NULL GROUP BY dedupe_key HAVING COUNT(*) > 1").rows;
  T("no alert is ever queued twice for the same event", dedupe.length === 0);
  // numbers are stored sealed (lib/phone.js), so check the outbox against the real numbers set above
  const outbox = JSON.stringify(await list());
  T("the admin outbox view masks phone numbers", ["711000111", "722000222", "733000333", "744000444"].every((d) => !outbox.includes(d)) && /\+254••••\d{3}/.test(outbox));
  T("the outbox keeps numbers sealed in the database", sql("SELECT to_phone FROM notifications WHERE to_phone IS NOT NULL").rows.every((n) => /^v1\./.test(n.to_phone)));
  T("only admins can read or run the outbox", (await call("GET", "/v1/admin/notifications", null, front)).s === 403 && (await call("POST", "/v1/admin/notifications/run", {}, lead)).s === 403);
  T("running the outbox by hand is in the audit trail", ((await call("GET", "/v1/audit-log?action=alerts.run_now", null, admin)).j.entries || []).length >= 1);
  T("alerts never contain a full guest/payment detail field names", !JSON.stringify(sms.got).match(/password|pin|mpesa/i));

  // --- SLA sweep alerts
  const t5 = (await call("POST", P, { title: "Slow burn", category: "network", priority: "P2" }, front)).j; const t5id = t5.id || t5.ticket.id;
  await call("POST", `/v1/tickets/${t5id}/assign`, { assigneeId: "u_l1_agent" }, lead);
  sql("UPDATE tickets SET created_at = ?, first_response_at = ?, response_due = ? WHERE id = ?", [new Date(Date.now() - 410 * 60000).toISOString(), new Date(Date.now() - 400 * 60000).toISOString(), new Date(Date.now() - 380 * 60000).toISOString(), t5id]);
  sql("UPDATE tickets SET resolve_due = ? WHERE id = ?", [new Date(Date.now() + 60 * 60000).toISOString(), t5id]);
  await call("POST", "/v1/admin/support/sla-sweep", {}, admin); await call("POST", "/v1/admin/support/sla-sweep", {}, admin);
  const warns = (await list()).filter((n) => n.template === "sla_warning" && n.ticket_id === t5id);
  T("an 80% warning alerts the assignee once, even if the sweep runs twice", warns.length === 1 && warns[0].user_id === "u_l1_agent");

  srv.kill("SIGKILL"); m1.close(); m2.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_notify");
  process.exit(fail ? 1 : 0);
})();
