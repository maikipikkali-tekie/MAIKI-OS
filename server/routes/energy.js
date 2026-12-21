// Maiki Energy API: solar, battery, inverter, generator and grid; the loads and rooms they power; money and carbon.
//
// Permissions: "energy.view" to see, "energy.control" to switch smart loads, room energy savers and record panel
// cleaning, "energy.setup" (plus a fresh sign-in) to change equipment, loads and prices. Every change is audited.
// Essential loads (kitchen, lifts, security…) can never be switched off from the app.
const scope = require("../lib/scope");
const db = require("../db/connection");
const repo = require("../db/repository");
const sup = require("../db/support");
const E = require("../lib/energy");
const nova = require("../lib/nova");
const { requireAuth } = require("../lib/auth");
const stepup = require("../lib/stepup");
const perms = require("../lib/permissions");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");
const { id: newId } = require("../lib/ids");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const num = (v) => (v === null || v === undefined ? null : Number(v));
const r1 = (v) => Math.round(Number(v) * 10) / 10;
const r0 = (v) => Math.round(Number(v));
const qs = (req) => new URL(req.url, "http://x").searchParams;

const ASSET_KINDS = ["solar_array", "battery", "inverter", "generator", "grid", "ev_charger", "solar_water_heater", "meter"];
const ASSET_UNITS = { solar_array: "kWp", battery: "kWh", inverter: "kW", generator: "kVA", grid: "kVA", ev_charger: "kW", solar_water_heater: "litres", meter: "" };
const ASSET_STATUS = ["ok", "warning", "fault", "offline"];
const LOAD_KINDS = ["kitchen", "laundry", "pool_pump", "water_heating", "hvac", "lighting", "lifts", "ev_charging", "water_pumps", "it_security", "other"];
const PRIORITIES = ["essential", "comfort", "deferrable"];

/** Signed in, allowed, and the property is theirs. POSTs with "setup" need a fresh sign-in. */
function allowed(req, res, propertyId, perm) {
  const auth = requireAuth(req, res); if (!auth) return null;
  if (!perms.can(auth, perm)) throw new HttpError(403, "forbidden", perm === "energy.view" ? "your role cannot see energy" : "your role cannot change this");
  if (propertyId && !scope.canReach(auth, propertyId)) throw new HttpError(404, "not_found");
  if (req.method === "POST" && perm === "energy.setup") stepup.requireFresh(auth);
  return auth;
}
/** A row by id that belongs to a property the caller can reach (else 404, never "it exists elsewhere"). */
async function owned(table, id, auth) {
  const row = await db.get(`SELECT * FROM ${table} WHERE id = ? AND removed_at IS NULL`, [String(id)]);
  if (!row || !scope.canReach(auth, row.property_id)) throw new HttpError(404, "not_found");
  return row;
}

// ------------------------------------------------------------------ shapes
function shapeReading(r, sys) {
  if (!r) return null;
  const x = {
    at: new Date(r.at).toISOString(), solarKw: num(r.solar_kw), loadKw: num(r.load_kw), batteryKw: num(r.battery_kw), socPct: num(r.soc_pct),
    gridKw: num(r.grid_kw), genKw: num(r.gen_kw), gridUp: Number(r.grid_up) === 1, curtailedKw: num(r.curtailed_kw), unservedKw: num(r.unserved_kw),
    shedKw: num(r.shed_kw), inverterTempC: num(r.inverter_temp_c), batteryTempC: num(r.battery_temp_c),
  };
  if (sys) {
    const hrs = E.autonomyHours(sys, r);
    x.autonomyHours = hrs === null ? null : r1(hrs);
    x.mode = x.unservedKw > 2 ? "short" : !x.gridUp && x.genKw > 0 ? "generator" : !x.gridUp && sys.gridConnected ? "battery" : x.solarKw >= x.loadKw * 0.98 && x.solarKw > 0 ? "solar" : x.solarKw > 0.5 ? "solar_grid" : x.batteryKw < -0.5 ? "battery_grid" : "grid";
  }
  return x;
}

/** One day (or a sum of days) with money and carbon worked out from this property's prices. */
function derive(d, s) {
  const g = (k) => Number(d[k] || 0);
  const served = Math.max(0.001, g("load_kwh") - g("unserved_kwh"));
  const battIn = g("batt_in_kwh");
  const fromSolarIntoBattery = battIn > 0 ? Math.max(0, battIn - g("gen_to_batt_kwh") - g("grid_to_batt_kwh")) / battIn : 1;
  const renewBatt = battIn > 0 ? (Math.max(0, battIn - g("gen_to_batt_kwh") - g("grid_to_batt_kwh")) + g("grid_to_batt_kwh") * s.grid_renewable_pct / 100) / battIn : 1;
  const solarUsed = g("solar_to_load_kwh") + g("batt_to_load_kwh") * fromSolarIntoBattery;
  const gridToLoad = Math.max(0, g("grid_in_kwh") - g("grid_to_batt_kwh"));
  const renewable = g("solar_to_load_kwh") + g("batt_to_load_kwh") * renewBatt + gridToLoad * s.grid_renewable_pct / 100;
  const cost = g("grid_in_kwh") * s.tariff_kes_kwh + g("gen_litres") * s.diesel_kes_litre - g("grid_out_kwh") * s.export_kes_kwh;
  const baseline = served * s.tariff_kes_kwh;
  const co2Emitted = g("grid_in_kwh") * s.grid_co2_kg_kwh + g("gen_litres") * E.DIESEL_CO2_KG_L;
  const co2Avoided = (solarUsed + g("grid_out_kwh")) * s.grid_co2_kg_kwh;
  return {
    day: d.day || undefined,
    solarKwh: r1(g("solar_kwh")), expectedSolarKwh: r1(g("expected_solar_kwh")), loadKwh: r1(g("load_kwh")),
    gridInKwh: r1(g("grid_in_kwh")), gridOutKwh: r1(g("grid_out_kwh")), genKwh: r1(g("gen_kwh")), genLitres: r1(g("gen_litres")), genMinutes: r0(g("gen_minutes")),
    batteryInKwh: r1(battIn), batteryOutKwh: r1(g("batt_out_kwh")), curtailedKwh: r1(g("curtailed_kwh")), unservedKwh: r1(g("unserved_kwh")),
    outageMinutes: r0(g("outage_minutes")), peakKw: r1(g("peak_kw")), minSocPct: d.min_soc === undefined ? null : r0(g("min_soc")),
    // Where the property's power came from (kWh delivered to it).
    mix: { solar: r1(g("solar_to_load_kwh")), battery: r1(g("batt_to_load_kwh")), generator: r1(g("gen_to_load_kwh")), grid: r1(gridToLoad) },
    selfSufficiencyPct: r0((solarUsed / served) * 100),
    renewablePct: r0((renewable / served) * 100),
    costKes: r0(cost), withoutSolarKes: r0(baseline), savingsKes: r0(baseline - cost), dieselKes: r0(g("gen_litres") * s.diesel_kes_litre),
    co2KgEmitted: r0(co2Emitted), co2KgAvoided: r0(co2Avoided),
    // A tree absorbs about 22 kg of CO2 a year.
    treesYear: r1(co2Avoided / 22),
  };
}
function sumDays(rows) {
  const out = { min_soc: 100, peak_kw: 0 };
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) if (k !== "property_id" && k !== "day" && k !== "min_soc" && k !== "peak_kw") out[k] = (out[k] || 0) + Number(v || 0);
    out.min_soc = Math.min(out.min_soc, Number(r.min_soc)); out.peak_kw = Math.max(out.peak_kw, Number(r.peak_kw));
  }
  return out;
}
function shapeAsset(a) {
  return {
    id: a.id, kind: a.kind, name: a.name, make: a.make || "", model: a.model || "", capacity: num(a.capacity), quantity: Number(a.quantity),
    total: r1(Number(a.capacity) * Number(a.quantity) * 100) / 100, unit: ASSET_UNITS[a.kind], serial: a.serial || "",
    installedOn: a.installed_on || null, warrantyUntil: a.warranty_until || null, status: a.status, notes: a.notes || "",
  };
}

// ------------------------------------------------------------------ insights
const today = () => E.dayOf(Date.now());
const plusDays = (ymd, n) => new Date(Date.parse(ymd + "T00:00:00Z") + n * E.DAY).toISOString().slice(0, 10);

/**
 * Things worth doing, worked out from the readings. Each has a stable key; some offer an action the page can take
 * ("raise a job", "turn on the energy saver", "panels cleaned"). Highest first.
 */
function insights({ sys, settings: s, assets, week, yesterday, now, rooms, loads, battery }) {
  const out = [];
  const add = (x) => out.push(x);
  const k = (v) => Math.round(v).toLocaleString("en-GB");
  if (now && now.unservedKw > 2) add({ key: "short", level: "alert", title: `Not enough power right now: about ${r0(now.unservedKw)} kW is not being supplied`, detail: "Part of the property is without power. Check the generator and switch off what can wait." });
  if (now && !now.gridUp && sys.gridConnected) add({ key: "on_backup", level: "alert", title: now.genKw > 0 ? "Mains are off: running on the generator" : `Mains are off: running on the battery (${r0(now.socPct)}%)`, detail: now.autonomyHours !== null && now.genKw === 0 ? `At this use the battery lasts about ${E.fmtHours(now.autonomyHours)}.` : "Flexible loads are switched off automatically if the battery runs low." });
  // Dirty panels: the last 7 days' yield against what clean panels would have made.
  const justCleaned = s.panels_cleaned_on && (Date.parse(today()) - Date.parse(s.panels_cleaned_on)) / E.DAY < 3;
  if (week && week.expected_solar_kwh > 20 && !justCleaned) {
    const lost = Number(week.expected_solar_kwh) - Number(week.solar_kwh);
    const pct = (lost / Number(week.expected_solar_kwh)) * 100;
    if (pct >= 6) add({ key: "panels_dirty", level: "warn", title: `Clean the solar panels: about ${r0(pct)}% of their output is lost to dust`, detail: `That is roughly ${k(lost)} kWh (KES ${k(lost * s.tariff_kes_kwh)}) in the last 7 days.${s.panels_cleaned_on ? ` Last cleaned ${s.panels_cleaned_on}.` : ""}`, actions: ["panels_cleaned", "ticket"] });
  }
  if (yesterday && Number(yesterday.curtailed_kwh) > 15) {
    const flex = loads.filter((l) => l.smart && l.priority === "deferrable").map((l) => l.name.toLowerCase());
    add({ key: "use_the_sun", level: "info", title: `${k(yesterday.curtailed_kwh)} kWh of sunshine went unused yesterday`, detail: `The battery was full. Run ${flex.slice(0, 3).join(", ") || "laundry and pumps"} between 10:00 and 15:00 to use it (worth about KES ${k(yesterday.curtailed_kwh * s.tariff_kes_kwh)}).` });
  }
  const empty = rooms.filter((r) => r.status === "vacant" && !r.saver && r.kwNow >= 0.3);
  if (empty.length) add({ key: "empty_rooms", level: "warn", title: `${empty.length} empty room${empty.length === 1 ? " is" : "s are"} using power`, detail: `Rooms ${empty.slice(0, 6).map((r) => r.number).join(", ")}${empty.length > 6 ? "…" : ""}: about ${r1(empty.reduce((n, r) => n + r.kwNow, 0))} kW, probably AC or lights left on. The energy saver switches them off while a room is empty.`, actions: ["room_savers"] });
  const noSaver = rooms.filter((r) => r.status === "vacant" && !r.saver).length;
  if (!empty.length && noSaver >= 5) add({ key: "savers", level: "info", title: `Turn on the energy saver in ${noSaver} empty rooms`, detail: "AC and water heaters switch off while a room is empty and come back when it is booked or checked in.", actions: ["room_savers"] });
  if (week && Number(week.gen_minutes) > 0) add({ key: "generator", level: "info", title: `The generator ran ${E.fmtHours(Number(week.gen_minutes) / 60)} in the last 7 days`, detail: `${k(week.gen_litres)} litres of diesel, about KES ${k(Number(week.gen_litres) * s.diesel_kes_litre)}, and ${k(Number(week.gen_litres) * E.DIESEL_CO2_KG_L)} kg of CO2.` });
  if (week && Number(week.unserved_kwh) > 1) add({ key: "short_week", level: "warn", title: "There was not enough power at times this week", detail: `${k(week.unserved_kwh)} kWh could not be supplied during outages. A bigger battery or generator, or more loads marked "can wait", would cover it.`, actions: ["ticket"] });
  if (battery && battery.sohPct !== null && battery.sohPct < 85) add({ key: "battery_health", level: "warn", title: `Battery health is ${battery.sohPct}%`, detail: "It holds noticeably less than when new. Plan a check with the installer.", actions: ["ticket"] });
  if (now && now.inverterTempC >= 65) add({ key: "inverter_hot", level: "warn", title: `Inverter running warm (${r0(now.inverterTempC)} °C)`, detail: "Check the fans and that nothing blocks the air around it.", actions: ["ticket"] });
  for (const a of assets) {
    if (a.status === "fault" || a.status === "offline") add({ key: `asset_${a.id}`, level: "alert", title: `${a.name} is ${a.status === "fault" ? "reporting a fault" : "offline"}`, detail: `${a.make} ${a.model}`.trim() || "Check it on site.", actions: ["ticket"] });
    if (a.warranty_until) {
      const days = Math.round((Date.parse(a.warranty_until) - Date.parse(today())) / E.DAY);
      if (days >= 0 && days <= 90) add({ key: `warranty_${a.id}`, level: "info", title: `${a.name}: warranty ends in ${days} day${days === 1 ? "" : "s"}`, detail: `On ${a.warranty_until}. Book a service check while it is still covered.`, actions: ["ticket"] });
    }
  }
  if (sys.gridKva > 0 && week && Number(week.peak_kw) > sys.gridKva * 0.8 * 0.9) add({ key: "peak", level: "info", title: `Peak use (${r0(week.peak_kw)} kW) is close to the mains supply limit`, detail: `The connection is ${sys.gridKva} kVA. Spread heavy loads (laundry, EV charging, water heating) through the day.` });
  const order = { alert: 0, warn: 1, info: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}
/** Ticket text for an insight's "Raise a job" (fixed wording: the caller only names the insight). */
function ticketFor(ins) {
  const prio = ins.level === "alert" ? "P2" : ins.key === "panels_dirty" ? "P4" : "P3";
  return { title: `Energy: ${ins.title}`.slice(0, 120), description: `${ins.detail}\n\nRaised from Maiki Energy.`, priority: prio };
}

/** Battery and other equipment health from the records. */
async function health(pid, sys, assets, latest) {
  const rows = await db.all("SELECT day, batt_out_kwh, gen_minutes, gen_litres FROM energy_days WHERE property_id = ? ORDER BY day DESC LIMIT 365", [pid]);
  const last30 = rows.slice(0, 30);
  const out = { battery: null, inverter: null, generator: null };
  if (sys.batteryKwhInstalled > 0) {
    const bat = assets.filter((a) => a.kind === "battery");
    const installed = bat.map((a) => a.installed_on).filter(Boolean).sort()[0];
    const perDay = last30.length ? last30.reduce((n, r) => n + Number(r.batt_out_kwh), 0) / last30.length / sys.batteryKwhInstalled : 0;
    const daysOld = installed ? Math.max(0, (Date.parse(today()) - Date.parse(installed)) / E.DAY) : last30.length;
    const cycles = Math.round(perDay * daysOld);
    // LiFePO4: about 6000 cycles to 80% of its first capacity; calendar ageing ~1% a year.
    const soh = Math.max(50, 100 - cycles * (20 / 6000) - (daysOld / 365) * 1);
    out.battery = { cycles, cyclesPerDay: r1(perDay * 10) / 10, sohPct: r0(soh), tempC: latest ? num(latest.battery_temp_c) : null, usableKwh: r1(sys.batteryKwh * soh / 100) };
  }
  if (sys.inverterKwInstalled > 0 && latest) {
    const through = Number(latest.solar_kw) + Math.abs(Number(latest.battery_kw));
    out.inverter = { tempC: num(latest.inverter_temp_c), loadPct: sys.inverterKw > 0 ? r0((through / sys.inverterKw) * 100) : 0 };
  }
  if (sys.generatorKva > 0) {
    out.generator = { runHours30d: r1(last30.reduce((n, r) => n + Number(r.gen_minutes), 0) / 60), litres30d: r0(last30.reduce((n, r) => n + Number(r.gen_litres), 0)),
      runHoursYear: r1(rows.reduce((n, r) => n + Number(r.gen_minutes), 0) / 60) };
  }
  return out;
}

/** What the property is using now, by priority (smart loads) and rooms, for the summary. */
async function loadBreakdown(pid, ctx, rooms) {
  const ms = Date.now(), h = E.hourOf(ms), sun = E.clearSky(h);
  const out = { essential: 0, comfort: 0, deferrable: 0, rooms: 0, shedKw: 0, smartOn: 0, smartTotal: 0, loadsOn: 0, loadsTotal: 0 };
  for (const l of await E.loadsOf(pid)) {
    const x = shapeLoad(l, h, sun, ctx.sys.solarWaterLitres > 0);
    out[x.priority] += x.kwNow; out.loadsTotal++; if (x.on && !x.shed) out.loadsOn++;
    if (x.smart) { out.smartTotal++; if (x.on && !x.shed) out.smartOn++; }
    if (x.shed) out.shedKw += x.ratedKw * E.duty(x.kind, h, sun, ctx.sys.solarWaterLitres > 0);
  }
  out.rooms = rooms.reduce((n, r) => n + r.kwNow, 0);
  for (const k of ["essential", "comfort", "deferrable", "rooms", "shedKw"]) out[k] = r1(out[k]);
  return out;
}

/**
 * Energy for the Reports page: the period's totals and daily figures, everything that happened (outages, generator runs,
 * load shedding, switching, alerts), equipment with health, and loads. Null when the property has no energy set up.
 * The caller has already checked the person may see this property.
 */
async function reportFor(pid, fromYmd, toYmd) {
  if (!nova.simulated(pid)) return null;
  await E.catchUp(pid);
  const ctx = await E.context(pid);
  if (!ctx.sys.configured) return null;
  const s = ctx.settings;
  const dayRows = await db.all("SELECT * FROM energy_days WHERE property_id = ? AND day >= ? AND day <= ? ORDER BY day", [pid, fromYmd, toYmd]);
  const A = new Date(Date.parse(fromYmd + "T00:00:00Z") - 3 * 3600000).toISOString(), B = new Date(Date.parse(toYmd + "T00:00:00Z") + E.DAY - 3 * 3600000).toISOString();
  const ev = await db.all("SELECT * FROM energy_events WHERE property_id = ? AND at >= ? AND at < ? ORDER BY at DESC", [pid, A, B]);
  const names = new Map();
  for (const r of ev) if (r.actor && r.actor !== "system" && !names.has(r.actor)) { const u = await repo.findUser(r.actor); names.set(r.actor, u ? u.name : null); }
  const counts = {};
  for (const r of ev) counts[r.kind] = (counts[r.kind] || 0) + 1;
  // Outages from the event pairs (longest first); an outage still going counts up to now.
  const outages = [];
  for (const r of [...ev].reverse()) {
    if (r.kind === "grid_lost") outages.push({ from: new Date(r.at).toISOString(), to: null, minutes: null });
    if (r.kind === "grid_back" && outages.length && !outages[outages.length - 1].to) { const o = outages[outages.length - 1]; o.to = new Date(r.at).toISOString(); o.minutes = Math.round((Date.parse(o.to) - Date.parse(o.from)) / 60000); }
  }
  for (const o of outages) if (!o.to) o.minutes = Math.round((Date.now() - Date.parse(o.from)) / 60000);
  const latest = await db.get("SELECT * FROM energy_readings WHERE property_id = ? ORDER BY at DESC LIMIT 1", [pid]);
  const ms = Date.now(), h = E.hourOf(ms), sun = E.clearSky(h);
  const total = derive(sumDays(dayRows), s);
  const best = dayRows.length ? dayRows.reduce((a, b) => (Number(b.solar_kwh) > Number(a.solar_kwh) ? b : a)) : null;
  return {
    system: ctx.sys, settings: s,
    total, days: dayRows.map((r) => derive(r, s)),
    bestSolarDay: best ? { day: best.day, solarKwh: r1(best.solar_kwh) } : null,
    events: { counts, outages: outages.sort((a, b) => b.minutes - a.minutes).slice(0, 10), outageCount: outages.length,
      list: ev.slice(0, 120).map((r) => ({ id: r.id, at: new Date(r.at).toISOString(), kind: r.kind, detail: r.detail, by: r.actor === "system" ? null : names.get(r.actor) || null })), more: Math.max(0, ev.length - 120) },
    assets: ctx.assets.map(shapeAsset), health: await health(pid, ctx.sys, ctx.assets, latest),
    loads: (await E.loadsOf(pid)).map((l) => shapeLoad(l, h, sun, ctx.sys.solarWaterLitres > 0)),
  };
}

// ------------------------------------------------------------------ GET overview
// GET /v1/properties/:propertyId/energy
async function overview(req, res, params) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.view"); if (!auth) return;
  await E.catchUp(pid);
  const ctx = await E.context(pid);
  const { sys, settings: s } = ctx;
  if (!nova.simulated(pid)) {
    const telemetry = await require("../lib/energyMonitor").dashboard(pid);
    return json(res, 200, { configured: telemetry.status !== "unconfigured", system: sys, settings: s, telemetry });
  }
  if (!sys.configured) return json(res, 200, { configured: false, system: sys, settings: s, assets: ctx.assets.length, loads: ctx.loads.length });
  const latest = await db.get("SELECT * FROM energy_readings WHERE property_id = ? ORDER BY at DESC LIMIT 1", [pid]);
  const now = shapeReading(latest, sys);
  const t = today();
  const dayRows = await db.all("SELECT * FROM energy_days WHERE property_id = ? AND day >= ? ORDER BY day", [pid, plusDays(t, -29)]);
  const byDay = new Map(dayRows.map((r) => [r.day, r]));
  const week = sumDays(dayRows.filter((r) => r.day > plusDays(t, -7)));
  const month = sumDays(dayRows);
  const yesterday = byDay.get(plusDays(t, -1)) || null;
  const rooms = await E.roomsOf(pid);
  const h = await health(pid, sys, ctx.assets, latest);
  const loadsNow = ctx.loads.map((l) => l);
  const shedNow = (await db.all("SELECT name FROM energy_loads WHERE property_id = ? AND shed = 1 AND removed_at IS NULL", [pid])).map((x) => x.name);
  const breakdown = await loadBreakdown(pid, ctx, rooms);
  json(res, 200, {
    configured: true, system: sys, now,
    today: derive({ day: t, ...(byDay.get(t) || {}) }, s), week: derive(week, s), month: derive(month, s),
    insights: insights({ sys, settings: s, assets: ctx.assets, week, yesterday, now, rooms, loads: loadsNow, battery: h.battery }),
    health: h, shedNow, breakdown,
    rooms: { emptyUsingPower: rooms.filter((r) => r.status === "vacant" && !r.saver && r.kwNow >= 0.3).length, saverOn: rooms.filter((r) => r.saver).length, total: rooms.length, kwNow: r1(rooms.reduce((n, r) => n + r.kwNow, 0)) },
    settings: s, stepMinutes: ctx.stepMs / 60000,
  });
}

// GET /v1/properties/:propertyId/energy/history?hours=24
async function history(req, res, params) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.view"); if (!auth) return;
  requireSimulation(pid);
  await E.catchUp(pid);
  const hours = Math.min(Math.max(1, Number(qs(req).get("hours")) || 24), E.KEEP_H());
  const from = new Date(Date.now() - hours * E.HOUR).toISOString();
  const rows = await db.all("SELECT * FROM energy_readings WHERE property_id = ? AND at >= ? ORDER BY at", [pid, from]);
  // At most 288 points: average neighbouring readings for long ranges.
  const per = Math.max(1, Math.ceil(rows.length / 288));
  const keys = ["solar_kw", "load_kw", "battery_kw", "soc_pct", "grid_kw", "gen_kw", "curtailed_kw", "unserved_kw", "inverter_temp_c", "battery_temp_c", "shed_kw"];
  const points = [];
  for (let i = 0; i < rows.length; i += per) {
    const g = rows.slice(i, i + per);
    const avg = { at: g[0].at, grid_up: g.every((x) => Number(x.grid_up) === 1) ? 1 : 0 };
    for (const k of keys) avg[k] = g.reduce((n, x) => n + Number(x[k]), 0) / g.length;
    const p = shapeReading(avg);
    for (const k of Object.keys(p)) if (typeof p[k] === "number") p[k] = r1(p[k]);
    points.push(p);
  }
  json(res, 200, { hours, points });
}

// GET /v1/properties/:propertyId/energy/days?days=30
async function days(req, res, params) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.view"); if (!auth) return;
  requireSimulation(pid);
  await E.catchUp(pid);
  const n = Math.min(Math.max(1, Math.floor(Number(qs(req).get("days")) || 30)), 365);
  const s = await E.settingsOf(pid);
  const rows = await db.all("SELECT * FROM energy_days WHERE property_id = ? AND day >= ? ORDER BY day", [pid, plusDays(today(), -(n - 1))]);
  json(res, 200, { days: rows.map((r) => derive(r, s)), total: derive(sumDays(rows), s) });
}

// GET /v1/properties/:propertyId/energy/events?limit=50
async function events(req, res, params) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.view"); if (!auth) return;
  requireSimulation(pid);
  const limit = Math.min(Math.max(1, Number(qs(req).get("limit")) || 50), 200);
  const rows = await db.all("SELECT * FROM energy_events WHERE property_id = ? ORDER BY at DESC LIMIT ?", [pid, limit]);
  const names = new Map();
  for (const r of rows) if (r.actor && r.actor !== "system" && !names.has(r.actor)) { const u = await repo.findUser(r.actor); names.set(r.actor, u ? u.name : null); }
  json(res, 200, { events: rows.map((r) => ({ id: r.id, at: new Date(r.at).toISOString(), kind: r.kind, detail: r.detail, by: r.actor === "system" ? null : names.get(r.actor) || null })) });
}
async function logEvent(pid, kind, detail, actor) {
  await db.run("INSERT INTO energy_events (id, property_id, at, kind, detail, actor) VALUES (?, ?, ?, ?, ?, ?)", [newId("ene"), pid, new Date().toISOString(), kind, String(detail).slice(0, 300), actor]);
  try { require("../lib/events").publish({ type: "energy", propertyId: pid }); } catch { /* optional */ }
}

// ------------------------------------------------------------------ loads (smart devices)
function shapeLoad(l, h, sun, solarWater) {
  const kw = Number(l.is_on) && !Number(l.shed) ? Number(l.rated_kw) * E.duty(l.kind, h, sun, solarWater) : 0;
  return { id: l.id, name: l.name, kind: l.kind, ratedKw: num(l.rated_kw), priority: l.priority, smart: Number(l.smart) === 1, on: Number(l.is_on) === 1, shed: Number(l.shed) === 1,
    kwNow: r1(kw), updatedAt: l.updated_at ? new Date(l.updated_at).toISOString() : null };
}
// GET /v1/properties/:propertyId/energy/loads
async function listLoads(req, res, params) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.view"); if (!auth) return;
  requireSimulation(pid);
  const ctx = await E.context(pid);
  const ms = Date.now(), h = E.hourOf(ms), sun = E.clearSky(h);
  const rows = await E.loadsOf(pid);
  json(res, 200, { loads: rows.map((l) => shapeLoad(l, h, sun, ctx.sys.solarWaterLitres > 0)) });
}
function requireSimulation(pid) {
  if (!nova.simulated(pid)) throw new HttpError(409, "simulation_only", "This feature requires simulated energy data");
}

// POST /v1/energy/loads/:id/switch { on }
async function switchLoad(req, res, params, body) {
  const auth = allowed(req, res, null, "energy.control"); if (!auth) return;
  const l = await owned("energy_loads", params.id, auth);
  requireSimulation(l.property_id);
  if (typeof body.on !== "boolean") throw new HttpError(400, "invalid_request", "on must be true or false");
  if (!Number(l.smart)) throw new HttpError(409, "not_smart", "this load has no smart switch");
  if (!body.on && l.priority === "essential") throw new HttpError(409, "essential", "essential loads cannot be switched off from the app");
  if (Number(l.is_on) === (body.on ? 1 : 0)) return json(res, 200, { ok: true, changed: false });
  await db.run("UPDATE energy_loads SET is_on = ?, updated_at = ?, updated_by = ? WHERE id = ?", [body.on ? 1 : 0, new Date().toISOString(), auth.sub, l.id]);
  await repo.audit(auth.sub, "energy.load_switched", { propertyId: l.property_id, loadId: l.id, name: l.name, on: body.on });
  await logEvent(l.property_id, "switched", `${l.name} switched ${body.on ? "on" : "off"}.`, auth.sub);
  json(res, 200, { ok: true, changed: true });
}
function loadFields(body, partial) {
  const f = {};
  if (!partial || body.name !== undefined) f.name = V.text(body.name, { field: "name", min: 2, max: 60, required: true });
  if (!partial || body.kind !== undefined) f.kind = V.oneOf(body.kind, LOAD_KINDS, { field: "kind" });
  if (!partial || body.ratedKw !== undefined) f.rated_kw = numberIn(body.ratedKw, "ratedKw", 0, 2000);
  if (!partial || body.priority !== undefined) f.priority = V.oneOf(body.priority, PRIORITIES, { field: "priority" });
  if (body.smart !== undefined || !partial) f.smart = body.smart ? 1 : 0;
  return f;
}
function numberIn(v, field, min, max) {
  const n = Number(v);
  if (v === null || v === "" || v === undefined || !Number.isFinite(n) || n < min || n > max) throw new HttpError(400, "invalid_request", `${field} must be a number from ${min} to ${max}`);
  return n;
}
// POST /v1/properties/:propertyId/energy/loads
async function createLoad(req, res, params, body) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.setup"); if (!auth) return;
  requireSimulation(pid);
  const n = await db.get("SELECT COUNT(*) AS n FROM energy_loads WHERE property_id = ? AND removed_at IS NULL", [pid]);
  if (Number(n.n) >= 100) throw new HttpError(409, "too_many", "at most 100 loads per property");
  const f = loadFields(body, false);
  const id = newId("eld"), at = new Date().toISOString();
  await db.run("INSERT INTO energy_loads (id, property_id, name, kind, rated_kw, priority, smart, is_on, shed, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)",
    [id, pid, f.name, f.kind, f.rated_kw, f.priority, f.smart, at, auth.sub]);
  await repo.audit(auth.sub, "energy.load_added", { propertyId: pid, loadId: id, ...f });
  json(res, 201, { load: shapeLoad(await db.get("SELECT * FROM energy_loads WHERE id = ?", [id]), E.hourOf(Date.now()), 0, false) });
}
// POST /v1/energy/loads/:id
async function updateLoad(req, res, params, body) {
  const auth = allowed(req, res, null, "energy.setup"); if (!auth) return;
  const l = await owned("energy_loads", params.id, auth);
  const f = loadFields(body, true);
  if (!Object.keys(f).length) throw new HttpError(400, "invalid_request", "nothing to change");
  await db.run(`UPDATE energy_loads SET ${Object.keys(f).map((k) => `${k} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`, [...Object.values(f), new Date().toISOString(), auth.sub, l.id]);
  await repo.audit(auth.sub, "energy.load_changed", { propertyId: l.property_id, loadId: l.id, ...f });
  json(res, 200, { ok: true });
}
// POST /v1/energy/loads/:id/delete
async function removeLoad(req, res, params) {
  const auth = allowed(req, res, null, "energy.setup"); if (!auth) return;
  const l = await owned("energy_loads", params.id, auth);
  await db.run("UPDATE energy_loads SET removed_at = ? WHERE id = ?", [new Date().toISOString(), l.id]);
  await repo.audit(auth.sub, "energy.load_removed", { propertyId: l.property_id, loadId: l.id, name: l.name });
  json(res, 200, { ok: true });
}
/** A typical hotel's loads, sized by its rooms (a starting point to edit). */
function typicalLoads(rooms) {
  const k = Math.max(0.3, rooms / 100);
  const L = (name, kind, kw, priority, smart) => ({ name, kind, rated_kw: +(kw * k).toFixed(1), priority, smart });
  return [
    L("Kitchen", "kitchen", 30, "essential", 0), L("Laundry", "laundry", 15, "deferrable", 1), L("Pool pump", "pool_pump", 5.5 / k, "deferrable", 1),
    L("Water heating (heat pumps)", "water_heating", 12, "comfort", 1), L("Common-area air conditioning", "hvac", 15, "comfort", 1),
    L("Lighting (corridors, outside)", "lighting", 8, "essential", 1), L("Lifts", "lifts", 11, "essential", 0), L("EV charging", "ev_charging", 22 / k, "deferrable", 1),
    L("Borehole and pressure pumps", "water_pumps", 5.5, "deferrable", 1), L("IT, CCTV and security", "it_security", 3, "essential", 0), L("Other", "other", 5, "essential", 0),
  ];
}
async function addTypicalLoads(pid, actor) {
  const rooms = await db.get("SELECT COUNT(*) AS n FROM rooms WHERE property_id = ?", [pid]);
  const at = new Date().toISOString();
  for (const l of typicalLoads(Number(rooms.n))) {
    await db.run("INSERT INTO energy_loads (id, property_id, name, kind, rated_kw, priority, smart, is_on, shed, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)",
      [newId("eld"), pid, l.name, l.kind, l.rated_kw, l.priority, l.smart, at, actor]);
  }
}
// POST /v1/properties/:propertyId/energy/loads/typical
async function typical(req, res, params) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.setup"); if (!auth) return;
  const n = await db.get("SELECT COUNT(*) AS n FROM energy_loads WHERE property_id = ? AND removed_at IS NULL", [pid]);
  if (Number(n.n) > 0) throw new HttpError(409, "has_loads", "this property already has loads");
  await addTypicalLoads(pid, auth.sub);
  await repo.audit(auth.sub, "energy.loads_typical", { propertyId: pid });
  json(res, 201, { ok: true });
}

// ------------------------------------------------------------------ rooms
// GET /v1/properties/:propertyId/energy/rooms
async function rooms(req, res, params) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.view"); if (!auth) return;
  requireSimulation(pid);
  await E.catchUp(pid);
  const list = await E.roomsOf(pid);
  const t = today();
  const shaped = list.map((r) => ({ number: r.number, floor: r.floor, status: r.status, saver: r.saver, kwNow: r1(r.kwNow), kwhToday: r.day === t ? r1(r.kwhToday) : 0,
    emptyUsingPower: r.status === "vacant" && !r.saver && r.kwNow >= 0.3 }));
  const occ = shaped.filter((r) => r.status === "occupied");
  json(res, 200, {
    rooms: shaped,
    totals: { kwNow: r1(shaped.reduce((n, r) => n + r.kwNow, 0)), kwhToday: r1(shaped.reduce((n, r) => n + r.kwhToday, 0)), saverOn: shaped.filter((r) => r.saver).length,
      emptyUsingPower: shaped.filter((r) => r.emptyUsingPower).length, perOccupiedRoomKwh: occ.length ? r1(occ.reduce((n, r) => n + r.kwhToday, 0) / occ.length) : null },
  });
}
// POST /v1/properties/:propertyId/energy/rooms/saver { numbers: [...] | "empty", on }
async function roomSaver(req, res, params, body) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.control"); if (!auth) return;
  requireSimulation(pid);
  if (typeof body.on !== "boolean") throw new HttpError(400, "invalid_request", "on must be true or false");
  const list = await E.roomsOf(pid);
  let pick;
  if (body.numbers === "empty") pick = list.filter((r) => r.status === "vacant");
  else if (body.numbers === "all") pick = list;
  else {
    if (!Array.isArray(body.numbers) || !body.numbers.length || body.numbers.length > 500) throw new HttpError(400, "invalid_request", "numbers must be a list of room numbers, \"empty\" or \"all\"");
    const want = new Set(body.numbers.map(String));
    pick = list.filter((r) => want.has(r.number));
    if (pick.length !== want.size) throw new HttpError(400, "invalid_request", "unknown room");
  }
  const at = new Date().toISOString();
  let changed = 0;
  for (const r of pick) {
    if (r.saver === body.on) continue;
    // The saver switches an empty room down at once (the next reading also follows it).
    const kw = body.on && r.status === "vacant" ? 0.02 : r.kwNow;
    const ch = await db.run("UPDATE room_energy SET saver_on = ?, kw_now = ?, updated_at = ?, updated_by = ? WHERE room_id = ?", [body.on ? 1 : 0, kw, at, auth.sub, r.id]);
    if (!ch.changes) await db.run("INSERT INTO room_energy (room_id, property_id, saver_on, kw_now, kwh_today, day, updated_at, updated_by) VALUES (?, ?, ?, ?, 0, ?, ?, ?)", [r.id, pid, body.on ? 1 : 0, kw, today(), at, auth.sub]);
    changed++;
  }
  if (changed) {
    await repo.audit(auth.sub, "energy.room_saver", { propertyId: pid, on: body.on, rooms: changed });
    await logEvent(pid, "saver", `Energy saver ${body.on ? "on" : "off"} in ${changed} room${changed === 1 ? "" : "s"}.`, auth.sub);
  }
  json(res, 200, { ok: true, changed });
}

// ------------------------------------------------------------------ equipment
function assetFields(body, partial) {
  const f = {};
  if (!partial || body.kind !== undefined) f.kind = V.oneOf(body.kind, ASSET_KINDS, { field: "kind" });
  if (!partial || body.name !== undefined) f.name = V.text(body.name, { field: "name", min: 2, max: 80, required: true });
  if (body.make !== undefined) f.make = V.text(String(body.make), { field: "make", max: 60 });
  if (body.model !== undefined) f.model = V.text(String(body.model), { field: "model", max: 80 });
  if (!partial || body.capacity !== undefined) f.capacity = numberIn(body.capacity, "capacity", 0, 100000);
  if (!partial || body.quantity !== undefined) { const q = Number(body.quantity ?? 1); if (!Number.isInteger(q) || q < 1 || q > 10000) throw new HttpError(400, "invalid_request", "quantity must be a whole number from 1 to 10000"); f.quantity = q; }
  if (body.serial !== undefined) f.serial = V.text(String(body.serial), { field: "serial", max: 80 });
  for (const [k, col] of [["installedOn", "installed_on"], ["warrantyUntil", "warranty_until"]]) {
    if (body[k] === undefined) continue;
    if (body[k] === null || body[k] === "") { f[col] = null; continue; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body[k])) || Number.isNaN(Date.parse(body[k]))) throw new HttpError(400, "invalid_request", `${k} must be a date (YYYY-MM-DD)`);
    f[col] = String(body[k]);
  }
  if (body.status !== undefined) f.status = V.oneOf(body.status, ASSET_STATUS, { field: "status" });
  if (body.notes !== undefined) f.notes = V.text(String(body.notes), { field: "notes", max: 500 });
  return f;
}
// GET /v1/properties/:propertyId/energy/assets
async function listAssets(req, res, params) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.view"); if (!auth) return;
  const assets = await E.assetsOf(pid);
  json(res, 200, { assets: assets.map(shapeAsset), system: E.systemOf(assets) });
}
// POST /v1/properties/:propertyId/energy/assets
async function createAsset(req, res, params, body) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.setup"); if (!auth) return;
  const n = await db.get("SELECT COUNT(*) AS n FROM energy_assets WHERE property_id = ? AND removed_at IS NULL", [pid]);
  if (Number(n.n) >= 200) throw new HttpError(409, "too_many", "at most 200 pieces of equipment per property");
  const f = { make: "", model: "", serial: "", notes: "", status: "ok", installed_on: null, warranty_until: null, ...assetFields(body, false) };
  const id = newId("eas"), at = new Date().toISOString();
  await db.run(`INSERT INTO energy_assets (id, property_id, kind, name, make, model, capacity, quantity, serial, installed_on, warranty_until, status, notes, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id, pid, f.kind, f.name, f.make, f.model, f.capacity, f.quantity, f.serial, f.installed_on, f.warranty_until, f.status, f.notes, at]);
  if (!(await db.get("SELECT 1 AS x FROM energy_settings WHERE property_id = ?", [pid])))
    await db.run("INSERT INTO energy_settings (property_id, panels_cleaned_on, updated_at, updated_by) VALUES (?, ?, ?, ?)", [pid, today(), at, auth.sub]);
  await repo.audit(auth.sub, "energy.asset_added", { propertyId: pid, assetId: id, kind: f.kind, name: f.name, capacity: f.capacity, quantity: f.quantity });
  json(res, 201, { asset: shapeAsset(await db.get("SELECT * FROM energy_assets WHERE id = ?", [id])) });
}
// POST /v1/energy/assets/:id   (a fault raises a ticket so someone goes to look)
async function updateAsset(req, res, params, body) {
  const auth = allowed(req, res, null, "energy.setup"); if (!auth) return;
  const a = await owned("energy_assets", params.id, auth);
  const f = assetFields(body, true);
  delete f.kind; // a battery does not become a generator: remove it and add the right thing
  if (!Object.keys(f).length) throw new HttpError(400, "invalid_request", "nothing to change");
  await db.run(`UPDATE energy_assets SET ${Object.keys(f).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...Object.values(f), a.id]);
  await repo.audit(auth.sub, "energy.asset_changed", { propertyId: a.property_id, assetId: a.id, ...f });
  let ticket = null;
  if (f.status && f.status !== a.status) {
    await logEvent(a.property_id, "equipment", `${a.name}: ${f.status === "ok" ? "working normally" : f.status}.`, auth.sub);
    if (f.status === "fault" || f.status === "offline") {
      const t = await sup.createTicket({ propertyId: a.property_id, category: "power", priority: a.kind === "inverter" || a.kind === "battery" ? "P2" : "P3",
        title: `Energy: ${a.name} ${f.status === "fault" ? "has a fault" : "is offline"}`.slice(0, 120),
        description: `${[a.make, a.model].filter(Boolean).join(" ")}${a.serial ? ` (serial ${a.serial})` : ""}. Marked ${f.status} in Maiki Energy.`, channel: "app", requesterId: auth.sub });
      ticket = { id: t.id, number: t.number };
    }
  }
  json(res, 200, { ok: true, ticket });
}
// POST /v1/energy/assets/:id/delete
async function removeAsset(req, res, params) {
  const auth = allowed(req, res, null, "energy.setup"); if (!auth) return;
  const a = await owned("energy_assets", params.id, auth);
  await db.run("UPDATE energy_assets SET removed_at = ? WHERE id = ?", [new Date().toISOString(), a.id]);
  await repo.audit(auth.sub, "energy.asset_removed", { propertyId: a.property_id, assetId: a.id, name: a.name });
  json(res, 200, { ok: true });
}

// ------------------------------------------------------------------ settings and actions
const SETTING_RULES = {
  tariffKesKwh: ["tariff_kes_kwh", 0, 500], exportKesKwh: ["export_kes_kwh", 0, 500], dieselKesLitre: ["diesel_kes_litre", 0, 2000],
  genLitresPerKwh: ["gen_litres_per_kwh", 0.05, 2], batteryReservePct: ["battery_reserve_pct", 5, 90, true], shedAtPct: ["shed_at_pct", 5, 95, true],
  genStartPct: ["gen_start_pct", 5, 90, true], gridCo2KgKwh: ["grid_co2_kg_kwh", 0, 2], gridRenewablePct: ["grid_renewable_pct", 0, 100, true],
};
// POST /v1/properties/:propertyId/energy/settings
async function saveSettings(req, res, params, body) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.setup"); if (!auth) return;
  const f = {};
  for (const [k, [col, min, max, whole]] of Object.entries(SETTING_RULES)) {
    if (body[k] === undefined) continue;
    const n = numberIn(body[k], k, min, max);
    if (whole && !Number.isInteger(n)) throw new HttpError(400, "invalid_request", `${k} must be a whole number`);
    f[col] = n;
  }
  if (body.exportAllowed !== undefined) f.export_allowed = body.exportAllowed ? 1 : 0;
  if (!Object.keys(f).length) throw new HttpError(400, "invalid_request", "nothing to change");
  const at = new Date().toISOString();
  if (!(await db.get("SELECT 1 AS x FROM energy_settings WHERE property_id = ?", [pid])))
    await db.run("INSERT INTO energy_settings (property_id, updated_at, updated_by) VALUES (?, ?, ?)", [pid, at, auth.sub]);
  await db.run(`UPDATE energy_settings SET ${Object.keys(f).map((k) => `${k} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE property_id = ?`, [...Object.values(f), at, auth.sub, pid]);
  await repo.audit(auth.sub, "energy.settings_changed", { propertyId: pid, ...f });
  json(res, 200, { settings: await E.settingsOf(pid) });
}
// POST /v1/properties/:propertyId/energy/panels-cleaned
async function panelsCleaned(req, res, params) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.control"); if (!auth) return;
  const at = new Date().toISOString();
  if (!(await db.get("SELECT 1 AS x FROM energy_settings WHERE property_id = ?", [pid])))
    await db.run("INSERT INTO energy_settings (property_id, updated_at, updated_by) VALUES (?, ?, ?)", [pid, at, auth.sub]);
  await db.run("UPDATE energy_settings SET panels_cleaned_on = ?, updated_at = ?, updated_by = ? WHERE property_id = ?", [today(), at, auth.sub, pid]);
  await repo.audit(auth.sub, "energy.panels_cleaned", { propertyId: pid });
  await logEvent(pid, "panels_cleaned", "Solar panels cleaned.", auth.sub);
  json(res, 200, { ok: true, cleanedOn: today() });
}
// POST /v1/properties/:propertyId/energy/insights/:key/ticket
async function insightTicket(req, res, params) {
  const pid = params.propertyId;
  const auth = allowed(req, res, pid, "energy.control"); if (!auth) return;
  requireSimulation(pid);
  if (!perms.can(auth, "tickets.raise")) throw new HttpError(403, "forbidden", "your role cannot raise tickets");
  const key = V.text(String(params.key || ""), { field: "key", max: 80 });
  // Recompute the insights, so a ticket can only be raised for one that is really there (and with our wording).
  const ctx = await E.context(pid);
  const t = today();
  const dayRows = await db.all("SELECT * FROM energy_days WHERE property_id = ? AND day > ? ORDER BY day", [pid, plusDays(t, -7)]);
  const latest = await db.get("SELECT * FROM energy_readings WHERE property_id = ? ORDER BY at DESC LIMIT 1", [pid]);
  const h = await health(pid, ctx.sys, ctx.assets, latest);
  const list = insights({ sys: ctx.sys, settings: ctx.settings, assets: ctx.assets, week: sumDays(dayRows), yesterday: null, now: shapeReading(latest, ctx.sys), rooms: await E.roomsOf(pid), loads: ctx.loads, battery: h.battery });
  const ins = list.find((x) => x.key === key && (x.actions || []).includes("ticket"));
  if (!ins) throw new HttpError(404, "not_found", "that suggestion no longer applies");
  const open = await db.get("SELECT id, number FROM tickets WHERE property_id = ? AND title = ? AND status IN ('new','assigned','in_progress','pending_customer')", [pid, ticketFor(ins).title]);
  if (open) return json(res, 200, { ticket: { id: open.id, number: open.number }, created: false });
  const tk = await sup.createTicket({ propertyId: pid, category: "power", channel: "app", requesterId: auth.sub, ...ticketFor(ins) });
  await repo.audit(auth.sub, "energy.ticket_raised", { propertyId: pid, insight: key, ticketId: tk.id });
  json(res, 201, { ticket: { id: tk.id, number: tk.number }, created: true });
}

// ------------------------------------------------------------------ all properties (super admin)
// GET /v1/energy/portfolio
async function portfolio(req, res) {
  const auth = allowed(req, res, null, "energy.view"); if (!auth) return;
  const props = await db.all("SELECT DISTINCT a.property_id, p.name FROM energy_assets a JOIN properties p ON p.id = a.property_id WHERE a.removed_at IS NULL ORDER BY p.name");
  const t = today();
  const rows = [];
  for (const p of props) {
    if (!scope.canReach(auth, p.property_id) || !nova.simulated(p.property_id)) continue;
    await E.catchUp(p.property_id);
    const s = await E.settingsOf(p.property_id);
    const sys = E.systemOf(await E.assetsOf(p.property_id));
    const d = await db.all("SELECT * FROM energy_days WHERE property_id = ? AND day >= ?", [p.property_id, plusDays(t, -29)]);
    const latest = await db.get("SELECT * FROM energy_readings WHERE property_id = ? ORDER BY at DESC LIMIT 1", [p.property_id]);
    rows.push({ propertyId: p.property_id, name: p.name, system: { solarKwp: sys.solarKwp, batteryKwh: sys.batteryKwh, generatorKva: sys.generatorKva }, now: shapeReading(latest, sys), month: derive(sumDays(d), s) });
  }
  const monitored = [];
  for (const pid of Object.keys(nova.sites)) {
    if (!scope.canReach(auth, pid)) continue;
    const property = await db.get("SELECT id, name FROM properties WHERE id = ?", [pid]);
    if (property) monitored.push({ ...property, telemetry: await require("../lib/energyMonitor").latest(pid) });
  }
  json(res, 200, { properties: rows, monitored });
}

// ------------------------------------------------------------------ demo seed
/** Kilimani's setup: rooftop and car-park solar, a battery rack, hybrid inverters, a standby generator, KPLC mains. */
async function seedEnergyIfEmpty(pid) {
  if (!nova.simulated(pid)) return;
  if (await db.get("SELECT 1 AS x FROM energy_assets WHERE property_id = ?", [pid])) return;
  if (!(await db.get("SELECT 1 AS x FROM properties WHERE id = ?", [pid]))) return;
  const at = new Date().toISOString();
  const A = (kind, name, make, model, capacity, quantity, installed, warranty, notes = "", serial = "") =>
    db.run(`INSERT INTO energy_assets (id, property_id, kind, name, make, model, capacity, quantity, serial, installed_on, warranty_until, status, notes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok', ?, ?)`, [newId("eas"), pid, kind, name, make, model, capacity, quantity, serial, installed, warranty, notes, at]);
  await A("solar_array", "Roof array", "Jinko Solar", "Tiger Neo 550 W", 0.55, 200, "2024-03-12", "2036-03-12", "Main roof, north-facing, 10° tilt.");
  await A("solar_array", "Car-park canopy", "Jinko Solar", "Tiger Neo 550 W", 0.55, 200, "2025-02-20", "2037-02-20", "Over the guest car park.");
  await A("battery", "Battery rack", "Deye", "BOS-G 51.2 kWh LiFePO4", 51.2, 6, "2024-03-12", "2034-03-12", "Plant room, air-conditioned.", "BOS-G-2403-0117");
  await A("inverter", "Hybrid inverters", "Deye", "SUN-50K-SG01HP3", 50, 4, "2024-03-12", "2029-03-12", "Three-phase, in parallel.", "SUN50K-2403-88");
  await A("generator", "Standby generator", "Cummins", "C200D5", 200, 1, "2021-07-01", "2027-02-10", "Service every 250 running hours.", "CUM-C200-21-4471");
  await A("grid", "KPLC mains", "Kenya Power", "Commercial CI1, three-phase", 250, 1, null, null, "Prepaid smart meter.");
  await A("solar_water_heater", "Solar water heaters", "Solarhart", "300 L thermosiphon", 300, 6, "2023-11-01", "2028-11-01", "On the guest wing roof.");
  await A("ev_charger", "EV chargers", "ABB", "Terra AC 22 kW", 22, 1, "2025-02-20", "2028-02-20", "Guest car park.");
  await A("meter", "Smart energy meters", "Schneider Electric", "PowerTag", 0, 12, "2024-03-12", null, "One per distribution board.");
  await addTypicalLoads(pid, null);
  await db.run("INSERT INTO energy_settings (property_id, panels_cleaned_on, updated_at) VALUES (?, ?, ?)", [pid, plusDays(today(), -41), at]);
  // A few empty rooms already have the saver on.
  const vac = await db.all("SELECT id FROM rooms WHERE property_id = ? AND status = 'vacant' ORDER BY number LIMIT 3", [pid]);
  for (const r of vac) await db.run("INSERT INTO room_energy (room_id, property_id, saver_on, kw_now, kwh_today, day, updated_at) VALUES (?, ?, 1, 0.02, 0, ?, ?)", [r.id, pid, today(), at]);
}

module.exports = { overview, history, days, events, listLoads, switchLoad, createLoad, updateLoad, removeLoad, typical, rooms, roomSaver, listAssets, createAsset,
  updateAsset, removeAsset, saveSettings, panelsCleaned, insightTicket, portfolio, seedEnergyIfEmpty, derive, insights, typicalLoads, reportFor };
