// Maiki Media API: the property's own TV channels, the library, advert campaigns, messages and the screens.
//
// Staff (signed in): "media.view" to see channels, the guide and screens; "media.manage" to run the library,
// channels, programmes, adverts, messages and to change a screen's channel; "media.setup" (plus a fresh sign-in) to
// pair and remove screens and choose the media folder. Every change is audited.
// Screens (the /tv player): an X-Maiki-Screen key from pairing, scoped to their own property and to the TV endpoints.
// Files: GET /v1/media/file/:id with a signed, expiring link (a <video> cannot send a header); thumbnails the same at
// GET /v1/media/thumb/:id (made on the media server; a thumbnail link never plays the film).
const fs = require("fs");
const scope = require("../lib/scope");
const db = require("../db/connection");
const repo = require("../db/repository");
const tenant = require("../lib/tenant");
const reqctx = require("../lib/reqctx");
const rl = require("../lib/ratelimit");
const M = require("../lib/media");
const { requireAuth } = require("../lib/auth");
const stepup = require("../lib/stepup");
const perms = require("../lib/permissions");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");
const { id: newId } = require("../lib/ids");
const relay = require("../lib/relay");
const MS = require("../lib/mediastore");
const stays = require("../db/stays");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const qs = (req) => new URL(req.url, "http://x").searchParams;
const nowIso = () => new Date().toISOString();
const publish = (pid) => { try { require("../lib/events").publish({ type: "media", propertyId: pid }); } catch { /* optional */ } };

const KINDS = ["film", "episode", "video", "advert", "image"];
const RATINGS = ["all", "pg", "16", "18"];
const PLACES = ["room", "lobby", "reception", "restaurant", "bar", "gym", "pool", "conference", "corridor", "office", "other"];
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** Signed in, allowed, and the property is theirs. Setup POSTs need a fresh sign-in. */
function allowed(req, res, propertyId, perm) {
  const auth = requireAuth(req, res); if (!auth) return null;
  if (!perms.can(auth, perm)) throw new HttpError(403, "forbidden", perm === "media.view" ? "your role cannot see the TV channels" : "your role cannot change this");
  if (propertyId && !scope.canReach(auth, propertyId)) throw new HttpError(404, "not_found");
  if (req.method === "POST" && perm === "media.setup") stepup.requireFresh(auth);
  return auth;
}
/** A row by id in a property the caller can reach (else 404). */
async function owned(table, id, auth, live = true) {
  const row = await db.get(`SELECT * FROM ${table} WHERE id = ?${live ? " AND removed_at IS NULL" : ""}`, [String(id)]);
  if (!row || !scope.canReach(auth, row.property_id)) throw new HttpError(404, "not_found");
  return row;
}
const intIn = (v, lo, hi, field, fallback) => {
  if (v === undefined || v === null || v === "") { if (fallback !== undefined) return fallback; throw new HttpError(400, "invalid_request", `${field} is required`); }
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new HttpError(400, "invalid_request", `${field} must be a whole number from ${lo} to ${hi}`);
  return n;
};
const idList = (v, field, max = 200) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== "string" || x.length > 40)) throw new HttpError(400, "invalid_request", `${field} must be a list of ids`);
  return [...new Set(v)];
};

// ------------------------------------------------------------------ shaping
function shapeItem(r, withUrl = false) {
  return {
    id: r.id, source: r.source, kind: r.kind, title: r.title, series: r.series || "", season: r.season ?? null, episode: r.episode ?? null, year: r.year ?? null,
    genre: r.genre || "", rating: r.rating, description: r.description || "", file: r.source === "folder" ? r.file_ref : null, mime: r.mime,
    sizeBytes: Number(r.size_bytes) || 0, durationSec: r.duration_s == null ? null : Number(r.duration_s), playable: !!Number(r.playable), missing: !!Number(r.missing),
    needs: !Number(r.playable) ? "convert" : Number(r.missing) ? "missing" : !M.isImage(r) && !(Number(r.duration_s) > 0) ? "length" : null,
    onDemand: !!Number(r.on_demand ?? 1), addedAt: M.iso(r.added_at), storedOn: r.stored_on === "store" ? "store" : "local", ...(withUrl && Number(r.playable) && !Number(r.missing) ? { url: M.signedUrl(r.id, 2 * 3600000) } : {}),
    ...(withUrl && M.thumbUrl(r) ? { thumbUrl: M.thumbUrl(r) } : {}),
  };
}
const shapeEntry = (e) => ({ start: new Date(e.start).toISOString(), end: new Date(e.end).toISOString(), mediaId: e.mediaId, title: e.title, kind: e.kind, itemKind: e.itemKind, image: e.image, fixed: !!e.fixed, campaignId: e.campaignId || null, rating: e.rating });
function shapeChannel(c, ctx, at = Date.now()) {
  const n = M.onNow(ctx, c, at);
  const items = ctx.playlist.filter((p) => p.channel_id === c.id);
  const ok = items.filter((p) => M.isSchedulable(ctx.items.get(p.media_id)) && M.lengthMs(ctx.items.get(p.media_id), p.secs, c) > 0);
  return {
    id: c.id, number: Number(c.number), name: c.name, kind: c.kind, description: c.description || "", ads: !!Number(c.ads), imageSecs: Number(c.image_secs), livePath: c.live_path || "",
    playlist: items.map((p) => ({ mediaId: p.media_id, secs: p.secs == null ? null : Number(p.secs) })), playableCount: ok.length,
    loopMinutes: Math.round(ok.reduce((s, p) => s + M.lengthMs(ctx.items.get(p.media_id), p.secs, c), 0) / 60000),
    now: n.now ? shapeEntry(n.now) : null, next: n.next ? shapeEntry(n.next) : null,
  };
}
const SCREEN_ONLINE_MS = 2 * 60000;
function shapeScreen(s, rooms, ctx) {
  const seen = M.iso(s.last_seen_at);
  const ch = ctx.channels.find((c) => c.id === s.channel_id);
  return {
    id: s.id, name: s.name, place: s.place, roomId: s.room_id || null, roomNumber: s.room_id ? rooms.get(s.room_id) || null : null, castName: s.cast_name || "",
    channelId: s.channel_id || null, channelName: ch ? `${ch.number} · ${ch.name}` : null, guestCanSwitch: !!Number(s.guest_can_switch),
    online: !!seen && Date.now() - Date.parse(seen) < SCREEN_ONLINE_MS, lastSeenAt: seen, nowPlaying: s.now_playing || "", device: s.user_agent || "", pairedAt: M.iso(s.paired_at),
  };
}
const shapeMessage = (m) => ({ id: m.id, kind: m.kind, text: m.text, places: M.parseIds(m.places), screenIds: M.parseIds(m.screen_ids), startsAt: M.iso(m.starts_at), endsAt: M.iso(m.ends_at), createdBy: m.created_by || null });
const roomsOf = async (pid) => new Map((await db.all("SELECT id, number FROM rooms WHERE property_id = ?", [pid])).map((r) => [r.id, r.number]));

// ------------------------------------------------------------------ overview
// GET /v1/properties/:propertyId/media
async function overview(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "media.view"); if (!auth) return;
  await M.ensureSettings(pid);
  const ctx = await M.context(pid);
  const [screens, rooms, messages, counts] = await Promise.all([
    db.all("SELECT * FROM tv_screens WHERE property_id = ? AND removed_at IS NULL ORDER BY name", [pid]),
    roomsOf(pid),
    db.all("SELECT * FROM tv_messages WHERE property_id = ? AND removed_at IS NULL AND ends_at > ? ORDER BY starts_at", [pid, nowIso()]),
    db.all("SELECT kind, COUNT(*) AS n, SUM(CASE WHEN playable = 0 OR missing = 1 THEN 1 ELSE 0 END) AS bad FROM media_items WHERE property_id = ? AND removed_at IS NULL GROUP BY kind", [pid]),
  ]);
  const s = ctx.settings;
  const shaped = screens.map((x) => shapeScreen(x, rooms, ctx));
  const today = M.localDay(Date.now());
  const plays = await db.get("SELECT COUNT(*) AS n FROM ad_plays WHERE property_id = ? AND at >= ?", [pid, new Date(M.dayStart(today)).toISOString()]);
  const roomTvs = await roomTvsOf(pid, shaped);
  json(res, 200, {
    settings: {
      folder: s.folder || "", folderPath: perms.can(auth, "media.setup") ? await folderPathOf(pid, s.folder) : "", adEveryMin: Number(s.ad_every_min), adsPerBreak: Number(s.ads_per_break),
      welcomeTitle: s.welcome_title || "", welcomeText: s.welcome_text || "", wifiOnTv: !!Number(s.wifi_on_tv), greetByName: s.greet_by_name === undefined ? true : !!Number(s.greet_by_name), lastScanAt: s.last_scan_at, lastScanNote: s.last_scan_note || "",
      maxUploadMb: Math.round(M.maxUploadBytes() / 1048576), onDemand: !!Number(s.on_demand), onDemandRating: s.on_demand_rating || "16",
      guestWatch: !!Number(s.guest_watch), staffWatch: !!Number(s.staff_watch), guestCast: !!Number(s.guest_cast), guestFilms: M.guestsMaySeeFilms(s),
      roomWifi: await roomWifiSummary(pid),
    },
    channels: ctx.channels.map((c) => shapeChannel(c, ctx)),
    screens: shaped,
    screensOnline: shaped.filter((x) => x.online).length,
    roomTvs, roomTvsTotal: roomTvs.length, roomTvsConnected: roomTvs.filter((r) => r.screens.length).length,
    library: Object.fromEntries(KINDS.map((k) => { const r = counts.find((c) => c.kind === k); return [k, { count: Number(r?.n || 0), needsAttention: Number(r?.bad || 0) }]; })),
    messages: messages.map(shapeMessage),
    campaignsRunning: ctx.campaigns.filter((c) => c.starts_on <= today && (!c.ends_on || c.ends_on >= today)).length,
    adPlaysToday: Number(plays?.n || 0),
    can: { manage: perms.can(auth, "media.manage"), setup: perms.can(auth, "media.setup") },
  });
}

/** Every room that has a TV (from the Rooms set-up, room_devices kind 'tv'), with the Maiki TV screens paired in it.
 *  So room TVs show up in TV & media by themselves, connected or not. */
async function roomTvsOf(pid, shapedScreens) {
  const rows = await db.all(`SELECT r.id, r.number, r.floor, d.status FROM rooms r JOIN room_devices d ON d.room_id = r.id AND d.kind = 'tv'
    WHERE r.property_id = ? ORDER BY r.floor, r.number`, [pid]);
  const byRoom = new Map();
  for (const x of shapedScreens) if (x.roomId) byRoom.set(x.roomId, [...(byRoom.get(x.roomId) || []), x]);
  const inHouse = new Set((await db.all("SELECT room_id FROM room_stays WHERE property_id = ? AND status = 'in_house'", [pid])).map((r) => r.room_id));
  return rows.map((r) => ({
    roomId: r.id, number: r.number, floor: Number(r.floor), device: r.status === "online" ? "online" : "offline", guestIn: inHouse.has(r.id),
    screens: (byRoom.get(r.id) || []).map((x) => ({ id: x.id, name: x.name, online: x.online, channelId: x.channelId, channelName: x.channelName, nowPlaying: x.nowPlaying })),
  }));
}

// ------------------------------------------------------------------ library
// GET /v1/properties/:propertyId/media/library?kind=&q=
async function library(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "media.view"); if (!auth) return;
  const q = qs(req), kind = q.get("kind"), text = (q.get("q") || "").trim().toLowerCase().slice(0, 80);
  const where = ["property_id = ?", "removed_at IS NULL"], params = [pid];
  if (kind && KINDS.includes(kind)) { where.push("kind = ?"); params.push(kind); }
  if (text) { where.push("(LOWER(title) LIKE ? OR LOWER(series) LIKE ? OR LOWER(genre) LIKE ?)"); params.push(`%${text}%`, `%${text}%`, `%${text}%`); }
  const rows = await db.all(`SELECT * FROM media_items WHERE ${where.join(" AND ")} ORDER BY kind, series, season, episode, title LIMIT 1000`, params);
  json(res, 200, { items: rows.map((r) => shapeItem(r, true)) });
}
/** Where the property's media folder is: on its media server when it has one, else on this server. */
async function folderPathOf(pid, folder) {
  if (await MS.row(pid)) return `media server: /srv/maiki/library/${M.validFolder(folder) ? folder : pid}`;
  return M.propertyFolder(pid, folder);
}
/** The media server's problems in plain words (a property without one never sees these). */
const storeError = (e) => {
  if (e && e.code === "media_server_unreachable") return new HttpError(503, "media_server_unreachable", `the media server cannot be reached (${e.message}); try again when it is back`);
  if (e && e.code === "store_full") return new HttpError(507, "insufficient_storage", `the media server is full: ${e.reason}`);
  if (e && e.code === "store_mismatch") return new HttpError(502, "media_server_error", "the media server's copy did not match what was sent; upload the file again");
  if (e && e.status && e.code && !(e instanceof HttpError)) return new HttpError(502, "media_server_error", `the media server refused: ${e.message}`);
  return e;
};
// POST /v1/properties/:propertyId/media/scan
async function scanFolder(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "media.manage"); if (!auth) return;
  let r;
  try { r = await M.scan(pid, auth.sub); } catch (e) { throw storeError(e); }
  await repo.audit(auth.sub, "media.scanned", { propertyId: pid, added: r.added, changed: r.changed, missing: r.missing });
  publish(pid);
  json(res, 200, r);
}
// GET /v1/properties/:propertyId/media/convert   the media server's film converter for this property's folder: the film
// being converted (percentage, time so far, time left), how many are done, the time each took, files flagged as unsafe
async function convertGet(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "media.manage"); if (!auth) return;
  if (!(await MS.row(pid))) return json(res, 200, { store: false, converter: false });
  const s = await M.settings(pid);
  const folder = M.validFolder(s.folder) ? s.folder : pid;
  let got;
  try { got = await MS.convertStatus(await MS.target(pid), folder); } catch (e) {
    if (e.status === 404) return json(res, 200, { store: true, converter: false, folder }); // a box from before the converter
    return json(res, 200, { store: true, converter: false, folder, unreachable: String(e.message || "").slice(0, 160) });
  }
  // A readable title beside each raw file name ("Sinners.2025.1080p.WEBRip…" -> "Sinners (2025)"), as the library shows it
  const titled = (x) => x && x.file ? { ...x, title: readableTitle(x.file) } : x;
  json(res, 200, { store: true, folder, ...got, current: titled(got.current), recent: (got.recent || []).map(titled), flagged: (got.flagged || []).map(titled) });
}
function readableTitle(rel) {
  const g = M.guess(String(rel), "video/mp4");
  if (g.kind === "episode") return `${g.series} S${String(g.season).padStart(2, "0")}E${String(g.episode).padStart(2, "0")}`;
  return g.year ? `${g.title} (${g.year})` : g.title;
}
// Uploads come in chunks (see lib/media.js): start -> chunk… -> finish. Each is a short request.
const uploadError = (e) => {
  const mb = Math.round(M.maxUploadBytes() / 1048576);
  if (e.code === "too_large") return new HttpError(413, "too_large", `files up to ${mb} MB, chunks up to 8 MB`);
  if (e.code === "unsupported_type") return new HttpError(415, "unsupported_media_type", "upload an MP4 or WebM video, or a JPEG, PNG or WebP picture");
  if (e.code === "empty") return new HttpError(400, "invalid_request", "the file is empty");
  if (e.code === "busy") return new HttpError(429, "rate_limited", "finish the uploads already running first");
  if (e.code === "gone") return new HttpError(404, "not_found", "this upload expired or was cancelled; start again");
  if (e.code === "offset" || e.code === "incomplete") return new HttpError(409, "conflict", `the server has ${e.expected} bytes; continue from there`);
  if (e.code === "aborted") return new HttpError(400, "invalid_request", "the upload was interrupted; send that chunk again");
  if (e.code === "disk_full") return new HttpError(507, "insufficient_storage", require("../lib/diskguard").fullText(e));
  return storeError(e);
};
// POST /v1/properties/:propertyId/media/uploads   { name, size, kind? } -> { uploadId, chunkBytes }
async function uploadStart(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "media.manage"); if (!auth) return;
  const hit = rl.hit(`media-upload:${auth.sub}`, Number(process.env.MAIKI_MEDIA_UPLOAD_RATE || 20), 60000);
  if (!hit.allowed) throw new HttpError(429, "rate_limited", "too many uploads; wait a minute");
  const name = V.text(String(b.name || "").replace(/\.[^.]+$/, ""), { field: "name", min: 1, max: 120, required: true });
  const kind = b.kind === undefined || b.kind === null ? null : V.oneOf(b.kind, KINDS, { field: "kind" });
  // the property's space: what is stored, plus uploads under way, plus this one
  const size = Number(b.size);
  if (Number.isInteger(size) && size > 0 && size <= M.maxUploadBytes()) {
    const used = Number((await db.get("SELECT COALESCE(SUM(size_bytes), 0) AS n FROM media_items WHERE property_id = ? AND source = 'upload'", [pid])).n);
    const quota = M.quotaBytes();
    if (used + M.pendingBytes(pid) + size > quota) {
      const space = quota >= 1024 ** 3 ? `${Math.round(quota / 1024 ** 3)} GB` : `${Math.max(1, Math.round(quota / 1024 ** 2))} MB`;
      await repo.audit(auth.sub, "media.quota_full", { propertyId: pid, usedBytes: used, quotaBytes: quota });
      throw new HttpError(409, "upload_quota_full", `this property's media space (${space}) is full; remove old videos first`);
    }
  }
  try {
    const store = await MS.target(pid); // a property with a media server sends the file there
    const u = await M.startUpload({ pid, userId: auth.sub, name, kind, size: Number(b.size), store });
    json(res, 201, { uploadId: u.id, chunkBytes: u.chunkBytes, storedOn: store ? "store" : "local" });
  } catch (e) {
    if (e.code === "disk_full") await repo.audit(auth.sub, "media.disk_full", { propertyId: pid, bytes: Number(b.size), freeBytes: e.freeBytes, reserveBytes: e.reserveBytes });
    if (e.code === "media_server_unreachable") await MS.noteDown(pid, e);
    if (e.code === "store_full") await repo.audit(auth.sub, "media.store_full", { propertyId: pid, bytes: Number(b.size), reason: e.reason });
    throw uploadError(e);
  }
}
/** Let a refused chunk finish arriving (thrown away, at most 5 s) before answering: answering while the sender is still
 *  sending 8 MB cuts the connection, and the portal would see "no connection" instead of the answer (a 409 says the
 *  server already has that piece, so the portal moves on). */
function discardBody(req) {
  if (req.complete || req.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); resolve(); };
    const t = setTimeout(done, 5000);
    req.once("end", done); req.once("close", done); req.resume();
  });
}
// POST /v1/media/uploads/:id/chunk?pid=&offset=   raw bytes (application/octet-stream), at most 8 MB
async function uploadChunk(req, res, { id }) {
  const auth = requireAuth(req, res);
  if (!auth) { req.resume(); return; }
  const q = qs(req), pid = String(q.get("pid") || "");
  try {
    if (!perms.can(auth, "media.manage") || !scope.canReach(auth, pid)) { req.resume(); throw new HttpError(404, "not_found"); }
    const u = M.uploadOf(id, pid, auth.sub);
    const received = await M.appendChunk(req, u, Number(q.get("offset")));
    json(res, 200, { received, size: u.size });
  } catch (e) { await discardBody(req); throw uploadError(e); }
}
// POST /v1/media/uploads/:id/finish   { propertyId } -> { item }
async function uploadFinish(req, res, { id }, b) {
  const pid = String(b.propertyId || "");
  const auth = allowed(req, res, pid, "media.manage"); if (!auth) return;
  let got, u;
  try { u = M.uploadOf(id, pid, auth.sub); got = await M.finishUpload(u); } catch (e) { throw uploadError(e); }
  const image = got.mime.startsWith("image/");
  const kind = u.kind && (image ? ["advert", "image"].includes(u.kind) : u.kind !== "image") ? u.kind : image ? "image" : "advert";
  await db.run(`INSERT INTO media_items (id, property_id, source, kind, title, file_ref, mime, size_bytes, duration_s, playable, sha256, added_at, added_by, stored_on)
    VALUES (?, ?, 'upload', ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`, [u.id, pid, kind, u.name, got.ref, got.mime, got.size, got.duration != null ? Math.round(got.duration * 10) / 10 : null, got.sha256, nowIso(), auth.sub, got.storedOn]);
  await repo.audit(auth.sub, "media.uploaded", { propertyId: pid, mediaId: u.id, kind, title: u.name, bytes: got.size, sha256: got.sha256, storedOn: got.storedOn });
  publish(pid);
  json(res, 201, { item: shapeItem(await db.get("SELECT * FROM media_items WHERE id = ?", [u.id]), true) });
}
// POST /v1/media/uploads/:id/cancel   { propertyId }
async function uploadCancel(req, res, { id }, b) {
  const pid = String(b.propertyId || "");
  const auth = allowed(req, res, pid, "media.manage"); if (!auth) return;
  try { M.cancelUpload(M.uploadOf(id, pid, auth.sub)); } catch (e) { throw uploadError(e); }
  await repo.audit(auth.sub, "media.upload_cancelled", { propertyId: pid, uploadId: String(id).slice(0, 60) });
  json(res, 200, { ok: true });
}
// POST /v1/media/items/:id   { title, kind, series, season, episode, year, genre, rating, description, durationSec, onDemand }
async function updateItem(req, res, { id }, b) {
  const auth = requireAuth(req, res); if (!auth) return;
  const it = await owned("media_items", id, auth);
  allowed(req, res, it.property_id, "media.manage");
  const image = M.isImage(it);
  const kind = b.kind === undefined ? it.kind : V.oneOf(b.kind, image ? ["advert", "image"] : ["film", "episode", "video", "advert"], { field: "kind" });
  const title = b.title === undefined ? it.title : V.text(b.title, { field: "title", min: 1, max: 120, required: true });
  const num = (v, old, lo, hi, f) => (v === undefined ? old : v === null || v === "" ? null : intIn(v, lo, hi, f));
  const dur = b.durationSec === undefined ? it.duration_s : b.durationSec === null ? null : Number(b.durationSec);
  if (dur !== null && dur !== undefined && (!Number.isFinite(Number(dur)) || dur < 1 || dur > 6 * 3600)) throw new HttpError(400, "invalid_request", "durationSec must be 1 to 21600 seconds");
  if (b.onDemand !== undefined) await db.run("UPDATE media_items SET on_demand = ? WHERE id = ?", [b.onDemand ? 1 : 0, it.id]);
  await db.run(`UPDATE media_items SET kind = ?, title = ?, series = ?, season = ?, episode = ?, year = ?, genre = ?, rating = ?, description = ?, duration_s = ?, updated_at = ? WHERE id = ?`, [
    kind, title, b.series === undefined ? it.series : V.text(b.series, { field: "series", max: 120 }),
    num(b.season, it.season, 0, 99, "season"), num(b.episode, it.episode, 0, 999, "episode"), num(b.year, it.year, 1900, 2100, "year"),
    b.genre === undefined ? it.genre : V.text(b.genre, { field: "genre", max: 40 }), b.rating === undefined ? it.rating : V.oneOf(b.rating, RATINGS, { field: "rating" }),
    b.description === undefined ? it.description : V.text(b.description, { field: "description", max: 600 }), dur, nowIso(), it.id]);
  await repo.audit(auth.sub, "media.item_updated", { propertyId: it.property_id, mediaId: it.id, title });
  publish(it.property_id);
  json(res, 200, { item: shapeItem(await db.get("SELECT * FROM media_items WHERE id = ?", [it.id]), true) });
}
// POST /v1/media/items/:id/delete   uploads: the file is deleted; folder files stay on disk and are hidden from Maiki
async function removeItem(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const it = await owned("media_items", id, auth);
  allowed(req, res, it.property_id, "media.manage");
  await db.run("UPDATE media_items SET removed_at = ? WHERE id = ?", [nowIso(), it.id]);
  await db.run("DELETE FROM tv_channel_items WHERE media_id = ?", [it.id]);
  await db.run("UPDATE tv_slots SET removed_at = ? WHERE media_id = ? AND removed_at IS NULL", [nowIso(), it.id]);
  await db.run("UPDATE ad_campaigns SET active = 0, updated_at = ? WHERE media_id = ? AND removed_at IS NULL", [nowIso(), it.id]);
  if (it.source === "upload" && it.stored_on === "store") {
    // on the media server; when it is down the file stays there (named after the item, so it can be found) and is logged
    try { const t = await MS.target(it.property_id); if (t) await MS.deleteFile(t, it.property_id, MS.placeOf(it).file); } catch (e) { console.error("[media] delete file on the media server:", e.message); await MS.noteDown(it.property_id, e); }
  } else if (it.source === "upload") { try { fs.rmSync(await M.filePath(it), { force: true }); } catch (e) { console.error("[media] delete file:", e.message); } }
  await repo.audit(auth.sub, "media.item_removed", { propertyId: it.property_id, mediaId: it.id, title: it.title, source: it.source });
  publish(it.property_id);
  json(res, 200, { ok: true });
}

// GET|HEAD /v1/media/file/:id?e=&s=   signed link; supports Range (seeking) and never lists anything
async function file(req, res, { id }) {
  const q = qs(req);
  if (!/^med_[0-9a-f]{12}$/.test(id) || !M.checkSignature(id, q.get("e"), q.get("s"))) throw new HttpError(403, "forbidden", "this link is not valid or has expired");
  const it = await tenant.system(() => db.get("SELECT * FROM media_items WHERE id = ? AND removed_at IS NULL", [id]));
  if (!it || !Number(it.playable)) throw new HttpError(404, "not_found");
  if (it.stored_on === "store") return fileFromStore(req, res, it);
  let p, st;
  try { p = await M.filePath(it); st = fs.statSync(p); } catch { throw new HttpError(404, "not_found"); }
  if (!st.isFile()) throw new HttpError(404, "not_found");
  const size = st.size;
  res.setHeader("Content-Type", it.mime);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  const range = String(req.headers.range || "");
  let start = 0, end = size - 1;
  if (range) {
    const m = range.match(/^bytes=(\d*)-(\d*)$/);
    if (!m || (m[1] === "" && m[2] === "")) { res.statusCode = 416; res.setHeader("Content-Range", `bytes */${size}`); return res.end(); }
    if (m[1] === "") { start = Math.max(0, size - Number(m[2])); } else { start = Number(m[1]); if (m[2] !== "") end = Math.min(size - 1, Number(m[2])); }
    if (start > end || start >= size) { res.statusCode = 416; res.setHeader("Content-Range", `bytes */${size}`); return res.end(); }
    res.statusCode = 206;
    res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
  } else res.statusCode = 200;
  res.setHeader("Content-Length", String(end - start + 1));
  if (req.method === "HEAD") return res.end();
  await new Promise((resolve) => {
    const s = fs.createReadStream(p, { start, end });
    s.on("error", () => { res.destroy(); resolve(); });
    res.on("close", () => { s.destroy(); resolve(); });
    s.pipe(res);
  });
}

// GET|HEAD /v1/media/thumb/:id?e=&s=   signed link to a film's thumbnail, made on its media server (404 until it is made)
async function thumb(req, res, { id }) {
  const q = qs(req);
  if (!/^med_[0-9a-f]{12}$/.test(id) || !M.checkThumbSignature(id, q.get("e"), q.get("s"))) throw new HttpError(403, "forbidden", "this link is not valid or has expired");
  const it = await tenant.system(() => db.get("SELECT * FROM media_items WHERE id = ? AND removed_at IS NULL", [id]));
  if (!it || !M.thumbUrl(it)) throw new HttpError(404, "not_found");
  let r;
  try {
    const t = await tenant.system(() => MS.target(it.property_id));
    if (!t) throw new HttpError(404, "not_found");
    const s = it.source === "folder" ? await tenant.system(() => M.settings(it.property_id)) : null;
    r = await MS.openThumb(t, MS.placeOf(it, s && M.validFolder(s.folder) ? s.folder : it.property_id));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    await tenant.system(() => MS.noteDown(it.property_id, e)).catch(() => {});
    throw storeError(e);
  }
  if (!r.stream) { res.setHeader("Cache-Control", "private, max-age=300"); throw new HttpError(404, "not_found", "no thumbnail yet"); }
  const len = Number(r.headers["content-length"]);
  if (String(r.headers["content-type"]) !== "image/jpeg" || !(len > 0 && len <= 2 * 1024 * 1024)) { r.req.destroy(); throw new HttpError(404, "not_found"); }
  res.statusCode = 200;
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Content-Length", String(len));
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  if (req.method === "HEAD") { r.stream.resume(); return res.end(); }
  await new Promise((resolve) => {
    r.stream.on("error", () => { res.destroy(); resolve(); });
    res.on("close", () => { r.req.destroy(); resolve(); });
    r.stream.on("end", resolve);
    r.stream.pipe(res);
  });
}

/** Stream one item from the property's media server, passing the viewer's Range on (seeking) and nothing else. */
async function fileFromStore(req, res, it) {
  const range = /^bytes=\d*-\d*$/.test(String(req.headers.range || "")) ? String(req.headers.range) : "";
  let r;
  try {
    const t = await tenant.system(() => MS.target(it.property_id));
    if (!t) throw new HttpError(404, "not_found");
    const s = it.source === "folder" ? await tenant.system(() => M.settings(it.property_id)) : null;
    r = await MS.openFile(t, MS.placeOf(it, s && M.validFolder(s.folder) ? s.folder : it.property_id), range, req.method === "HEAD" ? "HEAD" : "GET");
  } catch (e) {
    if (e instanceof HttpError) throw e;
    await tenant.system(() => MS.noteDown(it.property_id, e)).catch(() => {});
    throw storeError(e);
  }
  if (!r.stream) {
    if (r.status === 416) { res.statusCode = 416; if (r.headers["content-range"]) res.setHeader("Content-Range", String(r.headers["content-range"])); return res.end(); }
    throw new HttpError(404, "not_found");
  }
  res.statusCode = r.status;
  res.setHeader("Content-Type", it.mime);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  for (const h of ["content-length", "content-range"]) if (r.headers[h]) res.setHeader(h, String(r.headers[h]));
  if (req.method === "HEAD") { r.stream.resume(); return res.end(); }
  await new Promise((resolve) => {
    r.stream.on("error", () => { res.destroy(); resolve(); });
    res.on("close", () => { r.req.destroy(); resolve(); });
    r.stream.on("end", resolve);
    r.stream.pipe(res);
  });
}

// ------------------------------------------------------------------ the media server (a second box for the files)
// GET /v1/properties/:propertyId/media/store
async function storeGet(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "media.setup"); if (!auth) return;
  const n = await db.get("SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS bytes FROM media_items WHERE property_id = ? AND removed_at IS NULL AND source = 'upload' AND stored_on = 'local'", [pid]);
  json(res, 200, { store: MS.shape(await MS.row(pid)), localUploads: { count: Number(n.n), bytes: Number(n.bytes) }, port: MS.DEFAULT_PORT });
}
// POST /v1/properties/:propertyId/media/store   { url, password? } (password: leave out to keep, for the same address)   or { remove: true }
async function storeSave(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "media.setup"); if (!auth) return; // a fresh sign-in (step-up)
  if (b.remove === true) {
    const onStore = await db.get("SELECT COUNT(*) AS n FROM media_items WHERE property_id = ? AND removed_at IS NULL AND stored_on = 'store'", [pid]);
    if (Number(onStore.n) > 0) throw new HttpError(409, "conflict", `${onStore.n} item(s) are kept on the media server; remove them or move them back first`);
    await MS.remove(pid);
    await repo.audit(auth.sub, "media.store_removed", { propertyId: pid });
    publish(pid);
    return json(res, 200, { store: MS.shape(null) });
  }
  const url = V.text(b.url, { field: "url", min: 8, max: 200, required: true });
  const password = b.password === undefined || b.password === "" ? "" : V.text(b.password, { field: "password", max: 200 });
  if (password && password.length < 24) throw new HttpError(400, "invalid_request", "the media server's password is at least 24 characters (it is in /srv/maiki/secrets/store-password on the box)");
  let saved;
  try { saved = await MS.save(pid, { url, password }, auth.sub); } catch (e) { throw new HttpError(400, "invalid_request", e.message); }
  let check = null;
  try { const t = await MS.target(pid); check = await MS.info(pid, t); } catch (e) { check = { error: e.message }; }
  await repo.audit(auth.sub, "media.store_saved", { propertyId: pid, host: saved.host, passwordChanged: !!password, reachable: !check.error });
  publish(pid);
  json(res, 200, { store: MS.shape(await MS.row(pid)), check });
}
// POST /v1/properties/:propertyId/media/store/test   { url?, password? }   try the address (or the saved one)
async function storeTest(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "media.setup"); if (!auth) return;
  const hit = rl.hit(`store-test:${auth.sub}`, 20, 60000);
  if (!hit.allowed) throw new HttpError(429, "rate_limited", "too many tests; wait a minute");
  const saved = await MS.row(pid);
  let t = null;
  try {
    if (b.url) {
      const r = await MS.resolve(V.text(b.url, { field: "url", max: 200 }));
      // the saved password only ever goes to the saved server's own address
      const secret = b.password ? V.text(b.password, { field: "password", max: 200 }) : saved && saved.host === r.url.host ? (await MS.target(pid)).secret : "";
      if (!secret) throw new Error("type the media server's password");
      t = { ...r, secret };
    } else {
      t = await MS.target(pid);
      if (!t) throw new Error("type the media server's address");
    }
    const started = Date.now();
    const same = !b.url || (saved && saved.host === t.url.host);
    const r = same && saved ? await MS.info(pid, t) : (await MS.call(t, "GET", "/v1/info")).body;
    if (!r || r.ok !== true) throw new Error(r && r.message ? String(r.message).slice(0, 200) : "the media server refused the password");
    await repo.audit(auth.sub, "media.store_tested", { propertyId: pid, ok: true, host: t.url.host });
    json(res, 200, { ok: true, ms: Date.now() - started, freeBytes: r.freeBytes, totalBytes: r.totalBytes, reserveBytes: r.reserveBytes });
  } catch (e) {
    await repo.audit(auth.sub, "media.store_tested", { propertyId: pid, ok: false, reason: String(e.message).slice(0, 200) });
    json(res, 200, { ok: false, reason: String(e.message).slice(0, 200) });
  }
}

// ------------------------------------------------------------------ channels, playlist, programmes
// A live channel (IPTV) names its stream on the property's site relay; "" (or null) makes it a playlist channel again.
function livePathOf(v, old) {
  if (v === undefined) return old;
  if (v === null || v === "") return "";
  const p = V.text(v, { field: "livePath", max: 100 });
  if (!relay.validPath(p)) throw new HttpError(400, "invalid_request", "livePath is the channel's name on the site relay: letters, digits, - and _, such as tv/news");
  return p;
}
async function channelIn(pid, number, exceptId = null) {
  const r = await db.get("SELECT id FROM tv_channels WHERE property_id = ? AND number = ? AND removed_at IS NULL", [pid, number]);
  if (r && r.id !== exceptId) throw new HttpError(409, "conflict", `channel ${number} already exists`);
}
// POST /v1/properties/:propertyId/media/channels   { number, name, kind, description, ads, imageSecs }
async function createChannel(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "media.manage"); if (!auth) return;
  const n = intIn(b.number, 1, 999, "number");
  await channelIn(pid, n);
  const id = newId("chn");
  await db.run("INSERT INTO tv_channels (id, property_id, number, name, kind, description, ads, image_secs, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, pid, n, V.text(b.name, { field: "name", min: 1, max: 40, required: true }), V.oneOf(b.kind, ["tv", "signage"], { field: "kind", fallback: "tv" }),
      V.text(b.description, { field: "description", max: 200 }), b.ads === false ? 0 : 1, intIn(b.imageSecs, 3, 120, "imageSecs", 10), nowIso()]);
  const livePath = livePathOf(b.livePath, "");
  if (livePath) await db.run("UPDATE tv_channels SET live_path = ? WHERE id = ?", [livePath, id]);
  await repo.audit(auth.sub, "media.channel_created", { propertyId: pid, channelId: id, number: n, ...(livePath ? { livePath } : {}) });
  publish(pid);
  const ctx = await M.context(pid);
  json(res, 201, { channel: shapeChannel(ctx.channels.find((c) => c.id === id), ctx) });
}
// POST /v1/media/channels/:id
async function updateChannel(req, res, { id }, b) {
  const auth = requireAuth(req, res); if (!auth) return;
  const c = await owned("tv_channels", id, auth);
  allowed(req, res, c.property_id, "media.manage");
  const n = b.number === undefined ? Number(c.number) : intIn(b.number, 1, 999, "number");
  await channelIn(c.property_id, n, c.id);
  await db.run("UPDATE tv_channels SET number = ?, name = ?, kind = ?, description = ?, ads = ?, image_secs = ?, updated_at = ? WHERE id = ?", [n,
    b.name === undefined ? c.name : V.text(b.name, { field: "name", min: 1, max: 40, required: true }),
    b.kind === undefined ? c.kind : V.oneOf(b.kind, ["tv", "signage"], { field: "kind" }),
    b.description === undefined ? c.description : V.text(b.description, { field: "description", max: 200 }),
    b.ads === undefined ? c.ads : b.ads ? 1 : 0, b.imageSecs === undefined ? c.image_secs : intIn(b.imageSecs, 3, 120, "imageSecs"), nowIso(), c.id]);
  if (b.livePath !== undefined) await db.run("UPDATE tv_channels SET live_path = ? WHERE id = ?", [livePathOf(b.livePath, c.live_path || ""), c.id]);
  await repo.audit(auth.sub, "media.channel_updated", { propertyId: c.property_id, channelId: c.id, ...(b.livePath !== undefined ? { livePath: b.livePath || "" } : {}) });
  publish(c.property_id);
  const ctx = await M.context(c.property_id);
  json(res, 200, { channel: shapeChannel(ctx.channels.find((x) => x.id === c.id), ctx) });
}
// POST /v1/media/channels/:id/delete   screens on it fall back to the first channel
async function removeChannel(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const c = await owned("tv_channels", id, auth);
  allowed(req, res, c.property_id, "media.manage");
  await db.run("UPDATE tv_channels SET removed_at = ? WHERE id = ?", [nowIso(), c.id]);
  await db.run("DELETE FROM tv_channel_items WHERE channel_id = ?", [c.id]);
  await db.run("UPDATE tv_slots SET removed_at = ? WHERE channel_id = ? AND removed_at IS NULL", [nowIso(), c.id]);
  await db.run("UPDATE tv_screens SET channel_id = NULL WHERE channel_id = ?", [c.id]);
  await repo.audit(auth.sub, "media.channel_removed", { propertyId: c.property_id, channelId: c.id, number: Number(c.number), name: c.name });
  publish(c.property_id);
  json(res, 200, { ok: true });
}
// POST /v1/media/channels/:id/playlist   { items: [{ mediaId, secs? }] }   replaces the loop, in this order
async function setPlaylist(req, res, { id }, b) {
  const auth = requireAuth(req, res); if (!auth) return;
  const c = await owned("tv_channels", id, auth);
  allowed(req, res, c.property_id, "media.manage");
  if (!Array.isArray(b.items) || b.items.length > 500) throw new HttpError(400, "invalid_request", "items must be a list (at most 500)");
  const rows = [];
  for (const x of b.items) {
    if (!x || typeof x.mediaId !== "string") throw new HttpError(400, "invalid_request", "each item needs a mediaId");
    const it = await db.get("SELECT * FROM media_items WHERE id = ? AND property_id = ? AND removed_at IS NULL", [x.mediaId, c.property_id]);
    if (!it) throw new HttpError(400, "invalid_request", "a playlist item is not in this property's library");
    rows.push([it.id, x.secs === undefined || x.secs === null ? null : intIn(x.secs, 3, 600, "secs")]);
  }
  await db.run("DELETE FROM tv_channel_items WHERE channel_id = ?", [c.id]);
  for (const [i, [mid, secs]] of rows.entries())
    await db.run("INSERT INTO tv_channel_items (id, property_id, channel_id, media_id, position, secs) VALUES (?, ?, ?, ?, ?, ?)", [newId("cpi"), c.property_id, c.id, mid, i, secs]);
  await repo.audit(auth.sub, "media.playlist_set", { propertyId: c.property_id, channelId: c.id, items: rows.length });
  publish(c.property_id);
  const ctx = await M.context(c.property_id);
  json(res, 200, { channel: shapeChannel(ctx.channels.find((x) => x.id === c.id), ctx) });
}
// GET /v1/media/channels/:id/guide?day=YYYY-MM-DD
async function guide(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const c = await owned("tv_channels", id, auth);
  allowed(req, res, c.property_id, "media.view");
  const day = qs(req).get("day") || M.localDay(Date.now());
  if (!YMD.test(day)) throw new HttpError(400, "invalid_request", "day must be YYYY-MM-DD");
  const ctx = await M.context(c.property_id);
  const ch = ctx.channels.find((x) => x.id === c.id);
  const from = M.dayStart(day);
  const slots = ctx.slots.filter((s) => s.channel_id === c.id).map((s) => slotOut(ctx, ch, s));
  json(res, 200, { day, channel: shapeChannel(ch, ctx), entries: M.scheduleFor(ctx, ch, from, from + 86400000).map(shapeEntry), slots });
}
/** A programme at set times as the portal lists it: when it starts and ends, and what keeps it off the air, if anything. */
function slotOut(ctx, ch, s) {
  const it = ctx.items.get(s.media_id);
  const ok = M.isSchedulable(it) && M.lengthMs(it, null, ch) > 0;
  const by = ok ? M.slotShadowedBy(ctx, ch, s) : null;
  return {
    id: s.id, mediaId: s.media_id, title: it?.title || "", days: s.days, time: M.clock(Number(s.start_min)),
    endTime: ok ? M.clock(Number(s.start_min) + Math.ceil(M.lengthMs(it, null, ch) / 60000)) : null, fromDate: s.from_date || null, toDate: s.to_date || null,
    clash: by ? { title: by.item.title, span: M.slotSpan(by.slot, by.item, ch), days: M.daysText(by.slot.days) } : null,
    problem: !it ? "missing" : !ok ? "cannot_play" : null,
  };
}
// POST /v1/media/channels/:id/slots   { mediaId, time: "HH:MM", days: "1234567", fromDate?, toDate? }
// Refused when it would run into a programme already on this channel (it would never be shown): 409 programme_clash.
async function addSlot(req, res, { id }, b) {
  const auth = requireAuth(req, res); if (!auth) return;
  const c = await owned("tv_channels", id, auth);
  allowed(req, res, c.property_id, "media.manage");
  const it = await db.get("SELECT * FROM media_items WHERE id = ? AND property_id = ? AND removed_at IS NULL", [String(b.mediaId || ""), c.property_id]);
  if (!it) throw new HttpError(400, "invalid_request", "pick something from this property's library");
  if (!M.isSchedulable(it) || !M.lengthMs(it, null, c)) throw new HttpError(400, "invalid_request", "this item cannot be scheduled yet: it needs converting, is missing, or has no length");
  const tm = String(b.time || "").match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!tm) throw new HttpError(400, "invalid_request", "time must be HH:MM");
  const days = String(b.days ?? "1234567");
  if (!/^[1-7]{1,7}$/.test(days) || new Set(days).size !== days.length) throw new HttpError(400, "invalid_request", "days must be digits 1 (Monday) to 7 (Sunday)");
  for (const d of [b.fromDate, b.toDate]) if (d != null && d !== "" && !YMD.test(String(d))) throw new HttpError(400, "invalid_request", "dates must be YYYY-MM-DD");
  if (b.fromDate && b.toDate && String(b.toDate) < String(b.fromDate)) throw new HttpError(400, "invalid_request", "the end date is before the start date");
  const ctx = await M.context(c.property_id);
  const cand = { days: [...days].sort().join(""), start_min: Number(tm[1]) * 60 + Number(tm[2]), from_date: b.fromDate || null, to_date: b.toDate || null };
  const hit = M.slotClash(ctx, c, cand, it);
  if (hit) {
    const same = hit.slot.media_id === it.id && Number(hit.slot.start_min) === cand.start_min;
    throw new HttpError(409, "programme_clash", same
      ? `${hit.item.title} is already on at ${M.clock(cand.start_min)} (${M.daysText(hit.slot.days)}) on this channel`
      : `that runs into ${hit.item.title}, ${M.slotSpan(hit.slot, hit.item, c)} (${M.daysText(hit.slot.days)}) on this channel: pick another time or other days`);
  }
  const sid = newId("slt");
  await db.run("INSERT INTO tv_slots (id, property_id, channel_id, media_id, days, start_min, from_date, to_date, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [sid, c.property_id, c.id, it.id, [...days].sort().join(""), Number(tm[1]) * 60 + Number(tm[2]), b.fromDate || null, b.toDate || null, nowIso(), auth.sub]);
  await repo.audit(auth.sub, "media.programme_added", { propertyId: c.property_id, channelId: c.id, slotId: sid, mediaId: it.id, time: b.time, days });
  publish(c.property_id);
  json(res, 201, { id: sid });
}
// POST /v1/media/slots/:id/delete
async function removeSlot(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const s = await owned("tv_slots", id, auth);
  allowed(req, res, s.property_id, "media.manage");
  await db.run("UPDATE tv_slots SET removed_at = ? WHERE id = ?", [nowIso(), s.id]);
  await repo.audit(auth.sub, "media.programme_removed", { propertyId: s.property_id, slotId: s.id });
  publish(s.property_id);
  json(res, 200, { ok: true });
}

// ------------------------------------------------------------------ advert campaigns
// GET /v1/properties/:propertyId/media/campaigns?days=14
async function campaigns(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "media.view"); if (!auth) return;
  const days = Math.max(1, Math.min(90, Number(qs(req).get("days")) || 14));
  const today = M.localDay(Date.now());
  const since = M.dayStart(today) - (days - 1) * 86400000;
  const [rows, items, plays] = await Promise.all([
    db.all("SELECT * FROM ad_campaigns WHERE property_id = ? AND removed_at IS NULL ORDER BY created_at DESC", [pid]),
    db.all("SELECT id, title, mime, duration_s, kind FROM media_items WHERE property_id = ?", [pid]),
    db.all("SELECT campaign_id, screen_id, at FROM ad_plays WHERE property_id = ? AND at >= ?", [pid, new Date(since).toISOString()]),
  ]);
  const byItem = new Map(items.map((i) => [i.id, i]));
  const dayList = Array.from({ length: days }, (_, i) => M.localDay(since + i * 86400000 + 3600000));
  json(res, 200, {
    days: dayList,
    campaigns: rows.map((c) => {
      const mine = plays.filter((p) => p.campaign_id === c.id);
      const per = Object.fromEntries(dayList.map((d) => [d, 0]));
      for (const p of mine) { const d = M.localDay(Date.parse(M.iso(p.at))); if (d in per) per[d]++; }
      const it = byItem.get(c.media_id);
      const state = !Number(c.active) ? "paused" : c.starts_on > today ? "scheduled" : c.ends_on && c.ends_on < today ? "ended" : "running";
      return {
        id: c.id, name: c.name, mediaId: c.media_id, mediaTitle: it?.title || "", image: !!it && M.isImage(it), durationSec: it?.duration_s == null ? null : Number(it.duration_s),
        channelIds: M.parseIds(c.channel_ids), startsOn: c.starts_on, endsOn: c.ends_on || null, weight: Number(c.weight), active: !!Number(c.active), state,
        plays: mine.length, screens: new Set(mine.map((p) => p.screen_id)).size, perDay: dayList.map((d) => per[d]),
      };
    }),
  });
}
async function campaignFields(pid, b, old = {}) {
  const mediaId = b.mediaId === undefined ? old.media_id : String(b.mediaId || "");
  const it = await db.get("SELECT * FROM media_items WHERE id = ? AND property_id = ? AND removed_at IS NULL", [mediaId, pid]);
  if (!it) throw new HttpError(400, "invalid_request", "pick an advert from this property's library");
  if (!M.isSchedulable(it) || (!M.isImage(it) && !(Number(it.duration_s) > 0))) throw new HttpError(400, "invalid_request", "this advert cannot play yet: it needs converting, is missing, or has no length");
  const channelIds = b.channelIds === undefined ? M.parseIds(old.channel_ids) : idList(b.channelIds, "channelIds", 50);
  for (const cid of channelIds) if (!(await db.get("SELECT id FROM tv_channels WHERE id = ? AND property_id = ? AND removed_at IS NULL", [cid, pid]))) throw new HttpError(400, "invalid_request", "a channel is not at this property");
  const startsOn = b.startsOn === undefined ? old.starts_on : String(b.startsOn || "");
  const endsOn = b.endsOn === undefined ? old.ends_on || null : b.endsOn ? String(b.endsOn) : null;
  if (!YMD.test(startsOn || "") || (endsOn && !YMD.test(endsOn))) throw new HttpError(400, "invalid_request", "dates must be YYYY-MM-DD");
  if (endsOn && endsOn < startsOn) throw new HttpError(400, "invalid_request", "the end date is before the start");
  return {
    name: b.name === undefined ? old.name : V.text(b.name, { field: "name", min: 1, max: 80, required: true }), mediaId: it.id, channelIds, startsOn, endsOn,
    weight: b.weight === undefined ? Number(old.weight || 1) : intIn(b.weight, 1, 10, "weight"), active: b.active === undefined ? (old.active === undefined ? 1 : Number(old.active)) : b.active ? 1 : 0,
  };
}
// POST /v1/properties/:propertyId/media/campaigns   { name, mediaId, channelIds[], startsOn, endsOn?, weight }
async function createCampaign(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "media.manage"); if (!auth) return;
  const f = await campaignFields(pid, { startsOn: M.localDay(Date.now()), ...b });
  const id = newId("cmp");
  await db.run("INSERT INTO ad_campaigns (id, property_id, name, media_id, channel_ids, starts_on, ends_on, weight, active, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, pid, f.name, f.mediaId, JSON.stringify(f.channelIds), f.startsOn, f.endsOn, f.weight, f.active, nowIso(), auth.sub]);
  await repo.audit(auth.sub, "media.campaign_created", { propertyId: pid, campaignId: id, name: f.name });
  publish(pid);
  json(res, 201, { id });
}
// POST /v1/media/campaigns/:id
async function updateCampaign(req, res, { id }, b) {
  const auth = requireAuth(req, res); if (!auth) return;
  const c = await owned("ad_campaigns", id, auth);
  allowed(req, res, c.property_id, "media.manage");
  const f = await campaignFields(c.property_id, b, c);
  await db.run("UPDATE ad_campaigns SET name = ?, media_id = ?, channel_ids = ?, starts_on = ?, ends_on = ?, weight = ?, active = ?, updated_at = ? WHERE id = ?",
    [f.name, f.mediaId, JSON.stringify(f.channelIds), f.startsOn, f.endsOn, f.weight, f.active, nowIso(), c.id]);
  await repo.audit(auth.sub, "media.campaign_updated", { propertyId: c.property_id, campaignId: c.id, active: !!f.active });
  publish(c.property_id);
  json(res, 200, { ok: true });
}
// POST /v1/media/campaigns/:id/delete
async function removeCampaign(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const c = await owned("ad_campaigns", id, auth);
  allowed(req, res, c.property_id, "media.manage");
  await db.run("UPDATE ad_campaigns SET removed_at = ?, active = 0 WHERE id = ?", [nowIso(), c.id]);
  await repo.audit(auth.sub, "media.campaign_removed", { propertyId: c.property_id, campaignId: c.id, name: c.name });
  publish(c.property_id);
  json(res, 200, { ok: true });
}

// ------------------------------------------------------------------ ticker lines and announcements
// POST /v1/properties/:propertyId/media/messages   { kind, text, places[], screenIds[], minutes }
async function createMessage(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "media.manage"); if (!auth) return;
  const kind = V.oneOf(b.kind, ["ticker", "announcement"], { field: "kind" });
  const text = V.text(b.text, { field: "text", min: 2, max: kind === "ticker" ? 200 : 300, required: true });
  const places = idList(b.places, "places", 20);
  if (places.some((p) => !PLACES.includes(p))) throw new HttpError(400, "invalid_request", `places must be from: ${PLACES.join(", ")}`);
  const screenIds = idList(b.screenIds, "screenIds", 200);
  for (const sid of screenIds) if (!(await db.get("SELECT id FROM tv_screens WHERE id = ? AND property_id = ? AND removed_at IS NULL", [sid, pid]))) throw new HttpError(400, "invalid_request", "a screen is not at this property");
  const minutes = intIn(b.minutes, 1, 60 * 24 * 60, "minutes", kind === "ticker" ? 60 * 24 * 7 : 15);
  const id = newId("msg"), start = new Date();
  await db.run("INSERT INTO tv_messages (id, property_id, kind, text, places, screen_ids, starts_at, ends_at, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, pid, kind, text, JSON.stringify(places), JSON.stringify(screenIds), start.toISOString(), new Date(start.getTime() + minutes * 60000).toISOString(), start.toISOString(), auth.sub]);
  await repo.audit(auth.sub, kind === "announcement" ? "media.announcement_pushed" : "media.ticker_added", { propertyId: pid, messageId: id, places, screens: screenIds.length, minutes });
  publish(pid);
  json(res, 201, { id });
}
// POST /v1/media/messages/:id/delete   ends it now
async function endMessage(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const m = await owned("tv_messages", id, auth);
  allowed(req, res, m.property_id, "media.manage");
  await db.run("UPDATE tv_messages SET removed_at = ?, ends_at = ? WHERE id = ?", [nowIso(), nowIso(), m.id]);
  await repo.audit(auth.sub, "media.message_ended", { propertyId: m.property_id, messageId: m.id, kind: m.kind });
  publish(m.property_id);
  json(res, 200, { ok: true });
}

// ------------------------------------------------------------------ screens (staff side)
async function screenFields(pid, b, old = {}) {
  const place = b.place === undefined ? old.place : V.oneOf(b.place, PLACES, { field: "place" });
  let roomId = b.roomId === undefined ? old.room_id || null : b.roomId || null;
  if (place !== "room") roomId = null;
  if (roomId && !(await db.get("SELECT id FROM rooms WHERE id = ? AND property_id = ?", [roomId, pid]))) throw new HttpError(400, "invalid_request", "that room is not at this property");
  if (place === "room" && !roomId) throw new HttpError(400, "invalid_request", "pick the room this TV is in");
  const channelId = b.channelId === undefined ? old.channel_id || null : b.channelId || null;
  if (channelId && !(await db.get("SELECT id FROM tv_channels WHERE id = ? AND property_id = ? AND removed_at IS NULL", [channelId, pid]))) throw new HttpError(400, "invalid_request", "that channel is not at this property");
  return {
    name: b.name === undefined ? old.name : V.text(b.name, { field: "name", min: 1, max: 60, required: true }), place, roomId, channelId,
    guestCanSwitch: b.guestCanSwitch === undefined ? (old.guest_can_switch === undefined ? 1 : Number(old.guest_can_switch)) : b.guestCanSwitch ? 1 : 0,
    // the name this TV shows in a phone's Cast list (Google TV: Settings → System → About → Device name)
    castName: b.castName === undefined ? old.cast_name || "" : place === "room" ? V.text(b.castName, { field: "castName", max: 60 }) || "" : "",
  };
}
// GET /v1/properties/:propertyId/media/screens
async function listScreens(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "media.view"); if (!auth) return;
  const [rows, rooms, ctx] = await Promise.all([db.all("SELECT * FROM tv_screens WHERE property_id = ? AND removed_at IS NULL ORDER BY name", [pid]), roomsOf(pid), M.context(pid)]);
  json(res, 200, { screens: rows.map((s) => shapeScreen(s, rooms, ctx)) });
}
// POST /v1/properties/:propertyId/media/screens   { code, name, place, roomId?, channelId?, guestCanSwitch? }   pairs a TV
async function pairScreen(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "media.setup"); if (!auth) return;
  const hit = rl.hit(`tv-claim:${auth.sub}`, 20, 10 * 60000); // codes are 6 digits: no guessing through the portal either
  if (!hit.allowed) throw new HttpError(429, "rate_limited", "too many pairing attempts; wait a few minutes");
  const code = String(b.code || "").replace(/\D/g, "");
  if (code.length !== 6) throw new HttpError(400, "invalid_request", "type the 6-digit code shown on the TV");
  const f = await screenFields(pid, b);
  const found = M.findPairing(code);
  if (!found) throw new HttpError(404, "not_found", "no TV is showing that code (codes last 10 minutes)");
  // claimed now, before any await: two people typing the same code at once cannot both pair it
  found.p.claimed = true;
  const id = newId("scr"), key = M.newScreenKey();
  try {
    await db.run("INSERT INTO tv_screens (id, property_id, name, place, room_id, channel_id, guest_can_switch, cast_name, token_hash, paired_at, paired_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, pid, f.name, f.place, f.roomId, f.channelId, f.guestCanSwitch, f.castName, key.hash, nowIso(), auth.sub]);
  } catch (e) { found.p.claimed = false; throw e; }
  found.p.token = key.token; found.p.screenId = id;
  if (f.roomId) await M.markRoomTv(f.roomId, true, "Maiki TV paired");
  await repo.audit(auth.sub, "media.screen_paired", { propertyId: pid, screenId: id, name: f.name, place: f.place, roomId: f.roomId });
  publish(pid);
  const [rooms, ctx] = await Promise.all([roomsOf(pid), M.context(pid)]);
  json(res, 201, { screen: shapeScreen(await db.get("SELECT * FROM tv_screens WHERE id = ?", [id]), rooms, ctx) });
}
// POST /v1/media/screens/:id   { channelId } with media.manage; name, place, room, guestCanSwitch need media.setup
async function updateScreen(req, res, { id }, b) {
  const auth = requireAuth(req, res); if (!auth) return;
  const s = await owned("tv_screens", id, auth);
  const onlyChannel = Object.keys(b).every((k) => k === "channelId");
  allowed(req, res, s.property_id, onlyChannel ? "media.manage" : "media.setup");
  const f = await screenFields(s.property_id, b, s);
  await db.run("UPDATE tv_screens SET name = ?, place = ?, room_id = ?, channel_id = ?, guest_can_switch = ?, cast_name = ? WHERE id = ?", [f.name, f.place, f.roomId, f.channelId, f.guestCanSwitch, f.castName, s.id]);
  await repo.audit(auth.sub, onlyChannel ? "media.screen_tuned" : "media.screen_updated", { propertyId: s.property_id, screenId: s.id, channelId: f.channelId });
  publish(s.property_id);
  const [rooms, ctx] = await Promise.all([roomsOf(s.property_id), M.context(s.property_id)]);
  json(res, 200, { screen: shapeScreen(await db.get("SELECT * FROM tv_screens WHERE id = ?", [s.id]), rooms, ctx) });
}
// POST /v1/properties/:propertyId/media/screens/tune   { channelId, screenIds[] | place }   push a channel to many screens
async function tuneScreens(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "media.manage"); if (!auth) return;
  const ch = await db.get("SELECT id, number, name FROM tv_channels WHERE id = ? AND property_id = ? AND removed_at IS NULL", [String(b.channelId || ""), pid]);
  if (!ch) throw new HttpError(400, "invalid_request", "pick a channel at this property");
  let ids = idList(b.screenIds, "screenIds", 500);
  if (!ids.length) {
    const place = b.place === undefined || b.place === "all" ? null : V.oneOf(b.place, PLACES, { field: "place" });
    ids = (await db.all(`SELECT id FROM tv_screens WHERE property_id = ? AND removed_at IS NULL${place ? " AND place = ?" : ""}`, place ? [pid, place] : [pid])).map((r) => r.id);
  }
  let n = 0;
  for (const sid of ids) { const r = await db.run("UPDATE tv_screens SET channel_id = ? WHERE id = ? AND property_id = ? AND removed_at IS NULL", [ch.id, sid, pid]); n += r.changes || 0; }
  await repo.audit(auth.sub, "media.screens_tuned", { propertyId: pid, channelId: ch.id, screens: n });
  publish(pid);
  json(res, 200, { tuned: n, channel: `${ch.number} · ${ch.name}` });
}
// POST /v1/media/screens/:id/delete   unpairs: its key stops working at once
async function removeScreen(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const s = await owned("tv_screens", id, auth);
  allowed(req, res, s.property_id, "media.setup");
  await db.run("UPDATE tv_screens SET removed_at = ?, token_hash = ? WHERE id = ?", [nowIso(), "removed:" + s.id, s.id]);
  if (s.room_id) await M.markRoomTv(s.room_id, false, "Maiki TV removed");
  await repo.audit(auth.sub, "media.screen_removed", { propertyId: s.property_id, screenId: s.id, name: s.name });
  publish(s.property_id);
  json(res, 200, { ok: true });
}
// POST /v1/properties/:propertyId/media/settings   { folder, adEveryMin, adsPerBreak, welcomeTitle, welcomeText, wifiOnTv, greetByName, onDemand, onDemandRating,
//                                                    guestWatch, staffWatch, guestCast, guestFilms }
async function saveSettings(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "media.setup"); if (!auth) return;
  await M.ensureSettings(pid);
  const s = await M.settings(pid);
  const folder = b.folder === undefined ? s.folder : b.folder === "" ? "" : String(b.folder);
  if (folder && !M.validFolder(folder)) throw new HttpError(400, "invalid_request", "the folder name may only use letters, digits, spaces, dots, dashes and underscores (a folder inside the media root)");
  await db.run("UPDATE media_settings SET folder = ?, ad_every_min = ?, ads_per_break = ?, welcome_title = ?, welcome_text = ?, wifi_on_tv = ?, updated_at = ?, updated_by = ? WHERE property_id = ?", [
    folder, b.adEveryMin === undefined ? s.ad_every_min : intIn(b.adEveryMin, 5, 120, "adEveryMin"), b.adsPerBreak === undefined ? s.ads_per_break : intIn(b.adsPerBreak, 1, 6, "adsPerBreak"),
    b.welcomeTitle === undefined ? s.welcome_title : V.text(b.welcomeTitle, { field: "welcomeTitle", max: 60 }),
    b.welcomeText === undefined ? s.welcome_text : V.text(b.welcomeText, { field: "welcomeText", max: 300 }),
    b.wifiOnTv === undefined ? s.wifi_on_tv : b.wifiOnTv ? 1 : 0, nowIso(), auth.sub, pid]);
  if (b.greetByName !== undefined) await db.run("UPDATE media_settings SET greet_by_name = ? WHERE property_id = ?", [b.greetByName ? 1 : 0, pid]);
  if (b.onDemand !== undefined) await db.run("UPDATE media_settings SET on_demand = ? WHERE property_id = ?", [b.onDemand ? 1 : 0, pid]);
  if (b.onDemandRating !== undefined) await db.run("UPDATE media_settings SET on_demand_rating = ? WHERE property_id = ?", [V.oneOf(b.onDemandRating, RATINGS, { field: "onDemandRating" }), pid]);
  if (b.guestWatch !== undefined) await db.run("UPDATE media_settings SET guest_watch = ? WHERE property_id = ?", [b.guestWatch ? 1 : 0, pid]);
  if (b.staffWatch !== undefined) await db.run("UPDATE media_settings SET staff_watch = ? WHERE property_id = ?", [b.staffWatch ? 1 : 0, pid]);
  if (b.guestCast !== undefined) await db.run("UPDATE media_settings SET guest_cast = ? WHERE property_id = ?", [b.guestCast ? 1 : 0, pid]);
  if (b.guestFilms !== undefined) await db.run("UPDATE media_settings SET guest_films = ? WHERE property_id = ?", [b.guestFilms ? 1 : 0, pid]);
  await repo.audit(auth.sub, "media.settings_changed", { propertyId: pid, folder, changed: Object.keys(b), ...(b.guestFilms !== undefined ? { guestFilms: !!b.guestFilms } : {}) });
  publish(pid);
  json(res, 200, { ok: true, folderPath: await folderPathOf(pid, folder) });
}

// ------------------------------------------------------------------ the TV player (screen key)
/** The paired screen making this call; scopes the request to its property. */
async function screenAuth(req) {
  const s = await M.screenByKey(String(req.headers["x-maiki-screen"] || ""));
  if (!s) throw new HttpError(401, "unauthorized", "this screen is not paired (or was removed)");
  tenant.set([s.property_id]);
  return s;
}
// POST /v1/tv/pair   (no sign-in) -> { pairId, secret, code }
async function tvPair(req, res) {
  const p = M.startPairing(reqctx.clientIp(req) || "?");
  if (!p) throw new HttpError(429, "rate_limited", "too many pairing codes from this device; wait 10 minutes");
  json(res, 200, p);
}
// POST /v1/tv/pair/poll   { pairId, secret } -> { status: waiting | paired (+ token, once) | expired }
async function tvPairPoll(req, res, _p, b) {
  json(res, 200, M.pollPairing(b.pairId, b.secret));
}
// GET /v1/tv/state?playing=   what this screen should show; also its heartbeat
async function tvState(req, res) {
  const s = await screenAuth(req);
  const pid = s.property_id;
  const playing = String(qs(req).get("playing") || "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120);
  const ua = String(req.headers["user-agent"] || "").slice(0, 200);
  const seen = M.iso(s.last_seen_at);
  if (!seen || Date.now() - Date.parse(seen) > 30000 || playing !== s.now_playing) {
    await db.run("UPDATE tv_screens SET last_seen_at = ?, last_ip = ?, now_playing = ?, user_agent = ? WHERE id = ?", [nowIso(), reqctx.clientIp(req) || null, playing, ua, s.id]);
    if (s.room_id && (!seen || Date.now() - Date.parse(seen) > 2 * 60000)) await M.markRoomTv(s.room_id, true, playing ? `Maiki TV: ${playing}` : "Maiki TV on");
  }
  const [ctx, prop, room, msgs] = await Promise.all([
    M.guestContext(pid),
    db.get("SELECT name, wifi_name, wifi_password FROM properties WHERE id = ?", [pid]),
    s.room_id ? db.get("SELECT number FROM rooms WHERE id = ?", [s.room_id]) : null,
    db.all("SELECT * FROM tv_messages WHERE property_id = ? AND removed_at IS NULL AND ends_at > ?", [pid, nowIso()]),
  ]);
  const st = ctx.settings;
  const channels = M.channelsFor(ctx, s);
  const mine = M.messagesFor(msgs, s);
  const ann = mine.filter((m) => m.kind === "announcement").sort((a, b) => String(M.iso(b.starts_at)).localeCompare(String(M.iso(a.starts_at))))[0] || null;
  // A room TV follows the stay: the guest's first name (if the property allows), their check-out time, what is open
  // now. A new stay (or none) is a new "stay" value, and the TV goes back to its own channel and volume.
  const guestStay = s.place === "room" && s.room_id ? await stays.active(s.room_id) : null;
  // with room Wi-Fi keys the TV shows its own room's key (or none yet), and the "Watch your own apps" page
  const roomWifi = s.place === "room" && s.room_id ? await require("../lib/roomwifi").forRoom(pid, s.room_id, guestStay ? guestStay.id : null) : null;
  const body = {
    cast: castOf(st, s, roomWifi),
    screen: { id: s.id, name: s.name, place: s.place, roomNumber: room ? room.number : null },
    property: { name: prop ? prop.name : "" },
    welcome: s.place === "room" ? {
      title: st.welcome_title || "Karibu!", text: st.welcome_text || "",
      wifi: Number(st.wifi_on_tv) ? (roomWifi || (prop && prop.wifi_name ? { name: prop.wifi_name, password: prop.wifi_password || null } : null)) : null,
      guestName: guestStay && Number(st.greet_by_name ?? 1) ? await firstName(guestStay) : null,
      checkoutAt: guestStay ? M.iso(guestStay.departure_at) : null,
      openNow: (await require("../db/property").listFacilities(pid, { staff: false })).filter((f) => f.openNow).slice(0, 6).map((f) => f.name),
    } : null,
    stay: guestStay ? require("crypto").createHash("sha256").update(`stay:${guestStay.id}`).digest("hex").slice(0, 12) : null,
    channels: channels.map((c) => ({ id: c.id, number: Number(c.number), name: c.name, kind: c.kind, live: !!c.live_path })),
    channelId: (channels.find((c) => c.id === s.channel_id) || channels[0] || {}).id || null,
    canSwitch: s.place === "room" && !!Number(s.guest_can_switch) && channels.length > 1,
    onDemand: s.place === "room" && !!Number(s.guest_can_switch) && M.onDemandList(ctx, s).length > 0,
    ticker: mine.filter((m) => m.kind === "ticker").map((m) => m.text),
    announcement: ann ? { id: ann.id, text: ann.text, endsAt: M.iso(ann.ends_at) } : null,
  };
  const version = require("crypto").createHash("sha256").update(JSON.stringify(body) + JSON.stringify([ctx.playlist.length, ctx.slots.length, ctx.campaigns.length, ctx.channels.map((c) => c.updated_at), M.guestsMaySeeFilms(ctx.settings)])).digest("hex").slice(0, 16);
  json(res, 200, { ...body, version, serverTime: nowIso() });
}
// GET /v1/tv/channels/:id/schedule   the running order around now, with a playable link for each item
async function firstName(stay) {
  const pii = require("../lib/pii"); // names are stored sealed
  let name = pii.open(stay.resident) || "";
  if (!name && stay.resident_id) { const r = await db.get("SELECT name FROM residents WHERE id = ?", [stay.resident_id]); name = r ? pii.open(r.name) || "" : ""; }
  const first = String(name).replace(/[\u0000-\u001f\u007f<>]/g, " ").trim().split(/\s+/)[0] || "";
  return first ? first.slice(0, 30) : null;
}

// ------------------------------------------------------------------ live channels (IPTV through the site relay)
const LIVE_TTL = 30 * 60000, SEGMENT_TTL = 3 * 60000;
const liveLink = (p) => `/v1/tv/live/${relay.sign(p, p.f && p.f.endsWith(".m3u8") ? LIVE_TTL : SEGMENT_TTL)}`;
// GET /v1/tv/channels/:id/live   how this screen plays a live channel
async function tvLive(req, res, { id }) {
  const s = await screenAuth(req);
  const ctx = await M.guestContext(s.property_id);
  const ch = M.channelsFor(ctx, s).find((c) => c.id === id);
  if (!ch || !ch.live_path) throw new HttpError(404, "not_found");
  if (await relay.simulated(s.property_id)) return json(res, 200, { kind: "sim", simulated: true }); // a development machine: the channel's own playlist, marked live
  let t = null; try { t = await relay.target(s.property_id); } catch { /* below */ }
  if (!t) throw new HttpError(503, "relay_unavailable", "this live channel is not available right now");
  json(res, 200, { kind: "hls", url: liveLink({ k: "tv", p: s.property_id, ch: ch.id, s: ch.live_path, f: "index.m3u8" }), expiresInSec: LIVE_TTL / 1000 });
}
// GET /v1/tv/live/:token   one file of a live channel (a signed link)
async function tvLiveFile(req, res, { token }) {
  const p = relay.verify(token);
  if (!p || p.k !== "tv" || !relay.validPath(p.s) || !relay.validFile(p.f) || (p.q != null && !relay.validSession(p.q))) throw new HttpError(403, "forbidden", "this link is not valid or has expired");
  if (p.f.endsWith(".m3u8")) {
    const ch = await tenant.system(() => db.get("SELECT id FROM tv_channels WHERE id = ? AND property_id = ? AND live_path = ? AND removed_at IS NULL", [p.ch, p.p, p.s]));
    if (!ch) throw new HttpError(404, "not_found");
  }
  await tenant.system(() => require("./vision").sendStreamFile(res, p, liveLink, qs(req)));
}

// ------------------------------------------------------------------ the guest's phone as the remote
// The guest page sends a command; the room's TVs wait for commands (long poll) and carry them out. Commands live in
// memory for a minute: a TV that was off does not replay old button presses when it comes back.
const queues = new Map(); // screen id -> { seq, list: [{ seq, at, ...command }], waiters: Set<fn> }
const queueOf = (id) => { let q = queues.get(id); if (!q) { q = { seq: 0, list: [], waiters: new Set() }; queues.set(id, q); } return q; };
function pushCommand(screenId, cmd) {
  const q = queueOf(screenId);
  q.seq++;
  q.list.push({ seq: q.seq, at: Date.now(), ...cmd });
  while (q.list.length > 20 || (q.list[0] && Date.now() - q.list[0].at > 60000)) q.list.shift();
  for (const w of [...q.waiters]) w();
}
// GET /v1/tv/commands?after=<seq>&wait=<s>   (no "after": just learn where the queue is, so nothing old is replayed)
async function tvCommands(req, res) {
  const s = await screenAuth(req);
  const q = qs(req), learn = !q.has("after"), after = Math.max(0, Math.floor(Number(q.get("after")) || 0)), wait = Math.max(0, Math.min(25, Number(q.get("wait")) || 0));
  const qu = queueOf(s.id);
  const fresh = () => (learn || after > qu.seq ? [] : qu.list.filter((c) => c.seq > after && Date.now() - c.at < 60000));
  let out = fresh();
  if (!out.length && wait && !learn && after <= qu.seq) {
    await new Promise((done) => {
      const finish = () => { clearTimeout(timer); qu.waiters.delete(finish); done(); };
      const timer = setTimeout(finish, wait * 1000);
      qu.waiters.add(finish);
      req.on("close", finish);
    });
    out = fresh();
  }
  if (res.destroyed) return;
  json(res, 200, { seq: qu.seq, commands: out.map(({ seq, kind, channelId, mediaId, volume }) => ({ seq, kind, ...(channelId ? { channelId } : {}), ...(mediaId ? { mediaId } : {}), ...(volume !== undefined ? { volume } : {}) })) });
}
function guestOf(req, res) {
  const a = requireAuth(req, res); if (!a) return null;
  if (a.role !== "guest" || !a.scope || !a.scope.roomId || !a.scope.stayId) throw new HttpError(403, "forbidden", "guest session required");
  return a;
}
/**
 * "Watch your own apps": the guest casts from their phone to the room TV. Only when the property switched it on, the
 * TV has its Cast name and the room's own Wi-Fi key is on the controller (without a room key, a phone on the shared
 * Wi-Fi could cast to any room's TV).
 */
function castOf(st, screen, roomWifi) {
  if (!Number(st.guest_cast) || !screen || screen.place !== "room" || !screen.cast_name || !roomWifi || !roomWifi.password || !roomWifi.name) return null;
  return { name: screen.cast_name, wifi: { name: roomWifi.name, password: roomWifi.password } };
}
/** TV & media settings: is room Wi-Fi by key set up, and how many rooms have a key now. */
async function roomWifiSummary(pid) {
  const row = await require("../lib/roomwifi").integrationOf(pid);
  if (!row) return { on: false };
  const n = await db.get("SELECT COUNT(*) AS n FROM room_wifi_keys WHERE property_id = ? AND state = 'active'", [pid]);
  return { on: true, integrationId: row.id, status: row.status, activeKeys: Number(n.n || 0) };
}
/** The guest's own room: its TV's Cast name and the room's key, when casting is on (see castOf). */
async function guestCast(a) {
  const st = await M.settings(a.propertyId);
  if (!st || !Number(st.guest_cast)) return null;
  const tv = await db.get("SELECT * FROM tv_screens WHERE property_id = ? AND room_id = ? AND place = 'room' AND removed_at IS NULL AND cast_name <> '' ORDER BY name LIMIT 1", [a.propertyId, a.scope.roomId]);
  if (!tv) return null;
  return castOf(st, tv, await require("../lib/roomwifi").forRoom(a.propertyId, a.scope.roomId, a.scope.stayId));
}
async function guestScreens(a) {
  return db.all("SELECT * FROM tv_screens WHERE property_id = ? AND room_id = ? AND place = 'room' AND removed_at IS NULL AND guest_can_switch = 1 ORDER BY name", [a.propertyId, a.scope.roomId]);
}
// GET /v1/guest/media/tv   the TVs in the guest's own room and their channels
async function guestTv(req, res) {
  const a = guestOf(req, res); if (!a) return;
  const screens = await guestScreens(a);
  const cast = await guestCast(a);
  if (!screens.length) return json(res, 200, { screens: [], channels: [], cast });
  const ctx = await M.guestContext(a.propertyId);
  const channels = M.channelsFor(ctx, screens[0]);
  const films = M.onDemandList(ctx, screens[0]).slice(0, 300).map((it) => filmOut(it, false));
  json(res, 200, {
    films, cast,
    screens: screens.map((x) => ({ id: x.id, name: x.name, online: !!M.iso(x.last_seen_at) && Date.now() - Date.parse(M.iso(x.last_seen_at)) < SCREEN_ONLINE_MS, nowPlaying: x.now_playing || "" })),
    channels: channels.map((c) => ({ id: c.id, number: Number(c.number), name: c.name, live: !!c.live_path })),
  });
}
// ------------------------------------------------------------------ Movies & series: watch on a phone or laptop
// The titles marked "On demand" (within the on-demand age limit), each with a play link and its thumbnail. The property
// switches it on for guests and for staff apart (TV settings); off, the list is 404 and the apps hide the menu.
const WATCH_MAX = 1000;
async function watchOut(res, pid, flag) {
  // guests see films only while the property lets them (staff always see the whole library)
  const ctx = flag === "guest_watch" ? await M.guestContext(pid) : await M.context(pid);
  if (!Number(ctx.settings[flag])) throw new HttpError(404, "not_found");
  const titles = M.titlesOnDemand(ctx).slice(0, WATCH_MAX).map((it) => filmOut(it, true));
  json(res, 200, { titles, rating: ctx.settings.on_demand_rating || "16", serverTime: nowIso() });
}
// GET /v1/guest/media/watch   for the guest's own property (the Watch tab)
async function guestWatch(req, res) {
  const a = guestOf(req, res); if (!a) return;
  return watchOut(res, a.propertyId, "guest_watch");
}
// GET /v1/properties/:propertyId/media/watch   for the property's staff (Movies & series in the portal)
// ?check=1: only whether the list is switched on for staff ({on}), for the portal's menu (no 404 when it is off)
async function staffWatch(req, res, { propertyId: pid }) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest" || !scope.canReach(auth, pid)) throw new HttpError(404, "not_found");
  if (qs(req).get("check") === "1") return json(res, 200, { on: !!Number((await M.settings(pid)).staff_watch) });
  return watchOut(res, pid, "staff_watch");
}

// POST /v1/guest/media/tv   { kind: channel|next|prev|volume|mute|film|pause|resume|stop, channelId?, mediaId?, volume? (0-100), screenId? }
async function guestTvCommand(req, res, _p, b) {
  const a = guestOf(req, res); if (!a) return;
  const hit = rl.hit(`guest-tv:${a.scope.stayId}`, 60, 60000);
  if (!hit.allowed) throw new HttpError(429, "rate_limited", "slow down a little");
  const kind = V.oneOf(b.kind, ["channel", "next", "prev", "volume", "mute", "film", "pause", "resume", "stop"], { field: "kind" });
  let screens = await guestScreens(a);
  if (b.screenId) screens = screens.filter((x) => x.id === String(b.screenId));
  if (!screens.length) throw new HttpError(404, "not_found", "no TV in your room takes commands from your phone");
  const cmd = { kind };
  if (kind === "channel") {
    const ctx = await M.guestContext(a.propertyId);
    if (!M.channelsFor(ctx, screens[0]).some((c) => c.id === b.channelId)) throw new HttpError(400, "invalid_request", "that channel is not available on your TV");
    cmd.channelId = String(b.channelId);
  }
  if (kind === "volume") cmd.volume = intIn(b.volume, 0, 100, "volume");
  if (kind === "film") {
    const ctx = await M.guestContext(a.propertyId);
    if (!M.onDemandList(ctx, screens[0]).some((it) => it.id === b.mediaId)) throw new HttpError(400, "invalid_request", "that film is not available on your TV");
    cmd.mediaId = String(b.mediaId);
  }
  for (const x of screens) pushCommand(x.id, cmd);
  // the audit trail notes that the guest used the remote: once per stay and kind every 10 minutes, not every press
  const k = `${a.scope.stayId}|${kind}`, t = tvAudited.get(k) || 0;
  if (Date.now() - t > 10 * 60000) {
    tvAudited.set(k, Date.now());
    if (tvAudited.size > 5000) tvAudited.delete(tvAudited.keys().next().value);
    await repo.audit(a.sub, "guest.tv_command", { propertyId: a.propertyId, roomId: a.scope.roomId, kind, screens: screens.length, ...(cmd.channelId ? { channelId: cmd.channelId } : {}), ...(cmd.mediaId ? { mediaId: cmd.mediaId } : {}) });
  }
  json(res, 200, { sent: screens.length });
}
const tvAudited = new Map(); // stay|kind -> when last written to the audit trail

async function tvSchedule(req, res, { id }) {
  const s = await screenAuth(req);
  const ctx = await M.guestContext(s.property_id);
  const ch = M.channelsFor(ctx, s).find((c) => c.id === id);
  if (!ch) throw new HttpError(404, "not_found");
  const now = Date.now();
  // from a little before now to 12 hours ahead, at most 400 entries (the player asks again before it runs out)
  // (what already finished is dropped first, so 400 short clips still reach well past now)
  const entries = M.scheduleFor(ctx, ch, now - 3600000, now + 12 * 3600000).filter((e) => e.end > now - 60000).slice(0, 400);
  const urls = {};
  for (const e of entries) if (!urls[e.mediaId]) { const it = ctx.items.get(e.mediaId); urls[e.mediaId] = { url: M.signedUrl(e.mediaId, 36 * 3600000), mime: it.mime, ...(M.thumbUrl(it) ? { thumbUrl: M.thumbUrl(it, 36 * 3600000) } : {}), ...infoOf(it) }; }
  json(res, 200, { channel: { id: ch.id, number: Number(ch.number), name: ch.name, kind: ch.kind }, entries: entries.map(shapeEntry), media: urls, serverTime: new Date(now).toISOString() });
}
/** What a guest sees about a title on the TV: one line of description, genre, year, length, rating. */
function infoOf(it) {
  return { description: it.description || "", genre: it.genre || "", year: it.year ?? null, rating: it.rating, durationSec: it.duration_s == null ? null : Number(it.duration_s),
    series: it.series || "", season: it.season ?? null, episode: it.episode ?? null };
}
// GET /v1/tv/guide   every channel this screen may show: what is on now, next, and the two after (no adverts)
async function tvGuide(req, res) {
  const s = await screenAuth(req);
  const ctx = await M.guestContext(s.property_id);
  const now = Date.now();
  const channels = M.channelsFor(ctx, s).map((c) => {
    const list = M.scheduleFor(ctx, c, now - 6 * 3600000, now + 8 * 3600000).filter((e) => e.kind !== "ad" && e.end > now);
    const out = (e) => (e ? { ...shapeEntry(e), ...infoOf(ctx.items.get(e.mediaId)) } : null);
    const cur = list[0] && list[0].start <= now ? list[0] : null;
    const rest = cur ? list.slice(1) : list;
    return { id: c.id, number: Number(c.number), name: c.name, kind: c.kind, live: !!c.live_path, description: c.description || "", now: out(cur), next: out(rest[0]), later: rest.slice(1, 3).map(out) };
  });
  json(res, 200, { channels, serverTime: new Date(now).toISOString() });
}
/** A title as the on-demand menu lists it (on the TV, with a playable link). */
const filmOut = (it, withUrl) => ({ id: it.id, kind: it.kind, title: it.title, ...infoOf(it), ...(withUrl ? { url: M.signedUrl(it.id, 8 * 3600000) } : {}), ...(M.thumbUrl(it) ? { thumbUrl: M.thumbUrl(it) } : {}) });
// GET /v1/tv/films   films on demand for this room TV (404 when the property has not switched them on)
async function tvFilms(req, res) {
  const s = await screenAuth(req);
  if (s.place !== "room" || !Number(s.guest_can_switch)) throw new HttpError(404, "not_found");
  const ctx = await M.guestContext(s.property_id);
  const list = M.onDemandList(ctx, s);
  if (!list.length) throw new HttpError(404, "not_found");
  json(res, 200, { films: list.slice(0, 300).map((it) => filmOut(it, true)), serverTime: nowIso() });
}
// POST /v1/tv/plays   { plays: [{ campaignId, at }] }   proof of play for adverts
async function tvPlays(req, res, _p, b) {
  const s = await screenAuth(req);
  if (!Array.isArray(b.plays) || b.plays.length > 50) throw new HttpError(400, "invalid_request", "plays must be a list (at most 50)");
  const valid = new Set((await db.all("SELECT id FROM ad_campaigns WHERE property_id = ?", [s.property_id])).map((r) => r.id));
  let n = 0;
  for (const p of b.plays) {
    const at = Date.parse(p && p.at);
    if (!p || !valid.has(p.campaignId) || !Number.isFinite(at) || at > Date.now() + 60000 || at < Date.now() - 86400000) continue;
    // one play per campaign per screen per 20 seconds: a stuck player cannot inflate the numbers
    const dup = await db.get("SELECT id FROM ad_plays WHERE screen_id = ? AND campaign_id = ? AND at > ? AND at < ?", [s.id, p.campaignId, new Date(at - 20000).toISOString(), new Date(at + 20000).toISOString()]);
    if (dup) continue;
    await db.run("INSERT INTO ad_plays (id, property_id, campaign_id, screen_id, at) VALUES (?, ?, ?, ?, ?)", [newId("ply"), s.property_id, p.campaignId, s.id, new Date(at).toISOString()]);
    n++;
  }
  json(res, 200, { recorded: n });
}

module.exports = {
  overview, library, scanFolder, uploadStart, uploadChunk, uploadFinish, uploadCancel, updateItem, removeItem, file, thumb, createChannel, updateChannel, removeChannel, setPlaylist, guide, addSlot, removeSlot,
  campaigns, createCampaign, updateCampaign, removeCampaign, createMessage, endMessage, listScreens, pairScreen, updateScreen, tuneScreens, removeScreen, saveSettings,
  tvPair, tvPairPoll, tvState, tvSchedule, tvGuide, tvFilms, tvPlays, tvLive, tvLiveFile, tvCommands, guestTv, guestTvCommand, guestWatch, staffWatch, pushCommand, PLACES,
  storeGet, storeSave, storeTest, convertGet,
};
