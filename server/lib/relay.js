// The site relay: one small video box on each property's own network (MediaMTX, see deploy/mediamtx.yml).
//
//   what it does   takes the cameras' streams in (RTSP), records them to the box's own disk, and serves live video
//                  (HLS), recordings (its playback server) and stream status (its API). It relays live TV channels the
//                  same way. Browsers cannot play camera streams; this turns them into web video.
//   who talks      only the Maiki server talks to the relay, never a browser. Every live view, playback and clip is
//                  checked (permissions, property) and logged by the server, then handed to the browser as short-lived
//                  signed links (a <video> element cannot send a sign-in header). The relay's address and password
//                  never leave the server; they are stored encrypted (lib/secrets.js).
//   safety         the relay address must be on the property's own network (private addresses, the same rule as
//                  cameras: lib/vision.js isPrivate), is resolved once and connected to directly, redirects are not
//                  followed, and sizes and times are capped. Stream paths and file names are checked character by
//                  character, so a link can only ever name a file of that one stream.
//   ports          a plain address (http://10.0.0.5) uses MediaMTX's standard ports: HLS 8888, playback 9996, API 9997.
//                  An address with a port sends everything there (a box that puts all three behind one proxy).
//   box reports    the box posts events (motion, line crossing, tampering…) and its disk use to
//                  POST /v1/vision/relay/:propertyId/report, signed with the relay password (HMAC-SHA256 over
//                  "<timestamp>.<body>"), fresh within 5 minutes, and never accepted twice.
//   no relay       on a development machine with no relay set, cameras and channels are simulated (lib/vision.js draws
//                  any moment from the clock), so live view, playback and clips all work with nothing stored.
const http = require("http");
const https = require("https");
const dns = require("dns");
const net = require("net");
const crypto = require("crypto");
const db = require("../db/connection");
const secrets = require("./secrets");

const PORTS = { hls: 8888, playback: 9996, api: 9997 };
const PATH_RE = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+){0,3}$/;          // a stream name: cam1, cameras/gate, tv/ch-101
const FILE_RE = /^(?!.*\.\.)[A-Za-z0-9_-][A-Za-z0-9_.-]{0,95}$/;     // a playlist or segment name, never a folder
const nowIso = () => new Date().toISOString();
const iso = (v) => (v == null ? null : v instanceof Date ? v.toISOString() : /Z$|[+-]\d\d:?\d\d$/.test(String(v)) ? String(v) : String(v).replace(" ", "T") + "Z");

const validPath = (p) => typeof p === "string" && p.length <= 100 && PATH_RE.test(p);
const validFile = (f) => typeof f === "string" && FILE_RE.test(f);

// ------------------------------------------------------------------ the address
/** Check a relay address and pick the IP to connect to. Throws Error(reason) for the caller to show. */
async function resolve(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl)); } catch { throw new Error("not a valid address (use http://10.0.0.5)"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("only http:// or https:// relay addresses");
  if (u.username || u.password) throw new Error("put the relay password in its own box, not in the address");
  if (u.pathname !== "/" || u.search || u.hash) throw new Error("give the relay's address only (http://10.0.0.5), without a path");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let addrs;
  if (net.isIP(host)) addrs = [host];
  else { try { addrs = (await dns.promises.lookup(host, { all: true })).map((a) => a.address); } catch { throw new Error("that relay name cannot be found on the network"); } }
  const { isPrivate } = require("./vision");
  const any = process.env.MAIKI_CAMERA_ALLOW_ANY_ADDRESS === "1";
  if (!addrs.length || (!any && !addrs.every(isPrivate))) throw new Error("the relay must be on the property's own network (a private address such as 10.x.x.x or 192.168.x.x, or its Tailscale address)");
  return { url: u, address: addrs[0] };
}
const portFor = (u, service) => (u.port ? Number(u.port) : PORTS[service]);

/** One request to the relay. Buffered (up to max bytes) unless pipeTo is given, then streamed with the same cap. */
function call({ url, address, token }, service, pathAndQuery, { max = 4 * 1024 * 1024, timeout = 8000, pipeTo = null, accept = "*/*", redirects = false, method = "GET", json = undefined } = {}) {
  return new Promise((resolve_, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const headers = { Host: url.host, "User-Agent": "Maiki-Relay/1", Accept: accept };
    if (token) headers.Authorization = "Basic " + Buffer.from(`maiki:${token}`).toString("base64");
    const payload = json === undefined ? null : Buffer.from(JSON.stringify(json));
    if (payload) { headers["Content-Type"] = "application/json"; headers["Content-Length"] = payload.length; }
    const req = lib.request({
      host: address, port: portFor(url, service), path: pathAndQuery, method, headers,
      // the box on the local network usually has a self-made certificate; the address is pinned and private
      rejectUnauthorized: false, servername: net.isIP(url.hostname) ? undefined : url.hostname, timeout,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        // never followed here; a caller that asked may look at where it points (hlsFile: the same file only)
        if (redirects) return resolve_({ status: res.statusCode, headers: res.headers, body: Buffer.alloc(0) });
        return reject(new Error("the relay sent a redirect"));
      }
      let size = 0;
      // streamed: no listener here (one would start the flow before the caller pipes it, and lose the start)
      if (pipeTo && res.statusCode === 200) return resolve_({ status: res.statusCode, headers: res.headers, stream: res });
      const chunks = [];
      res.on("data", (c) => { size += c.length; if (size > max) { req.destroy(new Error("the relay's answer is too large")); return; } chunks.push(c); });
      res.on("end", () => resolve_({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("the relay did not answer in time")));
    req.on("error", (e) => reject(new Error(e.code === "ECONNREFUSED" ? "the relay refused the connection" : e.code === "EHOSTUNREACH" || e.code === "ENETUNREACH" ? "the relay cannot be reached" : e.message)));
    req.end(payload || undefined);
  });
}

// ------------------------------------------------------------------ settings
async function row(pid) { return db.get("SELECT * FROM site_relays WHERE property_id = ?", [pid]); }
const open = (v) => { if (!v) return ""; try { return secrets.open(v); } catch { return ""; } };
/** The property's relay, ready to call: { url, address, token } or null when none is set. */
async function target(pid) {
  const r = await row(pid);
  if (!r) return null;
  const { url, address } = await resolve(open(r.url_sealed));
  return { url, address, token: open(r.token_sealed) };
}
/** No relay here and not a production server: cameras and channels are simulated. */
async function simulated(pid) { return process.env.NODE_ENV !== "production" && !(await row(pid)); }

async function save(pid, { url, token }, by) {
  const { url: u } = await resolve(url);
  const old = await row(pid);
  // a saved password belongs to the old address: never send it to a new one unless typed again
  let tokenSealed = old ? old.token_sealed : null;
  if (token !== undefined && token !== "") tokenSealed = token === null ? null : secrets.seal(String(token));
  else if (old && old.host !== u.host && old.token_sealed) throw new Error("the relay's address changed: type its password again");
  if (old) await db.run("UPDATE site_relays SET url_sealed = ?, token_sealed = ?, host = ?, status = 'unknown', last_error = '', updated_at = ?, updated_by = ? WHERE property_id = ?", [secrets.seal(u.origin), tokenSealed, u.host, nowIso(), by, pid]);
  else await db.run("INSERT INTO site_relays (property_id, url_sealed, token_sealed, host, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)", [pid, secrets.seal(u.origin), tokenSealed, u.host, nowIso(), by]);
  return u.host;
}
async function remove(pid) { await db.run("DELETE FROM site_relays WHERE property_id = ?", [pid]); }
function shape(r, sim) {
  if (!r) return { configured: false, simulated: !!sim, host: "", status: "unknown", hasPassword: false, lastCheckAt: null, lastError: "", diskPct: null, reportedAt: null };
  return { configured: true, simulated: false, host: r.host, status: r.status, hasPassword: !!r.token_sealed, lastCheckAt: iso(r.last_check_at), lastError: r.last_error || "", diskPct: r.disk_pct == null ? null : Number(r.disk_pct), reportedAt: iso(r.reported_at) };
}

// ------------------------------------------------------------------ what the relay knows
/** Stream status by path: Map(name -> { ready, bytes }). Throws Error(reason). */
async function paths(t) {
  const r = await call(t, "api", "/v3/paths/list?itemsPerPage=1000", { accept: "application/json" });
  if (r.status === 401 || r.status === 403) throw new Error("the relay refused the password");
  if (r.status !== 200) throw new Error(`the relay answered ${r.status}`);
  let j; try { j = JSON.parse(r.body.toString("utf8")); } catch { throw new Error("the relay's status is not readable"); }
  const out = new Map();
  // MediaMTX 1.23 says "online" and "inboundBytes"; older ones "ready" and "bytesReceived"
  for (const it of Array.isArray(j.items) ? j.items : []) if (it && typeof it.name === "string") out.set(it.name, { ready: !!(it.ready ?? it.online), bytes: Number(it.inboundBytes ?? it.bytesReceived ?? 0) });
  return out;
}
/** One stream's status: { ready, codec, width, height } or null when the relay has no such stream. */
async function pathStatus(t, name) {
  if (!validPath(name)) throw new Error("bad stream path");
  const r = await call(t, "api", `/v3/paths/get/${name}`, { accept: "application/json" });
  if (r.status === 404) return null;
  if (r.status === 401 || r.status === 403) throw new Error("the relay refused the password");
  if (r.status !== 200) throw new Error(`the relay answered ${r.status}`);
  let j; try { j = JSON.parse(r.body.toString("utf8")); } catch { throw new Error("the relay's status is not readable"); }
  // 1.23: tracks2 [{ codec, codecProps: { width, height } }]; older: tracks ["H264"]
  const v = (Array.isArray(j.tracks2) ? j.tracks2 : []).find((x) => x && /^(H264|H265|AV1|VP9|VP8|M-?JPEG|MPEG-4 Video)$/i.test(String(x.codec)));
  const codec = v ? String(v.codec) : (Array.isArray(j.tracks) ? j.tracks : []).find((x) => /^(H264|H265|AV1|VP9|VP8)$/i.test(String(x))) || "";
  const p = (v && v.codecProps) || {};
  return { ready: !!(j.ready ?? j.online), codec: String(codec).toUpperCase(), width: Number(p.width) || null, height: Number(p.height) || null, bytes: Number(j.inboundBytes ?? j.bytesReceived ?? 0) };
}

// ------------------------------------------------------------------ streams Maiki sets up on the relay
// Cameras added in the portal become relay paths "maiki/<camera id>", set up through the relay's API (MediaMTX keeps
// these in memory: lib/camsync.js puts them back after a relay restart). Paths written by hand in the relay's own
// settings file are never touched.
const MANAGED = /^maiki\/[A-Za-z0-9_-]{1,64}$/;
const isManaged = (name) => typeof name === "string" && MANAGED.test(name);
async function apiJson(t, method, pathAndQuery, json) {
  const r = await call(t, "api", pathAndQuery, { method, json, accept: "application/json" });
  if (r.status === 401 || r.status === 403) throw new Error("the relay refused the password");
  let j = null; try { j = JSON.parse(r.body.toString("utf8")); } catch { /* not JSON */ }
  return { status: r.status, body: j, error: j && typeof j.error === "string" ? j.error.slice(0, 200) : "" };
}
/** Streams set up on the relay (its configuration, sign-ins hidden): Map(name -> conf). */
async function configured(t) {
  const r = await apiJson(t, "GET", "/v3/config/paths/list?itemsPerPage=1000");
  if (r.status !== 200 || !r.body) throw new Error(`the relay answered ${r.status}`);
  const out = new Map();
  for (const it of Array.isArray(r.body.items) ? r.body.items : []) if (it && typeof it.name === "string") out.set(it.name, it);
  return out;
}
/** Set up (or replace) one managed stream. conf: the relay's path settings. Throws Error(reason). */
async function putPath(t, name, conf) {
  if (!isManaged(name) && !/^maiki-test\/[A-Za-z0-9_-]{1,64}$/.test(name)) throw new Error("only Maiki's own streams are changed");
  let r = await apiJson(t, "POST", `/v3/config/paths/replace/${name}`, conf);
  if (r.status === 404 || (r.status === 400 && /not found/i.test(r.error))) r = await apiJson(t, "POST", `/v3/config/paths/add/${name}`, conf);
  if (r.status !== 200) throw new Error(`the relay would not take the camera: ${r.error || r.status}`);
}
/** Remove one managed stream (already gone is fine). */
async function dropPath(t, name) {
  if (!isManaged(name) && !/^maiki-test\/[A-Za-z0-9_-]{1,64}$/.test(name)) throw new Error("only Maiki's own streams are changed");
  const r = await apiJson(t, "DELETE", `/v3/config/paths/delete/${name}`);
  if (r.status !== 200 && r.status !== 404 && !(r.status === 400 && /not found/i.test(r.error))) throw new Error(`the relay would not remove the camera: ${r.error || r.status}`);
}

/** Record the result of a check on the property's relay. */
async function noteCheck(pid, ok, error = "") {
  await db.run("UPDATE site_relays SET status = ?, last_check_at = ?, last_error = ? WHERE property_id = ?", [ok ? "online" : "offline", nowIso(), String(error).slice(0, 200), pid]);
}
/** Recorded spans of a stream between two times: [{ start (ms), secs }]. */
async function recordings(t, path, from, to) {
  if (!validPath(path)) throw new Error("bad stream path");
  const q = `/list?path=${encodeURIComponent(path)}&start=${encodeURIComponent(new Date(from).toISOString())}&end=${encodeURIComponent(new Date(to).toISOString())}`;
  const r = await call(t, "playback", q, { accept: "application/json" });
  if (r.status === 404) return [];
  if (r.status !== 200) throw new Error(`the relay answered ${r.status}`);
  let j; try { j = JSON.parse(r.body.toString("utf8")); } catch { throw new Error("the relay's recording list is not readable"); }
  return (Array.isArray(j) ? j : []).map((s) => ({ start: Date.parse(s.start), secs: Number(s.duration) })).filter((s) => Number.isFinite(s.start) && s.secs > 0).slice(0, 2000);
}

// ------------------------------------------------------------------ signed links for <video>
let KEY = null;
const key = () => (KEY ||= secrets.derive("relay-links"));
const b64 = (s) => Buffer.from(s).toString("base64url");
/** A link token: what may be fetched (property, stream, file or clip), until when, and for whom (audit). */
function sign(payload, ttlMs) {
  const body = b64(JSON.stringify({ ...payload, e: Date.now() + ttlMs }));
  return `${body}.${crypto.createHmac("sha256", key()).update(body).digest("base64url")}`;
}
function verify(token) {
  const [body, sig] = String(token || "").split(".");
  if (!body || !sig || body.length > 1200) return null;
  const want = crypto.createHmac("sha256", key()).update(body).digest("base64url");
  if (want.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  let p; try { p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return null; }
  if (!p || typeof p.e !== "number" || p.e < Date.now()) return null;
  return p;
}

const HLS_TYPES = { m3u8: "application/vnd.apple.mpegurl", ts: "video/mp2t", mp4: "video/mp4", m4s: "video/iso.segment", aac: "audio/aac", vtt: "text/vtt" };
const typeOf = (file) => HLS_TYPES[String(file).split(".").pop().toLowerCase()] || "application/octet-stream";
// Low-latency players ask "wait for the next part" with these; nothing else is passed on to the relay.
const HLS_QUERY = { _HLS_msn: /^\d{1,10}$/, _HLS_part: /^\d{1,4}$/, _HLS_skip: /^(YES|v2)$/ };
function hlsQuery(params) {
  const out = [];
  for (const [k, re] of Object.entries(HLS_QUERY)) { const v = params && params.get(k); if (v && re.test(v)) out.push(`${k}=${v}`); }
  return out.length ? `?${out.join("&")}` : "";
}
// MediaMTX 1.23 keeps one session per viewer: its playlists name every file as "<file>?session=<id>" and refuse a
// file without it. The id travels inside Maiki's signed link (never from the browser's own query).
const SESSION_RE = /^[A-Za-z0-9-]{8,64}$/;
const validSession = (s) => typeof s === "string" && SESSION_RE.test(s);
/**
 * One HLS file of a stream, ready for the browser. Playlists are rewritten so every file they name becomes another
 * signed link of the same stream (linkFor(name, session)); segments pass through as they are.
 */
async function hlsFile(t, path, file, linkFor, params = null, session = null) {
  if (!validPath(path) || !validFile(file) || (session != null && !validSession(session))) throw new Error("bad stream file");
  const query = (extra) => {
    const q = [...(session ? [`session=${session}`] : []), ...(extra ? [extra] : []), ...(file.endsWith(".m3u8") ? [hlsQuery(params).slice(1)] : [])].filter(Boolean);
    return q.length ? `?${q.join("&")}` : "";
  };
  const opts = { max: 16 * 1024 * 1024, timeout: 10000, redirects: true };
  let r = await call(t, "hls", `/${path}/${file}${query()}`, opts);
  // MediaMTX 1.23 first answers a new viewer with a redirect to the same playlist plus "cookieCheck=1": follow that
  // one, once. Any other redirect (another file, another host) is refused.
  if (r.status >= 300 && r.status < 400) {
    const loc = String(r.headers.location || "");
    const m = loc.match(/^\/([^?#]+)\?cookieCheck=1$/);
    if (!m || m[1] !== `${path}/${file}`) throw new Error("the relay sent a redirect");
    r = await call(t, "hls", `/${path}/${file}${query("cookieCheck=1")}`, { ...opts, redirects: false });
  }
  if (r.status === 404) return { status: 404 };
  if (r.status !== 200) throw new Error(`the relay answered ${r.status}`);
  if (!file.endsWith(".m3u8")) return { status: 200, type: typeOf(file), body: r.body };
  const rewrite = (uri) => {
    const [name, q = ""] = String(uri).split("?");
    if (/^[a-z]+:|^\/|\.\./i.test(name) || !validFile(name)) return null; // only plain files of this stream
    const s = new URLSearchParams(q).get("session");
    return linkFor(name, validSession(s) ? s : session);
  };
  const out = r.body.toString("utf8").split(/\r?\n/).map((line) => {
    if (!line || line.startsWith("#")) return line.replace(/URI="([^"]+)"/g, (all, u) => { const l = rewrite(u); return l ? `URI="${l}"` : 'URI=""'; });
    const l = rewrite(line.trim());
    return l || "#removed";
  }).join("\n");
  return { status: 200, type: HLS_TYPES.m3u8, body: Buffer.from(out) };
}
/** A stretch of a recording as MP4, streamed to res (start ms, secs up to 15 minutes). */
async function streamClip(t, path, start, secs, res) {
  if (!validPath(path)) throw new Error("bad stream path");
  const q = `/get?path=${encodeURIComponent(path)}&start=${encodeURIComponent(new Date(start).toISOString())}&duration=${Number(secs)}&format=mp4`;
  const r = await call(t, "playback", q, { pipeTo: true, timeout: 20000 });
  if (r.status === 404) return false;
  if (r.status !== 200) throw new Error(`the relay answered ${r.status}`);
  res.statusCode = 200;
  res.setHeader("Content-Type", "video/mp4");
  let size = 0;
  const max = 1024 * 1024 * 1024; // a 15-minute clip is far smaller; anything bigger is not a clip
  r.stream.on("data", (c) => { size += c.length; if (size > max) r.stream.destroy(); });
  r.stream.pipe(res);
  await new Promise((ok) => { r.stream.on("end", ok); r.stream.on("error", ok); r.stream.on("close", ok); res.on("close", () => { r.stream.destroy(); ok(); }); });
  return true;
}

// ------------------------------------------------------------------ reports from the box
const seen = new Map(); // signature -> time (a report is never accepted twice within its freshness window)
/** Is this report really from the property's box, fresh, and new? Returns null when it is, else the reason. */
async function checkReport(pid, ts, signature, rawBody) {
  const r = await row(pid);
  const token = r ? open(r.token_sealed) : "";
  if (!token) return "no relay password is set for this property";
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(Date.now() - t * 1000) > 5 * 60000) return "stale or missing timestamp";
  const want = crypto.createHmac("sha256", token).update(`${ts}.${rawBody}`).digest("hex");
  const got = String(signature || "").toLowerCase();
  if (got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) return "bad signature";
  for (const [s, at] of seen) if (Date.now() - at > 10 * 60000) seen.delete(s);
  if (seen.has(want)) return "already received";
  seen.set(want, Date.now());
  return null;
}

module.exports = { PORTS, hlsQuery, validSession, resolve, validPath, validFile, call, row, target, simulated, save, remove, shape, paths, pathStatus, isManaged, configured, putPath, dropPath, noteCheck, recordings, sign, verify, hlsFile, streamClip, checkReport, typeOf };
