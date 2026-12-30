// Maiki Vision API: the property's CCTV.
//
// "vision.view" to watch cameras (every look is logged), "vision.events" to see, acknowledge and act on what the
// cameras saw and to save snapshots, "vision.setup" (plus a fresh sign-in) to add or change cameras and see the
// viewing log. Camera addresses and passwords are write-only: they are never sent back to any browser.
const scope = require("../lib/scope");
const db = require("../db/connection");
const repo = require("../db/repository");
const reqctx = require("../lib/reqctx");
const rl = require("../lib/ratelimit");
const VI = require("../lib/vision");
const secrets = require("../lib/secrets");
const { requireAuth } = require("../lib/auth");
const stepup = require("../lib/stepup");
const perms = require("../lib/permissions");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");
const { id: newId } = require("../lib/ids");
const tenant = require("../lib/tenant");
const relay = require("../lib/relay");
const CP = require("../lib/camprofiles");
const camsync = require("../lib/camsync");
const rtsp = require("../lib/rtsp");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const qs = (req) => new URL(req.url, "http://x").searchParams;
const nowIso = () => new Date().toISOString();
const publish = (pid) => { try { require("../lib/events").publish({ type: "vision", propertyId: pid }); } catch { /* optional */ } };
const KINDS = ["bullet", "dome", "ptz", "turret", "fisheye", "doorbell"];
const EVENT_KINDS = ["motion", "person", "vehicle", "after_hours", "offline", "online", "snapshot", "line", "tamper", "storage", "recording_stopped"];
const NO_PICTURE = new Set(["offline", "online", "storage", "recording_stopped"]); // events about the camera, not a moment it saw

function allowed(req, res, propertyId, perm) {
  const auth = requireAuth(req, res); if (!auth) return null;
  if (!perms.can(auth, perm)) throw new HttpError(403, "forbidden", perm === "vision.view" ? "your role cannot watch the cameras" : "your role cannot do this");
  if (propertyId && !scope.canReach(auth, propertyId)) throw new HttpError(404, "not_found");
  if (req.method === "POST" && perm === "vision.setup") stepup.requireFresh(auth);
  return auth;
}
async function owned(table, id, auth) {
  const row = await db.get(`SELECT * FROM ${table} WHERE id = ?${table === "cameras" ? " AND removed_at IS NULL" : ""}`, [String(id)]);
  if (!row || !scope.canReach(auth, row.property_id)) throw new HttpError(404, "not_found");
  return row;
}
const intIn = (v, lo, hi, field, fallback) => {
  if (v === undefined || v === null || v === "") { if (fallback !== undefined) return fallback; throw new HttpError(400, "invalid_request", `${field} is required`); }
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new HttpError(400, "invalid_request", `${field} must be a whole number from ${lo} to ${hi}`);
  return n;
};

// ------------------------------------------------------------------ shaping (no secrets ever)
// Staff see ticket numbers (T-0042) and people's names, never internal ids.
async function labelsFor(ticketIds, userIds) {
  const t = [...new Set(ticketIds.filter(Boolean))], u = [...new Set(userIds.filter(Boolean))];
  const nums = new Map(), names = new Map();
  if (t.length) for (const r of await db.all(`SELECT id, number FROM tickets WHERE id IN (${t.map(() => "?").join(",")})`, t)) nums.set(r.id, r.number);
  if (u.length) for (const r of await db.all(`SELECT id, name FROM users WHERE id IN (${u.map(() => "?").join(",")})`, u)) names.set(r.id, r.name);
  return { nums, names };
}
function shapeCamera(c, index, labels = { nums: new Map() }) {
  return {
    id: c.id, index, name: c.name, zone: c.zone, kind: c.kind, source: c.source, host: c.host || "", auth: c.auth, hasPassword: !!c.pass_sealed,
    make: c.make || "", model: c.model || "", resolution: c.resolution || "", recording: c.recording, retentionDays: Number(c.retention_days), watchAfterHours: !!Number(c.watch_after_hours),
    status: c.status, lastFrameAt: VI.iso(c.last_frame_at), lastError: c.last_error || "", offlineSince: VI.iso(c.offline_since), ticketId: c.ticket_id || null, ticketNumber: labels.nums.get(c.ticket_id) || null, position: Number(c.position),
    streamPath: c.stream_path || "", live: c.source === "simulated" || !!c.stream_path,
    // connected in the portal (make + address): the parts staff typed, never the sign-in or a UniFi share code
    connection: c.brand ? {
      brand: c.brand, device: c.device || "camera", channel: Number(c.channel || 1), stream: c.stream || "main", ip: c.rtsp_host || "", rtspPort: Number(c.rtsp_port || 554),
      transport: c.transport || "tcp", path: c.brand === "unifi" ? "" : openSealed(c.rtsp_path_sealed), stills: !!c.url_sealed, hasUser: !!c.user_sealed,
      codec: c.codec || "", videoSize: c.video_size || "", relayState: c.relay_state || "", relayError: c.relay_error || "",
    } : null,
  };
}
const shapeEvent = (e, names, labels = { nums: new Map(), names: new Map() }) => ({
  id: e.id, cameraId: e.camera_id, cameraName: names.get(e.camera_id) || "", kind: e.kind, severity: e.severity, at: VI.iso(e.at), detail: e.detail || "",
  hasFrame: !NO_PICTURE.has(e.kind), hasClip: !NO_PICTURE.has(e.kind) && e.kind !== "snapshot",
  byUser: e.by_user || null, ackAt: VI.iso(e.ack_at), ackBy: e.ack_by || null, ackByName: e.ack_by ? labels.names.get(e.ack_by) || "someone" : null,
  ticketId: e.ticket_id || null, ticketNumber: labels.nums.get(e.ticket_id) || null,
});
async function camerasOf(pid) {
  return db.all("SELECT * FROM cameras WHERE property_id = ? AND removed_at IS NULL ORDER BY position, created_at", [pid]);
}
const indexOf = (cams, id) => cams.findIndex((c) => c.id === id) + 1;

// ------------------------------------------------------------------ overview
// GET /v1/properties/:propertyId/vision
async function overview(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "vision.view"); if (!auth) return;
  await VI.ensureSettings(pid);
  const [cams, s] = await Promise.all([camerasOf(pid), VI.settings(pid)]);
  const since = new Date(Date.now() - 86400000).toISOString();
  const canEvents = perms.can(auth, "vision.events");
  const counts = canEvents ? await db.all("SELECT kind, COUNT(*) AS n FROM camera_events WHERE property_id = ? AND at >= ? GROUP BY kind", [pid, since]) : [];
  const unacked = canEvents ? await db.get("SELECT COUNT(*) AS n FROM camera_events WHERE property_id = ? AND ack_at IS NULL AND severity <> 'info' AND at >= ?", [pid, new Date(Date.now() - 7 * 86400000).toISOString()]) : null;
  const camLabels = await labelsFor(cams.map((c) => c.ticket_id), []);
  json(res, 200, {
    cameras: cams.map((c, i) => shapeCamera(c, i + 1, camLabels)),
    online: cams.filter((c) => c.status === "online").length, offline: cams.filter((c) => c.status === "offline").length,
    last24h: canEvents ? Object.fromEntries(EVENT_KINDS.map((k) => [k, Number(counts.find((c) => c.kind === k)?.n || 0)])) : null,
    needsAttention: unacked ? Number(unacked.n) : null,
    settings: { afterFrom: s.after_from, afterTo: s.after_to, offlineTicketMin: Number(s.offline_ticket_min), keepEventsDays: Number(s.keep_events_days) },
    simulated: cams.some((c) => c.source === "simulated"),
    can: { events: canEvents, setup: perms.can(auth, "vision.setup") },
  });
}

// ------------------------------------------------------------------ live pictures
const lastView = new Map(); // user|camera|what -> time logged (one log line per 10 minutes of watching the same thing)
// kind: live, playback (atTime = the moment watched, to 5 minutes) or clip (an event's clip)
async function logView(auth, cam, req, { kind = "live", atTime = null } = {}) {
  const at5 = atTime == null ? "" : String(Math.floor(atTime / 300000));
  const k = `${auth.sub}|${cam.id}|${kind}|${at5}`, t = lastView.get(k) || 0;
  if (Date.now() - t < 10 * 60000) return;
  lastView.set(k, Date.now());
  if (lastView.size > 5000) lastView.delete(lastView.keys().next().value);
  const moment = atTime == null ? null : new Date(atTime).toISOString();
  await db.run("INSERT INTO camera_views (id, property_id, camera_id, user_id, at, ip, kind, at_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [newId("cvw"), cam.property_id, cam.id, auth.sub, nowIso(), reqctx.clientIp(req) || null, kind, moment]);
  await repo.audit(auth.sub, kind === "live" ? "vision.viewed" : kind === "playback" ? "vision.playback_viewed" : "vision.clip_viewed", { propertyId: cam.property_id, cameraId: cam.id, camera: cam.name, ...(moment ? { moment } : {}) });
}
function sendImage(res, body, mime) {
  res.statusCode = 200;
  res.setHeader("Content-Type", mime);
  res.setHeader("Cache-Control", "no-store");
  // a drawn picture is SVG: nothing in it may run or load, even if opened on its own
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; sandbox");
  res.end(body);
}
// GET /v1/vision/cameras/:id/frame?at=   (at: a moment in the past, for playing back a simulated camera)
async function frame(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const cam = await owned("cameras", id, auth);
  allowed(req, res, cam.property_id, "vision.view");
  const cams = await camerasOf(cam.property_id);
  const atQ = qs(req).get("at");
  if (atQ) {
    const t = pastMoment(cam, atQ);
    if (cam.source !== "simulated") throw new HttpError(404, "not_found", "this camera's recordings play as video (playback)");
    if (VI.simOffline(cam, t)) throw new HttpError(404, "not_found", "nothing was recorded at that moment (the camera was offline)");
    await logView(auth, cam, req, { kind: "playback", atTime: t });
    return sendImage(res, Buffer.from(VI.renderFrame(cam, t, { index: indexOf(cams, cam.id) })), "image/svg+xml");
  }
  const f = await VI.frameOf(cam, { index: indexOf(cams, cam.id) });
  if (f.error) throw new HttpError(503, "camera_offline", f.error);
  await logView(auth, cam, req);
  sendImage(res, f.body, f.mime);
}
// POST /v1/vision/cameras/:id/snapshot   { note? }   keeps this moment as evidence
async function snapshot(req, res, { id }, b) {
  const auth = requireAuth(req, res); if (!auth) return;
  const cam = await owned("cameras", id, auth);
  allowed(req, res, cam.property_id, "vision.events");
  const note = V.text(b.note, { field: "note", max: 200 });
  const now = Date.now();
  const f = await VI.frameOf(cam, { now });
  if (f.error) throw new HttpError(503, "camera_offline", f.error);
  const evId = await VI.addEvent(cam, "snapshot", { at: f.at || now, detail: note || "Snapshot saved", by: auth.sub });
  if (cam.source !== "simulated") {
    const saved = VI.saveFrameFile(evId, f.body, f.mime);
    await db.run("UPDATE camera_events SET frame_key = ?, frame_sha = ? WHERE id = ?", [saved.key, saved.sha, evId]);
  }
  await repo.audit(auth.sub, "vision.snapshot_saved", { propertyId: cam.property_id, cameraId: cam.id, eventId: evId, note });
  publish(cam.property_id);
  json(res, 201, { id: evId });
}

// ------------------------------------------------------------------ live video, recordings, playback
const LIVE_TTL = 30 * 60000, SEGMENT_TTL = 3 * 60000, CLIP_TTL = 15 * 60000;
const DAY = 86400000, TZ_MS = 3 * 3600000; // the property's day (East Africa Time)
/** A moment that may be watched back: not in the future, and within what the camera keeps. */
function pastMoment(cam, v) {
  const t = typeof v === "number" ? v : Date.parse(String(v));
  if (!Number.isFinite(t)) throw new HttpError(400, "invalid_request", "give the moment as a date and time");
  if (t > Date.now() + 1000) throw new HttpError(400, "invalid_request", "that moment has not happened yet");
  if (t < Date.now() - Number(cam.retention_days || 30) * DAY) throw new HttpError(404, "not_found", `this camera keeps ${Number(cam.retention_days || 30)} days of recordings`);
  return t;
}
/** The property's relay, or why there is none to use. */
async function relayOf(pid) {
  try { const t = await tenant.system(() => relay.target(pid)); if (t) return t; } catch (e) { throw new HttpError(503, "relay_unavailable", e.message); }
  throw new HttpError(503, "relay_unavailable", "no site relay is set for this property");
}
const streamLink = (p) => `/v1/vision/stream/${relay.sign(p, p.f && p.f.endsWith(".m3u8") ? LIVE_TTL : SEGMENT_TTL)}`;
// GET /v1/vision/cameras/:id/live   how to watch this camera live
async function live(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const cam = await owned("cameras", id, auth);
  allowed(req, res, cam.property_id, "vision.view");
  if (cam.source === "simulated") { await logView(auth, cam, req); return json(res, 200, { kind: "sim", fps: 2, simulated: true }); }
  if (!cam.stream_path) return json(res, 200, { kind: "still", reason: "this camera sends still pictures only: give it a stream on the site relay for live video" });
  await relayOf(cam.property_id);
  await logView(auth, cam, req);
  json(res, 200, { kind: "hls", url: streamLink({ k: "cam", p: cam.property_id, c: cam.id, s: cam.stream_path, f: "index.m3u8", u: auth.sub }), expiresInSec: LIVE_TTL / 1000 });
}
// GET /v1/vision/stream/:token   one file of a live stream (a signed link: <video> sends no sign-in)
async function stream(req, res, { token }) {
  const p = relay.verify(token);
  if (!p || p.k !== "cam" || !relay.validPath(p.s) || !relay.validFile(p.f) || (p.q != null && !relay.validSession(p.q))) throw new HttpError(403, "forbidden", "this link is not valid or has expired");
  if (p.f.endsWith(".m3u8")) { // still the same camera, still on this stream? (checked on every playlist refresh)
    const cam = await tenant.system(() => db.get("SELECT id FROM cameras WHERE id = ? AND property_id = ? AND stream_path = ? AND removed_at IS NULL", [p.c, p.p, p.s]));
    if (!cam) throw new HttpError(404, "not_found");
  }
  await sendStreamFile(res, p, streamLink, qs(req));
}
async function sendStreamFile(res, p, linkOf, params = null) {
  const t = await relayOf(p.p);
  let f;
  // q: the relay's own viewer session (MediaMTX 1.23), kept inside the signed link for the files that follow
  try { f = await relay.hlsFile(t, p.s, p.f, (name, q) => linkOf({ ...p, f: name, ...(q ? { q } : {}) }), params, p.q ?? null); } catch (e) { throw new HttpError(502, "relay_error", e.message); }
  if (f.status !== 200) throw new HttpError(404, "not_found", "the stream is not running");
  res.statusCode = 200;
  res.setHeader("Content-Type", f.type);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; sandbox");
  res.end(f.body);
}
// Recorded spans of a simulated camera: every minute it was not offline.
function simSpans(cam, from, to) {
  const out = [];
  for (let t = Math.floor(from / 60000) * 60000; t < to; t += 60000) {
    const end = Math.min(t + 60000, to);
    if (VI.simOffline(cam, t)) continue;
    const last = out[out.length - 1];
    if (last && last.start + last.secs * 1000 >= Math.max(t, from)) last.secs = (end - last.start) / 1000;
    else out.push({ start: Math.max(t, from), secs: (end - Math.max(t, from)) / 1000 });
  }
  return out;
}
// GET /v1/vision/cameras/:id/recordings?day=YYYY-MM-DD   what was recorded that day (property time)
async function recordings(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const cam = await owned("cameras", id, auth);
  allowed(req, res, cam.property_id, "vision.view");
  const keep = Number(cam.retention_days || 30);
  const today = new Date(Date.now() + TZ_MS).toISOString().slice(0, 10);
  const day = qs(req).get("day") || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day))) throw new HttpError(400, "invalid_request", "day must be YYYY-MM-DD");
  const from = Date.parse(`${day}T00:00:00Z`) - TZ_MS, now = Date.now();
  const earliest = now - keep * DAY;
  if (from > now) throw new HttpError(400, "invalid_request", "that day has not happened yet");
  if (from + DAY < earliest) throw new HttpError(404, "not_found", `this camera keeps ${keep} days of recordings`);
  const a = Math.max(from, earliest), b = Math.min(from + DAY, now);
  let spans = [];
  if (cam.source === "simulated") spans = simSpans(cam, a, b);
  else if (cam.stream_path) {
    const t = await relayOf(cam.property_id);
    try { spans = (await relay.recordings(t, cam.stream_path, a, b)).map((s) => ({ start: Math.max(s.start, a), secs: Math.max(0, Math.min(s.start + s.secs * 1000, b) - Math.max(s.start, a)) / 1000 })).filter((s) => s.secs > 0); }
    catch (e) { throw new HttpError(502, "relay_error", e.message); }
  }
  json(res, 200, { day, from: new Date(from).toISOString(), to: new Date(from + DAY).toISOString(), earliest: new Date(earliest).toISOString(), retentionDays: keep, simulated: cam.source === "simulated", recorded: cam.source === "simulated" || !!cam.stream_path,
    spans: spans.map((s) => ({ start: new Date(s.start).toISOString(), secs: Math.round(s.secs) })) });
}
const secsOf = (v, fallback) => { const n = v == null || v === "" ? fallback : Number(v); if (!Number.isInteger(n) || n < 1 || n > 900) throw new HttpError(400, "invalid_request", "secs must be a whole number from 1 to 900"); return n; };
const clipLink = (p) => `/v1/vision/clip/${relay.sign(p, CLIP_TTL)}`;
// GET /v1/vision/cameras/:id/playback?start=&secs=   watch a stretch of the recording
async function playback(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const cam = await owned("cameras", id, auth);
  allowed(req, res, cam.property_id, "vision.view");
  const q = qs(req), start = pastMoment(cam, q.get("start")), secs = secsOf(q.get("secs"), 60);
  await logView(auth, cam, req, { kind: "playback", atTime: start });
  if (cam.source === "simulated") return json(res, 200, { kind: "sim", start: new Date(start).toISOString(), secs, fps: 2, simulated: true });
  if (!cam.stream_path) throw new HttpError(404, "not_found", "this camera is not recorded: give it a stream on the site relay");
  await relayOf(cam.property_id);
  json(res, 200, { kind: "mp4", start: new Date(start).toISOString(), secs, url: clipLink({ k: "rec", p: cam.property_id, c: cam.id, s: cam.stream_path, start, secs, u: auth.sub }) });
}
// GET /v1/vision/clip/:token   a stretch of a recording as MP4 (a signed link)
async function clip(req, res, { token }) {
  const p = relay.verify(token);
  if (!p || p.k !== "rec" || !relay.validPath(p.s) || !Number.isFinite(p.start) || !Number.isInteger(p.secs) || p.secs < 1 || p.secs > 900) throw new HttpError(403, "forbidden", "this link is not valid or has expired");
  const t = await relayOf(p.p);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; sandbox");
  let ok;
  try { ok = await relay.streamClip(t, p.s, p.start, p.secs, res); } catch (e) { if (res.headersSent) return res.destroy(); throw new HttpError(502, "relay_error", e.message); }
  if (!ok) throw new HttpError(404, "not_found", "nothing was recorded then");
}
// An event's clip may be watched by anyone allowed to see the property's events, or (when the event was put on a
// ticket) by anyone who may see that ticket: a dispatched technician sees that clip, never the cameras.
async function clipAccess(req, res, id) {
  const auth = requireAuth(req, res); if (!auth) return null;
  if (auth.role === "guest") throw new HttpError(404, "not_found");
  const e = await tenant.system(() => db.get("SELECT * FROM camera_events WHERE id = ?", [String(id)]));
  if (!e || NO_PICTURE.has(e.kind) || e.kind === "snapshot") throw new HttpError(404, "not_found");
  let ok = perms.can(auth, "vision.events") && scope.canReach(auth, e.property_id);
  if (!ok && e.ticket_id) {
    const sup = require("../db/support");
    const tk = await sup.getTicket(e.ticket_id); // row-level security applies: a ticket out of reach is not found
    ok = !!(tk && sup.accessFor(auth, tk, await sup.membershipsOf(auth.sub)).view);
  }
  if (!ok) throw new HttpError(404, "not_found");
  const cam = await tenant.system(() => db.get("SELECT * FROM cameras WHERE id = ?", [e.camera_id]));
  if (!cam) throw new HttpError(404, "not_found");
  const at = Date.parse(VI.iso(e.at));
  const start = e.clip_start ? Date.parse(VI.iso(e.clip_start)) : at - 10000;
  return { auth, e, cam, start, secs: Number(e.clip_secs || 30) };
}
// GET /v1/vision/events/:id/clip   how to watch the clip around this event
async function eventClip(req, res, { id }) {
  const c = await clipAccess(req, res, id); if (!c) return;
  await tenant.system(() => logView(c.auth, c.cam, req, { kind: "clip", atTime: c.start }));
  const base = { start: new Date(c.start).toISOString(), secs: c.secs, at: VI.iso(c.e.at), camera: c.cam.name, detail: c.e.detail || c.e.kind };
  if (c.cam.source === "simulated") return json(res, 200, { ...base, kind: "sim", fps: 2, simulated: true });
  if (!c.cam.stream_path) throw new HttpError(404, "not_found", "this camera is not recorded");
  await relayOf(c.cam.property_id);
  json(res, 200, { ...base, kind: "mp4", url: clipLink({ k: "rec", p: c.cam.property_id, c: c.cam.id, s: c.cam.stream_path, start: c.start, secs: c.secs, u: c.auth.sub }) });
}
// GET /v1/vision/events/:id/clip/frame?at=   one picture of a simulated camera's clip (only inside the clip)
async function eventClipFrame(req, res, { id }) {
  const c = await clipAccess(req, res, id); if (!c) return;
  if (c.cam.source !== "simulated") throw new HttpError(404, "not_found");
  const t = Date.parse(String(qs(req).get("at") || ""));
  if (!Number.isFinite(t) || t < c.start || t > c.start + c.secs * 1000) throw new HttpError(400, "invalid_request", "that moment is outside this clip");
  sendImage(res, Buffer.from(VI.renderFrame(c.cam, t, { index: 1 })), "image/svg+xml");
}

// ------------------------------------------------------------------ the site relay (setup)
async function relayCams(pid) {
  return (await camerasOf(pid)).filter((c) => c.stream_path).map((c) => ({ id: c.id, name: c.name, streamPath: c.stream_path, status: c.status }));
}
// GET /v1/properties/:propertyId/vision/relay
async function relayGet(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "vision.setup"); if (!auth) return;
  json(res, 200, { relay: relay.shape(await relay.row(pid), await relay.simulated(pid)), cameras: await relayCams(pid), ports: relay.PORTS });
}
// POST /v1/properties/:propertyId/vision/relay   { url, token? } (token: leave out or "" to keep, null to clear)   or { remove: true }
async function relaySave(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "vision.setup"); if (!auth) return;
  if (b.remove === true) {
    await relay.remove(pid);
    await repo.audit(auth.sub, "vision.relay_removed", { propertyId: pid });
    publish(pid);
    return json(res, 200, { relay: relay.shape(null, await relay.simulated(pid)) });
  }
  const url = V.text(b.url, { field: "url", min: 8, max: 200, required: true });
  const token = b.token === null ? null : b.token === undefined ? undefined : V.text(b.token, { field: "token", max: 200 });
  if (token && token.length < 16) throw new HttpError(400, "invalid_request", "the relay password must be at least 16 characters");
  let host;
  try { host = await relay.save(pid, { url, token }, auth.sub); } catch (e) { throw new HttpError(400, "invalid_request", e.message); }
  await repo.audit(auth.sub, "vision.relay_saved", { propertyId: pid, host, passwordChanged: token !== undefined && token !== "" });
  // cameras connected here go onto the (new) relay at once, not at the next health check
  try { const t = await relay.target(pid); if (t) await camsync.reconcile(pid, t); } catch { /* shown on each camera; retried every check */ }
  publish(pid);
  json(res, 200, { relay: relay.shape(await relay.row(pid), false) });
}
// POST /v1/properties/:propertyId/vision/relay/test   { url?, token? }   try the address (or the saved one)
async function relayTest(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "vision.setup"); if (!auth) return;
  const hit = rl.hit(`relay-test:${auth.sub}`, 20, 60000);
  if (!hit.allowed) throw new HttpError(429, "rate_limited", "too many tests; wait a minute");
  const saved = await relay.row(pid);
  let t;
  try {
    if (b.url) {
      const url = V.text(b.url, { field: "url", max: 200 });
      const r = await relay.resolve(url);
      // the saved password only ever goes to the saved relay's own address
      const token = b.token ? V.text(b.token, { field: "token", max: 200 }) : saved && saved.host === r.url.host ? (await relay.target(pid)).token : "";
      t = { ...r, token };
    } else {
      t = await relay.target(pid);
      if (!t) throw new Error("type the relay's address");
    }
    const started = Date.now();
    const list = await relay.paths(t);
    if (!b.url || (saved && saved.host === t.url.host)) await relay.noteCheck(pid, true);
    await repo.audit(auth.sub, "vision.relay_tested", { propertyId: pid, ok: true, host: t.url.host });
    json(res, 200, { ok: true, ms: Date.now() - started, streams: [...list].slice(0, 200).map(([name, v]) => ({ name, ready: v.ready })) });
  } catch (e) {
    if (saved && (!b.url || (t && saved.host === t.url.host))) await relay.noteCheck(pid, false, e.message);
    await repo.audit(auth.sub, "vision.relay_tested", { propertyId: pid, ok: false, reason: e.message });
    json(res, 200, { ok: false, reason: e.message });
  }
}
// POST /v1/vision/relay/:propertyId/report   from the property's box: events and disk use, signed with its password
//   headers  X-Maiki-Timestamp: unix seconds   X-Maiki-Signature: hex HMAC-SHA256(password, "<timestamp>.<body>")
//   body     { events: [{ id, camera: "<stream path>", kind: motion|person|vehicle|line|tamper, at, detail? }], diskPct? }
async function relayReport(req, res, { propertyId: pid }, b, rawBody) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid)) throw new HttpError(404, "not_found");
  // Per sender before the signature check (forged reports from elsewhere can't use up the box's allowance), and per
  // property only for reports that are really signed.
  const ip = require("../lib/reqctx").clientIp(req);
  if (!rl.hit(`relay-report-from:${pid}:${ip}`, 240, 60000).allowed) throw new HttpError(429, "rate_limited", "too many reports");
  const out = await tenant.system(async () => {
    const why = await relay.checkReport(pid, req.headers["x-maiki-timestamp"], req.headers["x-maiki-signature"], rawBody || "");
    if (why) {
      await repo.audit("system", "vision.relay_report_refused", { propertyId: pid, reason: why });
      throw new HttpError(401, "unauthorized", "report not accepted");
    }
    if (!rl.hit(`relay-report:${pid}`, 120, 60000).allowed) throw new HttpError(429, "rate_limited", "too many reports");
    const r = await VI.ingestReport(pid, b || {});
    await db.run("UPDATE site_relays SET reported_at = ?, status = 'online' WHERE property_id = ?", [nowIso(), pid]);
    return r;
  });
  json(res, 200, out);
}

// ------------------------------------------------------------------ events
// GET /v1/properties/:propertyId/vision/events?camera=&kind=&open=1&limit=&before=
async function events(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "vision.events"); if (!auth) return;
  const q = qs(req);
  const where = ["property_id = ?"], params = [pid];
  if (q.get("camera")) { where.push("camera_id = ?"); params.push(q.get("camera")); }
  const kinds = (q.get("kind") || "").split(",").filter((k) => EVENT_KINDS.includes(k));
  if (kinds.length) { where.push(`kind IN (${kinds.map(() => "?").join(",")})`); params.push(...kinds); }
  if (q.get("open") === "1") where.push("ack_at IS NULL AND severity <> 'info'");
  if (q.get("before")) { const t = Date.parse(q.get("before")); if (Number.isFinite(t)) { where.push("at < ?"); params.push(new Date(t).toISOString()); } }
  const limit = Math.max(1, Math.min(300, Number(q.get("limit")) || 100));
  const [rows, cams] = await Promise.all([db.all(`SELECT * FROM camera_events WHERE ${where.join(" AND ")} ORDER BY at DESC LIMIT ${limit + 1}`, params), camerasOf(pid)]);
  const names = new Map(cams.map((c) => [c.id, c.name]));
  // the camera may have been removed since: still name it
  for (const r of rows) if (!names.has(r.camera_id)) { const c = await db.get("SELECT name FROM cameras WHERE id = ?", [r.camera_id]); names.set(r.camera_id, c ? `${c.name} (removed)` : "Removed camera"); }
  const page = rows.slice(0, limit);
  const labels = await labelsFor(page.map((e) => e.ticket_id), page.map((e) => e.ack_by));
  json(res, 200, { events: page.map((e) => shapeEvent(e, names, labels)), more: rows.length > limit });
}
// GET /v1/vision/events/:id/frame   the picture of that moment
async function eventFrame(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const e = await owned("camera_events", id, auth);
  allowed(req, res, e.property_id, "vision.events");
  const cam = await db.get("SELECT * FROM cameras WHERE id = ?", [e.camera_id]);
  if (e.frame_key) {
    const b = VI.readFrameFile(e.frame_key, e.frame_sha);
    if (!b) throw new HttpError(404, "not_found", "the saved picture is missing or was changed on disk");
    return sendImage(res, b, e.frame_key.endsWith(".png") ? "image/png" : "image/jpeg");
  }
  if (!cam || cam.source !== "simulated" || NO_PICTURE.has(e.kind)) throw new HttpError(404, "not_found", "no picture was kept for this event");
  const cams = await db.all("SELECT id FROM cameras WHERE property_id = ? AND removed_at IS NULL ORDER BY position, created_at", [e.property_id]);
  sendImage(res, Buffer.from(VI.renderFrame(cam, Date.parse(VI.iso(e.at)), { index: indexOf(cams, cam.id) || 1 })), "image/svg+xml");
}
// POST /v1/vision/events/:id/ack
async function ack(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const e = await owned("camera_events", id, auth);
  allowed(req, res, e.property_id, "vision.events");
  if (!e.ack_at) await db.run("UPDATE camera_events SET ack_at = ?, ack_by = ? WHERE id = ?", [nowIso(), auth.sub, e.id]);
  await repo.audit(auth.sub, "vision.event_acknowledged", { propertyId: e.property_id, eventId: e.id, kind: e.kind });
  publish(e.property_id);
  json(res, 200, { ok: true });
}
// POST /v1/properties/:propertyId/vision/events/ack-all
async function ackAll(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "vision.events"); if (!auth) return;
  const r = await db.run("UPDATE camera_events SET ack_at = ?, ack_by = ? WHERE property_id = ? AND ack_at IS NULL AND severity <> 'info'", [nowIso(), auth.sub, pid]);
  await repo.audit(auth.sub, "vision.events_acknowledged", { propertyId: pid, count: r.changes || 0 });
  publish(pid);
  json(res, 200, { acknowledged: r.changes || 0 });
}
// POST /v1/vision/events/:id/ticket   { priority? }   a CCTV ticket that points at this event
async function ticket(req, res, { id }, b) {
  const auth = requireAuth(req, res); if (!auth) return;
  const e = await owned("camera_events", id, auth);
  allowed(req, res, e.property_id, "vision.events");
  if (!perms.can(auth, "tickets.raise")) throw new HttpError(403, "forbidden", "your role cannot raise tickets");
  if (e.ticket_id) { const t = await db.get("SELECT number FROM tickets WHERE id = ?", [e.ticket_id]); return json(res, 200, { ticketId: e.ticket_id, ticketNumber: t ? t.number : null, existing: true }); }
  const priority = V.oneOf(b.priority, ["P1", "P2", "P3", "P4"], { field: "priority", fallback: e.severity === "critical" ? "P2" : "P3" });
  if (priority === "P1" && !perms.can(auth, "tickets.urgent")) throw new HttpError(403, "forbidden", "your role cannot raise P1 tickets");
  const cam = await db.get("SELECT name, zone FROM cameras WHERE id = ?", [e.camera_id]);
  const sup = require("../db/support");
  const when = new Date(VI.iso(e.at)).toLocaleString("en-GB", { timeZone: "Africa/Nairobi", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const tk = await sup.createTicket({ propertyId: e.property_id, category: "cctv", channel: "app", requesterId: auth.sub, priority,
    title: `CCTV: ${e.detail || e.kind} at ${cam ? cam.name : "camera"}`.slice(0, 120),
    description: `${e.detail || e.kind} seen by the ${cam ? `${cam.name} camera (${cam.zone.replace("_", " ")})` : "camera"} on ${when}.\nEvent ${e.id} in Maiki Vision.` });
  await db.run("UPDATE camera_events SET ticket_id = ?, ack_at = COALESCE(ack_at, ?), ack_by = COALESCE(ack_by, ?) WHERE id = ?", [tk.id, nowIso(), auth.sub, e.id]);
  await repo.audit(auth.sub, "vision.ticket_raised", { propertyId: e.property_id, eventId: e.id, ticketId: tk.id });
  publish(e.property_id);
  json(res, 201, { ticketId: tk.id, ticketNumber: tk.number });
}

// ------------------------------------------------------------------ cameras (setup)
const openSealed = (v) => { if (!v) return ""; try { return secrets.open(v); } catch { return ""; } };
/**
 * A camera's connection from the form: { brand, device, channel, stream, ip, rtspPort, httpPort, transport, path,
 * address (UniFi), stills }. Returns the parts to store, with the stream path chosen from the make's addresses.
 */
async function connectionFields(c, old = {}) {
  if (!c || typeof c !== "object" || Array.isArray(c)) throw new HttpError(400, "invalid_request", "connection must be an object");
  const brand = V.oneOf(c.brand, CP.BRANDS, { field: "connection.brand" });
  const prof = CP.PROFILES[brand];
  const port = (v, d, field) => (v === undefined || v === null || v === "" ? d : intIn(v, 1, 65535, field));
  const out = {
    brand, device: prof.nvr && c.device === "nvr" ? "nvr" : "camera",
    channel: c.channel === undefined ? Number(old.channel || 1) : intIn(c.channel, 1, 256, "connection.channel"),
    stream: c.stream === undefined ? old.stream || "main" : V.oneOf(c.stream, ["main", "sub"], { field: "connection.stream" }),
    transport: c.transport === undefined ? old.transport || "tcp" : V.oneOf(c.transport, ["tcp", "udp", "automatic"], { field: "connection.transport" }),
    rtspPort: port(c.rtspPort, Number(old.rtsp_port || 554), "connection.rtspPort"),
    httpPort: port(c.httpPort, 80, "connection.httpPort"),
    ip: "", path: "",
  };
  if (prof.pasted) {
    if (c.address === undefined || c.address === "") {
      if (old.brand !== "unifi" || !old.rtsp_path_sealed) throw new HttpError(400, "invalid_request", "paste the camera's RTSP address from UniFi Protect");
      out.ip = old.rtsp_host; out.rtspPort = Number(old.rtsp_port); out.path = openSealed(old.rtsp_path_sealed);
    } else {
      let u; try { u = CP.fromUnifi(V.text(c.address, { field: "connection.address", max: 300 })); } catch (e) { throw new HttpError(400, "invalid_request", e.message); }
      out.ip = u.host; out.rtspPort = u.port; out.path = u.path;
    }
  } else {
    out.ip = V.text(c.ip === undefined ? old.rtsp_host : c.ip, { field: "connection.ip", min: 3, max: 253, required: true }).trim();
    const want = c.path === undefined ? (old.brand === brand ? openSealed(old.rtsp_path_sealed) : "") : V.text(c.path, { field: "connection.path", max: 200 }).trim();
    if (prof.custom) {
      if (!want) throw new HttpError(400, "invalid_request", "type the stream path from the camera's manual, such as /stream1");
      out.path = want.startsWith("/") ? want : `/${want}`;
    } else {
      // the make decides the address; a path found by "Test connection" is kept when it is one of the make's own
      const list = CP.candidates(out);
      out.path = want && list.includes(want) ? want : list[0];
    }
    if (!CP.validStreamPath(out.path)) throw new HttpError(400, "invalid_request", "that stream path has characters a camera address cannot have");
  }
  try { await rtsp.resolveHost(out.ip); } catch (e) { throw new HttpError(400, "invalid_request", e.message); }
  // still pictures straight from the camera, where the maker has a picture address (off: live video only)
  const snap = CP.snapshotPath(out);
  out.stillsUrl = snap && c.stills !== false ? `http://${out.ip.includes(":") ? `[${out.ip}]` : out.ip}${out.httpPort === 80 ? "" : `:${out.httpPort}`}${snap}` : null;
  out.stillsAuth = prof.auth === "none" ? "none" : prof.auth;
  return out;
}
async function cameraFields(b, old = {}) {
  const source = b.source === undefined ? old.source : V.oneOf(b.source, ["simulated", "snapshot"], { field: "source" });
  const f = {
    name: b.name === undefined ? old.name : V.text(b.name, { field: "name", min: 1, max: 60, required: true }),
    zone: b.zone === undefined ? old.zone : V.oneOf(b.zone, VI.ZONES, { field: "zone (cameras are never placed in guest rooms)" }),
    kind: b.kind === undefined ? old.kind || "dome" : V.oneOf(b.kind, KINDS, { field: "kind" }),
    source,
    make: b.make === undefined ? old.make || "" : V.text(b.make, { field: "make", max: 40 }),
    model: b.model === undefined ? old.model || "" : V.text(b.model, { field: "model", max: 60 }),
    resolution: b.resolution === undefined ? old.resolution || "" : V.text(b.resolution, { field: "resolution", max: 20 }),
    recording: b.recording === undefined ? old.recording || "motion" : V.oneOf(b.recording, ["continuous", "motion", "off"], { field: "recording" }),
    retention: b.retentionDays === undefined ? Number(old.retention_days || 30) : intIn(b.retentionDays, 1, 365, "retentionDays"),
    watch: b.watchAfterHours === undefined ? Number(old.watch_after_hours || 0) : b.watchAfterHours ? 1 : 0,
    auth: b.auth === undefined ? old.auth || "none" : V.oneOf(b.auth, ["none", "basic", "digest"], { field: "auth" }),
    streamPath: b.streamPath === undefined ? old.stream_path || "" : b.streamPath === "" || b.streamPath === null ? "" : (() => {
      const p = V.text(b.streamPath, { field: "streamPath", max: 100 });
      if (!relay.validPath(p)) throw new HttpError(400, "invalid_request", "streamPath is the camera's name on the site relay: letters, digits, - and _, such as gate or cameras/gate");
      return p;
    })(),
    urlSealed: old.url_sealed || null, userSealed: old.user_sealed || null, passSealed: old.pass_sealed || null, host: old.host || "",
  };
  if (f.streamPath && /^maiki(-test)?\//.test(f.streamPath) && f.streamPath !== old.stream_path) throw new HttpError(400, "invalid_request", "stream names starting with maiki/ are kept for cameras connected here");
  f.conn = old.brand ? { keep: true } : null;
  if (source === "snapshot" && b.connection === null) f.conn = null;
  if (source === "snapshot" && b.connection) {
    const c = await connectionFields(b.connection, old);
    // a saved user name and password belong to the old camera: never sent to a new address unless retyped
    if (old.rtsp_host && c.ip !== old.rtsp_host && old.pass_sealed && !CP.PROFILES[c.brand].pasted && (b.password === undefined || b.password === "")) throw new HttpError(400, "invalid_request", "the camera's address changed: type its password again");
    f.conn = c;
    if (c.stillsUrl) { b = { ...b, url: c.stillsUrl }; f.auth = c.stillsAuth; }
    else { b = { ...b, url: undefined }; f.urlSealed = null; f.host = ""; }
    if (old.rtsp_host && c.ip !== old.rtsp_host && b.username === undefined) f.userSealed = null;
    if (CP.PROFILES[c.brand].pasted) { f.userSealed = null; f.passSealed = null; f.auth = "none"; }
  }
  if (source === "snapshot") {
    if (b.url !== undefined) {
      const url = V.text(b.url, { field: "url", min: 8, max: 400, required: true });
      try { await VI.resolveCamera(url); } catch (e) { throw new HttpError(400, "invalid_request", e.message); }
      const host = new URL(url).host;
      // A saved user name and password belong to the old address: never send them to a new one unless retyped.
      if (old.host && host !== old.host) {
        if (old.pass_sealed && (b.password === undefined || b.password === "")) throw new HttpError(400, "invalid_request", "the camera's address changed: type its password again");
        if (b.username === undefined) f.userSealed = null;
      }
      f.urlSealed = secrets.seal(url); f.host = host;
    }
    if (f.conn && CP.PROFILES[f.conn.brand || old.brand]?.pasted) { f.userSealed = null; f.passSealed = null; }
    if (!f.conn && relay.isManaged(f.streamPath)) f.streamPath = ""; // no longer connected here: its maiki/ stream goes
    if (!f.urlSealed && !f.streamPath && !f.conn) throw new HttpError(400, "invalid_request", "a camera needs its snapshot address (e.g. http://192.168.1.64/ISAPI/Streaming/channels/101/picture) or its stream on the site relay");
    if (b.username !== undefined) f.userSealed = b.username ? secrets.seal(V.text(b.username, { field: "username", max: 64 })) : null;
    if (b.password !== undefined && b.password !== "") f.passSealed = secrets.seal(V.text(b.password, { field: "password", max: 128 }));
    if (b.password === null) f.passSealed = null;
  } else { f.urlSealed = null; f.userSealed = null; f.passSealed = null; f.host = ""; f.auth = "none"; f.streamPath = ""; f.conn = null; }
  return f;
}
/** Store a camera's connection (or clear it) and give it its relay stream; then put it on the relay. */
async function saveConnection(camId, f, old = {}) {
  const wasManaged = !!old.brand && relay.isManaged(old.stream_path || "");
  if (f.conn && !f.conn.keep) {
    const c = f.conn, name = camsync.streamName(camId);
    const changed = !old.brand || c.ip !== old.rtsp_host || c.path !== openSealed(old.rtsp_path_sealed) || c.rtspPort !== Number(old.rtsp_port);
    await db.run(`UPDATE cameras SET brand = ?, device = ?, channel = ?, stream = ?, rtsp_host = ?, rtsp_port = ?, rtsp_path_sealed = ?, transport = ?, stream_path = ?, relay_state = 'pending', relay_error = ''${changed ? ", codec = '', video_size = ''" : ""} WHERE id = ?`,
      [c.brand, c.device, c.channel, c.stream, c.ip, c.rtspPort, secrets.seal(c.path), c.transport, name, camId]);
  } else if (!f.conn && old.brand) {
    await db.run("UPDATE cameras SET brand = '', rtsp_host = '', rtsp_path_sealed = NULL, codec = '', video_size = '', relay_state = '', relay_error = '', stream_path = CASE WHEN stream_path LIKE 'maiki/%' THEN '' ELSE stream_path END WHERE id = ?", [camId]);
  }
  const cam = await db.get("SELECT * FROM cameras WHERE id = ?", [camId]);
  if (wasManaged && !camsync.managed(cam)) await camsync.drop(cam.property_id, old.stream_path);
  if (camsync.managed(cam)) await camsync.push(cam);
}
async function pathFree(pid, streamPath, exceptId = null) {
  if (!streamPath) return;
  const r = await db.get("SELECT id FROM cameras WHERE property_id = ? AND stream_path = ? AND removed_at IS NULL", [pid, streamPath]);
  if (r && r.id !== exceptId) throw new HttpError(409, "conflict", `another camera already uses the stream ${streamPath}`);
}
// POST /v1/properties/:propertyId/vision/cameras
async function createCamera(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "vision.setup"); if (!auth) return;
  const n = await db.get("SELECT COUNT(*) AS n FROM cameras WHERE property_id = ? AND removed_at IS NULL", [pid]);
  if (Number(n.n) >= 256) throw new HttpError(400, "invalid_request", "at most 256 cameras per property");
  const f = await cameraFields({ source: "snapshot", ...b });
  await pathFree(pid, f.streamPath);
  const id = newId("cam");
  await db.run(`INSERT INTO cameras (id, property_id, name, zone, kind, source, url_sealed, auth, user_sealed, pass_sealed, host, make, model, resolution, recording, retention_days, watch_after_hours, status, position, created_at, created_by, stream_path)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?, ?, ?)`,
    [id, pid, f.name, f.zone, f.kind, f.source, f.urlSealed, f.auth, f.userSealed, f.passSealed, f.host, f.make, f.model, f.resolution, f.recording, f.retention, f.watch, Number(n.n), nowIso(), auth.sub, f.streamPath]);
  await saveConnection(id, f);
  await repo.audit(auth.sub, "vision.camera_added", { propertyId: pid, cameraId: id, name: f.name, zone: f.zone, host: f.host, streamPath: f.streamPath, ...(f.conn ? { brand: f.conn.brand, ip: f.conn.ip } : {}) });
  publish(pid);
  const cams = await camerasOf(pid);
  json(res, 201, { camera: shapeCamera(cams.find((c) => c.id === id), indexOf(cams, id)) });
}
// POST /v1/vision/cameras/:id   (password: leave out or "" to keep, null to clear)
async function updateCamera(req, res, { id }, b) {
  const auth = requireAuth(req, res); if (!auth) return;
  const cam = await owned("cameras", id, auth);
  allowed(req, res, cam.property_id, "vision.setup");
  const f = await cameraFields(b, cam);
  await pathFree(cam.property_id, f.streamPath, cam.id);
  const position = b.position === undefined ? Number(cam.position) : intIn(b.position, 0, 999, "position");
  await db.run(`UPDATE cameras SET name = ?, zone = ?, kind = ?, source = ?, url_sealed = ?, auth = ?, user_sealed = ?, pass_sealed = ?, host = ?, make = ?, model = ?, resolution = ?, recording = ?,
    retention_days = ?, watch_after_hours = ?, position = ?, updated_at = ?, stream_path = ? WHERE id = ?`,
    [f.name, f.zone, f.kind, f.source, f.urlSealed, f.auth, f.userSealed, f.passSealed, f.host, f.make, f.model, f.resolution, f.recording, f.retention, f.watch, position, nowIso(), f.streamPath, cam.id]);
  await saveConnection(cam.id, f, cam);
  VI.cache.delete(cam.id);
  await repo.audit(auth.sub, "vision.camera_changed", { propertyId: cam.property_id, cameraId: cam.id, changed: Object.keys(b).filter((k) => k !== "password"), passwordChanged: b.password !== undefined && b.password !== "" });
  publish(cam.property_id);
  const cams = await camerasOf(cam.property_id);
  json(res, 200, { camera: shapeCamera(cams.find((c) => c.id === cam.id), indexOf(cams, cam.id)) });
}
// POST /v1/vision/cameras/:id/delete   its events stay (they are evidence) until they age out
async function removeCamera(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const cam = await owned("cameras", id, auth);
  allowed(req, res, cam.property_id, "vision.setup");
  await db.run("UPDATE cameras SET removed_at = ?, url_sealed = NULL, user_sealed = NULL, pass_sealed = NULL, rtsp_path_sealed = NULL WHERE id = ?", [nowIso(), cam.id]);
  if (camsync.managed(cam)) await camsync.drop(cam.property_id, cam.stream_path);
  VI.cache.delete(cam.id);
  await repo.audit(auth.sub, "vision.camera_removed", { propertyId: cam.property_id, cameraId: cam.id, name: cam.name });
  publish(cam.property_id);
  json(res, 200, { ok: true });
}
// POST /v1/properties/:propertyId/vision/cameras/test   { url, auth, username, password, cameraId? }   try before saving
async function testCamera(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "vision.setup"); if (!auth) return;
  const hit = rl.hit(`cam-test:${auth.sub}`, 30, 60000);
  if (!hit.allowed) throw new HttpError(429, "rate_limited", "too many tests; wait a minute");
  let saved = { url: "", auth: "none", user: "", pass: "" };
  if (b.cameraId) { const cam = await owned("cameras", b.cameraId, auth); if (cam.property_id !== pid) throw new HttpError(404, "not_found"); saved = VI.cameraSecrets(cam); }
  const target = {
    url: b.url ? V.text(b.url, { field: "url", max: 400 }) : saved.url,
    auth: b.auth ? V.oneOf(b.auth, ["none", "basic", "digest"], { field: "auth" }) : saved.auth,
    user: b.username !== undefined ? V.text(b.username, { field: "username", max: 64 }) : saved.user,
    pass: b.password ? V.text(b.password, { field: "password", max: 128 }) : saved.pass,
  };
  // the saved sign-in is only ever tried on the camera's own address
  if (b.cameraId && b.url && target.url !== saved.url) {
    let sameHost = false; try { sameHost = new URL(target.url).host === new URL(saved.url).host; } catch { /* bad address: refused below */ }
    if (!sameHost) { if (!b.password) target.pass = ""; if (b.username === undefined) target.user = ""; }
  }
  if (!target.url) throw new HttpError(400, "invalid_request", "type the camera's snapshot address");
  try {
    const f = await VI.fetchSnapshot(target);
    await repo.audit(auth.sub, "vision.camera_tested", { propertyId: pid, ok: true, host: new URL(target.url).host });
    json(res, 200, { ok: true, bytes: f.body.length, type: f.mime, ms: f.ms, preview: `data:${f.mime};base64,${f.body.toString("base64")}` });
  } catch (e) {
    await repo.audit(auth.sub, "vision.camera_tested", { propertyId: pid, ok: false, reason: e.message });
    json(res, 200, { ok: false, reason: e.message });
  }
}
// GET /v1/properties/:propertyId/vision/brands   the makes Maiki knows how to connect, for the camera form
async function brands(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "vision.setup"); if (!auth) return;
  json(res, 200, { brands: CP.catalogue() });
}
// POST /v1/properties/:propertyId/vision/cameras/probe   { connection, username?, password?, cameraId? }
// Test a camera's video stream before saving: the camera itself (exact reasons) and then the site relay (codec, size).
async function probeCamera(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "vision.setup"); if (!auth) return;
  const hit = rl.hit(`cam-test:${auth.sub}`, 30, 60000);
  if (!hit.allowed) throw new HttpError(429, "rate_limited", "too many tests; wait a minute");
  let old = {};
  if (b.cameraId) { old = await owned("cameras", b.cameraId, auth); if (old.property_id !== pid) throw new HttpError(404, "not_found"); }
  const c = await connectionFields(b.connection, old);
  const prof = CP.PROFILES[c.brand];
  // the saved sign-in is only ever tried on the camera's own address
  const sameCam = old.rtsp_host && old.rtsp_host === c.ip;
  const user = prof.pasted ? "" : b.username !== undefined && b.username !== "" ? V.text(b.username, { field: "username", max: 64 }) : sameCam ? openSealed(old.user_sealed) : "";
  const pass = prof.pasted ? "" : b.password ? V.text(b.password, { field: "password", max: 128 }) : sameCam ? openSealed(old.pass_sealed) : "";
  const r = await camsync.probe(pid, { ...c, user, pass });
  await repo.audit(auth.sub, "vision.camera_tested", { propertyId: pid, ok: r.ok, brand: c.brand, ip: c.ip, ...(r.ok ? { codec: r.codec } : { reason: r.reason }) });
  json(res, 200, {
    ok: r.ok, reason: r.reason, warnings: r.warnings, codec: r.codec || "", shown: r.shown,
    path: prof.pasted ? "" : r.path, // kept on save, so the address that answered is the one used
    camera: { ok: !!r.camera.ok, reason: r.camera.ok ? "" : r.camera.reason, code: r.camera.code || "", tried: r.camera.tried || 0 },
    relaySet: !!r.relaySet,
    relay: r.relay ? { ok: r.relay.ok, reason: r.relay.reason || "", width: r.relay.width || null, height: r.relay.height || null } : null,
  });
}
// POST /v1/properties/:propertyId/vision/settings   { afterFrom, afterTo, offlineTicketMin, keepEventsDays }
async function saveSettings(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "vision.setup"); if (!auth) return;
  await VI.ensureSettings(pid);
  const s = await VI.settings(pid);
  const hhmm = (v, old, f) => { if (v === undefined) return old; if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) throw new HttpError(400, "invalid_request", `${f} must be HH:MM`); return String(v); };
  await db.run("UPDATE vision_settings SET after_from = ?, after_to = ?, offline_ticket_min = ?, keep_events_days = ?, updated_at = ?, updated_by = ? WHERE property_id = ?", [
    hhmm(b.afterFrom, s.after_from, "afterFrom"), hhmm(b.afterTo, s.after_to, "afterTo"),
    b.offlineTicketMin === undefined ? s.offline_ticket_min : intIn(b.offlineTicketMin, 1, 1440, "offlineTicketMin"),
    b.keepEventsDays === undefined ? s.keep_events_days : intIn(b.keepEventsDays, 1, 365, "keepEventsDays"), nowIso(), auth.sub, pid]);
  await repo.audit(auth.sub, "vision.settings_changed", { propertyId: pid, changed: Object.keys(b) });
  publish(pid);
  json(res, 200, { ok: true });
}
// GET /v1/properties/:propertyId/vision/views?days=7   who watched which camera
async function views(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "vision.setup"); if (!auth) return;
  const days = Math.max(1, Math.min(180, Number(qs(req).get("days")) || 7));
  const rows = await db.all(
    `SELECT v.id, v.camera_id, v.user_id, v.at, v.ip, v.kind, v.at_time, c.name AS camera, u.name AS user_name, u.role AS user_role
       FROM camera_views v LEFT JOIN cameras c ON c.id = v.camera_id LEFT JOIN users u ON u.id = v.user_id
      WHERE v.property_id = ? AND v.at >= ? ORDER BY v.at DESC LIMIT 500`, [pid, new Date(Date.now() - days * 86400000).toISOString()]);
  json(res, 200, { views: rows.map((r) => ({ id: r.id, cameraId: r.camera_id, camera: r.camera || "Removed camera", userId: r.user_id, user: r.user_name || r.user_id, role: r.user_role || null, at: VI.iso(r.at), ip: r.ip || null, kind: r.kind || "live", atTime: VI.iso(r.at_time) })) });
}

module.exports = {
  overview, frame, snapshot, events, eventFrame, ack, ackAll, ticket, createCamera, updateCamera, removeCamera, testCamera, probeCamera, brands, saveSettings, views,
  live, stream, sendStreamFile, recordings, playback, clip, eventClip, eventClipFrame, relayGet, relaySave, relayTest, relayReport,
};
