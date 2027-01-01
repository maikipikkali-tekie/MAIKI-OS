// The media store: the film library and uploaded videos of one property, on its own media server (the "site box",
// deploy/media-box/). The app keeps the list, the channels and who may watch what; this keeps the files. A full
// media disk then stops only uploads, never the app or its database. Runs from the same image as the app:
//     node media-store.js            (port MAIKI_STORE_PORT, default 8890)
//
//   files     <MAIKI_STORE_DIR>/library/<folder>/...   films a person copies onto the box (scanned by the app)
//             <MAIKI_STORE_DIR>/uploads/<property>/<id>.<ext>   videos and pictures uploaded in the portal
//             <MAIKI_STORE_DIR>/tmp/                     uploads under way
//   trust     every call is signed with the store password (lib/storesign.js: time, nonce, body hash, no replays).
//             Playback is a signed, expiring link to one file (a TV's <video> cannot send a header). /health says only
//             "ok". Thumbnails: /thumb/..., signed the same way with a key of their own. The password comes from MAIKI_STORE_PASSWORD_FILE (or MAIKI_STORE_PASSWORD) and is never logged.
//   safety    every path stays inside its folder (no "..", no hidden files, links never followed); uploads must fit and
//             still leave MAIKI_DISK_RESERVE_MB (default 2048) free; pieces at most 8 MB; bodies and lists are capped.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const sign = require("./lib/storesign");
const { durationOf, sniff } = require("./lib/mediaprobe");
const disk = require("./lib/diskguard");
const { moveFile } = require("./lib/movefile");

const PORT = Number(process.env.MAIKI_STORE_PORT || 8890);
const HOST = process.env.MAIKI_STORE_HOST || "0.0.0.0";
const ROOT = path.resolve(process.env.MAIKI_STORE_DIR || "/srv/maiki");
const CHUNK_MAX = 8 * 1024 * 1024;
const JSON_MAX = 64 * 1024;
const IDLE_MS = 30 * 60000;
const MAX_UPLOADS = 20;
const MAX_FILES = 5000;

function password() {
  const f = process.env.MAIKI_STORE_PASSWORD_FILE;
  const p = f ? fs.readFileSync(f, "utf8").trim() : String(process.env.MAIKI_STORE_PASSWORD || "").trim();
  if (p.length < 24) throw new Error("the store password must be at least 24 characters (MAIKI_STORE_PASSWORD_FILE)");
  return p;
}
const SECRET = password();

const VIDEO = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo", ".ts": "video/mp2t", ".mpg": "video/mpeg", ".mpeg": "video/mpeg", ".wmv": "video/x-ms-wmv" };
const IMAGE = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
const EXT_OF = { "video/mp4": "mp4", "video/webm": "webm", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const PID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ID_RE = /^med_[0-9a-f]{12}$/;
const FOLDER_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$/;
const UPLOAD_FILE_RE = /^med_[0-9a-f]{12}\.(mp4|webm|jpg|png|webp)$/;

const dirOf = (...p) => path.join(ROOT, ...p);
for (const d of ["library", "uploads", "tmp"]) fs.mkdirSync(dirOf(d), { recursive: true, mode: 0o750 });

class Refused extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const refuse = (status, code, message) => { throw new Refused(status, code, message); };
const send = (res, status, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, { "Content-Type": "application/json", "Content-Length": b.length, "Cache-Control": "no-store" }); res.end(b); };

/** A path inside `base`, or a refusal. Each part must be a plain name: no "..", no hidden files, no back-slashes. */
function inside(base, rel) {
  const parts = String(rel).split("/");
  if (!rel || parts.length > 8 || parts.some((p) => !p || p === "." || p === ".." || p.startsWith(".") || /[\\\0]/.test(p) || p.length > 200)) refuse(400, "bad_path", "not a file name this store keeps");
  const full = path.resolve(base, ...parts);
  if (!full.startsWith(base + path.sep)) refuse(400, "bad_path", "not a file name this store keeps");
  return full;
}
/** Where a play link's file is: area "uploads" (owner = property) or "library" (owner = folder). */
function fileOf(area, owner, rel) {
  if (area === "uploads") {
    if (!PID_RE.test(owner) || !UPLOAD_FILE_RE.test(rel)) refuse(404, "not_found", "no such file");
    return inside(dirOf("uploads", owner), rel);
  }
  if (area === "library") {
    if (!FOLDER_RE.test(owner) || owner.includes("..")) refuse(404, "not_found", "no such file");
    return inside(dirOf("library", owner), rel);
  }
  return refuse(404, "not_found", "no such file");
}
// measured on the uploads folder: on the box only the folders are mounted into the container, all on the data disk
const diskUse = () => disk.usage(dirOf("uploads"));
function hasRoom(need) {
  const u = diskUse();
  if (u && u.freeBytes - need < disk.reserveBytes()) refuse(507, "disk_full", `the media server's disk is nearly full (${Math.round(u.freeBytes / 1024 ** 2)} MB free, ${Math.round(disk.reserveBytes() / 1024 ** 2)} MB must stay free)`);
}

// ------------------------------------------------------------------ the body, then the signature
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] || 0);
    if (declared > max) { req.resume(); return reject(new Refused(413, "too_large", "too large")); }
    const chunks = []; let n = 0, done = false;
    req.on("data", (c) => { if (done) return; n += c.length; if (n > max) { done = true; req.resume(); return reject(new Refused(413, "too_large", "too large")); } chunks.push(c); });
    req.on("end", () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on("error", () => { if (!done) { done = true; reject(new Refused(400, "aborted", "the request was interrupted")); } });
  });
}
const seen = new Map();
let refusedAt = 0;
async function signed(req, max) {
  const body = await readBody(req, max);
  const why = sign.check(SECRET, req.method, req.url, req.headers, seen) || (sign.sha256(body) !== String(req.headers["x-maiki-body-sha256"]).toLowerCase() ? "the body does not match its hash" : null);
  if (why) {
    if (Date.now() - refusedAt > 60000) { refusedAt = Date.now(); console.warn(`[store] refused a request from ${req.socket.remoteAddress}: ${why}`); }
    refuse(401, "unauthorized", "not signed with this store's password");
  }
  return body;
}
const jsonOf = (body) => { try { const v = JSON.parse(body.toString("utf8") || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return refuse(400, "bad_json", "send JSON"); } };

// ------------------------------------------------------------------ uploads (start, pieces at an offset, finish)
const uploads = new Map(); // id -> { id, pid, size, received, tmp, head, touched }
function prune(now = Date.now()) {
  for (const [k, u] of uploads) if (u.touched + IDLE_MS < now) { uploads.delete(k); fs.rm(u.tmp, { force: true }, () => {}); }
  const live = new Set([...uploads.values()].map((u) => u.tmp));
  let names = []; try { names = fs.readdirSync(dirOf("tmp")); } catch { /* none */ }
  for (const n of names) { const f = dirOf("tmp", n); if (!live.has(f)) { try { if (fs.statSync(f).mtimeMs < now - 2 * 60000) fs.rmSync(f, { force: true }); } catch { /* gone */ } } }
}
function startUpload(b) {
  prune();
  const pid = String(b.pid || ""), id = String(b.id || ""), size = Number(b.size);
  if (!PID_RE.test(pid) || !ID_RE.test(id)) refuse(400, "bad_request", "pid and id are required");
  if (!Number.isInteger(size) || size <= 0 || size > 64 * 1024 ** 3) refuse(400, "bad_request", "size must be a positive whole number of bytes");
  if (uploads.has(id)) refuse(409, "conflict", "this upload has already started");
  if (uploads.size >= MAX_UPLOADS) refuse(429, "busy", "too many uploads under way; finish some first");
  hasRoom(size);
  const tmp = dirOf("tmp", `${id}.${crypto.randomBytes(4).toString("hex")}.part`);
  fs.writeFileSync(tmp, Buffer.alloc(0), { flag: "wx", mode: 0o640 });
  uploads.set(id, { id, pid, size, received: 0, tmp, head: null, touched: Date.now() });
  return { ok: true, chunkBytes: CHUNK_MAX };
}
const uploadOf = (id) => { const u = uploads.get(id); if (!u) refuse(404, "gone", "this upload expired or was cancelled"); return u; };
function appendPiece(u, offset, buf) {
  if (offset !== u.received) refuse(409, "offset", `the store has ${u.received} bytes`);
  if (u.received + buf.length > u.size) refuse(413, "too_large", "more bytes than the upload's size");
  if (u.received === 0) {
    const mime = sniff(buf.subarray(0, 64));
    if (!mime || !EXT_OF[mime]) { uploads.delete(u.id); fs.rm(u.tmp, { force: true }, () => {}); refuse(415, "unsupported_type", "only MP4 and WebM videos, and JPEG, PNG or WebP pictures"); }
    u.head = mime;
  }
  hasRoom(u.size - u.received);
  fs.appendFileSync(u.tmp, buf);
  u.received += buf.length; u.touched = Date.now();
  return { received: u.received };
}
function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  });
}
async function finishUpload(u) {
  if (u.received !== u.size) refuse(409, "incomplete", `the store has ${u.received} of ${u.size} bytes`);
  uploads.delete(u.id);
  const file = `${u.id}.${EXT_OF[u.head]}`;
  const dest = fileOf("uploads", u.pid, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o750 });
  await moveFile(u.tmp, dest);   // a plain rename fails across Docker mounts (EXDEV): then copied
  return { file, mime: u.head, size: u.size, sha256: await hashFile(dest), duration: u.head.startsWith("video/") ? durationOf(dest, u.head) : null };
}

// ------------------------------------------------------------------ the library list
const durations = new Map(); // full path -> { key, secs }
function walk(dir, base, out, depth = 0) {
  if (depth > 5 || out.length >= MAX_FILES) return;
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.name.startsWith(".") || e.isSymbolicLink()) continue; // links could point anywhere: never followed
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out, depth + 1);
    else if (e.isFile()) {
      const mime = VIDEO[path.extname(e.name).toLowerCase()] || IMAGE[path.extname(e.name).toLowerCase()];
      if (!mime) continue;
      let st; try { st = fs.statSync(full); } catch { continue; }
      const rel = path.relative(base, full).split(path.sep).join("/");
      if (rel.length > 400) continue;
      let secs = null;
      if (mime.startsWith("video/")) {
        const key = `${st.size}:${st.mtimeMs}`, c = durations.get(full);
        if (c && c.key === key) secs = c.secs; else { secs = durationOf(full, mime); durations.set(full, { key, secs }); }
      }
      out.push({ rel, mime, size: st.size, modifiedAt: new Date(st.mtimeMs).toISOString(), duration: secs });
      if (out.length >= MAX_FILES) return;
    }
  }
}
// The film converter (deploy/media-box/convert.sh) checks every file before anyone sees it. Where it runs, only files
// it has passed (library/.convert/checked: "<size>\t<folder>/<path>") are listed; the rest wait for their check, and
// flagged ones are already moved to library/.quarantine. Without a converter everything is listed, as before.
const convertDir = () => dirOf("library", ".convert");
function checkedSet() {
  let text;
  try { text = fs.readFileSync(path.join(convertDir(), "checked"), "utf8"); } catch { return null; }
  return new Set(text.split("\n").filter(Boolean));
}
function list(folder) {
  if (!FOLDER_RE.test(folder) || folder.includes("..")) refuse(400, "bad_request", "not a folder name");
  const dir = dirOf("library", folder);
  const exists = fs.existsSync(dir);
  let files = [];
  if (exists) walk(dir, dir, files);
  const ok = checkedSet();
  const waiting = ok ? files.filter((f) => !ok.has(`${f.size}\t${folder}/${f.rel}`)).length : 0;
  if (ok) files = files.filter((f) => ok.has(`${f.size}\t${folder}/${f.rel}`));
  return { folder, exists, files, waitingForCheck: waiting };
}
/** What the converter is doing, for one folder: its films, the one being converted (percentage, time), the time each took
 *  and the files flagged and set aside. { converter: false } where none runs. Other folders' names are left out. */
function convertStatus(folder) {
  if (!FOLDER_RE.test(folder) || folder.includes("..")) refuse(400, "bad_request", "not a folder name");
  let s;
  try { s = JSON.parse(fs.readFileSync(path.join(convertDir(), "status.json"), "utf8")); } catch { return { converter: false }; }
  const mine = (f) => typeof f === "string" && f.startsWith(`${folder}/`);
  const strip = (f) => f.slice(folder.length + 1);
  const files = (Array.isArray(s.files) ? s.files : []).filter((x) => x && mine(x.file));
  const count = (st) => files.filter((x) => x.state === st).length;
  const cur = s.current && mine(s.current.file) ? { ...s.current, file: strip(s.current.file) } : null;
  return {
    converter: true, updatedAt: s.updatedAt || null, passAt: s.passAt || null, everyMin: Number(s.everyMin) || 10, keepOriginals: s.keepOriginals !== false,
    state: s.current && !cur ? "busy_elsewhere" : String(s.state || "idle"),
    current: cur,
    films: { total: files.length, ready: count("ready"), converting: count("converting"), waiting: count("waiting") + count("room"), waitingForRoom: count("room"), failed: count("failed") },
    recent: (Array.isArray(s.recent) ? s.recent : []).filter((x) => x && mine(x.file)).slice(-20).reverse().map((x) => ({ ...x, file: strip(x.file) })),
    flagged: (Array.isArray(s.flagged) ? s.flagged : []).filter((x) => x && mine(x.file)).slice(-50).reverse().map((x) => ({ ...x, file: strip(x.file) })),
  };
}

// ------------------------------------------------------------------ playback (signed link, Range for seeking)
async function play(req, res, url) {
  const parts = url.pathname.split("/").slice(2).map((p) => { try { return decodeURIComponent(p); } catch { return "\0"; } });
  const [area, owner, ...rest] = parts;
  const rel = rest.join("/");
  if (!area || !owner || !rel || !sign.playOk(SECRET, `${area}/${owner}/${rel}`, url.searchParams.get("e"), url.searchParams.get("s"))) refuse(403, "forbidden", "this link is not valid or has expired");
  const file = fileOf(area, owner, rel);
  let st; try { st = fs.lstatSync(file); } catch { refuse(404, "not_found", "no such file"); }
  if (!st.isFile()) refuse(404, "not_found", "no such file");
  const mime = VIDEO[path.extname(file).toLowerCase()] || IMAGE[path.extname(file).toLowerCase()] || "application/octet-stream";
  const size = st.size;
  const h = { "Content-Type": mime, "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=3600", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "X-Content-Type-Options": "nosniff" };
  let start = 0, end = size - 1, status = 200;
  const range = String(req.headers.range || "");
  if (range) {
    const m = range.match(/^bytes=(\d*)-(\d*)$/);
    if (!m || (m[1] === "" && m[2] === "")) { res.writeHead(416, { "Content-Range": `bytes */${size}` }); return res.end(); }
    if (m[1] === "") start = Math.max(0, size - Number(m[2])); else { start = Number(m[1]); if (m[2] !== "") end = Math.min(size - 1, Number(m[2])); }
    if (start > end || start >= size) { res.writeHead(416, { "Content-Range": `bytes */${size}` }); return res.end(); }
    status = 206; h["Content-Range"] = `bytes ${start}-${end}/${size}`;
  }
  h["Content-Length"] = String(end - start + 1);
  res.writeHead(status, h);
  if (req.method === "HEAD") return res.end();
  await new Promise((resolve) => {
    const s = fs.createReadStream(file, { start, end });
    s.on("error", () => { res.destroy(); resolve(); });
    res.on("close", () => { s.destroy(); resolve(); });
    s.pipe(res);
  });
}

// ------------------------------------------------------------------ thumbnails (made by the converter, convert.sh)
/** Where a file's thumbnail is: <area>/.thumbs/<owner>/<file path>.jpg (hidden: lists skip names starting with "."). */
function thumbOf(area, owner, rel) {
  fileOf(area, owner, rel); // the same rules as the file itself: known area, owner and a clean path
  return inside(dirOf(area, ".thumbs", owner), `${rel}.jpg`);
}
function thumb(req, res, url) {
  const parts = url.pathname.split("/").slice(2).map((p) => { try { return decodeURIComponent(p); } catch { return "\0"; } });
  const [area, owner, ...rest] = parts;
  const rel = rest.join("/");
  if (!area || !owner || !rel || !sign.thumbOk(SECRET, `${area}/${owner}/${rel}`, url.searchParams.get("e"), url.searchParams.get("s"))) refuse(403, "forbidden", "this link is not valid or has expired");
  const file = thumbOf(area, owner, rel);
  let st; try { st = fs.lstatSync(file); } catch { refuse(404, "not_found", "no thumbnail yet"); }
  if (!st.isFile() || st.size > 2 * 1024 * 1024) refuse(404, "not_found", "no thumbnail yet");
  const body = fs.readFileSync(file);
  if (body[0] !== 0xff || body[1] !== 0xd8) refuse(404, "not_found", "no thumbnail yet"); // only a JPEG is ever sent
  res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(body.length), "Cache-Control": "private, max-age=86400", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "X-Content-Type-Options": "nosniff" });
  res.end(req.method === "HEAD" ? undefined : body);
}

// ------------------------------------------------------------------ the routes
async function handle(req, res) {
  const url = new URL(req.url, "http://store");
  const p = url.pathname;
  if (p === "/health" && req.method === "GET") return send(res, 200, { ok: true });
  if (p.startsWith("/play/") && (req.method === "GET" || req.method === "HEAD")) return play(req, res, url);
  if (p.startsWith("/thumb/") && (req.method === "GET" || req.method === "HEAD")) return thumb(req, res, url);
  if (req.method === "GET" && p === "/v1/info") {
    await signed(req, 0);
    const u = diskUse() || {};
    let uploading = 0; for (const x of uploads.values()) uploading += x.size - x.received;
    return send(res, 200, { ok: true, freeBytes: u.freeBytes ?? null, totalBytes: u.totalBytes ?? null, reserveBytes: disk.reserveBytes(), uploading, version: 1 });
  }
  if (req.method === "GET" && p === "/v1/list") { await signed(req, 0); return send(res, 200, list(String(url.searchParams.get("folder") || ""))); }
  if (req.method === "GET" && p === "/v1/convert") { await signed(req, 0); return send(res, 200, convertStatus(String(url.searchParams.get("folder") || ""))); }
  if (req.method === "POST" && p === "/v1/uploads") return send(res, 201, startUpload(jsonOf(await signed(req, JSON_MAX))));
  let m = p.match(/^\/v1\/uploads\/(med_[0-9a-f]{12})(\/finish|\/cancel)?$/);
  if (m && req.method === "PUT" && !m[2]) {
    const body = await signed(req, CHUNK_MAX);
    const offset = Number(url.searchParams.get("offset"));
    if (!Number.isInteger(offset) || offset < 0) refuse(400, "bad_request", "offset is required");
    return send(res, 200, appendPiece(uploadOf(m[1]), offset, body));
  }
  if (m && req.method === "POST" && m[2] === "/finish") { await signed(req, JSON_MAX); return send(res, 200, await finishUpload(uploadOf(m[1]))); }
  if (m && req.method === "POST" && m[2] === "/cancel") {
    await signed(req, JSON_MAX);
    const u = uploads.get(m[1]); if (u) { uploads.delete(u.id); fs.rm(u.tmp, { force: true }, () => {}); }
    return send(res, 200, { ok: true });
  }
  if (req.method === "POST" && p === "/v1/files/delete") {
    const b = jsonOf(await signed(req, JSON_MAX));
    // only uploads are deleted here: films in the library are the property's own copies, removed by hand
    const file = fileOf("uploads", String(b.pid || ""), String(b.file || ""));
    fs.rmSync(file, { force: true });
    return send(res, 200, { ok: true });
  }
  if (req.method === "GET" && p === "/v1/files/stat") {
    await signed(req, 0);
    const file = fileOf(String(url.searchParams.get("area") || ""), String(url.searchParams.get("owner") || ""), String(url.searchParams.get("file") || ""));
    let st; try { st = fs.lstatSync(file); } catch { return send(res, 200, { exists: false }); }
    if (!st.isFile()) return send(res, 200, { exists: false });
    return send(res, 200, { exists: true, size: st.size, sha256: url.searchParams.get("hash") === "1" ? await hashFile(file) : undefined });
  }
  refuse(404, "not_found", "no such address");
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (res.headersSent) return res.destroy();
    if (e instanceof Refused) return send(res, e.status, { error: e.code, message: e.message });
    console.error("[store]", e.message);
    send(res, 500, { error: "internal", message: "the media store hit a problem" });
  });
});
server.headersTimeout = 20000; server.requestTimeout = 120000; server.keepAliveTimeout = 5000; server.maxHeadersCount = 50;
setInterval(() => prune(), 60000).unref();
server.listen(PORT, HOST, () => console.log(`[store] media store on ${HOST}:${PORT}, files in ${ROOT}`));
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => server.close(() => process.exit(0)));
