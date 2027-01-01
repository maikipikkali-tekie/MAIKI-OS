// Integrations: Maiki fetching information from other apps, on a schedule, for one property each.
//
//   weather   Outside data: the weather now and the next days at the property (Open-Meteo, no account needed),
//             with sunshine for the solar forecast.
//   fx        Outside data: exchange rates for a base currency (open.er-api.com, no account needed).
//   ical      Booking channels and calendars: any iCal (.ics) address, as Booking.com, Airbnb, Expedia, Vrbo and
//             Google/Outlook calendars give them. Bookings are matched to a room and a booking that clashes with a
//             Maiki stay in the same room is raised at once (inbox, audit, webhooks).
//   json      Any other app, today's and future ones: a JSON address (and a token if it needs one), with the
//             fields to keep.
//   unifi_ppsk  The property's own Wi-Fi controller (UniFi): a Wi-Fi key per room, new for every stay, so guests can
//             cast their own apps to their room's TV and to nobody else's (lib/roomwifi.js). The controller is on the
//             property's network, so this one takes private addresses only (the opposite of the others).
// The other direction (other apps reading from Maiki and hearing from it) is in lib/apikeys.js and lib/webhooks.js.
//
// Rules: addresses and tokens are sealed with the master key and never sent back to the portal; every call goes
// through lib/outbound.js (public addresses only, no redirects, size and time limits); only the fields named are
// kept, never whole answers; guest names in channel calendars are not stored (a booking is "reserved" or "blocked").
const db = require("../db/connection");
const tenant = require("./tenant");
const secrets = require("./secrets");
const out = require("./outbound");
const { id: newId } = require("./ids");
const { HttpError } = require("./errors");

const nowIso = () => new Date().toISOString();
const bad = (msg) => new HttpError(400, "invalid_request", msg);
const short = (s, n) => { s = String(s == null ? "" : s); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const LIMIT_PER_PROPERTY = 30;

// ------------------------------------------------------------------ the catalogue the portal shows
// "connect" entries are reached the other way round (API keys, webhooks, calendar feed) and have no driver.
const CATALOGUE = [
  { kind: "weather", category: "Outside data", label: "Weather", about: "The weather now and for the next three days at the property, with sunshine hours for the solar forecast. Free, no account needed (Open-Meteo)." },
  { kind: "fx", category: "Outside data", label: "Exchange rates", about: "Today's exchange rates for your currency, refreshed through the day. Free, no account needed." },
  { kind: "ical", category: "Booking channels", label: "Booking channel calendar", about: "Bring in a room's bookings from Booking.com, Airbnb, Expedia, Vrbo or any channel that gives an iCal (.ics) address. Double bookings with Maiki stays are raised at once." },
  { kind: "ical", category: "Calendar and team chat", label: "Team calendar", about: "Show events from a Google, Outlook or Apple calendar (its secret iCal address), such as conferences and functions.", preset: { channel: "calendar" } },
  { kind: "unifi_ppsk", category: "Wi-Fi and TV", label: "UniFi room Wi-Fi keys", about: "A Wi-Fi key for each room, new for every stay, made at check-in and removed at check-out. Each key joins the room's own network with its TV, so guests cast Netflix or YouTube from their phone to their own room's TV only." },
  { kind: "json", category: "Any other app", label: "Any app with a JSON address", about: "Fetch chosen numbers or text from any app or service that answers in JSON: a booking engine, a POS, a sensor hub, a partner's system, or one that comes out next year." },
  { connect: "webhook", category: "Calendar and team chat", label: "Slack, Microsoft Teams, Google Chat, Discord", about: "Post tickets, check-ins, guest requests and alerts into a team channel. Add an incoming-webhook address under Webhooks." },
  { connect: "calendar", category: "Calendar and team chat", label: "Google Calendar, Outlook, Apple Calendar", about: "Subscribe to the property's bookings calendar (no guest names) with a calendar key. Booking channels can import the same feed to block rooms." },
  { connect: "apikey", category: "Accounting", label: "QuickBooks, Xero, Zoho Books, Sage", about: "Send invoices and payments to your accounting app through Zapier, Make or your accountant's system: an API key with invoice reading, and a webhook for each new invoice." },
  { connect: "apikey", category: "Any other app", label: "Your own systems and dashboards", about: "Let another system read rooms, occupancy, bookings and tickets with an API key that can only read what you choose." },
];

// ------------------------------------------------------------------ helpers for config checks
const num = (v, lo, hi, field) => { const n = Number(v); if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${field} must be a number from ${lo} to ${hi}`); return Math.round(n * 10000) / 10000; };
const CUR = /^[A-Z]{3}$/;
const CHANNELS = ["booking", "airbnb", "expedia", "vrbo", "calendar", "other"];
const pick = (obj, path) => {
  let v = obj;
  for (const k of String(path).split(".")) {
    if (v === null || v === undefined || k === "__proto__" || k === "constructor" || k === "prototype") return undefined;
    v = Array.isArray(v) && /^\d+$/.test(k) ? v[Number(k)] : Object.prototype.hasOwnProperty.call(v, k) ? v[k] : undefined;
  }
  return v;
};
function urlSecret(v, field = "address") {
  const s = String(v || "").trim();
  if (!s || s.length > 2000) throw bad(`${field} is required (at most 2000 characters)`);
  let u; try { u = new URL(s); } catch { throw bad(`${field} is not a valid web address`); }
  if (!/^https?:$/.test(u.protocol)) throw bad(`${field} must start with https://`);
  if (u.username || u.password) throw bad("put passwords and tokens in their own box, not inside the address");
  return s;
}

// ------------------------------------------------------------------ the drivers
const WEATHER_WORDS = { 0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Cloudy", 45: "Fog", 48: "Fog", 51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle", 61: "Light rain", 63: "Rain", 65: "Heavy rain", 80: "Rain showers", 81: "Rain showers", 82: "Heavy showers", 95: "Thunderstorm", 96: "Thunderstorm with hail", 99: "Thunderstorm with hail" };

const DRIVERS = {
  weather: {
    secret: "none",
    check(cfg) {
      return { latitude: num(cfg.latitude, -90, 90, "latitude"), longitude: num(cfg.longitude, -180, 180, "longitude"), place: short(String(cfg.place || "").trim(), 60) };
    },
    async run({ cfg }) {
      const base = process.env.MAIKI_WEATHER_URL || "https://api.open-meteo.com/v1/forecast";
      const q = new URLSearchParams({
        latitude: String(cfg.latitude), longitude: String(cfg.longitude), timezone: "auto", forecast_days: "3",
        current: "temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m",
        daily: "temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code,sunshine_duration,shortwave_radiation_sum",
      });
      const j = await out.getJson(`${base}?${q}`);
      const c = j.current || {}, d = j.daily || {};
      if (typeof c.temperature_2m !== "number") throw new Error("the weather answer has no temperature");
      const current = { temperatureC: c.temperature_2m, humidity: c.relative_humidity_2m ?? null, rainMm: c.precipitation ?? null, windKmh: c.wind_speed_10m ?? null, code: c.weather_code ?? null, words: WEATHER_WORDS[c.weather_code] || "", at: c.time || null };
      const days = (Array.isArray(d.time) ? d.time : []).slice(0, 3).map((day, i) => ({
        day: String(day).slice(0, 10), maxC: d.temperature_2m_max?.[i] ?? null, minC: d.temperature_2m_min?.[i] ?? null, rainMm: d.precipitation_sum?.[i] ?? null,
        words: WEATHER_WORDS[d.weather_code?.[i]] || "", sunHours: d.sunshine_duration?.[i] != null ? Math.round(d.sunshine_duration[i] / 360) / 10 : null,
        solarMj: d.shortwave_radiation_sum?.[i] ?? null,
      }));
      return { items: 1 + days.length, note: `${current.temperatureC} °C${current.words ? ", " + current.words.toLowerCase() : ""}`, data: { current, days, place: cfg.place } };
    },
  },
  fx: {
    secret: "none",
    check(cfg) {
      const base = String(cfg.base || "").toUpperCase();
      if (!CUR.test(base)) throw bad("base must be a three-letter currency code such as KES");
      const symbols = [...new Set((Array.isArray(cfg.symbols) ? cfg.symbols : String(cfg.symbols || "").split(/[,\s]+/)).map((s) => String(s).toUpperCase()).filter(Boolean))];
      if (!symbols.length || symbols.length > 12 || symbols.some((s) => !CUR.test(s))) throw bad("symbols must be 1 to 12 three-letter currency codes such as USD, EUR");
      return { base, symbols };
    },
    async run({ cfg }) {
      const base = process.env.MAIKI_FX_URL || "https://open.er-api.com/v6/latest";
      const j = await out.getJson(`${base}/${cfg.base}`);
      if (!j || typeof j.rates !== "object" || j.result === "error") throw new Error("the exchange-rate answer has no rates");
      const rates = {};
      for (const s of cfg.symbols) {
        const r = Number(j.rates[s]);
        if (Number.isFinite(r) && r > 0) rates[s] = { per1Base: r, base1: Math.round((1 / r) * 10000) / 10000 };
      }
      if (!Object.keys(rates).length) throw new Error("none of the chosen currencies were in the answer");
      return { items: Object.keys(rates).length, note: Object.entries(rates).slice(0, 3).map(([s, r]) => `1 ${s} = ${r.base1} ${cfg.base}`).join(", "), data: { base: cfg.base, rates, updated: j.time_last_update_utc || null } };
    },
  },
  ical: {
    secret: "url",
    async check(cfg, pid) {
      const channel = CHANNELS.includes(cfg.channel) ? cfg.channel : "other";
      let roomId = null, roomNumber = "";
      if (cfg.roomNumber !== undefined && cfg.roomNumber !== null && String(cfg.roomNumber).trim() !== "") {
        roomNumber = short(String(cfg.roomNumber).trim(), 20);
        const r = await db.get("SELECT id FROM rooms WHERE property_id = ? AND number = ?", [pid, roomNumber]);
        if (!r) throw bad(`there is no room ${roomNumber} at this property`);
        roomId = r.id;
      }
      return { channel, roomId, roomNumber };
    },
    async run({ row, cfg, secret, pid }) {
      const text = await out.getText(secret.url, { maxBytes: 4 * 1024 * 1024 });
      if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error("that address does not give a calendar (.ics)");
      const events = parseIcal(text);
      const today = nowIso().slice(0, 10), at = nowIso();
      const keep = events.filter((e) => e.endsOn >= today).slice(0, 2000);
      for (const e of keep) {
        await db.run(`INSERT INTO channel_bookings (id, property_id, integration_id, room_id, uid, starts_on, ends_on, summary, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                      ON CONFLICT (integration_id, uid) DO UPDATE SET room_id = excluded.room_id, starts_on = excluded.starts_on, ends_on = excluded.ends_on, summary = excluded.summary, seen_at = excluded.seen_at`,
          [newId("chb"), pid, row.id, cfg.roomId, e.uid, e.startsOn, e.endsOn, e.summary, at]);
      }
      // a booking that is no longer in the channel's calendar was cancelled there
      await db.run("DELETE FROM channel_bookings WHERE integration_id = ? AND seen_at < ?", [row.id, at]);
      const clashes = cfg.roomId ? await findClashes(row, cfg, keep) : [];
      for (const c of clashes) await raiseClash(row, cfg, c);
      const label = cfg.channel === "calendar" ? "event" : "booking";
      return { items: keep.length, note: `${keep.length} upcoming ${label}${keep.length === 1 ? "" : "s"}${clashes.length ? `, ${clashes.length} clash${clashes.length === 1 ? "" : "es"} with Maiki stays` : ""}`, data: { clashes: clashes.length } };
    },
  },
  json: {
    secret: "url+token",
    check(cfg) {
      const fields = Array.isArray(cfg.fields) ? cfg.fields : [];
      if (!fields.length || fields.length > 20) throw bad("fields must list 1 to 20 values to keep, each with a label and a path such as data.price");
      return {
        fields: fields.map((f, i) => {
          const label = short(String(f && f.label || "").trim(), 40), path = String(f && f.path || "").trim();
          if (!label || !/^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+){0,9}$/.test(path)) throw bad(`field ${i + 1} needs a label and a path such as data.items.0.price`);
          return { label, path };
        }),
      };
    },
    async run({ cfg, secret }) {
      const headers = secret.token ? { authorization: `Bearer ${secret.token}` } : {};
      const j = await out.getJson(secret.url, { headers });
      const values = {};
      let found = 0;
      for (const f of cfg.fields) {
        const v = pick(j, f.path);
        if (v === undefined || v === null || typeof v === "object") values[f.label] = null;
        else { values[f.label] = typeof v === "string" ? short(v, 200) : v; found++; }
      }
      if (!found) throw new Error("none of the fields were found in the app's answer: check the paths");
      return { items: found, note: `${found} of ${cfg.fields.length} values`, data: { values } };
    },
  },
  unifi_ppsk: {
    secret: "url+token", tokenRequired: "API key", onlyOne: true,
    resolve: (url) => require("./roomwifi").resolveController(url),
    check: (cfg, pid) => require("./roomwifi").checkConfig(cfg, pid),
    run: ({ cfg, secret, pid }) => require("./roomwifi").sync(pid, cfg, secret),
  },
};
const KINDS = Object.keys(DRIVERS);

// ------------------------------------------------------------------ iCal
function icalDate(v) {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(String(v || ""));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
/** The events of an iCal text: { uid, startsOn, endsOn, summary: "reserved" | "blocked" }. Names are never kept. */
function parseIcal(text) {
  const lines = String(text).replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/);
  const events = []; let cur = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT/i.test(line)) { cur = {}; continue; }
    if (/^END:VEVENT/i.test(line)) {
      if (cur && cur.uid && cur.start) {
        const end = cur.end && cur.end > cur.start ? cur.end : addDay(cur.start);
        if (!cur.cancelled) events.push({ uid: short(cur.uid, 200), startsOn: cur.start, endsOn: end, summary: /not available|unavailable|blocked|closed/i.test(cur.summary || "") ? "blocked" : "reserved" });
      }
      cur = null; continue;
    }
    if (!cur) continue;
    const i = line.indexOf(":"); if (i < 0) continue;
    const name = line.slice(0, i).split(";")[0].toUpperCase(), value = line.slice(i + 1).trim();
    if (name === "UID") cur.uid = value;
    else if (name === "DTSTART") cur.start = icalDate(value);
    else if (name === "DTEND") cur.end = icalDate(value);
    else if (name === "SUMMARY") cur.summary = value;
    else if (name === "STATUS" && /CANCELLED/i.test(value)) cur.cancelled = true;
    if (events.length >= 5000) break;
  }
  return events;
}
function addDay(ymd) { const d = new Date(ymd + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); }

/** Channel bookings (not blocks) that overlap a Maiki stay in the same room. */
async function findClashes(row, cfg, events) {
  const reserved = events.filter((e) => e.summary === "reserved");
  if (!reserved.length) return [];
  const stays = await db.all(`SELECT id, arrival_at, departure_at, status FROM room_stays WHERE room_id = ? AND status IN ('confirmed','waiting','in_house')`, [cfg.roomId]);
  const out2 = [];
  for (const e of reserved) {
    const hit = stays.find((s) => {
      const a = String(s.arrival_at || "").slice(0, 10), d = String(s.departure_at || "").slice(0, 10);
      return a && a < e.endsOn && (!d || d > e.startsOn);
    });
    if (hit) out2.push({ ...e, stayId: hit.id });
  }
  return out2;
}
async function raiseClash(row, cfg, c) {
  const repo = require("../db/repository");
  const inbox = require("./inbox");
  const staff = await db.all("SELECT id FROM users WHERE property_id = ? AND role IN ('admin','manager','frontdesk') AND disabled_at IS NULL", [row.property_id]);
  const key = `clash:${row.id}:${c.uid}:${c.startsOn}`;
  const fresh = !(await db.get("SELECT 1 AS x FROM inbox WHERE dedupe_key = ?", [key]));
  if (!fresh) return;
  await inbox.add(staff.map((s) => s.id), { propertyId: row.property_id, kind: "booking_clash", title: `Double booking: room ${cfg.roomNumber}, ${c.startsOn} to ${c.endsOn}`, body: `${row.name} has a booking that overlaps a Maiki stay in the same room. Move one of them.`, link: "#/integrations", dedupeKey: key });
  await repo.audit("system", "integration.booking_clash", { propertyId: row.property_id, integrationId: row.id, roomId: cfg.roomId, startsOn: c.startsOn, endsOn: c.endsOn, stayId: c.stayId });
}

// ------------------------------------------------------------------ setting up
/** Check and clean what the portal sent for a new or changed integration. Returns { cfg, secretObj|undefined }. */
async function checkInput(kind, pid, body, { creating }) {
  const d = DRIVERS[kind];
  if (!d) throw bad(`kind must be one of: ${KINDS.join(", ")}`);
  const cfg = await d.check(body.config && typeof body.config === "object" ? body.config : {}, pid);
  let secretObj;
  if (d.secret !== "none") {
    if (body.url !== undefined || creating) {
      secretObj = { url: urlSecret(body.url) };
      if (d.secret === "url+token" && body.token) {
        const t = String(body.token);
        if (t.length > 2000 || /[\r\n]/.test(t)) throw bad("token must be one line of at most 2000 characters");
        secretObj.token = t;
      }
      if (d.tokenRequired && !secretObj.token) throw bad(`the ${d.tokenRequired} is required with the address`);
      await (d.resolve || out.resolve)(secretObj.url).catch((e) => { throw bad(e.message); });
    }
  }
  return { cfg, secretObj };
}
const everyOf = (v, fallback) => {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 5 || n > 1440) throw bad("everyMin must be a whole number of minutes from 5 to 1440");
  return n;
};
const DEFAULT_EVERY = { weather: 60, fx: 360, ical: 30, json: 30, unifi_ppsk: 5 };

async function create(pid, body, by) {
  const kind = String(body.kind || "");
  const name = short(String(body.name || "").trim(), 80);
  if (!name) throw bad("name is required");
  const count = await db.get("SELECT COUNT(*) AS n FROM integrations WHERE property_id = ?", [pid]);
  if (Number(count.n) >= LIMIT_PER_PROPERTY) throw new HttpError(409, "too_many", `a property can have at most ${LIMIT_PER_PROPERTY} integrations`);
  if (DRIVERS[kind] && DRIVERS[kind].onlyOne && (await db.get("SELECT 1 AS x FROM integrations WHERE property_id = ? AND kind = ?", [pid, kind]))) throw new HttpError(409, "already_connected", "this property already has one: change or remove it first");
  const { cfg, secretObj } = await checkInput(kind, pid, body, { creating: true });
  const at = nowIso(), id = newId("intg");
  await db.run(`INSERT INTO integrations (id, property_id, kind, name, config, secret_sealed, enabled, every_min, created_at, created_by, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    [id, pid, kind, name, JSON.stringify(cfg), secretObj ? secrets.seal(JSON.stringify(secretObj)) : null, everyOf(body.everyMin, DEFAULT_EVERY[kind]), at, by, at]);
  return db.get("SELECT * FROM integrations WHERE id = ?", [id]);
}
async function update(row, body) {
  const sets = [], args = [];
  if (body.name !== undefined) { const n = short(String(body.name || "").trim(), 80); if (!n) throw bad("name is required"); sets.push("name = ?"); args.push(n); }
  if (body.config !== undefined || body.url !== undefined) {
    const { cfg, secretObj } = await checkInput(row.kind, row.property_id, { config: body.config || JSON.parse(row.config), url: body.url, token: body.token }, { creating: false });
    sets.push("config = ?"); args.push(JSON.stringify(cfg));
    if (secretObj) { sets.push("secret_sealed = ?"); args.push(secrets.seal(JSON.stringify(secretObj))); }
  }
  if (body.everyMin !== undefined) { sets.push("every_min = ?"); args.push(everyOf(body.everyMin)); }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") throw bad("enabled must be true or false");
    sets.push("enabled = ?"); args.push(body.enabled ? 1 : 0);
    if (body.enabled) { sets.push("fails = 0"); }
  }
  if (!sets.length) throw bad("nothing to change");
  sets.push("updated_at = ?"); args.push(nowIso());
  await db.run(`UPDATE integrations SET ${sets.join(", ")} WHERE id = ?`, [...args, row.id]);
  return db.get("SELECT * FROM integrations WHERE id = ?", [row.id]);
}
/**
 * Before removing: room Wi-Fi keys come off the controller while it can still be reached (best effort, outside the
 * database transaction). Returns false when the controller could not be reached, so the portal can say so.
 */
async function beforeRemove(row) {
  if (row.kind !== "unifi_ppsk") return true;
  try { await require("./roomwifi").sync(row.property_id, { ...JSON.parse(row.config || "{}"), rooms: [] }, JSON.parse(secrets.open(row.secret_sealed))); return true; } catch { return false; }
}
async function remove(row) {
  if (row.kind === "unifi_ppsk") await db.run("DELETE FROM room_wifi_keys WHERE property_id = ?", [row.property_id]);
  for (const t of ["integration_runs", "integration_data", "channel_bookings"]) await db.run(`DELETE FROM ${t} WHERE integration_id = ?`, [row.id]);
  await db.run("DELETE FROM integrations WHERE id = ?", [row.id]);
}

// ------------------------------------------------------------------ running
const running = new Set();
const FAIL_ALERT_AT = 3;

/** Run one integration now. Never throws for the app's own problems: they are stored as the last error. */
async function runOne(row, via = "schedule") {
  if (running.has(row.id)) return { ok: false, note: "already running", busy: true };
  running.add(row.id);
  const t0 = Date.now(), startedAt = nowIso();
  let ok = false, items = 0, note = "";
  try {
    const d = DRIVERS[row.kind];
    if (!d) throw new Error(`unknown kind ${row.kind}`);
    let secret = {};
    if (d.secret !== "none") {
      try { secret = JSON.parse(secrets.open(row.secret_sealed)); } catch { throw new Error("the saved address cannot be opened with this server's key: enter it again"); }
    }
    const r = await d.run({ row, cfg: JSON.parse(row.config || "{}"), secret, pid: row.property_id });
    ok = true; items = r.items || 0; note = short(r.note || "", 200);
    if (r.data) {
      await db.run(`INSERT INTO integration_data (property_id, integration_id, dkey, value, fetched_at) VALUES (?, ?, 'latest', ?, ?)
                    ON CONFLICT (integration_id, dkey) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at`,
        [row.property_id, row.id, JSON.stringify(r.data).slice(0, 64000), startedAt]);
    }
    await db.run("UPDATE integrations SET status = 'ok', fails = 0, last_run_at = ?, last_ok_at = ?, last_error = '', last_note = ? WHERE id = ?", [startedAt, startedAt, note, row.id]);
  } catch (e) {
    note = short(e && e.message ? e.message : String(e), 200);
    const fails = Number(row.fails || 0) + 1;
    await db.run("UPDATE integrations SET status = 'error', fails = ?, last_run_at = ?, last_error = ? WHERE id = ?", [fails, startedAt, note, row.id]);
    if (fails === FAIL_ALERT_AT) await failedAlert(row, note);
  } finally {
    running.delete(row.id);
  }
  await db.run("INSERT INTO integration_runs (id, property_id, integration_id, started_at, ms, ok, items, note, via) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [newId("irun"), row.property_id, row.id, startedAt, Date.now() - t0, ok ? 1 : 0, items, note, via]);
  return { ok, items, note };
}
async function failedAlert(row, why) {
  const repo = require("../db/repository");
  const staff = await db.all("SELECT id FROM users WHERE property_id = ? AND role IN ('admin','manager') AND disabled_at IS NULL", [row.property_id]);
  await require("./inbox").add(staff.map((s) => s.id), { propertyId: row.property_id, kind: "integration_failed", title: `${row.name} has stopped updating`, body: `The last ${FAIL_ALERT_AT} tries failed: ${why}`, link: "#/integrations", dedupeKey: `intfail:${row.id}:${nowIso().slice(0, 10)}` });
  await repo.audit("system", "integration.failed", { propertyId: row.property_id, integrationId: row.id, name: row.name, kind: row.kind, fails: FAIL_ALERT_AT });
}

/** How long to wait after the last run: the set interval, longer after repeated failures (up to 6 times). */
const dueAfterMs = (row) => row.every_min * 60000 * Math.min(6, 1 + Math.max(0, Number(row.fails || 0) - 1));

let lastPrune = 0;
/** Every minute: run what is due, a few at a time. */
async function tick() {
  return tenant.system(async () => {
    const rows = await db.all("SELECT * FROM integrations WHERE enabled = 1 ORDER BY last_run_at");
    const now = Date.now();
    const due = rows.filter((r) => !r.last_run_at || now - Date.parse(r.last_run_at) >= dueAfterMs(r)).slice(0, 40);
    for (let i = 0; i < due.length; i += 4) await Promise.all(due.slice(i, i + 4).map((r) => runOne(r, "schedule").catch((e) => console.error("[integrations]", e.message))));
    if (now - lastPrune > 3600000) {
      lastPrune = now;
      await db.run("DELETE FROM integration_runs WHERE started_at < ?", [new Date(now - 30 * 86400000).toISOString()]);
    }
    return due.length;
  });
}

/** What the portal may see of one integration: never the address or token. */
function shape(row, data) {
  let cfg = {}; try { cfg = JSON.parse(row.config || "{}"); } catch { /* shown empty */ }
  let latest = null; if (data) { try { latest = JSON.parse(data.value); } catch { /* none */ } }
  return {
    id: row.id, propertyId: row.property_id, kind: row.kind, name: row.name, config: cfg, hasSecret: !!row.secret_sealed,
    enabled: !!Number(row.enabled), everyMin: row.every_min, status: row.status, fails: row.fails,
    lastRunAt: row.last_run_at, lastOkAt: row.last_ok_at, lastError: row.last_error, lastNote: row.last_note,
    createdAt: row.created_at, latest, latestAt: data ? data.fetched_at : null,
  };
}

module.exports = { CATALOGUE, KINDS, DRIVERS, parseIcal, pick, create, update, beforeRemove, remove, runOne, tick, shape, dueAfterMs };
