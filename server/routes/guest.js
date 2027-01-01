// Guest self-service. A guest never has an account: reception issues a short-lived CODE for the
// stay, the guest swaps it for a session limited to ONE room, and can then report problems,
// follow them, reply, and confirm. Guests see a friendly view: no staff names, no internal notes.
const stays = require("../db/stays");
const crypto = require("crypto");
const scope = require("../lib/scope");
const tenant = require("../lib/tenant");
const db = require("../db/connection");
const repo = require("../db/repository");
const sup = require("../db/support");
const S = require("../lib/secrets");
const rl = require("../lib/ratelimit");
const photos = require("../lib/photos");
const V = require("../lib/validate");
const { id } = require("../lib/ids");
const { issueToken, requireAuth } = require("../lib/auth");
const perms = require("../lib/permissions");
const { HttpError } = require("../lib/errors");

const send = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const GUEST_CATEGORIES = ["network", "tv_media", "power", "access", "other"];
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L: easy to read off a card
const makeCode = () => { const b = crypto.randomBytes(8); let s = ""; for (const x of b) s += ALPHABET[x % ALPHABET.length]; return `${s.slice(0, 4)}-${s.slice(4)}`; };
const cleanCode = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const hashCode = (c) => S.sha256("room-code:" + cleanCode(c));
const roomIdOf = (pid, number) => `room_${pid}_${number}`;

// ---- staff: issue / revoke the room code at check-in / check-out
async function issueCode(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.requirePerm(auth, res, "guests.codes")) return;
  if (!scope.canReach(auth, params.propertyId)) throw new HttpError(403, "forbidden", "different property");
  const { room, hours, code, exp } = await db.atomic(async () => {
    const room = await stays.lock(roomIdOf(params.propertyId, params.number));
    if (!room) throw new HttpError(404, "not_found");
    if (room.status !== "occupied") throw new HttpError(409, "no_stay", "Check in before issuing a guest code");
    const stay = await stays.active(room.id);
    if (!stay) throw new HttpError(409, "no_stay", "No active stay");
    const hours = Math.min(Math.max(Number(body.hours) || 72, 1), 336);
    const code = makeCode(); const exp = new Date(Date.now() + hours * 3600000).toISOString();
    await db.run("UPDATE room_access_codes SET revoked_at = ? WHERE room_id = ? AND revoked_at IS NULL", [new Date().toISOString(), room.id]); // one live code per room
    await db.run("INSERT INTO room_access_codes (id, room_id, code_hash, expires_at, created_by, created_at, stay_id) VALUES (?, ?, ?, ?, ?, ?, ?)", [id("rac"), room.id, hashCode(code), exp, auth.sub, new Date().toISOString(), stay.id]);
    return { room, hours, code, exp };
  });
  await repo.audit(auth.sub, "guest.code_issued", { roomId: room.id, hours });
  send(res, 201, { roomNumber: params.number, code, expiresAt: exp, note: "Shown once. Give it to the guest; issuing a new code cancels this one." });
}
async function revokeCode(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.requirePerm(auth, res, "guests.codes")) return;
  if (!scope.canReach(auth, params.propertyId)) throw new HttpError(403, "forbidden", "different property");
  const r = await db.run("UPDATE room_access_codes SET revoked_at = ? WHERE room_id = ? AND revoked_at IS NULL", [new Date().toISOString(), roomIdOf(params.propertyId, params.number)]);
  await repo.audit(auth.sub, "guest.code_revoked", { room: params.number });
  send(res, 200, { revoked: r.changes });
}

// ---- guest: swap the code for a one-room session (4 hours)
async function startSession(req, res, params, body) {
  const pid = V.text(body.propertyId, { field: "propertyId", required: true, max: 60 });
  // Before sign-in there is no scope: checking a room code only ever looks inside the property named.
  return tenant.narrow(pid, () => checkCode(req, res, pid, body));
}
async function checkCode(req, res, pid, body) {
  const num = V.text(String(body.roomNumber ?? ""), { field: "roomNumber", required: true, max: 8 });
  const ip = require("../lib/reqctx").clientIp(req); const rid = roomIdOf(pid, num);
  for (const [k, lim] of [[`gcode:${ip}:${rid}`, 8], [`gcode:room:${rid}`, 30]]) {
    const h = rl.hit(k, lim, 15 * 60 * 1000);
    if (!h.allowed) { res.setHeader("Retry-After", String(h.retryAfterSec)); throw new HttpError(429, "rate_limited", "too many attempts; ask reception for help"); }
  }
  const want = hashCode(body.code);
  const codes = await db.all("SELECT * FROM room_access_codes WHERE room_id = ? AND revoked_at IS NULL", [rid]);
  const good = codes.find((c) => new Date(c.expires_at) > new Date() && crypto.timingSafeEqual(Buffer.from(c.code_hash), Buffer.from(want)));
  if (!good) { await repo.audit(`guest_${rid}`, "guest.session_failed", {}); throw new HttpError(401, "invalid_code", "that code is not valid; ask reception"); }
  await repo.audit(`guest_${rid}`, "guest.session", {});
  send(res, 200, { token: issueToken({ sub: `guest_${rid}`, role: "guest", propertyId: pid, scope: { roomId: rid, codeId: good.id, stayId: good.stay_id }, expiresInSec: 4 * 3600 }), roomNumber: num, expiresInMinutes: 240 });
}

// ---- guest: tickets
function guestAuth(req, res) {
  const a = requireAuth(req, res); if (!a) return null;
  if (a.role !== "guest" || !a.scope || !a.scope.roomId || !a.scope.stayId) throw new HttpError(403, "forbidden", "guest session required");
  return a;
}
const actorOf = (a) => ({ sub: a.sub, role: "guest" });
const GUEST_STATUS = { new: "received", assigned: "received", in_progress: "in_progress", pending_customer: "needs_reply", resolved: "resolved", closed: "closed", cancelled: "cancelled" };
const FRIENDLY = { in_progress: "We're working on it.", resolved: "Marked as fixed. Please confirm it works.", closed: "Closed. Thank you!", pending_customer: "We need a reply from you." };
async function shapeForGuest(t) {
  const tl = await sup.timeline(t.id, false);
  const out = [];
  for (const e of tl) {
    if (e.type === "created") out.push({ at: e.at, by: "you", text: "You reported this problem." });
    else if (e.type === "comment" && e.meta.rating) continue; // shown as the card's rating instead
    else if (e.type === "comment") out.push({ at: e.at, by: e.actorRole === "guest" ? "you" : "support", text: e.meta.photo && e.body === "Photo" ? "" : e.body, ...(e.meta.photo ? { photo: e.meta.photo } : {}) });
    else if (e.type === "status_change" && FRIENDLY[e.meta.to]) out.push({ at: e.at, by: "support", text: FRIENDLY[e.meta.to] });
    else if (e.type === "reopened") out.push({ at: e.at, by: "you", text: "You said it is not fixed yet." });
  } // assignments, escalations, priorities, deadlines and internal notes are never shown to guests
  const s = sup.shape(t);
  return { id: s.id, number: s.number, category: s.category, title: s.title, description: s.description, status: GUEST_STATUS[s.status], respondBy: s.responseDue, createdAt: s.createdAt, updatedAt: s.updatedAt, timeline: out,
    rating: t.guest_rating ? { stars: Number(t.guest_rating), comment: t.guest_comment || "" } : null };
}
async function ownTicket(a, ticketId) {
  const t = await sup.getTicket(ticketId);
  if (!t || t.guest_ref !== `guest:${a.scope.stayId}`) throw new HttpError(404, "not_found");
  return t;
}

async function create(req, res, params, body) {
  const a = guestAuth(req, res); if (!a) return;
  const title = V.text(body.title, { field: "title", min: 3, max: 80, required: true });
  const description = V.text(body.description, { field: "description", max: 500 });
  const category = V.oneOf(body.category, GUEST_CATEGORIES, { field: "category" });
  const h = rl.hit(`gticket:${a.scope.roomId}`, Number(process.env.MAIKI_GUEST_TICKET_RATE || 3), 30 * 60 * 1000);
  if (!h.allowed) throw new HttpError(429, "rate_limited", "you have reported a few problems already; please ask reception");
  const open = await sup.listTickets({ propertyId: a.propertyId, guestRef: "guest:" + a.scope.stayId, openOnly: true, limit: 100 });
  const mine = open.filter((t) => t.guest_ref === `guest:${a.scope.stayId}`);
  const dup = mine.find((t) => t.category === category && (category !== "other" || t.title.toLowerCase() === title.toLowerCase()));
  if (dup) throw new HttpError(409, "already_reported", `you already reported this (${dup.number}); you can add a message to it`);
  if (mine.length >= 5) throw new HttpError(429, "rate_limited", "too many open problems; please ask reception");
  const roomNumber = a.scope.roomId.split("_").pop();
  const t = await sup.createTicket({ propertyId: a.propertyId, roomNumber, category, title, description, priority: "P3", channel: "app", requesterId: null, guestRef: `guest:${a.scope.stayId}` });
  send(res, 201, { ticket: await shapeForGuest(t) });
}
async function list(req, res) {
  const a = guestAuth(req, res); if (!a) return;
  const rows = (await sup.listTickets({ propertyId: a.propertyId, guestRef: "guest:" + a.scope.stayId, limit: 100 })).filter((t) => t.guest_ref === `guest:${a.scope.stayId}`);
  send(res, 200, { tickets: await Promise.all(rows.map(shapeForGuest)) });
}
async function detail(req, res, params) {
  const a = guestAuth(req, res); if (!a) return;
  send(res, 200, { ticket: await shapeForGuest(await ownTicket(a, params.ticketId)) });
}
async function comment(req, res, params, body) {
  const a = guestAuth(req, res); if (!a) return;
  let t = await ownTicket(a, params.ticketId);
  if (!sup.OPEN.includes(t.status)) throw new HttpError(409, "invalid_transition", "this problem is already resolved; use 'not fixed' if it still happens");
  const text = V.text(body.body, { field: "body", min: 1, max: 500, required: true });
  const h = rl.hit(`gcomment:${a.scope.roomId}`, 20, 30 * 60 * 1000);
  if (!h.allowed) throw new HttpError(429, "rate_limited", "slow down");
  await sup.addComment({ ticket: t, actor: actorOf(a), access: { work: false }, body: text, internal: false });
  if (t.status === "pending_customer") t = await sup.changeStatus({ ticket: t, actor: actorOf(a), to: "in_progress" }); // the answer we were waiting for restarts the clock
  send(res, 201, { ticket: await shapeForGuest(await sup.getTicket(t.id)) });
}
async function photo(req, res, params, body) {
  const a = guestAuth(req, res); if (!a) return;
  let t = await ownTicket(a, params.ticketId);
  if (!sup.OPEN.includes(t.status)) throw new HttpError(409, "invalid_transition", "this problem is already resolved; use 'not fixed' if it still happens");
  const caption = V.text(body.caption, { field: "caption", max: 300 });
  const h = rl.hit(`gphoto:${a.scope.roomId}`, 10, 30 * 60 * 1000);
  if (!h.allowed) throw new HttpError(429, "rate_limited", "slow down");
  await sup.addPhoto({ ticket: t, actor: actorOf(a), access: { work: false }, photo: photos.parse(body.image), caption, internal: false });
  if (t.status === "pending_customer") t = await sup.changeStatus({ ticket: t, actor: actorOf(a), to: "in_progress" });
  send(res, 201, { ticket: await shapeForGuest(await sup.getTicket(t.id)) });
}
async function confirm(req, res, params) {
  const a = guestAuth(req, res); if (!a) return;
  const t = await ownTicket(a, params.ticketId);
  const after = await sup.changeStatus({ ticket: t, actor: actorOf(a), to: "closed" });
  send(res, 200, { ticket: await shapeForGuest(after) });
}
async function notFixed(req, res, params, body) {
  const a = guestAuth(req, res); if (!a) return;
  const t = await ownTicket(a, params.ticketId);
  const after = await sup.reopen({ ticket: t, actor: actorOf(a), note: V.text(body.note, { field: "note", max: 300 }) || "guest says it is not fixed" });
  send(res, 200, { ticket: await shapeForGuest(after) });
}

// ---- guest: rate the fix  POST /v1/guest/tickets/:ticketId/rate  { stars: 1-5, comment? }
// Once per problem, after it is fixed. Rating a fix that is still "resolved" also confirms it (closes it).
async function rate(req, res, params, body) {
  const a = guestAuth(req, res); if (!a) return;
  let t = await ownTicket(a, params.ticketId);
  if (!["resolved", "closed"].includes(t.status)) throw new HttpError(409, "invalid_transition", "you can rate a fix once it is done");
  if (t.guest_rating) throw new HttpError(409, "already_rated", "you have already rated this fix; thank you");
  const stars = Number(body.stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new HttpError(400, "invalid_request", "stars must be 1 to 5");
  const text = V.text(body.comment, { field: "comment", max: 300 }) || "";
  const r = await db.run("UPDATE tickets SET guest_rating = ?, guest_comment = ?, rated_at = ? WHERE id = ? AND guest_rating IS NULL", [stars, text, new Date().toISOString(), t.id]);
  if (r.changes !== 1) throw new HttpError(409, "already_rated", "you have already rated this fix; thank you");
  if (t.status === "resolved") t = await sup.changeStatus({ ticket: t, actor: actorOf(a), to: "closed" });
  // On the ticket's history for staff ("Guest rated the fix 4/5: quick and polite").
  await sup.addComment({ ticket: t, actor: actorOf(a), access: { work: false }, body: `Rated the fix ${stars}/5${text ? `: ${text}` : ""}`, internal: false, meta: { rating: stars } });
  await repo.audit(a.sub, "ticket.rated", { ticketId: t.id, number: t.number, stars });
  if (stars <= 2) {
    // An unhappy guest: the property's managers hear about it while the guest is still here.
    const managers = (await db.all("SELECT id FROM users WHERE property_id = ? AND role = 'manager' AND disabled_at IS NULL", [a.propertyId])).map((u) => u.id);
    await require("../lib/inbox").add(managers, { propertyId: a.propertyId, kind: "low_rating", title: `Room ${a.scope.roomId.split("_").pop()} rated a fix ${stars}/5 (${t.number})`, body: text, link: `#/ticket/${t.id}`, ticketId: t.id, dedupeKey: `rating:${t.id}` });
  }
  send(res, 200, { ticket: await shapeForGuest(await sup.getTicket(t.id)) });
}

// ---- guest: the stay card  GET /v1/guest/stay   (property name, Wi-Fi, recent housekeeping requests)
const REQUEST_KINDS = { towels: "Fresh towels", cleaning: "Room cleaning", toiletries: "Toiletries", water: "Drinking water" };
const shapeRequest = (r) => ({ id: r.id, kind: r.kind, label: REQUEST_KINDS[r.kind], note: r.note || "", createdAt: new Date(r.created_at).toISOString(), doneAt: r.done_at ? new Date(r.done_at).toISOString() : null });
async function stay(req, res) {
  const a = guestAuth(req, res); if (!a) return;
  const p = await db.get("SELECT name, wifi_name, wifi_password FROM properties WHERE id = ?", [a.propertyId]);
  const reqs = await db.all("SELECT * FROM guest_requests WHERE stay_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 10", [a.scope.stayId, new Date(Date.now() - 24 * 3600000).toISOString()]);
  send(res, 200, {
    departureAt:(await stays.active(a.scope.roomId))?.departure_at ?? null,
    desk:await db.all("SELECT kind,status FROM desk_requests WHERE property_id=? AND stay_id=? ORDER BY CASE WHEN status IN ('pending','inside') THEN 0 ELSE 1 END,created_at DESC LIMIT 10",[a.propertyId,a.scope.stayId]),
    propertyName: p ? p.name : null, roomNumber: a.scope.roomId.split("_").pop(),
    // with room Wi-Fi keys (lib/roomwifi.js) the guest gets their own room's key, or none yet ("Ask reception")
    wifi: (await require("../lib/roomwifi").forRoom(a.propertyId, a.scope.roomId, a.scope.stayId)) || (p && p.wifi_name ? { name: p.wifi_name, password: p.wifi_password || null } : null),
    requests: reqs.map(shapeRequest), requestKinds: Object.entries(REQUEST_KINDS).map(([kind, label]) => ({ kind, label })),
  });
}

// ---- guest: ask housekeeping  POST /v1/guest/requests  { kind, note? }
// One open request of each kind per room; a few per half hour. Housekeeping hears it in their inbox.
async function request(req, res, params, body) {
  const a = guestAuth(req, res); if (!a) return;
  const kind = V.oneOf(body.kind, Object.keys(REQUEST_KINDS), { field: "kind" });
  const note = V.text(body.note, { field: "note", max: 200 }) || "";
  const h = rl.hit(`greq:${a.scope.roomId}`, Number(process.env.MAIKI_GUEST_REQUEST_RATE || 6), 30 * 60 * 1000);
  if (!h.allowed) throw new HttpError(429, "rate_limited", "you have sent a few requests already; please call reception");
  if (await db.get("SELECT 1 AS x FROM guest_requests WHERE stay_id = ? AND kind = ? AND done_at IS NULL", [a.scope.stayId, kind]))
    throw new HttpError(409, "already_requested", "we already have that request; it is on its way");
  const row = { id: id("greq"), property_id: a.propertyId, room_id: a.scope.roomId, kind, note, created_at: new Date().toISOString() };
  await db.run("INSERT INTO guest_requests (id, property_id, room_id, kind, note, created_at, stay_id) VALUES (?, ?, ?, ?, ?, ?, ?)", [row.id, row.property_id, row.room_id, kind, note, row.created_at, a.scope.stayId]);
  const number = a.scope.roomId.split("_").pop();
  await repo.audit(a.sub, "guest.request", { requestId: row.id, kind });
  const staff = (await db.all("SELECT id FROM users WHERE property_id = ? AND role = 'housekeeping' AND disabled_at IS NULL", [a.propertyId])).map((u) => u.id);
  await require("../lib/inbox").add(staff, { propertyId: a.propertyId, kind: "guest_request", title: `Room ${number} asks for: ${REQUEST_KINDS[kind].toLowerCase()}`, body: note, link: "#/cleaning", dedupeKey: `greq:${row.id}` });
  require("../lib/events").publish({ type: "room", propertyId: a.propertyId, roomNumber: number, change: "guest_request" });
  send(res, 201, { request: shapeRequest(row) });
}

async function validateSession(req, path) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ") || path === "/v1/guest/session") return;
  const a = require("../lib/auth").verifyToken(header.slice(7));
  if (a?.role !== "guest") return;
  if (a.scope?.invoiceId) {
    if (path.startsWith("/v1/invoices/")) return;
    const current = await tenant.narrow(a.propertyId, () => stays.active(a.scope.roomId));
    if (!current || current.id !== a.scope.stayId || path.startsWith("/v1/guest/")) throw new HttpError(403, "forbidden");
    return;
  }
  const valid = a.scope?.stayId && await tenant.narrow(a.propertyId, () => db.get(
    "SELECT c.id FROM room_access_codes c JOIN room_stays s ON s.id=c.stay_id AND s.room_id=c.room_id WHERE c.id=? AND c.room_id=? AND c.stay_id=? AND c.revoked_at IS NULL AND c.expires_at > ? AND s.status='in_house' AND s.property_id=?",
    [a.scope.codeId,a.scope.roomId,a.scope.stayId,new Date().toISOString(),a.propertyId]));
  if (!valid) throw new HttpError(401, "session_revoked", "Please request a current room code from reception");
}

module.exports = { validateSession, issueCode, revokeCode, startSession, create, list, detail, comment, photo, confirm, notFixed, rate, stay, request, REQUEST_KINDS, shapeRequest };
