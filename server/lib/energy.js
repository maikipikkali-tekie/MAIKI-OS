// Maiki Energy: how power moves through a property, every step (10 minutes by default).
//
// Until the inverter, battery and meters are connected (Modbus / the inverter's cloud API on the edge node), this
// SIMULATES them from the property's real setup: its solar arrays, batteries, inverters, generator and grid
// connection (energy_assets), its loads and which are switched on or shed (energy_loads), and its rooms (occupied
// rooms use more, empty rooms with the energy saver on use almost nothing). Weather, mains outages and noise are
// seeded per property and time, so the history is stable. The real version replaces only `physics()` inputs
// (solar, load, grid) with measurements; dispatch rules, totals, events, alerts and shedding stay as they are.
//
// Rules the simulated inverter follows (a typical hybrid inverter in "self-use" mode):
//   - Solar feeds the property first; surplus charges the battery; anything left is exported (if allowed) or curtailed.
//   - Mains on: the battery covers what solar can't, down to the reserve (kept for outages); the grid covers the rest.
//   - Mains off: the battery covers the property down to 10%. The generator starts at gen_start_pct (or straight away
//     with no usable battery), carries the property and recharges the battery, and stops when mains return or the
//     battery is back to gen_start_pct + 40.
//   - Load shedding with mains off and no generator running: below shed_at_pct the smart "deferrable" loads are
//     switched off (pool pump, laundry, EV charging…); below half of that the "comfort" ones too. Essential loads
//     are never shed. Everything comes back when mains or the generator return, or the battery recovers.
// The database is loaded on first use, so the simulator itself can be used (and tested) on its own.
const D = () => require("../db/connection");
const db = { get: (...a) => D().get(...a), all: (...a) => D().all(...a), run: (...a) => D().run(...a) };
const tenant = require("./tenant");
const { id: newId } = require("./ids");

const envNum = (k, d) => { const n = Number(process.env[k]); return Number.isFinite(n) && n > 0 ? n : d; };
const STEP = () => envNum("MAIKI_ENERGY_STEP_MS", 600000);
const BACKFILL_H = () => envNum("MAIKI_ENERGY_BACKFILL_HOURS", 90 * 24);
const KEEP_H = () => envNum("MAIKI_ENERGY_KEEP_HOURS", 8 * 24);
const HOUR = 3600000, DAY = 24 * HOUR, TZ = 3 * HOUR; // Nairobi, UTC+3, no daylight saving
const DIESEL_CO2_KG_L = 2.68;

// ------------------------------------------------------------------ time and seeded randomness
const local = (ms) => new Date(ms + TZ);
const dayOf = (ms) => local(ms).toISOString().slice(0, 10);
const hourOf = (ms) => { const d = local(ms); return d.getUTCHours() + d.getUTCMinutes() / 60; };
const midnight = (ymd) => Date.parse(ymd + "T00:00:00Z") - TZ;
/** A stable number in [0, 1) for these parts (FNV-1a + a murmur finaliser: fast, good enough for weather). */
function rnd(...parts) {
  let h = 0x811c9dc5;
  const s = parts.join("|");
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ------------------------------------------------------------------ the world outside
/** Clear-sky shape for Nairobi (sun up ~06:25, down ~18:45): 0 at night, 1 at noon. */
function clearSky(h) { const x = (h - 6.4) / 12.3; return x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x) ** 1.25; }
/** How clear the day is: the long and short rains (Mar–May, Oct–Dec) are cloudier. */
function sky(pid, day) { const m = Number(day.slice(5, 7)); const base = [3, 4, 5, 10, 11, 12].includes(m) ? 0.45 : 0.62; return base + (1 - base) * rnd(pid, day, "sky"); }
/** Dust on the panels: up to 18% lost, back to clean on the day they are washed (and every 60 days before records). */
function soiling(day, cleanedOn) {
  let d = cleanedOn ? Math.round((Date.parse(day) - Date.parse(cleanedOn)) / DAY) : 45;
  if (d < 0) d = ((d % 60) + 60) % 60;
  return 1 - Math.min(0.18, d * 0.003);
}
/** Mains outages, seeded per day: about 3 days in 10 have one (20–150 min), a few have two. */
function gridDown(pid, ms) {
  const day = dayOf(ms), m = hourOf(ms) * 60;
  for (let k = 0; k < 2; k++) {
    if (rnd(pid, day, "out", k) >= (k === 0 ? 0.3 : 0.08)) continue;
    const start = 360 + rnd(pid, day, "start", k) * 960, len = 20 + rnd(pid, day, "len", k) * 130;
    if (m >= start && m < start + len) return true;
  }
  return false;
}

// ------------------------------------------------------------------ what the property uses
/** Share of rated power each kind of load draws at this hour (sun 0..1 for heat and solar water heating). */
function duty(kind, h, sun, solarWater) {
  switch (kind) {
    case "kitchen": return h >= 6 && h < 10 ? 0.65 : h >= 11 && h < 14.5 ? 0.8 : h >= 18 && h < 22 ? 0.9 : 0.12;
    case "laundry": return h >= 8 && h < 17 ? 0.6 : 0.04;
    case "pool_pump": return h >= 9 && h < 17 ? 1 : 0;
    case "water_heating": return ((h >= 5 && h < 9) || (h >= 17 && h < 22) ? 0.75 : 0.2) * (solarWater ? 1 - 0.6 * sun : 1);
    case "hvac": return 0.25 + 0.45 * sun;
    case "lighting": return h >= 18.5 || h < 6.5 ? 0.85 : 0.12;
    case "lifts": return h >= 7 && h < 23 ? 0.3 : 0.06;
    case "ev_charging": return h >= 9 && h < 16 ? 0.55 : 0.08;
    case "water_pumps": return (h >= 5 && h < 8) || (h >= 17 && h < 19) ? 0.8 : 0.1;
    case "it_security": return 1;
    default: return 0.4;
  }
}
/** One room's power: occupied rooms by time of day; empty rooms tiny, unless the AC was left on and the saver is off. */
function roomKw(room, ms, h) {
  const day = dayOf(ms);
  switch (room.status) {
    case "occupied": return 0.25 + ((h >= 18 && h < 23.5) || (h >= 6 && h < 8.5) ? 0.55 : 0.2) + 0.25 * rnd(room.id, day, Math.floor(h));
    case "cleaning": return 0.35;
    case "maintenance": return 0.15;
    default: return room.saver ? 0.02 : rnd(room.id, day, Math.floor(h / 4), "ac") < 0.12 ? 0.9 : 0.06;
  }
}
/** Was this vacant room drawing power because something was left on? (the "empty room using power" flag) */
const leftOn = (room, ms) => room.status === "vacant" && !room.saver && rnd(room.id, dayOf(ms), Math.floor(hourOf(ms) / 4), "ac") < 0.12;

// ------------------------------------------------------------------ the system
/** Sum the property's equipment into what the simulator needs. Faulty or offline equipment does not work. */
function systemOf(assets) {
  const works = (a) => a.status === "ok" || a.status === "warning";
  const sum = (kind, f = 1, onlyWorking = true) => assets.filter((a) => a.kind === kind && (!onlyWorking || works(a))).reduce((n, a) => n + Number(a.capacity) * Number(a.quantity) * f, 0);
  const grid = assets.filter((a) => a.kind === "grid");
  return {
    solarKwp: +sum("solar_array").toFixed(2), solarKwpInstalled: +sum("solar_array", 1, false).toFixed(2),
    batteryKwh: +sum("battery").toFixed(2), batteryKwhInstalled: +sum("battery", 1, false).toFixed(2),
    inverterKw: +sum("inverter").toFixed(2), inverterKwInstalled: +sum("inverter", 1, false).toFixed(2),
    generatorKw: +sum("generator", 0.8).toFixed(2), generatorKva: +sum("generator", 1, false).toFixed(2),
    gridKva: +sum("grid", 1, false).toFixed(2), gridConnected: grid.some((a) => a.status !== "offline"),
    evChargers: assets.filter((a) => a.kind === "ev_charger").reduce((n, a) => n + Number(a.quantity), 0),
    solarWaterLitres: sum("solar_water_heater"),
    configured: assets.some((a) => ["solar_array", "battery", "inverter", "generator", "grid"].includes(a.kind)),
  };
}

/**
 * One step of physics + inverter decisions. Pure: same inputs, same answer.
 * ctx: { pid, sys, settings, loads: [{kind, rated, priority, smart, on}], rooms: [{id, status, saver}], forceGrid, stepMs }
 * state: { soc, genOn, shedLevel }  ->  returns { r (reading), state (next), events: [{kind, detail}] , roomKw: Map }
 */
function physics(ctx, state, t) {
  const { pid, sys, settings: s } = ctx;
  const dt = ctx.stepMs / HOUR;
  const h = hourOf(t + ctx.stepMs / 2), day = dayOf(t);
  const sun = clearSky(h), cloud = sky(pid, day) * (0.85 + 0.15 * rnd(pid, t, "n"));
  const inverterOk = sys.inverterKw > 0;
  const expected = sys.solarKwp * sun * cloud * 0.85;
  const solar = inverterOk ? Math.min(expected * soiling(day, s.panels_cleaned_on), sys.inverterKw) : 0;
  const gridUp = sys.gridConnected && (ctx.forceGrid === "down" ? false : ctx.forceGrid === "up" ? true : !gridDown(pid, t));

  // Shedding decided on the state at the start of the step.
  let shedLevel = state.shedLevel || 0;
  const shedAt = Number(s.shed_at_pct);
  if (gridUp || state.genOn || state.soc >= shedAt + 10) shedLevel = 0;
  else if (state.soc < shedAt / 2) shedLevel = 2;
  else if (state.soc < shedAt) shedLevel = Math.max(shedLevel, 1);
  const isShed = (l) => l.smart && ((shedLevel >= 1 && l.priority === "deferrable") || (shedLevel >= 2 && l.priority === "comfort"));

  let loadKw = 0, shedKw = 0;
  for (const l of ctx.loads) {
    const kw = l.rated * duty(l.kind, h, sun, sys.solarWaterLitres > 0);
    if (!l.on) continue;
    if (isShed(l)) { shedKw += kw; continue; }
    loadKw += kw;
  }
  const roomKwMap = new Map();
  for (const r of ctx.rooms) { const kw = roomKw(r, t, h); roomKwMap.set(r.id, kw); loadKw += kw; }

  // Generator: starts with mains off and the battery low (or no usable battery); stops when mains return or it has recharged.
  const cap = inverterOk ? sys.batteryKwh : 0;
  const genStart = Number(s.gen_start_pct);
  let genOn = state.genOn;
  if (sys.generatorKw <= 0 || gridUp) genOn = false;
  else if (!genOn && (cap <= 0 || state.soc <= genStart)) genOn = true;
  else if (genOn && cap > 0 && state.soc >= Math.min(95, genStart + 40)) genOn = false;

  const pMax = Math.min(cap * 0.5, inverterOk ? sys.inverterKw : 0);
  const socMin = gridUp ? Number(s.battery_reserve_pct) : 10;
  const room = cap > 0 ? Math.max(0, ((100 - state.soc) / 100) * cap / dt) : 0;
  const avail = cap > 0 ? Math.max(0, ((state.soc - socMin) / 100) * cap / dt) : 0;

  let charge = 0, dis = 0, gridKw = 0, genSupply = 0, genCharge = 0, curtailed = 0, unserved = 0;
  const net = solar - loadKw;
  const solarToLoad = Math.min(solar, loadKw);
  if (net >= 0) {
    charge = Math.min(net, pMax, room);
    const surplus = net - charge;
    if (gridUp && Number(s.export_allowed)) gridKw = -surplus; else curtailed = surplus;
  } else {
    const deficit = -net;
    if (gridUp) { dis = Math.min(deficit, pMax, avail); gridKw = deficit - dis; }
    else if (genOn) {
      genSupply = Math.min(sys.generatorKw, deficit);
      const rest = deficit - genSupply;
      dis = Math.min(rest, pMax, avail); unserved = rest - dis;
    } else { dis = Math.min(deficit, pMax, avail); unserved = deficit - dis; }
  }
  if (genOn) genCharge = Math.max(0, Math.min(sys.generatorKw - genSupply, pMax - charge, room - charge));
  // Mains on and the battery under its reserve: top it up gently from the grid, so an outage never starts empty.
  let gridCharge = 0;
  if (gridUp && cap > 0 && state.soc < Number(s.battery_reserve_pct) && dis === 0) {
    gridCharge = Math.max(0, Math.min(pMax * 0.4 - charge, room - charge, ((Number(s.battery_reserve_pct) - state.soc) / 100) * cap / dt));
    gridKw += gridCharge;
  }
  const battKw = charge + genCharge + gridCharge - dis;
  let soc = state.soc;
  if (cap > 0) soc += ((charge + genCharge + gridCharge) * dt * 0.95 - (dis * dt) / 0.95) / cap * 100;
  soc = Math.max(0, Math.min(100, soc));
  const genKw = genSupply + genCharge;

  const through = solar + Math.abs(battKw);
  const r = {
    at: new Date(t).toISOString(),
    solar_kw: +solar.toFixed(2), load_kw: +(loadKw).toFixed(2), battery_kw: +battKw.toFixed(2), soc_pct: +soc.toFixed(1),
    grid_kw: +gridKw.toFixed(2), gen_kw: +genKw.toFixed(2), grid_up: gridUp ? 1 : 0, curtailed_kw: +curtailed.toFixed(2), unserved_kw: +unserved.toFixed(2),
    inverter_temp_c: +(24 + 6 * sun + (inverterOk ? 32 * Math.min(1.3, through / sys.inverterKw) : 0) + 2 * rnd(pid, t, "it")).toFixed(1),
    battery_temp_c: +(23 + 3 * sun + (pMax > 0 ? 8 * Math.abs(battKw) / pMax : 0)).toFixed(1),
    shed_kw: +shedKw.toFixed(2),
  };
  const parts = { expected, solarToLoad, battToLoad: dis, genToLoad: genSupply, genToBatt: genCharge, gridToBatt: gridCharge, battIn: charge + genCharge + gridCharge, dt };

  const events = [];
  const was = state;
  if (sys.gridConnected && (was.gridUp ?? true) && !gridUp) events.push({ kind: "grid_lost", detail: `Mains power went off. Battery ${Math.round(soc)}%.` });
  if (sys.gridConnected && was.gridUp === false && gridUp) events.push({ kind: "grid_back", detail: "Mains power is back." });
  if (!was.genOn && genOn) events.push({ kind: "gen_started", detail: `Generator started (battery ${Math.round(state.soc)}%).` });
  if (was.genOn && !genOn) events.push({ kind: "gen_stopped", detail: gridUp ? "Generator stopped: mains are back." : `Generator stopped: battery recharged to ${Math.round(soc)}%.` });
  if ((was.shedLevel || 0) < shedLevel) events.push({ kind: "shed", level: shedLevel, detail: shedLevel >= 2 ? `Battery ${Math.round(state.soc)}%: comfort loads switched off too.` : `Battery ${Math.round(state.soc)}%: flexible loads switched off to save the battery.` });
  if ((was.shedLevel || 0) > 0 && shedLevel === 0) events.push({ kind: "restored", detail: "Switched-off loads are back on." });
  if (!gridUp && !genOn && cap > 0 && soc < 15 && (was.soc ?? 100) >= 15) events.push({ kind: "battery_low", detail: `Battery down to ${Math.round(soc)}% with mains off${sys.generatorKw > 0 ? "" : " and no generator"}.` });
  if (unserved > 2 && !(was.unserved > 2)) events.push({ kind: "blackout", detail: "Not enough power: part of the property is without power." });
  if (r.inverter_temp_c >= 70 && (was.invTemp ?? 0) < 70) events.push({ kind: "inverter_hot", detail: `Inverter at ${r.inverter_temp_c} °C.` });

  return { r, parts, roomKw: roomKwMap, events, state: { soc, genOn, shedLevel, gridUp, unserved, invTemp: r.inverter_temp_c } };
}

// ------------------------------------------------------------------ daily totals
const DAY_FIELDS = ["solar_kwh", "load_kwh", "grid_in_kwh", "grid_out_kwh", "gen_kwh", "gen_litres", "gen_minutes", "batt_in_kwh", "batt_out_kwh",
  "curtailed_kwh", "unserved_kwh", "outage_minutes", "expected_solar_kwh", "solar_to_load_kwh", "batt_to_load_kwh", "gen_to_load_kwh", "gen_to_batt_kwh", "grid_to_batt_kwh"];
function emptyDay() { const d = { peak_kw: 0, min_soc: 100 }; for (const f of DAY_FIELDS) d[f] = 0; return d; }
function addToDay(d, r, p, s, stepMs) {
  const dt = p.dt, mins = stepMs / 60000;
  d.solar_kwh += r.solar_kw * dt; d.load_kwh += r.load_kw * dt;
  if (r.grid_kw > 0) d.grid_in_kwh += r.grid_kw * dt; else d.grid_out_kwh += -r.grid_kw * dt;
  d.gen_kwh += r.gen_kw * dt; d.gen_litres += r.gen_kw * dt * Number(s.gen_litres_per_kwh);
  if (r.gen_kw > 0) d.gen_minutes += mins;
  d.batt_in_kwh += p.battIn * dt; d.batt_out_kwh += p.battToLoad * dt;
  d.curtailed_kwh += r.curtailed_kw * dt; d.unserved_kwh += r.unserved_kw * dt;
  if (!r.grid_up) d.outage_minutes += mins;
  d.expected_solar_kwh += p.expected * dt;
  d.solar_to_load_kwh += p.solarToLoad * dt; d.batt_to_load_kwh += p.battToLoad * dt; d.gen_to_load_kwh += p.genToLoad * dt; d.gen_to_batt_kwh += p.genToBatt * dt; d.grid_to_batt_kwh += p.gridToBatt * dt;
  d.peak_kw = Math.max(d.peak_kw, r.load_kw); d.min_soc = Math.min(d.min_soc, r.soc_pct);
}
async function saveDay(pid, day, add) {
  const old = await db.get("SELECT * FROM energy_days WHERE property_id = ? AND day = ?", [pid, day]);
  const v = {};
  for (const f of DAY_FIELDS) v[f] = (old ? Number(old[f]) : 0) + add[f];
  v.peak_kw = Math.max(old ? Number(old.peak_kw) : 0, add.peak_kw);
  v.min_soc = Math.min(old ? Number(old.min_soc) : 100, add.min_soc);
  const round = (f) => (f === "gen_minutes" || f === "outage_minutes" ? Math.round(v[f]) : +v[f].toFixed(3));
  const cols = [...DAY_FIELDS, "peak_kw", "min_soc"];
  if (old) await db.run(`UPDATE energy_days SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE property_id = ? AND day = ?`, [...cols.map(round), pid, day]);
  else await db.run(`INSERT INTO energy_days (property_id, day, ${cols.join(", ")}) VALUES (?, ?, ${cols.map(() => "?").join(", ")})`, [pid, day, ...cols.map(round)]);
}

// ------------------------------------------------------------------ loading a property
const DEFAULT_SETTINGS = { tariff_kes_kwh: 28, export_kes_kwh: 0, diesel_kes_litre: 180, gen_litres_per_kwh: 0.3, battery_reserve_pct: 40, shed_at_pct: 35,
  gen_start_pct: 20, grid_co2_kg_kwh: 0.47, grid_renewable_pct: 90, export_allowed: 0, panels_cleaned_on: null };
async function settingsOf(pid) {
  const s = await db.get("SELECT * FROM energy_settings WHERE property_id = ?", [pid]);
  const out = { ...DEFAULT_SETTINGS };
  if (s) for (const k of Object.keys(DEFAULT_SETTINGS)) if (s[k] !== null && s[k] !== undefined) out[k] = k === "panels_cleaned_on" ? String(s[k]).slice(0, 10) : Number(s[k]);
  return out;
}
const assetsOf = (pid) => db.all("SELECT * FROM energy_assets WHERE property_id = ? AND removed_at IS NULL ORDER BY created_at", [pid]);
const loadsOf = (pid) => db.all("SELECT * FROM energy_loads WHERE property_id = ? AND removed_at IS NULL ORDER BY CASE priority WHEN 'essential' THEN 0 WHEN 'comfort' THEN 1 ELSE 2 END, name", [pid]);
async function roomsOf(pid) {
  const rows = await db.all("SELECT r.id, r.number, r.floor, r.status, e.saver_on, e.kw_now, e.kwh_today, e.day FROM rooms r LEFT JOIN room_energy e ON e.room_id = r.id WHERE r.property_id = ? ORDER BY r.number", [pid]);
  return rows.map((r) => ({ id: r.id, number: r.number, floor: Number(r.floor), status: r.status, saver: Number(r.saver_on) === 1, kwNow: Number(r.kw_now || 0), kwhToday: Number(r.kwh_today || 0), day: r.day || null }));
}
async function context(pid) {
  const [assets, loads, settings, rooms] = await Promise.all([assetsOf(pid), loadsOf(pid), settingsOf(pid), roomsOf(pid)]);
  const sys = systemOf(assets);
  const forceGrid = ["up", "down"].includes(process.env.MAIKI_ENERGY_SIM_GRID) ? process.env.MAIKI_ENERGY_SIM_GRID : null;
  return {
    pid, sys, settings, assets, rooms, stepMs: STEP(), forceGrid,
    loads: loads.map((l) => ({ id: l.id, kind: l.kind, rated: Number(l.rated_kw), priority: l.priority, smart: Number(l.smart) === 1, on: Number(l.is_on) === 1, name: l.name })),
  };
}

// ------------------------------------------------------------------ catching up (the simulator's clock)
const running = new Map();
/** Bring a property's readings up to now. Safe to call often and from many places: one run per property at a time. */
function catchUp(pid, now = Date.now()) {
  if (!require("./nova").simulated(pid)) return Promise.resolve();
  if (running.has(pid)) return running.get(pid);
  const p = Promise.resolve(tenant.narrow(pid, () => run(pid, now))).finally(() => running.delete(pid));
  running.set(pid, p);
  return p;
}

async function run(pid, now) {
  const ctx = await context(pid);
  if (!ctx.sys.configured) return { steps: 0 };
  const step = ctx.stepMs;
  const nowStep = Math.floor(now / step) * step;
  const last = await db.get("SELECT * FROM energy_readings WHERE property_id = ? ORDER BY at DESC LIMIT 1", [pid]);
  let start, state, backfill = false;
  if (!last) {
    backfill = true;
    start = Math.floor((nowStep - BACKFILL_H() * HOUR) / step) * step;
    state = { soc: 70, genOn: false, shedLevel: 0, gridUp: undefined };
  } else {
    const lastAt = new Date(last.at).getTime();
    start = lastAt + step;
    if (start > nowStep) return { steps: 0 };
    // After a long stop, carry on from two days ago rather than replaying weeks.
    if (nowStep - start > 2 * DAY) start = Math.floor((nowStep - 2 * DAY) / step) * step;
    const shedNow = ctx.loads.some((l) => l.smart && l.priority === "deferrable") ? (await db.get("SELECT MAX(shed) AS s FROM energy_loads WHERE property_id = ? AND removed_at IS NULL", [pid]))?.s : 0;
    state = { soc: Number(last.soc_pct), genOn: Number(last.gen_kw) > 0, shedLevel: Number(shedNow || 0) > 0 ? 1 : 0, gridUp: Number(last.grid_up) === 1, unserved: Number(last.unserved_kw), invTemp: Number(last.inverter_temp_c) };
  }
  // Simulated history uses the rooms as they are now (the past occupancy is not recorded per step).
  if (backfill) ctx.forceGrid = null;
  const keepFrom = nowStep - KEEP_H() * HOUR;
  const eventsFrom = nowStep - 60 * DAY;
  const liveFrom = backfill ? Infinity : nowStep - 30 * 60000; // only fresh events alert people
  const today = dayOf(now);
  const readings = [], days = new Map(), events = [], alerts = [];
  const roomToday = new Map(); let roomKwNow = null;
  let steps = 0;
  const liveForce = ctx.forceGrid; ctx.forceGrid = null;
  for (let t = start; t <= nowStep; t += step) {
    ctx.forceGrid = backfill ? null : liveForce;
    const out = physics(ctx, state, t);
    state = out.state; steps++;
    if (t >= keepFrom) readings.push(out.r);
    const day = dayOf(t);
    if (!days.has(day)) days.set(day, emptyDay());
    addToDay(days.get(day), out.r, out.parts, ctx.settings, step);
    if (day === today) for (const [rid, kw] of out.roomKw) roomToday.set(rid, (roomToday.get(rid) || 0) + kw * out.parts.dt);
    roomKwNow = out.roomKw;
    for (const e of out.events) {
      if (t >= eventsFrom) events.push({ ...e, at: out.r.at });
      if (t >= liveFrom) alerts.push({ ...e, at: out.r.at, reading: out.r });
    }
  }
  // Save: readings (in chunks), daily totals, events, rooms, shedding.
  const cols = ["id", "property_id", "at", "solar_kw", "load_kw", "battery_kw", "soc_pct", "grid_kw", "gen_kw", "grid_up", "curtailed_kw", "unserved_kw", "inverter_temp_c", "battery_temp_c", "shed_kw"];
  for (let i = 0; i < readings.length; i += 100) {
    const chunk = readings.slice(i, i + 100);
    try {
      await db.run(`INSERT INTO energy_readings (${cols.join(", ")}) VALUES ${chunk.map(() => `(${cols.map(() => "?").join(", ")})`).join(", ")}`,
        chunk.flatMap((r) => [newId("enr"), pid, ...cols.slice(2).map((c) => r[c])]));
    } catch (e) {
      if (!/unique|duplicate/i.test(e.message)) throw e;
      return { steps: 0 }; // another server got there first
    }
  }
  for (const [day, add] of days) await saveDay(pid, day, add);
  for (let i = 0; i < events.length; i += 100) {
    const chunk = events.slice(i, i + 100);
    await db.run(`INSERT INTO energy_events (id, property_id, at, kind, detail, actor) VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?)").join(", ")}`,
      chunk.flatMap((e) => [newId("ene"), pid, e.at, e.kind, e.detail, "system"]));
  }
  await saveRooms(pid, ctx.rooms, roomKwNow, roomToday, today, !backfill);
  await applyShedding(pid, ctx, state.shedLevel);
  await db.run("DELETE FROM energy_readings WHERE property_id = ? AND at < ?", [pid, new Date(keepFrom).toISOString()]);
  if (Math.random() < 0.02) await db.run("DELETE FROM energy_events WHERE property_id = ? AND at < ?", [pid, new Date(eventsFrom).toISOString()]);
  if (alerts.length) await raiseAlerts(pid, ctx, alerts, state);
  if (!backfill) { try { require("./events").publish({ type: "energy", propertyId: pid }); } catch { /* live updates are optional */ } }
  return { steps, backfill };
}

async function saveRooms(pid, rooms, kwNow, today, ymd, carry) {
  if (!kwNow) return;
  const at = new Date().toISOString();
  for (const r of rooms) {
    const add = today.get(r.id) || 0;
    const base = carry && r.day === ymd ? r.kwhToday : 0;
    const kw = +(kwNow.get(r.id) || 0).toFixed(2), kwh = +(base + add).toFixed(3);
    const ch = await db.run("UPDATE room_energy SET kw_now = ?, kwh_today = ?, day = ?, updated_at = ? WHERE room_id = ?", [kw, kwh, ymd, at, r.id]);
    if (!ch.changes) await db.run("INSERT INTO room_energy (room_id, property_id, saver_on, kw_now, kwh_today, day, updated_at) VALUES (?, ?, 0, ?, ?, ?, ?)", [r.id, pid, kw, kwh, ymd, at]);
  }
}

/** Mark which smart loads are shed now (so the page shows it and the real controller would switch them). */
async function applyShedding(pid, ctx, level) {
  for (const l of ctx.loads) {
    const shed = l.smart && ((level >= 1 && l.priority === "deferrable") || (level >= 2 && l.priority === "comfort")) ? 1 : 0;
    await db.run("UPDATE energy_loads SET shed = ? WHERE id = ? AND shed <> ?", [shed, l.id, shed]);
  }
}

/** Fresh events tell people: the managers' inbox (and phones), and a ticket when the property is at risk. */
async function raiseAlerts(pid, ctx, alerts, state) {
  const managers = (await db.all("SELECT id FROM users WHERE property_id = ? AND role IN ('manager','admin') AND disabled_at IS NULL", [pid])).map((u) => u.id);
  const inbox = require("./inbox");
  const sup = require("../db/support");
  for (const a of alerts) {
    const key = `energy:${a.kind}:${a.at}`;
    if (a.kind === "grid_lost") {
      const hrs = autonomyHours(ctx.sys, a.reading);
      await inbox.add(managers, { propertyId: pid, kind: "energy_grid_lost", title: `Mains power is off. ${ctx.sys.batteryKwh > 0 ? `Running on battery (${Math.round(a.reading.soc_pct)}%${hrs !== null ? `, about ${fmtHours(hrs)}` : ""}).` : ctx.sys.generatorKw > 0 ? "Generator starting." : "No backup power."}`, link: "#/energy", dedupeKey: key });
    } else if (a.kind === "shed") {
      const names = ctx.loads.filter((l) => l.smart && (l.priority === "deferrable" || (a.level >= 2 && l.priority === "comfort"))).map((l) => l.name.toLowerCase());
      await inbox.add(managers, { propertyId: pid, kind: "energy_shed", title: `Saving the battery: switched off ${names.slice(0, 4).join(", ") || "flexible loads"}`, link: "#/energy", dedupeKey: key });
    } else if (a.kind === "restored") {
      await inbox.add(managers, { propertyId: pid, kind: "energy_restored", title: "Power is fine again: switched-off loads are back on", link: "#/energy", dedupeKey: key });
    } else if (a.kind === "battery_low" || a.kind === "blackout") {
      await sup.raiseMonitoringTicket({ propertyId: pid, category: "power", priority: "P1",
        title: a.kind === "blackout" ? "Power: part of the property has no power" : "Power: battery nearly empty during a mains outage",
        description: `${a.detail}\n\nRaised automatically by Maiki Energy.` });
    } else if (a.kind === "inverter_hot") {
      await sup.raiseMonitoringTicket({ propertyId: pid, category: "power", priority: "P3", title: "Power: inverter running hot", description: `${a.detail} Check the ventilation and fans around the inverter.\n\nRaised automatically by Maiki Energy.` });
    }
  }
  void state;
}

/** Hours the battery would carry the property at this moment's net use, or null (no battery / solar covers it). */
function autonomyHours(sys, r) {
  if (!r || sys.batteryKwh <= 0) return null;
  const usable = Math.max(0, ((Number(r.soc_pct) - 10) / 100) * sys.batteryKwh);
  const net = Number(r.load_kw) - Number(r.solar_kw);
  if (net <= 0.5) return null;
  return usable / net;
}
const fmtHours = (h) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 10 ? `${Math.floor(h)} h ${Math.round((h % 1) * 60)} min` : `${Math.round(h)} h`);

/** Every property with equipment, caught up (the background loop in server.js). */
async function tickAll(now = Date.now()) {
  const props = await db.all("SELECT DISTINCT property_id FROM energy_assets WHERE removed_at IS NULL");
  for (const p of props) {
    try { await catchUp(p.property_id, now); } catch (e) { console.error("[energy]", p.property_id, e.message); }
  }
}

module.exports = { physics, systemOf, catchUp, tickAll, context, settingsOf, assetsOf, loadsOf, roomsOf, duty, roomKw, leftOn, clearSky, sky, soiling, gridDown,
  dayOf, hourOf, midnight, autonomyHours, fmtHours, DEFAULT_SETTINGS, DIESEL_CO2_KG_L, STEP, KEEP_H, rnd, HOUR, DAY };
