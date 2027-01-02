// End-to-end journeys: several people, each in their own browser, working one piece of work through the real apps
// from start to finish. Set-up the apps have no screen for is done through the API, and every outcome is checked on
// the server as well as on screen.
//   1. a guest reports a problem → it appears live at the service desk → a technician is sent → he works offline →
//      fixes it → the guest rates the fix → the rating is in Reports
//   2. walk-in → guest code → the guest's phone → a charge → front desk cannot check out with a balance → the manager
//      checks out with a reason → the guest's access ends
//   3. strict turnover: start, submit, the manager sends it back, resubmit, approve
//   4. two properties: neither one's people can see or change the other's, in the portal or the API
//   5. a permission change takes effect at once and is in the audit trail; taking it back does too
//   6. a new manager sets up an authenticator, then signs in with a code and with a recovery code (used once only)
//   7. password guessing: the account locks, a spraying address is blocked, but never the server itself or an
//      address on the never-block list; an admin lifts the block
// Plus the security headers every page and API answer carries.
// Usage: node --no-warnings test/test_e2e.js   (build the client first; needs Playwright + Chromium)
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const http = require("http");
const TD = require("../lib/testdb");
const totp = require("../lib/totp");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4820, BASE = `http://localhost:${PORT}`;
const ENV = { ...process.env, ...TD.fresh("test_e2e"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  MAIKI_MASTER_KEY: "e2e-test-master-key-0123456789abcdef", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_NEVER_BLOCK: "198.51.100.0/24",
  MAIKI_VISION_SIM_OUTAGES: "0", MAIKI_SMTP_HOST: "127.0.0.1", MAIKI_SMTP_PORT: "4821", MAIKI_SMTP_SECURE: "none", MAIKI_MAIL_FROM: "no-reply@maiki.test" };
const standin = require("./smtp_standin");
const mail = standin.smtpServer();
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x && !c ? "  " + x : ""}`); };
const api = (method, p, body, token, headers = {}) => new Promise((resolve, reject) => {
  const d = body ? JSON.stringify(body) : null;
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j, h: res.headers, raw: b }); }); });
  r.on("error", reject); if (d) r.write(d); r.end();
});
const dev = async (u) => (await api("POST", "/v1/auth/login", { userId: u })).j.token;
const queued = (page, owner) => page.evaluate(async (o) => {
  if (indexedDB.databases && !(await indexedDB.databases()).some((d) => d.name === "maiki-offline")) return 0;
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("maiki-offline"); r.onerror = () => reject(r.error);
    r.onsuccess = () => { const d = r.result; if (!d.objectStoreNames.contains("outbox")) { d.close(); return resolve(0); }
      const q = d.transaction("outbox").objectStore("outbox").index("owner").count(o); q.onsuccess = () => { d.close(); resolve(q.result); }; q.onerror = () => reject(q.error); };
  });
}, owner);
const until = async (fn, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await new Promise((r) => setTimeout(r, 200)); } };

let browser;
const problems = [];
async function as(user, { phone = false, headers } = {}) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true, extraHTTPHeaders: headers } : { viewport: { width: 1360, height: 860 }, extraHTTPHeaders: headers });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => problems.push(`${user || "visitor"} pageerror: ${e.message}`));
  if (user) { await page.goto(BASE + (phone && user === "u_technician" ? "/tech" : "/")); await page.evaluate((t) => sessionStorage.setItem("maiki.token", t), await dev(user)); }
  return { ctx, page };
}
const openRoom = async (page, n) => { await page.goto(BASE + "/#/rooms"); await page.reload(); await page.locator(`a.room:has-text('${n}')`).first().click(); await page.waitForSelector(`text=Room ${n}`).catch(() => {}); };
async function journey(name, fn) {
  console.log(`\n--- ${name}`);
  try { await fn(); } catch (e) { T(`${name}: ran to the end`, false, String(e.stack || e).split("\n").slice(0, 3).join(" | ")); }
}

(async () => {
  await mail.listen(4821);
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  browser = await chromium.launch();
  const adminTok = await dev("u_admin"), mgrTok = await dev("u_manager"), leadTok = await dev("u_l1_lead");
  const K = "/v1/properties/prop_kilimani";
  const rooms = (await api("GET", K + "/rooms", null, mgrTok)).j.rooms;
  const vacant = rooms.filter((r) => r.state === "vacant" && !r.arrivalAt).map((r) => r.number);
  const occupied = rooms.find((r) => r.state === "occupied").number;

  // ======================================================================================== 1
  await journey("1. guest report → live → dispatch → offline technician → fixed → rating → Reports", async () => {
    const mgr = (await as("u_manager")).page;
    await mgr.goto(BASE + "/#/reports"); await mgr.reload(); await mgr.waitForSelector(".stat:has-text('Guest rating')");
    const ratings = async () => Number((/(\d+) rating/.exec(await mgr.locator(".stat:has-text('Guest rating')").innerText()) || [0, -1])[1]);
    const before = await ratings();
    // front desk gives the guest in an occupied room their code
    const fd = (await as("u_frontdesk")).page;
    await openRoom(fd, occupied);
    await fd.click("button:has-text('New guest code')"); await fd.waitForSelector(".keybox");
    const code = (await fd.locator(".keybox").last().innerText()).trim();
    // the service desk has its queue open
    const lead = (await as("u_l1_lead")).page;
    await lead.goto(BASE + "/#/support"); await lead.reload(); await lead.waitForSelector("text=Service desk queue");
    await lead.evaluate(() => { window.__noReload = 1; });
    // the guest reports from their phone
    const g = (await as(null, { phone: true })).page;
    await g.goto(BASE + `/guest?r=${occupied}`); await g.fill("input[placeholder='XXXX-XXXX']", code); await g.click("button:has-text('Open my room')");
    await g.click("button:has-text('Help')"); await g.click("button:has-text('TV')");
    const title = "E2E the TV shows no channels";
    await g.fill("input[placeholder^=\"What's wrong\"]", title); await g.click("button:has-text('Send to the team')"); await g.waitForSelector("text=We got your message");
    const live = await lead.waitForSelector(`tr:has-text('${title}')`, { timeout: 12000 }).then(() => true, () => false);
    T("the guest's report appears in the service desk queue by itself, without a reload", live && (await lead.evaluate(() => window.__noReload)) === 1);
    const ticket = (await api("GET", "/v1/support/queue", null, leadTok)).j.tickets.find((t) => t.title === title);
    T("on the server it is a ticket for that room, marked as from a guest", !!ticket && ticket.roomNumber === occupied, JSON.stringify(ticket || {}).slice(0, 200));
    // the lead sends a technician from the ticket page
    await lead.click(`tr:has-text('${title}')`); await lead.waitForSelector(".dispatch-card #dispatch-tech");
    await lead.selectOption("#dispatch-tech", "u_technician"); await lead.fill("#dispatch-note", "Check the TV input and the aerial socket");
    await lead.click(".dispatch-card button:has-text('Send technician')"); await lead.waitForSelector(".dispatch-now:has-text('Joel')");
    // the technician's phone: the job is there; the signal goes in the corridor
    const tech = await as("u_technician", { phone: true }); const tp = tech.page;
    await tp.goto(BASE + "/tech"); await tp.reload();
    await tp.waitForSelector(`.job[data-ticket='${ticket.id}']`);
    T("the job is on the technician's phone with the lead's note", /aerial socket/.test(await tp.locator(`.job[data-ticket='${ticket.id}']`).innerText() + (await api("GET", `/v1/tickets/${ticket.id}`, null, leadTok)).j.timeline.map((e) => e.body).join(" ")));
    await tp.click(`.job[data-ticket='${ticket.id}']`); await tp.waitForSelector(".job-sheet");
    await tech.ctx.setOffline(true);
    await tp.click(".quick-reply:has-text('On my way')"); await tp.waitForSelector("text=Saved on this device");
    await tp.click("button:has-text('Start work')");
    T("offline, 'on my way' and 'start work' are kept on the phone", (await until(async () => (await queued(tp, "u_technician")) === 2 && 2)) === 2);
    await tech.ctx.setOffline(false); await tp.evaluate(() => window.dispatchEvent(new Event("online")));
    await until(async () => (await queued(tp, "u_technician")) === 0);
    let t1 = (await api("GET", `/v1/tickets/${ticket.id}`, null, leadTok)).j;
    T("back online, both arrive once: the job is in progress and the property was told he is on the way",
      t1.ticket.status === "in_progress" && t1.timeline.filter((e) => e.body === "On my way.").length === 1 && !!(t1.ticket.dispatch && t1.ticket.dispatch.onWayAt), `${t1.ticket.status}`);
    await lead.reload(); await lead.waitForSelector(".dispatch-progress");
    T("the lead's ticket page shows he is on the way", /On the way since/.test(await lead.locator(".dispatch-progress").innerText()));
    // fixed, from the phone
    await tp.click("button:text-is('Fixed')"); await tp.selectOption("select:has(option[value=fixed])", "fixed");
    await tp.fill("input[placeholder^='What did you do']", "Re-tuned the TV and tightened the aerial lead"); await tp.click("button:has-text('Confirm fixed')");
    await until(async () => (await api("GET", `/v1/tickets/${ticket.id}`, null, leadTok)).j.ticket.status === "resolved");
    T("the technician marks it fixed, with how", (await api("GET", `/v1/tickets/${ticket.id}`, null, leadTok)).j.ticket.status === "resolved");
    // the guest rates the fix
    await g.click("button:has-text('My room')").catch(() => {}); await g.click("button:has-text('Help')"); await g.waitForSelector(".rate-fix");
    await g.click(".rate-fix [data-star='5']"); await g.fill(".rate-fix input", "fixed within the hour"); await g.click(".rate-send"); await g.waitForSelector(".rated");
    const done = (await api("GET", `/v1/tickets/${ticket.id}`, null, leadTok)).j.ticket;
    T("the guest rates it 5 stars and the ticket closes", done.status === "closed" && done.guestRating && done.guestRating.stars === 5);
    await mgr.reload(); await mgr.waitForSelector(".stat:has-text('Guest rating')");
    T("the manager's Reports count the new rating", (await until(async () => { await mgr.reload(); await mgr.waitForSelector(".stat:has-text('Guest rating')"); return (await ratings()) === before + 1; }, 8000)) === true, `${before} → ${await ratings()}`);
  });

  // ======================================================================================== 2
  await journey("2. walk-in → guest code → charge → checkout with a balance needs a manager's reason", async () => {
    const room = vacant[0];
    const fd = (await as("u_frontdesk")).page;
    await openRoom(fd, room);
    await fd.click("button:text-is('Check in')");
    await fd.getByLabel("Guest name or reference").fill("E2E walk-in guest");
    await fd.getByLabel("Departure (Nairobi time)").fill(new Date(Date.now() + 2 * 86400000 + 3 * 3600000).toISOString().slice(0, 16));
    await fd.click("button:has-text('Confirm check-in')");
    await until(async () => (await api("GET", `${K}/rooms/${room}`, null, mgrTok)).j.room.state === "occupied");
    T("front desk checks a walk-in into an empty room", (await api("GET", `${K}/rooms/${room}`, null, mgrTok)).j.room.state === "occupied");
    await fd.click("button:has-text('New guest code')"); await fd.waitForSelector(".keybox");
    const code = (await fd.locator(".keybox").last().innerText()).trim();
    const g = (await as(null, { phone: true })).page;
    await g.goto(BASE + `/guest?r=${room}`); await g.fill("input[placeholder='XXXX-XXXX']", code); await g.click("button:has-text('Open my room')");
    await g.waitForSelector("text=In your room");
    T("the guest opens their room on their phone with the code", true);
    await fd.click("summary:has-text('Add a room charge')");
    await fd.getByLabel("Description").fill("E2E minibar"); await fd.getByLabel("Amount in KES").fill("1500");
    const [made] = await Promise.all([fd.waitForResponse((r) => /\/invoices$/.test(r.url()) && r.request().method() === "POST"), fd.click("button:has-text('Create invoice')")]);
    const invoiceId = ((await made.json()).invoice || {}).id;
    await fd.waitForSelector("summary:has-text('1,500 outstanding')");
    T("front desk adds a charge and the room shows KES 1,500 outstanding", true);
    await fd.click("button:text-is('Check out')");
    T("front desk cannot check out with a balance: it asks for a manager", (await fd.locator("text=Ask a manager to approve checkout with a balance").count()) === 1 && (await fd.locator("button:has-text('Confirm checkout')").isDisabled()));
    const stayId = ((await api("GET", `${K}/rooms/${room}`, null, mgrTok)).j.stays || []).find((s) => s.status === "in_house")?.id;
    const direct = await api("POST", `${K}/rooms/${room}/action`, { action: "check_out", stayId }, await dev("u_frontdesk"));
    T("...and the server refuses it too", direct.s === 409 && /manager/.test(direct.raw), `${direct.s} ${direct.raw.slice(0, 120)}`);
    const mgr = (await as("u_manager")).page;
    await openRoom(mgr, room); await mgr.click("button:text-is('Check out')");
    await mgr.getByLabel("Reason for deferring payment").fill("abc");
    T("the manager's reason must say something (5 characters or more)", await mgr.locator("button:has-text('Confirm checkout')").isDisabled());
    const reason = "Guest pays the minibar by M-Pesa tomorrow, agreed by phone";
    await mgr.getByLabel("Reason for deferring payment").fill(reason); await mgr.click("button:has-text('Confirm checkout')");
    await until(async () => (await api("GET", `${K}/rooms/${room}`, null, mgrTok)).j.room.state === "cleaning");
    const r2 = (await api("GET", `${K}/rooms/${room}`, null, mgrTok)).j;
    const bill = (await api("GET", `/v1/invoices/${invoiceId}`, null, mgrTok)).j.invoice || {};
    T("the manager checks the guest out: the room goes to housekeeping and the bill stays open", r2.room.state === "cleaning" && bill.status === "pending" && Number(bill.amount) === 1500, `${r2.room.state} ${invoiceId} ${JSON.stringify(bill).slice(0, 120)}`);
    const audit = JSON.stringify((await api("GET", "/v1/audit-log?limit=50", null, adminTok)).j.entries);
    T("the reason is in the audit trail", audit.includes(reason));
    await g.reload(); await g.waitForSelector("input[placeholder='XXXX-XXXX']");
    T("the guest's phone is signed out of the room", (await g.locator("text=In your room").count()) === 0);
    T("and the old code no longer opens it", (await api("POST", "/v1/guest/session", { roomNumber: room, code, propertyId: "prop_kilimani" })).s >= 400);
  });

  // ======================================================================================== 3
  await journey("3. strict turnover: start, submit, sent back, resubmit, approved", async () => {
    // no screen sets the cleaning rule yet (admin, through the API)
    T("an admin turns on strict turnover for the property", (await api("POST", `${K}/cleaning-policy`, { policy: "strict" }, adminTok)).s === 200);
    const room = vacant[1];
    await api("POST", `${K}/rooms/${room}/action`, { action: "needs_cleaning" }, mgrTok);
    const state = async () => (await api("GET", `${K}/rooms/${room}`, null, mgrTok)).j.room;
    const hk = (await as("u_housekeeping")).page;
    await hk.goto(BASE + "/#/cleaning"); await hk.reload(); await hk.waitForSelector(`.clean-room[data-room='${room}']`);
    const card = hk.locator(`.clean-room[data-room='${room}']`);
    T("with strict turnover, Submit waits until the clean is started", await card.locator("button:has-text('Submit')").isDisabled());
    await card.locator("button:has-text('Start')").click(); await hk.waitForSelector(`.clean-room[data-room='${room}']:has-text('started')`);
    await card.locator("button:has-text('Submit')").click(); await hk.waitForSelector(`.clean-room[data-room='${room}']:has-text('Awaiting inspection')`);
    let r = await state();
    T("housekeeping submits it: the room waits for inspection and is not ready", r.state === "cleaning" && r.inspectionPending === true);
    T("housekeeping cannot approve their own clean", (await card.locator("button:has-text('Approve')").count()) === 0 && (await api("POST", `${K}/rooms/${room}/action`, { action: "inspect" }, await dev("u_housekeeping"))).s === 403);
    const fd = (await as("u_frontdesk")).page;
    await openRoom(fd, room);
    T("front desk sees it awaiting inspection and cannot check anyone in", (await fd.locator("text=Awaiting inspection").count()) >= 1 && (await fd.locator("button:text-is('Check in')").count()) === 0);
    const mgr = (await as("u_manager")).page;
    await mgr.goto(BASE + "/#/cleaning"); await mgr.reload(); await mgr.waitForSelector(`.clean-room[data-room='${room}'] button:has-text('Reclean')`);
    await mgr.click(`.clean-room[data-room='${room}'] button:has-text('Reclean')`);
    await until(async () => (await state()).inspectionPending === false);
    T("the manager sends it back for another clean", (await state()).inspectionPending === false && (await state()).state === "cleaning");
    await hk.reload(); await hk.waitForSelector(`.clean-room[data-room='${room}'] button:has-text('Start')`);
    await card.locator("button:has-text('Start')").click(); await hk.waitForSelector(`.clean-room[data-room='${room}']:has-text('started')`);
    await card.locator("button:has-text('Submit')").click(); await hk.waitForSelector(`.clean-room[data-room='${room}']:has-text('Awaiting inspection')`);
    await mgr.reload(); await mgr.click(`.clean-room[data-room='${room}'] button:has-text('Approve')`);
    await until(async () => (await state()).state !== "cleaning");
    r = await state();
    T("resubmitted and approved: the room is ready for a guest", r.state === "vacant" && r.inspectionPending === false, r.state);
    await api("POST", `${K}/cleaning-policy`, { policy: "basic" }, adminTok);
  });

  // ======================================================================================== 4
  await journey("4. two properties stay apart, in the portal and in the API", async () => {
    const ad = (await as("u_admin")).page;
    await ad.goto(BASE + "/#/admin"); await ad.reload(); await ad.waitForSelector(".properties .prop-card");
    await ad.click(".properties button:has-text('Add property')"); await ad.waitForSelector(".add-property");
    await ad.fill("#pp-name", "Lavington Court"); await ad.fill("#pp-city", "Nairobi"); await ad.fill("#pp-floors", "1"); await ad.fill("#pp-per-floor", "4"); await ad.fill("#pp-rate", "7000");
    await ad.click(".add-property button:has-text('Add property')"); await ad.waitForSelector(".prop-card[data-prop=prop_lavington_court]");
    const L = "/v1/properties/prop_lavington_court";
    const lMgr = (await api("POST", "/v1/admin/users", { name: "Otieno Lavington", role: "manager", propertyId: "prop_lavington_court" }, adminTok)).j.user;
    const lTok = await dev(lMgr.id);
    const lm = (await as(lMgr.id)).page;
    await lm.goto(BASE + "/#/rooms"); await lm.reload(); await lm.waitForSelector("a.room");
    T("the new property's manager sees only its 4 rooms, and no property switcher", (await lm.locator("a.room").count()) === 4 && (await lm.locator("#prop-switch").count()) === 0);
    await lm.goto(BASE + "/#/support"); await lm.reload(); await lm.waitForTimeout(800);
    const kTicket = (await api("POST", `${K}/tickets`, { title: "E2E Kilimani lift is noisy", category: "other" }, await dev("u_frontdesk"))).j.ticket;
    T("their ticket list has none of Kilimani's tickets", (await lm.locator(`text=${kTicket.number}`).count()) === 0);
    await lm.goto(BASE + `/#/ticket/${kTicket.id}`); await lm.waitForTimeout(1200);
    T("opening a Kilimani ticket by its address shows nothing of it", !(await lm.locator("body").innerText()).includes(kTicket.title));
    const probes = [
      ["GET", `/v1/tickets/${kTicket.id}`], ["GET", `${K}/rooms`], ["GET", `${K}/rooms/${occupied}`], ["GET", `${K}/network/links`],
      ["POST", `${K}/rooms/${vacant[2]}/action`, { action: "needs_cleaning" }], ["POST", `/v1/tickets/${kTicket.id}/comments`, { body: "hello from next door", internal: false }],
    ];
    const answers = [];
    for (const [m, p, b] of probes) answers.push((await api(m, p, b, lTok)).s);
    T("every attempt from Lavington on Kilimani's data is refused by the server", answers.every((s) => s === 403 || s === 404), answers.join(","));
    const fdTok = await dev("u_frontdesk");
    const back = [(await api("GET", `${L}/rooms`, null, fdTok)).s, (await api("GET", `${L}/rooms/101`, null, fdTok)).s, (await api("POST", `${L}/rooms/101/action`, { action: "needs_cleaning" }, fdTok)).s];
    T("and the other way round: Kilimani's front desk cannot reach Lavington", back.every((s) => s === 403 || s === 404), back.join(","));
    T("nothing was changed by the refused attempts", (await api("GET", `${K}/rooms/${vacant[2]}`, null, mgrTok)).j.room.state === "vacant" && !(await api("GET", `/v1/tickets/${kTicket.id}`, null, leadTok)).j.timeline.some((e) => e.body === "hello from next door"));
  });

  // ======================================================================================== 5
  await journey("5. a permission change takes effect at once and is audited", async () => {
    const hkTok = await dev("u_housekeeping");
    const net = () => api("GET", `${K}/network/links`, null, hkTok).then((r) => r.s);
    T("housekeeping cannot see internet links to begin with", (await net()) === 403);
    const hk = (await as("u_housekeeping")).page;
    await hk.goto(BASE + "/#/overview"); await hk.reload(); await hk.waitForSelector(".nav a.on");
    const ad = (await as("u_admin")).page;
    await ad.goto(BASE + "/#/access"); await ad.reload(); await ad.waitForSelector(".access-grid");
    await ad.click("[data-cell='housekeeping|network.view']"); await ad.click(".save-bar button:has-text('Save changes')"); await ad.waitForSelector("text=Saved: 1 change");
    T("the admin gives housekeeping the Network page: the server allows it at once, same sign-in", (await net()) === 200);
    await hk.reload(); await hk.waitForSelector(".nav a.on");
    T("housekeeping's menu now has Network", (await hk.locator(".nav a:has-text('Network')").count()) === 1);
    await ad.goto(BASE + "/#/audit"); await ad.reload(); await ad.waitForSelector(".audit-row");
    T("the audit page shows who gave which permission", (await ad.locator(".audit-row:has-text('Gave a role a permission'):has-text('Platform Admin')").count()) >= 1);
    await ad.goto(BASE + "/#/access"); await ad.reload(); await ad.waitForSelector(".access-grid");
    await ad.click("[data-cell='housekeeping|network.view']"); await ad.click(".save-bar button:has-text('Save changes')"); await ad.waitForSelector("text=Saved: 1 change");
    T("taking it back takes effect at once too", (await net()) === 403);
    const entries = (await api("GET", "/v1/audit-log?limit=100", null, adminTok)).j.entries;
    const s = JSON.stringify(entries);
    T("both changes are in the audit trail, with role and permission", /access\.granted/.test(s) && /access\.revoked/.test(s) && /network\.view/.test(s));
    T("the audit trail still verifies as untouched", (await api("GET", "/v1/security/audit-verify", null, adminTok)).j.ok === true);
  });

  // ======================================================================================== 6
  await journey("6. a new manager: authenticator, then a code, a recovery code (once only), and a code by email", async () => {
    const ad = (await as("u_admin")).page;
    await ad.goto(BASE + "/#/admin"); await ad.reload(); await ad.waitForSelector(".people");
    await ad.click("button:has-text('Add person')");
    await ad.fill("#np-name", "Wanjiru Mwangi"); await ad.selectOption("#np-role", "manager");
    if (await ad.locator("#np-prop").count()) await ad.selectOption("#np-prop", "prop_kilimani");
    await ad.click("button:has-text('Create account')"); await ad.waitForSelector(".secret-box");
    const temp = (await ad.locator(".secret-box .temp-password").innerText()).trim();
    const uid = "u_wanjiru_mwangi";
    const sign = async (page, pw) => { await page.goto(BASE + "/"); await page.fill("#uid", uid); await page.fill("#pw", pw); await page.click("button:has-text('Continue')"); };
    const p1 = (await as(null)).page;
    await sign(p1, temp); await p1.waitForSelector("text=Set up your authenticator");
    const key = (await p1.locator(".keybox").innerText()).replace(/\s/g, "");
    await p1.fill("#code", "000000"); await p1.click("button:has-text('Turn on')"); await p1.waitForSelector("text=didn't match");
    const step = totp.stepOf();
    await p1.fill("#code", totp.hotp(key, step)); await p1.click("button:has-text('Turn on')"); await p1.waitForSelector("text=Save your recovery codes");
    const codes = await p1.locator(".codes span").allInnerTexts();
    await p1.click("button:has-text('I have saved them')"); await p1.waitForSelector("text=Choose a new password");
    const PW = "Mango-River-Lantern-47";
    await p1.fill("input[name=cur]", temp); await p1.fill("input[name=nw]", PW); await p1.fill("input[name=again]", PW); await p1.click("button:has-text('Save')");
    await p1.waitForSelector(".nav a.on:has-text('Overview')");
    T("the new manager must set up an authenticator, gets 8 recovery codes, chooses a password and gets in", codes.length === 8);
    const p2 = (await as(null)).page;
    await sign(p2, PW); await p2.waitForSelector("text=Enter your authenticator code");
    await p2.fill("#code", totp.hotp(key, step + 1)); await p2.click("button:has-text('Sign in')"); await p2.waitForSelector(".nav a.on:has-text('Overview')");
    T("next time: password, then the authenticator code", true);
    // the lost-phone backup: an email, confirmed with a code, on My account
    await p2.goto(BASE + "/#/settings"); await p2.reload(); await p2.waitForSelector(".signin-email");
    await p2.fill("#s-email", "wanjiru@kilimani.test"); await p2.click(".signin-email button:has-text('Send code')");
    await p2.waitForSelector("text=We sent a 6-digit code to w***@kilimani.test");
    await p2.fill("#s-email-code", standin.lastCode(mail, 6)); await p2.click(".signin-email button:has-text('Confirm')");
    await p2.waitForSelector(".email-current");
    T("on My account: an email is added and confirmed with the code sent to it", (await p2.locator(".email-current").innerText()) === "w***@kilimani.test");
    const pm = (await as(null)).page;
    await sign(pm, PW); await pm.waitForSelector("text=Enter your authenticator code");
    await pm.click("button:has-text('Lost your phone? Email me a code')"); await pm.waitForSelector(".email-sent");
    const emailed = standin.lastCode(mail, 8);
    T("phone lost: the sign-in emails an 8-digit code to the confirmed address", !!emailed && mail.messages.at(-1).to[0] === "<wanjiru@kilimani.test>");
    await pm.fill("#code", emailed); await pm.click("button:has-text('Sign in')"); await pm.waitForSelector(".nav a.on:has-text('Overview')");
    T("...and that code gets them in, once", true);
    const p3 = (await as(null)).page;
    await sign(p3, PW); await p3.waitForSelector("#code"); await p3.fill("#code", codes[0]); await p3.click("button:has-text('Sign in')"); await p3.waitForSelector(".nav a.on:has-text('Overview')");
    T("phone lost: a recovery code gets them in instead", true);
    const p4 = (await as(null)).page;
    await sign(p4, PW); await p4.waitForSelector("#code"); await p4.fill("#code", codes[0]); await p4.click("button:has-text('Sign in')"); await p4.waitForSelector("text=didn't work");
    T("the same recovery code does not work twice", (await p4.locator(".nav a.on").count()) === 0);
    const s = JSON.stringify((await api("GET", `/v1/audit-log?actor=${uid}&limit=50`, null, adminTok)).j.entries);
    T("the set-up and the recovery-code sign-in are in the audit trail", /auth\.mfa_enrolled/.test(s) && /recovery/i.test(s), s.slice(0, 300));
    T("...and so are the email and the emailed-code sign-in", /auth\.email_confirmed/.test(s) && /\\"mfa\\":\\"email\\"|"mfa":"email"/.test(s), s.slice(0, 300));
  });

  // ======================================================================================== 7
  await journey("7. password guessing: lock, block, never the server or an exempt address, admin lifts it", async () => {
    const made = [];
    for (let i = 0; i < 10; i++) made.push((await api("POST", "/v1/admin/users", { name: `Guard Test ${i}`, role: "frontdesk", propertyId: "prop_kilimani" }, adminTok)).j);
    const [a1, a2, a3, a4, l1, l2, l3, l4, x1, x2] = made;
    const signIn = async (page, u, pw) => {
      await page.goto(BASE + "/"); await page.fill("#uid", u.user.id); await page.fill("#pw", pw);
      const [resp] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/v1/auth/login") && r.request().method() === "POST"), page.click("button:has-text('Continue')")]);
      return resp.status();
    };
    const ATT = "203.0.113.77", EX = "198.51.100.7";
    const att = (await as(null, { headers: { "x-forwarded-for": ATT } })).page;
    const tries = [];
    for (let i = 0; i < 6; i++) tries.push(await signIn(att, a1, "Password123!" + i));
    await att.waitForSelector("text=Too many failed attempts");
    T("guessing one account's password: it locks after 5 tries and says so", tries.slice(0, 4).every((s) => s === 401) && tries[5] === 423, tries.join(","));
    T("the real owner, from anywhere, is told to wait too (the lock is on the account)", (await api("POST", "/v1/auth/login", { userId: a1.user.id, password: a1.temporaryPassword })).s === 423);
    let th = (await api("GET", "/v1/security/threats", null, adminTok)).j;
    T("a brute-force alert names the account and the address", th.alerts.some((x) => x.kind === "brute_force" && x.ip === ATT && x.actorId === a1.user.id));
    await signIn(att, a2, "Summer2026!"); await signIn(att, a3, "Summer2026!");
    th = (await api("GET", "/v1/security/threats", null, adminTok)).j;
    T("trying other accounts from the same address: it is blocked as password spraying", th.blocked.some((b) => b.ip === ATT && b.auto) && th.alerts.some((x) => x.kind === "password_spray" && x.ip === ATT));
    const blockedStatus = await signIn(att, a4, a4.temporaryPassword);
    await att.waitForSelector("text=Too many failed sign-ins from this network");
    T("from the blocked address even a right password is refused, and the page says why", blockedStatus === 403);
    // the server's own address (loopback) is never blocked
    const lo = (await as(null)).page;
    for (const u of [l1, l2, l3]) await signIn(lo, u, "Summer2026!");
    T("the same spraying from the server itself is never blocked", (await signIn(lo, l4, l4.temporaryPassword)) === 200 && !(await api("GET", "/v1/security/threats", null, adminTok)).j.blocked.some((b) => /^(127\.|::1)/.test(b.ip)));
    // an address on MAIKI_NEVER_BLOCK: alerts, but no block
    const ex = (await as(null, { headers: { "x-forwarded-for": EX } })).page;
    for (const u of [l1, l2, x1]) await signIn(ex, u, "Winter2026!");
    th = (await api("GET", "/v1/security/threats", null, adminTok)).j;
    T("an exempt address raises the alert but is not blocked", th.alerts.some((x) => x.kind === "password_spray" && x.ip === EX) && !th.blocked.some((b) => b.ip === EX));
    T("...and its people still sign in", (await signIn(ex, x2, x2.temporaryPassword)) === 200);
    // the admin sees the block on the Security page and lifts it
    const ad = (await as("u_admin")).page;
    await ad.goto(BASE + "/#/audit"); await ad.reload(); await ad.waitForSelector(`.blocked-ip[data-ip='${ATT}']`);
    await ad.click(`.blocked-ip[data-ip='${ATT}'] button:has-text('Unblock')`); await ad.waitForSelector(`.blocked-ip[data-ip='${ATT}']`, { state: "detached" });
    T("the admin lifts the block from the Security page, and that address can sign in again", (await signIn(att, a4, a4.temporaryPassword)) === 200);
    const s = JSON.stringify((await api("GET", "/v1/audit-log?limit=200", null, adminTok)).j.entries);
    T("the block, the lock and the unblock are in the audit trail", /security\.auto_block/.test(s) && /auth\.locked/.test(s) && /security\.ip_unblocked/.test(s));
  });

  // ======================================================================================== headers
  await journey("security headers on pages and API answers", async () => {
    const page = await api("GET", "/"), tech = await api("GET", "/tech"), guest = await api("GET", "/guest"), health = await api("GET", "/v1/health"), denied = await api("GET", "/v1/me");
    for (const [name, r] of [["portal page", page], ["technician app", tech], ["guest page", guest]]) {
      const csp = r.h["content-security-policy"] || "";
      T(`${name}: strict content-security policy (scripts from this server only, no framing)`, /script-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && !/unsafe-(inline|eval)/.test(csp), csp);
    }
    for (const [name, r] of [["portal page", page], ["API answer", health], ["refused API answer", denied]]) {
      T(`${name}: nosniff, no framing, no referrer, cross-origin isolation`, r.h["x-content-type-options"] === "nosniff" && r.h["x-frame-options"] === "DENY" && r.h["referrer-policy"] === "no-referrer" && r.h["cross-origin-opener-policy"] === "same-origin");
    }
    T("API answers are never cached", health.h["cache-control"] === "no-store" && denied.h["cache-control"] === "no-store");
    T("a refused API answer says nothing about the server", denied.s === 401 && !/at |\.js:|stack/i.test(denied.raw) && !health.h["x-powered-by"] && !health.h.server);
    T("plain http (no proxy saying https) gets no HSTS header", !page.h["strict-transport-security"]);
    T("behind the HTTPS proxy, HSTS is sent for a year", /max-age=31536000/.test((await api("GET", "/", null, null, { "x-forwarded-for": "203.0.113.200", "x-forwarded-proto": "https" })).h["strict-transport-security"] || ""));
    const methods = await api("PUT", "/v1/health");
    T("unknown methods are refused", methods.s === 405);
  });

  T("no page threw a script error", problems.length === 0, problems.slice(0, 5).join(" | "));
  await browser.close();
  await mail.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_e2e");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
