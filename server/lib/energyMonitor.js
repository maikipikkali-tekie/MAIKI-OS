// One collector per configured site, independent of viewers. Store device time
// for samples and server observation time for changes in alarm state.
const nova = require("./nova");
const tenant = require("./tenant");
const { publish } = require("./events");
const states = new Map();
const interval = 15000;
const iso = ms => new Date(ms).toISOString();

function conditions(sample, limit, previous = []) {
  if (sample.status !== "current") {
    const unresolved = previous.filter(a => !["Readings expired", "Feed offline or invalid"].includes(a));
    return [sample.status === "stale" ? "Readings expired" : "Feed offline or invalid", ...unresolved];
  }
  const v = sample.values;
  const alarms = [];
  // Loss of a status channel cannot confirm that an earlier fault cleared.
  for (const [key, fault, unknown] of [
    ["gridUp", "Grid unavailable", "Grid status unknown"],
    ["inverterFault", "Inverter fault", "Inverter status unknown"],
    ["socPct", "Battery at or below " + limit + "%", "Battery charge unknown"],
  ]) {
    if (v[key] == null && (previous.includes(fault) || previous.includes(unknown))) alarms.push(unknown);
  }
  if (v.gridUp === false) alarms.push("Grid unavailable");
  if (v.socPct != null && v.socPct <= limit) alarms.push("Battery at or below " + limit + "%");
  if (v.inverterFault === true) alarms.push("Inverter fault");
  return alarms;
}

async function collect(pid, state) {
  const db = require("../db/connection");
  const key = [pid, state.site];
  const sample = await nova.snapshot(pid);
  const checked = Date.now();
  if (!state.previous) {
    const last = await db.get("SELECT property_id, at FROM energy_samples WHERE property_id = ? AND site_id = ? ORDER BY at DESC LIMIT 1", key);
    state.lastAt = last?.at;
    const prior = await db.get("SELECT property_id, message FROM energy_alarms WHERE property_id = ? AND site_id = ? ORDER BY at DESC LIMIT 1", key);
    state.previous = prior ? JSON.parse(prior.message) : [];
  }
  if (sample.status === "current" && state.lastAt && sample.at < state.lastAt) {
    throw new Error("Device timestamp moved backwards");
  }
  if (sample.status === "current" && sample.at !== state.lastAt) {
    await db.run("INSERT INTO energy_samples (property_id, site_id, at, payload) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
      [...key, sample.at, JSON.stringify(sample.values)]);
    state.lastAt = sample.at;
  }
  const alarms = conditions(sample, state.limit, state.previous);
  const changed = JSON.stringify(alarms) !== JSON.stringify(state.previous);
  if (changed) {
    await db.run("INSERT INTO energy_alarms (property_id, site_id, at, message) VALUES (?, ?, ?, ?)",
      [...key, iso(checked), JSON.stringify(alarms)]);
    state.previous = alarms;
  }
  if (!state.cleanup || checked >= state.cleanup) {
    for (const table of ["energy_samples", "energy_alarms"])
      await db.run("DELETE FROM " + table + " WHERE property_id = ? AND at < ?", [pid, iso(checked - 30 * 86400000)]);
    state.cleanup = checked + 3600000;
  }
  state.latest = { ...sample, at: sample.at || state.lastAt, checkedAt: iso(checked), alarms };
  if (changed || sample.status === "current") publish({ type: "energy", propertyId: pid });
}

function start() {
  for (const [pid, config] of Object.entries(nova.sites)) {
    if (states.has(pid)) continue;
    const limit = config?.lowBatteryPct ?? 20;
    if (!Number.isFinite(limit) || limit < 0 || limit > 100) throw new Error("Invalid lowBatteryPct");
    const state = { site: String(config?.siteId), limit };
    states.set(pid, state);
    const tick = () => {
      if (state.pending) return;
      state.pending = tenant.narrow(pid, () => collect(pid, state)).catch(() => {
        state.latest = { status: "offline", at: state.lastAt, alarms: ["Monitoring error"] };
        console.error("[energy] Could not record measurements for", pid);
      }).finally(() => { state.pending = null; });
    };
    tick();
    setInterval(tick, interval).unref();
  }
}

async function latest(pid) {
  const state = states.get(pid);
  if (!state) return { status: "unconfigured" };
  if (!state.latest) await state.pending;
  const data = state.latest;
  if (data.status === "current" && Date.now() - Date.parse(data.at) >= data.maxAgeMs)
    return { status: "stale", at: data.at, checkedAt: data.checkedAt, alarms: ["Readings expired"] };
  return data;
}

async function dashboard(pid) {
  const db = require("../db/connection");
  const data = await latest(pid);
  if (!states.has(pid)) return data;
  const key = [pid, states.get(pid).site];
  const rows = await db.all("SELECT property_id, at, payload FROM energy_samples WHERE property_id = ? AND site_id = ? AND at >= ? ORDER BY at",
    [...key, iso(Date.now() - 3600000)]);
  const events = await db.all("SELECT property_id, at, message FROM energy_alarms WHERE property_id = ? AND site_id = ? ORDER BY at DESC LIMIT 20", key);
  return { ...data, history: rows.map(r => ({ at: r.at, values: JSON.parse(r.payload) })),
    events: events.map(r => ({ at: r.at, alarms: JSON.parse(r.message) })) };
}
module.exports = { start, dashboard, latest, conditions };
