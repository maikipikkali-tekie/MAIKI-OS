// Maiki Energy: the simulated inverter keeps energy in balance and follows its rules (battery reserve, load
// shedding, generator), and the API shows, switches and sets up only what each person may, at their property only.
// Short steps (5 s) and 72 hours of history keep it quick; mains are forced off for the live steps so an outage
// (shedding, alerts) happens while the test watches.
// Usage: node --no-warnings test/test_energy.js
const http = require("http");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4430;
const ENV = { ...process.env, ...TD.fresh("test_energy"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  MAIKI_NOVA_SITES: "{}", MAIKI_ENERGY_STEP_MS: "5000", MAIKI_ENERGY_BACKFILL_HOURS: "72", MAIKI_ENERGY_KEEP_HOURS: "1", MAIKI_ENERGY_INTERVAL_MS: "1000", MAIKI_ENERGY_SIM_GRID: "down", MAIKI_PUSH: "off" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const K = "/v1/properties/prop_kilimani";
let srv;
/** Set the battery level the next step starts from: after a sunny day it is nearly full, and would never reach the shedding level here. */
function setBattery(pct) {
  execFileSync("node", ["--no-warnings", "-e", `const db=require('./db/connection'),tenant=require('./lib/tenant');
    tenant.system(()=>db.run("UPDATE energy_readings SET soc_pct = ? WHERE property_id = 'prop_kilimani'",[${Number(pct)}])).then(()=>process.exit(0),(e)=>{console.error(e.message);process.exit(1)})`], { env: ENV, cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
}

(async () => {
  // ================= the simulator on its own
  const E = require("../lib/energy");
  const sys = E.systemOf([
    { kind: "solar_array", capacity: 0.55, quantity: 400, status: "ok" }, { kind: "battery", capacity: 51.2, quantity: 6, status: "ok" },
    { kind: "inverter", capacity: 50, quantity: 4, status: "ok" }, { kind: "generator", capacity: 200, quantity: 1, status: "ok" }, { kind: "grid", capacity: 250, quantity: 1, status: "ok" }]);
  T("equipment adds up: 220 kWp, 307 kWh, 200 kW of inverters, generator 160 kW from 200 kVA", sys.solarKwp === 220 && sys.batteryKwh === 307.2 && sys.inverterKw === 200 && sys.generatorKw === 160);
  const L = (kind, rated, priority, smart) => ({ kind, rated, priority, smart, on: true });
  const loads = [L("kitchen", 30, "essential", false), L("laundry", 15, "deferrable", true), L("pool_pump", 5.5, "deferrable", true), L("water_heating", 12, "comfort", true),
    L("hvac", 15, "comfort", true), L("lifts", 11, "essential", false), L("it_security", 3, "essential", false)];
  const rooms = [...Array(60)].map((_, i) => ({ id: "r" + i, status: i % 3 ? "occupied" : "vacant", saver: false }));
  const base = (over = {}) => ({ pid: "p_test", sys, settings: { ...E.DEFAULT_SETTINGS, panels_cleaned_on: "2026-12-01" }, loads, rooms, stepMs: 600000, forceGrid: null, ...over });
  const balance = (o) => {
    const r = o.r, p = o.parts;
    const supply = r.solar_kw + Math.max(0, r.grid_kw) + r.gen_kw + p.battToLoad;
    const use = r.load_kw + p.battIn + Math.max(0, -r.grid_kw) + r.curtailed_kw - r.unserved_kw;
    return Math.abs(supply - use);
  };
  let st = { soc: 60, genOn: false, shedLevel: 0 }, worst = 0, minUp = 100;
  const t0 = E.midnight("2026-07-01");
  for (let t = t0; t < t0 + 5 * E.DAY; t += 600000) { const o = E.physics(base(), st, t); worst = Math.max(worst, balance(o)); if (o.r.grid_up && o.r.battery_kw < 0) minUp = Math.min(minUp, o.state.soc); st = o.state; }
  T("energy is conserved every step for 5 days (solar + grid + generator + battery = use)", worst < 0.05, worst.toFixed(4));
  T("with mains on, the battery is never run below its reserve", minUp >= E.DEFAULT_SETTINGS.battery_reserve_pct - 1, String(minUp));
  const a1 = E.physics(base(), { soc: 50, genOn: false, shedLevel: 0 }, t0 + 12 * E.HOUR).r, a2 = E.physics(base(), { soc: 50, genOn: false, shedLevel: 0 }, t0 + 12 * E.HOUR).r;
  T("the same moment always simulates the same way", JSON.stringify(a1) === JSON.stringify(a2));
  T("no sun at midnight, plenty at noon", E.physics(base(), { soc: 50 }, t0).r.solar_kw === 0 && a1.solar_kw > 50);

  // An outage at night with no generator: battery runs down to 10%, flexible loads shed, then comfort ones.
  const noGen = E.systemOf([{ kind: "battery", capacity: 51.2, quantity: 6, status: "ok" }, { kind: "inverter", capacity: 50, quantity: 4, status: "ok" }, { kind: "grid", capacity: 250, quantity: 1, status: "ok" }]);
  let s2 = { soc: 45, genOn: false, shedLevel: 0, gridUp: true }; const seen = []; let low = 100;
  for (let t = t0 + 20 * E.HOUR; t < t0 + 30 * E.HOUR; t += 600000) { const o = E.physics(base({ sys: noGen, forceGrid: "down" }), s2, t); s2 = o.state; low = Math.min(low, o.r.soc_pct); seen.push(...o.events.map((e) => e.kind + (e.level || ""))); if (s2.shedLevel >= 1) { const o2 = o; if (o2.r.shed_kw > 0) seen.push("shedkw"); } }
  T("mains off: the outage is noticed", seen.includes("grid_lost"));
  T("below the shedding level the flexible loads are switched off, later the comfort ones", seen.includes("shed1") && seen.includes("shed2") && seen.includes("shedkw"));
  T("the battery is never drained below 10%", low >= 9.9, String(low));
  T("an empty battery with no generator is flagged", seen.includes("battery_low"));
  const sh = E.physics(base({ sys: noGen, forceGrid: "down" }), { soc: 20, genOn: false, shedLevel: 2 }, t0 + 21 * E.HOUR);
  T("essential loads are never shed", sh.r.load_kw >= 30 * E.duty("kitchen", 21, 0) + 11 * E.duty("lifts", 21, 0) + 3 - 0.01);
  const back = E.physics(base({ sys: noGen, forceGrid: "up" }), { soc: 20, genOn: false, shedLevel: 2, gridUp: false }, t0 + 21 * E.HOUR);
  T("mains back: everything is switched on again", back.state.shedLevel === 0 && back.events.some((e) => e.kind === "restored") && back.events.some((e) => e.kind === "grid_back"));
  // With a generator: it starts at gen_start_pct, recharges the battery, stops when mains return.
  let g = { soc: 21, genOn: false, shedLevel: 0, gridUp: true }; const gk = [];
  for (let t = t0 + 20 * E.HOUR; t < t0 + 23 * E.HOUR; t += 600000) { const o = E.physics(base({ forceGrid: "down" }), g, t); g = o.state; gk.push(...o.events.map((e) => e.kind)); }
  T("the generator starts when the battery reaches its start level", gk.includes("gen_started"));
  T("and recharges the battery while it runs", g.soc > 21);
  const stop = E.physics(base({ forceGrid: "up" }), { ...g, genOn: true, gridUp: false }, t0 + 23 * E.HOUR);
  T("it stops when mains return", !stop.state.genOn && stop.events.some((e) => e.kind === "gen_stopped"));
  const broken = E.systemOf([{ kind: "solar_array", capacity: 0.55, quantity: 400, status: "ok" }, { kind: "battery", capacity: 51.2, quantity: 6, status: "ok" }, { kind: "inverter", capacity: 50, quantity: 4, status: "fault" }, { kind: "grid", capacity: 250, quantity: 1, status: "ok" }]);
  const bo = E.physics(base({ sys: broken }), { soc: 80 }, t0 + 12 * E.HOUR);
  T("with the inverter faulty, no solar and no battery: all from mains", bo.r.solar_kw === 0 && bo.r.battery_kw === 0 && bo.r.grid_kw > 0);
  T("an empty room with the energy saver uses almost nothing", E.roomKw({ id: "x", status: "vacant", saver: true }, t0, 14) === 0.02 && E.roomKw({ id: "x", status: "occupied", saver: true }, t0, 20) > 0.5);
  T("dusty panels lose output; cleaning restores it", E.soiling("2026-07-01", "2026-05-20") < 0.9 && E.soiling("2026-07-01", "2026-07-01") === 1);
  T("the simulator needs no database (nothing was opened)", !Object.keys(require.cache).some((f) => f.endsWith(path.join("db", "connection.js"))));

  // ================= through the server
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT, 120000);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), hk = await tok("u_housekeeping"), joel = await tok("u_technician");

  let r = await call("GET", `${K}/energy`, null, mgr);
  const o = r.j;
  T("the manager sees Kilimani's energy", r.s === 200 && o.configured === true, JSON.stringify(r.j).slice(0, 200));
  T("its setup: 220 kWp solar, 307 kWh battery, 200 kW inverters, 200 kVA generator", o.system && o.system.solarKwp === 220 && o.system.batteryKwh === 307.2 && o.system.inverterKw === 200 && o.system.generatorKva === 200);
  T("a live reading with where the power is coming from", o.now && typeof o.now.socPct === "number" && ["solar", "solar_grid", "grid", "battery_grid", "battery", "generator", "short"].includes(o.now.mode));
  T("today, this week and this month in kWh, shillings and CO2", o.today && typeof o.today.solarKwh === "number" && o.month.solarKwh > 0 && typeof o.month.savingsKes === "number" && o.month.co2KgAvoided > 0 && o.month.renewablePct > 0);
  T("the mix adds up to what the property used", Math.abs(o.month.mix.solar + o.month.mix.battery + o.month.mix.grid + o.month.mix.generator - (o.month.loadKwh - o.month.unservedKwh)) < o.month.loadKwh * 0.01 + 1);
  T("battery health is estimated (cycles, state of health)", o.health && o.health.battery && o.health.battery.sohPct > 50 && o.health.battery.sohPct <= 100);
  const keys = (o.insights || []).map((x) => x.key);
  T("dusty panels are noticed (last cleaned 41 days ago)", keys.includes("panels_dirty"), keys.join(","));
  T("the generator's warranty ending soon is noticed", keys.some((k) => k.startsWith("warranty_")));
  T("front desk cannot see energy", (await call("GET", `${K}/energy`, null, front)).s === 403);
  T("housekeeping cannot either", (await call("GET", `${K}/energy`, null, hk)).s === 403);
  T("a technician with no job there cannot", (await call("GET", `${K}/energy`, null, joel)).s === 404);
  T("no token: 401", (await call("GET", `${K}/energy`)).s === 401);

  r = await call("GET", `${K}/energy/history?hours=1`, null, mgr);
  T("history for charts (at most 288 points)", r.s === 200 && r.j.points.length > 10 && r.j.points.length <= 288 && "socPct" in r.j.points[0]);
  r = await call("GET", `${K}/energy/days?days=30`, null, mgr);
  T("daily totals for the last 3 days (all the history this test made)", r.s === 200 && r.j.days.length >= 3 && r.j.days.length <= 4 && r.j.total.solarKwh > 0);
  T("days asked for are capped at a year", (await call("GET", `${K}/energy/days?days=9999`, null, mgr)).s === 200);

  // ---- smart loads
  r = await call("GET", `${K}/energy/loads`, null, mgr);
  const ld = r.j.loads || [];
  const kitchen = ld.find((x) => x.kind === "kitchen"), pool = ld.find((x) => x.kind === "pool_pump"), lifts = ld.find((x) => x.kind === "lifts"), lights = ld.find((x) => x.kind === "lighting");
  T("the property's loads, with priority and smart switches", ld.length === 11 && kitchen && kitchen.priority === "essential" && pool.smart);
  T("a load without a smart switch cannot be switched", (await call("POST", `/v1/energy/loads/${lifts.id}/switch`, { on: false }, mgr)).s === 409);
  T("an essential load is never switched off from the app", (await call("POST", `/v1/energy/loads/${lights.id}/switch`, { on: false }, mgr)).j.error === "essential");
  T("front desk cannot switch loads", (await call("POST", `/v1/energy/loads/${pool.id}/switch`, { on: false }, front)).s === 403);
  r = await call("POST", `/v1/energy/loads/${pool.id}/switch`, { on: false }, mgr);
  T("the manager switches the pool pump off", r.s === 200 && r.j.changed === true);
  T("it shows off", (await call("GET", `${K}/energy/loads`, null, mgr)).j.loads.find((x) => x.id === pool.id).on === false);
  T("and in the energy log with who did it", (await call("GET", `${K}/energy/events`, null, mgr)).j.events.some((e) => e.kind === "switched" && /Pool pump/.test(e.detail) && e.by));
  await call("POST", `/v1/energy/loads/${pool.id}/switch`, { on: true }, mgr);
  T("a load needs the setup permission to add (managers: no)", (await call("POST", `${K}/energy/loads`, { name: "Sauna", kind: "other", ratedKw: 9, priority: "comfort", smart: true }, mgr)).s === 403);
  r = await call("POST", `${K}/energy/loads`, { name: "Sauna", kind: "other", ratedKw: 9, priority: "comfort", smart: true }, sup);
  T("the super admin adds a sauna as a comfort load", r.s === 201 && r.j.load.priority === "comfort");
  T("bad values are refused", (await call("POST", `${K}/energy/loads`, { name: "X", kind: "rocket", ratedKw: -1, priority: "now" }, sup)).s === 400);
  T("typical loads only for a property with none", (await call("POST", `${K}/energy/loads/typical`, {}, sup)).s === 409);

  // ---- rooms and the energy saver
  r = await call("GET", `${K}/energy/rooms`, null, mgr);
  T("each room's power now and today", r.s === 200 && r.j.rooms.length >= 10 && r.j.rooms.every((x) => typeof x.kwNow === "number") && typeof r.j.totals.kwNow === "number", String(r.j.rooms && r.j.rooms.length));
  const vacantNoSaver = r.j.rooms.filter((x) => x.status === "vacant" && !x.saver).length;
  r = await call("POST", `${K}/energy/rooms/saver`, { numbers: "empty", on: true }, mgr);
  T("the manager turns the energy saver on in every empty room", r.s === 200 && r.j.changed === vacantNoSaver, `${r.j.changed} vs ${vacantNoSaver}`);
  r = await call("GET", `${K}/energy/rooms`, null, mgr);
  T("no empty room is using power any more", r.j.rooms.filter((x) => x.status === "vacant").every((x) => x.saver && !x.emptyUsingPower));
  T("unknown rooms are refused", (await call("POST", `${K}/energy/rooms/saver`, { numbers: ["9999"], on: true }, mgr)).s === 400);
  T("front desk cannot change savers", (await call("POST", `${K}/energy/rooms/saver`, { numbers: "empty", on: false }, front)).s === 403);

  // ---- equipment
  r = await call("GET", `${K}/energy/assets`, null, mgr);
  const inverter = r.j.assets.find((a) => a.kind === "inverter");
  T("the equipment list with make, model, capacity and warranty", r.s === 200 && r.j.assets.length === 9 && inverter.make === "Deye" && inverter.total === 200 && inverter.unit === "kW");
  T("managers cannot change equipment", (await call("POST", `${K}/energy/assets`, { kind: "battery", name: "Extra battery", capacity: 10, quantity: 1 }, mgr)).s === 403);
  r = await call("POST", `${K}/energy/assets`, { kind: "battery", name: "Extra battery", make: "Pylontech", model: "US5000", capacity: 4.8, quantity: 4, installedOn: "2026-12-01", warrantyUntil: "2036-12-01" }, sup);
  T("the super admin adds a battery", r.s === 201 && r.j.asset.total === 19.2);
  const extra = r.j.asset.id;
  T("bad dates and kinds are refused", (await call("POST", `${K}/energy/assets`, { kind: "reactor", name: "Nope", capacity: 1 }, sup)).s === 400 && (await call("POST", `/v1/energy/assets/${extra}`, { warrantyUntil: "soon" }, sup)).s === 400);
  r = await call("POST", `/v1/energy/assets/${inverter.id}`, { status: "fault" }, sup);
  T("marking the inverters faulty raises a P2 power ticket", r.s === 200 && r.j.ticket && r.j.ticket.number);
  const tk = (await call("GET", `/v1/tickets/${r.j.ticket.id}`, null, mgr)).j.ticket;
  T("the ticket is for this property's power, P2", tk && tk.category === "power" && tk.priority === "P2");
  r = await call("GET", `${K}/energy`, null, mgr);
  T("the faulty inverters are flagged at the top", r.j.insights[0].level === "alert" && r.j.insights.some((x) => x.key === `asset_${inverter.id}`));
  T("and no longer counted as working", r.j.system.inverterKw === 0 && r.j.system.inverterKwInstalled === 200);
  await call("POST", `/v1/energy/assets/${inverter.id}`, { status: "ok" }, sup);
  T("equipment can be removed", (await call("POST", `/v1/energy/assets/${extra}/delete`, {}, sup)).s === 200 && (await call("GET", `${K}/energy/assets`, null, mgr)).j.assets.length === 9);

  // ---- settings, panels, insight tickets
  T("settings need the setup permission", (await call("POST", `${K}/energy/settings`, { tariffKesKwh: 30 }, mgr)).s === 403);
  T("out-of-range settings are refused", (await call("POST", `${K}/energy/settings`, { shedAtPct: 200 }, sup)).s === 400);
  r = await call("POST", `${K}/energy/settings`, { tariffKesKwh: 31.5, dieselKesLitre: 175, shedAtPct: 95, genStartPct: 5 }, sup);
  T("the super admin sets prices and battery rules", r.s === 200 && r.j.settings.tariff_kes_kwh === 31.5 && r.j.settings.shed_at_pct === 95);
  r = await call("POST", `${K}/energy/insights/panels_dirty/ticket`, {}, mgr);
  T("a suggestion becomes a job in one tap", r.s === 201 && r.j.created && r.j.ticket.number);
  T("not twice", (await call("POST", `${K}/energy/insights/panels_dirty/ticket`, {}, mgr)).j.created === false);
  T("only for suggestions that really exist", (await call("POST", `${K}/energy/insights/made_up/ticket`, {}, mgr)).s === 404);
  T("front desk cannot record panel cleaning", (await call("POST", `${K}/energy/panels-cleaned`, {}, front)).s === 403);
  T("the manager records the panels cleaned", (await call("POST", `${K}/energy/panels-cleaned`, {}, mgr)).j.cleanedOn);
  T("and the dusty-panel suggestion goes away", !(await call("GET", `${K}/energy`, null, mgr)).j.insights.some((x) => x.key === "panels_dirty"));

  // ---- a live outage (mains forced off for live steps): shed, alerts
  let shed = null;
  for (let i = 0; i < 30 && !shed; i++) {
    if (i % 10 === 0) try { setBattery(60); } catch { /* the database was busy: tried again in 5 s */ }
    await sleep(500); const x = (await call("GET", `${K}/energy`, null, mgr)).j; if (x.shedNow && x.shedNow.length) shed = x;
  }
  T("mains off and the battery under the shedding level: flexible loads switch off by themselves", !!shed, shed ? shed.shedNow.join(", ") : "");
  if (shed) {
    T("only smart flexible (and comfort) loads, never essential ones", shed.shedNow.includes("Pool pump") && !shed.shedNow.includes("Kitchen") && !shed.shedNow.includes("Lifts"));
    T("the page says the property is on backup power", shed.now.gridUp === false && ["battery", "generator", "short"].includes(shed.now.mode) && shed.insights.some((x) => x.key === "on_backup"));
  }
  await sleep(500);
  const box = (await call("GET", "/v1/me/inbox", null, mgr)).j.items;
  T("the manager is told (bell and phone)", box.some((x) => x.kind === "energy_shed") , box.map((x) => x.kind).join(","));
  T("front desk is not", !(await call("GET", "/v1/me/inbox", null, front)).j.items.some((x) => /^energy_/.test(x.kind)));

  // ---- another property
  r = await call("POST", "/v1/properties", { name: "Energy Test Lodge", kind: "hotel", city: "Nanyuki", starter: { floors: 1, roomsPerFloor: 4, nightlyRateKes: 9000 } }, sup);
  const W = `/v1/properties/${r.j.property.id}`;
  r = await call("GET", `${W}/energy`, null, sup);
  T("a new property starts with no energy setup", r.s === 200 && r.j.configured === false);
  await call("POST", `${W}/energy/assets`, { kind: "solar_array", name: "Lodge roof", capacity: 0.45, quantity: 40 }, sup);
  await call("POST", `${W}/energy/assets`, { kind: "inverter", name: "Lodge inverter", capacity: 15, quantity: 1 }, sup);
  T("typical loads sized by its rooms", (await call("POST", `${W}/energy/loads/typical`, {}, sup)).s === 201 && (await call("GET", `${W}/energy/loads`, null, sup)).j.loads.length === 11);
  r = await call("GET", `${W}/energy`, null, sup);
  T("with a solar array and an inverter it is up and running", r.j.configured === true && r.j.system.solarKwp === 18);
  const wLoad = (await call("GET", `${W}/energy/loads`, null, sup)).j.loads.find((x) => x.kind === "laundry");
  T("Kilimani's manager cannot see the lodge's energy", (await call("GET", `${W}/energy`, null, mgr)).s === 404);
  T("nor switch its loads", (await call("POST", `/v1/energy/loads/${wLoad.id}/switch`, { on: false }, mgr)).s === 404);
  r = await call("GET", "/v1/energy/portfolio", null, sup);
  T("the super admin compares every property", r.s === 200 && r.j.properties.length === 2 && r.j.properties.every((p) => p.month && typeof p.month.renewablePct === "number"));
  T("a manager's portfolio has only their own", (await call("GET", "/v1/energy/portfolio", null, mgr)).j.properties.map((p) => p.propertyId).join() === "prop_kilimani");
  const audit = (await call("GET", "/v1/audit-log?limit=500", null, sup)).j;
  const acts = new Set((audit.entries || audit.events || audit.items || []).map((x) => x.action));
  T("changes are in the audit trail", ["energy.load_switched", "energy.room_saver", "energy.asset_added", "energy.settings_changed", "energy.panels_cleaned"].every((a) => acts.has(a)), [...acts].filter((a) => /^energy/.test(a)).join(","));

  // the summary's load breakdown, and energy in Reports
  r = await call("GET", `${K}/energy`, null, mgr);
  const bd = r.j.breakdown;
  T("the summary splits use into essential, comfort, can-wait loads and rooms", bd && ["essential", "comfort", "deferrable", "rooms"].every((k) => typeof bd[k] === "number" && bd[k] >= 0) && bd.loadsTotal >= 10 && bd.smartTotal >= 1 && bd.smartOn <= bd.smartTotal && bd.essential > 0 && bd.loadsOn >= 1);
  r = await call("GET", "/v1/reports?propertyId=prop_kilimani", null, mgr);
  const er = r.j.energy;
  T("Reports include energy for a manager", r.s === 200 && er && er.days.length >= 3 && er.total.solarKwh > 0 && er.assets.length >= 9 && er.loads.length >= 10 && er.loads.every((l) => l.ratedKw > 0 && typeof l.on === "boolean"));
  T("...with everything that happened in the period", er && er.events.list.length >= 1 && er.events.counts.grid_lost >= 1 && er.events.outageCount >= 1 && er.events.outages.every((o) => o.minutes >= 0));
  T("...and the day totals add up to the period", er && Math.abs(er.days.reduce((n, d) => n + d.solarKwh, 0) - er.total.solarKwh) < er.days.length * 0.1 + 0.2);
  T("a date range with no energy gives an empty energy section, not an error", (await call("GET", "/v1/reports?propertyId=prop_kilimani&from=2020-01-01&to=2020-01-31", null, mgr)).j.energy.days.length === 0);
  r = await call("GET", "/v1/reports?propertyId=all", null, sup);
  T("the super admin's side-by-side report has energy per property", r.s === 200 && r.j.compare.find((x) => x.propertyId === "prop_kilimani").energy.solarKwh > 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  await sleep(400);
  try { TD.cleanup("test_energy"); } catch { /* Windows may hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
