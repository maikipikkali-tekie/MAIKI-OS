// Read-only installer gateway. Equipment identifiers and credentials stay on the server.
const { id } = require("./ids");
const tenant = require("./tenant");
const states = new Map();
const maxAge = 120000;
const kinds = ["meter", "smart_lock", "wifi_ap", "tv"];
const physical = (r) => r.shared_room || r.number;
const object = (v) => v && typeof v === "object" && !Array.isArray(v);
const string = (v) => typeof v === "string" && !!v.trim() && v.length <= 128;

function configure(raw) {
  try {
    const sites = JSON.parse(raw || "{}");
    if (!object(sites)) throw Error();
    for (const [pid, c] of Object.entries(sites)) {
      if (!string(pid) || !object(c) || !string(c.siteId) || !object(c.rooms) || !Object.keys(c.rooms).length) throw Error();
      const url = new URL(c.url);
      if (
        url.username ||
        url.password ||
        !(url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname)))
      )
        throw Error();
      const mapped = new Map();
      for (const [number, devices] of Object.entries(c.rooms)) {
        if (!string(number) || !object(devices) || !Object.keys(devices).length) throw Error();
        for (const [kind, key] of Object.entries(devices)) {
          if (!kinds.includes(kind) || !string(key) || mapped.has(key)) throw Error();
          mapped.set(key, { number, kind });
        }
      }
      const threshold = c.vacantKw ?? 0.3;
      if (!Number.isFinite(threshold) || threshold <= 0) throw Error();
      states.set(pid, {
        url,
        token: c.token,
        siteId: c.siteId,
        threshold,
        mapped,
        rooms: c.rooms,
        latest: new Map(),
        lastAt: new Map(),
        failures: new Map(),
        alerts: new Set(),
      });
    }
  } catch {
    throw Error("Invalid MAIKI_ROOM_SITES. Check URLs, site IDs and unique device mappings.");
  }
}
configure(process.env.MAIKI_ROOM_SITES);
const hasMeters = (pid) => Object.values(states.get(pid)?.rooms || {}).some((r) => r.meter);
const configured = (pid) => states.has(pid);
const mappedTv = (pid, number) => !!states.get(pid)?.rooms[number]?.tv;

function sample(kind, item, previous, now) {
  const at = typeof item?.at === "string" && /T.*(Z|[+-]\d\d:\d\d)$/.test(item.at) ? Date.parse(item.at) : NaN;
  if (
    !Number.isFinite(at) ||
    at > now + 5000 ||
    at < (previous || 0) ||
    item.kind !== kind ||
    !["online", "offline", "fault"].includes(item.status)
  )
    return { status: "invalid" };
  const result = { at: new Date(at).toISOString(), status: item.status };
  if (result.status !== "online") return result;
  if (kind === "meter") {
    if (!Number.isFinite(item.kw) || item.kw < 0) return { status: "invalid" };
    result.kw = item.kw;
    if (item.kwhToday != null) {
      if (!Number.isFinite(item.kwhToday) || item.kwhToday < 0) return { status: "invalid" };
      result.kwhToday = item.kwhToday;
    }
  }
  if (kind === "smart_lock") {
    if (item.batteryPct != null) {
      if (!Number.isFinite(item.batteryPct) || item.batteryPct < 0 || item.batteryPct > 100) return { status: "invalid" };
      result.batteryPct = item.batteryPct;
      if (item.batteryPct <= 20) result.status = "low_battery";
    }
    if (typeof item.locked === "boolean") result.locked = item.locked;
  }
  return result;
}
function reading(state, key, now = Date.now()) {
  const data = state.latest.get(key);
  const at = data?.at || state.lastAt.get(key);
  if (!data || !data.at) return { status: data?.status || "unavailable", at: at || null };
  if (now - Date.parse(at) >= maxAge) return { status: "stale", at };
  if (data.kwhToday != null && Math.floor((now + 10800000) / 86400000) !== Math.floor((Date.parse(at) + 10800000) / 86400000)) {
    const { kwhToday, ...rest } = data;
    return rest;
  }
  return data;
}
async function collect(state) {
  const headers = { Accept: "application/json" };
  if (state.token) headers.Authorization = "Bearer " + state.token;
  const res = await fetch(state.url, { headers, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(7000) });
  if (!res.ok) throw Error();
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    if ((size += chunk.length) > 4194304) throw Error();
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (data?.siteId !== state.siteId || !Array.isArray(data.devices)) throw Error();
  const items = new Map();
  for (const item of data.devices) {
    if (!state.mapped.has(item?.id)) continue;
    items.set(item.id, items.has(item.id) ? null : item);
  }
  const now = Date.now();
  for (const [key, mapping] of state.mapped) {
    const value = items.has(key) ? sample(mapping.kind, items.get(key), Date.parse(state.lastAt.get(key)), now) : { status: "missing" };
    if (value.at) state.lastAt.set(key, value.at);
    state.latest.set(key, value);
  }
}

// Shared units are grouped once. Occupancy comes from the room database.
async function dashboard(pid) {
  const state = states.get(pid);
  if (!state) return [];
  const rooms = await require("../db/connection").all("SELECT number,shared_room,status FROM rooms WHERE property_id=? ORDER BY number", [
    pid,
  ]);
  const groups = new Map();
  for (const r of rooms) {
    const key = physical(r);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return Object.entries(state.rooms).map(([number, map]) => {
    const units = groups.get(number) || [];
    const devices = Object.entries(map).map(([kind, key]) => ({ kind, ...(units.length ? reading(state, key) : { status: "unmapped" }) }));
    const meter = devices.find((d) => d.kind === "meter");
    const vacant = !!units.length && units.every((r) => r.status === "vacant");
    return {
      number,
      units: units.map((r) => r.number),
      occupied: units.filter((r) => r.status === "occupied").length,
      vacant,
      highLoad: vacant && meter?.kw >= state.threshold,
      devices,
    };
  });
}

async function notify(pid, state) {
  const active = new Map();
  for (const row of await dashboard(pid)) {
    if (row.highLoad) active.set(row.number + "/load", "Room " + row.number + " is vacant with high metered load");
    for (const d of row.devices) {
      if (d.status === "online") continue;
      active.set(
        row.number + "/" + d.kind + "/" + d.status,
        "Room " + row.number + " · " + d.kind.replace("_", " ") + " · " + d.status.replace("_", " "),
      );
    }
  }
  const signature = JSON.stringify([...active.keys()]);
  if (state.signature !== signature) {
    state.signature = signature;
    require("./events").publish({ type: "room", propertyId: pid, change: "equipment_health" });
  }
  const changes = [];
  for (const key of state.failures.keys())
    if (!active.has(key)) {
      state.failures.delete(key);
      state.alerts.delete(key);
    }
  for (const [key, title] of active) {
    const count = (state.failures.get(key) || 0) + 1;
    state.failures.set(key, count);
    if (count >= 3 && !state.alerts.has(key)) changes.push({ key, title });
  }
  if (!changes.length) return;
  const managers = await require("../db/connection").all(
    "SELECT id FROM users WHERE property_id=? AND role IN ('manager','admin') AND disabled_at IS NULL",
    [pid],
  );
  const inbox = require("./inbox");
  if (changes.length > 5) {
    await inbox.add(
      managers.map((m) => m.id),
      { propertyId: pid, kind: "room_hardware", title: changes.length + " room equipment alerts", link: "#/rooms" },
    );
  } else
    for (const change of changes) {
      await inbox.add(
        managers.map((m) => m.id),
        { propertyId: pid, kind: "room_hardware", title: change.title, link: "#/rooms" },
      );
    }
  for (const { key } of changes) state.alerts.add(key);
}
async function poll(pid) {
  const state = states.get(pid);
  if (!state || state.busy) return;
  state.busy = true;
  try {
    await tenant.narrow(pid, async () => {
      try {
        await collect(state);
      } catch {
        state.latest.clear();
      }
      await notify(pid, state);
    });
  } finally {
    state.busy = false;
  }
}
function start() {
  for (const pid of states.keys()) {
    const tick = () => poll(pid).catch(() => console.error("[room gateway] Monitoring failed", pid));
    tick();
    setInterval(tick, 15000).unref();
  }
}

// Manual verification only. Never issue a door credential or send a lock command here.
async function handover(room, action, details, now) {
  const db = require("../db/connection");
  const pid = room.property_id;
  const state = states.get(pid);
  const mapped = (r) => state && Object.hasOwn(state.rooms, physical(r)) && state.rooms[physical(r)].smart_lock;
  const destination =
    action === "transfer" ? await db.get("SELECT * FROM rooms WHERE property_id=? AND number=?", [pid, details.destination]) : null;
  const same = destination && physical(destination) === physical(room);
  const queue = async (r, operation) =>
    db.run(
      `INSERT INTO room_key_tasks
    (id,property_id,room_id,stay_id,physical_room,operation,created_at) VALUES(?,?,?,?,?,?,?)`,
      [id("keytask"), pid, r.id, details.stayId, physical(r), operation, now],
    );
  if (same) {
    await db.run(
      "UPDATE room_key_tasks SET room_id=? WHERE property_id=? AND stay_id=? AND operation='issue' AND completed_at IS NULL AND cancelled_at IS NULL",
      [destination.id, pid, details.stayId],
    );
    return;
  }
  if (action !== "check_in") {
    const prior = await db.get(
      "SELECT id FROM room_key_tasks WHERE property_id=? AND stay_id=? AND physical_room=? AND operation='issue' LIMIT 1",
      [pid, details.stayId, physical(room)],
    );
    await db.run(
      "UPDATE room_key_tasks SET cancelled_at=? WHERE property_id=? AND stay_id=? AND operation='issue' AND completed_at IS NULL AND cancelled_at IS NULL",
      [now, pid, details.stayId],
    );
    if (mapped(room) || prior) await queue(room, "revoke");
  }
  const target = destination || room;
  if (action !== "check_out" && mapped(target)) await queue(target, "issue");
}
function issues(pid) {
  const state = states.get(pid),
    counts = new Map();
  if (state)
    for (const [key, { number }] of state.mapped)
      if (reading(state, key).status !== "online") counts.set(number, (counts.get(number) || 0) + 1);
  return counts;
}
module.exports = { start, poll, configured, hasMeters, mappedTv, issues, dashboard, handover };
