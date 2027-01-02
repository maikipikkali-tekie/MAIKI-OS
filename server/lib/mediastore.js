// The property's media server, from the app's side (the box runs media-store.js; see docs/media-server.md).
//
//   when      a property with a media server keeps its uploads and its film library there; everything else (the list,
//             channels, the guide, who may watch) stays in the app. A property without one works exactly as before.
//   address   must be on the property's own network or its Tailscale network (private addresses, the same rule as the
//             relay and the cameras), is resolved once and connected to directly, redirects are never followed, every
//             call has a time limit and a size cap. The address and password are sealed with the master key and never
//             leave the app.
//   signed    every call is signed with the store password (lib/storesign.js); playback links are signed and expire.
//   playback  the app streams films from the store to the TV (Range passed on, so seeking works). TVs never talk to
//             the store: the TV page only plays from the app's own address, and the box has no public certificate.
//   down      a call that fails marks the server offline; the property's managers and the super admins get one inbox
//             notice a day while it stays down. Uploads answer 503 media_server_unreachable in plain words.
const http = require("http");
const https = require("https");
const dns = require("dns");
const net = require("net");
const db = require("../db/connection");
const secrets = require("./secrets");
const sign = require("./storesign");

const DEFAULT_PORT = 8890;
const nowIso = () => new Date().toISOString();
const iso = (v) => (v == null ? null : v instanceof Date ? v.toISOString() : /Z$|[+-]\d\d:?\d\d$/.test(String(v)) ? String(v) : String(v).replace(" ", "T") + "Z");
const open = (v) => { if (!v) return ""; try { return secrets.open(v); } catch { return ""; } };
const unreachable = (reason) => Object.assign(new Error(reason), { code: "media_server_unreachable" });

/** Check an address and pick the IP to connect to. Throws Error(reason). */
async function resolve(rawUrl, what = "media server") {
  let u;
  try { u = new URL(String(rawUrl)); } catch { throw new Error(`not a valid address (use http://100.64.0.5:${DEFAULT_PORT})`); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("only http:// or https:// addresses");
  if (u.username || u.password) throw new Error(`put the ${what}'s password in its own box, not in the address`);
  if (u.pathname !== "/" || u.search || u.hash) throw new Error(`give the ${what}'s address only, without a path`);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let addrs;
  if (net.isIP(host)) addrs = [host];
  else { try { addrs = (await dns.promises.lookup(host, { all: true })).map((a) => a.address); } catch { throw new Error(`that ${what} name cannot be found on the network`); } }
  const { isPrivate } = require("./vision");
  const any = process.env.MAIKI_CAMERA_ALLOW_ANY_ADDRESS === "1";
  if (!addrs.length || (!any && !addrs.every(isPrivate))) throw new Error(`the ${what} must be on the property's own network or its Tailscale network (a private address such as 192.168.x.x or 100.x.x.x)`);
  return { url: u, address: addrs[0], port: u.port ? Number(u.port) : DEFAULT_PORT };
}

// ------------------------------------------------------------------ settings
async function row(pid) { return db.get("SELECT * FROM media_stores WHERE property_id = ?", [pid]); }
/** The property's media server, ready to call ({ url, address, port, secret }), or null when there is none. */
async function target(pid) {
  const r = await row(pid);
  if (!r) return null;
  let t;
  try { t = await resolve(open(r.url_sealed)); } catch (e) { throw unreachable(e.message); }
  return { ...t, secret: open(r.secret_sealed) };
}
async function save(pid, { url, password }, by) {
  const { url: u } = await resolve(url);
  const old = await row(pid);
  // a saved password belongs to the old address: never send it to a new one unless typed again
  let sealed = old ? old.secret_sealed : null;
  if (password) sealed = secrets.seal(String(password));
  else if (!old || old.host !== u.host) throw new Error(old ? "the media server's address changed: type its password again" : "type the media server's password");
  if (old) await db.run("UPDATE media_stores SET url_sealed = ?, secret_sealed = ?, host = ?, status = 'unknown', last_error = '', updated_at = ?, updated_by = ? WHERE property_id = ?", [secrets.seal(u.origin), sealed, u.host, nowIso(), by, pid]);
  else await db.run("INSERT INTO media_stores (property_id, url_sealed, secret_sealed, host, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)", [pid, secrets.seal(u.origin), sealed, u.host, nowIso(), by]);
  return { host: u.host };
}
async function remove(pid) { await db.run("DELETE FROM media_stores WHERE property_id = ?", [pid]); }
function shape(r) {
  if (!r) return { configured: false, host: "", status: "unknown", hasPassword: false, lastCheckAt: null, lastError: "", freeBytes: null, totalBytes: null };
  return { configured: true, host: r.host, status: r.status, hasPassword: !!r.secret_sealed, lastCheckAt: iso(r.last_check_at), lastError: r.last_error || "", freeBytes: r.free_bytes == null ? null : Number(r.free_bytes), totalBytes: r.total_bytes == null ? null : Number(r.total_bytes) };
}

// ------------------------------------------------------------------ calls
// Connections to the box are kept open and reused: a film plays as many Range requests, and a new connection each
// time cost ~2.5 ms (p95 ~6 ms) on the property network against ~1 ms kept open. The store closes an idle connection
// after 5 s (media-store.js keepAliveTimeout), so ours are dropped after 4 s, before it does.
const IDLE_MS = 4000;
const agents = new Map();
function agentFor(t) {
  const key = `${t.url.protocol}//${t.address}:${t.port}`;
  let a = agents.get(key);
  if (!a) {
    const opts = { keepAlive: true, keepAliveMsecs: 1000, maxSockets: 32, maxFreeSockets: 8, timeout: IDLE_MS, scheduling: "lifo" };
    a = t.url.protocol === "https:" ? new https.Agent({ ...opts, rejectUnauthorized: false }) : new http.Agent(opts);
    agents.set(key, a);
  }
  return a;
}
/**
 * One signed call. Resolves { status, headers, body } (JSON parsed when it is JSON), or { status, headers, stream }
 * when stream is true and the answer is 200/206. Throws code media_server_unreachable when it cannot be reached.
 * A GET or HEAD on a kept-open connection that the box had just closed is sent once more on a new one (signed again,
 * so the store does not take it for a repeat).
 */
async function call(t, method, pathq, opts = {}) {
  try { return await callOnce(t, method, pathq, opts); }
  catch (e) {
    if (e.reusedSocket && (method === "GET" || method === "HEAD")) return callOnce(t, method, pathq, opts);
    throw e;
  }
}
function callOnce(t, method, pathq, { json, raw, timeout = 15000, max = 8 * 1024 * 1024, stream = false, headers: extra = {}, signed = true } = {}) {
  return new Promise((resolve_, reject) => {
    const body = raw || (json === undefined ? null : Buffer.from(JSON.stringify(json)));
    const lib = t.url.protocol === "https:" ? https : http;
    const headers = { Host: t.url.host, "User-Agent": "Maiki-Store-Client/1", Accept: "application/json", ...extra };
    if (signed) Object.assign(headers, sign.headers(t.secret, method, pathq, body));
    if (body) { headers["Content-Type"] = raw ? "application/octet-stream" : "application/json"; headers["Content-Length"] = body.length; }
    const req = lib.request({
      host: t.address, port: t.port, path: pathq, method, headers, timeout, agent: agentFor(t),
      // the box usually has a self-made certificate; the address is pinned and private
      rejectUnauthorized: false, servername: net.isIP(t.url.hostname) ? undefined : t.url.hostname,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); return reject(unreachable("the media server sent a redirect")); }
      if (stream && (res.statusCode === 200 || res.statusCode === 206)) return resolve_({ status: res.statusCode, headers: res.headers, stream: res, req });
      const chunks = []; let size = 0;
      res.on("data", (c) => { size += c.length; if (size > max) { req.destroy(unreachable("the media server's answer is too large")); return; } chunks.push(c); });
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        let parsed = buf;
        if (/json/.test(String(res.headers["content-type"] || ""))) { try { parsed = JSON.parse(buf.toString("utf8")); } catch { parsed = null; } }
        resolve_({ status: res.statusCode, headers: res.headers, body: parsed });
      });
      res.on("error", (e) => reject(unreachable(e.message)));
    });
    req.on("timeout", () => req.destroy(unreachable("the media server did not answer in time")));
    req.on("error", (e) => reject(e.code === "media_server_unreachable" ? e : req.reusedSocket && ["ECONNRESET", "EPIPE"].includes(e.code) ? Object.assign(unreachable(e.message), { reusedSocket: true }) : unreachable(e.code === "ECONNREFUSED" ? "the media server refused the connection" : e.code === "EHOSTUNREACH" || e.code === "ENETUNREACH" ? "the media server cannot be reached" : e.message)));
    req.end(body || undefined);
  });
}
/** A call that must answer 2xx JSON; otherwise throws { code, status, message } with the store's own words. */
async function ok(t, method, pathq, opts) {
  const r = await call(t, method, pathq, opts);
  if (r.status === 401) throw unreachable("the media server refused the password");
  if (r.status < 200 || r.status >= 300) {
    const b = r.body && typeof r.body === "object" ? r.body : {};
    const message = String(b.message || `the media server answered ${r.status}`).slice(0, 200);
    // its disk is full: kept apart from the app server's own "disk_full" (lib/diskguard.js)
    if (b.error === "disk_full") throw Object.assign(new Error(message), { code: "store_full", reason: message, status: r.status });
    throw Object.assign(new Error(message), { code: String(b.error || "store_error"), status: r.status });
  }
  return r.body;
}

/** Free space and that the password works: { freeBytes, totalBytes, reserveBytes }. Notes the result. */
async function info(pid, t, opts) {
  try {
    const b = await ok(t, "GET", "/v1/info", opts);
    const before = await row(pid);
    if (before && before.status === "offline") try { await require("../db/repository").audit("system", "media.store_back_online", { propertyId: pid, downSince: iso(before.last_check_at) }); } catch { /* still marked online below */ }
    await db.run("UPDATE media_stores SET status = 'online', last_check_at = ?, last_error = '', free_bytes = ?, total_bytes = ? WHERE property_id = ?", [nowIso(), b.freeBytes, b.totalBytes, pid]);
    return b;
  } catch (e) { await noteDown(pid, e); throw e; }
}
const startUpload = (t, pid, id, size) => ok(t, "POST", "/v1/uploads", { json: { pid, id, size } });
const appendPiece = (t, id, offset, buf) => ok(t, "PUT", `/v1/uploads/${id}?offset=${offset}`, { raw: buf, timeout: 120000 });
const finishUpload = (t, id) => ok(t, "POST", `/v1/uploads/${id}/finish`, { json: {}, timeout: 600000 });
const cancelUpload = (t, id) => ok(t, "POST", `/v1/uploads/${id}/cancel`, { json: {} });
const deleteFile = (t, pid, file) => ok(t, "POST", "/v1/files/delete", { json: { pid, file } });
const convertStatus = (t, folder) => ok(t, "GET", `/v1/convert?folder=${encodeURIComponent(folder)}`, { timeout: 15000 });
const list = (t, folder) => ok(t, "GET", `/v1/list?folder=${encodeURIComponent(folder)}`, { timeout: 120000 });
const stat = (t, area, owner, file, hash = false) => ok(t, "GET", `/v1/files/stat?area=${area}&owner=${encodeURIComponent(owner)}&file=${encodeURIComponent(file)}${hash ? "&hash=1" : ""}`, { timeout: 600000 });

/** Where an item's file is on the store: { area, owner, file } (uploads: "<id>.<ext>"; library: its path in the folder). */
function placeOf(item, folder) {
  if (item.source === "upload") return { area: "uploads", owner: item.property_id, file: String(item.file_ref).split("/").pop() };
  return { area: "library", owner: folder || item.property_id, file: String(item.file_ref) };
}
/** A signed play link (path and query) for one file on the store. */
const playPath = (t, place, ttlMs = 6 * 3600000) => sign.playLink(t.secret, `${place.area}/${place.owner}/${place.file}`, ttlMs);
/** A signed thumbnail link for one file's picture (made on the media server by its converter). */
const thumbPath = (t, place, ttlMs = 600000) => sign.thumbLink(t.secret, `${place.area}/${place.owner}/${place.file}`, ttlMs);
/** Fetch one file's thumbnail: resolves { status, headers, stream } (200) or { status } (404 while none is made yet). */
const openThumb = (t, place) => call(t, "GET", thumbPath(t, place), { signed: false, stream: true, timeout: 15000 });
/** Open one file for streaming, passing the viewer's Range on. Resolves { status, headers, stream } or { status }. */
async function openFile(t, place, range, method = "GET") {
  const r = await call(t, method, playPath(t, place, 600000), { signed: false, stream: true, timeout: 20000, headers: range ? { Range: range } : {} });
  return r;
}

// ------------------------------------------------------------------ down: note it, tell people once a day
async function noteDown(pid, e) {
  if (!e || e.code !== "media_server_unreachable") return;
  const r = await row(pid);
  if (!r) return;
  const wasDown = r.status === "offline"; // the audit trail gets the moment it went down, not every failed check after
  await db.run("UPDATE media_stores SET status = 'offline', last_check_at = ?, last_error = ? WHERE property_id = ?", [nowIso(), String(e.message).slice(0, 200), pid]);
  if (!wasDown) try { await require("../db/repository").audit("system", "media.store_unreachable", { propertyId: pid, reason: String(e.message).slice(0, 200) }); } catch { /* the inbox has it */ }
  const day = nowIso().slice(0, 10);
  if (r.alerted_at && iso(r.alerted_at).slice(0, 10) === day) return;
  await db.run("UPDATE media_stores SET alerted_at = ? WHERE property_id = ?", [nowIso(), pid]);
  try {
    // the property's managers and the super admins (admins with no property)
    const managers = await db.all("SELECT id FROM users WHERE disabled_at IS NULL AND ((property_id = ? AND role IN ('manager','admin')) OR (role = 'admin' AND property_id IS NULL))", [pid]);
    await require("./inbox").add(managers.map((m) => m.id), { propertyId: pid, kind: "media_server_down", title: `The media server cannot be reached: ${String(e.message).slice(0, 120)}. Uploads and films stored there wait until it is back.`, link: "#/media", dedupeKey: `media-store:down:${pid}:${day}` });
  } catch (err) { console.error("[media-store] alert:", err.message); }
}

module.exports = { DEFAULT_PORT, resolve, row, target, save, remove, shape, call, info, startUpload, appendPiece, finishUpload, cancelUpload, deleteFile, list, convertStatus, stat, placeOf, playPath, openFile, thumbPath, openThumb, noteDown, unreachable };
