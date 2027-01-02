// Run directly with Node. A local fixture stands in for the installer's feed, and scripts/nova-sim.js plays the faults a
// real NOVA installation shows (offline, slow, stale, wrong site, bad values, mains down, inverter fault...).
const assert = require("node:assert/strict");
const http = require("node:http");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { once } = require("node:events");
const TD = require("../lib/testdb");

async function main() {
  const {reading}=require("../scripts/nova-sim");
  for(const at of [Date.parse("2026-12-22T09:00:00Z"),Date.parse("2026-12-22T21:00:00Z")]){
    assert.ok(reading("A",at,"negative-solar").pv.watts<0);
    assert.ok(reading("A",at,"none").pv.watts>=0);
  }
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
  // the NOVA simulator: one property per fault, each on the fault's own address
  const { createSim, FAULTS } = require("../scripts/nova-sim");
  const sim = createSim({ site: "N1", token: "sim-token" });
  const simUrl = "http://127.0.0.1:" + (await sim.listen(0));
  const simSite = (fault) => ({ url: `${simUrl}/snapshot/${fault}`, siteId: "N1", token: "sim-token", paths: { solarKw: "pv.watts" }, scale: { solarKw: 0.001 } });
  const FAULT_CASES = ["none", "offline", "down", "slow", "auth", "stale", "future", "wrong-site", "malformed", "negative-solar", "soc-over", "grid-down", "generator", "inverter-fault", "low-battery", "partial", "watts"];
  process.env.MAIKI_NOVA_SITES = JSON.stringify({
    prop_kilimani: site, old: { ...site, url: url + "/old" }, other: { ...site, siteId: "B" }, denied: { ...site, token: "" },
    ...Object.fromEntries(FAULT_CASES.map((f) => ["sim_" + f, simSite(f)])), sim_badtoken: { ...simSite("none"), token: "wrong" },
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

  // ---- every simulated fault, as Maiki sees it: what the Energy page shows, and which alarms it raises
  const snaps = Object.fromEntries(await Promise.all([...FAULT_CASES, "badtoken"].map(async (f) => [f, await nova.snapshot("sim_" + f)])));
  const alarmsOf = (f) => conditions(snaps[f], 20);
  assert.equal(snaps.none.status, "current");
  assert.ok(snaps.none.values.solarKw >= 0 && snaps.none.values.solarKw < 7 && snaps.none.values.socPct > 0, "a normal reading, solar in kW");
  assert.deepEqual(alarmsOf("none"), []);
  for (const f of ["offline", "down", "slow", "auth", "badtoken", "future", "wrong-site", "malformed", "negative-solar", "soc-over"]) {
    assert.equal(snaps[f].status, "offline", `fault ${f}: the reading is not shown`);
    assert.equal(snaps[f].values, undefined, `fault ${f}: no values leak through`);
    assert.deepEqual(alarmsOf(f), ["Feed offline or invalid"], `fault ${f}: one clear alarm`);
  }
  assert.equal(snaps.stale.status, "stale");
  assert.deepEqual(alarmsOf("stale"), ["Readings expired"]);
  assert.equal(snaps["grid-down"].values.gridUp, false);
  assert.ok(alarmsOf("grid-down").includes("Grid unavailable"));
  assert.ok(alarmsOf("generator").includes("Grid unavailable") && snaps.generator.values.generatorKw > 0);
  assert.ok(alarmsOf("inverter-fault").includes("Inverter fault"));
  assert.ok(alarmsOf("low-battery").includes("Battery at or below 20%"));
  assert.deepEqual(Object.keys(snaps.partial.values), ["socPct"], "missing channels stay missing, never zero");
  // W sent as kW passes every check the feed can make: only the commissioning comparison catches it (docs/commissioning.md)
  // Exactly 1000 times the true reading at that same moment (the simulator's values follow the time alone). Comparing with
  // the true reading, not a fixed floor, keeps this right when the battery and grid are both near zero (solar ≈ load).
  { const w = snaps.watts, truth = reading("N1", Date.parse(w.at), "none");
    assert.equal(w.status, "current", "W sent as kW is accepted as a normal reading");
    assert.equal(w.values.gridKw, Math.round(truth.gridKw * 1000), "grid arrives 1000x too big");
    assert.equal(w.values.batteryKw, Math.round(truth.batteryKw * 1000), "battery arrives 1000x too big");
    assert.equal(w.values.solarKw, truth.pv.watts * 0.001, "solar (scaled from W on purpose) is unaffected"); }
  // the faults that need several readings, straight from the simulator
  const get = async (f) => (await fetch(`${simUrl}/snapshot/${f}`, { headers: { Authorization: "Bearer sim-token" } })).json();
  const [f1, f2] = [await get("frozen"), await get("frozen")];
  assert.equal(f1.at, f2.at, "frozen: the same time again");
  const [c1, c2] = [await get("clock-back"), await get("clock-back")];
  assert.ok(Date.parse(c2.at) < Date.parse(c1.at), "clock-back: each reading older");
  const control = await (await fetch(simUrl + "/control")).json();
  assert.equal(control.fault, "none");
  assert.deepEqual(Object.keys(control.faults).sort(), Object.keys(FAULTS).sort());
  assert.equal((await fetch(simUrl + "/control", { method: "POST", body: JSON.stringify({ fault: "nonsense" }) })).status, 400);
  assert.equal((await fetch(simUrl + "/control", { method: "POST", body: JSON.stringify({ fault: "grid-down" }) })).status, 200);
  assert.equal((await fetch(simUrl + "/snapshot/nonsense", { headers: { Authorization: "Bearer sim-token" } })).status, 404);
  const switched = await (await fetch(simUrl + "/snapshot", { headers: { Authorization: "Bearer sim-token" } })).json();
  assert.equal(switched.gridUp, false, "a fault switched on while it runs");
  await sim.close();
  console.log(`NOVA simulator: ${FAULT_CASES.length + 3} faults checked`);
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
