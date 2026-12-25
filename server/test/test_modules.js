// Deployment switches: whole modules can be paused (MAIKI_MODULES_OFF=media,vision) and a production start refuses demo
// settings. A paused module has no permissions, no routes (404), no TV page, no demo data and no background work, and
// its data is still there when it is switched back on. The rest of the system carries on as normal.
// Usage: node --no-warnings test/test_modules.js
const http = require("http");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4460;
const DB = TD.fresh("test_modules");
const BASE_ENV = { ...process.env, ...DB, PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  MAIKI_PUSH: "off", MAIKI_PAYMENT_SIMULATOR: "0", MAIKI_MEDIA_DIR: path.join(ROOT, "test_modules-media"), MAIKI_SESSION_SECRET: "test-modules-session-secret-0123456789abcdef" };
delete BASE_ENV.NODE_ENV; delete BASE_ENV.MAIKI_MODULES_OFF;
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const data = body == null ? null : JSON.stringify(body);
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (data) r.write(data); r.end();
});
const K = "/v1/properties/prop_kilimani";
let srv;
async function boot(extra) {
  srv = spawn("node", ["--no-warnings", "server.js"], { env: { ...BASE_ENV, ...extra }, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  await TD.waitReady(PORT, 30000);
}
async function stop() {
  const p = srv; srv = null;
  await new Promise((r) => { p.once("exit", r); p.kill("SIGKILL"); });
}
/** Runs the server with these settings and returns how it ended (it should refuse to start). */
function refused(extra) {
  const r = spawnSync("node", ["--no-warnings", "server.js"], { env: { ...BASE_ENV, PORT: String(PORT + 1), ...extra }, cwd: ROOT, encoding: "utf8", timeout: 20000 });
  return { code: r.status, out: (r.stderr || "") + (r.stdout || "") };
}

(async () => {
  process.on("exit", () => { try { srv && srv.kill("SIGKILL"); } catch {} });

  // ================= media and vision paused
  await boot({ MAIKI_MODULES_OFF: "media, vision" });
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk");
  let r = await call("GET", "/v1/health");
  T("the server starts with media and vision paused", r.s === 200);
  for (const [who, t] of [["super admin", sup], ["manager", mgr], ["front desk", front]]) {
    const p = (await call("GET", "/v1/me", null, t)).j.permissions || [];
    T(`the ${who} has no media or vision permissions (so no app shows them)`, p.length > 0 && !p.some((k) => /^(media|vision)\./.test(k)), p.filter((k) => /^(media|vision)\./.test(k)).join(","));
  }
  T("...but keeps the rest (rooms, energy)", ((await call("GET", "/v1/me", null, mgr)).j.permissions || []).includes("energy.view"));
  for (const p of [`${K}/media`, `${K}/media/library`, `${K}/media/screens`, `${K}/vision`, `${K}/vision/events`])
    T(`GET ${p.replace(K, "…")} is not there (404)`, (await call("GET", p, null, sup)).s === 404);
  T("writes to a paused module are not there either", (await call("POST", `${K}/media/channels`, { number: 9, name: "Sneaky" }, sup)).s === 404 && (await call("POST", `${K}/vision/cameras`, { name: "Sneaky", zone: "gate", source: "simulated" }, sup)).s === 404);
  T("the TV player cannot pair (404)", (await call("POST", "/v1/tv/pair", {})).s === 404);
  // the next parts (site relay, live video, playback, clips, box reports, live TV, the guest's TV remote) go with them
  const nextParts = [["GET", `${K}/vision/relay`], ["POST", `${K}/vision/relay`], ["POST", `${K}/vision/relay/test`], ["POST", "/v1/vision/relay/prop_kilimani/report"],
    ["GET", "/v1/vision/cameras/cam_x/live"], ["GET", "/v1/vision/stream/a.b"], ["GET", "/v1/vision/cameras/cam_x/recordings"], ["GET", "/v1/vision/cameras/cam_x/playback"],
    ["GET", "/v1/vision/clip/a.b"], ["GET", "/v1/vision/events/cev_x/clip"], ["GET", "/v1/vision/events/cev_x/clip/frame"],
    ["GET", "/v1/tv/channels/chn_x/live"], ["GET", "/v1/tv/live/a.b"], ["GET", "/v1/tv/commands"], ["GET", "/v1/guest/media/tv"], ["POST", "/v1/guest/media/tv"]];
  const open = [];
  for (const [m, p] of nextParts) if ((await call(m, p, m === "POST" ? {} : null, sup)).s !== 404) open.push(`${m} ${p}`);
  T(`the ${nextParts.length} relay, live video, playback, clip, live TV and TV remote routes are not there either (404)`, open.length === 0, open.join(", "));
  T("the TV page is not served", (await call("GET", "/tv")).s === 404);
  r = await call("GET", "/v1/admin/access", null, sup);
  const keys = (r.j.permissions || []).map((p) => p.key);
  T("the Roles & access page does not offer the paused permissions", r.s === 200 && keys.length > 10 && !keys.some((k) => /^(media|vision)\./.test(k)));
  T("a role cannot be given a paused permission", (await call("POST", "/v1/admin/access", { changes: [{ role: "frontdesk", permission: "vision.view", allowed: true }] }, sup)).s === 400);
  T("rooms, tickets and energy work as normal", (await call("GET", `${K}/rooms`, null, mgr)).s === 200 && (await call("GET", `${K}/energy`, null, mgr)).s === 200
    && (await call("POST", `${K}/tickets`, { title: "Shower drain slow", category: "other", roomNumber: "101" }, mgr)).s === 201);
  r = await call("GET", "/v1/reports", null, mgr);
  T("reports still work", r.s === 200);
  await stop();

  // ================= switched back on: nothing was made while paused, and it works
  await boot({ MAIKI_MEDIA_DEMO: "0", MAIKI_VISION_DEMO: "0" });
  const sup2 = (await call("POST", "/v1/auth/login", { userId: "u_admin" })).j.token;
  r = await call("GET", `${K}/media`, null, sup2);
  T("switched back on, TV & media answers", r.s === 200);
  T("...and no demo channels were made while it was paused", (r.j.channels || []).length === 0);
  r = await call("GET", `${K}/vision`, null, sup2);
  T("CCTV answers too, with no demo cameras made while paused", r.s === 200 && (r.j.cameras || []).length === 0);
  T("the TV player can pair again", (await call("POST", "/v1/tv/pair", {})).s === 200);
  T("the site relay settings answer again (the next parts come back with the module)", (await call("GET", `${K}/vision/relay`, null, sup2)).s === 200);
  T("the permissions are back", ((await call("GET", "/v1/me", null, sup2)).j.permissions || []).includes("media.view"));
  await stop();

  // ================= a clean start (what a real server gets): nothing made up
  const CLEAN = TD.fresh("test_modules_clean");
  await boot({ ...CLEAN, MAIKI_SEED: "clean" });
  const csup = (await call("POST", "/v1/auth/login", { userId: "u_admin" })).j.token;
  T("a clean start has the platform admin", !!csup);
  r = await call("GET", "/v1/properties", null, csup);
  T("...and no demo property", r.s === 200 && (r.j.properties || []).length === 0, JSON.stringify((r.j.properties || []).map((p) => p.id)));
  T("...and no demo people (the demo manager does not exist)", !(await call("POST", "/v1/auth/login", { userId: "u_manager" })).j.token && !(await call("POST", "/v1/auth/login", { userId: "u_l1_agent" })).j.token);
  r = await call("GET", "/v1/support/teams", null, csup);
  T("...but the support desk is set up (L1, L2, L3) with no made-up members", r.s === 200 && (r.j.teams || []).filter((t) => t.kind === "central").length === 3 && (r.j.teams || []).every((t) => !t.members || t.members.length === 0), JSON.stringify((r.j.teams || []).map((t) => t.id)));
  r = await call("POST", "/v1/properties", { name: "Pilot Suites", kind: "hotel", city: "Nairobi", links: ["safaricom"], starter: { floors: 1, roomsPerFloor: 3, roomType: "Standard", nightlyRateKes: 6000 } }, csup);
  T("the admin adds the first real property", r.s === 201 && r.j.property && r.j.property.id);
  T("...and it works like any other (its rooms are there)", (await call("GET", `/v1/properties/${r.j.property.id}/rooms`, null, csup)).j.rooms.length === 3);
  await stop();
  TD.cleanup("test_modules_clean");

  // ================= behind a reverse proxy (Caddy in another container)
  const reqctx = require("../lib/reqctx");
  const fake = (peer, fwd) => ({ socket: { remoteAddress: peer }, headers: fwd ? { "x-forwarded-for": fwd } : {} });
  const was = process.env.MAIKI_TRUST_PROXY;
  delete process.env.MAIKI_TRUST_PROXY;
  T("without MAIKI_TRUST_PROXY, a proxy on the private network is not believed", reqctx.clientIp(fake("172.18.0.3", "41.90.1.2")) === "172.18.0.3");
  process.env.MAIKI_TRUST_PROXY = "1";
  T("with it, the visitor's own address comes from the proxy", reqctx.clientIp(fake("172.18.0.3", "41.90.1.2, 172.18.0.3")) === "41.90.1.2" && reqctx.clientIp(fake("::ffff:10.0.0.7", "41.90.1.3")) === "41.90.1.3");
  T("...but never from a public address pretending to be a proxy", reqctx.clientIp(fake("197.248.5.6", "127.0.0.1")) === "197.248.5.6" && reqctx.fromProxy("8.8.8.8") === false);
  T("the proxy itself is not held to the per-address connection cap; the public is", reqctx.fromProxy("172.18.0.3") === true && reqctx.fromProxy("172.32.0.1") === false);
  if (was === undefined) delete process.env.MAIKI_TRUST_PROXY; else process.env.MAIKI_TRUST_PROXY = was;

  // ================= a production start refuses demo settings
  const prod = { NODE_ENV: "production", MAIKI_DEV_LOGIN: "0", MAIKI_SESSION_SECRET: "x".repeat(40), MAIKI_MASTER_KEY: "y".repeat(40), DB_DRIVER: "postgres", DATABASE_URL: "postgresql://nobody@127.0.0.1:1/none" };
  let x = refused({ ...prod, MAIKI_DEV_LOGIN: "1" });
  T("production with demo sign-in on: refuses to start, and says why", x.code === 1 && /MAIKI_DEV_LOGIN/.test(x.out), x.out.slice(0, 160));
  x = refused({ ...prod, MAIKI_SESSION_SECRET: "short" });
  T("production without a real session secret: refuses", x.code === 1 && /MAIKI_SESSION_SECRET/.test(x.out));
  x = refused({ ...prod, MAIKI_MASTER_KEY: "" });
  T("production without a master key: refuses", x.code === 1 && /MAIKI_MASTER_KEY/.test(x.out));
  x = refused({ ...prod, DB_DRIVER: "sqlite", DATABASE_URL: "" });
  T("production on the single-file database: refuses", x.code === 1 && /PostgreSQL/.test(x.out));
  x = refused({ ...prod, MAIKI_SEED: "demo" });
  T("production asked to fill a new database with the demo (and its known payment secrets): refuses", x.code === 1 && /MAIKI_SEED=demo/.test(x.out));
  x = refused({ ...prod, MAIKI_DEV_LOGIN: "1", MAIKI_MASTER_KEY: "" });
  T("...and lists every problem at once", /MAIKI_DEV_LOGIN/.test(x.out) && /MAIKI_MASTER_KEY/.test(x.out));

  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_modules");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv && srv.kill("SIGKILL"); } catch {} process.exit(1); });
