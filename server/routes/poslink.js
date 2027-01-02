// Phase 36: the Maiki POS link.
//   Maiki POS → here (signed, no sign-in): GET /v1/link/hello | rooms | stays | cleaning?since= | staff
//   Admins: GET/POST /v1/properties/:propertyId/pos-link (step-up to save), POST …/pos-link/test
//   Guests (room code session): GET /v1/guest/menu, GET /v1/guest/menu/image/:itemId, GET/POST /v1/guest/orders
// Guests never see staff names, prices come only from Maiki POS, and an order can only go to the guest's own stay.
const crypto = require("crypto");
const db = require("../db/connection");
const repo = require("../db/repository");
const S = require("../lib/secrets");
const tenant = require("../lib/tenant");
const scope = require("../lib/scope");
const rl = require("../lib/ratelimit");
const V = require("../lib/validate");
const stepup = require("../lib/stepup");
const pii = require("../lib/pii");
const link = require("../lib/poslink");
const { requireAuth } = require("../lib/auth");
const { HttpError } = require("../lib/errors");

const send = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const notFound = () => { throw new HttpError(404, "not_found"); };

// ---- Maiki POS asks: every answer is signed; anything not verified gets a plain 404
async function inbound(req, res, params, body, rawBody) {
  const l = await link.verify(req, rawBody);
  if (!l) return send(res, 404, { error: "not_found" });
  const name = new URL(req.url, "http://localhost").pathname.replace("/v1/link/", "");
  const q = new URL(req.url, "http://localhost").searchParams;
  try {
    const out = await tenant.narrow(l.property_id, () => answer(name, l.property_id, q));
    link.reply(res, l, 200, out);
  } catch (e) {
    link.reply(res, l, e instanceof HttpError ? e.status : 500, { error: e instanceof HttpError ? e.code : "internal_error" });
    if (!(e instanceof HttpError)) console.error("[poslink]", e);
  }
}
async function answer(name, pid, q) {
  if (name === "hello") {
    const p = await db.get("SELECT name FROM properties WHERE id = ?", [pid]);
    const n = await db.get("SELECT COUNT(*) AS n FROM rooms WHERE property_id = ?", [pid]);
    return { ok: true, app: "Maiki OS", property: p ? p.name : pid, rooms: Number(n.n) };
  }
  if (name === "rooms") {
    const rows = await db.all(`SELECT r.id, r.number, r.floor, r.status, r.inspection_pending, r.bed_label, r.shared_room, t.name AS type, t.nightly_rate_kes AS rate
      FROM rooms r LEFT JOIN room_types t ON t.id = r.room_type_id WHERE r.property_id = ? ORDER BY r.number`, [pid]);
    return { rooms: rows.map((r) => ({ id: r.id, number: String(r.number), floor: Number(r.floor), status: r.status, inspectionPending: !!Number(r.inspection_pending),
      type: r.type || null, rate: r.rate == null ? null : Number(r.rate), beds: r.bed_label ? `${r.shared_room || ""} ${r.bed_label}`.trim() : null })) };
  }
  if (name === "stays") {
    // Everyone in the house, and anyone who left in the last three days (so a check-out is never missed after an outage)
    const since = new Date(Date.now() - 3 * 86400000).toISOString();
    const rows = (await db.all(`SELECT * FROM room_stays WHERE property_id = ? AND (status = 'in_house' OR (status = 'departed' AND checked_out_at >= ?)) ORDER BY id`, [pid, since])).map(pii.openStay);
    return { stays: rows.map((s) => ({ id: s.id, roomId: s.room_id, status: s.status, guest: s.resident || "Guest", guests: Number(s.guests) || 1,
      checkedInAt: s.checked_in_at, departureAt: s.departure_at, checkedOutAt: s.checked_out_at, rate: s.rate_kes == null ? null : Number(s.rate_kes) })) };
  }
  if (name === "cleaning") {
    const since = q.get("since");
    const from = since && Number.isFinite(Date.parse(since)) ? new Date(since).toISOString() : new Date(Date.now() - 35 * 86400000).toISOString();
    const until = new Date().toISOString();
    const rows = await db.all(`SELECT room_id, revision, actor, at FROM room_activity WHERE property_id = ? AND action IN ('mark_clean','submit_clean')
      AND at > ? AND at <= ? AND actor IS NOT NULL ORDER BY at LIMIT 5000`, [pid, from, until]);
    return { cleaning: rows.map((r) => ({ ref: `${r.room_id}:${r.revision}`, roomId: r.room_id, by: r.actor, at: r.at })), until };
  }
  if (name === "staff") {
    // Only what payroll needs: never passwords, codes or sign-in details
    // Technicians belong to Maiki OS, not to a property: they count here when they were sent to a job here in the last 90 days
    const since = new Date(Date.now() - 90 * 86400000).toISOString();
    const rows = await db.all(`SELECT id, name, role, phone, disabled_at FROM users WHERE role IN ('technician','housekeeping','frontdesk','manager')
      AND (property_id = ? OR (role = 'technician' AND id IN (SELECT technician_id FROM dispatches WHERE property_id = ? AND (ended_at IS NULL OR ended_at >= ?))))
      ORDER BY name`, [pid, pid, since]);
    return { staff: rows.map((u) => ({ id: u.id, name: u.name, role: u.role, phone: u.phone || null, active: !u.disabled_at })) };
  }
  notFound();
}

// ---- admins: set up the link
// Admins only (the property's admin, or a super admin): the link reads guests, rooms and staff
function adminFor(req, res, pid) {
  const a = requireAuth(req, res); if (!a) return null;
  if (a.role !== "admin" || !scope.canReach(a, pid)) notFound();
  return a;
}
const shape = (l) => l ? { configured: true, keyId: l.key_id, posUrl: l.pos_url, enabled: !!Number(l.enabled), guestOrdering: !!Number(l.guest_ordering),
  lastOkAt: l.last_ok_at || null, lastError: l.last_error || null, updatedAt: l.updated_at } : { configured: false };
async function settings(req, res, params) {
  const a = adminFor(req, res, params.propertyId); if (!a) return;
  send(res, 200, { link: shape(await db.get("SELECT * FROM pos_links WHERE property_id = ?", [params.propertyId])) });
}
async function save(req, res, params, body) {
  const a = adminFor(req, res, params.propertyId); if (!a) return;
  stepup.requireFresh(a); // the link can read guests, rooms and staff: prove it's really you
  const pid = params.propertyId;
  const url = V.text(body.posUrl, { field: "posUrl", required: true, max: 200 });
  if (!/^https?:\/\/[\w.-]+(:\d+)?\/?$/.test(url)) throw new HttpError(400, "invalid_request", "Enter the Maiki POS address, such as https://192.168.100.8:5280");
  const old = await db.get("SELECT * FROM pos_links WHERE property_id = ?", [pid]);
  // a Save that leaves "enabled" out keeps the link as it is (a switched-off link is never switched back on by accident)
  const enabled = body.enabled === undefined ? (old ? !!Number(old.enabled) : true) : body.enabled !== false;
  const guestOrdering = body.guestOrdering !== false;
  const now = new Date().toISOString();
  let secret = null;
  if (!old || body.newSecret === true) {
    // A new secret is shown once, now, to be typed into Maiki POS → Settings → Connections. It is kept sealed.
    secret = crypto.randomBytes(32).toString("hex");
    const keyId = old ? old.key_id : "lnk_" + crypto.randomBytes(6).toString("hex");
    if (old) await db.run("UPDATE pos_links SET secret_sealed = ?, pos_url = ?, enabled = ?, guest_ordering = ?, updated_by = ?, updated_at = ?, last_error = NULL WHERE property_id = ?",
      [S.seal(secret), url, enabled ? 1 : 0, guestOrdering ? 1 : 0, a.sub, now, pid]);
    else await db.run("INSERT INTO pos_links (property_id, key_id, secret_sealed, pos_url, enabled, guest_ordering, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?)",
      [pid, keyId, S.seal(secret), url, enabled ? 1 : 0, guestOrdering ? 1 : 0, a.sub, now]);
  } else {
    await db.run("UPDATE pos_links SET pos_url = ?, enabled = ?, guest_ordering = ?, updated_by = ?, updated_at = ? WHERE property_id = ?",
      [url, enabled ? 1 : 0, guestOrdering ? 1 : 0, a.sub, now, pid]);
  }
  const after = await db.get("SELECT * FROM pos_links WHERE property_id = ?", [pid]);
  await repo.audit(a.sub, "pos_link.save", { propertyId: pid, posUrl: url, enabled, guestOrdering, newSecret: !!secret });
  send(res, 200, { link: shape(after), ...(secret ? { secret, propertyId: pid } : {}) });
}
// POST /v1/properties/:propertyId/pos-link/switch {enabled}   admins switch the link off or on, nothing else changes.
// Off: check-out no longer asks Maiki POS what is owed, guests cannot order, and Maiki POS's requests are refused.
async function switchLink(req, res, params, body) {
  const a = adminFor(req, res, params.propertyId); if (!a) return;
  stepup.requireFresh(a);
  if (typeof body.enabled !== "boolean") throw new HttpError(400, "invalid_request", "enabled must be true or false");
  const pid = params.propertyId;
  const old = await db.get("SELECT enabled FROM pos_links WHERE property_id = ?", [pid]);
  if (!old) throw new HttpError(409, "not_linked", "There is no Maiki POS link at this property to switch.");
  await db.run("UPDATE pos_links SET enabled = ?, updated_by = ?, updated_at = ? WHERE property_id = ?", [body.enabled ? 1 : 0, a.sub, new Date().toISOString(), pid]);
  await repo.audit(a.sub, body.enabled ? "pos_link.on" : "pos_link.off", { propertyId: pid, was: !!Number(old.enabled) });
  send(res, 200, { link: shape(await db.get("SELECT * FROM pos_links WHERE property_id = ?", [pid])) });
}
async function test(req, res, params) {
  const a = adminFor(req, res, params.propertyId); if (!a) return;
  const l = await link.forProperty(params.propertyId);
  if (!link.usable(l)) throw new HttpError(409, "not_linked", "Save the Maiki POS link and switch it on first.");
  const r = await link.call(l, "GET", "/api/v1/link/hello");
  if (r.status !== 200) throw new HttpError(502, "pos_refused", r.data.error || "Maiki POS refused the link. Is it switched on there, with this link ID and secret?");
  await repo.audit(a.sub, "pos_link.test", { propertyId: params.propertyId, ok: true });
  send(res, 200, { ok: true, hotel: String(r.data.property || "").slice(0, 120), rooms: Number(r.data.rooms) || 0, guestMenu: !!r.data.guestMenu });
}

// ---- guests: the Order tab
function guestAuth(req, res) {
  const a = requireAuth(req, res); if (!a) return null;
  if (a.role !== "guest" || !a.scope || !a.scope.roomId || !a.scope.stayId) throw new HttpError(403, "forbidden", "guest session required");
  return a;
}
async function guestLink(a) {
  const l = await link.forProperty(a.propertyId);
  return link.usable(l) && Number(l.guest_ordering) === 1 ? l : null;
}
const menus = new Map(); // property → { at, menu }: the POS menu, kept a minute
async function menuFor(l) {
  const hit = menus.get(l.property_id);
  if (hit && Date.now() - hit.at < 60000) return hit.menu;
  const r = await link.call(l, "GET", "/api/v1/link/menu");
  if (r.status !== 200) throw new HttpError(502, "pos_unavailable", "Ordering is paused. Please call reception.");
  menus.set(l.property_id, { at: Date.now(), menu: r.data });
  return r.data;
}
async function menu(req, res) {
  const a = guestAuth(req, res); if (!a) return;
  const l = await guestLink(a);
  if (!l) return send(res, 200, { available: false });
  let m;
  try { m = await menuFor(l); } catch { return send(res, 200, { available: true, paused: true, items: [] }); }
  send(res, 200, { available: true, open: !!m.open, paused: !!m.paused, opens: m.opens, closes: m.closes, currency: m.currency || "KES",
    items: (m.items || []).map((i) => ({ id: i.id, name: i.name, price: i.price, category: i.category, place: i.placeName, inStock: !!i.inStock,
      image: i.image ? `/v1/guest/menu/image/${Number(i.id)}` : null, choices: i.choices || [] })) });
}
async function image(req, res, params) {
  const a = guestAuth(req, res); if (!a) return;
  const l = await guestLink(a); if (!l) notFound();
  const id = Number(params.itemId);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const r = await link.call(l, "GET", "/api/v1/link/image?id=" + id, null, { raw: true });
  if (r.status !== 200 || !/^image\/(png|jpeg)$/.test(r.type)) notFound();
  res.statusCode = 200;
  res.setHeader("Content-Type", r.type);
  res.setHeader("Cache-Control", "private, max-age=600");
  res.end(r.data);
}
async function orders(req, res) {
  const a = guestAuth(req, res); if (!a) return;
  const l = await guestLink(a); if (!l) return send(res, 200, { orders: [] });
  const r = await link.call(l, "GET", "/api/v1/link/orders?stay=" + encodeURIComponent(a.scope.stayId));
  send(res, 200, { orders: (r.data.orders || []).map((o) => ({ id: o.id, at: o.at, pay: o.pay, total: o.total, status: o.status,
    parts: (o.parts || []).map((p) => ({ place: p.place, total: p.total, status: p.status, lines: p.lines, reason: p.reason || null })) })) });
}
async function order(req, res, params, body) {
  const a = guestAuth(req, res); if (!a) return;
  const l = await guestLink(a); if (!l) throw new HttpError(409, "ordering_off", "Ordering from the room is not available here.");
  const key = typeof body.key === "string" && /^[a-f0-9]{32}$/.test(body.key) ? body.key : null;
  if (!key) throw new HttpError(400, "invalid_request", "key must be 32 hex characters");
  if (!Array.isArray(body.lines) || !body.lines.length || body.lines.length > 40) throw new HttpError(400, "invalid_request", "Add something to your order");
  const lines = body.lines.map((x) => {
    if (!x || !Number.isInteger(x.id) || !Number.isInteger(x.qty) || x.qty < 1 || x.qty > 20 || typeof x.price !== "number") throw new HttpError(400, "invalid_request", "Check the basket");
    if (x.mods !== undefined && (!Array.isArray(x.mods) || x.mods.length > 10 || !x.mods.every(Number.isInteger))) throw new HttpError(400, "invalid_request", "Check the choices");
    return { id: x.id, qty: x.qty, price: x.price, ...(x.mods ? { mods: x.mods } : {}), note: V.text(x.note, { field: "note", max: 80 }) };
  });
  // Food and drinks are paid now by M-PESA into the hotel's POS till; they never go on the room bill
  const pay = body.pay === undefined ? "mpesa" : V.oneOf(body.pay, ["mpesa"], { field: "pay" });
  const note = V.text(body.note, { field: "note", max: 120 });
  const phone = V.text(body.phone, { field: "phone", required: true, max: 20 });
  const h = rl.hit(`gorder:${a.scope.roomId}`, Number(process.env.MAIKI_GUEST_ORDER_RATE || 20), 60 * 60 * 1000);
  if (!h.allowed) throw new HttpError(429, "rate_limited", "you have sent many orders this hour; please call reception");
  const r = await link.call(l, "POST", "/api/v1/link/order", { key, stay: a.scope.stayId, lines, note, pay, phone });
  if (r.status >= 400) throw new HttpError(r.status === 429 ? 429 : 409, "order_refused", String(r.data.error || "The order could not be placed").slice(0, 200));
  if (!r.data.repeat) await repo.audit(a.sub, "guest.order", { propertyId: a.propertyId, stayId: a.scope.stayId, orderId: r.data.order && r.data.order.id, pay, total: r.data.order && r.data.order.total });
  send(res, r.data.repeat ? 200 : 201, { order: r.data.order, repeat: !!r.data.repeat });
}

module.exports = { inbound, settings, save, switchLink, test, menu, image, orders, order };
