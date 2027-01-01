// Room Wi-Fi keys: one Wi-Fi key per room, new for every stay, so guests can cast their own apps (Netflix, YouTube,
// Showmax, Prime...) from their phone to the Google TV in their room and to nobody else's.
//
//   How it works  The property has one guest Wi-Fi name (SSID) with private pre-shared keys (UniFi "PPSK"): every key
//                 puts the phone on its own network (VLAN). Each room's network has that room's TV on it, so a phone
//                 joined with room 204's key sees only room 204's TV in its Cast list.
//   Check-in      Maiki makes a 12-character key for the stay and sends it to the controller with the room's network.
//   Check-out     The key is removed from the controller, so the last guest's phone can no longer reach the TV.
//   Every run     (the integration's schedule, every 5 minutes, and right after a check-in, check-out or move) the
//                 controller's list is brought in line with the stays: missing keys are added, old ones removed. Keys
//                 that the property's IT person added by hand are left alone; only keys Maiki made are touched.
//   A failure     The guest sees no key ("Ask reception for the Wi-Fi"), never an old or unsent one; reception and
//                 managers get one inbox notice per key; the next run tries again.
//
// Rules: keys are sealed with the master key; they never go to logs, the audit trail or the integration history (only
// "key made for room 204"); a guest sees only their own room's key; staff see a key only after confirming it's them.
// The controller is on the property's own network, so, as for cameras, only private addresses are accepted.
const crypto = require("crypto");
const dns = require("dns");
const net = require("net");
const http = require("http");
const https = require("https");
const db = require("../db/connection");
const tenant = require("./tenant");
const secrets = require("./secrets");
const { id: newId } = require("./ids");
const { HttpError } = require("./errors");

const nowIso = () => new Date().toISOString();
const bad = (msg) => new HttpError(400, "invalid_request", msg);
const KIND = "unifi_ppsk";

// ------------------------------------------------------------------ keys
// Lower-case letters and digits without the ones that look alike (i l o 0 1): easy to read off a TV and type on a phone.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const KEY_LENGTH = 12; // about 59 bits: far beyond guessing over Wi-Fi, and WPA2 needs at least 8 characters
function newKey() {
  let k = "";
  for (let i = 0; i < KEY_LENGTH; i++) k += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return k;
}
const openKey = (row) => { try { return secrets.open(row.key_sealed); } catch { return null; } };

// ------------------------------------------------------------------ the controller's address
const loopbackOk = () => process.env.MAIKI_ROOMWIFI_ALLOW_LOOPBACK === "1";
const isLoopback = (a) => a === "::1" || /^127\./.test(a) || /^::ffff:127\./.test(a);
/** Check the controller's address: private only (it is on the property's network). Throws Error(reason). */
async function resolveController(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl)); } catch { throw new Error("not a valid address (use https://192.168.1.1)"); }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && process.env.NODE_ENV !== "production")) throw new Error("the controller address must start with https://");
  if (u.username || u.password) throw new Error("put the API key in its own box, not inside the address");
  if (u.pathname !== "/" || u.search) throw new Error("give only the controller's address, such as https://192.168.1.1, without a path");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let addrs;
  if (net.isIP(host)) addrs = [host];
  else { try { addrs = (await dns.promises.lookup(host, { all: true })).map((a) => a.address); } catch { throw new Error(`${host} cannot be found on the network`); } }
  const { isPrivate } = require("./vision");
  if (!addrs.length || !addrs.every((a) => isPrivate(a) || (loopbackOk() && isLoopback(a)))) throw new Error("the Wi-Fi controller must be on the property's own network (a private address such as 192.168.1.1)");
  return { url: u, address: addrs[0] };
}

const MAX_ANSWER = 1024 * 1024;
/** One call to the UniFi Network application on a UniFi OS console. Resolves the JSON answer; rejects with Error(reason). */
async function call(conn, method, path, body) {
  const { url, address } = await resolveController(conn.url);
  const pin = conn.certSha256 ? conn.certSha256.toUpperCase() : "";
  const payload = body == null ? null : Buffer.from(JSON.stringify(body));
  const lib = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, v) => { if (!done) { done = true; fn(v); } };
    const req = lib.request({
      host: address, port: url.port || (url.protocol === "https:" ? 443 : 80), path, method,
      headers: { Host: url.host, "X-API-KEY": conn.apiKey, Accept: "application/json", "User-Agent": "MaikiOS-RoomWifi/1", ...(payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : {}) },
      // consoles on the property network have self-made certificates: the address is pinned and private, and the
      // certificate's fingerprint is checked when one is saved
      rejectUnauthorized: false, servername: net.isIP(url.hostname) ? undefined : url.hostname, timeout: 8000, agent: false,
    }, (res) => {
      if (pin) {
        const fp = String(res.socket && res.socket.getPeerCertificate ? res.socket.getPeerCertificate().fingerprint256 || "" : "").replace(/:/g, "").toUpperCase();
        if (fp !== pin) { res.resume(); req.destroy(); return finish(reject, new Error("the controller's certificate is not the one saved: check the fingerprint")); }
      }
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); return finish(reject, new Error(`the controller answered with a redirect (${res.statusCode}): check the address`)); }
      const chunks = []; let size = 0;
      res.on("data", (c) => { size += c.length; if (size > MAX_ANSWER) { req.destroy(); return finish(reject, new Error("the controller's answer is too large")); } chunks.push(c); });
      res.on("end", () => {
        if (res.statusCode === 401 || res.statusCode === 403) return finish(reject, new Error("the controller refused the API key"));
        if (res.statusCode === 404) return finish(reject, new Error("the controller has no such site or Wi-Fi network: check the site and network ID"));
        if (res.statusCode < 200 || res.statusCode > 299) return finish(reject, new Error(`the controller answered ${res.statusCode}`));
        try { finish(resolve, JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { finish(reject, new Error("the controller's answer is not JSON")); }
      });
      res.on("error", (e) => finish(reject, new Error(e.code || e.message)));
    });
    req.on("timeout", () => req.destroy(new Error("the controller did not answer within 8 seconds")));
    req.on("error", (e) => finish(reject, new Error(e.code === "ECONNREFUSED" ? "the controller refused the connection" : e.code === "EHOSTUNREACH" || e.code === "ENETUNREACH" ? "the controller cannot be reached from the Maiki server" : e.message)));
    if (payload) req.write(payload);
    req.end();
  });
}
const wlanPath = (cfg) => `/proxy/network/api/s/${encodeURIComponent(cfg.site)}/rest/wlanconf/${encodeURIComponent(cfg.wlanId)}`;
async function readWlan(conn, cfg) {
  const j = await call(conn, "GET", wlanPath(cfg));
  const w = j && Array.isArray(j.data) ? j.data[0] : null;
  if (!w) throw new Error("the controller has no such Wi-Fi network: check the network ID");
  return { name: String(w.name || ""), enabled: !!w.private_preshared_keys_enabled, keys: Array.isArray(w.private_preshared_keys) ? w.private_preshared_keys.filter((k) => k && typeof k.password === "string") : [] };
}

// ------------------------------------------------------------------ the integration's settings
const HEX24 = /^[a-f0-9]{24}$/i;
/** Check the settings the portal sent: { site, wlanId, rooms: [{ roomNumber, networkId }] | "204 = 64f…" lines, certSha256? }. */
async function checkConfig(cfg, pid) {
  const site = String(cfg.site || "default").trim();
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(site)) throw bad("site must be the UniFi site name, such as default");
  const wlanId = String(cfg.wlanId || "").trim();
  if (!HEX24.test(wlanId)) throw bad("network ID must be the guest Wi-Fi's ID from the controller (24 letters and digits)");
  let list = cfg.rooms;
  if (typeof list === "string") {
    list = list.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => { const m = /^([^=:\s]+)\s*[=:\s]\s*(\S+)$/.exec(l); return m ? { roomNumber: m[1], networkId: m[2] } : { roomNumber: l, networkId: "" }; });
  }
  if (!Array.isArray(list) || !list.length || list.length > 500) throw bad("rooms must list 1 to 500 rooms, each with the ID of its own network (VLAN)");
  const rooms = [], seen = new Set();
  for (const r of list) {
    const roomNumber = String(r && r.roomNumber || "").trim().slice(0, 20), networkId = String(r && r.networkId || "").trim();
    if (!roomNumber || !HEX24.test(networkId)) throw bad(`room ${roomNumber || "?"} needs its network's ID from the controller (24 letters and digits)`);
    if (seen.has(roomNumber)) throw bad(`room ${roomNumber} is listed twice`);
    if (!(await db.get("SELECT id FROM rooms WHERE property_id = ? AND number = ?", [pid, roomNumber]))) throw bad(`there is no room ${roomNumber} at this property`);
    seen.add(roomNumber); rooms.push({ roomNumber, networkId: networkId.toLowerCase() });
  }
  const certSha256 = String(cfg.certSha256 || "").replace(/[:\s]/g, "").toUpperCase();
  if (certSha256 && !/^[A-F0-9]{64}$/.test(certSha256)) throw bad("the certificate fingerprint must be its SHA-256 (64 letters and digits)");
  return { site, wlanId: wlanId.toLowerCase(), rooms, certSha256 };
}

// ------------------------------------------------------------------ bringing the controller in line with the stays
/** Make keys for in-house stays that have none, and mark keys of ended stays to be removed. */
async function plan(pid, cfg) {
  const mapped = new Map(cfg.rooms.map((r) => [r.roomNumber, r.networkId]));
  const rooms = await db.all("SELECT id, number FROM rooms WHERE property_id = ?", [pid]);
  const netOf = new Map(rooms.filter((r) => mapped.has(r.number)).map((r) => [r.id, mapped.get(r.number)]));
  const inHouse = new Map((await db.all("SELECT id, room_id FROM room_stays WHERE property_id = ? AND status = 'in_house'", [pid])).map((s) => [s.room_id, s.id]));
  const live = await db.all("SELECT * FROM room_wifi_keys WHERE property_id = ? AND state IN ('pending','active','failed')", [pid]);
  let made = 0, retired = 0;
  for (const k of live) {
    if (!netOf.has(k.room_id) || inHouse.get(k.room_id) !== k.stay_id || !openKey(k)) {
      await db.run("UPDATE room_wifi_keys SET state = 'retiring' WHERE id = ?", [k.id]); retired++;
    }
  }
  const still = new Set(live.filter((k) => netOf.has(k.room_id) && inHouse.get(k.room_id) === k.stay_id && openKey(k)).map((k) => k.room_id));
  for (const [roomId, stayId] of inHouse) {
    if (!netOf.has(roomId) || still.has(roomId)) continue;
    await db.run("INSERT INTO room_wifi_keys (id, property_id, room_id, stay_id, key_sealed, state, created_at, created_by) VALUES (?, ?, ?, ?, ?, 'pending', ?, 'system')",
      [newId("rwk"), pid, roomId, stayId, secrets.seal(newKey()), nowIso()]);
    made++;
  }
  return { netOf, made, retired };
}
const keySet = (keys) => keys.map((k) => `${k.password}\u0000${k.networkconf_id || ""}`).sort().join("\u0001");

/**
 * One run for a property (the integration driver calls this): plan, then send the whole list to the controller.
 * Returns { items, note, data } for the integration history. Never puts a key in what it returns.
 */
async function sync(pid, cfg, secret) {
  const conn = { url: secret.url, apiKey: secret.token || "", certSha256: cfg.certSha256 || "" };
  if (!conn.apiKey) throw new Error("the controller's API key is missing: enter it again");
  const { netOf, made, retired } = await plan(pid, cfg);
  const rows = await db.all("SELECT * FROM room_wifi_keys WHERE property_id = ?", [pid]);
  const ours = new Set(rows.map(openKey).filter(Boolean));
  const live = rows.filter((k) => k.state !== "retiring");
  try {
    const w = await readWlan(conn, cfg);
    const kept = w.keys.filter((k) => !ours.has(k.password));
    const want = live.map((k) => ({ password: openKey(k), networkconf_id: netOf.get(k.room_id) })).filter((k) => k.password && k.networkconf_id);
    const next = [...kept.map((k) => ({ ...k })), ...want];
    const changed = !w.enabled || keySet(next) !== keySet(w.keys);
    if (changed) await call(conn, "PUT", wlanPath(cfg), { private_preshared_keys_enabled: true, private_preshared_keys: next });
    // Only the rows this run read and sent: a key made or retired meanwhile (reception, a check-out) waits for the next
    // run, so an unsent key is never marked sent and a key still on the controller is never forgotten.
    const at = nowIso();
    const sent = live.filter((k) => k.state !== "active" && openKey(k) && netOf.has(k.room_id)).map((k) => k.id);
    const gone = rows.filter((k) => k.state === "retiring").map((k) => k.id);
    for (const id of sent) await db.run("UPDATE room_wifi_keys SET state = 'active', pushed_at = COALESCE(pushed_at, ?), last_error = '', notified = 0 WHERE id = ? AND state IN ('pending','failed')", [at, id]);
    for (const id of gone) await db.run("DELETE FROM room_wifi_keys WHERE id = ? AND state = 'retiring'", [id]);
    const note = `${want.length} room key${want.length === 1 ? "" : "s"} on ${w.name || "the guest Wi-Fi"}${made ? `, ${made} new` : ""}${retired ? `, ${retired} removed` : ""}${kept.length ? `, ${kept.length} other key${kept.length === 1 ? "" : "s"} left as they were` : ""}${changed ? "" : " (no change needed)"}`;
    return { items: want.length, note, data: { ssid: w.name, roomKeys: want.length, otherKeys: kept.length, rooms: netOf.size } };
  } catch (e) {
    const why = String(e && e.message || e).slice(0, 200);
    for (const k of live.filter((x) => x.state !== "active")) await db.run("UPDATE room_wifi_keys SET state = 'failed', last_error = ? WHERE id = ? AND state IN ('pending','failed')", [why, k.id]);
    await noticeFailures(pid);
    throw e;
  }
}

/** Reception and managers hear once per key that a guest is waiting for their Wi-Fi key. */
async function noticeFailures(pid) {
  const rows = await db.all("SELECT k.id, k.room_id, k.last_error, r.number FROM room_wifi_keys k JOIN rooms r ON r.id = k.room_id WHERE k.property_id = ? AND k.state = 'failed' AND k.notified = 0", [pid]);
  if (!rows.length) return;
  const staff = (await db.all("SELECT id FROM users WHERE property_id = ? AND role IN ('admin','manager','frontdesk') AND disabled_at IS NULL", [pid])).map((u) => u.id);
  const inbox = require("./inbox");
  for (const r of rows) {
    await inbox.add(staff, { propertyId: pid, kind: "room_wifi_failed", title: `Room ${r.number}'s Wi-Fi key could not be sent to the controller`,
      body: `The guest's app and TV say "Ask reception for the Wi-Fi" until it works. Maiki tries again every few minutes. The controller said: ${r.last_error}`,
      link: `#/rooms/${encodeURIComponent(r.number)}`, dedupeKey: `roomwifi:${r.id}` });
    await db.run("UPDATE room_wifi_keys SET notified = 1 WHERE id = ?", [r.id]);
  }
  await require("../db/repository").audit("system", "roomwifi.push_failed", { propertyId: pid, rooms: rows.map((r) => r.number) });
}

// ------------------------------------------------------------------ after a stay changes
const again = new Map();
/** Run the property's room Wi-Fi integration soon (after a check-in, check-out or move). Never waits or fails. */
function kick(pid) {
  setImmediate(() => tenant.system(async () => {
    const rows = await db.all("SELECT * FROM integrations WHERE property_id = ? AND kind = ? AND enabled = 1", [pid, KIND]);
    for (const row of rows) {
      const r = await require("./integrations").runOne(row, "stay");
      // already running: it may have read the stays before this change, so run once more after it
      if (r.busy && !again.has(row.id)) again.set(row.id, setTimeout(() => { again.delete(row.id); kick(pid); }, 3000).unref());
    }
  }).catch((e) => console.error("[roomwifi]", e.message)));
}

// ------------------------------------------------------------------ what people see
/** Is room Wi-Fi by key switched on at this property? The enabled integration's row, or null. */
const integrationOf = (pid) => db.get("SELECT * FROM integrations WHERE property_id = ? AND kind = ? AND enabled = 1 ORDER BY created_at LIMIT 1", [pid, KIND]);
async function ssidOf(row) {
  const d = await db.get("SELECT value FROM integration_data WHERE integration_id = ? AND dkey = 'latest'", [row.id]);
  try { return d ? String(JSON.parse(d.value).ssid || "") : ""; } catch { return ""; }
}
/**
 * The Wi-Fi a room's guest should use: null when room keys are not in use at the property (the property's own Wi-Fi
 * applies); otherwise { perRoom: true, name, password|null } where password is null until the room's key is on the
 * controller ("Ask reception for the Wi-Fi").
 */
async function forRoom(pid, roomId, stayId) {
  const row = await integrationOf(pid);
  if (!row || !(await mapped(row, roomId))) return null; // a room without its own network keeps the property's Wi-Fi
  const name = await ssidOf(row);
  const k = roomId && stayId ? await db.get("SELECT * FROM room_wifi_keys WHERE property_id = ? AND room_id = ? AND stay_id = ? AND state = 'active' ORDER BY created_at DESC LIMIT 1", [pid, roomId, stayId]) : null;
  const password = k ? openKey(k) : null;
  return { perRoom: true, name, password: name ? password : null };
}
/** Is this room in the integration's room-to-network list? */
async function mapped(row, roomId) {
  let cfg = {}; try { cfg = JSON.parse(row.config || "{}"); } catch { /* none */ }
  const room = roomId ? await db.get("SELECT number FROM rooms WHERE id = ?", [roomId]) : null;
  return !!room && Array.isArray(cfg.rooms) && cfg.rooms.some((r) => r.roomNumber === room.number);
}
/** For staff: a room's key state (never the key itself); null when the room has no key of its own. */
async function stateOf(pid, roomId) {
  const row = await integrationOf(pid);
  if (!row || !(await mapped(row, roomId))) return null;
  const k = await db.get("SELECT state, created_at, pushed_at, last_error FROM room_wifi_keys WHERE property_id = ? AND room_id = ? AND state IN ('pending','active','failed') ORDER BY created_at DESC LIMIT 1", [pid, roomId]);
  return { on: true, state: k ? k.state : "none", madeAt: k ? k.created_at : null, sentAt: k ? k.pushed_at : null, problem: k && k.state === "failed" ? k.last_error : "" };
}
/** Staff: the room's current key (after step-up, audited by the caller). */
async function keyOf(pid, roomId) {
  const k = await db.get("SELECT * FROM room_wifi_keys WHERE property_id = ? AND room_id = ? AND state IN ('pending','active','failed') ORDER BY created_at DESC LIMIT 1", [pid, roomId]);
  return k ? { key: openKey(k), state: k.state } : null;
}
/** Staff: "Make a new key" for a room with a guest in it. The old key is removed on the next run (started now). */
async function renew(pid, roomId, by) {
  const row = await integrationOf(pid);
  if (!row) throw new HttpError(409, "not_set_up", "room Wi-Fi keys are not set up at this property (Integrations → UniFi room Wi-Fi keys)");
  const stay = await db.get("SELECT id FROM room_stays WHERE room_id = ? AND status = 'in_house'", [roomId]);
  if (!stay) throw new HttpError(409, "no_guest", "there is no guest checked in to this room");
  await db.run("UPDATE room_wifi_keys SET state = 'retiring' WHERE property_id = ? AND room_id = ? AND state IN ('pending','active','failed')", [pid, roomId]);
  await db.run("INSERT INTO room_wifi_keys (id, property_id, room_id, stay_id, key_sealed, state, created_at, created_by) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)",
    [newId("rwk"), pid, roomId, stay.id, secrets.seal(newKey()), nowIso(), by]);
  kick(pid);
}

module.exports = { KIND, ALPHABET, KEY_LENGTH, newKey, resolveController, checkConfig, sync, kick, forRoom, stateOf, keyOf, renew, integrationOf };
