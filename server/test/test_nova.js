// Run directly with Node. A local fixture stands in for the installer's feed.
const assert = require("node:assert/strict");
const http = require("node:http");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { once } = require("node:events");
const TD = require("../lib/testdb");

async function main() {
  process.env.MAIKI_ROOM_SITES="{}";
  let polls = 0;
  const fixture = http.createServer((req, res) => {
    if (req.headers.authorization !== "Bearer fixture") return res.writeHead(401).end();
    const at = Date.now() - (req.url === "/old" ? 130000 : 0);
    if (req.url === "/monitor") polls++;
    const flags = req.url === "/monitor" ? { gridUp: polls > 1, inverterFault: polls === 1 } : {};
    res.end(JSON.stringify({ id: "A", at, ...flags, pv: { watts: 2450 }, gridKw: -1, generatorKw: 0, socPct: 55 }));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const url = "http://127.0.0.1:" + fixture.address().port;
  const site = { url, siteId: "A", token: "fixture", paths: { siteId: "id", solarKw: "pv.watts" }, scale: { solarKw: 0.001 } };
  process.env.MAIKI_NOVA_SITES = JSON.stringify({
    prop_kilimani: site, old: { ...site, url: url + "/old" }, other: { ...site, siteId: "B" }, denied: { ...site, token: "" },
  });
  const nova = require("../lib/nova");
  const { conditions } = require("../lib/energyMonitor");
  const missing = conditions({ status: "current", values: { gridKw: 0 } }, 20, ["Grid unavailable"]);
  assert.deepEqual(missing, ["Grid status unknown"]);
  assert.deepEqual(conditions({ status: "current", values: { gridKw: 0 } }, 20), []);
  assert.deepEqual(conditions({ status: "current", values: { gridUp: true } }, 20, missing), []);
  const now = Date.now();
  const sample = { id: "A", at: now, batteryKw: -2, inverterKw: 3, heatPumpKw: 1.1, loadKw: 3 };
  assert.equal(nova.decode(site, sample, now).values.heatPumpKw, 1.1);
  for (const bad of [{ socPct: 101 }, { heatPumpKw: -1 }, { at: now + 60000 }, { at: "2026-01-01T12:00:00" }, { gridKw: false }])
    assert.throws(() => nova.decode(site, { ...sample, ...bad }, now));
  assert.equal((await nova.snapshot("old")).status, "stale");
  assert.equal((await nova.snapshot("other")).status, "offline");
  assert.equal((await nova.snapshot("denied")).status, "offline");
  assert.equal((await nova.snapshot("none")).status, "unconfigured");
  assert.equal(nova.simulated("prop_kilimani"), false);
  const name = "test_nova";
  const port = 4467;
  const env = { ...process.env, ...TD.fresh(name), SQLITE_PATH: ":memory:", PORT: String(port), NODE_ENV: "test", MAIKI_SEED: "demo", MAIKI_MODULES_OFF: "media,vision", MAIKI_DEV_LOGIN: "1", MAIKI_PUSH: "off" };
  env.MAIKI_NOVA_SITES = JSON.stringify({ prop_kilimani: { ...site, url: url + "/monitor", lowBatteryPct: 60 } });
  const child = spawn(process.execPath, ["--no-warnings", "server.js"], { cwd: path.join(__dirname, ".."), env, stdio: process.env.SHOW ? "inherit" : "ignore" });
  try {
    await TD.waitReady(port, 120000);
    // No client has opened Energy yet. The collector must already be polling.
    for (let i = 0; polls < 2 && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(polls >= 2);
    await new Promise(resolve => setTimeout(resolve, 300));
    const base = "http://localhost:" + port;
    const login = await fetch(base + "/v1/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: "u_manager" }) });
    const headers = { Authorization: "Bearer " + (await login.json()).token };
    const energy = base + "/v1/properties/prop_kilimani/energy";
    assert.equal((await fetch(energy)).status, 401);
    const result = await (await fetch(energy, { headers })).json();
    assert.equal(result.telemetry.status, "current");
    assert.deepEqual(result.telemetry.values, { solarKw: 2.45, gridKw: -1, generatorKw: 0, socPct: 55, gridUp: true, inverterFault: false });
    assert.ok(result.telemetry.history.length >= 2);
    assert.deepEqual(result.telemetry.alarms, ["Battery at or below 60%"]);
    assert.ok(result.telemetry.events[1].alarms.includes("Grid unavailable"));
    assert.ok(result.telemetry.events[1].alarms.includes("Inverter fault"));
    const admin = await fetch(base + "/v1/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: "u_admin" }) });
    const portfolio = await (await fetch(base + "/v1/energy/portfolio", { headers: { Authorization: "Bearer " + (await admin.json()).token } })).json();
    assert.equal(portfolio.monitored[0].telemetry.values.solarKw, 2.45);
    assert.equal(portfolio.monitored[0].id, "prop_kilimani");
    assert.equal(result.today, undefined);
    assert.equal(result.now, undefined);
    assert.equal(JSON.stringify(result).includes("fixture"), false);
    for (const part of ["history", "days", "rooms", "loads", "events"])
      assert.equal((await fetch(energy + "/" + part, { headers })).status, 409);
    console.log("NOVA fixture and authenticated Energy API checks passed");
  } finally {
    if (child.exitCode === null && child.kill()) await once(child, "exit");
    fixture.close();
    TD.cleanup(name);
  }
}
main().catch(error => { console.error(error); process.exit(1); });
