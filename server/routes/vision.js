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

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const qs = (req) => new URL(req.url, "http://x").searchParams;
const nowIso = () => new Date().toISOString();
const publish = (pid) => { try { require("../lib/events").publish({ type: "vision", propertyId: pid }); } catch { /* optional */ } };
const KINDS = ["bullet", "dome", "ptz", "turret", "fisheye", "doorbell"];
const EVENT_KINDS = ["motion", "person", "vehicle", "after_hours", "offline", "online", "snapshot"];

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
  };
}
const shapeEvent = (e, names, labels = { nums: new Map(), names: new Map() }) => ({
  id: e.id, cameraId: e.camera_id, cameraName: names.get(e.camera_id) || "", kind: e.kind, severity: e.severity, at: VI.iso(e.at), detail: e.detail || "",
  hasFrame: e.kind !== "offline" && e.kind !== "online", byUser: e.by_user || null, ackAt: VI.iso(e.ack_at), ackBy: e.ack_by || null, ackByName: e.ack_by ? labels.names.get(e.ack_by) || "someone" : null,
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
const lastView = new Map(); // user|camera -> time logged (one log line per 10 minutes of watching)
async function logView(auth, cam, req) {
  const k = `${auth.sub}|${cam.id}`, t = lastView.get(k) || 0;
  if (Date.now() - t < 10 * 60000) return;
  lastView.set(k, Date.now());
  if (lastView.size > 5000) lastView.delete(lastView.keys().next().value);
  await db.run("INSERT INTO camera_views (id, property_id, camera_id, user_id, at, ip) VALUES (?, ?, ?, ?, ?, ?)", [newId("cvw"), cam.property_id, cam.id, auth.sub, nowIso(), reqctx.clientIp(req) || null]);
  await repo.audit(auth.sub, "vision.viewed", { propertyId: cam.property_id, cameraId: cam.id, camera: cam.name });
}
function sendImage(res, body, mime) {
  res.statusCode = 200;
  res.setHeader("Content-Type", mime);
  res.setHeader("Cache-Control", "no-store");
  // a drawn picture is SVG: nothing in it may run or load, even if opened on its own
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; sandbox");
  res.end(body);
}
// GET /v1/vision/cameras/:id/frame
async function frame(req, res, { id }) {
  const auth = requireAuth(req, res); if (!auth) return;
  const cam = await owned("cameras", id, auth);
  allowed(req, res, cam.property_id, "vision.view");
  const cams = await camerasOf(cam.property_id);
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
  if (!cam || cam.source !== "simulated" || e.kind === "offline" || e.kind === "online") throw new HttpError(404, "not_found", "no picture was kept for this event");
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
    urlSealed: old.url_sealed || null, userSealed: old.user_sealed || null, passSealed: old.pass_sealed || null, host: old.host || "",
  };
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
    if (!f.urlSealed) throw new HttpError(400, "invalid_request", "a camera needs its snapshot address (e.g. http://192.168.1.64/ISAPI/Streaming/channels/101/picture)");
    if (b.username !== undefined) f.userSealed = b.username ? secrets.seal(V.text(b.username, { field: "username", max: 64 })) : null;
    if (b.password !== undefined && b.password !== "") f.passSealed = secrets.seal(V.text(b.password, { field: "password", max: 128 }));
    if (b.password === null) f.passSealed = null;
  } else { f.urlSealed = null; f.userSealed = null; f.passSealed = null; f.host = ""; f.auth = "none"; }
  return f;
}
// POST /v1/properties/:propertyId/vision/cameras
async function createCamera(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "vision.setup"); if (!auth) return;
  const n = await db.get("SELECT COUNT(*) AS n FROM cameras WHERE property_id = ? AND removed_at IS NULL", [pid]);
  if (Number(n.n) >= 256) throw new HttpError(400, "invalid_request", "at most 256 cameras per property");
  const f = await cameraFields({ source: "snapshot", ...b });
  const id = newId("cam");
  await db.run(`INSERT INTO cameras (id, property_id, name, zone, kind, source, url_sealed, auth, user_sealed, pass_sealed, host, make, model, resolution, recording, retention_days, watch_after_hours, status, position, created_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?, ?)`,
    [id, pid, f.name, f.zone, f.kind, f.source, f.urlSealed, f.auth, f.userSealed, f.passSealed, f.host, f.make, f.model, f.resolution, f.recording, f.retention, f.watch, Number(n.n), nowIso(), auth.sub]);
  await repo.audit(auth.sub, "vision.camera_added", { propertyId: pid, cameraId: id, name: f.name, zone: f.zone, host: f.host });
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
  const position = b.position === undefined ? Number(cam.position) : intIn(b.position, 0, 999, "position");
  await db.run(`UPDATE cameras SET name = ?, zone = ?, kind = ?, source = ?, url_sealed = ?, auth = ?, user_sealed = ?, pass_sealed = ?, host = ?, make = ?, model = ?, resolution = ?, recording = ?,
    retention_days = ?, watch_after_hours = ?, position = ?, updated_at = ? WHERE id = ?`,
    [f.name, f.zone, f.kind, f.source, f.urlSealed, f.auth, f.userSealed, f.passSealed, f.host, f.make, f.model, f.resolution, f.recording, f.retention, f.watch, position, nowIso(), cam.id]);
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
  await db.run("UPDATE cameras SET removed_at = ?, url_sealed = NULL, user_sealed = NULL, pass_sealed = NULL WHERE id = ?", [nowIso(), cam.id]);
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
    `SELECT v.id, v.camera_id, v.user_id, v.at, v.ip, c.name AS camera, u.name AS user_name, u.role AS user_role
       FROM camera_views v LEFT JOIN cameras c ON c.id = v.camera_id LEFT JOIN users u ON u.id = v.user_id
      WHERE v.property_id = ? AND v.at >= ? ORDER BY v.at DESC LIMIT 500`, [pid, new Date(Date.now() - days * 86400000).toISOString()]);
  json(res, 200, { views: rows.map((r) => ({ id: r.id, cameraId: r.camera_id, camera: r.camera || "Removed camera", userId: r.user_id, user: r.user_name || r.user_id, role: r.user_role || null, at: VI.iso(r.at), ip: r.ip || null })) });
}

module.exports = { overview, frame, snapshot, events, eventFrame, ack, ackAll, ticket, createCamera, updateCamera, removeCamera, testCamera, saveSettings, views };
