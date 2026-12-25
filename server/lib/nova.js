// Read a site snapshot from an installer-provided JSON endpoint. Never infer
// individual circuits, AC source or charge direction from aggregate power.
const channels = ["solarKw", "batteryKw", "socPct", "gridKw", "generatorKw", "inverterKw", "heatPumpKw", "loadKw"];
const maxAgeMs = 120000;
const cache = new Map();

function sources(raw) {
  if (raw === undefined) return {};
  try {
    const config = JSON.parse(raw);
    if (config && typeof config === "object" && !Array.isArray(config)) return config;
  } catch { /* Never expose the config or credentials in errors. */ }
  throw new Error("MAIKI_NOVA_SITES must be a JSON object keyed by property ID");
}
const sites = sources(process.env.MAIKI_NOVA_SITES);
function simulated(pid) {
  return !Object.hasOwn(sites, pid) && !require("./roomGateway").hasMeters(pid) && process.env.NODE_ENV !== "production" && process.env.MAIKI_SEED !== "clean";
}

function field(data, path) {
  if (typeof path !== "string" || !path) throw new Error("Invalid field path");
  for (const key of path.split(".")) {
    if (!data || typeof data !== "object" || !Object.hasOwn(data, key)) return undefined;
    data = data[key];
  }
  return data;
}

function decode(site, data, now) {
  const paths = site.paths ?? {};
  const id = field(data, paths.siteId ?? "siteId");
  if (!["string", "number"].includes(typeof site.siteId) || !["string", "number"].includes(typeof id) || !String(id).trim() || String(id) !== String(site.siteId))
    throw new Error("Wrong site");
  const time = field(data, paths.at ?? "at");
  const at = typeof time === "number" ? time * (time < 1e11 ? 1000 : 1)
    : typeof time === "string" && /T.*(Z|[+-]\d\d:\d\d)$/.test(time) ? Date.parse(time) : NaN;
  if (!Number.isSafeInteger(at) || at <= 0 || at > now + 5000) throw new Error("Invalid device time");
  const values = {};
  for (const key of channels) {
    const raw = field(data, paths[key] ?? key);
    if (raw == null) continue;
    const scale = site.scale?.[key] ?? 1;
    if (!Number.isFinite(scale) || scale === 0 || !Number.isFinite(raw)) throw new Error("Invalid measurement");
    const value = raw * scale;
    if (!Number.isFinite(value) || (value < 0 && !["batteryKw", "gridKw", "inverterKw"].includes(key))
      || (key === "socPct" && value > 100)) throw new Error("Range error");
    values[key] = value;
  }
  if (!Object.keys(values).length) throw new Error("Empty reading");
  for (const key of ["gridUp", "inverterFault"]) {
    const raw = field(data, paths[key] ?? key);
    if (raw == null) continue;
    if (typeof raw !== "boolean") throw new Error("Invalid equipment status");
    values[key] = raw;
  }
  return { at, values };
}

async function read(site) {
  const url = new URL(site.url);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname)))
    throw new Error("Use HTTPS or loopback");
  const headers = { Accept: "application/json" };
  if (site.token) headers.Authorization = "Bearer " + site.token;
  const res = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(7000), cache: "no-store" });
  if (!res.ok) throw new Error("Source unavailable");
  return decode(site, await res.json(), Date.now());
}

async function snapshot(pid) {
  if (!Object.hasOwn(sites, pid)) return { status: "unconfigured" };
  if (!cache.has(pid)) cache.set(pid, { next: 0 });
  const state = cache.get(pid);
  if (!state.pending && Date.now() >= state.next) {
    state.pending = read(sites[pid]).then(sample => {
      if (state.sample && sample.at < state.sample.at) throw new Error("Clock moved backwards");
      state.sample = sample;
      state.failed = false;
    }).catch(() => { state.failed = true; }).finally(() => {
      state.next = Date.now() + 10000;
      state.pending = null;
    });
  }
  await state.pending;
  const sample = state.sample;
  const at = sample && new Date(sample.at).toISOString();
  if (state.failed || !sample) return { status: "offline", at };
  if (Date.now() - sample.at >= maxAgeMs) return { status: "stale", at };
  return { status: "current", at, values: sample.values, maxAgeMs };
}

module.exports = { sites, simulated, snapshot, decode };
