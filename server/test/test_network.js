// Network (Maiki Connect) API: links, readings, failover history and who may switch.
// Usage: node --no-warnings test/test_network.js
const http = require("http");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4260;
const ENV = { ...process.env, ...TD.fresh("test_network"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const readingCount = (linkId) => {
  const out = execFileSync("node", ["--no-warnings", "-e",
    `require('./db/connection').get('SELECT COUNT(*) AS c FROM isp_readings WHERE isp_link_id = ?', [process.env.L]).then((r) => console.log('@@' + r.c))`],
    { env: { ...ENV, L: linkId }, cwd: ROOT }).toString();
  return Number(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
};
const N = "/v1/properties/prop_kilimani/network";

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const front = await tok("u_frontdesk"), mgr = await tok("u_manager"), admin = await tok("u_admin");

  const me = (await call("GET", "/v1/me", null, front)).j;
  T("'me' includes the property name", me.propertyName === "Kilimani Residence", me.propertyName);
  T("admin 'me' has no property name", (await call("GET", "/v1/me", null, admin)).j.propertyName === null);

  const links = (await call("GET", `${N}/links`, null, front)).j.links;
  T("three links, exactly one primary, each with a latest reading", links.length === 3 && links.filter((l) => l.is_primary).length === 1 && links.every((l) => l.latestReading && typeof l.latestReading.latencyMs === "number"));
  T("network data needs a token", (await call("GET", `${N}/links`)).s === 401);
  const code = (await call("POST", "/v1/properties/prop_kilimani/rooms/204/access-code", { hours: 2 }, front)).j.code;
  const guest = (await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "204", code })).j.token;
  T("a guest cannot read network data", (await call("GET", `${N}/links`, null, guest)).s === 403 && (await call("GET", `${N}/failover-history`, null, guest)).s === 403);

  const link = links[0].id;
  let r = await call("GET", `${N}/links/${link}/readings?limit=24`, null, front);
  const ts = r.j.readings.map((x) => new Date(x.timestamp.replace(" ", "T")).getTime());
  T("readings honour ?limit and come oldest first", r.j.readings.length === 24 && ts.every((t, i) => i === 0 || t >= ts[i - 1]));
  const before = readingCount(link);
  await call("GET", `${N}/links/${link}/readings?limit=24`, null, front);
  await call("GET", `${N}/links/${link}/readings?limit=24`, null, front);
  T("looking at readings again does not grow the table", readingCount(link) - before <= 3, `(+${readingCount(link) - before}; the 30 s auto-failover sweep may add up to 3)`);
  T("limit is capped at 48", (await call("GET", `${N}/links/${link}/readings?limit=500`, null, front)).j.readings.length === 48);

  const backup = links.find((l) => !l.is_primary);
  T("front desk cannot switch links (403)", (await call("POST", `${N}/failover`, { toLinkId: backup.id, reason: "test" }, front)).s === 403);
  r = await call("POST", `${N}/failover`, { toLinkId: backup.id, reason: "Planned ISP maintenance" }, mgr);
  T("a manager switches to a backup link", r.s === 200 && r.j.newPrimary === backup.label);
  const after = (await call("GET", `${N}/links`, null, front)).j.links;
  T("the backup is now primary", after.find((l) => l.id === backup.id).is_primary === 1 || after.find((l) => l.id === backup.id).is_primary === true);
  const hist = (await call("GET", `${N}/failover-history`, null, front)).j.events;
  T("failover history names who switched", hist[0] && hist[0].triggered_by_name === "Amina (Property Manager)" && hist[0].trigger === "manual" && hist[0].reason === "Planned ISP maintenance");

  srv.kill("SIGKILL");
  await new Promise((res) => setTimeout(res, 400));
  console.log(`\n${pass} passed, ${fail} failed`);
  try { TD.cleanup("test_network"); } catch { /* Windows may still hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
