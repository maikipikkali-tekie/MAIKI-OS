// Maiki Vision: the property's CCTV.
//
//   cameras    never in guest rooms (the zone list has no "room"). Two kinds of source:
//                simulated  a drawn scene that follows the clock (people, cars, night), with events, until real cameras
//                           are connected, like Maiki Energy's readings
//                snapshot   any IP camera or NVR channel with a still-picture address (Hikvision, Dahua, Uniview, Axis…).
//                           The SERVER fetches it, so the camera address, user and password never reach a browser; they
//                           are stored encrypted (lib/secrets.js). Basic and Digest sign-in are supported.
//   safety     a camera address must be on the property's own network (private addresses only), so the camera
//              setting cannot be used to make the server reach the internet or cloud metadata services. The address
//              is resolved once and connected to directly (no DNS rebinding); redirects are not followed; size and
//              time are capped. MAIKI_CAMERA_ALLOW_LOOPBACK / MAIKI_CAMERA_ALLOW_ANY_ADDRESS widen this for tests.
//   watching   every look at a camera is logged (who, which camera, when, from where) in the viewing log and audit.
//   health     a camera that stops answering raises an "offline" event, then a ticket after a few minutes, and
//              several cameras going dark together raises a security alert (cctv_blackout).
const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");
const dns = require("dns");
const net = require("net");
const crypto = require("crypto");
const db = require("../db/connection");
const tenant = require("./tenant");
const secrets = require("./secrets");
const filestore = require("./filestore");
const { id: newId } = require("./ids");

const MIN = 60000, DAY = 86400000, TZ_MS = 3 * 3600000;
const iso = (v) => (v == null ? null : v instanceof Date ? v.toISOString() : /Z$|[+-]\d\d:?\d\d$/.test(String(v)) ? String(v) : String(v).replace(" ", "T") + "Z");
const nowIso = () => new Date().toISOString();
const ZONES = ["entrance", "reception", "lobby", "corridor", "stairs", "lift", "parking", "gate", "perimeter", "pool", "restaurant", "bar", "gym", "kitchen", "store", "back_office", "server_room", "other"];
const OUTDOOR = new Set(["entrance", "parking", "gate", "perimeter", "pool"]);
const VEHICLES = new Set(["parking", "gate"]);
const eatHour = (ms) => new Date(ms + TZ_MS).getUTCHours() + new Date(ms + TZ_MS).getUTCMinutes() / 60;

// ------------------------------------------------------------------ deterministic noise
function rnd(...parts) { // 0..1 from any inputs, the same every time
  const h = crypto.createHash("sha256").update(parts.join("|")).digest();
  return h.readUInt32BE(0) / 0xffffffff;
}
const seedOf = (id) => Math.floor(rnd(id, "seed") * 1e6);

/** How busy a zone is at this hour (expected people in view). */
function busy(zone, hour) {
  const day = hour >= 7 && hour < 22;
  const peak = (hour >= 7 && hour < 10) || (hour >= 17 && hour < 21);
  const base = { lobby: 2.2, reception: 1.6, entrance: 1.8, restaurant: 2.5, bar: 1.4, corridor: 0.8, stairs: 0.4, lift: 0.7, parking: 0.9, gate: 0.8,
    perimeter: 0.15, pool: 1.2, gym: 0.8, kitchen: 1.6, store: 0.3, back_office: 0.6, server_room: 0.05, other: 0.5 }[zone] ?? 0.5;
  if (zone === "pool" && (hour < 7 || hour >= 20)) return 0.02;
  if (zone === "restaurant" && !(hour >= 6.5 && hour < 22.5)) return 0.05;
  if (["back_office", "store", "server_room", "kitchen"].includes(zone) && !day) return 0.02;
  return base * (day ? (peak ? 1.5 : 1) : 0.15);
}
/** People (and cars) in view of a simulated camera at time t: each has a track that crosses the picture. */
function actors(cam, t) {
  const hour = eatHour(t), slot = Math.floor(t / 20000); // a new walker can appear every 20 s
  const out = [];
  const exp = busy(cam.zone, hour);
  for (let k = slot - 3; k <= slot; k++) {
    const n = Math.floor(exp + rnd(cam.id, k, "n"));
    for (let j = 0; j < Math.min(n, 4); j++) {
      const start = k * 20000 + rnd(cam.id, k, j, "s") * 20000, life = 25000 + rnd(cam.id, k, j, "l") * 35000;
      const p = (t - start) / life;
      if (p < 0 || p > 1) continue;
      const ltr = rnd(cam.id, k, j, "d") < 0.5;
      const car = VEHICLES.has(cam.zone) && rnd(cam.id, k, j, "c") < 0.35;
      out.push({ car, x: ltr ? -60 + p * 760 : 700 - p * 760, y: 230 + rnd(cam.id, k, j, "y") * 70, shade: Math.floor(rnd(cam.id, k, j, "h") * 5) });
    }
  }
  return out;
}
/** Simulated outages: about one hour in a hundred a camera drops for 10–30 minutes (MAIKI_VISION_SIM_OUTAGES=0 turns this off). */
function simOffline(cam, t) {
  if (process.env.MAIKI_VISION_SIM_OUTAGES === "0") return false;
  const h = Math.floor(t / 3600000);
  if (rnd(cam.id, h, "out") > 0.01) return false;
  return (t % 3600000) < (10 + rnd(cam.id, h, "len") * 20) * MIN;
}

// ------------------------------------------------------------------ the simulated picture (SVG, nothing executable)
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function stamp(t) {
  const d = new Date(t + TZ_MS);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}
function renderFrame(cam, t, { index = 1 } = {}) {
  const hour = eatHour(t);
  const night = OUTDOOR.has(cam.zone) ? hour < 6.3 || hour >= 18.8 : false;
  const dim = !OUTDOOR.has(cam.zone) && (hour < 6 || hour >= 23);
  const ir = night; // infrared: grey picture
  const g = (c, n) => (ir ? n : c);
  const bg = ir ? "#2b2f30" : OUTDOOR.has(cam.zone) ? "#7c9aa8" : dim ? "#3b3a36" : "#cfc6b4";
  const floor = ir ? "#3c4142" : OUTDOOR.has(cam.zone) ? "#5d6360" : dim ? "#4b463e" : "#a99b82";
  const parts = [`<rect width="640" height="360" fill="${bg}"/>`];
  const sd = seedOf(cam.id);
  if (OUTDOOR.has(cam.zone)) {
    parts.push(`<rect y="0" width="640" height="150" fill="${g(night ? "#0f1a24" : "#a8c6d6", "#1d2122")}"/>`);
    for (let i = 0; i < 5; i++) { const x = (sd * (i + 3)) % 600, h = 60 + ((sd >> i) % 70); parts.push(`<rect x="${x}" y="${150 - h}" width="${50 + (i * 13) % 40}" height="${h}" fill="${g("#6f7f86", "#303536")}"/>`); }
    parts.push(`<polygon points="0,360 640,360 520,170 120,170" fill="${floor}"/>`);
    if (VEHICLES.has(cam.zone)) for (let i = 0; i < 4; i++) parts.push(`<line x1="${170 + i * 100}" y1="180" x2="${60 + i * 170}" y2="360" stroke="${g("#e8e2c8", "#8a8f90")}" stroke-width="3" opacity=".6"/>`);
    if (cam.zone === "pool") parts.push(`<polygon points="160,330 480,330 430,210 210,210" fill="${g("#3fa7c4", "#4d5556")}"/>`);
    if (cam.zone === "perimeter" || cam.zone === "gate") for (let x = 0; x < 640; x += 22) parts.push(`<line x1="${x}" y1="120" x2="${x}" y2="190" stroke="${g("#3f4a4e", "#5a6061")}" stroke-width="3"/>`);
  } else {
    parts.push(`<polygon points="0,0 640,0 520,140 120,140" fill="${g(dim ? "#2d2c28" : "#e6dfd1", "#2a2e2f")}"/>`);
    parts.push(`<polygon points="0,360 640,360 520,200 120,200" fill="${floor}"/>`);
    parts.push(`<rect x="120" y="140" width="400" height="60" fill="${g(dim ? "#34322d" : "#d8cfbd", "#303435")}"/>`);
    parts.push(`<rect x="${270 + (sd % 60)}" y="120" width="70" height="80" fill="${g("#6b4f3a", "#3a3e3f")}"/>`);
    if (["reception", "lobby", "bar", "restaurant"].includes(cam.zone)) parts.push(`<rect x="60" y="230" width="230" height="50" rx="4" fill="${g("#7a5a44", "#3d4243")}"/>`);
    if (cam.zone === "server_room") for (let i = 0; i < 4; i++) parts.push(`<rect x="${160 + i * 85}" y="150" width="60" height="120" fill="#22272b"/><rect x="${166 + i * 85}" y="${160 + ((t / 500 + i) % 5) * 18}" width="6" height="6" fill="#33d17a"/>`);
    if (!dim) parts.push(`<ellipse cx="320" cy="40" rx="90" ry="10" fill="#fff8e0" opacity=".5"/>`);
  }
  const SHADES = ["#2f3e46", "#8c2f39", "#1f5f8b", "#5b4b3a", "#3e6b48"];
  for (const a of actors(cam, t).sort((p, q) => p.y - q.y)) {
    const s = 0.6 + (a.y - 200) / 220, x = a.x, y = a.y;
    if (a.car) parts.push(`<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${s.toFixed(2)})"><rect x="-70" y="-40" width="140" height="42" rx="12" fill="${g(SHADES[a.shade], "#6a7071")}"/><rect x="-42" y="-62" width="84" height="28" rx="8" fill="${g("#b9d4e0", "#80878a")}"/><circle cx="-40" cy="4" r="13" fill="#111"/><circle cx="40" cy="4" r="13" fill="#111"/>${night ? `<circle cx="${a.x < 320 ? 66 : -66}" cy="-20" r="7" fill="#fffbe0"/>` : ""}</g>`);
    else parts.push(`<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${s.toFixed(2)})"><circle cx="0" cy="-92" r="12" fill="${g("#6b4a35", "#9aa0a1")}"/><rect x="-14" y="-78" width="28" height="48" rx="8" fill="${g(SHADES[a.shade], "#7d8384")}"/><rect x="-12" y="-32" width="10" height="34" fill="${g("#22303a", "#5e6465")}"/><rect x="2" y="-32" width="10" height="34" fill="${g("#22303a", "#5e6465")}"/></g>`);
  }
  // grain, so a still picture is clearly live
  for (let i = 0; i < 40; i++) parts.push(`<rect x="${(rnd(cam.id, t, i, "gx") * 640).toFixed(0)}" y="${(rnd(cam.id, t, i, "gy") * 360).toFixed(0)}" width="2" height="2" fill="#fff" opacity=".12"/>`);
  if (ir || dim) parts.push(`<rect width="640" height="360" fill="#000" opacity="${ir ? 0.12 : 0.28}"/>`);
  parts.push(`<rect x="0" y="0" width="640" height="26" fill="#000" opacity=".45"/>`);
  parts.push(`<text x="10" y="18" font-family="monospace" font-size="14" fill="#fff">CAM ${String(index).padStart(2, "0")} · ${esc(String(cam.name).slice(0, 40))}</text>`);
  parts.push(`<text x="630" y="18" text-anchor="end" font-family="monospace" font-size="14" fill="#fff">${stamp(t)}</text>`);
  if (ir) parts.push(`<text x="630" y="36" text-anchor="end" font-family="monospace" font-size="12" fill="#fff">IR</text>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">${parts.join("")}</svg>`;
}

// ------------------------------------------------------------------ fetching a real camera's picture
const V4 = (a) => a.split(".").map(Number);
function isPrivate(addr) {
  if (net.isIPv4(addr)) {
    const [a, b] = V4(addr);
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return true;
    if (a === 127) return process.env.MAIKI_CAMERA_ALLOW_LOOPBACK === "1";
    return false; // public, link-local 169.254 (cloud metadata), 0.0.0.0, multicast…
  }
  const v = addr.toLowerCase();
  if (v.startsWith("::ffff:")) return isPrivate(v.slice(7));
  if (v === "::1") return process.env.MAIKI_CAMERA_ALLOW_LOOPBACK === "1";
  return /^f[cd][0-9a-f]{2}:/.test(v); // unique local fc00::/7 (not fe80 link-local)
}
/** Check a camera address and pick the IP to connect to. Throws Error(reason) for the caller to show. */
async function resolveCamera(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl)); } catch { throw new Error("not a valid address (use http://192.168.1.64/…)"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("only http:// or https:// camera addresses");
  if (u.username || u.password) throw new Error("put the user name and password in their own boxes, not in the address");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let addrs;
  if (net.isIP(host)) addrs = [host];
  else { try { addrs = (await dns.promises.lookup(host, { all: true })).map((a) => a.address); } catch { throw new Error("that camera name cannot be found on the network"); } }
  const any = process.env.MAIKI_CAMERA_ALLOW_ANY_ADDRESS === "1";
  if (!addrs.length || (!any && !addrs.every(isPrivate))) throw new Error("cameras must be on the property's own network (a private address such as 192.168.x.x or 10.x.x.x)");
  return { url: u, address: addrs[0] };
}
const MAX_FRAME = 8 * 1024 * 1024;
function request(target, address, headers) {
  return new Promise((resolve, reject) => {
    const lib = target.protocol === "https:" ? https : http;
    const req = lib.request({
      host: address, port: target.port || (target.protocol === "https:" ? 443 : 80), path: target.pathname + target.search, method: "GET",
      headers: { Host: target.host, "User-Agent": "Maiki-Vision/1", Accept: "image/jpeg,image/*", ...headers },
      // cameras on the local network almost always have self-made certificates; the address is pinned and private
      rejectUnauthorized: false, servername: net.isIP(target.hostname) ? undefined : target.hostname, timeout: 5000,
    }, (res) => {
      const chunks = []; let size = 0;
      res.on("data", (c) => { size += c.length; if (size > MAX_FRAME) { req.destroy(new Error("the picture is too large")); return; } chunks.push(c); });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("the camera did not answer within 5 seconds")));
    req.on("error", (e) => reject(new Error(e.code === "ECONNREFUSED" ? "the camera refused the connection" : e.code === "EHOSTUNREACH" || e.code === "ENETUNREACH" ? "the camera cannot be reached" : e.message)));
    req.end();
  });
}
function digestHeader(www, { user, pass, target }) {
  const f = {};
  String(www).replace(/(\w+)=("([^"]*)"|([^,\s]*))/g, (_, k, _v, q, b) => { f[k.toLowerCase()] = q ?? b; return ""; });
  const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");
  const uri = target.pathname + target.search, cnonce = crypto.randomBytes(8).toString("hex"), nc = "00000001";
  const ha1 = md5(`${user}:${f.realm}:${pass}`), ha2 = md5(`GET:${uri}`);
  const qop = f.qop ? f.qop.split(",").map((s) => s.trim()).find((q) => q === "auth") : null;
  const response = qop ? md5(`${ha1}:${f.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${f.nonce}:${ha2}`);
  return `Digest username="${user}", realm="${f.realm}", nonce="${f.nonce}", uri="${uri}", response="${response}"` + (qop ? `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"` : "") + (f.opaque ? `, opaque="${f.opaque}"` : "");
}
const sniffImage = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 ? "image/jpeg" : b.length > 8 && b[0] === 0x89 && b[1] === 0x50 ? "image/png" : null;
/** One still picture from a camera: { body, mime, ms }. Throws Error(reason). */
async function fetchSnapshot({ url, auth = "none", user = "", pass = "" }) {
  const t0 = Date.now();
  const { url: target, address } = await resolveCamera(url);
  const basic = auth === "basic" ? { Authorization: "Basic " + Buffer.from(`${user}:${pass}`).toString("base64") } : {};
  let r = await request(target, address, basic);
  if (r.status === 401 && auth === "digest" && /digest/i.test(String(r.headers["www-authenticate"] || ""))) {
    r = await request(target, address, { Authorization: digestHeader(r.headers["www-authenticate"], { user, pass, target }) });
  }
  if (r.status === 401 || r.status === 403) throw new Error("the camera refused the user name or password");
  if (r.status >= 300 && r.status < 400) throw new Error("the camera sent a redirect; use the final picture address");
  if (r.status !== 200) throw new Error(`the camera answered ${r.status}`);
  const mime = sniffImage(r.body);
  if (!mime) throw new Error("the camera did not send a JPEG or PNG picture (check the snapshot address)");
  return { body: r.body, mime, ms: Date.now() - t0 };
}
function cameraSecrets(cam) {
  const open = (v) => { if (!v) return ""; try { return secrets.open(v); } catch { return ""; } };
  return { url: open(cam.url_sealed), auth: cam.auth, user: open(cam.user_sealed), pass: open(cam.pass_sealed) };
}

// ------------------------------------------------------------------ frames (with a short cache so many viewers = one fetch)
const cache = new Map(); // camera id -> { at, body, mime, error }
/** The current picture of a camera: { body, mime, at } or { error }. Updates the camera's health. */
async function frameOf(cam, { index = 1, now = Date.now() } = {}) {
  if (cam.source === "simulated") {
    if (simOffline(cam, now)) return { error: "no picture (camera offline)" };
    return { body: Buffer.from(renderFrame(cam, now, { index })), mime: "image/svg+xml", at: now };
  }
  if (cam.stream_path && !cam.url_sealed) return { error: "this camera has live video only: open it to watch" };
  const c = cache.get(cam.id);
  if (c && now - c.at < 800) return c;
  let out;
  try {
    const f = await fetchSnapshot(cameraSecrets(cam));
    out = { body: f.body, mime: f.mime, at: now };
  } catch (e) { out = { error: e.message, at: now }; }
  cache.set(cam.id, out);
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  if (!cam.stream_path) await noteHealth(cam, !out.error, out.error || "", now); // a camera on the relay: the relay says whether it is up
  return out;
}

// ------------------------------------------------------------------ health, events, alerts
async function settings(pid) {
  const r = await db.get("SELECT * FROM vision_settings WHERE property_id = ?", [pid]);
  return r || { property_id: pid, after_from: "22:00", after_to: "06:00", offline_ticket_min: 10, keep_events_days: 30 };
}
async function ensureSettings(pid) {
  if (!(await db.get("SELECT property_id FROM vision_settings WHERE property_id = ?", [pid]))) await db.run("INSERT INTO vision_settings (property_id, updated_at) VALUES (?, ?)", [pid, nowIso()]);
}
const toMin = (hhmm) => { const [h, m] = String(hhmm).split(":").map(Number); return h * 60 + m; };
function afterHours(s, t) {
  const m = Math.floor(eatHour(t) * 60), a = toMin(s.after_from), b = toMin(s.after_to);
  return a <= b ? m >= a && m < b : m >= a || m < b;
}
async function addEvent(cam, kind, { at = Date.now(), severity = "info", detail = "", frameKey = null, frameSha = null, by = null, clipStart = null, clipSecs = null, sourceRef = null } = {}) {
  const id = newId("cev");
  await db.run("INSERT INTO camera_events (id, property_id, camera_id, kind, severity, at, detail, frame_key, frame_sha, by_user, clip_start, clip_secs, source_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, cam.property_id, cam.id, kind, severity, new Date(at).toISOString(), detail.slice(0, 300), frameKey, frameSha, by, clipStart == null ? null : new Date(clipStart).toISOString(), clipSecs, sourceRef]);
  return id;
}
const publish = (pid) => { try { require("./events").publish({ type: "vision", propertyId: pid }); } catch { /* optional */ } };
async function managersOf(pid) {
  return (await db.all("SELECT id FROM users WHERE property_id = ? AND role IN ('manager','admin') AND disabled_at IS NULL", [pid])).map((u) => u.id);
}
/** Camera answered (or not): status changes become events, a ticket after a while, and a blackout alert. */
async function noteHealth(cam, ok, error, now = Date.now()) {
  const was = cam.status;
  if (ok) {
    if (was !== "online") {
      await db.run("UPDATE cameras SET status = 'online', last_frame_at = ?, last_error = '', offline_since = NULL, ticket_id = NULL WHERE id = ?", [new Date(now).toISOString(), cam.id]);
      if (was === "offline") { await addEvent(cam, "online", { at: now, detail: "Picture is back" }); publish(cam.property_id); }
    } else if (!cam.last_frame_at || now - Date.parse(iso(cam.last_frame_at)) > 30000) {
      await db.run("UPDATE cameras SET last_frame_at = ? WHERE id = ?", [new Date(now).toISOString(), cam.id]);
    }
    cam.status = "online";
    return;
  }
  if (was !== "offline") {
    await db.run("UPDATE cameras SET status = 'offline', offline_since = ?, last_error = ? WHERE id = ?", [new Date(now).toISOString(), error.slice(0, 200), cam.id]);
    await addEvent(cam, "offline", { at: now, severity: "warning", detail: error || "No picture" });
    cam.status = "offline"; cam.offline_since = new Date(now).toISOString();
    publish(cam.property_id);
    await checkBlackout(cam.property_id, now);
  } else if (error && error !== cam.last_error) await db.run("UPDATE cameras SET last_error = ? WHERE id = ?", [error.slice(0, 200), cam.id]);
}
/** Two or more cameras (and at least a third of them) dark within five minutes looks like tampering or a power cut. */
async function checkBlackout(pid, now) {
  // demo cameras go dark on purpose now and then: they never raise a real alert or ticket
  const cams = await db.all("SELECT id, name, status, offline_since FROM cameras WHERE property_id = ? AND removed_at IS NULL AND source <> 'simulated'", [pid]);
  const recent = cams.filter((c) => c.status === "offline" && c.offline_since && now - Date.parse(iso(c.offline_since)) < 5 * MIN);
  if (recent.length < 2 || recent.length * 3 < cams.length) return;
  const names = recent.map((c) => c.name);
  await require("./threats").raise("cctv_blackout", { detail: { propertyId: pid, cameras: names.slice(0, 10), offline: recent.length, of: cams.length } });
  await require("./inbox").add(await managersOf(pid), { propertyId: pid, kind: "cctv_blackout", title: `CCTV: ${recent.length} cameras went dark together (${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""})`, link: "#/vision", dedupeKey: `cctv:blackout:${pid}:${Math.floor(now / (10 * MIN))}` });
}
/** Cameras offline longer than the property's limit get one monitoring ticket (shared per property while open). */
async function ticketOffline(pid, s, now) {
  const cams = await db.all("SELECT * FROM cameras WHERE property_id = ? AND removed_at IS NULL AND source <> 'simulated' AND status = 'offline' AND offline_since IS NOT NULL", [pid]);
  const late = cams.filter((c) => now - Date.parse(iso(c.offline_since)) >= Number(s.offline_ticket_min) * MIN && !c.ticket_id);
  if (!late.length) return;
  const sup = require("../db/support");
  const names = late.map((c) => `${c.name} (${c.zone.replace("_", " ")})`);
  const { ticket } = await sup.raiseMonitoringTicket({ propertyId: pid, category: "cctv", priority: "P2",
    title: late.length === 1 ? `CCTV: ${late[0].name} camera offline` : `CCTV: ${late.length} cameras offline`,
    description: `No picture from: ${names.join(", ")}.\nLast error: ${late[0].last_error || "none"}\n\nCheck power (PoE switch), the network cable and the recorder.\n\nRaised automatically by Maiki Vision.` });
  for (const c of late) await db.run("UPDATE cameras SET ticket_id = ? WHERE id = ?", [ticket.id, c.id]);
  await require("./inbox").add(await managersOf(pid), { propertyId: pid, kind: "cctv_offline", title: `CCTV: ${names.slice(0, 3).join(", ")} offline for ${s.offline_ticket_min}+ minutes. Ticket raised.`, link: "#/vision", ticketId: ticket.id, dedupeKey: `cctv:offline:${ticket.id}:${late.map((c) => c.id).join(",")}` });
}

/** What a simulated camera "saw" in one minute: people, vehicles, and people after hours where it is watched. */
const lastAfter = new Map(); // camera id -> last after-hours event (one per 45 minutes is enough to act on)
async function simulateMinute(cam, s, t) {
  const seen = actors(cam, t + 30000);
  if (!seen.length) return null;
  const people = seen.filter((a) => !a.car).length, cars = seen.length - people;
  if (Number(cam.watch_after_hours) && people && afterHours(s, t)) {
    if (t - (lastAfter.get(cam.id) || 0) < 45 * MIN || rnd(cam.id, Math.floor(t / MIN), "ah") > 0.12) return null;
    lastAfter.set(cam.id, t);
    return { kind: "after_hours", severity: "critical", detail: `${people === 1 ? "A person" : `${people} people`} seen after hours at the ${cam.zone.replace("_", " ")}` };
  }
  // most passers-by are not worth an event: about one event per 15 busy minutes
  if (rnd(cam.id, Math.floor(t / MIN), "ev") > 0.07) return null;
  if (cars) return { kind: "vehicle", severity: "info", detail: cars === 1 ? "A vehicle moved" : `${cars} vehicles moved` };
  return { kind: people > 1 ? "person" : "motion", severity: "info", detail: people > 1 ? `${people} people in view` : "Movement" };
}

const lastTick = new Map(); // property id -> last simulated minute
/** Every minute: simulated cameras produce events (catching up missed minutes), real cameras are checked, tickets raised. */
async function tickProperty(pid, now = Date.now()) {
  await ensureSettings(pid);
  const s = await settings(pid);
  const cams = await db.all("SELECT * FROM cameras WHERE property_id = ? AND removed_at IS NULL ORDER BY position, created_at", [pid]);
  const nowMin = Math.floor(now / MIN) * MIN;
  let from = lastTick.get(pid);
  if (from === undefined) {
    const last = await db.get("SELECT MAX(at) AS at FROM camera_events WHERE property_id = ? AND kind IN ('motion','person','vehicle','after_hours')", [pid]);
    from = last && last.at ? Math.floor(Date.parse(iso(last.at)) / MIN) * MIN + MIN : nowMin - Number(process.env.MAIKI_VISION_BACKFILL_HOURS || 24) * 3600000;
  }
  from = Math.max(from, nowMin - 7 * DAY);
  let fresh = 0;
  const alerts = [];
  for (const cam of cams) {
    if (cam.source === "simulated") {
      // Batch simulated history per camera. Keep all physical camera I/O outside the transaction.
      await db.atomic(async () => {
      for (let t = from; t <= nowMin; t += MIN) {
        if (simOffline(cam, t)) continue;
        const e = await simulateMinute(cam, s, t);
        if (!e) continue;
        const at = t + Math.floor(rnd(cam.id, t, "sec") * 59000);
        await addEvent(cam, e.kind, { at, severity: e.severity, detail: e.detail });
        fresh++;
        if (e.kind === "after_hours" && now - at < 5 * MIN) alerts.push({ cam, e, at });
      }
      });
      await noteHealth(cam, !simOffline(cam, now), "no picture (camera offline)", now);
    } else if (!cam.stream_path) {
      const c = cache.get(cam.id);
      if (!c || now - c.at > 50000) await frameOf(cam, { now });
    }
  }
  await relayHealth(pid, cams, now); // cameras on the site relay: stream running, still recording
  lastTick.set(pid, nowMin + MIN);
  for (const a of alerts) {
    await require("./inbox").add(await managersOf(pid), { propertyId: pid, kind: "cctv_after_hours", title: `CCTV: ${a.e.detail} (${a.cam.name})`, link: "#/vision", dedupeKey: `cctv:after:${a.cam.id}:${Math.floor(a.at / (15 * MIN))}` });
  }
  await ticketOffline(pid, s, now);
  // keep the property's chosen number of days, or less where a camera keeps less; saved pictures go with their events
  const prune = async (where, params) => {
    for (const old of await db.all(`SELECT id, frame_key FROM camera_events WHERE ${where} AND frame_key IS NOT NULL LIMIT 500`, params)) removeFrameFile(old.frame_key);
    await db.run(`DELETE FROM camera_events WHERE ${where}`, params);
  };
  await prune("property_id = ? AND at < ?", [pid, new Date(now - Number(s.keep_events_days) * DAY).toISOString()]);
  for (const cam of cams) if (Number(cam.retention_days) < Number(s.keep_events_days)) await prune("camera_id = ? AND at < ?", [cam.id, new Date(now - Number(cam.retention_days) * DAY).toISOString()]);
  await db.run("DELETE FROM camera_views WHERE property_id = ? AND at < ?", [pid, new Date(now - 180 * DAY).toISOString()]);
  if (fresh) publish(pid);
  return { fresh };
}
let ticking = false; // one tick at a time: the first one (catching up hours of demo events) can outlast the interval
// ------------------------------------------------------------------ the site relay (live video, recordings, box reports)
// A camera with a stream path is watched through the property's relay (lib/relay.js): its health is whether the relay
// has its stream running, and (for cameras set to record all the time) whether new recording keeps arriving. Problems
// become events, and the ones someone has to fix become one open CCTV ticket for the property.
const HOUR = 60 * MIN;
const clean = (s, max) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const when = (ms) => new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Nairobi", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
async function healthTicket(cam, title, description, priority = "P2") {
  const sup = require("../db/support");
  const { ticket, created } = await sup.raiseMonitoringTicket({ propertyId: cam.property_id, category: "cctv", priority, title, description: `${description}\n\nRaised automatically by Maiki Vision.` });
  // one open CCTV ticket per property: a new problem while it is open goes on it as a note, never lost
  if (!created) await sup.addSystemNote(ticket.id, `Also: ${title}.\n${description}`);
  await db.run("UPDATE cameras SET health_ticket_id = ? WHERE id = ?", [ticket.id, cam.id]);
  await require("./inbox").add(await managersOf(cam.property_id), { propertyId: cam.property_id, kind: "cctv_health", title: `${title}. Ticket raised.`, link: "#/vision", ticketId: ticket.id, dedupeKey: `cctv:health:${cam.id}:${title}:${ticket.id}` });
  publish(cam.property_id);
  return ticket;
}
async function relayHealth(pid, cams, now = Date.now()) {
  const onRelay = cams.filter((c) => c.source !== "simulated" && c.stream_path);
  if (!onRelay.length) return;
  const relay = require("./relay");
  let t = null, list;
  try {
    t = await relay.target(pid);
    if (!t) throw new Error("no site relay is set for this property");
    // cameras connected in the portal: put back what the relay lost (a restart) before reading the streams
    try { await require("./camsync").reconcile(pid, t); } catch { /* the relay's status below says what is wrong */ }
    list = await relay.paths(t);
    await relay.noteCheck(pid, true);
  } catch (e) {
    if (t) await relay.noteCheck(pid, false, e.message);
    for (const c of onRelay) await noteHealth(c, false, `site relay: ${e.message}`, now);
    return;
  }
  const staleMin = Number(process.env.MAIKI_RECORDING_STALE_MIN || 10);
  for (const c of onRelay) {
    const p = list.get(c.stream_path);
    await noteHealth(c, !!(p && p.ready), p ? "the camera's stream is not running on the site relay (check the camera is on, and its address, user and password)" : "the site relay has no stream with this camera's path", now);
    if (p && p.ready && c.brand && !c.codec) { // what the camera sends, once: shown on the camera and used for warnings
      try { const st = await relay.pathStatus(t, c.stream_path); if (st && st.codec) await db.run("UPDATE cameras SET codec = ?, video_size = ? WHERE id = ?", [st.codec, st.width && st.height ? `${st.width}x${st.height}` : "", c.id]); } catch { /* next time */ }
    }
    if (!p || !p.ready || c.recording !== "continuous") continue;
    let spans; try { spans = await relay.recordings(t, c.stream_path, now - HOUR, now); } catch { continue; }
    const lastEnd = spans.reduce((m, s) => Math.max(m, s.start + s.secs * 1000), 0);
    if (lastEnd && now - lastEnd < staleMin * MIN) {
      if (!c.recording_ok_at || now - Date.parse(iso(c.recording_ok_at)) > 5 * MIN) await db.run("UPDATE cameras SET recording_ok_at = ? WHERE id = ?", [new Date(now).toISOString(), c.id]);
      continue;
    }
    // one event per stop: recording again moves recording_ok_at on, and the next stop is new
    const since = c.recording_ok_at ? iso(c.recording_ok_at) : new Date(now - DAY).toISOString();
    if (await db.get("SELECT id FROM camera_events WHERE camera_id = ? AND kind = 'recording_stopped' AND at >= ?", [c.id, since])) continue;
    const detail = lastEnd ? `Not recording since ${when(lastEnd)}` : "Nothing recorded in the last hour";
    await addEvent(c, "recording_stopped", { at: now, severity: "critical", detail });
    await healthTicket(c, `CCTV: ${c.name} camera is not recording`, `${detail} (${c.name}, ${c.zone.replace("_", " ")}). The picture is live but nothing is being saved.\nCheck the site relay's disk and its recording settings.`);
  }
}
// What the box may report, and how serious each is.
const REPORTED = { motion: "info", person: "info", vehicle: "info", line: "warning", tamper: "critical" };
const DEFAULT_TEXT = { motion: "Movement", person: "Person seen", vehicle: "Vehicle seen", line: "Someone crossed the line", tamper: "Camera covered, moved or blinded" };
const REF_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
/** A signed report from the property's box (routes/vision.js checks the signature first). */
async function ingestReport(pid, b, now = Date.now()) {
  const cams = await db.all("SELECT * FROM cameras WHERE property_id = ? AND removed_at IS NULL AND stream_path <> '' ORDER BY position, created_at", [pid]);
  const byPath = new Map(cams.map((c) => [c.stream_path, c]));
  const out = { accepted: 0, duplicate: 0, ignored: 0 };
  for (const e of Array.isArray(b.events) ? b.events.slice(0, 200) : []) {
    const cam = e && byPath.get(String(e.camera || "")), sev = e && REPORTED[e.kind], at = e ? Date.parse(e.at) : NaN, ref = e && typeof e.id === "string" && REF_RE.test(e.id) ? e.id : null;
    if (!cam || !sev || !Number.isFinite(at) || Math.abs(now - at) > DAY || !ref) { out.ignored++; continue; }
    if (await db.get("SELECT id FROM camera_events WHERE property_id = ? AND source_ref = ?", [pid, ref])) { out.duplicate++; continue; }
    const detail = clean(e.detail, 120) || DEFAULT_TEXT[e.kind];
    try { await addEvent(cam, e.kind, { at, severity: sev, detail, clipStart: at - 10000, clipSecs: 30, sourceRef: ref }); }
    catch { out.duplicate++; continue; } // the same report arriving twice at once: the unique index keeps one
    out.accepted++;
    if (e.kind === "tamper") await healthTicket(cam, `CCTV: ${cam.name} camera tampered with`, `${detail} at ${when(at)} (${cam.name}, ${cam.zone.replace("_", " ")}).\nGo and look at the camera, and watch the clip in Maiki Vision.`, "P1");
    else if (e.kind === "line" || (e.kind === "person" && afterHours(await settings(pid), at))) {
      await require("./inbox").add(await managersOf(pid), { propertyId: pid, kind: "cctv_after_hours", title: `CCTV: ${detail} (${cam.name})`, link: "#/vision", dedupeKey: `cctv:report:${cam.id}:${Math.floor(at / (15 * MIN))}` });
    }
  }
  if (b.diskPct !== undefined && b.diskPct !== null) {
    const d = Number(b.diskPct);
    if (Number.isInteger(d) && d >= 0 && d <= 100) {
      const r = await db.get("SELECT disk_pct FROM site_relays WHERE property_id = ?", [pid]);
      const prev = r && r.disk_pct != null ? Number(r.disk_pct) : 0;
      await db.run("UPDATE site_relays SET disk_pct = ?, reported_at = ? WHERE property_id = ?", [d, new Date(now).toISOString(), pid]);
      const cam = cams[0];
      if (cam && d >= 95 && prev < 95) {
        await addEvent(cam, "storage", { at: now, severity: "critical", detail: `Site relay disk ${d}% full: recording will stop` });
        await healthTicket(cam, "CCTV: site relay disk almost full", `The site relay's disk is ${d}% full. When it is full, cameras stop recording.\nShorten how many days are kept, or add a bigger disk.`);
      } else if (cam && d >= 85 && prev < 85) await addEvent(cam, "storage", { at: now, severity: "warning", detail: `Site relay disk ${d}% full` });
    }
  }
  if (out.accepted) publish(pid);
  return out;
}

async function tickAll(now = Date.now()) {
  if (ticking) return;
  ticking = true;
  try {
    return await tenant.system(async () => {
      const pids = (await db.all("SELECT DISTINCT property_id FROM cameras WHERE removed_at IS NULL")).map((r) => r.property_id);
      for (const pid of pids) { try { await tickProperty(pid, now); } catch (e) { console.error("[vision]", pid, e.message); } }
    });
  } finally { ticking = false; }
}

// ------------------------------------------------------------------ saved pictures (evidence)
const FRAME_RE = /^cev_[0-9a-f]{12}$/;
function frameKey(eventId, mime) {
  if (!FRAME_RE.test(eventId)) throw new Error("bad event id");
  return `vision/${eventId.slice(4, 6)}/${eventId}.${mime === "image/png" ? "png" : "jpg"}`;
}
function framePath(key) {
  const base = path.resolve(filestore.root()), p = path.resolve(base, key);
  if (!p.startsWith(base + path.sep) || !/^vision\/[0-9a-f]{2}\/cev_[0-9a-f]{12}\.(jpg|png)$/.test(key)) throw new Error("bad frame key");
  return p;
}
function saveFrameFile(eventId, body, mime) {
  const key = frameKey(eventId, mime), p = framePath(key);
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  fs.writeFileSync(p, body, { mode: 0o600 });
  return { key, sha: crypto.createHash("sha256").update(body).digest("hex") };
}
function readFrameFile(key, sha) {
  try {
    const b = fs.readFileSync(framePath(key));
    if (sha && crypto.createHash("sha256").update(b).digest("hex") !== sha) return null; // changed on disk: refuse
    return b;
  } catch { return null; }
}
function removeFrameFile(key) { try { fs.rmSync(framePath(key), { force: true }); } catch { /* gone */ } }

// ------------------------------------------------------------------ demo
const DEMO = [
  ["Main entrance", "entrance", "bullet", 0], ["Reception desk", "reception", "dome", 0], ["Lobby", "lobby", "fisheye", 0], ["Basement parking", "parking", "bullet", 0],
  ["Front gate", "gate", "ptz", 1], ["Pool deck", "pool", "turret", 0], ["Back office", "back_office", "dome", 1], ["Server room", "server_room", "dome", 1],
];
async function seedIfEmpty(pid) {
  return tenant.system(async () => {
    await ensureSettings(pid);
    if (await db.get("SELECT id FROM cameras WHERE property_id = ? LIMIT 1", [pid])) return false;
    for (const [i, [name, zone, kind, watch]] of DEMO.entries())
      await db.run(`INSERT INTO cameras (id, property_id, name, zone, kind, source, make, model, resolution, recording, retention_days, watch_after_hours, status, position, created_at, created_by)
        VALUES (?, ?, ?, ?, ?, 'simulated', 'Demo', 'Simulated camera', '1920×1080', ?, 30, ?, 'online', ?, ?, 'system')`,
        [newId("cam"), pid, name, zone, kind, zone === "server_room" || zone === "gate" ? "continuous" : "motion", watch, i, nowIso()]);
    console.log(`[vision] demo cameras for ${pid}`);
    return true;
  });
}

module.exports = {
  ZONES, renderFrame, actors, busy, simOffline, isPrivate, resolveCamera, fetchSnapshot, digestHeader, cameraSecrets, frameOf, settings, ensureSettings, afterHours,
  addEvent, noteHealth, tickProperty, tickAll, saveFrameFile, readFrameFile, removeFrameFile, seedIfEmpty, iso, cache, lastTick, relayHealth, ingestReport, healthTicket,
};
