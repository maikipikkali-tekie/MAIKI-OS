// Maiki Vision: watching the cameras is allowed only to the right roles and every look is logged; events can be seen,
// acknowledged and turned into tickets; real IP cameras are fetched by the server (Basic and Digest sign-in) and only on
// the property's own network; their addresses and passwords never come back out; a camera that goes dark becomes an
// event, a ticket after a while, and several going dark together raise a security alert. Nothing crosses properties.
// A tiny camera on this machine stands in for a real one (loopback is allowed for this test only).
// Usage: node --no-warnings test/test_vision.js
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4450, CAM_PORT = 4451;
const DBENV = TD.fresh("test_vision");
const ENV = { ...process.env, ...DBENV, PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  MAIKI_MEDIA_DEMO: "0", MAIKI_VISION_SIM_OUTAGES: "0", MAIKI_VISION_BACKFILL_HOURS: "6", MAIKI_VISION_INTERVAL_MS: "1000", MAIKI_CAMERA_ALLOW_LOOPBACK: "1", MAIKI_PUSH: "off", MAIKI_PAYMENT_SIMULATOR: "0" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { const b = Buffer.concat(ch); let j = {}; try { j = JSON.parse(b.toString() || "{}"); } catch {} resolve({ s: res.statusCode, j, b, h: res.headers }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const K = "/v1/properties/prop_kilimani";

// ---- a pretend IP camera: /basic.jpg (Basic), /digest.jpg (Digest), /open.jpg, /page (HTML), /moved (redirect), /huge
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(2000), Buffer.from([0xff, 0xd9])]);
const USER = "viewer", PASS = "s3cret-Cam!";
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");
let hits = 0;
function cameraServer() {
  return http.createServer((req, res) => {
    hits++;
    const a = String(req.headers.authorization || "");
    const jpeg = () => { res.writeHead(200, { "content-type": "image/jpeg" }); res.end(JPEG); };
    if (req.url === "/open.jpg") return jpeg();
    if (req.url === "/page") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>login</html>"); }
    if (req.url === "/moved") { res.writeHead(302, { location: "http://169.254.169.254/" }); return res.end(); }
    if (req.url === "/huge") { res.writeHead(200, { "content-type": "image/jpeg" }); return res.end(Buffer.concat([JPEG, Buffer.alloc(9 * 1024 * 1024)])); }
    if (req.url === "/basic.jpg") {
      if (a === "Basic " + Buffer.from(`${USER}:${PASS}`).toString("base64")) return jpeg();
      res.writeHead(401, { "www-authenticate": 'Basic realm="cam"' }); return res.end();
    }
    if (req.url === "/digest.jpg") {
      const f = {}; a.replace(/(\w+)=("([^"]*)"|([^,\s]*))/g, (_, k, _v, q, b) => { f[k] = q ?? b; return ""; });
      if (/^Digest /.test(a) && f.username === USER && f.nonce === "n0nce") {
        const want = md5(`${md5(`${USER}:cam:${PASS}`)}:${f.nonce}:${f.nc}:${f.cnonce}:${f.qop}:${md5(`GET:${f.uri}`)}`);
        if (f.response === want) return jpeg();
      }
      res.writeHead(401, { "www-authenticate": 'Digest realm="cam", qop="auth", nonce="n0nce", opaque="op"' }); return res.end();
    }
    res.writeHead(404); res.end();
  });
}
let srv, cam = cameraServer();
const camUrl = (p) => `http://127.0.0.1:${CAM_PORT}${p}`;

(async () => {
  // ================= the address check, without the test's loopback allowance
  const unitDb = path.join(ROOT, "test_vision-unit.db");
  const u = spawnSync("node", ["--no-warnings", "-e", `
    const V = require("./lib/vision");
    const out = { lo: V.isPrivate("127.0.0.1"), lo6: V.isPrivate("::1"), lan: V.isPrivate("192.168.1.64"), ten: V.isPrivate("10.2.3.4"), cg: V.isPrivate("100.64.0.9"),
      meta: V.isPrivate("169.254.169.254"), pub: V.isPrivate("8.8.8.8"), ula: V.isPrivate("fd12:3456::1"), ll6: V.isPrivate("fe80::1"), mapped: V.isPrivate("::ffff:8.8.8.8"), zero: V.isPrivate("0.0.0.0") };
    console.log("@@" + JSON.stringify(out)); process.exit(0);`], { cwd: ROOT, env: { ...process.env, SQLITE_PATH: unitDb, DB_DRIVER: "", MAIKI_CAMERA_ALLOW_LOOPBACK: "" } });
  for (const x of [unitDb, unitDb + "-wal", unitDb + "-shm"]) try { fs.unlinkSync(x); } catch { /* not made */ }
  const line = String(u.stdout).split("\n").find((l) => l.startsWith("@@"));
  const ip = line ? JSON.parse(line.slice(2)) : {};
  T("private LAN addresses are cameras' addresses (192.168/16, 10/8, 100.64/10, fc00::/7)", ip.lan && ip.ten && ip.cg && ip.ula, String(u.stderr).slice(0, 300));
  T("the machine itself is refused unless allowed (it is only for tests)", ip.lo === false && ip.lo6 === false);
  T("cloud metadata 169.254.x, public, IPv6 link-local, mapped and 0.0.0.0 are refused", ip.meta === false && ip.pub === false && ip.ll6 === false && ip.mapped === false && ip.zero === false);

  await new Promise((r) => cam.listen(CAM_PORT, "127.0.0.1", r));
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  await sleep(1500); // first tick: six hours of demo events
  const tok = async (u2) => (await call("POST", "/v1/auth/login", { userId: u2 })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), hk = await tok("u_housekeeping"), joel = await tok("u_technician");

  // ================= the overview and who may watch
  let r = await call("GET", `${K}/vision`, null, mgr);
  const ov = r.j;
  T("the manager sees 8 demo cameras, all live", r.s === 200 && ov.cameras.length === 8 && ov.online === 8 && ov.simulated === true, JSON.stringify(r.j).slice(0, 200));
  T("the cameras are numbered in order", ov.cameras.map((c) => c.index).join() === "1,2,3,4,5,6,7,8");
  const seen = ov.last24h || {};
  T("the demo cameras saw people and vehicles in the last hours", seen.motion + seen.person > 0 && seen.vehicle > 0, JSON.stringify(seen));
  T("the manager can see events but not set up cameras", ov.can.events === true && ov.can.setup === false);
  T("front desk cannot watch the cameras", (await call("GET", `${K}/vision`, null, front)).s === 403);
  T("housekeeping cannot", (await call("GET", `${K}/vision`, null, hk)).s === 403);
  T("a technician cannot", [403, 404].includes((await call("GET", `${K}/vision`, null, joel)).s));
  T("no sign-in: 401", (await call("GET", `${K}/vision`)).s === 401);
  T("no secrets in what a browser gets", !/sealed|"password"|s3cret/i.test(JSON.stringify(ov)));

  // ================= live pictures and the viewing log
  const c1 = ov.cameras[0];
  r = await call("GET", `/v1/vision/cameras/${c1.id}/frame`, null, mgr);
  T("a camera's live picture", r.s === 200 && r.h["content-type"] === "image/svg+xml" && /<svg/.test(r.b.toString()));
  T("...served so nothing in it can run (sandboxed, no scripts)", /sandbox/.test(r.h["content-security-policy"] || "") && /default-src 'none'/.test(r.h["content-security-policy"] || "") && r.h["cache-control"] === "no-store");
  T("...and the picture names its camera and the time", r.b.toString().includes("CAM 01") && r.b.toString().includes(c1.name));
  await call("GET", `/v1/vision/cameras/${c1.id}/frame`, null, mgr);
  await call("GET", `/v1/vision/cameras/${c1.id}/frame`, null, mgr);
  T("front desk cannot pull a picture either", (await call("GET", `/v1/vision/cameras/${c1.id}/frame`, null, front)).s === 403);
  r = await call("GET", `${K}/vision/views`, null, sup);
  const mine = (r.j.views || []).filter((v) => v.userId === "u_manager" && v.cameraId === c1.id);
  T("the viewing log shows who watched which camera, once per stretch of watching", r.s === 200 && mine.length === 1 && mine[0].camera === c1.name);
  T("the manager cannot read the viewing log (it is about them too)", (await call("GET", `${K}/vision/views`, null, mgr)).s === 403);
  r = await call("GET", "/v1/audit-log?action=vision.viewed", null, sup);
  T("watching is in the audit log too", (r.j.entries || []).some((e) => e.action === "vision.viewed"));

  // ================= events
  r = await call("GET", `${K}/vision/events?limit=5`, null, mgr);
  T("events newest first, limited, with 'more'", r.s === 200 && r.j.events.length === 5 && r.j.more === true && r.j.events.every((e, i) => i === 0 || e.at <= r.j.events[i - 1].at));
  r = await call("GET", `${K}/vision/events?kind=vehicle&limit=300`, null, mgr);
  T("filtered by kind", r.j.events.length > 0 && r.j.events.every((e) => e.kind === "vehicle"));
  r = await call("GET", `${K}/vision/events?camera=${c1.id}&limit=300`, null, mgr);
  T("filtered by camera", r.j.events.every((e) => e.cameraId === c1.id));
  T("front desk cannot list events", (await call("GET", `${K}/vision/events`, null, front)).s === 403);
  r = await call("POST", `/v1/vision/cameras/${c1.id}/snapshot`, { note: "Delivery van blocking the gate" }, mgr);
  const snap = r.j.id;
  T("the manager saves a snapshot with a note", r.s === 201 && /^cev_/.test(snap || ""));
  r = await call("GET", `/v1/vision/events/${snap}/frame`, null, mgr);
  T("...and can open its picture later", r.s === 200 && /<svg/.test(r.b.toString()));
  r = await call("GET", `${K}/vision/events?kind=snapshot`, null, mgr);
  const sev = r.j.events.find((e) => e.id === snap);
  T("the snapshot is an event with who took it", sev && sev.byUser === "u_manager" && sev.detail === "Delivery van blocking the gate");
  r = await call("POST", `/v1/vision/events/${snap}/ack`, {}, mgr);
  T("acknowledged", r.s === 200 && (await call("GET", `${K}/vision/events?kind=snapshot`, null, mgr)).j.events.find((e) => e.id === snap).ackBy === "u_manager");
  r = await call("POST", `/v1/vision/events/${snap}/ticket`, {}, mgr);
  const tk = r.j.ticketId;
  T("a ticket is raised from the event", r.s === 201 && tk);
  T("...once (asking again gives the same ticket)", (await call("POST", `/v1/vision/events/${snap}/ticket`, {}, mgr)).j.ticketId === tk);
  T("staff are given the ticket's number, not its internal id", /\d/.test(r.j.ticketNumber || "") && r.j.ticketNumber !== tk);
  {
    const shown = (await call("GET", `${K}/vision/events?kind=snapshot`, null, mgr)).j.events.find((e) => e.id === snap);
    T("the event says who saw it by name, and which ticket by number", shown.ackByName && shown.ackByName !== "u_manager" && shown.ticketNumber === r.j.ticketNumber);
  }
  r = await call("GET", `/v1/tickets/${tk}`, null, mgr);
  const ticket = r.j.ticket || r.j;
  T("it is a CCTV ticket naming the camera", ticket.category === "cctv" && ticket.title.includes(c1.name), JSON.stringify(ticket).slice(0, 160));
  r = await call("POST", `${K}/vision/events/ack-all`, {}, mgr);
  T("'mark all seen' clears what needs checking", r.s === 200 && (await call("GET", `${K}/vision`, null, mgr)).j.needsAttention === 0);

  // ================= real cameras: the test, the SSRF wall, the sign-ins
  const test = (body, t = sup) => call("POST", `${K}/vision/cameras/test`, body, t);
  T("a manager cannot add or test cameras", (await test({ url: camUrl("/open.jpg") }, mgr)).s === 403 && (await call("POST", `${K}/vision/cameras`, { name: "X", zone: "lobby", url: camUrl("/open.jpg") }, mgr)).s === 403);
  r = await test({ url: camUrl("/open.jpg"), auth: "none" });
  T("testing a camera brings a preview", r.j.ok === true && r.j.type === "image/jpeg" && r.j.preview.startsWith("data:image/jpeg;base64,"));
  r = await test({ url: camUrl("/basic.jpg"), auth: "basic", username: USER, password: PASS });
  T("Basic sign-in works", r.j.ok === true && r.j.bytes === JPEG.length);
  r = await test({ url: camUrl("/basic.jpg"), auth: "basic", username: USER, password: "wrong" });
  T("a wrong password is reported, not crashed on", r.j.ok === false && /user name or password/.test(r.j.reason));
  r = await test({ url: camUrl("/digest.jpg"), auth: "digest", username: USER, password: PASS });
  T("Digest sign-in works (as most IP cameras use)", r.j.ok === true, r.j.reason);
  T("an HTML page is not a picture", /JPEG or PNG/.test((await test({ url: camUrl("/page") })).j.reason || ""));
  T("redirects are never followed (they could point anywhere)", /redirect/.test((await test({ url: camUrl("/moved") })).j.reason || ""));
  T("a picture over 8 MB is refused", /too large/.test((await test({ url: camUrl("/huge") })).j.reason || ""));
  T("cloud metadata (169.254.169.254) is refused", /private address|own network/.test((await test({ url: "http://169.254.169.254/latest/meta-data/" })).j.reason || ""));
  T("a public address is refused", /own network/.test((await test({ url: "http://8.8.8.8/snap.jpg" })).j.reason || ""));
  T("a password in the address is refused", /own boxes/.test((await test({ url: `http://${USER}:${PASS}@127.0.0.1:${CAM_PORT}/basic.jpg` })).j.reason || ""));
  T("only http and https", /http/.test((await test({ url: "file:///etc/passwd" })).j.reason || ""));
  T("saving a camera at a refused address: 400", (await call("POST", `${K}/vision/cameras`, { name: "Sneaky", zone: "lobby", url: "http://169.254.169.254/latest" }, sup)).s === 400);
  T("cameras are never placed in guest rooms", (await call("POST", `${K}/vision/cameras`, { name: "Room cam", zone: "guest_room", url: camUrl("/open.jpg") }, sup)).s === 400);

  r = await call("POST", `${K}/vision/cameras`, { name: "Loading bay", zone: "parking", kind: "bullet", url: camUrl("/digest.jpg"), auth: "digest", username: USER, password: PASS, make: "Hikvision", model: "DS-2CD", watchAfterHours: true }, sup);
  const real = r.j.camera;
  T("the admin adds a real camera", r.s === 201 && real && real.index === 9 && real.source === "snapshot" && real.hasPassword === true && real.host === `127.0.0.1:${CAM_PORT}`);
  T("its address path and password are not sent back", !JSON.stringify(r.j).includes("digest.jpg") && !JSON.stringify(r.j).includes(PASS) && !JSON.stringify(r.j).includes(USER));
  r = await call("GET", `/v1/vision/cameras/${real.id}/frame`, null, mgr);
  T("its live picture comes through the server", r.s === 200 && r.h["content-type"] === "image/jpeg" && r.b.equals(JPEG));
  const before = hits;
  await Promise.all([1, 2, 3, 4].map(() => call("GET", `/v1/vision/cameras/${real.id}/frame`, null, mgr)));
  T("many viewers at once: the camera is asked once (shared for a moment)", hits - before <= 2, String(hits - before));
  T("it shows as live", (await call("GET", `${K}/vision`, null, mgr)).j.cameras.find((c) => c.id === real.id).status === "online");
  if (!TD.PG) {
    const { DatabaseSync } = require("node:sqlite");
    const d = new DatabaseSync(DBENV.SQLITE_PATH, { readOnly: true });
    const row = d.prepare("SELECT url_sealed, user_sealed, pass_sealed FROM cameras WHERE id = ?").get(real.id);
    d.close();
    T("in the database the address, user and password are sealed (encrypted)", row && row.url_sealed && !row.url_sealed.includes("127.0.0.1") && !String(row.user_sealed).includes(USER) && !String(row.pass_sealed).includes(PASS));
  }
  r = await call("POST", `/v1/vision/cameras/${real.id}`, { name: "Loading bay gate" }, sup);
  T("renaming keeps the saved password", r.s === 200 && r.j.camera.hasPassword === true && (await call("GET", `/v1/vision/cameras/${real.id}`.replace(/$/, "/frame"), null, mgr)).s === 200);
  r = await test({ cameraId: real.id });
  T("the saved camera can be tested again without typing the password", r.j.ok === true);
  r = await test({ cameraId: real.id, url: `http://localhost:${CAM_PORT}/digest.jpg` });
  T("the saved sign-in is never tried on another address", r.j.ok === false, JSON.stringify(r.j).slice(0, 160));
  r = await call("POST", `/v1/vision/cameras/${real.id}`, { url: `http://localhost:${CAM_PORT}/digest.jpg` }, sup);
  T("moving a camera to a new address needs its password typed again", r.s === 400 && /password/i.test(JSON.stringify(r.j)));
  r = await call("POST", `/v1/vision/cameras/${real.id}`, { url: `http://localhost:${CAM_PORT}/digest.jpg`, username: USER, password: PASS }, sup);
  T("...and works once it is", r.s === 200 && r.j.camera.host === `localhost:${CAM_PORT}` && r.j.camera.hasPassword === true, JSON.stringify(r.j).slice(0, 160));
  await call("POST", `/v1/vision/cameras/${real.id}`, { url: camUrl("/digest.jpg"), username: USER, password: PASS }, sup);
  T("...and back on its own address the picture comes through", (await call("GET", `/v1/vision/cameras/${real.id}/frame`, null, mgr)).s === 200);
  r = await call("POST", `${K}/vision/cameras`, { name: "Snap", zone: "lobby", url: camUrl("/open.jpg"), auth: "none" }, sup);
  const open = r.j.camera;
  r = await call("POST", `/v1/vision/cameras/${open.id}/snapshot`, { note: "Evidence" }, mgr);
  const ev2 = r.j.id;
  r = await call("GET", `/v1/vision/events/${ev2}/frame`, null, mgr);
  T("a real camera's snapshot is kept as the exact picture", r.s === 200 && r.b.equals(JPEG));
  await call("POST", `/v1/vision/cameras/${open.id}/delete`, {}, sup);
  T("a removed camera stops answering", (await call("GET", `/v1/vision/cameras/${open.id}/frame`, null, mgr)).s === 404);
  T("...but its saved evidence stays", (await call("GET", `/v1/vision/events/${ev2}/frame`, null, mgr)).s === 200);

  r = await call("POST", `${K}/vision/cameras`, { name: "Tom & Jerry's <Back> corridor near the staff kitchen", zone: "corridor", source: "simulated" }, sup);
  const odd = r.j.camera;
  r = await call("GET", `/v1/vision/cameras/${odd.id}/frame`, null, mgr);
  const svg = r.b.toString();
  T("a camera name with & < ' is drawn safely, even when cut short", r.s === 200 && svg.includes("Tom &amp; Jerry&#39;s &lt;Back&gt;") && !/&[a-z#0-9]*</.test(svg) && !svg.includes("<Back>"));
  await call("POST", `/v1/vision/cameras/${odd.id}/delete`, {}, sup);

  // ================= another property: two cameras that go dark together
  r = await call("POST", "/v1/properties", { name: "Lakeside Vision Test", kind: "hotel", city: "Naivasha", links: ["starlink"], starter: { floors: 1, roomsPerFloor: 2, roomType: "Lake Room", nightlyRateKes: 8000 } }, sup);
  const B_ID = r.j.property && r.j.property.id, B = `/v1/properties/${B_ID}`;
  T("a second property is set up", r.s === 201 && !!B_ID);
  const bMgrId = (await call("POST", "/v1/admin/users", { name: "Lake Manager", role: "manager", propertyId: B_ID }, sup)).j.user.id;
  const bMgr = await tok(bMgrId);
  const g1 = (await call("POST", `${B}/vision/cameras`, { name: "Lake gate", zone: "gate", url: camUrl("/open.jpg"), auth: "none" }, sup)).j.camera;
  const g2 = (await call("POST", `${B}/vision/cameras`, { name: "Lake jetty", zone: "perimeter", url: camUrl("/basic.jpg"), auth: "basic", username: USER, password: PASS }, sup)).j.camera;
  T("it gets two real cameras", g1 && g2);
  T("its manager sees only its cameras", (await call("GET", `${B}/vision`, null, bMgr)).j.cameras.length === 2);
  T("Kilimani's manager cannot see them", (await call("GET", `${B}/vision`, null, mgr)).s === 404);
  T("...nor pull their pictures", (await call("GET", `/v1/vision/cameras/${g1.id}/frame`, null, mgr)).s === 404);
  T("...nor Kilimani's events, the other way round", (await call("GET", `${K}/vision/events`, null, bMgr)).s === 404 && (await call("GET", `/v1/vision/events/${snap}/frame`, null, bMgr)).s === 404);
  T("a test may not use another property's saved camera", (await test({ cameraId: g1.id })).s === 404);
  await call("GET", `/v1/vision/cameras/${g1.id}/frame`, null, bMgr);
  await call("GET", `/v1/vision/cameras/${g2.id}/frame`, null, bMgr);
  T("both live", (await call("GET", `${B}/vision`, null, bMgr)).j.online === 2);

  await new Promise((r2) => { cam.close(r2); cam.closeAllConnections && cam.closeAllConnections(); });
  await sleep(1000);
  r = await call("GET", `/v1/vision/cameras/${g1.id}/frame`, null, bMgr);
  T("power cut at the lake: no picture (503, not a hang)", r.s === 503 && /refused|reached/.test(r.j.detail || r.j.message || JSON.stringify(r.j)), JSON.stringify(r.j));
  await call("GET", `/v1/vision/cameras/${g2.id}/frame`, null, bMgr);
  r = await call("GET", `${B}/vision`, null, bMgr);
  T("both show offline with the reason", r.j.offline === 2 && r.j.cameras.every((c) => c.lastError && c.offlineSince));
  r = await call("GET", `${B}/vision/events?kind=offline`, null, bMgr);
  T("each going dark is an event", r.j.events.length === 2 && r.j.events.every((e) => e.severity === "warning"));
  r = await call("GET", "/v1/security/threats", null, sup);
  T("two cameras dark together raise a security alert (possible tampering)", (r.j.alerts || []).some((a) => a.kind === "cctv_blackout" && a.tactic === "defense_evasion"));
  r = await call("GET", "/v1/me/inbox", null, bMgr);
  T("the lake manager is told in their inbox", (r.j.items || []).some((i) => i.kind === "cctv_blackout"));
  T("Kilimani's manager is not", !((await call("GET", "/v1/me/inbox", null, mgr)).j.items || []).some((i) => i.kind === "cctv_blackout"));

  T("the offline-ticket time must be sensible", (await call("POST", `${B}/vision/settings`, { offlineTicketMin: 0 }, sup)).s === 400);
  T("after-hours times must be HH:MM", (await call("POST", `${B}/vision/settings`, { afterFrom: "10pm" }, sup)).s === 400);
  await call("POST", `${B}/vision/settings`, { offlineTicketMin: 1 }, sup);
  if (!TD.PG) {
    // as the system (row security applies to every connection): pretend they went dark 3 minutes ago
    const w = spawnSync("node", ["--no-warnings", "-e", `
      const db = require("./db/connection"), tenant = require("./lib/tenant");
      tenant.system(() => db.run("UPDATE cameras SET offline_since = ? WHERE property_id = ?", [new Date(Date.now() - 180000).toISOString(), process.env.B_ID]))
        .then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });`], { cwd: ROOT, env: { ...ENV, B_ID, MAIKI_SQLITE_BUSY_MS: "8000" } });
    T("(set up: the cameras went dark 3 minutes ago)", w.status === 0, String(w.stderr).slice(0, 200));
    let cams = [];
    for (let i = 0; i < 20 && !(cams.length && cams.every((c) => c.ticketId)); i++) { await sleep(500); cams = (await call("GET", `${B}/vision`, null, bMgr)).j.cameras; }
    T("dark for longer than the limit: one CCTV ticket for both", cams.length === 2 && cams[0].ticketId && cams[0].ticketId === cams[1].ticketId);
    r = await call("GET", `/v1/tickets/${cams[0].ticketId}`, null, bMgr);
    const t2 = r.j.ticket || r.j;
    T("...a P2 naming both cameras", t2.category === "cctv" && t2.priority === "P2" && /Lake gate/.test(t2.description) && /Lake jetty/.test(t2.description));
  }

  cam = cameraServer();
  await new Promise((r2) => cam.listen(CAM_PORT, "127.0.0.1", r2));
  await sleep(900);
  r = await call("GET", `/v1/vision/cameras/${g1.id}/frame`, null, bMgr);
  T("power back: the picture returns", r.s === 200 && r.b.equals(JPEG));
  r = await call("GET", `${B}/vision/events?kind=online`, null, bMgr);
  T("...noted as an event", r.j.events.length === 1);
  if (!TD.PG) T("...and a later outage would get a new ticket", !(await call("GET", `${B}/vision`, null, bMgr)).j.cameras.find((c) => c.id === g1.id).ticketId);

  // ================= removing
  r = await call("POST", `/v1/vision/cameras/${real.id}/delete`, {}, sup);
  T("the admin removes a camera", r.s === 200);
  if (!TD.PG) {
    const { DatabaseSync } = require("node:sqlite");
    const d = new DatabaseSync(DBENV.SQLITE_PATH, { readOnly: true });
    const row = d.prepare("SELECT url_sealed, user_sealed, pass_sealed FROM cameras WHERE id = ?").get(real.id);
    d.close();
    T("...and its address and password are wiped", row && row.url_sealed === null && row.user_sealed === null && row.pass_sealed === null);
  }
  r = await call("GET", "/v1/audit-log?action=vision.&limit=200", null, sup);
  const acts = new Set((r.j.entries || []).map((e) => e.action));
  T("adding, testing, removing cameras and tickets are audited", ["vision.camera_added", "vision.camera_tested", "vision.camera_removed", "vision.ticket_raised", "vision.snapshot_saved"].every((a) => acts.has(a)), [...acts].join(","));

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  cam.close();
  await sleep(400);
  try { TD.cleanup("test_vision"); } catch { /* Windows may hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} try { cam.close(); } catch {} process.exit(1); });
