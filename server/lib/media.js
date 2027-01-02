// Maiki Media: the property's own TV.
//
//   library    films, shows, adverts and pictures. Two sources: a folder on the property's server (scanned, the
//              files stay where they are) and uploads made in the portal (stored under the uploads folder).
//   channels   each has a playlist that loops all day, programmes fixed at set times (the guide), and advert
//              breaks every few minutes from the running campaigns. Every screen on a channel shows the same thing
//              at the same moment, like broadcast TV, because the day's running order is computed from the clock.
//   screens    a TV or monitor that opened /tv and was paired in the portal with a 6-digit code. It holds a long
//              random screen key (only its hash is stored); removing the screen kills the key at once.
//   playback   <video> and <img> cannot send a sign-in header, so files are fetched through short-lived signed links
//              (HMAC of the item and expiry, key derived from the master key). A link names one file and nothing else.
//
// No ffmpeg: lengths are read from the MP4 (mvhd) or WebM (Info/Duration) headers. Files a browser cannot play
// (MKV, AVI…) are listed as "needs converting to MP4" and never scheduled.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const db = require("../db/connection");
const tenant = require("./tenant");
const secrets = require("./secrets");
const filestore = require("./filestore");
const { id: newId } = require("./ids");

const DAY = 86400000, MIN = 60000;
const TZ_MS = 3 * 3600000; // East Africa Time, no daylight saving
const iso = (v) => (v == null ? null : v instanceof Date ? v.toISOString() : /Z$|[+-]\d\d:?\d\d$/.test(String(v)) ? String(v) : String(v).replace(" ", "T") + "Z");
const nowIso = () => new Date().toISOString();

// ------------------------------------------------------------------ files
const VIDEO = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo", ".ts": "video/mp2t", ".mpg": "video/mpeg", ".mpeg": "video/mpeg", ".wmv": "video/x-ms-wmv" };
const IMAGE = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
const PLAYABLE = new Set(["video/mp4", "video/webm", "image/jpeg", "image/png", "image/webp"]);
const FOLDER_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$/;

function mediaRoot() { return path.resolve(process.env.MAIKI_MEDIA_DIR || path.join(__dirname, "..", "media")); }
function validFolder(name) { return typeof name === "string" && FOLDER_RE.test(name) && !name.includes(".."); }
/** The property's media folder: <media root>/<folder name>. Never outside the media root. */
function propertyFolder(pid, folderName) {
  const name = validFolder(folderName) ? folderName : pid;
  const root = mediaRoot(), p = path.resolve(root, name);
  if (!p.startsWith(root + path.sep)) throw new Error("folder outside the media root");
  return p;
}
function inside(base, rel) {
  const p = path.resolve(base, rel);
  if (!p.startsWith(base + path.sep)) throw new Error("path outside its folder");
  return p;
}
/** Where an item's file is on disk. */
async function filePath(item) {
  if (item.source === "upload") return inside(path.resolve(filestore.root()), item.file_ref);
  const s = await settings(item.property_id);
  return inside(propertyFolder(item.property_id, s.folder), item.file_ref);
}

// lengths and types from the first bytes: lib/mediaprobe.js (shared with the media server, deploy/media-store.js)
const { durationOf, sniff } = require("./mediaprobe");

// ------------------------------------------------------------------ names -> titles
/** "Kenya Wild S01E03 The River.mp4" -> episode; "Nairobi Nights (2021).mp4" -> film; in an Adverts folder -> advert. */
function guess(relPath, mime) {
  const parts = relPath.split("/");
  const base = parts[parts.length - 1].replace(/\.[^.]+$/, "");
  const folders = parts.slice(0, -1).join("/").toLowerCase();
  const clean = (s) => s.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
  // release tags in downloaded names ("720p.NF.WEBRip.x264-GalaxyTV") end the title: everything from the first one is dropped
  const RELEASE = /^(\d{3,4}p|4k|uhd|hdr\d*|web[- ]?(rip|dl)?|blu[- ]?ray|br[- ]?rip|bdrip|dvdrip|hdtv|hdrip|remux|x26[45]|h ?26[45]|hevc|avc|10bit|nf|amzn|dsnp|hmax|atvp|aac\d?|dts|ddp?\d?|e?ac3|atmos|yts|yify|proper|repack|extended|\[.*)$/i;
  const untag = (s) => { const w = clean(s).split(" "), i = w.findIndex((x) => RELEASE.test(x.replace(/-.*$/, ""))); return (i < 0 ? w : w.slice(0, i)).join(" "); };
  const isAd = /(^|\/)(adverts?|ads|promos?|marketing|commercials?)(\/|$)/.test(folders);
  if (mime.startsWith("image/")) return { kind: isAd ? "advert" : "image", title: clean(base) };
  if (isAd) return { kind: "advert", title: clean(base) };
  const ep = base.match(/^(.*?)[\s._-]*[Ss](\d{1,2})[\s._-]*[Ee](\d{1,3})(.*)$/);
  if (ep) {
    const series = clean(ep[1]) || clean(parts[parts.length - 2] || "Series");
    const rest = untag(ep[4].replace(/^[\s._-]+/, ""));
    return { kind: "episode", series, season: Number(ep[2]), episode: Number(ep[3]), title: rest || `${series} S${ep[2].padStart(2, "0")}E${ep[3].padStart(2, "0")}` };
  }
  const film = base.match(/^(.*?)[\s._-]*[([]?((?:19|20)\d\d)[)\]]?(?:[\s._-].*)?$/);
  if (film && film[1]) return { kind: "film", title: clean(film[1]), year: Number(film[2]) };
  if (/(^|\/)(films?|movies?)(\/|$)/.test(folders)) return { kind: "film", title: untag(base) || clean(base) };
  return { kind: "video", title: untag(base) || clean(base) };
}

// ------------------------------------------------------------------ settings
const DEFAULTS = { folder: "", ad_every_min: 15, ads_per_break: 2, welcome_title: "", welcome_text: "", wifi_on_tv: 1, last_scan_at: null, last_scan_note: "" };
async function settings(pid) {
  const r = await db.get("SELECT * FROM media_settings WHERE property_id = ?", [pid]);
  return r ? { ...r, last_scan_at: iso(r.last_scan_at) } : { property_id: pid, ...DEFAULTS };
}
async function ensureSettings(pid) {
  const r = await db.get("SELECT property_id FROM media_settings WHERE property_id = ?", [pid]);
  if (!r) await db.run("INSERT INTO media_settings (property_id, updated_at) VALUES (?, ?)", [pid, nowIso()]);
}

// ------------------------------------------------------------------ folder scan
const MAX_FILES = 5000;
function walk(dir, base, out, depth = 0) {
  if (depth > 5 || out.length >= MAX_FILES) return;
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.name.startsWith(".") || e.isSymbolicLink()) continue; // links could point anywhere: never followed
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out, depth + 1);
    else if (e.isFile()) {
      const ext = path.extname(e.name).toLowerCase();
      const mime = VIDEO[ext] || IMAGE[ext];
      if (mime) out.push({ rel: path.relative(base, full).split(path.sep).join("/"), full, mime });
      if (out.length >= MAX_FILES) return;
    }
  }
}
/** Bring the library in line with the folder: new files added, changed sizes refreshed, vanished files marked missing. */
async function scan(pid, actor = null) {
  await ensureSettings(pid);
  const s = await settings(pid);
  const MS = require("./mediastore");
  const store = await MS.target(pid); // the property's media server, if it has one (throws when it cannot be reached)
  const where = store ? "store" : "local";
  let dir, exists, files = [], held = 0;
  if (store) {
    // the folder of the same name in the media server's library; the server reads sizes and lengths there
    const folder = validFolder(s.folder) ? s.folder : pid;
    let got;
    try { got = await MS.list(store, folder); } catch (e) { await MS.noteDown(pid, e); throw e; }
    dir = `media server ${store.url.host}: library/${folder}`;
    exists = !!(got && got.exists);
    held = Number(got && got.waitingForCheck) || 0; // the converter has not checked these yet: not listed until it has
    for (const f of (got && Array.isArray(got.files) ? got.files : []).slice(0, MAX_FILES)) {
      // a path inside the folder: no step may be "." or ".." (a name with two dots in it, "Film.2026..mp4", is fine)
      if (!f || typeof f.rel !== "string" || f.rel.startsWith("/") || f.rel.split(/[\\/]/).some((p) => !p || p === "." || p === "..")) continue;
      const ext = path.extname(f.rel).toLowerCase(), mime = VIDEO[ext] || IMAGE[ext];
      if (!mime) continue;
      const d = Number(f.duration);
      files.push({ rel: f.rel, mime, size: Math.max(0, Number(f.size) || 0), duration: Number.isFinite(d) && d > 0 ? d : null });
    }
  } else {
    dir = propertyFolder(pid, s.folder);
    exists = fs.existsSync(dir);
    if (exists) walk(dir, dir, files);
  }
  const lengthOf = (f) => (!f.mime.startsWith("video/") ? null : store ? f.duration : durationOf(f.full, f.mime));
  const known = new Map((await db.all("SELECT * FROM media_items WHERE property_id = ? AND source = 'folder'", [pid])).map((r) => [r.file_ref, r]));
  let added = 0, changed = 0, missing = 0, cannotPlay = 0;
  const seen = new Set();
  for (const f of files) {
    if (f.rel.length > 400) continue;
    seen.add(f.rel);
    let size = f.size || 0;
    if (!store) { try { size = fs.statSync(f.full).size; } catch { continue; } }
    const playable = PLAYABLE.has(f.mime) ? 1 : 0;
    if (!playable) cannotPlay++;
    const old = known.get(f.rel);
    if (!old) {
      const g = guess(f.rel, f.mime);
      const dur = lengthOf(f);
      await db.run(`INSERT INTO media_items (id, property_id, source, kind, title, series, season, episode, year, file_ref, mime, size_bytes, duration_s, playable, added_at, added_by, stored_on)
        VALUES (?, ?, 'folder', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [newId("med"), pid, g.kind, g.title.slice(0, 120) || "Untitled", (g.series || "").slice(0, 120), g.season ?? null, g.episode ?? null, g.year ?? null, f.rel, f.mime, size, dur != null ? Math.round(dur * 10) / 10 : null, playable, nowIso(), actor, where]);
      added++;
    } else if (Number(old.size_bytes) !== size || old.missing || (old.stored_on || "local") !== where) {
      const dur = lengthOf(f);
      await db.run("UPDATE media_items SET size_bytes = ?, missing = 0, stored_on = ?, duration_s = COALESCE(?, duration_s), updated_at = ? WHERE id = ?",
        [size, where, dur != null ? Math.round(dur * 10) / 10 : null, nowIso(), old.id]);
      changed++;
    }
  }
  for (const [rel, r] of known) if (!seen.has(rel) && !r.missing) { await db.run("UPDATE media_items SET missing = 1, updated_at = ? WHERE id = ?", [nowIso(), r.id]); missing++; }
  const note = !exists ? `Folder not found (${store ? dir : path.basename(dir)})` : `${files.length} file(s): ${added} new, ${changed} changed, ${missing} gone${cannotPlay ? `, ${cannotPlay} need converting to MP4` : ""}${held ? `, ${held} waiting for their safety check` : ""}`;
  await db.run("UPDATE media_settings SET last_scan_at = ?, last_scan_note = ? WHERE property_id = ?", [nowIso(), note, pid]);
  return { folder: dir, exists, files: files.length, added, changed, missing, cannotPlay, waitingForCheck: held, note };
}

// ------------------------------------------------------------------ uploads (in chunks, straight to disk)
// A film can be gigabytes, and every request must arrive within the server's time limit (slow-loris defence), so the
// portal sends files in chunks of up to 8 MB: start -> chunk, chunk… (each at its offset, up to 3 on the way at once) -> finish. Nothing is
// held in memory; the SHA-256 is computed as the bytes arrive and the type is read from the first bytes, not the name.
// A property with a media server (lib/mediastore.js): each chunk is checked here the same way and passed straight on to
// it, so nothing is staged on the app server's disk; at the end the server's own SHA-256 must match the one made here.
const EXT_OF = { "video/mp4": "mp4", "video/webm": "webm", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const CHUNK_MAX = 8 * 1024 * 1024;
const UPLOAD_IDLE_MS = 30 * MIN;
const uploads = new Map(); // upload id -> session
function maxUploadBytes() { return Number(process.env.MAIKI_MEDIA_MAX_MB || 2048) * 1024 * 1024; }
// Each property's space for uploaded videos and pictures (files found by scanning the media folder don't count).
function quotaBytes() { return (Number(process.env.MAIKI_PROPERTY_MEDIA_GB) > 0 ? Number(process.env.MAIKI_PROPERTY_MEDIA_GB) : 100) * 1024 ** 3; }
/** Bytes promised to uploads of this property still under way. */
function pendingBytes(pid) { pruneUploads(); let n = 0; for (const u of uploads.values()) if (u.pid === pid) n += u.size; return n; }
function pruneUploads(now = Date.now()) {
  for (const [k, u] of uploads) if (u.touched + UPLOAD_IDLE_MS < now && !u.writing && !u.claimed.size) { uploads.delete(k); u.gone = true; if (u.tmp) fs.rm(u.tmp, { force: true }, () => {}); } // the media server drops its own
}
const tmpDirOf = () => path.join(path.resolve(filestore.root()), "media", "tmp");
/** Half-finished upload files no upload is using (left by a restart or a crash) are deleted after 2 minutes. Returns how many. */
function sweepTmp(now = Date.now()) {
  const live = new Set([...uploads.values()].filter((u) => u.tmp).map((u) => path.resolve(u.tmp)));
  let n = 0, names = [];
  try { names = fs.readdirSync(tmpDirOf()); } catch { return 0; }
  for (const name of names) {
    if (!name.endsWith(".part")) continue;
    const f = path.resolve(tmpDirOf(), name);
    if (live.has(f)) continue;
    try { if (fs.statSync(f).mtimeMs < now - 2 * MIN) { fs.rmSync(f, { force: true }); n++; } } catch { /* gone already */ }
  }
  if (n) console.log(`[media] removed ${n} unfinished upload file(s)`);
  return n;
}
/** Open an upload. Returns its id (also the future media id) or throws { code }. store: the property's media server. */
async function startUpload({ pid, userId, name, kind, size, store = null }) {
  pruneUploads();
  if (!Number.isInteger(size) || size <= 0) throw Object.assign(new Error("empty"), { code: "empty" });
  if (size > maxUploadBytes()) throw Object.assign(new Error("too_large"), { code: "too_large" });
  if ([...uploads.values()].filter((u) => u.userId === userId).length >= 3) throw Object.assign(new Error("busy"), { code: "busy" });
  const id = newId("med");
  if (store) {
    await require("./mediastore").startUpload(store, pid, id, size); // the media server checks its own free space
    uploads.set(id, { id, pid, userId, name, kind, size, received: 0, hash: crypto.createHash("sha256"), head: Buffer.alloc(0), mime: null, tmp: null, store, touched: Date.now(), pieces: new Map(), claimed: new Set(), writing: false, gone: false });
    return { id, chunkBytes: CHUNK_MAX };
  }
  const tmpDir = tmpDirOf();
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
  require("./diskguard").ensureRoom(tmpDir, size); // the whole file must fit and still leave the reserve free
  const tmp = path.join(tmpDir, `${id}.${crypto.randomBytes(4).toString("hex")}.part`);
  fs.writeFileSync(tmp, Buffer.alloc(0), { flag: "wx", mode: 0o600 });
  uploads.set(id, { id, pid, userId, name, kind, size, received: 0, hash: crypto.createHash("sha256"), head: Buffer.alloc(0), mime: null, tmp, touched: Date.now(), pieces: new Map(), claimed: new Set(), writing: false, gone: false });
  return { id, chunkBytes: CHUNK_MAX };
}
function uploadOf(id, pid, userId) {
  pruneUploads();
  const u = uploads.get(String(id));
  if (!u || u.pid !== pid || u.userId !== userId) throw Object.assign(new Error("gone"), { code: "gone" });
  return u;
}
// Several pieces can be on the way at once: the portal sends 3 together, so a slow or distant link is kept busy while
// the piece before is still being written. Each piece is read whole (at most 8 MB), held in memory until the pieces before
// it are in, then checked, hashed and written strictly in order, so the type check on the first bytes and the SHA-256
// work exactly as with one piece at a time. A piece may come at most WINDOW pieces ahead of the next one expected (and
// only at a whole number of pieces); if the gap before it is not filled within 2 minutes (MAIKI_MEDIA_PIECE_WAIT_MS) it is dropped (send it again).
const WINDOW = 4;
const pieceWaitMs = () => Number(process.env.MAIKI_MEDIA_PIECE_WAIT_MS) > 0 ? Number(process.env.MAIKI_MEDIA_PIECE_WAIT_MS) : 2 * MIN;
const HELD_MAX = 192 * 1024 * 1024; // early pieces held in memory, all uploads together
let heldBytes = 0;
const err = (code, extra) => Object.assign(new Error(code), { code }, extra);
/** Read one piece (the request body), at most 8 MB and never past the announced size. */
function readPiece(req, u, offset) {
  return new Promise((resolve, reject) => {
    const parts = []; let got = 0, failed = false;
    const fail = (e) => { if (failed) return; failed = true; req.resume(); reject(e); };
    req.on("data", (chunk) => {
      if (failed) return;
      got += chunk.length;
      if (got > CHUNK_MAX || offset + got > u.size) return fail(err("too_large"));
      parts.push(chunk);
    });
    req.on("aborted", () => fail(err("aborted")));
    req.on("error", () => fail(err("aborted")));
    req.on("end", () => { if (!failed) resolve(Buffer.concat(parts)); });
  });
}
/** The upload cannot go on: forget it, free its half file and turn away the pieces still waiting. */
function dropUpload(u, e) {
  u.gone = true;
  uploads.delete(u.id);
  if (u.store) require("./mediastore").cancelUpload(u.store, u.id).catch(() => {});
  else if (u.tmp) fs.rm(u.tmp, { force: true }, () => {});
  for (const [at, p] of u.pieces) { u.pieces.delete(at); clearTimeout(p.timer); heldBytes -= p.buf.length; p.reject(e || err("gone")); }
  u.claimed.clear();
}
/** Check and write the next piece (it starts at u.received). Throws; e.fatal means the upload must start again. */
async function writePiece(u, buf) {
  if (u.received === 0) {
    u.mime = sniff(buf.subarray(0, 64));
    if (!u.mime || !EXT_OF[u.mime]) throw err("unsupported_type", { fatal: true });
  }
  if (!buf.length) return;
  if (u.store) {
    const MS = require("./mediastore");
    try { await MS.appendPiece(u.store, u.id, u.received, buf); } catch (e) {
      // the server lost the upload (a restart), or holds bytes this side never confirmed (an answer lost on the way):
      // the checksum made here can no longer match, so the upload starts again
      if (e.code === "gone" || e.code === "offset") throw err("gone", { fatal: true });
      if (e.code === "media_server_unreachable") MS.noteDown(u.pid, e).catch(() => {});
      throw e;
    }
  } else {
    // a failed write may leave part of the piece on disk, so the file no longer matches what was counted
    try { await fs.promises.appendFile(u.tmp, buf); } catch (e) { throw err(e && e.code === "ENOSPC" ? "disk_full" : "gone", { fatal: true }); }
  }
  u.hash.update(buf); u.received += buf.length; u.touched = Date.now();
}
/** Write every piece that is next in line, one after another. */
async function drain(u) {
  if (u.writing) return;
  u.writing = true;
  try {
    for (let p = u.pieces.get(u.received); p && !u.gone; p = u.pieces.get(u.received)) {
      const at = u.received;
      u.pieces.delete(at); clearTimeout(p.timer); heldBytes -= p.buf.length;
      try { await writePiece(u, p.buf); u.claimed.delete(at); p.resolve(u.received); }
      catch (e) { u.claimed.delete(at); p.reject(e); if (e.fatal) dropUpload(u, err("gone")); }
    }
  } finally { u.writing = false; }
}
/** Add one piece (the request body) at `offset`. Resolves to the bytes written so far once this piece is written. */
async function appendChunk(req, u, offset) {
  const ahead = offset - u.received;
  if (!Number.isInteger(offset) || ahead < 0 || ahead >= WINDOW * CHUNK_MAX || (ahead > 0 && offset % CHUNK_MAX) || offset > u.size || u.claimed.has(offset)) {
    throw err("offset", { expected: u.received });
  }
  if (!u.store) require("./diskguard").ensureRoom(path.dirname(u.tmp), u.size - u.received); // space can run short while a long upload goes on
  if (ahead > 0 && heldBytes + CHUNK_MAX > HELD_MAX) throw err("busy");
  u.claimed.add(offset);
  let buf;
  try { buf = await readPiece(req, u, offset); } catch (e) { u.claimed.delete(offset); throw e; }
  if (u.gone) throw err("gone");
  u.touched = Date.now();
  return new Promise((resolve, reject) => {
    const p = { buf, resolve, reject, timer: null };
    p.timer = setTimeout(() => {
      if (u.pieces.get(offset) !== p) return;
      u.pieces.delete(offset); u.claimed.delete(offset); heldBytes -= buf.length; reject(err("aborted"));
    }, pieceWaitMs());
    if (p.timer.unref) p.timer.unref();
    heldBytes += buf.length;
    u.pieces.set(offset, p);
    drain(u);
  });
}
/** All bytes are in: move the file into place. Returns { ref, mime, size, sha256, duration, storedOn }. */
async function finishUpload(u) {
  if (u.writing || u.pieces.size || u.claimed.size) throw err("busy");
  if (u.received !== u.size) throw Object.assign(new Error("incomplete"), { code: "incomplete", expected: u.received });
  uploads.delete(u.id);
  const ref = `media/${u.id.slice(4, 6)}/${u.id}.${EXT_OF[u.mime]}`;
  if (u.store) {
    const MS = require("./mediastore");
    const sha256 = u.hash.digest("hex");
    const got = await MS.finishUpload(u.store, u.id);
    // what the media server wrote must be exactly what arrived here
    if (!got || got.sha256 !== sha256 || Number(got.size) !== u.size || got.file !== `${u.id}.${EXT_OF[u.mime]}`) {
      MS.deleteFile(u.store, u.pid, `${u.id}.${EXT_OF[u.mime]}`).catch(() => {});
      throw Object.assign(new Error("mismatch"), { code: "store_mismatch" });
    }
    const d = Number(got.duration);
    return { ref, mime: u.mime, size: u.size, sha256, duration: Number.isFinite(d) && d > 0 ? d : null, storedOn: "store" };
  }
  const dest = inside(path.resolve(filestore.root()), ref);
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  fs.renameSync(u.tmp, dest);
  return { ref, mime: u.mime, size: u.size, sha256: u.hash.digest("hex"), duration: u.mime.startsWith("video/") ? durationOf(dest, u.mime) : null, storedOn: "local" };
}
function cancelUpload(u) { dropUpload(u, err("gone")); }

// ------------------------------------------------------------------ signed links
const linkKey = () => secrets.derive("media-link");
const sigOf = (id, exp) => crypto.createHmac("sha256", linkKey()).update(`${id}.${exp}`).digest("base64url").slice(0, 32);
/** A link that plays one item until (at least) ttl from now. Rounded to the hour so the same link is reused and cached. */
function signedUrl(itemId, ttlMs = DAY) {
  const exp = Math.ceil((Date.now() + ttlMs) / 3600000) * 3600000;
  return `/v1/media/file/${itemId}?e=${exp}&s=${sigOf(itemId, exp)}`;
}
function checkSignature(itemId, e, s) {
  const exp = Number(e);
  if (!Number.isFinite(exp) || exp < Date.now() || exp > Date.now() + 3 * DAY || typeof s !== "string" || s.length !== 32) return false;
  const want = Buffer.from(sigOf(itemId, exp)), got = Buffer.from(s);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** A film's thumbnail link (the still its media server makes once), for videos kept on a media server. Signed apart from
 *  play links ("thumb:" + id), so a thumbnail link never plays the film. null where there is none to ask for. */
function thumbUrl(it, ttlMs = DAY) {
  if (!it || it.stored_on !== "store" || !String(it.mime || "").startsWith("video/") || !Number(it.playable) || Number(it.missing)) return null;
  const exp = Math.ceil((Date.now() + ttlMs) / 3600000) * 3600000;
  return `/v1/media/thumb/${it.id}?e=${exp}&s=${sigOf(`thumb:${it.id}`, exp)}`;
}
const checkThumbSignature = (itemId, e, s) => checkSignature(`thumb:${itemId}`, e, s);

// ------------------------------------------------------------------ the running order of a day
const localDay = (ms) => new Date(ms + TZ_MS).toISOString().slice(0, 10);
const dayStart = (ymd) => Date.parse(ymd + "T00:00:00Z") - TZ_MS;
const isImage = (it) => String(it.mime).startsWith("image/");
const lengthMs = (it, secs, channel) => {
  if (isImage(it)) return (secs || channel.image_secs || 10) * 1000;
  const d = Number(it.duration_s);
  return Number.isFinite(d) && d > 0 ? Math.round(d * 1000) : 0;
};
const isSchedulable = (it) => it && !it.removed_at && !it.missing && Number(it.playable) === 1;

/** Everything the schedule needs for one property, read once. */
async function context(pid) {
  const [s, channels, items, playlist, slots, campaigns] = await Promise.all([
    settings(pid),
    db.all("SELECT * FROM tv_channels WHERE property_id = ? AND removed_at IS NULL ORDER BY number", [pid]),
    db.all("SELECT * FROM media_items WHERE property_id = ? AND removed_at IS NULL", [pid]),
    db.all("SELECT * FROM tv_channel_items WHERE property_id = ? ORDER BY channel_id, position", [pid]),
    db.all("SELECT * FROM tv_slots WHERE property_id = ? AND removed_at IS NULL ORDER BY start_min, created_at, id", [pid]),
    db.all("SELECT * FROM ad_campaigns WHERE property_id = ? AND removed_at IS NULL AND active = 1 ORDER BY created_at", [pid]),
  ]);
  return { pid, settings: s, channels, items: new Map(items.map((i) => [i.id, i])), playlist, slots, campaigns };
}
/** What guests may see: with "Guests can see films and series" off, the same context with every film and episode left
 *  out, so the channels skip them (a channel of only films goes quiet), and the On demand list and Watch tab are empty.
 *  Nothing is removed: staff views use context() itself. Used by everything a guest or a paired TV asks for. */
const guestsMaySeeFilms = (s) => s.guest_films === undefined || s.guest_films === null || !!Number(s.guest_films);
const isFilm = (it) => it.kind === "film" || it.kind === "episode";
async function guestContext(pid) {
  const ctx = await context(pid);
  if (guestsMaySeeFilms(ctx.settings)) return ctx;
  return { ...ctx, items: new Map([...ctx.items].filter(([, it]) => !isFilm(it))) };
}
const parseIds = (t) => { try { const v = JSON.parse(t || "[]"); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
/** Campaigns running on this channel on this day, each repeated by its weight. */
function adPool(ctx, channel, ymd) {
  const pool = [];
  for (const c of ctx.campaigns) {
    if (c.starts_on > ymd || (c.ends_on && c.ends_on < ymd)) continue;
    const ch = parseIds(c.channel_ids);
    if (ch.length && !ch.includes(channel.id)) continue;
    const it = ctx.items.get(c.media_id);
    if (!isSchedulable(it) || !lengthMs(it, null, channel)) continue;
    for (let w = 0; w < Math.max(1, Math.min(10, Number(c.weight) || 1)); w++) pool.push(c);
  }
  return pool;
}
const entryOf = (it, start, end, kind, extra = {}) => ({
  start, end, mediaId: it.id, title: it.kind === "episode" && it.series ? `${it.series}: ${it.title}` : it.title, kind, itemKind: it.kind,
  image: isImage(it), rating: it.rating, ...extra,
});
/** The running order of one channel for one local day: fixed programmes, the looping playlist around them, advert breaks. */
function buildDay(ctx, channel, ymd) {
  const start = dayStart(ymd), end = start + DAY;
  const weekday = String(((new Date(start + TZ_MS).getUTCDay() + 6) % 7) + 1); // 1 = Monday … 7 = Sunday
  // fixed programmes today, in order, never overlapping
  const fixed = [];
  for (const s of ctx.slots) {
    if (s.channel_id !== channel.id || !String(s.days).includes(weekday)) continue;
    if ((s.from_date && s.from_date > ymd) || (s.to_date && s.to_date < ymd)) continue;
    const it = ctx.items.get(s.media_id), len = it && isSchedulable(it) ? lengthMs(it, null, channel) : 0;
    if (!len) continue;
    const t = start + s.start_min * MIN;
    if (fixed.length && t < fixed[fixed.length - 1].end) continue;
    fixed.push(entryOf(it, t, Math.min(t + len, end + 6 * 3600000), "programme", { fixed: true, slotId: s.id }));
  }
  const loop = ctx.playlist.filter((p) => p.channel_id === channel.id)
    .map((p) => ({ it: ctx.items.get(p.media_id), secs: p.secs })).filter((p) => isSchedulable(p.it) && lengthMs(p.it, p.secs, channel) > 0);
  const pool = channel.ads ? adPool(ctx, channel, ymd) : [];
  const every = Math.max(5, Number(ctx.settings.ad_every_min) || 15) * MIN, per = Math.max(1, Number(ctx.settings.ads_per_break) || 2);
  const out = [];
  let t = start, idx = Math.floor(start / DAY) % Math.max(1, loop.length), lastBreak = start, breakNo = Math.floor(start / DAY) * 7;
  const gaps = [];
  for (const f of fixed) { if (f.start > t) gaps.push([t, f.start]); t = Math.max(t, f.end); }
  if (t < end) gaps.push([t, end]);
  // a safety stop only: a day of the shortest pictures (3 s) is 28 800 entries plus advert breaks, so this must sit above that
  let i = 0;
  for (const [g0, g1] of gaps) {
    t = g0;
    while (loop.length && t < g1 && i++ < 40000) {
      const p = loop[idx++ % loop.length];
      const len = lengthMs(p.it, p.secs, channel);
      out.push(entryOf(p.it, t, Math.min(t + len, g1), "programme"));
      t += len;
      if (pool.length && t < g1 && t - lastBreak >= every) {
        for (let k = 0; k < per && t < g1; k++) {
          const c = pool[(breakNo * per + k) % pool.length];
          const it = ctx.items.get(c.media_id), len2 = lengthMs(it, null, channel);
          out.push(entryOf(it, t, Math.min(t + len2, g1), "ad", { campaignId: c.id }));
          t += len2;
        }
        breakNo++; lastBreak = t;
      }
    }
  }
  return [...out, ...fixed].sort((a, b) => a.start - b.start);
}
/** Entries of a channel overlapping [from, to). */
function scheduleFor(ctx, channel, from, to) {
  const days = [];
  for (let d = dayStart(localDay(from)) - DAY; d < to; d += DAY) days.push(localDay(d + 3600000));
  const all = [];
  for (const ymd of [...new Set(days)]) for (const e of buildDay(ctx, channel, ymd)) if (e.end > from && e.start < to) all.push(e);
  // a fixed programme that runs past midnight wins over the next day's loop
  all.sort((a, b) => a.start - b.start);
  const out = [];
  for (const e of all) { const prev = out[out.length - 1]; if (prev && e.start < prev.end) { if (e.fixed && !prev.fixed) { prev.end = e.start; if (prev.end <= prev.start) out.pop(); } else continue; } out.push(e); }
  return out;
}
function onNow(ctx, channel, at = Date.now()) {
  const list = scheduleFor(ctx, channel, at - 6 * 3600000, at + 6 * 3600000);
  const i = list.findIndex((e) => e.start <= at && e.end > at);
  return { now: i >= 0 ? list[i] : null, next: list.slice(i >= 0 ? i + 1 : 0).find((e) => e.start >= at && e.kind !== "ad") || null };
}

// ------------------------------------------------------------------ programmes at set times: clashes
// A programme takes a window of minutes in the week on each day it plays. Two windows on the same channel that meet
// (on dates both are on) clash: the running order keeps the one that starts first and drops the other, so a clash
// is refused when it is added, and one that appears later (an item got longer) is shown in the guide.
const WEEK_MIN = 7 * 1440;
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const clock = (min) => { const m = ((min % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
const daysText = (days) => { const d = [...String(days)].sort(); return d.length === 7 ? "every day" : d.join("") === "67" ? "weekends" : d.join("") === "12345" ? "weekdays" : d.map((x) => DAY_NAMES[Number(x) - 1]).join(", "); };
/** [start, end) in minutes of the week, one per day the programme plays. */
function slotWindows(slot, item, channel) {
  const len = Math.max(1, Math.ceil(lengthMs(item, null, channel) / MIN));
  return [...String(slot.days)].map((d) => { const s = (Number(d) - 1) * 1440 + Number(slot.start_min); return [s, s + len]; });
}
const datesMeet = (a, b) => (!a.from_date || !b.to_date || a.from_date <= b.to_date) && (!b.from_date || !a.to_date || b.from_date <= a.to_date);
/** How two programmes meet: null, or which one starts first where they do (Sunday night runs into Monday morning). */
function meeting(wa, wb) {
  for (const [a0, a1] of wa) for (const [b0, b1] of wb) for (const k of [-WEEK_MIN, 0, WEEK_MIN]) if (a0 < b1 + k && b0 + k < a1) return { aFirst: a0 <= b0 + k };
  return null;
}
/** The programme on this channel that `cand` would run into, or null. cand: { id?, days, start_min, from_date, to_date } with its item. */
function slotClash(ctx, channel, cand, candItem) {
  const wc = slotWindows(cand, candItem, channel);
  for (const s of ctx.slots) {
    if (s.channel_id !== channel.id || s.id === cand.id || s.removed_at) continue;
    const it = ctx.items.get(s.media_id);
    if (!isSchedulable(it) || !lengthMs(it, null, channel) || !datesMeet(s, cand)) continue;
    if (meeting(slotWindows(s, it, channel), wc)) return { slot: s, item: it };
  }
  return null;
}
/** For the guide: the programme that keeps this one off the air (it starts first where they meet), or null. */
function slotShadowedBy(ctx, channel, slot) {
  const mine = ctx.items.get(slot.media_id);
  if (!isSchedulable(mine) || !lengthMs(mine, null, channel)) return null;
  const wm = slotWindows(slot, mine, channel);
  const order = ctx.slots.filter((s) => s.channel_id === channel.id);
  for (const s of order) {
    if (s.id === slot.id) continue;
    const it = ctx.items.get(s.media_id);
    if (!isSchedulable(it) || !lengthMs(it, null, channel) || !datesMeet(s, slot)) continue;
    const m = meeting(slotWindows(s, it, channel), wm);
    // a tie (the same start) goes to the one listed first, as the running order does
    if (m && (m.aFirst && (s.start_min !== slot.start_min || order.indexOf(s) < order.indexOf(slot)))) return { slot: s, item: it };
  }
  return null;
}
const slotSpan = (slot, item, channel) => `${clock(slot.start_min)}–${clock(Number(slot.start_min) + Math.ceil(lengthMs(item, null, channel) / MIN))}`;

// ------------------------------------------------------------------ films on demand (room TVs)
const RATING_ORDER = ["all", "pg", "16", "18"];
/** Films and episodes a room TV may offer on demand: switched on, playable, up to the property's age rating. */
function onDemandList(ctx, screen) {
  if (!screen || screen.place !== "room" || !Number(ctx.settings.on_demand)) return [];
  return titlesOnDemand(ctx);
}
/** Films and episodes marked "On demand" that play, within the property's on-demand age limit: films first, then series
 *  by name, season and episode. The room TVs' on-demand list and "Movies & series" (phones and laptops) both use it. */
function titlesOnDemand(ctx) {
  const top = RATING_ORDER.indexOf(ctx.settings.on_demand_rating || "16");
  return [...ctx.items.values()]
    .filter((it) => (it.kind === "film" || it.kind === "episode") && Number(it.on_demand ?? 1) && isSchedulable(it) && Number(it.duration_s) > 0 && RATING_ORDER.indexOf(it.rating) <= top)
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "film" ? -1 : 1) || String(a.series || a.title).localeCompare(String(b.series || b.title)) || (Number(a.season) || 0) - (Number(b.season) || 0) || (Number(a.episode) || 0) - (Number(b.episode) || 0));
}

// ------------------------------------------------------------------ screens: pairing and keys
const pairs = new Map(); // pairId -> { code, secretHash, exp, ip, token, screenId }
const PAIR_MS = 10 * MIN;
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
function prunePairs(now = Date.now()) { for (const [k, v] of pairs) if (v.exp <= now) pairs.delete(k); }
/** A TV asks to be paired: a 6-digit code to show, and a secret only it knows to collect its key later. */
function startPairing(ip) {
  prunePairs();
  if (pairs.size >= 500) return null;
  if ([...pairs.values()].filter((p) => p.ip === ip).length >= 5) return null;
  let code;
  do code = String(crypto.randomInt(0, 1000000)).padStart(6, "0"); while ([...pairs.values()].some((p) => p.code === code));
  const pairId = crypto.randomBytes(12).toString("base64url"), secret = crypto.randomBytes(24).toString("base64url");
  pairs.set(pairId, { code, secretHash: sha(secret), exp: Date.now() + PAIR_MS, ip, token: null, screenId: null });
  return { pairId, secret, code, expiresInSec: PAIR_MS / 1000 };
}
function pollPairing(pairId, secret) {
  prunePairs();
  const p = pairs.get(String(pairId || ""));
  if (!p) return { status: "expired" };
  const a = Buffer.from(p.secretHash), b = Buffer.from(sha(secret || ""));
  if (!crypto.timingSafeEqual(a, b)) return { status: "expired" };
  if (!p.token) return { status: "waiting", code: p.code };
  pairs.delete(pairId); // the key is handed over once
  return { status: "paired", token: p.token, screenId: p.screenId };
}
function findPairing(code) {
  prunePairs();
  for (const [pairId, p] of pairs) if (p.code === code && !p.token && !p.claimed) return { pairId, p };
  return null;
}
function newScreenKey() { const token = "scr_" + crypto.randomBytes(32).toString("base64url"); return { token, hash: sha(token) }; }
/** The screen this key belongs to (any property), or null. */
async function screenByKey(token) {
  if (typeof token !== "string" || !/^scr_[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  return tenant.system(() => db.get("SELECT * FROM tv_screens WHERE token_hash = ? AND removed_at IS NULL", [sha(token)]));
}

// ------------------------------------------------------------------ what a screen should show
function messagesFor(rows, screen, now = Date.now()) {
  return rows.filter((m) => {
    if (m.removed_at || Date.parse(iso(m.starts_at)) > now || Date.parse(iso(m.ends_at)) <= now) return false;
    const places = parseIds(m.places), ids = parseIds(m.screen_ids);
    if (!places.length && !ids.length) return true;
    return places.includes(screen.place) || ids.includes(screen.id);
  });
}
/** The channels a screen may show: room TVs let the guest switch between all TV channels (unless locked). */
function channelsFor(ctx, screen) {
  const own = ctx.channels.find((c) => c.id === screen.channel_id) || null;
  if (screen.place === "room" && Number(screen.guest_can_switch)) {
    const tv = ctx.channels.filter((c) => c.kind === "tv");
    return own && !tv.includes(own) ? [own, ...tv] : tv;
  }
  return own ? [own] : ctx.channels.slice(0, 1);
}

/** Room TV health feeds the room's device list (Rooms board): online while the player checks in. */
async function markRoomTv(roomId, online, detail) {
  if (!roomId) return;
  const r = await db.run("UPDATE room_devices SET status = ?, detail = ?, updated_at = ? WHERE room_id = ? AND kind = 'tv'", [online ? "online" : "offline", detail.slice(0, 120), nowIso(), roomId]);
  if (!r || !r.changes) {
    try { await db.run("INSERT INTO room_devices (id, room_id, kind, label, status, detail, updated_at) VALUES (?, ?, 'tv', 'Smart TV', ?, ?, ?)", [newId("dev"), roomId, online ? "online" : "offline", detail.slice(0, 120), nowIso()]); } catch { /* raced */ }
  }
}

/** Every minute: room TVs that stopped checking in go offline on the Rooms board; old advert plays are dropped. */
let lastTmpSweep = 0;
async function tick() {
  if (Date.now() - lastTmpSweep > 10 * MIN) { lastTmpSweep = Date.now(); sweepTmp(); }
  return tenant.system(async () => {
    const stale = new Date(Date.now() - 3 * MIN).toISOString();
    const rows = await db.all("SELECT s.id, s.room_id FROM tv_screens s JOIN room_devices d ON d.room_id = s.room_id AND d.kind = 'tv' WHERE s.removed_at IS NULL AND s.room_id IS NOT NULL AND d.status = 'online' AND (s.last_seen_at IS NULL OR s.last_seen_at < ?)", [stale]);
    for (const r of rows) await markRoomTv(r.room_id, false, "Maiki TV not responding");
    await db.run("DELETE FROM ad_plays WHERE at < ?", [new Date(Date.now() - 180 * DAY).toISOString()]);
  });
}

// ------------------------------------------------------------------ demo
const DEMO_CHANNELS = [
  [1, "Maiki Welcome", "tv", "Welcome films, the property's facilities and offers."],
  [2, "Movies & Shows", "tv", "Films and series from the property's library."],
  [3, "Lobby screens", "signage", "Pictures and short videos for the lobby and restaurant monitors."],
];
/** Demo set-up for a property with no channels yet: settings, three channels, a scan of the media folder, and if the
 *  folder holds demo files, playlists and two advert campaigns. Safe to run every start. */
async function seedIfEmpty(pid) {
  return tenant.system(async () => {
    await ensureSettings(pid);
    if (await db.get("SELECT id FROM tv_channels WHERE property_id = ? LIMIT 1", [pid])) return false;
    await db.run("UPDATE media_settings SET welcome_title = ?, welcome_text = ? WHERE property_id = ? AND welcome_title = ''",
      ["Karibu!", "Welcome to your room. Press the arrow keys to change channel, G for the guide.", pid]);
    const ids = {};
    for (const [n, name, kind, desc] of DEMO_CHANNELS) {
      ids[n] = newId("chn");
      await db.run("INSERT INTO tv_channels (id, property_id, number, name, kind, description, ads, image_secs, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, 10, ?)", [ids[n], pid, n, name, kind, desc, nowIso()]);
    }
    const res = await scan(pid, "system");
    const items = await db.all("SELECT * FROM media_items WHERE property_id = ? AND removed_at IS NULL AND playable = 1 ORDER BY file_ref", [pid]);
    let pos = 0;
    const add = async (ch, it) => db.run("INSERT INTO tv_channel_items (id, property_id, channel_id, media_id, position) VALUES (?, ?, ?, ?, ?)", [newId("cpi"), pid, ch, it.id, pos++]);
    for (const it of items.filter((i) => i.kind === "video")) await add(ids[1], it);
    for (const it of items.filter((i) => i.kind === "film" || i.kind === "episode")) await add(ids[2], it);
    for (const it of items.filter((i) => i.kind === "image" || i.kind === "video")) await add(ids[3], it);
    const films = items.filter((i) => i.kind === "film");
    if (films[0]) await db.run("INSERT INTO tv_slots (id, property_id, channel_id, media_id, days, start_min, created_at, created_by) VALUES (?, ?, ?, ?, '1234567', ?, ?, 'system')", [newId("slt"), pid, ids[2], films[0].id, 20 * 60, nowIso()]);
    const today = localDay(Date.now());
    for (const [i, ad] of items.filter((x) => x.kind === "advert").entries())
      await db.run("INSERT INTO ad_campaigns (id, property_id, name, media_id, channel_ids, starts_on, weight, active, created_at, created_by) VALUES (?, ?, ?, ?, '[]', ?, ?, 1, ?, 'system')",
        [newId("cmp"), pid, ad.title, ad.id, today, i === 0 ? 2 : 1, nowIso()]);
    console.log(`[media] demo channels for ${pid}: ${res.note}`);
    return true;
  });
}

module.exports = {
  guestContext, guestsMaySeeFilms,
  parseIds,
  mediaRoot, propertyFolder, validFolder, filePath, durationOf, sniff, guess, settings, ensureSettings, scan, startUpload, uploadOf, appendChunk, finishUpload, cancelUpload, sweepTmp, maxUploadBytes, quotaBytes, pendingBytes, CHUNK_MAX,
  signedUrl, checkSignature, thumbUrl, checkThumbSignature, context, buildDay, scheduleFor, onNow, localDay, dayStart, lengthMs, isSchedulable, isImage,
  slotClash, slotShadowedBy, slotSpan, daysText, clock, onDemandList, titlesOnDemand, RATING_ORDER,
  startPairing, pollPairing, findPairing, pairs, newScreenKey, screenByKey, messagesFor, channelsFor, markRoomTv, tick, seedIfEmpty, iso,
  PLAYABLE, DEMO_CHANNELS,
};
