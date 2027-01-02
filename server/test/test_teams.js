// Admin › Teams: who works the support tickets. Central L1/L2/L3 teams take Maiki technicians and reach every
// property; a property's on-site team takes its own manager, front desk and housekeeping. A team with people keeps
// a lead; leaving hands open tickets back to the team's queue; a role change leaves teams the person no longer fits.
// Usage: node --no-warnings test/test_teams.js
const http = require("http");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4296;
const ENV = { ...process.env, ...TD.fresh("test_teams"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const TM = "/v1/admin/teams";
const W_ID = "prop_watervibe_hotel", W = `/v1/properties/${W_ID}`, WT = "team_site_watervibe_hotel";

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), kMgr = await tok("u_manager");
  const team = async (id, t = sup) => (await call("GET", TM, null, t)).j.teams.find((x) => x.id === id);

  // ---- the list
  let r = await call("GET", TM, null, sup);
  T("the super admin sees the central teams and every on-site team", r.s === 200 && ["team_l1", "team_l2", "team_l3", "team_site_kilimani"].every((id) => r.j.teams.some((t) => t.id === id)));
  const l1 = r.j.teams.find((t) => t.id === "team_l1");
  T("a team lists its people with the lead first", l1.members[0].userId === "u_l1_lead" && l1.members[0].isLead && l1.hasLead && l1.members.some((m) => m.userId === "u_l1_agent" && !m.isLead));
  T("central teams offer only technicians who are not in yet", l1.eligible.length > 0 && l1.eligible.every((p) => p.role === "technician") && !l1.eligible.some((p) => p.userId === "u_l1_agent"));
  const site = r.j.teams.find((t) => t.id === "team_site_kilimani");
  T("an on-site team names its property and offers only its own staff", site.kind === "site" && site.propertyName === "Kilimani Residence" && site.eligible.length > 0 && site.eligible.every((p) => ["manager", "frontdesk", "housekeeping"].includes(p.role)));
  // ---- /v1/me tells the portal who is support staff, so its menu never asks the queue and is refused
  { const who = site.eligible[0].userId, wt = await tok(who);
    const me = async (t) => (await call("GET", "/v1/me", null, t)).j;
    T("someone in no support team is not support staff (and no modules are paused here)", (await me(wt)).supportStaff === false && JSON.stringify((await me(wt)).modulesOff) === "[]");
    await call("POST", `${TM}/team_site_kilimani/members`, { userId: who }, sup);
    T("...joining the property's on-site team makes them support staff", (await me(wt)).supportStaff === true);
    await call("POST", `${TM}/team_site_kilimani/members/${who}/delete`, {}, sup);
    T("...and leaving it ends that", (await me(wt)).supportStaff === false);
    T("the super admin and a Maiki technician are support staff", (await me(sup)).supportStaff === true && (await me(await tok("u_l1_agent"))).supportStaff === true); }
  T("only admins manage teams", (await call("GET", TM, null, kMgr)).s === 403 && (await call("POST", `${TM}/team_l1/members`, { userId: "u_technician" }, kMgr)).s === 403);

  // ---- a second property with its own admin
  await call("POST", "/v1/properties", { name: "WaterVibe Hotel", kind: "hotel", city: "Nairobi", starter: { floors: 1, roomsPerFloor: 3, nightlyRateKes: 9000 } }, sup);
  const mk = async (name, role, propertyId = W_ID) => (await call("POST", "/v1/admin/users", { name, role, propertyId }, sup)).j.user.id;
  const wAdmin = await tok(await mk("Wv Admin", "admin")), wMgrId = await mk("Wv Manager", "manager"), wDeskId = await mk("Wv Desk", "frontdesk");
  r = await call("GET", TM, null, wAdmin);
  T("a property admin sees only their own on-site team", r.s === 200 && r.j.teams.length === 1 && r.j.teams[0].id === WT && r.j.teams[0].members.length === 0);
  T("…and it offers their own manager and front desk", r.j.teams[0].eligible.map((p) => p.userId).sort().join() === [wDeskId, wMgrId].sort().join());
  T("a property admin cannot touch a central team (it does not exist for them)", (await call("POST", `${TM}/team_l1/members`, { userId: "u_technician" }, wAdmin)).s === 404);
  T("…or another property's team", (await call("POST", `${TM}/team_site_kilimani/members`, { userId: "u_frontdesk" }, wAdmin)).s === 404
    && (await call("POST", `${TM}/team_site_kilimani/members/u_manager/delete`, {}, wAdmin)).s === 404);
  T("…or add another property's people to their own team", (await call("POST", `${TM}/${WT}/members`, { userId: "u_frontdesk" }, wAdmin)).s === 404);

  // ---- who may join
  T("a technician cannot join an on-site team", (await call("POST", `${TM}/team_site_kilimani/members`, { userId: "u_technician" }, sup)).s === 400);
  T("property staff cannot join a central team", (await call("POST", `${TM}/team_l2/members`, { userId: "u_frontdesk" }, sup)).s === 400);
  T("another property's staff cannot join an on-site team", (await call("POST", `${TM}/team_site_kilimani/members`, { userId: wDeskId }, sup)).s === 400);
  T("unknown people and teams are not found", (await call("POST", `${TM}/team_l1/members`, { userId: "u_nobody" }, sup)).s === 404 && (await call("POST", `${TM}/team_nope/members`, { userId: "u_technician" }, sup)).s === 404);

  // ---- adding and leads
  r = await call("POST", `${TM}/${WT}/members`, { userId: wMgrId }, wAdmin);
  T("the first person in an empty team becomes its lead", r.s === 201 && r.j.changed === "added" && (await team(WT)).members.find((m) => m.userId === wMgrId).isLead);
  r = await call("POST", `${TM}/${WT}/members`, { userId: wDeskId }, wAdmin);
  T("the next joins as a member", r.s === 201 && !(await team(WT)).members.find((m) => m.userId === wDeskId).isLead);
  T("adding someone already in is a no-op", (await call("POST", `${TM}/${WT}/members`, { userId: wDeskId }, wAdmin)).j.changed === null);
  r = await call("POST", `${TM}/${WT}/members`, { userId: wMgrId, lead: false }, wAdmin);
  T("the only lead cannot step down while others remain (409)", r.s === 409 && r.j.error === "needs_lead");
  T("…nor be removed", (await call("POST", `${TM}/${WT}/members/${wMgrId}/delete`, {}, wAdmin)).s === 409);
  T("a second lead can be made", (await call("POST", `${TM}/${WT}/members`, { userId: wDeskId, lead: true }, wAdmin)).j.changed === "lead");
  T("then the first may step down", (await call("POST", `${TM}/${WT}/members`, { userId: wMgrId, lead: false }, wAdmin)).s === 200 && (await team(WT)).members.filter((m) => m.isLead).length === 1);

  // ---- central membership reaches every property, now
  const fundi = await mk("Neema Fundi", "technician"), neema = await tok(fundi);
  const wDesk = await tok(wDeskId);
  const tk = (await call("POST", `${W}/tickets`, { title: "Wi-Fi down in 101", category: "network", roomNumber: "101", priority: "P2" }, wDesk)).j.ticket;
  T("a WaterVibe ticket starts in the central service desk", !!tk && tk.teamId === "team_l1", tk && tk.teamId);
  T("a technician outside the teams cannot see it", (await call("GET", `/v1/tickets/${tk.id}`, null, neema)).s === 404);
  r = await call("POST", `${TM}/team_l1/members`, { userId: fundi }, sup);
  T("the super admin adds her to the service desk", r.s === 201);
  T("she sees the ticket at once, without a restart or new sign-in", (await call("GET", `/v1/tickets/${tk.id}`, null, neema)).s === 200);
  const lead = await tok("u_l1_lead");
  r = await call("POST", `/v1/tickets/${tk.id}/assign`, { assigneeId: fundi }, lead);
  T("the lead gives her the ticket", r.s === 200 && r.j.ticket.assigneeId === fundi && r.j.ticket.status === "assigned");

  // ---- leaving hands work back
  r = await call("POST", `${TM}/team_l1/members/${fundi}/delete`, {}, sup);
  T("removing her hands her open ticket back to the queue", r.s === 200 && r.j.handedBack === 1);
  r = await call("GET", `/v1/tickets/${tk.id}`, null, lead);
  T("the ticket is unassigned and new again", r.j.ticket.assigneeId === null && r.j.ticket.status === "new");
  T("the timeline says why (internal note)", (r.j.events || r.j.timeline || []).some((e) => /left Maiki Service Desk/.test(e.body || "") && e.visibility === "internal"));
  T("she can no longer see it", (await call("GET", `/v1/tickets/${tk.id}`, null, neema)).s === 404);
  T("removing someone not in the team is not found", (await call("POST", `${TM}/team_l1/members/${fundi}/delete`, {}, sup)).s === 404);

  // ---- a role change leaves teams the person no longer fits
  await call("POST", `${TM}/team_l2/members`, { userId: fundi }, sup);
  r = await call("POST", `/v1/admin/users/${fundi}`, { role: "manager", propertyId: W_ID }, sup);
  T("a technician made a manager leaves the central teams", r.s === 200 && r.j.leftTeams.includes("Maiki Network & Power Engineers (L2)") && !(await team("team_l2")).members.some((m) => m.userId === fundi));
  r = await call("POST", `/v1/admin/users/${wDeskId}`, { propertyId: "prop_kilimani" }, sup);
  T("moving to another property leaves the old on-site team", r.j.leftTeams.length === 1 && !(await team(WT)).members.some((m) => m.userId === wDeskId));
  T("…even as its only lead: the team then shows it has none", (await team(WT)).hasLead === false && (await team(WT)).members.length === 1);

  // ---- switched-off people
  await call("POST", `/v1/admin/users/${wMgrId}/disable`, {}, sup);
  T("a switched-off person keeps their place but is shown as such", (await team(WT)).members.find((m) => m.userId === wMgrId).disabled === true);
  const kDesk2 = await mk("K Desk Two", "frontdesk", "prop_kilimani");
  await call("POST", `/v1/admin/users/${kDesk2}/disable`, {}, sup);
  T("a switched-off person cannot be added", (await call("POST", `${TM}/team_site_kilimani/members`, { userId: kDesk2 }, sup)).s === 400
    && !(await team("team_site_kilimani")).eligible.some((p) => p.userId === kDesk2));

  // ---- audit
  const log = (await call("GET", "/v1/audit-log?action=team.", null, sup)).j.entries.map((e) => e.action);
  T("every team change is audited", ["team.member_added", "team.lead_changed", "team.member_removed"].every((a) => log.includes(a)), log.join());
  const upd = (await call("GET", "/v1/audit-log?action=user.updated", null, sup)).j.entries;
  T("the role change records the teams left", upd.some((e) => JSON.stringify(e).includes("leftTeams")));

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
