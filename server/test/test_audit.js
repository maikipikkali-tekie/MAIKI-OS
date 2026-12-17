// Audit trail: every entry records when, who (name and role at the time) and which machine
// (network address, device, browser string, device ID); admins can filter it; nobody else can read it.
// Usage: node --no-warnings test/test_audit.js
const http = require("http");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const { describeDevice } = require("../lib/device");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4270;
const ENV = { ...process.env, ...TD.fresh("test_audit"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token, extra = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...extra } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const WIN_CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const LOG = "/v1/audit-log";

(async () => {
  // ---- device names (no server needed)
  T("device: Chrome on Windows", describeDevice(WIN_CHROME) === "Chrome on Windows (computer)", describeDevice(WIN_CHROME));
  T("device: Safari on iPhone", describeDevice(IPHONE) === "Safari on iPhone (phone)");
  T("device: Edge, Android tablet, scripts, empty", describeDevice(WIN_CHROME + " Edg/131.0") === "Edge on Windows (computer)"
    && describeDevice("Mozilla/5.0 (Linux; Android 14; SM-X200) AppleWebKit/537.36 Chrome/131 Safari/537.36") === "Chrome on Android (tablet)"
    && describeDevice("curl/8.4.0") === "Script / API client" && describeDevice("") === "Unknown device");

  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);

  const fromPhone = { "user-agent": IPHONE, "x-maiki-device": "dphone0001abcd" };
  const fromDesk = { "user-agent": WIN_CHROME, "x-maiki-device": "ddesk0002abcd", "x-forwarded-for": "192.168.1.50, 10.0.0.1" };
  const front = (await call("POST", "/v1/auth/login", { userId: "u_frontdesk" }, null, fromPhone)).j.token;
  const mgr = (await call("POST", "/v1/auth/login", { userId: "u_manager" }, null, fromDesk)).j.token;
  const admin = (await call("POST", "/v1/auth/login", { userId: "u_admin" })).j.token;
  await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: "definitely-wrong-1" }, null, { "user-agent": IPHONE, "x-maiki-device": "bad id!" });

  let all = (await call("GET", LOG + "?limit=500", null, admin)).j.entries;
  const loginFd = all.find((e) => e.action === "auth.login" && e.actor_id === "u_frontdesk");
  T("an entry has a UTC time", loginFd && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(loginFd.timestamp), loginFd && loginFd.timestamp);
  T("an entry has the person's name and role", loginFd && loginFd.actor_name === "Brian (Front Desk)" && loginFd.actor_role === "frontdesk");
  T("an entry has the machine: device, browser string, device ID, address", loginFd && loginFd.device === "Safari on iPhone (phone)" && loginFd.user_agent === IPHONE && loginFd.device_id === "dphone0001abcd" && loginFd.ip === "127.0.0.1", JSON.stringify(loginFd && { ip: loginFd.ip, d: loginFd.device }));
  const loginMgr = all.find((e) => e.action === "auth.login" && e.actor_id === "u_manager");
  T("behind a local proxy the forwarded caller address is used", loginMgr && loginMgr.ip === "192.168.1.50", loginMgr && loginMgr.ip);
  const failed = all.find((e) => e.action === "auth.failed");
  T("a failed sign-in records the machine too", failed && failed.device === "Safari on iPhone (phone)" && failed.ip === "127.0.0.1");
  T("a malformed device ID is not stored", failed && failed.device_id === null);

  // an action deep inside a route still carries its caller
  await call("POST", "/v1/facilities/fac_gym/status", { status: "limited", note: "audit test" }, mgr, fromDesk);
  all = (await call("GET", LOG + "?limit=500", null, admin)).j.entries;
  const fac = all.find((e) => e.action === "facility.status");
  T("route actions record who and which machine", fac && fac.actor_name === "Amina (Property Manager)" && fac.device === "Chrome on Windows (computer)" && fac.device_id === "ddesk0002abcd" && fac.ip === "192.168.1.50" && fac.details.to === "limited");

  // ---- filters
  let r = await call("GET", LOG + "?actor=u_manager", null, admin);
  T("filter by person", r.s === 200 && r.j.entries.length >= 2 && r.j.entries.every((e) => e.actor_id === "u_manager"));
  r = await call("GET", LOG + "?action=auth.", null, admin);
  T("filter by action prefix", r.j.entries.length >= 4 && r.j.entries.every((e) => e.action.startsWith("auth.")));
  r = await call("GET", LOG + "?q=iphone", null, admin);
  T("search matches the device", r.j.entries.length >= 2 && r.j.entries.every((e) => /iPhone/.test(e.device)));
  r = await call("GET", LOG + "?q=192.168.1.50", null, admin);
  T("search matches the network address", r.j.entries.length >= 2 && r.j.entries.every((e) => e.ip === "192.168.1.50"));
  r = await call("GET", LOG + "?q=ddesk0002", null, admin);
  T("search matches the device ID", r.j.entries.length >= 2 && r.j.entries.every((e) => e.device_id === "ddesk0002abcd"));
  r = await call("GET", LOG + "?q=" + encodeURIComponent("%"), null, admin);
  T("wildcards in a search are treated as text", r.s === 200);
  r = await call("GET", LOG + "?since=" + encodeURIComponent(new Date(Date.now() + 3600000).toISOString()), null, admin);
  T("filter by period", r.s === 200 && r.j.entries.length === 0);
  T("a bad date is refused (400)", (await call("GET", LOG + "?since=not-a-date", null, admin)).s === 400);
  T("limit is capped", (await call("GET", LOG + "?limit=1", null, admin)).j.entries.length === 1);

  // ---- who may read it
  T("only admins read the audit trail", (await call("GET", LOG, null, mgr)).s === 403 && (await call("GET", LOG, null, front)).s === 403 && (await call("GET", LOG)).s === 401);

  srv.kill("SIGKILL");
  await new Promise((res) => setTimeout(res, 400));
  console.log(`\n${pass} passed, ${fail} failed`);
  try { TD.cleanup("test_audit"); } catch { /* Windows may still hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
