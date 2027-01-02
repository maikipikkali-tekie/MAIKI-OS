// Browser end-to-end test: the real pages, real sign-in with MFA, a guest on a phone, a technician going offline.
// Usage: npm run test:ui from the repository root (builds the client, needs Playwright + Chromium)
const { chromium } = require("playwright");
const { spawn, execFileSync } = require("child_process");
const http = require("http");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, ".."); // tests run with the server folder as the working directory
process.chdir(ROOT);
const totp = require("../lib/totp");
const PW0 = "Pilot-Pass-2026!", PW1 = "My-Own-Strong-Pass-1";
if (!require("fs").existsSync(require("path").join(ROOT, "..", "client", "dist", "index.html")) && !process.env.MAIKI_CLIENT_DIST) {
  console.error("Build the web apps first: run `npm run test:ui` from the repository root (it builds them), or `npm run build`.");
  process.exit(1);
}
const ENV = { ...process.env, ...TD.fresh("test_ui"), PORT: "4800", MAIKI_SEED_PASSWORD: PW0, MAIKI_DEV_LOGIN: "1", MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000", MAIKI_MASTER_KEY: "ui-test-master-key-0123456789abcd", MAIKI_DEV_KEY_FILE: "/tmp/maiki-ui-key", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_STEPUP_SECONDS: "8", MAIKI_ENERGY_BACKFILL_HOURS: "96", MAIKI_VISION_SIM_OUTAGES: "0", MAIKI_VISION_BACKFILL_HOURS: "12" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const BASE = "http://localhost:4800";
const api = (method, p, body, token) => new Promise((resolve, reject) => { const d = body ? JSON.stringify(body) : null; const r = http.request({ host: "localhost", port: 4800, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } }, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); }); r.on("error", reject); if (d) r.write(d); r.end(); });
const dev = async (u) => (await api("POST", "/v1/auth/login", { userId: u })).j.token;
// What waits in a person's outbox on the device (IndexedDB "maiki-offline", lib/offlineStore.ts). Never creates the
// database: the app must be the one to open it, with its tables.
const queued = (page, owner) => page.evaluate(async (o) => {
  if (indexedDB.databases && !(await indexedDB.databases()).some((d) => d.name === "maiki-offline")) return [];
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("maiki-offline");
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains("outbox")) { d.close(); return resolve([]); }
      const q = d.transaction("outbox").objectStore("outbox").index("owner").getAll(o);
      // in the order the phone sends them (lib/offlineStore.ts): oldest first; the index alone orders by the random id
      q.onsuccess = () => { d.close(); resolve(q.result.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1)).map((a) => ({ id: a.id, path: a.path, label: a.label, photo: a.photo ? a.photo.size : 0, problem: a.problem || "" }))); };
      q.onerror = () => { d.close(); reject(q.error); };
    };
  });
}, owner);
const untilQueued = async (page, owner, n, ms = 15000) => { const t0 = Date.now(); for (;;) { const q = await queued(page, owner); if (q.length === n) return q; if (Date.now() - t0 > ms) return q; await page.waitForTimeout(200); } };

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(4800);
  const browser = await chromium.launch();
  const problems = [];
  const watch = (page, name) => { page.on("pageerror", (e) => problems.push(`${name} pageerror: ${e.message}`)); page.on("console", (m) => { if (m.type() === "error" && !/net::ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) problems.push(`${name} console: ${m.text()}`); }); };
  const sign = async (page, uid, pw) => { await page.goto(BASE + "/"); await page.fill("#uid", uid); await page.fill("#pw", pw); await page.click("button:has-text('Continue')"); };

  // ---------- front desk: first sign-in forces a new password
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, colorScheme: "dark" }); const fd = await ctx.newPage(); watch(fd, "frontdesk");
  await sign(fd, "u_frontdesk", "wrong-password-0"); await fd.waitForSelector("text=Wrong user ID or password");
  T("a wrong password shows a plain message", true);
  await fd.fill("#pw", PW0); await fd.click("button:has-text('Continue')");
  await fd.waitForSelector("text=Choose a new password");
  T("a temporary password forces a change before anything else", true);
  await fd.fill("input[name=cur]", PW0); await fd.fill("input[name=nw]", PW1); await fd.fill("input[name=again]", PW1 + "x"); await fd.click("button:has-text('Save')");
  await fd.waitForSelector("text=The two new passwords are not the same");
  T("two different new passwords are not saved", (await fd.locator("input[name=nw]").count()) === 1);
  await fd.click(".pw-toggle >> nth=1");
  T("the eye button shows what was typed", (await fd.locator("input[name=nw]").getAttribute("type")) === "text" && (await fd.locator("input[name=nw]").inputValue()) === PW1 && (await fd.locator("input[name=cur]").getAttribute("type")) === "password");
  // this used to drop the person back at the sign-in page, as if the new password had been saved
  await fd.fill("input[name=again]", PW1); await fd.fill("input[name=cur]", "not-the-temporary-one"); await fd.click("button:has-text('Save')");
  await fd.waitForSelector(".cur-err");
  T("a wrong current password is explained and the screen stays", (await fd.locator(".cur-err").innerText()).includes("Nothing was changed") && (await fd.locator("#uid").count()) === 0 && (await fd.locator("input[name=nw]").inputValue()) === PW1);
  await fd.fill("input[name=cur]", PW0); await fd.click("button:has-text('Save')");
  await fd.waitForSelector("h1:has-text('Good')");
  T("front desk lands on the Overview after changing password", await fd.locator(".nav a.on").innerText() === "Overview");
  T("the animated water surface is on the portal", (await fd.locator(".surface .surface-layer").count()) === 3 && (await fd.locator(".uw").count()) === 1);
  T("the interface font is served and in use (not a fallback)", await fd.evaluate(async () => { await document.fonts.ready; return [...document.fonts].some((f) => /inter/i.test(f.family) && f.status === "loaded"); }));
  await fd.click(".nav a:has-text('Support')"); await fd.waitForSelector("text=Support tickets");
  T("the Support page opens from the sidebar", await fd.locator(".nav a.on").innerText() === "Support");

  // raise a ticket through the form, with hostile text
  await fd.click("a:has-text('Raise a ticket')");
  await fd.selectOption("select >> nth=1", "room"); await fd.fill("input[placeholder^='Room number']", "204");
  await fd.fill("input[placeholder^='e.g. Wi-Fi']", "<img src=x onerror=window.__xss=1> Wi-Fi down"); await fd.fill("textarea", "<script>window.__xss=2</script> guest cannot connect");
  await fd.click("button:has-text('Submit ticket')");
  await fd.waitForSelector("h3:has-text('Timeline')");
  const xss1 = await fd.evaluate(() => window.__xss);
  T("a ticket raised in the form opens its page", /#\/ticket\//.test(fd.url()));
  T("hostile text is shown as plain text and never runs", xss1 === undefined && (await fd.locator("h1").innerText()).includes("<img src=x"));
  await fd.goto(BASE + "/#/support"); await fd.waitForSelector("tbody tr:has-text('MKI-')");
  T("the new ticket is in the list", (await fd.locator("tbody tr").count()) === 1 && (await fd.evaluate(() => window.__xss)) === undefined);

  // rooms: open 204, see details, issue a guest code
  await fd.click(".nav a:has-text('Rooms')"); await fd.waitForSelector(".room");
  await fd.click("a.room:has-text('204')"); await fd.waitForSelector("text=Standard Studio");
  T("the room panel shows type, devices and the open ticket", (await fd.locator("text=Wi-Fi access point").count()) > 0 && (await fd.locator("a.job").count()) === 1);
  await fd.click("button:has-text('New guest code')"); await fd.waitForSelector(".keybox");
  const guestCode = (await fd.locator(".keybox").last().innerText()).trim();
  T("front desk can issue a guest code from the room panel", /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(guestCode), guestCode);
  await fd.click(".nav a:has-text('Facilities')"); await fd.waitForSelector("text=Rooftop Pool");
  await fd.selectOption("select >> nth=0", "limited"); // first facility card status select
  await fd.click("button:has-text('Update status') >> nth=0"); await fd.waitForSelector("text=updated");
  T("facilities show open-now and status controls for front desk", (await fd.locator("text=Open now").count()) > 0 && (await fd.locator("button:has-text('Update status')").count()) > 0);
  // facility names must be readable: their colour must stand clear of the page behind them
  const lum = (c) => { const [r, g, b] = c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const titleColor = () => fd.evaluate(() => getComputedStyle(document.querySelector(".fac h2")).color);
  T("facility names are readable on the dark theme", lum(await titleColor()) > 180, await titleColor());
  // appearance: Auto by default, switch to light and back from the sidebar
  T("appearance starts on Auto (follows the device)", (await fd.evaluate(() => document.documentElement.dataset.theme || "auto")) === "auto" && (await fd.locator(".theme-switch [data-theme-option=auto][aria-checked=true]").count()) === 1);
  await fd.click(".theme-switch [data-theme-option=light]");
  T("the light switch turns the whole page light", (await fd.evaluate(() => document.documentElement.dataset.theme)) === "light" && lum(await fd.evaluate(() => getComputedStyle(document.body).backgroundColor)) > 200 && lum(await titleColor()) < 80);
  await fd.reload(); await fd.waitForSelector(".fac h2");
  T("the choice is remembered after a reload", (await fd.evaluate(() => document.documentElement.dataset.theme)) === "light");
  await fd.click(".theme-switch [data-theme-option=dark]");
  T("the dark switch turns it dark again", (await fd.evaluate(() => document.documentElement.dataset.theme)) === "dark" && lum(await fd.evaluate(() => getComputedStyle(document.body).backgroundColor)) < 40);
  await fd.click(".theme-switch [data-theme-option=auto]");

  // room states: book an empty room, check the guest in, check them out; the tile changes each time
  await fd.click(".nav a:has-text('Rooms')"); await fd.waitForSelector("a.room.vacant:has-text('109')");
  T("the rooms board shows all five states in its legend", (await fd.locator(".legend button").count()) === 5);
  await fd.click("a.room:has-text('109')"); await fd.click("button:text-is('Book')"); await fd.waitForSelector("#arrival");
  { const arr = await fd.locator("#arrival").inputValue(), dep = await fd.getByLabel("Departure (Nairobi time)").inputValue();
    T("a new booking starts with the usual departure filled in: 10:00 the day after the arrival", /T10:00$/.test(dep) && dep.slice(0, 10) > arr.slice(0, 10), arr + " → " + dep);
    T("...and a greyed-out button says what is missing", /Add the guest's name to continue/.test(await fd.locator(".stay-missing").innerText()) && await fd.locator("button:has-text('Confirm booking')").isDisabled()); }
  await fd.getByLabel("Guest name or reference").fill("Demo guest");
  T("...which goes once the name is there", (await fd.locator(".stay-missing").count()) === 0 && !(await fd.locator("button:has-text('Confirm booking')").isDisabled()));
  await fd.getByLabel("Departure (Nairobi time)").fill(new Date(Date.now()+3*86400000).toISOString().slice(0,16));
  await fd.click("button:has-text('Confirm booking')"); await fd.waitForSelector("a.room.booked:has-text('109')");
  T("booking makes the tile 'booked' and shows the arrival", /Tmrw/.test(await fd.locator("a.room:has-text('109')").innerText()) && /arriving Tomorrow/.test(await fd.locator("a.room:has-text('109')").getAttribute("title")));
  await fd.click("button:has-text('Check in')"); await fd.click("button:has-text('Confirm check-in')"); await fd.waitForSelector("a.room.occupied:has-text('109')");
  await fd.click("button:has-text('Check out')"); await fd.click("button:has-text('Confirm checkout')"); await fd.waitForSelector("a.room.cleaning:has-text('109')");
  await fd.getByText("This room needs cleaning or inspection before check-in.", { exact:true }).waitFor();
  T("checkout awaits housekeeping and disables new guest codes", (await fd.getByRole("button", {name:"New guest code"}).count()) === 0);

  // ---------- guest on a phone
  await api("POST", "/v1/properties/prop_kilimani/guest-info", { wifiName: "Kilimani-Guest", wifiPassword: "karibu2026" }, await dev("u_admin"));
  const gctx = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true }); const g = await gctx.newPage(); watch(g, "guest");
  await g.goto(BASE + "/guest?r=204"); await g.fill("input[placeholder='XXXX-XXXX']", "WRONG-CODE"); await g.click("button:has-text('Open my room')"); await g.waitForSelector("text=didn't work");
  T("a wrong room code is refused politely", true);
  await g.fill("input[placeholder='XXXX-XXXX']", guestCode.toLowerCase()); await g.click("button:has-text('Open my room')"); await g.waitForSelector("text=Standard Studio");
  T("the guest sees their own room", (await g.locator("text=In your room").count()) === 1 && (await g.locator("text=nightly").count()) === 0 && (await g.locator("text=KES").count()) === 0);
  await g.click("button:has-text('Around the property')"); await g.waitForSelector("text=Jacaranda");
  T("the guest sees guest facilities only (no generator or solar)", (await g.locator("text=Generator").count()) === 0 && (await g.locator("text=Solar").count()) === 0);
  await g.click("button:has-text('Help')"); await g.click("button:has-text('TV')"); await g.fill("input[placeholder^=\"What's wrong\"]", "TV has no signal"); await g.click("button:has-text('Send to the team')");
  await g.waitForSelector("text=We got your message");
  T("the guest can report a problem and see it acknowledged", true);
  // a tile alone is enough: the air conditioning goes in with a ready-made title
  await g.click("[data-problem=ac]"); await g.click("button:has-text('Send to the team')"); await g.waitForSelector("text=Air conditioning not working");
  T("tapping the air-conditioning tile reports it without typing", (await g.locator("b:has-text('Air conditioning not working')").count()) === 1);
  // the stay card: Wi-Fi and housekeeping requests
  await g.click("button:has-text('My room')"); await g.waitForSelector(".wifi-card");
  T("the guest sees the Wi-Fi name and password", (await g.locator(".wifi-name").innerText()) === "Kilimani-Guest" && (await g.locator(".wifi-pass").innerText()) === "karibu2026");
  await g.click(".guest-request[data-kind=towels]"); await g.waitForSelector(".guest-request[data-kind=towels]:has-text('on its way')");
  T("the guest asks for fresh towels in one tap", (await g.locator(".ask-housekeeping li[data-done='0']").count()) === 1);
  // rate the fix once it is done
  const gLead = await dev("u_l1_lead");
  const acT = (await api("GET", "/v1/support/queue", null, gLead)).j.tickets.find((x) => x.title === "Air conditioning not working");
  await api("POST", `/v1/tickets/${acT.id}/status`, { status: "in_progress" }, gLead);
  await api("POST", `/v1/tickets/${acT.id}/status`, { status: "resolved", resolutionCode: "fixed" }, gLead);
  await g.click("button:has-text('Help')"); await g.waitForSelector(".rate-fix");
  await g.click(".rate-fix [data-star='4']"); await g.fill(".rate-fix input", "quick and polite"); await g.click(".rate-send");
  await g.waitForSelector(".rated");
  T("the guest rates the fix with stars", (await g.locator(".rated").getAttribute("aria-label")) === "You rated this 4 of 5");
  const rated = (await api("GET", `/v1/tickets/${acT.id}`, null, gLead)).j.ticket;
  T("staff see the guest's rating", rated.guestRating && rated.guestRating.stars === 4 && rated.status === "closed");
  // Kiswahili on the guest's phone
  await g.click(".lang-switch"); await g.waitForSelector("text=Ukaaji wako");
  T("the guest switches the page to Swahili", (await g.locator("button:has-text('Msaada')").count()) === 1 && (await g.evaluate(() => document.documentElement.lang)) === "sw");
  await g.click(".tabs button:has-text('Chumba changu')"); await g.waitForSelector("button:has-text('Tuma kwa mapokezi')");
  T("the Reception card speaks Kiswahili too", (await g.locator("select[aria-label='Ombi kwa mapokezi'] option[value=extension]").innerText()) === "Omba kuondoka baadaye" && (await g.locator("button:has-text('Tuma kwa mapokezi')").count()) === 1 && (await g.locator("text=Mapokezi lazima wathibitishe").count()) === 1);
  await g.click(".lang-switch"); await g.waitForSelector("text=Your stay");
  T("and back to English", (await g.locator("button:has-text('Help')").count()) === 1);

  // ---------- service desk lead: MFA enrolment through the real screens
  const sctx = await browser.newContext({ viewport: { width: 1360, height: 860 } }); const sd = await sctx.newPage(); watch(sd, "servicedesk");
  await sign(sd, "u_l1_lead", PW0); await sd.waitForSelector("text=Set up your authenticator");
  const key = (await sd.locator(".keybox").innerText()).replace(/\s/g, "");
  T("a lead must set up an authenticator before getting in", /^[A-Z2-7]{32}$/.test(key));
  T("the key is also a QR code to scan", (await sd.locator("svg.auth-qr path").getAttribute("d")).length > 2000);
  await sd.fill("#code", "000000"); await sd.click("button:has-text('Turn on')"); await sd.waitForSelector("text=didn't match");
  await sd.fill("#code", totp.hotp(key, totp.stepOf())); await sd.click("button:has-text('Turn on')"); await sd.waitForSelector("text=Save your recovery codes");
  const rcodes = await sd.locator(".codes span").allInnerTexts(); T("eight recovery codes are shown once", rcodes.length === 8);
  await sd.click("button:has-text('I have saved them')"); await sd.waitForSelector("text=Choose a new password");
  await sd.fill("input[name=cur]", PW0); await sd.fill("input[name=nw]", PW1); await sd.fill("input[name=again]", PW1); await sd.click("button:has-text('Save')");
  await sd.waitForSelector(".nav a.on:has-text('Overview')"); await sd.click(".nav a:has-text('Support')");
  await sd.waitForSelector("text=Service desk queue");
  await sd.locator("tbody tr").nth(1).waitFor(); // the heading shows before the tickets have loaded
  T("the lead reaches the service desk queue", (await sd.locator("text=Unassigned").count()) > 0 && (await sd.locator("tbody tr").count()) >= 2);
  T("the guest's report is marked as coming from a guest", (await sd.locator("text=reported by guest").count()) === 1);
  T("the hostile ticket title is inert in the queue", (await sd.evaluate(() => window.__xss)) === undefined);
  await sd.click("tr:has-text('Wi-Fi down')"); await sd.waitForSelector("text=Timeline");
  await sd.click("button:has-text('Take it')"); await sd.waitForSelector("text=Assigned to");
  // wait inside the timeline (.tl): a React-controlled textarea also carries the typed text, so a bare text= match would be satisfied before the post lands
  await sd.fill("textarea[aria-label=Reply]", "Hello, checking the Wi-Fi now."); await sd.click("button:has-text('Send')"); await sd.waitForSelector(".tl >> text=checking the Wi-Fi now");
  await sd.check("#int"); await sd.fill("textarea[aria-label=Reply]", "AP port 7 flapping, ENGINEER-ONLY"); await sd.click("button:has-text('Send')"); await sd.waitForSelector(".tl >> text=ENGINEER-ONLY");
  T("service desk can reply publicly and leave an internal note", (await sd.locator(".tag-int").count()) >= 1);
  await sd.selectOption("select >> nth=1", { index: 1 }).catch(() => {}); // priority select exists; just confirm panel present
  T("the ticket page offers the right actions", (await sd.locator("h3:has-text('Escalate'), h3:has-text('Resolve'), h3:has-text('Change priority')").count()) >= 3);
  // the front desk must NOT see the internal note
  await fd.goto(BASE + "/#/support"); await fd.waitForSelector("tbody tr"); await fd.click("tr:has-text('Wi-Fi down')"); await fd.waitForSelector("text=checking the Wi-Fi now");
  T("front desk sees the public reply but not the internal note", (await fd.locator("text=ENGINEER-ONLY").count()) === 0);
  // second sign-in for the same lead uses the authenticator code
  const s2 = await (await browser.newContext()).newPage(); watch(s2, "lead-2");
  await sign(s2, "u_l1_lead", PW1); await s2.waitForSelector("text=Enter your authenticator code"); await s2.fill("#code", "123456"); await s2.click("button:has-text('Sign in')"); await s2.waitForSelector("text=didn't work");
  await s2.fill("#code", rcodes[0]); await s2.click("button:has-text('Sign in')"); await s2.waitForSelector(".nav a.on:has-text('Overview')");
  T("a wrong code is refused; a recovery code gets the lead in", true);

  // ---------- technician phone: offline then online
  const techTok = await dev("u_technician");
  const tctx = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true }); const tp = await tctx.newPage(); watch(tp, "tech");
  await tp.goto(BASE + "/tech"); await tp.evaluate((t) => sessionStorage.setItem("maiki.token", t), techTok); await tp.reload();
  // dispatch the Wi-Fi ticket to the on-site team through the API (as the lead), then the technician sees it
  const leadTok = await dev("u_l1_lead"); const tickets = (await api("GET", "/v1/support/queue", null, leadTok)).j.tickets; const wifi = tickets.find((t) => /Wi-Fi down/.test(t.title));
  // Joel is a Maiki technician: the lead sends him to the job, and it appears in his jobs
  await api("POST", `/v1/tickets/${wifi.id}/dispatch`, { technicianId: "u_technician", note: "Please check AP port 7" }, leadTok);
  await tp.reload(); await tp.waitForSelector(`.job[data-ticket='${wifi.id}']`);
  const card = tp.locator(`.job[data-ticket='${wifi.id}']`);
  T("the job card states the room, the incident type and the priority clearly",
    (await card.locator(".room-box").innerText()).includes(wifi.roomNumber) && /Network \/ Wi-Fi/.test(await card.locator(".incident").innerText())
    && /^P\d/.test((await card.locator(".priority-badge").innerText()).trim()) && /Kilimani Residence/.test(await card.innerText()));
  T("jobs are grouped by priority", (await tp.locator(`.job-group[data-priority='${wifi.priority}'] .job`).count()) >= 1);
  // the bell: the dispatch is in his messages, and opening it takes him to the job
  T("the bell shows an unread message", Number((await tp.locator("header .inbox-bell .inbox-count").first().innerText()).trim()) >= 1);
  await tp.locator("header .inbox-bell").first().click(); await tp.waitForSelector(".inbox-panel .inbox-item");
  const msg = tp.locator(`.inbox-panel .inbox-item[data-kind=ticket_assigned]`).first();
  T("the message says the job was assigned to him", /assigned to you/.test(await msg.innerText()));
  await msg.click(); await tp.waitForSelector(".job-sheet");
  T("opening the message goes to the job and marks it read", (await tp.evaluate(() => location.hash)) === `#/job/${wifi.id}` && (await api("GET", "/v1/me/inbox?unread=1", null, techTok)).j.items.every((i) => i.ticketId !== wifi.id || i.kind !== "ticket_assigned"));
  await tp.goBack(); await tp.waitForSelector(`.job[data-ticket='${wifi.id}']`);
  await card.click(); await tp.waitForSelector(".job-sheet");
  const sheetText = await tp.locator(".job-sheet").innerText();
  T("the job sheet lists property, room, incident, priority and who sent him", /Kilimani Residence/.test(sheetText) && sheetText.includes(wifi.roomNumber) && /Network \/ Wi-Fi/.test(sheetText) && /Otieno/.test(sheetText));
  T("the technician sees the room's device health and can start", (await tp.locator("text=Wi-Fi access point").count()) > 0 && (await tp.locator("button:has-text('Start work')").count()) === 1);
  await tctx.setOffline(true);
  await tp.click("button:has-text('Start work')"); await tp.waitForSelector("text=Saved on this device");
  const saved = await queued(tp, "u_technician");
  T("with no signal the action is saved on the phone, not lost", saved.length === 1 && /^[A-Za-z0-9_-]{16,100}$/.test(saved[0].id) && saved[0].path === `/v1/tickets/${wifi.id}/status`, JSON.stringify(saved));
  await tp.waitForSelector("#offbar:not(.hide)");
  await tctx.setOffline(false); await tp.evaluate(() => window.dispatchEvent(new Event("online")));
  await untilQueued(tp, "u_technician", 0);
  const after = (await api("GET", `/v1/tickets/${wifi.id}`, null, leadTok)).j.ticket;
  T("when the signal returns the saved action is sent automatically", after.status === "in_progress");

  // quick updates and photos from the phone, like a chat
  await tp.waitForSelector(".quick-reply");
  T("the job offers one-tap updates", (await tp.locator(".quick-reply").count()) >= 4);
  await tp.click(".quick-reply:has-text('On my way')"); await tp.waitForSelector(".tl .body:has-text('On my way.')");
  T("a one-tap update lands on the ticket", (await api("GET", `/v1/tickets/${wifi.id}`, null, leadTok)).j.timeline.some((e) => e.body === "On my way."));
  const png = Buffer.from(await tp.evaluate(() => { const c = document.createElement("canvas"); c.width = 2400; c.height = 1200; const x = c.getContext("2d"); x.fillStyle = "#2e8fa6"; x.fillRect(0, 0, 2400, 1200); x.fillStyle = "#c9a227"; x.fillRect(300, 300, 900, 500); return c.toDataURL("image/png").split(",")[1]; }), "base64");
  await tp.setInputFiles(".quick .photo-input", { name: "router.png", mimeType: "image/png", buffer: png });
  await tp.waitForSelector(".photo-preview");
  T("picking a photo shows it before sending, shrunk and without location", /1600×800/.test(await tp.locator(".photo-preview").innerText()) && /location removed/.test(await tp.locator(".photo-preview").innerText()));
  await tp.fill("#photo-caption", "AP port 7 after re-patching"); await tp.click(".photo-send");
  await tp.waitForSelector(".tl .tl-photo img", { timeout: 15000 });
  const shown = await tp.evaluate(() => { const i = document.querySelector(".tl .tl-photo img"); return i && i.complete && i.naturalWidth > 0 && i.src.startsWith("blob:"); });
  const tl = (await api("GET", `/v1/tickets/${wifi.id}`, null, leadTok)).j.timeline;
  T("the photo is sent as a small JPEG and shows in the timeline", shown && tl.some((e) => e.meta && e.meta.photo && e.body === "AP port 7 after re-patching"));
  await tp.click(".tl .tl-photo"); await tp.waitForSelector(".lightbox img");
  T("tapping the photo opens it full screen", (await tp.locator(".lightbox").count()) === 1);
  await tp.click(".lightbox"); await tp.waitForSelector(".lightbox", { state: "detached" });
  // ---------- offline replay: each action arrives exactly once
  const tlOf = async () => (await api("GET", `/v1/tickets/${wifi.id}`, null, leadTok)).j.timeline;
  const replayed = [];
  tp.on("response", (r) => { if (r.request().method() === "POST" && r.headers()["idempotent-replayed"] === "true") replayed.push(new URL(r.url()).pathname); });
  // 1) the server takes the update but the reply never reaches the phone (signal lost on the way back)
  const commentsUrl = `**/v1/tickets/${wifi.id}/comments`;
  let firstKey = "";
  await tp.route(commentsUrl, async (route) => { firstKey = route.request().headers()["idempotency-key"] || ""; await route.fetch(); await route.abort("connectionreset"); }, { times: 1 });
  await tp.click(".quick-reply:has-text('Need access to the room')"); await tp.waitForSelector("text=Saved on this device");
  const lost = await queued(tp, "u_technician");
  T("a reply lost after the server took the update: the phone keeps it, with the key it was first sent with", lost.length === 1 && firstKey.length >= 16 && lost[0].id === firstKey, `${firstKey} ${JSON.stringify(lost)}`);
  await tp.unroute(commentsUrl);
  await tp.evaluate(() => window.dispatchEvent(new Event("online")));
  await untilQueued(tp, "u_technician", 0);
  const access = (await tlOf()).filter((e) => e.body === "Need access to the room. Please let me in.");
  T("sending it again gets the first answer back: the update is on the job once, not twice", access.length === 1 && replayed.includes(`/v1/tickets/${wifi.id}/comments`), `${access.length} ${JSON.stringify(replayed)}`);
  // 2) no signal: a photo and an update are kept on the phone, through a reload, and sent once when it is back
  await tctx.setOffline(true);
  await tp.setInputFiles(".quick .photo-input", { name: "panel.png", mimeType: "image/png", buffer: png });
  await tp.waitForSelector(".photo-preview");
  await tp.fill("#photo-caption", "Patch panel, labelled"); await tp.click(".photo-send");
  await untilQueued(tp, "u_technician", 1); // the photo is shrunk first, then kept
  await tp.click(".quick-reply:has-text('Waiting for parts')");
  const offQ = await untilQueued(tp, "u_technician", 2);
  T("offline, the photo and the update wait on the phone, the photo as a picture file (not text)", offQ.length === 2 && offQ[0].path.endsWith("/photos") && offQ[0].photo > 1000 && offQ[1].path.endsWith("/comments"), JSON.stringify(offQ));
  await tp.reload(); await tp.waitForSelector(".job-sheet", { timeout: 15000 });
  T("the app opens with no signal, the job sheet is there and the two actions still wait", (await queued(tp, "u_technician")).length === 2 && /2/.test(await tp.locator("#offbar").innerText()), await tp.locator("#offbar").innerText());
  await tctx.setOffline(false); await tp.evaluate(() => window.dispatchEvent(new Event("online")));
  const drained = await untilQueued(tp, "u_technician", 0);
  const tl2 = await tlOf();
  const photos = tl2.filter((e) => e.meta && e.meta.photo && e.body === "Patch panel, labelled"), parts = tl2.filter((e) => e.body === "Waiting for parts. Will be back to finish.");
  T("when the signal is back both arrive exactly once, photo first", drained.length === 0 && photos.length === 1 && parts.length === 1 && tl2.indexOf(photos[0]) < tl2.indexOf(parts[0]), `${drained.length} ${photos.length} ${parts.length}`);
  await tp.waitForSelector("#offbar.hide", { state: "attached", timeout: 10000 }).catch(() => {});
  T("and the waiting bar goes away", (await tp.locator("#offbar.hide").count()) === 1);
  // room status from the job
  const adminTok = await dev("u_admin"), roomNum = wifi.roomNumber, roomState = async () => (await api("GET", `/v1/properties/prop_kilimani/rooms/${roomNum}`, null, adminTok)).j.room.state;
  if (["vacant", "booked", "cleaning"].includes(await roomState())) {
    await tp.click(".room-act:has-text('under maintenance')"); await tp.waitForSelector(".room-act:has-text('End maintenance')");
    const m1 = await roomState();
    await tp.click(".room-act:has-text('End maintenance')"); await tp.waitForSelector(".room-act:has-text('under maintenance')");
    T("the technician puts the room under maintenance and back from the job", m1 === "maintenance" && (await roomState()) === "cleaning", m1);
  } else {
    T("an occupied room cannot be taken out of service from the phone", (await tp.locator(".room-act").count()) === 0 && (await tp.locator("text=Ask front desk").count()) === 1, await roomState());
  }

  // Kiswahili for the technician, kept on their account
  await tp.goto(BASE + "/tech"); await tp.waitForSelector(".lang-switch");
  await tp.click(".lang-switch"); await tp.waitForSelector("text=Kazi zangu");
  await tp.waitForTimeout(300);
  T("the technician switches the app to Swahili and it is saved on their account", (await api("GET", "/v1/me", null, techTok)).j.lang === "sw");
  await tp.reload(); await tp.waitForSelector("text=Kazi zangu");
  T("Swahili stays after reloading", (await tp.locator(".lang-switch").getAttribute("data-lang")) === "sw");
  await tp.click(".lang-switch"); await tp.waitForSelector("text=My jobs");
  await tp.waitForTimeout(300);
  await tp.waitForSelector(".push-card .push-alerts");
  T("the technician app offers phone alerts", ["off", "unsupported", "blocked"].includes(await tp.locator(".push-card .push-alerts").getAttribute("data-push")));

  // ---------- the technician's account page, and the glowing icon tiles
  const techMe = (await api("GET", "/v1/me", null, techTok)).j;
  T("the job list shows icon tiles", (await tp.locator(".fx .push-card .icon-tile").count()) === 1);
  await tp.click(".account-link"); await tp.waitForSelector(".account-page .acct-name");
  T("the technician app uses living buttons", (await tp.locator(".fx .account-page .btn").count()) >= 3 && (await tp.locator(".fx .acct-password .icon-tile").count()) === 1);
  T("the initials button opens My account with the name and role", (await tp.evaluate(() => location.hash)) === "#/account" && (await tp.locator(".acct-name").innerText()) === techMe.name && (await tp.locator(".acct-role").innerText()) === "Technician");
  T("the account button shows letters only", /^\p{L}{1,2}$/u.test((await tp.locator(".account-link").innerText()).trim()), await tp.locator(".account-link").innerText());
  await tp.waitForFunction(() => document.querySelector(".acct-stat[data-stat=open] b")?.textContent !== "–");
  const mine = (await api("GET", "/v1/support/queue?mine=1", null, techTok)).j.tickets;
  T("Today counts the technician's open jobs", Number(await tp.locator(".acct-stat[data-stat=open] b").innerText()) === mine.length && Number(await tp.locator(".acct-stat[data-stat=urgent] b").innerText()) === mine.filter((x) => x.priority === "P1" || x.priority === "P2").length, `${mine.length}`);
  T("the safety checklist matches the account", (await tp.locator(".safety-row[data-check=mfa]").getAttribute("data-on")) === (techMe.mfaEnrolled ? "1" : "0") && (await tp.locator(".safety-row[data-check=email]").getAttribute("data-on")) === "0" && (await tp.locator(".safety-row[data-check=password]").getAttribute("data-on")) === "1");
  const onCount = await tp.locator(".safety-row[data-on='1']").count();
  T("the safety meter shows how many protections are on", Number(await tp.locator(".safety-meter").getAttribute("aria-valuenow")) === onCount && (await tp.locator(".acct-safety").innerText()).includes(`${onCount} of 4 protections on`));
  T("without email set up the page says so", (await tp.locator(".acct-safety .email-off").count()) === 1 && (await tp.locator("#s-email").count()) === 0);
  T("phone alerts show their state on the account page", ["off", "unsupported", "blocked"].includes(await tp.locator(".safety-row[data-check=push] .push-alerts").getAttribute("data-push")));
  T("every account section has its icon tile", (await tp.locator(".acct-section > h2 > .icon-tile").count()) === 7);
  await tp.click(".lang-choice [data-lang=sw]"); await tp.waitForSelector("text=Usalama wa akaunti");
  await tp.waitForTimeout(300);
  T("the language changed on the account page is saved on the account", (await api("GET", "/v1/me", null, techTok)).j.lang === "sw" && (await tp.evaluate(() => location.hash)) === "#/account");
  await tp.click(".acct-password"); await tp.waitForSelector("h2:has-text('Badilisha nenosiri')");
  T("the password screen speaks Kiswahili too", (await tp.locator("label[for=cur]").innerText()) === "Nenosiri la sasa" && (await tp.locator("label[for=nw]").innerText()) === "Nenosiri jipya" && (await tp.locator("button:has-text('Hifadhi')").count()) === 1);
  await tp.click("button:has-text('Ghairi')"); await tp.waitForSelector("text=Usalama wa akaunti");
  await tp.click(".lang-choice [data-lang=en]"); await tp.waitForSelector("text=Account safety");
  await tp.waitForTimeout(300);
  await tp.click(".acct-password"); await tp.waitForSelector("h2:has-text('Change password')");
  await tp.click("button:has-text('Cancel')"); await tp.waitForSelector(".account-page .acct-name");
  T("Change password opens the password screen and Cancel returns to My account", (await tp.evaluate(() => location.hash)) === "#/account" && (await api("GET", "/v1/me", null, techTok)).j.lang === "en");
  await tctx.setOffline(true);
  await tp.reload(); await tp.waitForSelector(".account-page .acct-offline", { timeout: 15000 });
  T("with no signal My account still opens from what the phone saved, with changes greyed out", (await tp.locator(".acct-name").innerText()) === techMe.name && (await tp.locator(".acct-alerts fieldset[disabled]").count()) === 1 && (await tp.locator(".acct-signin fieldset[disabled]").count()) === 1);
  await tctx.setOffline(false);
  await tp.goto(BASE + "/tech#/"); await tp.waitForSelector(".push-card");
  T("the guest page uses icon tiles and living buttons", (await g.locator(".fx .icon-tile").count()) >= 3 && (await g.locator(".fx .btn").count()) >= 1);
  T("the portal keeps its calmer buttons (no tile effects)", (await fd.locator(".fx").count()) === 0);

  // ---------- network page (front desk: view only)
  await fd.click(".nav a:has-text('Network')"); await fd.waitForSelector(".net-kpis, .netplat [role=tablist]");
  const fdTabs = await fd.locator(".netplat [role=tab]").allInnerTexts();
  T("front desk sees the network summary and the internet links, not the device lists or the collector", fdTabs.join(",") === "Overview,Internet", fdTabs.join(","));
  await fd.waitForSelector(".net-kpis");
  T("the network overview shows equipment, devices and traffic now", (await fd.locator(".net-kpis .stat").count()) === 4 && (await fd.locator(".net-vlan-summary li").count()) >= 3 && (await fd.locator("text=for managers and technicians").count()) === 1);
  await fd.click(".netplat [role=tab][data-tab=internet]"); await fd.waitForSelector(".link-card");
  T("the Network page shows each internet link with its chart", (await fd.locator(".link-card").count()) === 3 && (await fd.locator(".link-card svg[role=img]").count()) === 3);
  T("failover history and control are shown; front desk can only view", (await fd.locator("text=Failover history").count()) === 1 && (await fd.locator("text=view only").count()) === 1 && (await fd.locator("button:has-text('Switch to')").count()) === 0);
  T("the technician app has the water surface too", (await tp.locator(".surface .surface-layer").count()) === 3);
  T("the guest page has the water surface too", (await g.locator(".surface .surface-layer").count()) === 3);
  const lightOs = await (await browser.newContext({ colorScheme: "light" })).newPage(); watch(lightOs, "light-os");
  await lightOs.goto(BASE + "/"); await lightOs.waitForSelector("#uid");
  T("on Auto a device in light mode gets the light theme", lum(await lightOs.evaluate(() => getComputedStyle(document.body).backgroundColor)) > 200);

  // ---------- audit & security (admin): who, when, what and which machine
  const actx = await browser.newContext({ viewport: { width: 1360, height: 900 } }); const ad = await actx.newPage(); watch(ad, "audit");
  await ad.goto(BASE + "/"); await ad.evaluate((t) => sessionStorage.setItem("maiki.token", t), await dev("u_admin"));
  // ---------- the network platform (admin): equipment, devices with their VLANs, traffic, the collector
  await ad.goto(BASE + "/#/network"); await ad.reload(); await ad.waitForSelector(".net-kpis");
  const adTabs = await ad.locator(".netplat [role=tab]").allInnerTexts();
  T("an admin gets every network tab", adTabs.join(",") === "Overview,Map,Equipment,Devices,VLANs,Internet,Collector", adTabs.join(","));
  await ad.waitForSelector(".net-traffic-total svg[role=img]");
  T("the overview draws the network's traffic", (await ad.locator(".net-traffic-total svg[role=img]").count()) === 1);
  await ad.click(".netplat [role=tab][data-tab=map]"); await ad.waitForSelector(".net-map-svg .net-node");
  const mapNodes = await ad.locator(".net-map-svg .net-node").count();
  T("the live map draws the internet, router, switch and access points, joined by cables", (await ad.locator(".net-node[data-kind=internet]").count()) === 1 &&
    (await ad.locator(".net-node[data-kind=router]").count()) >= 1 && (await ad.locator(".net-node[data-kind=switch]").count()) >= 1 && (await ad.locator(".net-node[data-kind=ap]").count()) >= 1 &&
    (await ad.locator(".net-map-svg .net-map-link").count()) >= mapNodes - 1, `${mapNodes}`);
  T("each cable is coloured by how full it is, with a legend to read it", (await ad.locator(".net-map-link[data-tone]").count()) >= 1 && (await ad.locator(".net-map-legend li").count()) === 5);
  await ad.locator(".net-node[data-kind=switch]").first().click(); await ad.waitForSelector(".net-map-detail .net-health-chart svg[role=img]");
  await ad.waitForSelector(".net-map-detail .net-port-chart svg[role=img]");
  T("picking the switch on the map opens its CPU, memory and port traffic graphs", (await ad.locator(".net-map-detail .net-health-chart svg[role=img]").count()) === 1 &&
    (await ad.locator(".net-map-detail .net-port-chart svg[role=img]").count()) === 1);
  await ad.locator(".net-node[data-kind=switch]").first().focus(); await ad.keyboard.press("Enter");
  T("and the keyboard works: Enter on it closes them again", (await ad.locator(".net-map-detail").count()) === 0);
  await ad.click(".netplat [role=tab][data-tab=equipment]"); await ad.waitForSelector(".net-device");
  T("equipment lists the router, switch and access points with their ports", (await ad.locator(".net-device[data-kind=router]").count()) >= 1 && (await ad.locator(".net-device[data-kind=switch]").count()) >= 1 && (await ad.locator(".net-device[data-kind=ap]").count()) >= 1 && (await ad.locator(".port-strip .port").count()) >= 24);
  T("each piece of equipment shows its brand", (await ad.locator(".net-device[data-kind=router] .net-vendor").first().textContent())?.trim() === "Huawei" &&
    (await ad.locator(".net-device[data-kind=ap] .net-vendor").first().textContent())?.trim() === "Ubiquiti");
  T("and no 'not shared' note where the equipment shares everything", (await ad.locator(".net-gaps").count()) === 0);
  await ad.locator(".net-device[data-kind=switch] .ports-toggle").first().click(); await ad.waitForSelector(".ports-table");
  T("a switch's ports show their VLAN and traffic", (await ad.locator(".ports-table tbody tr").count()) >= 24 && (await ad.locator(".ports-table tbody tr:has-text('uplink')").count()) >= 1);
  T("each equipment card says its CPU, memory and temperature", /CPU \d+% · memory \d+% · [\d.]+ °C/.test((await ad.locator(".net-device[data-kind=router] .net-health").first().textContent()) || ""));
  await ad.locator(".net-device[data-kind=router] .graphs-toggle").first().click(); await ad.waitForSelector(".net-device-graphs .net-temp-chart svg[role=img]");
  T("its Graphs button draws its health over time, temperature included", (await ad.locator(".net-device-graphs .net-health-chart svg[role=img]").count()) === 1 && (await ad.locator(".net-device-graphs .net-temp-chart svg[role=img]").count()) === 1);
  await ad.click(".netplat [role=tab][data-tab=devices]"); await ad.waitForSelector(".clients-table .client");
  const allClients = await ad.locator(".clients-table .client").count();
  T("Wi-Fi devices show their signal strength", (await ad.locator(".clients-table .client-wifi[data-signal]").count()) >= 1 && /-\d+ dBm · (strong|fair|weak)/.test((await ad.locator(".clients-table .client-wifi").first().textContent()) || ""));
  await ad.selectOption(".client-vlan select", "40"); await ad.waitForFunction(() => { const r = [...document.querySelectorAll(".clients-table .client")]; return r.length > 0 && r.every((x) => x.getAttribute("data-vlan") === "40"); });
  const cams = await ad.locator(".clients-table .client").count();
  T("every active device is listed and the VLAN filter narrows it", allClients > 10 && cams > 0 && cams < allClients, `${allClients} / ${cams}`);
  await ad.selectOption(".client-vlan select", ""); await ad.waitForFunction((n) => document.querySelectorAll(".clients-table .client").length === n, allClients);
  const oneIp = (await ad.locator(".clients-table .client td:nth-child(2)").first().innerText()).trim();
  await ad.fill(".client-search", oneIp);
  T("searching by IP finds that device", (await ad.locator(".clients-table .client").count()) >= 1 && (await ad.locator(`.clients-table .client:has-text('${oneIp}')`).count()) >= 1, oneIp);
  await ad.click(".netplat [role=tab][data-tab=vlans]"); await ad.waitForSelector(".vlans-table .vlan");
  T("the VLANs tab lists each VLAN and draws its traffic", (await ad.locator(".vlans-table .vlan").count()) === 5 && (await ad.locator(".net-traffic-vlan").count()) === 1);
  await ad.locator(".vlans-table .vlan[data-vlan='20'] .vlan-devices").click(); await ad.waitForSelector(".clients-table .client");
  T("a VLAN's device count opens its devices", (await ad.locator(".client-vlan select").inputValue()) === "20" && (await ad.locator(".clients-table .client:not([data-vlan='20'])").count()) === 0);
  await ad.click(".netplat [role=tab][data-tab=collector]"); await ad.waitForSelector(".collector-card");
  T("the collector tab offers to set it up and says this network is simulated", (await ad.locator(".collector-card button:has-text('Set up the collector')").count()) === 1 && (await ad.locator("text=Simulated network").count()) >= 1);
  await ad.waitForFunction(() => /"linkId"/.test(document.querySelector(".collector-config")?.textContent || ""));
  T("the collector's example settings carry this property and its internet links", /"property": "[A-Za-z0-9_-]+"/.test(await ad.locator(".collector-config").innerText()) && ((await ad.locator(".collector-config").innerText()).match(/"linkId"/g) || []).length === 3);
  // an attacker sprays passwords from outside (address simulated through the trusted local proxy header)
  const fromIp = (p, body) => new Promise((res) => { const r = http.request({ host: "localhost", port: 4800, path: p, method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" } }, (x) => { x.resume(); x.on("end", res); }); r.end(JSON.stringify(body)); });
  for (const u of ["u_manager", "u_l2_eng", "u_l3_eng"]) await fromIp("/v1/auth/login", { userId: u, password: "Summer2026!" });
  await ad.goto(BASE + "/#/audit"); await ad.reload(); await ad.waitForSelector(".audit-row");
  await ad.waitForSelector(".threat-gauge");
  T("the security page shows a live threat level", ["elevated", "high", "critical"].includes(await ad.locator(".threat-gauge").getAttribute("data-level")), await ad.locator(".threat-gauge").getAttribute("data-level"));
  const path9 = ad.locator(".attack-path:has([data-source='203.0.113.9'])");
  T("the attacker's path is drawn along the kill chain with what comes next", (await path9.count()) === 1 && (await path9.locator(".stage.hit:has-text('Credential access')").count()) === 1 && (await path9.locator(".stage.next:has-text('Initial access')").count()) === 1 && (await path9.locator(".advice").count()) === 1);
  T("detections carry their MITRE ATT&CK technique", (await ad.locator(".sec-alert[data-kind=password_spray] .technique:has-text('T1110.003')").count()) >= 1);
  T("the attacker was blocked automatically", (await ad.locator(".blocked-ip[data-ip='203.0.113.9']").count()) === 1);
  await ad.click(".blocked-ip[data-ip='203.0.113.9'] button:has-text('Unblock')"); await ad.waitForSelector(".blocked-ip[data-ip='203.0.113.9']", { state: "detached" });
  T("an admin can lift the block", true);
  await ad.click(".sec-alert[data-kind=password_spray] button:has-text('Resolve')"); await ad.waitForSelector(".attack-path:has([data-source='203.0.113.9'])", { state: "detached" });
  T("resolving the detection closes the attack path", true);
  await ad.waitForSelector(".lockdown[data-on='0'] .lockdown-start");
  await ad.selectOption(".lockdown .lockdown-minutes select", "15"); await ad.fill(".lockdown .lockdown-reason", "UI check");
  await ad.click(".lockdown .lockdown-start"); await ad.click(".lockdown .lockdown-confirm");
  await ad.waitForSelector(".lockdown[data-on='1']", { timeout: 10000 });
  T("a super admin starts a lockdown from the security page (two taps) and it shows until when", /Only super admins can sign in/.test(await ad.locator(".lockdown").innerText()) && /On until/.test(await ad.locator(".lockdown").innerText()));
  await ad.click(".lockdown .lockdown-end"); await ad.waitForSelector(".lockdown[data-on='0']", { timeout: 10000 });
  T("...and ends it", true);
  T("the audit page lists actions with person, time and machine",
    (await ad.locator(".audit-row:has-text('Changed a facility')").count()) > 0 && (await ad.locator(".audit-row:has-text('Brian (Front Desk)')").count()) > 0 && (await ad.locator(".audit-row:has-text('Headless Chrome on Windows'), .audit-row:has-text('Headless Chrome on Linux'), .audit-row:has-text('Headless Chrome on macOS')").count()) > 0);
  T("failed sign-ins show as security alerts", (await ad.locator(".audit-row:has-text('Failed sign-in') [aria-label='Security alert']").count()) > 0);
  await ad.locator(".audit-row:has-text('Changed a facility') button[aria-expanded]").first().click();
  T("opening an entry shows the exact time, address, device ID and browser string",
    (await ad.locator(".audit-detail:has-text('EAT'):has-text('(UTC)'):has-text('Network address'):has-text('Browser string')").count()) === 1 && /^d[0-9a-f]{18}$/.test(await ad.evaluate(() => localStorage.getItem("maiki.device"))));
  await ad.click("button:has-text('Everything by this person')"); await ad.waitForSelector("text=Person: Brian");
  await ad.locator(".audit-row:not(:has-text('Brian (Front Desk)'))").first().waitFor({ state: "detached", timeout: 10000 }).catch(() => {}); // the filtered list has arrived
  T("filtering by a person shows only their actions", (await ad.locator(".audit-row").count()) > 0 && (await ad.locator(".audit-row").count()) === (await ad.locator(".audit-row:has-text('Brian (Front Desk)')").count()));
  // ---------- roles & access: the menu follows the role, and an admin can change it
  const hctx = await browser.newContext({ viewport: { width: 1360, height: 860 } }); const hk = await hctx.newPage(); watch(hk, "housekeeping");
  await hk.goto(BASE + "/"); await hk.evaluate((t) => sessionStorage.setItem("maiki.token", t), await dev("u_housekeeping"));
  await hk.goto(BASE + "/#/overview"); await hk.reload(); await hk.waitForSelector(".nav a.on");
  const hkNav = await hk.locator(".nav a").allInnerTexts();
  T("housekeeping's menu has Rooms but not Network, Admin or Audit", hkNav.includes("Rooms") && !hkNav.includes("Network") && !hkNav.some((x) => /Admin|Audit|Roles/.test(x)), hkNav.join(","));
  await hk.goto(BASE + "/#/network"); await hk.waitForSelector(".no-access");
  T("opening a page outside the role explains why instead of failing", (await hk.locator(".no-access:has-text('See internet links')").count()) === 1);
  // ================= integrations: other apps, both ways
  await ad.goto(BASE + "/#/integrations"); await ad.waitForSelector(".intg-page [data-tab=hooks]"); // the admin tabs come with the data
  T("Integrations opens from the side menu with its four tabs", (await ad.locator("a[href='#/integrations']").count()) >= 1 && (await ad.locator(".intg-page [role=tab]").count()) === 4);
  await ad.click(".intg-page [data-tab=add]"); await ad.waitForSelector(".intg-catalogue");
  const catText = await ad.locator(".intg-catalogue").innerText();
  T("the catalogue groups outside data, calendars and team chat, accounting, booking channels and any other app",
    ["OUTSIDE DATA", "CALENDAR AND TEAM CHAT", "ACCOUNTING", "BOOKING CHANNELS", "ANY OTHER APP"].every((c) => catText.toUpperCase().includes(c)) && /QuickBooks/.test(catText) && /Slack/.test(catText));
  await ad.click(".intg-entry[data-kind=json] .intg-connect"); await ad.waitForSelector(".intg-add-form[data-kind=json]");
  await ad.fill(".intg-add-form .intg-url", "http://127.0.0.1:4800/v1/health");
  await ad.fill(".intg-add-form .intg-field-label", "Status"); await ad.fill(".intg-add-form .intg-field-path", "status");
  await ad.click(".intg-add-form .intg-save"); await ad.waitForSelector(".intg-form-error", { timeout: 10000 });
  T("an app address on the server's own machine is refused, with the reason, before anything is saved", /public internet/.test(await ad.locator(".intg-form-error").innerText()));
  await ad.click(".intg-page [data-tab=keys]"); await ad.waitForSelector(".apikey-new .apikey-make");
  await ad.fill(".apikey-name", "UI calendar"); await ad.check(".apikey-scope[data-scope='calendar.read']");
  await ad.click(".apikey-make"); await ad.waitForSelector(".apikey-secret", { timeout: 10000 });
  const uiKey = (await ad.locator(".apikey-secret code").first().innerText()).trim();
  const calLink = (await ad.locator(".apikey-calendar").innerText()).trim();
  T("a new API key is shown once, with a calendar link to subscribe to", /^mk_[A-Za-z0-9_-]{40}$/.test(uiKey) && calLink.endsWith("/v1/open/calendar.ics?key=" + uiKey), calLink);
  const cal = await new Promise((res) => http.get(calLink.replace(/^https?:\/\/[^/]+/, "http://localhost:4800"), (x) => { let b = ""; x.on("data", (c) => (b += c)); x.on("end", () => res({ s: x.statusCode, t: x.headers["content-type"], b })); }));
  T("...and the link gives a calendar that calendar apps can read", cal.s === 200 && /text\/calendar/.test(cal.t) && cal.b.startsWith("BEGIN:VCALENDAR"));
  await ad.click(".apikey-secret button:has-text('I have saved it')"); await ad.waitForSelector(".apikey-row");
  T("...after that only its first characters show", (await ad.locator(".apikey-row").count()) === 1 && !(await ad.locator(".intg-page").innerText()).includes(uiKey));
  await ad.click(".apikey-row .apikey-revoke"); await ad.waitForSelector(".apikey-row", { state: "detached", timeout: 10000 });
  T("revoking it removes it from the list", true);
  await ad.click(".intg-page [data-tab=hooks]"); await ad.waitForSelector(".webhook-new .webhook-make");
  await ad.fill(".webhook-name", "Front office"); await ad.selectOption(".webhook-format select", "slack"); await ad.fill(".webhook-url", "https://evil.example.com/services/x");
  await ad.click(".webhook-make"); await ad.waitForSelector(".webhook-error", { timeout: 10000 });
  T("a Slack webhook that does not point at Slack is refused", /hooks\.slack\.com/.test(await ad.locator(".webhook-error").innerText()));

  await ad.goto(BASE + "/#/access"); await ad.waitForSelector(".access-grid");
  T("admins see every role and the permission grid", (await ad.locator(".role-card").count()) === 6 && (await ad.locator(".perm-row").count()) >= 23);
  await ad.click("[data-cell='housekeeping|network.view']");
  T("a change waits for review before it is saved", (await ad.locator(".save-bar:has-text('1 unsaved change')").count()) === 1);
  await ad.click(".save-bar button:has-text('Save changes')"); await ad.waitForSelector("text=Saved: 1 change");
  await hk.goto(BASE + "/#/overview"); await hk.reload(); await hk.waitForSelector(".nav a.on");
  T("after saving, housekeeping gets the Network page", (await hk.locator(".nav a:has-text('Network')").count()) === 1);
  await ad.goto(BASE + "/#/access"); await ad.reload(); await ad.waitForSelector(".access-grid");
  ad.once("dialog", (d) => d.accept());
  await ad.click(".role-card[data-role=housekeeping] button:has-text('reset')"); await ad.waitForSelector("text=Back to defaults");
  T("reset puts the role back on its defaults", (await ad.locator("[data-cell='housekeeping|network.view'][aria-checked=false]").count()) === 1);

  // ---------- people: an admin adds a housekeeper from the Admin page
  await ad.goto(BASE + "/#/admin"); await ad.waitForSelector(".people");
  await ad.waitForSelector("[data-testid=backups-card]");
  T("the super admin's Admin page shows the backup state (not set up in development) and the recovery targets", (await ad.locator("[data-testid=backups-card]:has-text('Not set up')").count()) === 1 && (await ad.locator("[data-testid=backups-card]:has-text('back within 2 h')").count()) === 1);
  await ad.waitForSelector("[data-testid=servers-card] [data-server=app]");
  T("next to it, every server: this one and the database, each with its state in words", (await ad.locator("[data-testid=servers-card] [data-server=app]:has-text('App server')").count()) === 1 && (await ad.locator("[data-testid=servers-card] [data-server=database][data-state=ok]:has-text('OK')").count()) === 1);
  await ad.click("[data-testid=servers-check]"); await ad.waitForSelector("text=Checked every server");
  T("Check now checks them again", (await ad.locator("[data-testid=servers-summary]:has-text('OK')").count()) === 1);
  await ad.click("button:has-text('Add person')");
  await ad.fill("#np-name", "Neema Achieng"); await ad.selectOption("#np-role", "housekeeping");
  await ad.click("button:has-text('Create account')"); await ad.waitForSelector(".secret-box");
  const tempPw = (await ad.locator(".secret-box .temp-password").innerText()).trim();
  T("adding a person shows their user ID and a one-time password", (await ad.locator(".secret-box:has-text('u_neema_achieng')").count()) === 1 && tempPw.length >= 10);
  T("the new person is listed as needing a new password", (await ad.locator(".person-row[data-user=u_neema_achieng]:has-text('New password due')").count()) === 1);
  const np = await (await browser.newContext()).newPage(); watch(np, "new-person");
  await sign(np, "u_neema_achieng", tempPw); await np.waitForSelector("text=Choose a new password");
  T("the new person signs in with it and must choose their own", true);

  // ---------- teams: the admin puts the new housekeeper in Kilimani's on-site team and makes her a lead
  await ad.goto(BASE + "/#/admin"); await ad.reload(); await ad.waitForSelector(".team-card[data-team=team_site_kilimani]");
  const kt = ad.locator(".team-card[data-team=team_site_kilimani]");
  T("the Admin page shows the support teams with their leads", (await ad.locator(".team-card[data-team=team_l1]").count()) === 1 && (await kt.locator(".team-member[data-member=u_manager] .team-lead-pill").count()) === 1);
  await kt.locator(".team-add-pick select").selectOption("u_neema_achieng"); await kt.locator("button.team-add").click();
  await ad.waitForSelector(".team-card[data-team=team_site_kilimani] .team-member[data-member=u_neema_achieng]");
  T("an admin adds a person to a team", (await kt.locator(".team-member[data-member=u_neema_achieng] .team-lead-pill").count()) === 0);
  await kt.locator(".team-member[data-member=u_neema_achieng] .team-lead-toggle").click();
  await ad.waitForSelector(".team-card[data-team=team_site_kilimani] .team-member[data-member=u_neema_achieng] .team-lead-pill");
  T("…and makes them a lead", true);
  await kt.locator(".team-member[data-member=u_neema_achieng] .team-remove").click(); await kt.locator(".team-remove-confirm").click();
  await ad.waitForSelector(".team-card[data-team=team_site_kilimani] .team-member[data-member=u_neema_achieng]", { state: "detached" });
  T("removing asks once, then takes them out", (await kt.locator(".team-member").count()) >= 1);

  // ---------- cleaning: the housekeeper starts and finishes a room
  await hk.goto(BASE + "/#/cleaning"); await hk.reload(); await hk.waitForSelector(".clean-room");
  T("housekeeping has a Cleaning page in the menu", (await hk.locator(".nav a:has-text('Cleaning')").count()) === 1);
  const cr = hk.locator(".clean-room").first(); const crNum = await cr.getAttribute("data-room");
  await cr.locator("button:has-text('Start')").click(); await hk.waitForSelector(`.clean-room[data-room='${crNum}']:has-text('started')`);
  T("starting a clean shows who is on it", (await hk.locator(`.clean-room[data-room='${crNum}']:has-text('Grace')`).count()) === 1);
  await hk.locator(`.clean-room[data-room='${crNum}'] button:has-text('Done')`).click();
  await hk.waitForSelector(`text=Room ${crNum} is clean and ready`);
  T("finishing moves the room off the list and into 'Done today'", (await hk.locator(`.clean-room[data-room='${crNum}']`).count()) === 0 && (await hk.locator(`section:has-text('Done today') >> text=Room ${crNum}`).count()) === 1);

  // ---------- usability: undo, "updated … ago", keyboard shortcuts
  const lastToast = hk.locator(`.toast:has-text('Room ${crNum} is clean')`);
  T("the finish message offers Undo", (await lastToast.locator(".toast-action:has-text('Undo')").count()) === 1);
  await lastToast.locator(".toast-action").click(); await hk.waitForSelector(`.clean-room[data-room='${crNum}']`);
  T("Undo puts the room back on the cleaning list", (await hk.locator("text=change undone").count()) >= 1);
  await hk.locator(`.clean-room[data-room='${crNum}'] button:has-text('Done')`).click(); await hk.waitForSelector(`text=Room ${crNum} is clean and ready`);
  T("the page says when its data was last updated", /Updated (just now|\d+s ago)/.test(await hk.locator(".freshness").first().innerText()));
  // Guest requests: the towels asked for from room 204 are on housekeeping's list
  T("housekeeping sees the guest's towel request", (await hk.locator(".guest-req[data-done='0']:has-text('Room 204')").count()) === 1);
  await hk.locator(".guest-req[data-done='0']:has-text('Room 204') .req-done").click();
  await hk.waitForSelector(".guest-req[data-done='1']:has-text('Room 204')");
  T("and marks it done", true);
  // Live updates: someone else's change shows up on an open page without reloading it.
  await hk.waitForSelector(".freshness[data-live='on']", { timeout: 10000 }).catch(() => {});
  T("the page shows it is live", (await hk.locator(".freshness[data-live='on'] .live-mark").count()) >= 1);
  const liveMgr = await dev("u_manager");
  const liveRoom = (await api("GET", "/v1/properties/prop_kilimani/rooms", null, liveMgr)).j.rooms.find((x) => x.status === "vacant" && !x.arrivalAt).number;
  const marker = await hk.evaluate(() => { window.__noReload = 1; return 1; });
  await api("POST", `/v1/properties/prop_kilimani/rooms/${liveRoom}/action`, { action: "needs_cleaning" }, liveMgr);
  const arrived = await hk.waitForSelector(`.clean-room[data-room='${liveRoom}']`, { timeout: 8000 }).then(() => true, () => false);
  T("a room sent for cleaning elsewhere appears on the list by itself", arrived && marker === 1 && (await hk.evaluate(() => window.__noReload)) === 1);
  await api("POST", `/v1/properties/prop_kilimani/rooms/${liveRoom}/action`, { action: "mark_clean" }, liveMgr);
  const left = await hk.waitForSelector(`.clean-room[data-room='${liveRoom}']`, { state: "detached", timeout: 8000 }).then(() => true, () => false);
  T("and leaves it by itself when someone else finishes it", left);
  await hk.locator("body").click({ position: { x: 5, y: 5 } });
  await hk.keyboard.press("Shift+Slash"); await hk.waitForSelector(".shortcuts-help");
  T("? shows the keyboard shortcuts", (await hk.locator(".shortcuts-help li").count()) >= 8);
  await hk.keyboard.press("Escape"); await hk.waitForSelector(".shortcuts-help", { state: "detached" });
  await hk.keyboard.press("g"); await hk.keyboard.press("r"); await hk.waitForSelector(".rooms");
  T("G then R opens Rooms", (await hk.evaluate(() => location.hash)) === "#/rooms");
  await hk.keyboard.press("/");
  T("/ jumps to the page's search box", (await hk.evaluate(() => document.activeElement && document.activeElement.hasAttribute("data-search"))));

  // ---------- bulk: pick two rooms and mark them clean together
  await hk.goto(BASE + "/#/cleaning"); await hk.waitForSelector(".clean-room");
  const pickRooms = await hk.locator(".clean-room").evaluateAll((els) => els.slice(0, 2).map((e) => e.getAttribute("data-room")));
  for (const n of pickRooms) await hk.locator(`.clean-room[data-room='${n}'] input.pick`).check();
  T("picking rooms shows the action bar with the count", /2 rooms selected/.test(await hk.locator(".bulk-bar").innerText()));
  await hk.click(".bulk-bar .bulk-clean"); await hk.waitForSelector("text=2 rooms clean and ready");
  T("both rooms are cleaned in one go and the bar goes away", (await hk.locator(".bulk-bar").count()) === 0 && (await hk.locator(pickRooms.map((n) => `.clean-room[data-room='${n}']`).join(", ")).count()) === 0);

  // ---------- cleaning with no signal: Start then Done on one room, sent once each when it is back
  const offRoom = (await api("GET", "/v1/properties/prop_kilimani/rooms", null, liveMgr)).j.rooms.find((x) => x.status === "vacant" && !x.arrivalAt && x.number !== liveRoom).number;
  await api("POST", `/v1/properties/prop_kilimani/rooms/${offRoom}/action`, { action: "needs_cleaning" }, liveMgr);
  const roomNow = async () => (await api("GET", `/v1/properties/prop_kilimani/rooms/${offRoom}`, null, liveMgr)).j.room;
  const rev0 = (await roomNow()).revision;
  await hk.goto(BASE + "/#/cleaning"); await hk.waitForSelector(`.clean-room[data-room='${offRoom}']`);
  await hctx.setOffline(true);
  await hk.locator(`.clean-room[data-room='${offRoom}'] button:has-text('Start')`).click();
  await hk.waitForSelector(".cleaning-offline");
  await hk.waitForSelector(`.clean-room[data-room='${offRoom}']:has-text('started')`);
  T("offline, Start is kept on the device and the room shows it at once", (await queued(hk, "u_housekeeping")).length === 1 && /1 waiting/.test(await hk.locator(".cleaning-offline").innerText()));
  await hk.locator(`.clean-room[data-room='${offRoom}'] button:has-text('Done')`).click();
  await hk.waitForSelector(`.clean-room[data-room='${offRoom}']`, { state: "detached" });
  T("then Done: the room leaves the list and both wait to be sent", (await queued(hk, "u_housekeeping")).length === 2 && (await roomNow()).state === "cleaning");
  await hctx.setOffline(false); await hk.evaluate(() => window.dispatchEvent(new Event("online")));
  const hkLeft = await untilQueued(hk, "u_housekeeping", 0);
  const rDone = await roomNow();
  T("when the signal is back the room is clean, each step done once, nothing refused", hkLeft.length === 0 && rDone.state !== "cleaning" && rDone.revision === rev0 + 2 && (await hk.locator("[role=alert]:has-text('Discard action')").count()) === 0, `${JSON.stringify(hkLeft)} ${rDone.state} ${rev0}->${rDone.revision}`);
  await hk.waitForSelector(".cleaning-offline", { state: "detached", timeout: 10000 }).catch(() => {});
  T("and the waiting bar goes away", (await hk.locator(".cleaning-offline").count()) === 0);

  // ---------- priorities in plain words
  await fd.goto(BASE + "/#/raise"); await fd.waitForSelector(".priority-picker");
  T("raising a ticket explains each priority with examples and deadlines", (await fd.locator(".priority-picker [role=radio]").count()) === 4 && /Critical/.test(await fd.locator("[data-priority=P1]").innerText()) && /reply 15 min/.test(await fd.locator("[data-priority=P1]").innerText()));
  T("front desk cannot pick Critical and is told why", (await fd.locator("[data-priority=P1][disabled]").count()) === 1 && /Managers and the service desk/.test(await fd.locator("[data-priority=P1]").innerText()));
  await fd.goto(BASE + "/#/support"); await fd.waitForSelector(".priority-guide");
  await fd.click(".priority-guide button"); 
  T("the support page has a key to P1-P4", (await fd.locator(".priority-guide .glass").count()) === 4 && /P\d\s*(Critical|High|Normal|Low)/.test(await fd.locator("tbody .pill").first().innerText()));

  // ---------- prices & setup (admin)
  T("front desk has no Prices & setup page", (await fd.locator(".nav a:has-text('Prices')").count()) === 0);
  await ad.click(".nav a:has-text('Prices & setup')"); await ad.waitForSelector(".rate-card");
  T("room rates are shown per room type", (await ad.locator(".rate-card").count()) === 3);
  await ad.fill("#rate-rt_standard", "7000");
  T("a new rate shows the change before saving", /\+7\.7%/.test(await ad.locator(".rate-card:has([data-type=rt_standard])").innerText()));
  await ad.click(".rate-card:has([data-type=rt_standard]) button:has-text('Save rate')"); await ad.waitForSelector("text=now KES 7,000 per night");
  T("saving the rate applies it", (await api("GET", "/v1/properties/prop_kilimani/rooms/101", null, await dev("u_frontdesk"))).j.type.nightlyRateKes === 7000);
  await ad.fill("#rate-rt_deluxe", "100");
  T("a very big change asks to be checked first", (await ad.locator(".rate-card:has([data-type=rt_deluxe]) >> text=big change").count()) === 1);
  await ad.click(".rate-card:has([data-type=rt_deluxe]) button:has-text('Undo')");
  await ad.click("button:has-text('Add facility')"); await ad.waitForSelector(".facility-form");
  await ad.fill("#ff-name", "Garden Spa"); await ad.fill("#ff-loc", "Garden level");
  await ad.fill("#ff-opens", "09:00"); await ad.fill("#ff-closes", "21:00");
  await ad.click(".facility-form [role=radio]:has-text('Guests pay')"); await ad.fill("#ff-price", "1500"); await ad.selectOption("#ff-unit", "per_person");
  T("the form previews what guests will see", /KES 1,500 per person/.test(await ad.locator(".facility-form").innerText()));
  await ad.click(".facility-form button:has-text('Add facility')"); await ad.waitForSelector(".setup-fac:has-text('Garden Spa')");
  const spa = (await api("GET", "/v1/properties/prop_kilimani/facilities", null, await dev("u_frontdesk"))).j.facilities.find((f) => f.name === "Garden Spa");
  T("an admin adds a facility with its price and hours", !!spa && spa.priceKes === 1500 && spa.priceUnit === "per_person" && spa.opens === "09:00");
  await ad.click(".setup-fac:has-text('Garden Spa') button:has-text('Remove')"); await ad.click(".remove-box button:has-text('Yes, remove')");
  await ad.waitForSelector(".removed-fac:has-text('Garden Spa')");
  T("removing hides it but keeps it for restoring", !(await api("GET", "/v1/properties/prop_kilimani/facilities", null, await dev("u_frontdesk"))).j.facilities.some((f) => f.name === "Garden Spa"));
  await ad.click(".removed-fac:has-text('Garden Spa') button:has-text('Restore')"); await ad.waitForSelector(".setup-fac:has-text('Garden Spa')");
  T("and restoring brings it back", (await ad.locator(".removed-fac").count()) === 0);

  // add a room type, then a room of it
  await ad.click("button:has-text('Add room type')"); await ad.waitForSelector(".room-type-form");
  await ad.fill("#rt-name", "Family Suite"); await ad.fill("#rt-beds", "2 queen beds"); await ad.fill("#rt-guests", "5"); await ad.fill("#rt-size", "60"); await ad.fill("#rt-rate", "15000");
  await ad.click("#rt-am-balcony");
  await ad.click(".room-type-form button:has-text('Add room type')"); await ad.waitForSelector(".add-room-form");
  T("adding a room type goes straight on to adding its rooms", (await ad.locator(".rate-card:has-text('Family Suite')").count()) === 1 && /Family Suite/.test(await ad.locator("#nr-type option:checked").innerText()));
  await ad.fill("#nr-number", "501");
  T("the room form reads the floor from the number and previews the room", /floor 5/.test(await ad.locator(".add-room-form").innerText()) && /KES 15,000 per night/.test(await ad.locator(".add-room-form").innerText()));
  await ad.fill("#nr-number", "101");
  T("an existing room number is caught before sending", (await ad.locator(".add-room-form >> text=Room 101 already exists").count()) >= 1);
  await ad.fill("#nr-number", "501");
  await ad.click(".add-room-form button:has-text('Add room')"); await ad.waitForSelector(".rate-card:has-text('Family Suite') >> text=1 room: 501");
  await ad.click(".nav a:has-text('Rooms')"); await ad.waitForSelector("a.room:has-text('501')");
  T("the new room is on the rooms board, on a new floor", (await ad.locator("section[aria-label='Floor 5'] a.room:has-text('501')").count()) === 1);
  const r501 = (await api("GET", "/v1/properties/prop_kilimani/rooms/501", null, await dev("u_frontdesk"))).j;
  T("it starts empty with its type's amenities", r501.room.state === "vacant" && r501.type.name === "Family Suite" && r501.amenities.some((a) => a.code === "balcony"));

  // the super admin moves room 501 to another type (and so another price)
  await ad.click(".nav a:has-text('Prices & setup')"); await ad.waitForSelector(".room-type-change");
  const r501id = (await ad.locator("#rtc-room option", { hasText: /^501/ }).getAttribute("value"));
  await ad.selectOption("#rtc-room", r501id);
  await ad.selectOption("#rtc-type", "rt_standard");
  T("changing a room's type previews the old and new price", /501: Family Suite, KES 15,000 → Standard Studio, KES 7,000 a night/.test(await ad.locator(".room-type-preview").innerText()), await ad.locator(".room-type-preview").innerText().catch(() => ""));
  await ad.click(".room-type-save"); await ad.waitForSelector("text=Room 501 is now Standard Studio");
  T("the room moves to the new type and price", (await api("GET", "/v1/properties/prop_kilimani/rooms/501", null, await dev("u_frontdesk"))).j.type.nightlyRateKes === 7000 && (await ad.locator(".rate-card:has-text('Family Suite') >> text=0 rooms").count()) === 1);

  // ---------- admin: routine maintenance in Prices & setup
  await ad.click(".nav a:has-text('Prices & setup')"); await ad.waitForSelector(".routine-setup");
  await ad.click(".add-routine"); await ad.fill("#rt-title", "Service the generator");
  await ad.selectOption("#rt-every", "90"); await ad.selectOption("#rt-cat", "power");
  await ad.click(".routine-save"); await ad.waitForSelector(".routine:has-text('Service the generator')");
  T("an admin adds a routine job that repeats every 3 months", /Every 3 months/.test(await ad.locator(".routine:has-text('Service the generator')").innerText()));
  await ad.click(".routine:has-text('Service the generator') .routine-toggle"); await ad.waitForSelector(".routine[data-active='0']:has-text('Service the generator')");
  T("and can pause it", (await ad.locator(".routine[data-active='0'] >> text=Paused").count()) === 1);

  // ---------- reports
  // The simulated power history only covers MAIKI_ENERGY_BACKFILL_HOURS, and seeded power cuts fall on about 3 days in 10,
  // so some weeks have none. A staff switch is always logged: switch a smart load off and back on so the period's
  // power log has real entries whatever the date (its state ends as it started for the Energy checks below).
  { const tok = await dev("u_admin"); const l = (await api("GET", "/v1/properties/prop_kilimani/energy/loads", null, tok)).j.loads.find((x) => x.smart && x.priority !== "essential" && x.on);
    if (!l) throw new Error("no switchable smart load is on");
    for (const on of [false, true]) { const r = await api("POST", `/v1/energy/loads/${l.id}/switch`, { on }, tok); if (r.s !== 200 || !r.j.changed) throw new Error("load switch failed: " + r.s + " " + JSON.stringify(r.j)); } }
  await ad.goto(BASE + "/#/reports"); await ad.waitForSelector(".kpis .stat");
  T("Reports shows six headline figures", (await ad.locator(".kpis .stat").count()) === 6);
  await ad.waitForSelector(".chart-daily svg polyline");
  T("tickets per day is a two-line chart with a legend", (await ad.locator(".chart-daily svg[role=img] polyline").count()) === 2 && (await ad.locator(".chart-daily >> text=Raised").count()) >= 1);
  await ad.locator(".chart-daily svg[role=img] rect[fill=transparent]").hover();
  await ad.waitForSelector(".chart-daily .viz-tip");
  T("hovering the chart shows that day's figures", /Raised\s*\d+[\s\S]*Fixed\s*\d+/.test(await ad.locator(".chart-daily .viz-tip").innerText()));
  await ad.click(".chart-daily .as-table"); await ad.waitForSelector(".chart-daily table");
  T("every chart can be read as a table", (await ad.locator(".chart-daily tbody tr").count()) === 30);
  const [dl] = await Promise.all([ad.waitForEvent("download"), ad.click(".chart-daily .csv")]);
  T("and downloaded as CSV", /^maiki-tickets-per-day-.*\.csv$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  await ad.click("[data-days='7']"); await ad.waitForFunction(() => document.querySelectorAll(".chart-daily tbody tr").length === 7);
  T("the date range scopes the whole page", true);
  await ad.waitForSelector(".report-energy .rep-log tbody tr");
  T("Reports include an Energy section with what happened", (await ad.locator(".report-energy .energy-rep-kpis .stat").count()) === 8 && (await ad.locator(".report-energy .rep-equipment tbody tr").count()) >= 9 && (await ad.locator(".report-energy .rep-loads tbody tr").count()) >= 10);
  const pdf = await ad.pdf({ format: "A4" }).catch(() => null);
  T("the report saves as a PDF with the energy section", !!pdf && pdf.length > 50000 && pdf.slice(0, 5).toString() === "%PDF-");
  T("there is a print / save-as-PDF button", (await ad.locator(".report-print").count()) === 1);
  const noSideScroll = async () => ad.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) <= window.innerWidth + 1);
  let fits = true;
  for (const w of [390, 768, 1280]) { await ad.setViewportSize({ width: w, height: 900 }); await ad.waitForTimeout(250); if (!(await noSideScroll())) fits = false; }
  T("no sideways scroll on Reports at phone, tablet and desktop widths", fits);
  await ad.setViewportSize({ width: 1360, height: 860 });
  await ad.selectOption("select[aria-label='Which property']", "all"); await ad.waitForSelector(".table-compare tbody tr");
  T("the super admin compares every property side by side", (await ad.locator(".table-compare tbody tr").count()) === (await api("GET", "/v1/properties", null, await dev("u_admin"))).j.properties.length);

  // ---------- energy
  T("front desk has no Energy page in the menu", (await fd.locator(".nav a:has-text('Energy')").count()) === 0);
  await ad.click(".nav a:has-text('Energy')"); await ad.waitForSelector(".power-flow svg[role=img]");
  T("Energy shows the live power flow from solar, mains, generator and battery", (await ad.locator(".power-flow [data-node]").count()) === 6 && /Solar .*kW/.test(await ad.locator(".power-flow svg[role=img]").getAttribute("aria-label")));
  T("and eight headline figures", (await ad.locator(".energy-kpis .stat").count()) === 8);
  T("tiles for solar, battery, mains, generator and loads, with gauges", (await ad.locator(".sys-tiles .sys-tile").count()) === 5 && (await ad.locator(".sys-tile[data-tile=battery] svg[role=img]").count()) === 1 && /Essential[\s\S]*Rooms/.test(await ad.locator(".sys-tile[data-tile=loads]").innerText()));
  T("wires run from every source into the inverter", (await ad.locator(".power-flow [data-edge]").count()) === 5 && (await ad.locator(".power-flow .flow-inverter").count()) === 1);
  T("the Energy page can be saved as a PDF", (await ad.locator(".energy-print").count()) === 1);
  await ad.waitForSelector(".chart-power svg[role=img] polyline");
  T("the last 24 hours is a chart of solar, use and mains", (await ad.locator(".chart-power svg[role=img] polyline").count()) === 3);
  await ad.waitForSelector(".chart-mix svg[role=img] rect, .chart-mix svg[role=img] path");
  await ad.click(".chart-mix .as-table"); await ad.waitForSelector(".chart-mix table");
  T("where the power came from each day can be read as a table", (await ad.locator(".chart-mix tbody tr").count()) >= 3);
  T("the equipment lists the solar arrays, battery and inverters", (await ad.locator(".equipment .asset[data-kind=solar_array]").count()) === 2 && (await ad.locator(".equipment .asset[data-kind=battery]").count()) === 1 && (await ad.locator(".equipment .asset[data-kind=inverter]").count()) === 1);
  const sw = ad.locator(".load-row:has(.load-switch)").first(); const was = await sw.getAttribute("data-on");
  await sw.locator(".load-switch").click(); await ad.waitForFunction((w) => document.querySelector(".load-row:has(.load-switch)")?.getAttribute("data-on") !== w, was);
  T("a manager or admin switches a smart load from the page", true);
  T("essential loads have no off switch", (await ad.locator(".load-row:has-text('Essential') .load-switch").count()) === 0 && (await ad.locator(".load-row:has-text('Essential')").count()) >= 1);
  const room = ad.locator(".room-e[data-saver='0']").first(); const rn = await room.getAttribute("data-room");
  await room.click(); await ad.waitForSelector(`.room-e[data-room='${rn}'][data-saver='1']`);
  T("tapping a room turns its energy saver on", true);
  await ad.waitForSelector(".energy-log .energy-event[data-kind=saver]", { timeout: 8000 });
  T("the power log records who switched it", /Room|saver/i.test(await ad.locator(".energy-log .energy-event[data-kind=saver]").first().innerText()));
  let efits = true;
  for (const w of [390, 768, 1280]) { await ad.setViewportSize({ width: w, height: 900 }); await ad.waitForTimeout(250); if (!(await noSideScroll())) efits = false; }
  T("no sideways scroll on Energy at phone, tablet and desktop widths", efits);
  await ad.setViewportSize({ width: 1360, height: 860 });
  await ad.goto(BASE + "/#/overview"); await ad.waitForSelector(".energy-glance");
  T("the Overview shows power now", /Solar[\s\S]*Battery[\s\S]*Mains/.test(await ad.locator(".energy-glance").innerText()));
  await ad.waitForSelector(".vision-glance img", { timeout: 20000 }); await ad.waitForSelector(".media-glance [data-channel]", { timeout: 15000 });
  T("the Overview has a camera glance with live pictures", (await ad.locator(".vision-glance img").count()) >= 1 && /live/i.test(await ad.locator(".vision-glance").innerText()));
  T("the Overview shows what is on TV now, per channel", (await ad.locator(".media-glance [data-channel]").count()) === 3);

  // ---------- TV & media (IPTV) and the /tv player
  T("housekeeping has no TV & media or CCTV page", (await hk.locator(".nav a:has-text('Media')").count()) === 0 && (await hk.locator(".nav a:has-text('Vision')").count()) === 0);
  T("front desk has TV & media but not the cameras", (await fd.locator(".nav a:has-text('Media')").count()) === 1 && (await fd.locator(".nav a:has-text('Vision')").count()) === 0);
  await ad.click(".nav a:has-text('Media')"); await ad.waitForSelector(".media-channel");
  T("TV & media lists the property's channels with what is on now", (await ad.locator(".media-channel").count()) === 3 && (await ad.locator(".media-kpis .stat").count()) >= 3);
  await ad.waitForSelector(".media-billboard .cine-title");
  T("TV & media opens on a live billboard with rails below", (await ad.locator(".media-billboard .cine-live").count()) === 1 && (await ad.locator(".media-cinema .cine-rail").count()) >= 3);
  await ad.locator(".cine-card[data-media]").first().click(); await ad.waitForSelector(".media-sheet[role=dialog]");
  T("a title opens a details sheet with its loop and schedule", /loop/i.test(await ad.locator(".media-sheet").innerText()));
  { // a film plays with its sound on and offers no download (neither the button nor right-click)
    const v = ad.locator(".media-sheet video.film-video");
    await ad.waitForTimeout(400);
    const st = (await v.count()) ? await v.evaluate((el) => ({ nodl: el.controlsList.contains("nodownload"), muted: el.muted, controls: el.controls, menu: !el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })) })) : null;
    T("a film in the sheet plays with sound, with no download button or right-click menu", !!st && st.nodl && !st.muted && st.controls && st.menu, JSON.stringify(st));
  }
  await ad.locator(".media-sheet select").first().focus(); await ad.waitForTimeout(2300);
  T("the sheet keeps the keyboard where it is while the page clock ticks", await ad.evaluate(() => document.activeElement?.tagName === "SELECT"));
  await ad.keyboard.press("Tab"); await ad.keyboard.press("Tab"); await ad.keyboard.press("Tab"); await ad.keyboard.press("Tab"); await ad.keyboard.press("Tab"); await ad.keyboard.press("Tab");
  T("Tab stays inside the open sheet", await ad.evaluate(() => !!document.activeElement?.closest(".media-sheet")));
  await ad.keyboard.press("Escape"); await ad.waitForSelector(".media-sheet", { state: "detached" });
  T("Esc closes the details sheet", (await ad.locator(".media-sheet").count()) === 0);
  T("the billboard can be stopped on one channel", (await ad.locator(".media-billboard .media-rotate").count()) === 1);
  const tvp = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage(); watch(tvp, "tv");
  await tvp.goto(BASE + "/tv"); await tvp.waitForSelector(".tv-code[data-code]:not([data-code=''])", { timeout: 20000 });
  const tvCode = await tvp.getAttribute(".tv-code", "data-code");
  T("the /tv player shows a 6-digit pairing code", /^\d{6}$/.test(tvCode || ""));
  const tvChannels = (await api("GET", "/v1/properties/prop_kilimani/media", null, await dev("u_admin"))).j.channels;
  const paired = await api("POST", "/v1/properties/prop_kilimani/media/screens", { code: tvCode, name: "UI lobby TV", place: "lobby", channelId: tvChannels[2].id }, await dev("u_admin"));
  T("...the admin pairs it", paired.s === 201);
  await tvp.waitForSelector(".tv-root[data-channel]:not([data-channel=''])", { timeout: 20000 });
  T("the TV starts its channel by itself", (await tvp.getAttribute(".tv-root", "data-channel")) === tvChannels[2].id);
  await tvp.waitForSelector(".tv-root [data-entry]:not([data-entry=''])", { timeout: 15000 });
  T("...and plays from the property's library", true);
  await ad.reload(); await ad.waitForSelector(".media-messages input");
  await ad.fill(".media-messages input", "Pool closes at 18:00 today");
  await ad.locator(".media-messages select").nth(1).selectOption("lobby");
  await ad.click(".media-send"); await ad.waitForSelector("text=Announcement is on the screens");
  await tvp.waitForSelector("[data-announcement]", { timeout: 25000 });
  T("an announcement from the portal fills the lobby TV", /Pool closes at 18:00/.test(await tvp.locator("[data-announcement]").innerText()));
  await ad.click("[data-tab=screens]"); await ad.waitForSelector(".media-screens");
  T("the Screens tab shows the TV as on", /UI lobby TV/.test(await ad.locator(".media-screens").innerText()));
  await ad.waitForSelector(".media-room-tvs .roomtv");
  T("the Screens tab lists every room's TV, floor by floor", (await ad.locator(".media-room-tvs .roomtv").count()) >= 10 && (await ad.locator(".media-room-tvs .roomtv-floor").count()) >= 2);
  const freeTv = ad.locator(".media-room-tvs .roomtv[data-state=none]").first(); const freeNum = await freeTv.getAttribute("data-room-tv");
  await freeTv.click(); await ad.waitForSelector(".media-pair[role=dialog]");
  T("Connect on a room opens pairing with that room already chosen", (await ad.locator(".media-pair .media-pair-room option:checked").innerText()).trim() === freeNum && (await ad.inputValue(".media-pair input[maxlength='60']")) === `Room ${freeNum} TV`);
  await ad.fill(".media-pair .media-pair-code", "12"); await ad.keyboard.press("Escape"); await ad.waitForSelector(".media-pair .cine-edit-ask");
  T("Esc with unsaved changes asks before closing", (await ad.locator(".media-pair[role=dialog]").count()) === 1);
  await ad.click(".media-pair .cine-edit-discard"); await ad.waitForSelector(".media-pair", { state: "detached" });
  T("...and Discard closes it", true);
  await ad.click("[data-tab=channels]"); await ad.waitForSelector(".media-channel-edit");
  await ad.locator(".media-channel-edit button").first().click(); await ad.waitForSelector(".media-channel-editor[role=dialog]");
  const chName = await ad.inputValue(".media-channel-editor .media-channel-name");
  await ad.fill(".media-channel-editor .media-channel-name", chName + " Plus"); await ad.click(".media-channel-editor .cine-edit-save");
  await ad.waitForSelector(".media-channel-editor", { state: "detached" }); await ad.waitForSelector(`.media-channel-edit:has-text("${chName} Plus")`, { timeout: 10000 });
  T("the channel editor renames a channel", true);
  await ad.locator(".media-channel-edit button").first().click(); await ad.waitForSelector(".media-channel-editor[role=dialog]");
  await ad.click(".media-channel-editor [data-part=schedule]"); await ad.waitForSelector(".media-channel-editor .media-slots");
  const slots0 = await ad.locator(".media-slots li[data-slot]").count();
  await ad.locator(".media-channel-editor select").first().selectOption({ index: 1 }); await ad.click(".media-add-slot");
  await ad.waitForFunction((n) => document.querySelectorAll(".media-slots li[data-slot]").length === n + 1, slots0);
  T("a set time is added from the channel editor and listed", true);
  await ad.locator(".media-channel-editor select").first().selectOption({ index: 1 }); await ad.click(".media-add-slot");
  await ad.waitForSelector(".media-channel-editor .media-slot-error", { timeout: 10000 });
  T("...adding the same one again is refused, saying why, next to the form", /already on at/.test(await ad.locator(".media-channel-editor .media-slot-error").innerText()) && (await ad.locator(".media-slots li[data-slot]").count()) === slots0 + 1);
  const lastSlot = ad.locator(".media-slots li[data-slot]").last();
  await lastSlot.locator(".cine-btn-danger").click(); await lastSlot.locator(".cine-btn-danger.is-armed").click();
  await ad.waitForFunction((n) => document.querySelectorAll(".media-slots li[data-slot]").length === n, slots0);
  T("...and removed again with a second tap", true);
  await ad.keyboard.press("Escape"); await ad.waitForSelector(".media-channel-editor", { state: "detached" });
  await api("POST", `/v1/media/channels/${tvChannels[0].id}`, { name: tvChannels[0].name }, await dev("u_admin"));
  await ad.click("[data-tab=ads]"); await ad.waitForSelector(".media-campaigns [data-campaign]");
  await ad.locator(".media-campaigns [data-campaign]").first().click(); await ad.waitForSelector(".media-campaign-editor[role=dialog]");
  await ad.selectOption(".media-campaign-editor .media-campaign-weight select", "5"); await ad.click(".media-campaign-editor .cine-edit-save");
  await ad.waitForSelector(".media-campaign-editor", { state: "detached" }); await ad.waitForSelector('.media-campaigns [data-campaign]:has-text("weight 5")', { timeout: 10000 });
  T("the campaign editor changes how often an advert plays", true);
  await ad.click("[data-tab=guide]"); await ad.waitForSelector(".media-guide li", { timeout: 15000 });
  T("the guide shows the running order", (await ad.locator(".media-guide [data-entry], .media-guide li, .media-guide tr").count()) > 3);
  // the media server card (a second box for the films): none yet, and only private addresses
  await ad.click("[data-tab=settings]"); await ad.waitForSelector(".media-store [data-store-status]");
  T("TV settings has a Media server card, none set yet", (await ad.getAttribute(".media-store [data-store-status]", "data-store-status")) === "none" && (await ad.locator(".media-store-save:disabled").count()) === 1);
  await ad.fill(".media-store-url", "http://8.8.8.8:8890"); await ad.fill(".media-store-password", "a-long-enough-password-for-the-test");
  await ad.click(".media-store-test"); await ad.waitForSelector(".media-store-result");
  T("Test refuses a public address in plain words", /property's own network/.test(await ad.locator(".media-store-result").innerText()));
  await ad.click(".media-store-save"); await ad.waitForTimeout(600);
  T("...and Save does not keep it", (await ad.getAttribute(".media-store [data-store-status]", "data-store-status")) === "none");
  // a room TV greets the guest by name, and the guest's phone is its remote
  const fdT = await dev("u_frontdesk");
  const vacant = (await api("GET", "/v1/properties/prop_kilimani/rooms", null, fdT)).j.rooms.find((x) => x.state === "vacant" && !["109", "204"].includes(x.number));
  await api("POST", `/v1/properties/prop_kilimani/rooms/${vacant.number}/action`, { action: "book", arrivalAt: new Date(Date.now() + 3600000).toISOString(), departureAt: new Date(Date.now() + 50 * 3600000).toISOString(), resident: "Wanjiru Kamau" }, fdT);
  const inR = await api("POST", `/v1/properties/prop_kilimani/rooms/${vacant.number}/action`, { action: "check_in" }, fdT);
  const roomTvPage = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage(); watch(roomTvPage, "room tv");
  await roomTvPage.goto(BASE + "/tv"); await roomTvPage.waitForSelector(".tv-code[data-code]:not([data-code=''])", { timeout: 20000 });
  const rtCode = await roomTvPage.getAttribute(".tv-code", "data-code");
  const rtPaired = await api("POST", "/v1/properties/prop_kilimani/media/screens", { code: rtCode, name: `Room ${vacant.number} TV`, place: "room", roomId: `room_prop_kilimani_${vacant.number}`, channelId: tvChannels[0].id }, await dev("u_admin"));
  await roomTvPage.waitForSelector(".tv-welcome [data-guest='Wanjiru']", { timeout: 25000 });
  T("a room TV greets the checked-in guest by first name, with the check-out time", inR.s === 200 && rtPaired.s === 201 && /Wanjiru!/.test(await roomTvPage.locator(".tv-welcome").innerText()) && /check-out/.test(await roomTvPage.locator(".tv-welcome").innerText()) && !/Kamau/.test(await roomTvPage.locator(".tv-welcome").innerText()));
  const rtCodeG = (await api("POST", `/v1/properties/prop_kilimani/rooms/${vacant.number}/access-code`, { hours: 24 }, fdT)).j.code;
  const g2 = await (await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true })).newPage(); watch(g2, "guest tv");
  await g2.goto(BASE + `/guest?r=${vacant.number}`); await g2.fill("input[placeholder='XXXX-XXXX']", rtCodeG); await g2.click("button:has-text('Open my room')");
  await g2.waitForSelector(".tv-remote .tv-channel", { timeout: 20000 });
  T("the guest's phone shows a 'Your TV' remote with the TV channels", (await g2.locator(".tv-remote .tv-channel").count()) >= 2);
  await g2.click(`.tv-remote .tv-channel[data-channel='${tvChannels[1].id}']`);
  await roomTvPage.waitForFunction((id) => document.querySelector(".tv-root")?.getAttribute("data-channel") === id, tvChannels[1].id, { timeout: 15000 });
  T("tapping a channel on the phone changes the room TV at once", true);
  await roomTvPage.waitForSelector(".tv-remote-note", { timeout: 5000 });
  T("...and the TV says the change came from the phone", /from your phone/.test(await roomTvPage.locator(".tv-remote-note").innerText()));
  // the TV guide on the TV: G opens it, every channel with what is on now
  await roomTvPage.keyboard.press("g"); await roomTvPage.waitForSelector(".tv-menu[data-tab=guide] .tv-gd-row", { timeout: 15000 });
  T("G on the remote opens the TV guide with every channel and what is on now", (await roomTvPage.locator(".tv-menu .tv-gd-row").count()) >= 2 && /left|ending|Next/i.test(await roomTvPage.locator(".tv-menu").innerText()));
  await roomTvPage.keyboard.press("Escape"); await roomTvPage.waitForSelector(".tv-menu", { state: "detached", timeout: 5000 });
  T("...and Back closes it", true);
  // films on demand, started from the guest's phone
  await api("POST", "/v1/properties/prop_kilimani/media/settings", { onDemand: true, onDemandRating: "18" }, await dev("u_admin"));
  await g2.reload(); await g2.waitForSelector(".tv-remote .tv-films .tv-film-play", { timeout: 20000 });
  T("with films on demand on, the guest's phone lists films with Play", (await g2.locator(".tv-remote .tv-film-play").count()) >= 2);
  const filmId = await g2.locator(".tv-remote .tv-film-play").first().getAttribute("data-film");
  await g2.locator(".tv-remote .tv-film-play").first().click();
  await roomTvPage.waitForSelector(`.tv-film-video[data-film='${filmId}']`, { timeout: 20000 });
  T("Play on the phone starts that film on the room TV, from the beginning", /On demand/i.test(await roomTvPage.locator(".tv-film-bar").innerText()) || (await roomTvPage.locator(".tv-film-bar").count()) === 1);
  await g2.click(".tv-remote .tv-film-pause"); await roomTvPage.waitForSelector(".tv-film-bar[data-paused='1']", { timeout: 15000 });
  T("...Pause on the phone pauses it", true);
  await g2.click(".tv-remote .tv-film-stop"); await roomTvPage.waitForSelector(".tv-film-video", { state: "detached", timeout: 15000 });
  T("...and Back to TV returns to the channel", (await roomTvPage.getAttribute(".tv-root", "data-channel")) === tvChannels[1].id);
  await api("POST", "/v1/properties/prop_kilimani/media/settings", { onDemand: false }, await dev("u_admin"));
  await api("POST", `/v1/properties/prop_kilimani/rooms/${vacant.number}/action`, { action: "check_out" }, fdT);
  await roomTvPage.waitForFunction((id) => document.querySelector(".tv-root")?.getAttribute("data-channel") === id, tvChannels[0].id, { timeout: 25000 });
  T("on check-out the room TV goes back to its own channel", true);
  await roomTvPage.context().close(); await g2.context().close();

  // ---------- CCTV (Maiki Vision)
  await ad.click(".nav a:has-text('Vision')"); await ad.waitForSelector(".vision-wall .cam-tile img", { timeout: 20000 });
  T("CCTV shows a wall of live cameras, 4 at a time", (await ad.locator(".vision-wall .cam-tile").count()) === 4);
  await ad.waitForSelector(".vision-spotlight img", { timeout: 15000 });
  T("CCTV opens on a spotlight camera that patrols", (await ad.locator(".vision-spotlight .vision-patrol").count()) === 1);
  await ad.waitForSelector(".vision-moments .cine-card", { timeout: 15000 });
  await ad.locator(".vision-moments .cine-card").first().click(); await ad.waitForSelector("[role=dialog] img", { timeout: 15000 });
  T("a moment opens with its picture and a ticket button", /ticket/i.test(await ad.locator("[role=dialog]").innerText()));
  await ad.keyboard.press("Escape"); await ad.waitForSelector("[role=dialog]", { state: "detached" });
  await ad.click("[aria-label='9 at a time']"); await ad.waitForFunction(() => document.querySelectorAll(".vision-wall .cam-tile").length === 8);
  T("9 at a time shows all eight cameras", true);
  await ad.locator(".vision-wall .cam-tile").first().click(); await ad.waitForSelector(".vision-focus img", { timeout: 15000 });
  T("a camera opens large, with a snapshot button", (await ad.locator(".vision-snapshot").count()) === 1);
  await ad.waitForSelector(".vision-live [data-live=sim] img", { timeout: 15000 });
  T("it plays live (a demo camera: drawn pictures, marked Simulated)", /Simulated/.test(await ad.locator(".vision-live").innerText()));
  await ad.click("[data-focus-tab=recordings]"); await ad.waitForSelector(".vision-recordings .vision-timeline .vision-span", { timeout: 15000 });
  T("Recordings shows the day as a timeline of what was recorded", (await ad.locator(".vision-recordings .vision-span").count()) >= 1);
  const tlBox = await ad.locator(".vision-timeline").boundingBox();
  // the timeline is the whole local day (never past now): 2% along is about 00:29, or just before now in the first half hour after midnight
  const tlFrom = Number(await ad.getAttribute(".vision-timeline", "aria-valuemin")), tlTo = Number(await ad.getAttribute(".vision-timeline", "aria-valuemax"));
  const tlWant = Math.min(Date.now() - 5000, tlFrom + (tlTo - tlFrom) * 0.02);
  await ad.mouse.click(tlBox.x + tlBox.width * 0.02, tlBox.y + tlBox.height / 2);
  await ad.waitForSelector(".vision-recordings [data-playback=sim] img", { timeout: 15000 });
  const at1 = await ad.getAttribute("[data-playback=sim]", "data-at"); await ad.waitForTimeout(1600);
  T("clicking the timeline plays back from that moment, stepping forward", Date.parse(await ad.getAttribute("[data-playback=sim]", "data-at")) > Date.parse(at1) && Math.abs(Date.parse(at1) - tlWant) < 3 * 60000 && tlTo - tlFrom === 86400000, `${at1} vs ${new Date(tlWant).toISOString()}`);
  await ad.click("[data-tab=events]"); await ad.waitForSelector(".vision-events [data-event]");
  const evRows = await ad.locator(".vision-events [data-event]").count();
  T("events come 30 at a time", evRows > 0 && evRows <= 30);
  if (await ad.locator(".vision-more").count()) { await ad.click(".vision-more"); await ad.waitForFunction((n) => document.querySelectorAll(".vision-events [data-event]").length > n, evRows); }
  T("'Show more' adds the next ones", (await ad.locator(".vision-events [data-event]").count()) >= evRows);
  await ad.locator(".vision-events .vision-clip").first().click(); await ad.waitForSelector(".vision-events [data-clip] [data-playback] img", { timeout: 15000 });
  T("an event opens its clip (10 seconds before to 20 after)", /–/.test(await ad.locator(".vision-events [data-clip]").first().innerText()));
  await ad.click("[data-tab=cameras]"); await ad.waitForSelector(".vision-cameras [data-camera-row]");
  const cam1 = await ad.locator(".vision-cameras [data-camera-row]").first().getAttribute("data-camera-row");
  await ad.locator(".vision-cameras .vision-down").first().click();
  await ad.waitForFunction((id) => document.querySelectorAll(".vision-cameras [data-camera-row]")[1]?.getAttribute("data-camera-row") === id, cam1, { timeout: 10000 });
  T("a camera moves down the wall order", true);
  await ad.locator(".vision-cameras .vision-up").nth(1).click();
  await ad.waitForFunction((id) => document.querySelector(".vision-cameras [data-camera-row]")?.getAttribute("data-camera-row") === id, cam1, { timeout: 10000 });
  await ad.locator(".vision-cameras .vision-edit").first().click(); await ad.waitForSelector(".vision-camera-form[role=dialog]");
  T("a camera opens in the edit panel with its sections", (await ad.locator(".vision-camera-form .cine-edit-sec").count()) === 3);
  await ad.keyboard.press("Escape"); await ad.waitForSelector(".vision-camera-form", { state: "detached" });
  T("...and closes with Esc when nothing changed", true);
  // connecting a real camera: pick the make, type the address and account, test, save
  await ad.click(".vision-add"); await ad.waitForSelector(".vision-camera-form[role=dialog] .vision-brand option", { state: "attached" });
  T("a new camera connects by its video stream, with the makes listed", (await ad.inputValue(".vision-mode select")) === "stream" && (await ad.locator(".vision-brand option").count()) >= 10);
  await ad.fill(".vision-camera-form input[placeholder='Front gate']", "Side gate");
  await ad.fill(".vision-ip", "8.8.8.8"); await ad.fill(".vision-user", "viewer"); await ad.fill(".vision-pass", "view-pass-1");
  await ad.click(".vision-probe"); await ad.waitForSelector(".vision-camera-form .text-red-soft:has-text('own network')", { timeout: 10000 });
  T("testing a camera outside the property network says why", true);
  await ad.selectOption(".vision-brand select", "unifi");
  T("UniFi asks for the address Protect gives instead", (await ad.locator(".vision-address").count()) === 1 && (await ad.locator(".vision-ip").count()) === 0);
  await ad.selectOption(".vision-brand select", "hikvision"); await ad.fill(".vision-ip", "10.255.255.1");
  await ad.click(".vision-camera-form button:has-text('Add camera')");
  await ad.waitForSelector(".vision-cameras [data-camera-row]:has-text('Hikvision at 10.255.255.1')", { timeout: 10000 });
  T("saved: its row shows the make, address and that it waits for the site relay", /main stream · waiting for the site relay/.test(await ad.locator(".vision-cameras [data-camera-row]:has-text('Side gate')").innerText()));
  await ad.locator(".vision-cameras [data-camera-row]:has-text('Side gate') .vision-edit").click(); await ad.waitForSelector(".vision-camera-form[role=dialog] .vision-brand option", { state: "attached" });
  T("...and opens again with its make and address filled in", (await ad.inputValue(".vision-brand select")) === "hikvision" && (await ad.inputValue(".vision-ip")) === "10.255.255.1" && (await ad.getAttribute(".vision-pass", "placeholder")) === "saved: leave empty to keep");
  await ad.click(".vision-camera-form button:has-text('Remove')"); await ad.click(".vision-camera-form button:has-text('Tap again')");
  await ad.waitForFunction(() => ![...document.querySelectorAll(".vision-cameras [data-camera-row]")].some((r) => /Side gate/.test(r.textContent || "")), null, { timeout: 10000 });
  await ad.click("[data-tab=views]"); await ad.waitForSelector(".vision-views table tbody tr", { timeout: 15000 });
  T("the viewing log shows who watched the cameras", /Platform Admin|admin/i.test(await ad.locator(".vision-views").innerText()));
  T("...live, recordings (with the moment watched) and event clips", /Recording of/.test(await ad.locator(".vision-views").innerText()) && /Event clip/.test(await ad.locator(".vision-views").innerText()));
  await ad.click("[data-tab=cameras]"); await ad.waitForSelector(".vision-relay [data-relay-status]");
  T("Cameras has the site relay settings (none on this machine: simulated)", (await ad.getAttribute(".vision-relay [data-relay-status]", "data-relay-status")) === "none" && /simulated/.test(await ad.locator(".vision-relay").innerText()));
  let mvfits = true;
  for (const h of ["#/media", "#/vision", "#/overview"]) for (const w of [390, 768, 1440]) { await ad.setViewportSize({ width: w, height: 900 }); await ad.goto(BASE + "/" + h); await ad.waitForSelector("#view .rise"); await ad.waitForTimeout(600); if (!(await noSideScroll())) mvfits = false; }
  T("no sideways scroll on TV & media, CCTV and Overview at phone, tablet and desktop widths", mvfits);
  await ad.setViewportSize({ width: 1360, height: 860 });
  await tvp.close();

  // ---------- admin: raised tickets drawer
  await ad.goto(BASE + "/#/admin"); await ad.waitForSelector(".tickets-open");
  await ad.click(".tickets-open"); await ad.waitForSelector(".tickets-drawer .ticket-row");
  T("Admin opens a drawer with every raised ticket and its status", (await ad.locator(".tickets-drawer [role=tab]").count()) === 8 && (await ad.locator(".tickets-drawer .ticket-row").count()) >= 1);
  await ad.click(".tickets-drawer [data-tab=resolved]"); await ad.waitForTimeout(400);
  T("status tabs filter the list", (await ad.locator(".tickets-drawer .ticket-row:not([data-status=resolved])").count()) === 0);
  await ad.click(".tickets-drawer [data-tab=all]"); await ad.waitForSelector(".tickets-drawer .ticket-row");
  await ad.locator(".tickets-drawer .ticket-row button").first().click(); await ad.waitForSelector(".tickets-drawer .row-detail");
  T("a row expands to show room, team, who is on it and a link", /Working on it/i.test(await ad.locator(".row-detail").innerText()) && (await ad.locator(".row-detail a:has-text('Open ticket')").count()) === 1);
  await ad.keyboard.press("Escape"); await ad.waitForSelector(".tickets-drawer", { state: "detached" });
  T("Esc closes the drawer", true);

  // ---------- quick filters on the ticket list are remembered
  await ad.goto(BASE + "/#/support"); await ad.waitForSelector(".quick-chips");
  await ad.click(".quick-chips [data-quick=urgent]"); await ad.waitForSelector(".quick-chips [data-quick=urgent][aria-pressed=true]");
  await ad.reload(); await ad.waitForSelector(".quick-chips");
  T("a quick filter stays on after a reload", (await ad.locator(".quick-chips [data-quick=urgent][aria-pressed=true]").count()) === 1);
  await ad.click(".quick-chips [data-quick=urgent]");

  // ---------- sidebar footer and screen sizes
  const short = await (await browser.newContext({ viewport: { width: 1280, height: 600 } })).newPage(); watch(short, "short-screen");
  await short.goto(BASE + "/"); await short.evaluate((t) => sessionStorage.setItem("maiki.token", t), await dev("u_admin"));
  await short.goto(BASE + "/#/overview"); await short.reload(); await short.waitForSelector(".side-footer .who");
  const inView = async (pg, sel) => pg.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1; }, sel);
  await short.evaluate(() => { document.querySelector(".side-scroll").scrollTop = 9999; window.scrollTo(0, 99999); });
  T("on a short screen the theme switch, profile and sign-out stay in view", (await inView(short, ".side-footer .theme-switch")) && (await inView(short, ".side-footer button[aria-label='Sign out']")));
  const noSideways = async (w, h, path) => {
    const pg = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage(); watch(pg, "width-" + w);
    await pg.goto(BASE + "/"); await pg.evaluate((t) => sessionStorage.setItem("maiki.token", t), await dev("u_admin"));
    await pg.goto(BASE + path); await pg.reload(); await pg.waitForSelector("#view .rise"); await pg.waitForTimeout(300);
    const r = await pg.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, rail: !!document.querySelector(".side") && getComputedStyle(document.querySelector(".side")).display !== "none" && document.querySelector(".side").getBoundingClientRect().width, tab: getComputedStyle(document.querySelector(".tabbar")).display !== "none" }));
    await pg.close(); return r;
  };
  const sizes = {};
  for (const [w, h] of [[360, 740], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]]) for (const p of ["/#/overview", "/#/support", "/#/rooms", "/#/admin"]) {
    const r = await noSideways(w, h, p); sizes[`${w}${p}`] = r;
  }
  const over = Object.entries(sizes).filter(([, r]) => r.over > 1).map(([k, r]) => `${k}+${r.over}`);
  T("no page scrolls sideways at 360, 768, 1024, 1440 or 1920 px wide", !over.length, over.slice(0, 4).join(" "));
  T("phones get the bottom tab bar, tablets an icon rail, laptops the full sidebar",
    sizes["360/#/overview"].tab && !sizes["360/#/overview"].rail && sizes["768/#/overview"].rail > 60 && sizes["768/#/overview"].rail < 100 && sizes["1440/#/overview"].rail > 250,
    JSON.stringify([sizes["360/#/overview"], sizes["768/#/overview"], sizes["1440/#/overview"]]));

  // ---------- live clock
  T("the sidebar shows the live date and time", /\d{1,2}:\d{2}/.test(await ad.locator(".live-clock .clock-time").innerText()) && (await ad.locator(".live-clock .clock-date").innerText()).length > 6);

  // ---------- properties and the super admin
  await ad.goto(BASE + "/#/admin"); await ad.waitForSelector(".properties .prop-card");
  T("the super admin sees every property and whole-system totals on Admin", (await ad.locator(".prop-card[data-prop=prop_kilimani]").count()) === 1 && (await ad.locator(".system-totals").count()) === 1);
  T("the sidebar says Super admin and has a property switcher", (await ad.locator(".who:has-text('Super admin')").count()) === 1 && (await ad.locator("#prop-switch").count()) === 1);
  await ad.click(".properties button:has-text('Add property')"); await ad.waitForSelector(".add-property");
  await ad.fill("#pp-name", "Karen Gardens"); await ad.fill("#pp-city", "Nairobi"); await ad.click("#pp-link-starlink");
  await ad.fill("#pp-floors", "2"); await ad.fill("#pp-per-floor", "4"); await ad.fill("#pp-rate", "9000");
  T("the add-property form previews the starter rooms", /8 rooms: 101–104 on floor 1 up to 201–204 on floor 2/.test(await ad.locator(".starter-preview").innerText()) && /KES 9,000/.test(await ad.locator(".starter-preview").innerText()));
  await ad.click(".add-property button:has-text('Add property')"); await ad.waitForSelector(".prop-card[data-prop=prop_karen_gardens]");
  T("adding a property switches to it", (await ad.locator("#prop-switch").inputValue()) === "prop_karen_gardens" && (await ad.locator("aside:has-text('Karen Gardens')").count()) === 1);
  await ad.click(".nav a:has-text('Rooms')"); await ad.waitForSelector("a.room:has-text('204')");
  T("its rooms board shows the starter rooms", (await ad.locator("a.room").count()) === 8);
  await ad.selectOption("#prop-switch", "prop_kilimani"); await ad.waitForSelector("a.room:has-text('501')");
  T("the switcher goes back to Kilimani", (await ad.locator("a.room").count()) > 8);
  // a property admin of Karen Gardens
  const kAdmin = (await api("POST", "/v1/admin/users", { name: "Wairimu Karen", role: "admin", propertyId: "prop_karen_gardens" }, await dev("u_admin"))).j.user;
  const pa = await (await browser.newContext({ viewport: { width: 1360, height: 860 } })).newPage(); watch(pa, "property-admin");
  await pa.goto(BASE + "/"); await pa.evaluate((t) => sessionStorage.setItem("maiki.token", t), await dev(kAdmin.id));
  await pa.goto(BASE + "/#/admin"); await pa.reload(); await pa.waitForSelector(".people .person-row");
  T("a property admin's Admin page shows only their property and its people", (await pa.locator(".prop-card").count()) === 1 && (await pa.locator(".prop-card[data-prop=prop_karen_gardens]").count()) === 1 && (await pa.locator(".person-row[data-user=u_manager]").count()) === 0 && (await pa.locator(".system-totals").count()) === 0);
  T("a property admin sees no backups or servers card", (await pa.locator("[data-testid=backups-card]").count()) === 0 && (await pa.locator("[data-testid=servers-card]").count()) === 0);
  T("a property admin has no switcher and no system-wide pages", (await pa.locator("#prop-switch").count()) === 0 && (await pa.locator(".nav a:has-text('Audit')").count()) === 0 && (await pa.locator(".nav a:has-text('Roles & access')").count()) === 0 && (await pa.locator(".who:has-text('Property admin')").count()) === 1);
  await pa.click("button:has-text('Add person')");
  T("a property admin cannot make admins", (await pa.locator("#np-role option[value=admin]").count()) === 0 && (await pa.locator("#np-prop option").count()) === 1);

  const fdAudit = await fd.evaluate(() => fetch("/v1/audit-log", { headers: { authorization: "Bearer " + sessionStorage.getItem("maiki.token") } }).then((r) => r.status));
  T("front desk cannot read the audit trail", fdAudit === 403, String(fdAudit));

  // ---------- forgotten password: authenticator code + recovery code, then a normal sign-in
  const fm = (await api("POST", "/v1/admin/users", { name: "Lydia Chebet", role: "technician" }, await dev("u_admin"))).j;
  const fe = (await api("POST", "/v1/auth/login", { userId: fm.user.id, password: fm.temporaryPassword })).j;
  const fk = (await api("POST", "/v1/auth/mfa/enroll", { setupToken: fe.setupToken })).j.secret, fs0 = totp.stepOf();
  const fc = (await api("POST", "/v1/auth/mfa/confirm", { setupToken: fe.setupToken, code: totp.hotp(fk, fs0) })).j;
  const fp = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage(); watch(fp, "forgot");
  await fp.goto(BASE + "/"); await fp.fill("#uid", fm.user.id); await fp.click(".forgot"); await fp.waitForSelector(".forgot-form");
  T("'Forgot password?' opens with the user ID filled in", (await fp.locator("#fuid").inputValue()) === fm.user.id);
  T("it fits a phone", await fp.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const FPW = "Pebble-Orchard-Tide-83";
  await fp.fill("#fcode", totp.hotp(fk, fs0 + 1)); await fp.fill("#frc", "aaaaa-bbbbb"); await fp.fill("input[name=nw]", FPW); await fp.fill("input[name=again]", FPW);
  await fp.click("button:has-text('Set new password')"); await fp.waitForSelector("text=Those details didn't match");
  T("a wrong recovery code is refused without saying which part was wrong", true);
  await fp.fill("#frc", fc.recoveryCodes[0]); await fp.click("button:has-text('Set new password')"); await fp.waitForSelector(".signin-notice");
  T("with both right, it goes back to sign-in and says what to do next", (await fp.locator(".signin-notice").innerText()).includes("Password changed") && (await fp.locator("#uid").inputValue()) === fm.user.id);
  await fp.fill("#pw", FPW); await fp.click("button:has-text('Continue')"); await fp.waitForSelector("text=Enter your authenticator code");
  T("the new password leads to the authenticator code", true);
  await fp.click(".back-signin"); await fp.waitForSelector("#pw");
  T("'Back to sign-in' leaves the code step", (await fp.locator("#code").count()) === 0);
  await fp.fill("#uid", fm.user.id); await fp.fill("#pw", FPW); await fp.click("button:has-text('Continue')"); await fp.waitForSelector("#code");
  await fp.fill("#code", fc.recoveryCodes[1]); await fp.click("button:has-text('Sign in')"); await fp.waitForSelector("#code", { state: "detached" });
  T("and then in", (await fp.locator("#uid").count()) === 0 && (await fp.evaluate(() => !!sessionStorage.getItem("maiki.token"))));

  // ---------- hardening: audit integrity, step-up before dangerous actions, signing out everywhere
  await ad.goto(BASE + "/#/audit"); await ad.waitForSelector("#audit-verify");
  await ad.click("#audit-verify"); await ad.waitForSelector(".audit-verify-result");
  T("'Verify integrity' confirms the audit trail is untouched", (await ad.locator(".audit-verify-result[data-ok='1']:has-text('Intact')").count()) === 1);
  // checking against the daily fingerprint email: one that doesn't match is shown as a rewrite
  await ad.click("#audit-anchor-toggle"); await ad.fill("#audit-anchor-seq", "1"); await ad.fill("#audit-anchor-hash", "0".repeat(64));
  await ad.click("#audit-verify"); await ad.waitForSelector(".audit-verify-result[data-ok='0'] .audit-anchor-bad");
  T("an emailed fingerprint that doesn't match is reported, not 'Intact'", /Does not match the email for entry #1/.test(await ad.locator(".audit-anchor-bad").innerText()));
  await ad.click("#audit-anchor-toggle");
  // a second admin with a real password and authenticator (demo sign-ins skip the step-up)
  const made = (await api("POST", "/v1/admin/users", { name: "Asha Okoth", role: "admin" }, await dev("u_admin"))).j;
  const sx = await (await browser.newContext({ viewport: { width: 1360, height: 860 } })).newPage(); watch(sx, "stepup-admin");
  await sign(sx, made.user.id, made.temporaryPassword); await sx.waitForSelector("text=Set up your authenticator");
  const akey = (await sx.locator(".keybox").innerText()).replace(/\s/g, "");
  await sx.fill("#code", totp.hotp(akey, totp.stepOf())); await sx.click("button:has-text('Turn on')"); await sx.waitForSelector("text=Save your recovery codes");
  await sx.click("button:has-text('I have saved them')"); await sx.waitForSelector("text=Choose a new password");
  const APW = "Harbour-Lights-Evening-58";
  await sx.fill("input[name=cur]", made.temporaryPassword); await sx.fill("input[name=nw]", APW); await sx.fill("input[name=again]", APW); await sx.click("button:has-text('Save')");
  await sx.waitForSelector(".nav a.on:has-text('Overview')");
  await sx.goto(BASE + "/#/admin"); await sx.waitForSelector(".people");
  await sx.waitForTimeout(8600); // let the 8-second test step-up window lapse
  await sx.click(".person-row[data-user=u_technician] button:has-text('Password')");
  await sx.waitForSelector("#stepup");
  T("a dangerous action after a while asks 'Confirm it's you' instead of failing", (await sx.locator("#stepup:has-text('Confirm it')").count()) === 1 && (await sx.locator(".secret-box").count()) === 0);
  await sx.fill("#stepup-pw", "not-my-password-at-all"); await sx.click("#stepup-go"); await sx.waitForSelector(".stepup-error");
  T("a wrong password is refused in the dialog and does not sign the admin out", (await sx.locator("#stepup").count()) === 1 && (await sx.locator("#uid").count()) === 0);
  await sx.fill("#stepup-pw", APW); await sx.click("#stepup-go"); await sx.waitForSelector("#stepup-code");
  T("with two-step sign-in on, the dialog then asks for the authenticator code", true);
  await sx.fill("#stepup-code", totp.hotp(akey, totp.stepOf() + 1)); await sx.click("#stepup-go");
  await sx.waitForSelector(".secret-box"); await sx.waitForSelector("#stepup", { state: "detached" });
  T("after confirming, the action goes through by itself", (await sx.locator(".secret-box:has-text('u_technician')").count()) === 1);
  // People: an admin signs someone out everywhere
  await sx.goto(BASE + "/#/admin"); await sx.reload(); await sx.waitForSelector(".people");
  sx.once("dialog", (d) => d.accept());
  await sx.click(".person-row[data-user=u_housekeeping] .signout-person"); await sx.waitForSelector("text=signed out everywhere");
  await hk.reload(); await hk.waitForSelector("#uid");
  T("signing a person out from People sends their open page back to sign-in", (await hk.locator("#uid").count()) === 1);
  // My account: sign out all my devices
  await fd.goto(BASE + "/#/settings"); await fd.waitForSelector("#signout-all");
  T("My account offers phone alerts and a language choice", (await fd.locator(".push-alerts").count()) === 1 && (await fd.locator(".lang-choice button").count()) === 2);
  const manifest = await fd.evaluate(async () => (await fetch(document.querySelector("link[rel=manifest]").href)).json());
  T("the portal can be installed as an app", manifest.start_url === "/" && manifest.display === "standalone");
  fd.once("dialog", (d) => d.accept());
  await fd.click("#signout-all"); await fd.waitForSelector("#uid");
  T("'Sign out all my devices' ends this sign-in too", (await fd.evaluate(() => sessionStorage.getItem("maiki.token"))) === null);

  const still = await (await browser.newContext({ reducedMotion: "reduce" })).newPage(); watch(still, "reduced-motion");
  await still.goto(BASE + "/"); await still.waitForSelector(".surface-layer svg");
  T("with 'reduce motion' the water stands still", await still.evaluate(() => getComputedStyle(document.querySelector(".surface-layer svg")).animationName === "none" && getComputedStyle(document.querySelector(".uw-caustics")).animationName === "none"));

  // ---------- static hosting is locked down
  const hdr = await fetch(BASE + "/").then((r) => r.headers.get("content-security-policy"));
  T("the pages carry a strict content-security policy", /script-src 'self'/.test(hdr) && /frame-ancestors 'none'/.test(hdr) && !/unsafe-inline/.test(hdr));
  T("path traversal is refused", (await fetch(BASE + "/../server.js")).status === 404 && (await fetch(BASE + "/%2e%2e/server.js")).status === 404 && (await fetch(BASE + "/js/../../db/schema.sqlite.sql")).status === 404);
  T("database and source files are not served", (await fetch(BASE + "/server.js")).status === 404 && (await fetch(BASE + "/package.json")).status === 404);
  // ---------- a deployment with TV & media and CCTV paused (MAIKI_MODULES_OFF): the portal simply has no such pages
  const OFF = "http://localhost:4801";
  const offSrv = spawn("node", ["--no-warnings", "server.js"], { env: { ...ENV, ...TD.fresh("test_ui_off"), PORT: "4801", MAIKI_MODULES_OFF: "media,vision" }, cwd: ROOT, stdio: "ignore" });
  await TD.waitReady(4801, 30000);
  const off = await (await browser.newContext({ viewport: { width: 1360, height: 860 } })).newPage(); watch(off, "modules-off");
  await off.goto(OFF + "/"); await off.getByText("Platform Admin").first().click(); await off.waitForSelector("#view .rise", { timeout: 20000 });
  await off.goto(OFF + "/#/overview"); await off.waitForSelector("#view .rise", { timeout: 20000 }); await off.waitForSelector(".nav a:has-text('Rooms')", { state: "attached" }); await off.waitForTimeout(2500);
  T("with media and vision paused, the nav has no Media or Vision", (await off.locator(".nav a:has-text('Media')").count()) === 0 && (await off.locator(".nav a:has-text('Vision')").count()) === 0 && (await off.locator(".nav a:has-text('Rooms')").count()) === 1);
  T("...and the Overview shows no TV or camera glance", (await off.locator(".media-glance, .vision-glance").count()) === 0 && (await off.locator(".nav a:has-text('Energy')").count()) === 1);
  await off.goto(OFF + "/#/media"); await off.waitForTimeout(800);
  T("...and opening #/media explains it is not available instead of failing", (await off.locator(".media-billboard").count()) === 0);
  T("...and the TV player page is not served", (await fetch(OFF + "/tv")).status === 404 && (await fetch(OFF + "/tv.html")).status === 404);
  offSrv.kill("SIGKILL");
  T("no script errors or security-policy violations in any page", problems.length === 0, problems.slice(0, 3).join(" | "));

  await browser.close(); srv.kill("SIGKILL");
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_ui"); TD.cleanup("test_ui_off"); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
