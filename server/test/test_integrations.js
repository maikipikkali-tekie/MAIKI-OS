// Integrations: other apps, both ways.
//   In:  weather, exchange rates, booking-channel calendars (double bookings with Maiki stays raised at once) and any
//        app's JSON, fetched through the outward guard (public addresses only, no redirects, size limit); addresses
//        and tokens sealed and never shown again; repeated failures alert the property and are audited.
//   Out: API keys (shown once, hashed, read-only scopes, one property, no personal details, rate limited, revocable,
//        refusals audited) and the bookings calendar feed; webhooks (signed Maiki format, team chat formats only to the
//        chat services' own addresses, queued, retried, paused after repeated failures).
// Stand-in apps run on 127.0.0.1:4528; the server runs with MAIKI_INTEGRATIONS_ALLOW_PRIVATE=1 so it may call them.
// Usage: node --no-warnings test/test_integrations.js
const http = require("http");
const crypto = require("crypto");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4527, APPS = 4528;
const ENV = { ...process.env, ...TD.fresh("test_integrations"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_MFA_ROLES: "nobody",
  MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000", MAIKI_PAYMENT_SIMULATOR: "0", MAIKI_VISION_DEMO: "0", MAIKI_PUSH: "off",
  MAIKI_INTEGRATIONS_ALLOW_PRIVATE: "1", MAIKI_INTEGRATIONS_INTERVAL_MS: "3600000", MAIKI_WEBHOOK_INTERVAL_MS: "300", MAIKI_WEBHOOK_PAUSE_AFTER: "3",
  MAIKI_WEATHER_URL: `http://127.0.0.1:${APPS}/weather`, MAIKI_FX_URL: `http://127.0.0.1:${APPS}/fx` };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const raw = (method, p, body, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: PORT, path: p, method, headers: { "content-type": "application/json", ...headers } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j, text: b, h: res.headers }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const call = (method, p, body, token, headers = {}) => raw(method, p, body, { ...(token ? { authorization: "Bearer " + token } : {}), ...headers });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const ics = (d) => d.replace(/-/g, "");

// ------------------------------------------------------------------ the stand-in apps
let calendar = "";
const received = [];
const apps = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/weather") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ current: { time: "2027-01-05T10:00", temperature_2m: 24.5, relative_humidity_2m: 60, precipitation: 0, weather_code: 2, wind_speed_10m: 11 },
        daily: { time: [day(0), day(1), day(2)], temperature_2m_max: [27, 26, 25], temperature_2m_min: [15, 14, 14], precipitation_sum: [0, 3.2, 0], weather_code: [2, 63, 0], sunshine_duration: [32400, 18000, 36000], shortwave_radiation_sum: [22.1, 15.3, 24.0] } }));
    }
    if (u.pathname === "/fx/KES") return res.end(JSON.stringify({ result: "success", time_last_update_utc: "Tue, 05 Jan 2027 00:00:01 +0000", rates: { KES: 1, USD: 0.00775, EUR: 0.0071 } }));
    if (u.pathname === "/cal.ics") { res.setHeader("content-type", "text/calendar"); return res.end(calendar); }
    if (u.pathname === "/app.json") {
      if (req.headers.authorization !== "Bearer tok-SECRET-123") { res.statusCode = 401; return res.end("{}"); }
      return res.end(JSON.stringify({ data: { price: 42, name: "Lake view", nested: { list: [{ v: "first" }] } } }));
    }
    if (u.pathname === "/redirect") { res.statusCode = 302; res.setHeader("location", "http://169.254.169.254/latest/meta-data"); return res.end(); }
    if (u.pathname === "/big") return res.end(Buffer.alloc(3 * 1024 * 1024, 65));
    if (u.pathname.startsWith("/hook")) {
      received.push({ path: u.pathname, headers: req.headers, body: b });
      res.statusCode = u.pathname === "/hook500" ? 500 : u.pathname === "/hook400" ? 400 : 200;
      return res.end("ok");
    }
    res.statusCode = 404; res.end();
  });
});
const CAL = (events) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Stand-in channel//EN",
  ...events.flatMap((e) => ["BEGIN:VEVENT", `UID:${e.uid}`, `DTSTART;VALUE=DATE:${ics(e.from)}`, `DTEND;VALUE=DATE:${ics(e.to)}`, `SUMMARY:${e.summary}`, ...(e.cancelled ? ["STATUS:CANCELLED"] : []), "END:VEVENT"]),
  "END:VCALENDAR"].join("\r\n");

(async () => {
  await new Promise((r) => apps.listen(APPS, "127.0.0.1", r));
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const admin = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk");
  const P = "prop_kilimani", K = `/v1/properties/${P}`;
  const audit = async (a) => (await call("GET", `/v1/audit-log?action=${a}&limit=100`, null, admin)).j.entries || [];
  const overview = async (t = admin) => call("GET", `${K}/integrations`, null, t);

  // ================= who may do what
  let r = await overview(front);
  T("front desk cannot see connected apps (403)", r.s === 403);
  r = await overview(mgr);
  T("a manager can see them", r.s === 200 && Array.isArray(r.j.integrations) && r.j.canManage === false);
  T("...the catalogue covers outside data, calendars and chat, accounting, booking channels and any other app",
    ["Outside data", "Calendar and team chat", "Accounting", "Booking channels", "Any other app"].every((c) => (r.j.catalogue || []).some((x) => x.category === c)));
  T("...but not the API keys or webhooks", Array.isArray(r.j.apiKeys) && r.j.apiKeys.length === 0 && r.j.webhooks.length === 0);
  r = await call("POST", `${K}/integrations`, { kind: "weather", name: "Weather", config: { latitude: -1.29, longitude: 36.78 } }, mgr);
  T("a manager cannot connect apps by default (403)", r.s === 403);

  // ================= outside data: weather and exchange rates
  r = await call("POST", `${K}/integrations`, { kind: "weather", name: "Kilimani weather", config: { latitude: 100, longitude: 36.78 } }, admin);
  T("a latitude out of range is refused", r.s === 400 && /latitude/.test(r.j.detail));
  r = await call("POST", `${K}/integrations`, { kind: "teleport", name: "x" }, admin);
  T("an unknown kind is refused", r.s === 400);
  r = await call("POST", `${K}/integrations`, { kind: "weather", name: "Kilimani weather", config: { latitude: -1.29, longitude: 36.78, place: "Kilimani" } }, admin);
  const weather = r.j.integration;
  T("weather connects and fetches at once", r.s === 201 && r.j.firstRun.ok && weather.status === "ok", JSON.stringify(r.j).slice(0, 300));
  T("...now, and three days with sunshine for the solar forecast", weather.latest.current.temperatureC === 24.5 && weather.latest.current.words === "Partly cloudy" && weather.latest.days.length === 3 && weather.latest.days[0].sunHours === 9 && weather.latest.days[1].rainMm === 3.2);
  r = await call("POST", `${K}/integrations`, { kind: "fx", name: "Rates", config: { base: "KES", symbols: ["USD", "EUR", "JPY"] } }, admin);
  T("exchange rates connect, keeping only the chosen currencies found", r.s === 201 && r.j.integration.latest.rates.USD.base1 === 129.0323 && !r.j.integration.latest.rates.JPY && r.j.integration.lastNote.includes("1 USD = 129.0323 KES"), JSON.stringify(r.j.integration && r.j.integration.latest));
  r = await call("POST", `${K}/integrations`, { kind: "fx", name: "Rates", config: { base: "shilling", symbols: ["USD"] } }, admin);
  T("a currency that is not a three-letter code is refused", r.s === 400);

  // ================= booking channels: an Airbnb calendar for room 109, and a double booking
  r = await call("POST", `${K}/rooms/109/action`, { action: "book", arrivalAt: day(5) + "T12:00:00Z", departureAt: day(8) + "T09:00:00Z", resident: "Wanjiku Secretname" }, front);
  T("a Maiki stay is booked in room 109", r.s === 200, JSON.stringify(r.j).slice(0, 200));
  calendar = CAL([
    { uid: "air-1@airbnb", from: day(6), to: day(9), summary: "Amani Privatename (HMABCDEF)" },   // overlaps the Maiki stay
    { uid: "air-2@airbnb", from: day(20), to: day(23), summary: "Reserved" },
    { uid: "air-3@airbnb", from: day(30), to: day(32), summary: "Airbnb (Not available)" },
    { uid: "air-4@airbnb", from: day(40), to: day(41), summary: "Reserved", cancelled: true },
    { uid: "air-old@airbnb", from: day(-20), to: day(-18), summary: "Reserved" },
  ]);
  const CALURL = `http://127.0.0.1:${APPS}/cal.ics?s=channel-secret-777`;
  r = await call("POST", `${K}/integrations`, { kind: "ical", name: "Airbnb room 109", config: { channel: "airbnb", roomNumber: "999" }, url: CALURL }, admin);
  T("a calendar for a room that does not exist is refused", r.s === 400 && /room 999/.test(r.j.detail));
  r = await call("POST", `${K}/integrations`, { kind: "ical", name: "Airbnb room 109", config: { channel: "airbnb", roomNumber: "109" }, url: "ftp://example.com/cal.ics" }, admin);
  T("an address that is not https is refused", r.s === 400);
  r = await call("POST", `${K}/integrations`, { kind: "ical", name: "Airbnb room 109", config: { channel: "airbnb", roomNumber: "109" }, url: "https://user:pass@example.com/cal.ics" }, admin);
  T("a password inside the address is refused", r.s === 400 && /own box/.test(r.j.detail));
  // a webhook that hears about double bookings, set up before the calendar comes in
  r = await call("POST", `${K}/webhooks`, { name: "Ops system", format: "maiki", url: `http://127.0.0.1:${APPS}/hook`, events: ["booking.clash", "ticket.created", "guest.checked_in", "integration.failed"] }, admin);
  const hook = r.j.webhook, hookSecret = r.j.secret;
  T("a signed webhook is set up and its secret shown once", r.s === 201 && /^whsec_/.test(hookSecret || "") && hook.signed && hook.host === `127.0.0.1:${APPS}`);
  r = await call("POST", `${K}/integrations`, { kind: "ical", name: "Airbnb room 109", config: { channel: "airbnb", roomNumber: "109" }, url: CALURL }, admin);
  const cal = r.j.integration;
  T("the channel calendar connects: upcoming bookings in, past and cancelled ones left out", r.s === 201 && r.j.firstRun.ok && r.j.firstRun.items === 3, JSON.stringify(r.j.firstRun));
  T("...and the double booking with the Maiki stay is found", /1 clash/.test(r.j.firstRun.note));
  let ov = await overview();
  const mine = ov.j.channelBookings.filter((b) => b.integrationId === cal.id);
  T("its bookings show by room, as reserved or blocked", mine.length === 3 && mine.every((b) => b.roomNumber === "109") && mine.filter((b) => b.summary === "blocked").length === 1);
  T("...without the guest names the channel put in the calendar", !JSON.stringify(ov.j).includes("Privatename"));
  T("the calendar address is never sent back", !JSON.stringify(ov.j).includes("channel-secret-777") && ov.j.integrations.find((i) => i.id === cal.id).hasSecret === true);
  const mgrInbox = JSON.stringify((await call("GET", "/v1/me/inbox", null, mgr)).j);
  T("the manager is told about the double booking", mgrInbox.includes(`Double booking: room 109, ${day(6)} to ${day(9)}`));
  T("...and it is audited", (await audit("integration.booking_clash")).some((e) => e.details.integrationId === cal.id && e.details.startsOn === day(6)));
  r = await call("POST", `/v1/integrations/${cal.id}/run`, {}, admin);
  T("running it again does not raise the same clash twice", r.s === 200 && r.j.run.ok && (await audit("integration.booking_clash")).length === 1);
  calendar = CAL([{ uid: "air-2@airbnb", from: day(20), to: day(23), summary: "Reserved" }]);
  r = await call("POST", `/v1/integrations/${cal.id}/run`, {}, admin);
  ov = await overview();
  T("a booking cancelled on the channel disappears on the next run", r.j.run.items === 1 && ov.j.channelBookings.filter((b) => b.integrationId === cal.id).length === 1);
  calendar = "<html>not a calendar</html>";
  r = await call("POST", `/v1/integrations/${cal.id}/run`, {}, admin);
  T("an address that gives no calendar is an error, kept for the portal", r.j.run.ok === false && r.j.integration.status === "error" && /calendar/.test(r.j.integration.lastError));
  r = await call("GET", `/v1/integrations/${cal.id}/runs`, null, mgr);
  T("each run is recorded (manager can read them)", r.s === 200 && r.j.runs.length === 4 && r.j.runs[0].ok === false && r.j.runs.some((x) => x.via === "test"));

  // ================= any other app: a JSON address with a token
  const JURL = `http://127.0.0.1:${APPS}/app.json`;
  r = await call("POST", `${K}/integrations`, { kind: "json", name: "Partner app", config: { fields: [{ label: "Price", path: "data.price" }, { label: "First", path: "data.nested.list.0.v" }, { label: "Missing", path: "data.nope" }] }, url: JURL, token: "tok-SECRET-123" }, admin);
  const japp = r.j.integration;
  T("any app's JSON: the chosen fields are kept", r.s === 201 && japp.latest.values.Price === 42 && japp.latest.values.First === "first" && japp.latest.values.Missing === null, JSON.stringify(r.j).slice(0, 300));
  T("...and its token is never sent back", !JSON.stringify((await overview()).j).includes("tok-SECRET-123"));
  r = await call("POST", `${K}/integrations`, { kind: "json", name: "Bad path", config: { fields: [{ label: "x", path: "__proto__..a" }] }, url: JURL }, admin);
  T("a field path that is not a plain path is refused", r.s === 400);
  r = await call("POST", `/v1/integrations/${japp.id}`, { url: JURL, token: "wrong-token" }, admin);
  T("the address and token can be changed", r.s === 200);
  for (let i = 0; i < 3; i++) r = await call("POST", `/v1/integrations/${japp.id}/run`, {}, admin);
  T("a wrong token shows as the app's answer", r.j.run.ok === false && /401/.test(r.j.integration.lastError) && r.j.integration.fails === 3);
  T("after three failures the managers are told", JSON.stringify((await call("GET", "/v1/me/inbox", null, mgr)).j).includes("Partner app has stopped updating"));
  T("...it is audited", (await audit("integration.failed")).some((e) => e.details.integrationId === japp.id));
  r = await call("POST", `/v1/integrations/${japp.id}`, { enabled: false }, admin);
  T("it can be switched off", r.s === 200 && r.j.integration.enabled === false);
  const ch = (await audit("integration.changed")).find((e) => e.details.integrationId === japp.id);
  T("changes are audited without the token or address", !!ch && !JSON.stringify(ch).includes("wrong-token") && !JSON.stringify(ch).includes("app.json"));

  // ================= the outward guard
  r = await call("POST", `${K}/integrations`, { kind: "json", name: "Redirector", config: { fields: [{ label: "x", path: "a" }] }, url: `http://127.0.0.1:${APPS}/redirect` }, admin);
  T("a redirect is not followed (it could lead to a private address)", r.s === 201 && r.j.firstRun.ok === false && /redirect/.test(r.j.integration.lastError));
  r = await call("POST", `${K}/integrations`, { kind: "json", name: "Huge", config: { fields: [{ label: "x", path: "a" }] }, url: `http://127.0.0.1:${APPS}/big` }, admin);
  T("an answer over 2 MB is cut off", r.j.firstRun.ok === false && /larger than/.test(r.j.integration.lastError));
  const guard = require("../lib/outbound");
  T("public addresses pass the guard", ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"].every(guard.isPublic));
  T("private, loopback, cloud metadata, carrier NAT and IPv6 local addresses do not",
    ["127.0.0.1", "10.0.0.5", "172.20.1.1", "192.168.1.10", "169.254.169.254", "100.100.1.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1"].every((a) => !guard.isPublic(a)));
  const guarded = spawn("node", ["-e", `require("./lib/outbound").resolve(process.argv[1]).then(()=>console.log("ALLOWED"),(e)=>console.log("REFUSED "+e.message))`, "http://127.0.0.1:4000/v1/health"],
    { cwd: ROOT, env: { ...process.env, MAIKI_INTEGRATIONS_ALLOW_PRIVATE: "", NODE_ENV: "" } });
  let gout = ""; guarded.stdout.on("data", (c) => (gout += c)); await new Promise((res) => guarded.on("exit", res));
  T("without the test switch, this machine's own address is refused", /^REFUSED .*public internet/.test(gout.trim()), gout.trim());
  const meta = spawn("node", ["-e", `require("./lib/outbound").resolve(process.argv[1]).then(()=>console.log("ALLOWED"),(e)=>console.log("REFUSED "+e.message))`, "http://169.254.169.254/latest/meta-data"],
    { cwd: ROOT, env: { ...process.env, MAIKI_INTEGRATIONS_ALLOW_PRIVATE: "", NODE_ENV: "production" } });
  let mout = ""; meta.stdout.on("data", (c) => (mout += c)); await new Promise((res) => meta.on("exit", res));
  T("...and on a real server plain http is refused before anything else", /^REFUSED .*https/.test(mout.trim()), mout.trim());

  // ================= webhooks: signed deliveries of what happened
  received.length = 0;
  r = await call("POST", `${K}/tickets`, { title: "Leak in 109, guest Wanjiku upset", description: "private words", category: "power", roomNumber: "109" }, front);
  T("a ticket is raised", r.s === 201);
  for (let i = 0; i < 30 && !received.some((x) => x.headers["x-maiki-event"] === "ticket.created"); i++) await sleep(200);
  const del = received.find((x) => x.headers["x-maiki-event"] === "ticket.created");
  T("the webhook hears about it within moments", !!del);
  if (del) {
    const ts = del.headers["x-maiki-timestamp"];
    const want = "v1=" + crypto.createHmac("sha256", hookSecret).update(`${ts}.${del.body}`).digest("hex");
    T("...signed with its secret over the time and body", del.headers["x-maiki-signature"] === want && Math.abs(Date.now() / 1000 - Number(ts)) < 60);
    const p = JSON.parse(del.body);
    T("...with the event, property, ticket number and room", p.event === "ticket.created" && p.propertyId === P && /^\w/.test(p.data.number || "") && !!p.data.ticketId);
    T("...and never what anyone wrote or a guest's name", !/Wanjiku|private words|Leak/.test(del.body));
  }
  T("the clash from earlier was delivered too", received.length >= 1 && (await call("GET", `/v1/integrations/webhooks/${hook.id}/deliveries`, null, admin)).j.deliveries.some((d) => d.event === "booking.clash" && d.state === "sent"));
  r = await call("POST", `${K}/webhooks`, { name: "Slack ops", format: "slack", url: "https://evil.example.com/services/x", events: ["ticket.created"] }, admin);
  T("a Slack webhook must point at hooks.slack.com", r.s === 400 && /hooks\.slack\.com/.test(r.j.detail));
  r = await call("POST", `${K}/webhooks`, { name: "Teams", format: "teams", url: "https://attacker.example.net/webhook", events: ["*"] }, admin);
  T("...a Teams webhook at a Microsoft address", r.s === 400);
  r = await call("POST", `${K}/webhooks`, { name: "Ops chat", format: "slack", url: `http://127.0.0.1:${APPS}/hook-slack`, events: ["ticket.created"] }, admin);
  const slack = r.j.webhook;
  T("a team-chat webhook has no signing secret", r.s === 201 && r.j.secret === null && slack.signed === false);
  received.length = 0;
  r = await call("POST", `/v1/integrations/webhooks/${slack.id}/test`, {}, admin);
  const sl = received.find((x) => x.path === "/hook-slack");
  T("a test message reaches the channel as readable text", r.s === 200 && r.j.result.ok && !!sl && JSON.parse(sl.body).text.startsWith("Maiki: Test message from Maiki OS at "), sl && sl.body);
  r = await call("POST", `${K}/webhooks`, { name: "Bad events", url: `http://127.0.0.1:${APPS}/hook`, events: ["everything"] }, admin);
  T("unknown events are refused", r.s === 400);
  r = await call("POST", `${K}/webhooks`, { name: "Down app", url: `http://127.0.0.1:${APPS}/hook500`, events: ["ticket.created"] }, admin);
  const down = r.j.webhook;
  for (let i = 0; i < 3; i++) r = await call("POST", `/v1/integrations/webhooks/${down.id}/test`, {}, admin);
  T("failures are recorded", r.j.result.ok === false && r.j.result.status === 500);
  T("...and a webhook that keeps failing is paused with the reason", r.j.webhook.enabled === false && /paused after 3 failed/.test(r.j.webhook.pausedReason));
  T("...which is audited and told", (await audit("webhook.paused")).some((e) => e.details.webhookId === down.id) && JSON.stringify((await call("GET", "/v1/me/inbox", null, mgr)).j).includes('Webhook \\"Down app\\" was paused')); // quotes are escaped in JSON
  r = await call("POST", `/v1/integrations/webhooks/${down.id}`, { enabled: true }, admin);
  T("switching it back on clears the count", r.s === 200 && r.j.webhook.enabled && r.j.webhook.fails === 0 && r.j.webhook.pausedReason === "");
  r = await call("POST", `${K}/webhooks`, { name: "Rejecting app", url: `http://127.0.0.1:${APPS}/hook400`, events: ["*"] }, admin);
  const rej = r.j.webhook;
  await call("POST", `/v1/integrations/webhooks/${rej.id}/test`, {}, admin);
  const dl = (await call("GET", `/v1/integrations/webhooks/${rej.id}/deliveries`, null, admin)).j.deliveries;
  T("an app that rejects the message (400) is not retried", dl.length === 1 && dl[0].state === "failed" && dl[0].status === 400);
  r = await call("POST", `/v1/integrations/webhooks/${rej.id}/remove`, {}, admin);
  T("a webhook can be removed", r.s === 200 && !(await overview()).j.webhooks.some((w) => w.id === rej.id));

  // ================= API keys: other apps read from Maiki
  r = await call("POST", `${K}/api-keys`, { name: "Accounting (Zapier)", scopes: ["rooms.read", "bookings.read", "calendar.read", "tickets.read"] }, admin);
  const key = r.j.key, keyRow = r.j.apiKey;
  T("an API key is made and shown once", r.s === 201 && /^mk_[A-Za-z0-9_-]{40}$/.test(key || "") && keyRow.prefix === key.slice(0, 10));
  ov = await overview();
  T("...the list shows only its first characters", ov.j.apiKeys.some((k) => k.id === keyRow.id) && !JSON.stringify(ov.j).includes(key));
  r = await call("POST", `${K}/api-keys`, { name: "x", scopes: ["rooms.write"] }, admin);
  T("there are no writing scopes", r.s === 400);
  const withKey = (p, k = key, h = {}) => raw("GET", p, null, { authorization: "Bearer " + k, ...h });
  r = await withKey("/v1/open/rooms");
  T("the key reads the property's rooms", r.s === 200 && r.j.propertyId === P && r.j.rooms.some((x) => x.number === "109") && r.j.rooms.every((x) => Object.keys(x).sort().join() === "floor,id,number,status"));
  r = await withKey("/v1/open/occupancy");
  T("...and occupancy", r.s === 200 && r.j.rooms > 0 && typeof r.j.occupiedPercent === "number");
  r = await withKey(`/v1/open/bookings?from=${day(0)}&to=${day(60)}`);
  T("...bookings, from Maiki and the channels", r.s === 200 && r.j.bookings.some((b) => b.roomNumber === "109" && b.arrivalAt.startsWith(day(5))) && r.j.channelBookings.some((b) => b.source === "Airbnb room 109"));
  T("...never with a guest's name", !/Wanjiku|Secretname|resident/i.test(r.text));
  r = await withKey("/v1/open/tickets");
  T("...tickets by number and state, not what was written", r.s === 200 && r.j.tickets.length > 0 && !/Leak|private words|Wanjiku/.test(r.text));
  r = await withKey("/v1/open/invoices");
  T("a key without the invoices scope cannot read invoices (403)", r.s === 403);
  r = await raw("GET", `/v1/open/calendar.ics?key=${key}`);
  T("the calendar feed works as a link (for Google Calendar and Outlook)", r.s === 200 && /text\/calendar/.test(r.h["content-type"]) && r.text.includes("BEGIN:VEVENT") && r.text.includes(`DTSTART;VALUE=DATE:${ics(day(5))}`) && r.text.includes("SUMMARY:Room 109: booked"));
  T("...with no guest names", !/Wanjiku|Secretname/.test(r.text));
  r = await raw("GET", `/v1/open/calendar.ics?key=${key}&room=109`);
  T("a one-room feed says only Not available, for booking channels to import", r.text.includes("SUMMARY:Not available") && !r.text.includes("Room 109: booked"));
  T("a key in the address is only accepted for the calendar", (await raw("GET", `/v1/open/rooms?key=${key}`)).s === 401);
  T("a staff sign-in token is not an API key", (await call("GET", "/v1/open/rooms", null, admin)).s === 401);
  r = await raw("GET", "/v1/open/rooms", null, { authorization: "Bearer mk_" + "A".repeat(40), "x-forwarded-for": "203.0.113.50" });
  T("a wrong key is refused (401)", r.s === 401);
  T("...and audited", (await audit("api.key_refused")).some((e) => e.ip === "203.0.113.50"));
  let last;
  for (let i = 0; i < 21; i++) last = await raw("GET", "/v1/open/rooms", null, { authorization: "Bearer mk_" + crypto.randomBytes(30).toString("base64url"), "x-forwarded-for": "203.0.113.51" });
  T("guessing keys is stopped after 20 wrong ones (429)", last.s === 429);
  T("...while a real key from elsewhere still works", (await withKey("/v1/open/rooms", key, { "x-forwarded-for": "203.0.113.52" })).s === 200);
  ov = await overview();
  const used = ov.j.apiKeys.find((k) => k.id === keyRow.id);
  T("the list shows when and from where the key was last used", used.uses >= 5 && !!used.lastUsedAt && !!used.lastIp);

  // another property's key sees only that property
  r = await call("POST", "/v1/properties", { name: "Lakeside Test", kind: "hotel", city: "Naivasha", links: ["starlink"], starter: { floors: 1, roomsPerFloor: 2, roomType: "Lake Room", nightlyRateKes: 9000 } }, admin);
  const B = r.j.property && r.j.property.id;
  r = await call("POST", `/v1/properties/${B}/api-keys`, { name: "B dashboard", scopes: ["rooms.read", "bookings.read"] }, admin);
  const bKey = r.j.key;
  r = await withKey("/v1/open/rooms", bKey);
  T("another property's key sees only its own rooms", r.s === 200 && r.j.propertyId === B && r.j.rooms.length === 2 && !r.j.rooms.some((x) => x.number === "109"));
  r = await withKey(`/v1/open/bookings?from=${day(0)}&to=${day(60)}`, bKey);
  T("...and none of the first property's bookings", r.s === 200 && r.j.bookings.length === 0 && r.j.channelBookings.length === 0);
  const bAdminId = (await call("POST", "/v1/admin/users", { name: "Lakeside Admin", role: "admin", propertyId: B }, admin)).j.user.id;
  const bAdmin = await tok(bAdminId);
  T("the other property's admin can run their own", (await call("GET", `/v1/properties/${B}/integrations`, null, bAdmin)).s === 200);
  T("...but cannot reach this property's integrations, keys or webhooks (404)", (await call("POST", `/v1/integrations/${weather.id}/run`, {}, bAdmin)).s === 404
    && (await call("POST", `/v1/integrations/api-keys/${keyRow.id}/revoke`, {}, bAdmin)).s === 404 && (await call("GET", `/v1/integrations/webhooks/${hook.id}/deliveries`, null, bAdmin)).s === 404
    && (await call("GET", `${K}/integrations`, null, bAdmin)).s === 404);

  r = await call("POST", `/v1/integrations/api-keys/${keyRow.id}/revoke`, {}, admin);
  T("a key can be revoked", r.s === 200 && !!r.j.apiKey.revokedAt);
  T("...and stops working at once", (await withKey("/v1/open/rooms", key, { "x-forwarded-for": "203.0.113.53" })).s === 401);
  T("making and revoking keys is audited, without the key", (await audit("apikey.")).length >= 3 && !JSON.stringify(await audit("apikey.")).includes(key));

  // ================= removing
  r = await call("POST", `/v1/integrations/${cal.id}/remove`, {}, admin);
  ov = await overview();
  T("removing a calendar removes its bookings too", r.s === 200 && !ov.j.integrations.some((i) => i.id === cal.id) && !ov.j.channelBookings.some((b) => b.integrationId === cal.id));
  T("connecting and removing are audited", (await audit("integration.added")).length >= 5 && (await audit("integration.removed")).some((e) => e.details.integrationId === cal.id));

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL"); apps.close();
  await sleep(300);
  TD.cleanup("test_integrations");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
