// Fills a RUNNING demo server with realistic tickets so every screen has something to show.
// Needs the server started with MAIKI_DEV_LOGIN=1 (demo only) and SQLITE_PATH set to the same file.
// Usage: PORT=4900 SQLITE_PATH=/tmp/demo.db MAIKI_DEV_LOGIN=1 node scripts/seed-demo.js
const http = require("http");
const db = require("../db/connection");
const PORT = process.env.PORT || 4000, PID = "prop_kilimani";
const api = (method, p, body, token) => new Promise((resolve, reject) => { const d = body ? JSON.stringify(body) : null; const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } }, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); }); r.on("error", reject); if (d) r.write(d); r.end(); });
const tok = async (u) => (await api("POST", "/v1/auth/login", { userId: u })).j.token;
const mins = (m) => new Date(Date.now() - m * 60000).toISOString();
const plus = (m) => new Date(Date.now() + m * 60000).toISOString();
(async () => {
  const [front, mgr, l1, lead, l2, site, admin] = await Promise.all(["u_frontdesk", "u_manager", "u_l1_agent", "u_l1_lead", "u_l2_eng", "u_technician", "u_admin"].map(tok));
  const mk = async (t, b) => (await api("POST", `/v1/properties/${PID}/tickets`, b, t)).j.ticket;
  const phones = { u_l1_agent: ["0711 204 204", "sms"], u_l1_lead: ["0722 100 200", "whatsapp"], u_technician: ["0733 305 305", "sms"], u_l2_eng: ["0744 800 900", "sms"] };
  for (const [u, [p, c]] of Object.entries(phones)) await api("POST", "/v1/me/notifications", { phone: p, channel: c }, await tok(u));

  const t1 = await mk(front, { category: "network", roomNumber: "204", priority: "P2", title: "Wi-Fi down in room 204", description: "Guest cannot connect. Other rooms on floor 2 are fine. Guest has tried forgetting the network." });
  await api("POST", `/v1/tickets/${t1.id}/assign`, { assigneeId: "u_l1_agent" }, lead);
  await api("POST", `/v1/tickets/${t1.id}/comments`, { body: "Hello, can you ask the guest to forget and rejoin the network? We are checking the access point." }, l1);
  await api("POST", `/v1/tickets/${t1.id}/comments`, { body: "AP on port 7 drops every ~90s. Looks like a bad patch lead. Dispatching to site.", internal: true }, l1);
  await api("POST", `/v1/tickets/${t1.id}/assign`, { teamId: "team_site_kilimani", note: "Please check the patch lead at AP port 7, floor 2" }, l1);
  await api("POST", `/v1/tickets/${t1.id}/assign`, { assigneeId: "u_technician" }, await tok("u_manager"));
  await api("POST", `/v1/tickets/${t1.id}/status`, { status: "in_progress" }, site);
  await db.run("UPDATE tickets SET created_at = ?, response_due = ?, first_response_at = ?, resolve_due = ? WHERE id = ?", [mins(400), mins(370), mins(395), plus(80), t1.id]);

  const t2 = await mk(front, { category: "tv_media", roomNumber: "203", priority: "P3", title: "Smart TV not connecting in room 203", description: "Shows 'no network'. Wi-Fi on phones works." });
  const t3 = await mk(mgr, { category: "payments", priority: "P2", title: "M-Pesa prompts delayed at the front desk", description: "STK prompts take over a minute to appear for guests paying at reception." });
  await db.run("UPDATE tickets SET created_at = ?, response_due = ?, resolve_due = ? WHERE id = ?", [mins(50), mins(20), plus(430), t3.id]);
  const t4 = await mk(front, { category: "other", facilityId: "fac_laundry", priority: "P3", title: "Laundry machine 3 is leaking", description: "Water on the floor near machine 3. Switched it off at the wall." });
  await api("POST", `/v1/tickets/${t4.id}/assign`, { assigneeId: "u_l1_agent" }, lead);
  await api("POST", `/v1/tickets/${t4.id}/assign`, { teamId: "team_site_kilimani" }, l1);
  await api("POST", `/v1/tickets/${t4.id}/status`, { status: "pending_customer" }, await tok("u_manager")).catch(() => {});
  const t5 = await api("POST", `/v1/properties/${PID}/tickets`, { category: "network", priority: "P1", channel: "phone", title: "Primary internet link degraded, no backup available", description: "Packet loss 38% on the primary link for 6 minutes. Backup link unavailable." }, l1); 
  await mk(front, { category: "other", roomNumber: "402", priority: "P4", title: "Add a second TV in room 402", description: "Guest booked for 3 weeks and asked for a TV in the bedroom." });
  const t7 = await mk(front, { category: "access", roomNumber: "305", priority: "P3", title: "Door lock battery low in room 305" });
  await api("POST", `/v1/tickets/${t7.id}/assign`, { assigneeId: "u_l1_agent" }, lead); await api("POST", `/v1/tickets/${t7.id}/status`, { status: "resolved", resolutionCode: "hardware_replaced" }, l1);
  // a guest report
  const code = (await api("POST", `/v1/properties/${PID}/rooms/204/access-code`, { hours: 72 }, front)).j.code;
  const gt = (await api("POST", "/v1/guest/session", { propertyId: PID, roomNumber: "204", code })).j.token;
  await api("POST", "/v1/guest/tickets", { category: "tv_media", title: "TV remote not working", description: "Batteries seem flat" }, gt);
  await api("POST", "/v1/admin/support/sla-sweep", {}, admin);
  await api("POST", "/v1/admin/notifications/run", {}, admin);
  await db.run("UPDATE facilities SET status = 'limited', note = 'Machine 3 out of service while we repair a leak.' WHERE id = 'fac_laundry'");
  console.log(JSON.stringify({ guestCode: code, wifiTicket: t1.id, wifi: t1.number }));
})().catch((e) => { console.error(e); process.exit(1); });
