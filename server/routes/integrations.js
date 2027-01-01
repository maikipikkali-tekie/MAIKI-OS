// Integrations API: connecting other apps to a property, both ways.
//
// Staff (signed in): "integrations.view" to see connected apps, their data and problems; "integrations.manage" plus
// a fresh sign-in to connect apps, make API keys and set up webhooks. Every change is audited. Addresses, tokens and
// webhook secrets are never sent back; API keys and webhook signing secrets are shown once, when made.
//
// Other apps (an API key, no sign-in): read-only, one property, only what the key's scopes allow, no personal details:
//   GET /v1/open/rooms          rooms.read      room numbers, floors and states
//   GET /v1/open/occupancy      rooms.read      rooms by state, stays in house
//   GET /v1/open/bookings       bookings.read   stays and channel bookings by date and room (no names)
//   GET /v1/open/tickets        tickets.read    number, kind, priority and state (not what was written)
//   GET /v1/open/invoices       invoices.read   amount, kind, state and date, for accounting apps
//   GET /v1/open/calendar.ics   calendar.read   the bookings calendar for Google Calendar, Outlook, booking channels
const db = require("../db/connection");
const repo = require("../db/repository");
const tenant = require("../lib/tenant");
const scope = require("../lib/scope");
const { requireAuth } = require("../lib/auth");
const stepup = require("../lib/stepup");
const perms = require("../lib/permissions");
const { HttpError } = require("../lib/errors");
const I = require("../lib/integrations");
const K = require("../lib/apikeys");
const W = require("../lib/webhooks");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const qs = (req) => new URL(req.url, "http://x").searchParams;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** Signed in, allowed, and the property is theirs. "fresh": this change needs a recent sign-in. */
function allowed(req, res, propertyId, perm, fresh = false) {
  const auth = requireAuth(req, res); if (!auth) return null;
  if (!perms.can(auth, perm)) throw new HttpError(403, "forbidden", perm === "integrations.view" ? "your role cannot see connected apps" : "your role cannot connect apps, keys or webhooks");
  if (propertyId && !scope.canReach(auth, propertyId)) throw new HttpError(404, "not_found");
  if (fresh) stepup.requireFresh(auth);
  return auth;
}
async function owned(table, id, auth) {
  const row = await db.get(`SELECT * FROM ${table} WHERE id = ?`, [String(id)]);
  if (!row || !scope.canReach(auth, row.property_id)) throw new HttpError(404, "not_found");
  return row;
}

// ------------------------------------------------------------------ staff: overview
// GET /v1/properties/:propertyId/integrations
async function overview(req, res, { propertyId: pid }) {
  const auth = allowed(req, res, pid, "integrations.view"); if (!auth) return;
  const rows = await db.all("SELECT * FROM integrations WHERE property_id = ? ORDER BY created_at", [pid]);
  const data = await db.all("SELECT * FROM integration_data WHERE property_id = ? AND dkey = 'latest'", [pid]);
  const byId = new Map(data.map((d) => [d.integration_id, d]));
  const today = new Date().toISOString().slice(0, 10);
  const until = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const bookings = await db.all(`SELECT b.id, b.integration_id, b.room_id, b.starts_on, b.ends_on, b.summary, r.number AS room_number
                                 FROM channel_bookings b LEFT JOIN rooms r ON r.id = b.room_id
                                 WHERE b.property_id = ? AND b.ends_on >= ? AND b.starts_on <= ? ORDER BY b.starts_on LIMIT 300`, [pid, today, until]);
  const manage = perms.can(auth, "integrations.manage");
  const keys = manage ? await db.all("SELECT * FROM api_keys WHERE property_id = ? ORDER BY created_at DESC", [pid]) : [];
  const hooks = manage ? await db.all("SELECT * FROM webhooks WHERE property_id = ? ORDER BY created_at", [pid]) : [];
  json(res, 200, {
    canManage: manage,
    catalogue: I.CATALOGUE, scopes: K.SCOPES, events: W.EVENTS, formats: W.FORMATS,
    integrations: rows.map((r) => I.shape(r, byId.get(r.id))),
    channelBookings: bookings.map((b) => ({ id: b.id, integrationId: b.integration_id, roomId: b.room_id, roomNumber: b.room_number, startsOn: b.starts_on, endsOn: b.ends_on, summary: b.summary })),
    apiKeys: keys.map(K.shape),
    webhooks: hooks.map(W.shape),
  });
}

// ------------------------------------------------------------------ staff: integrations
// POST /v1/properties/:propertyId/integrations   { kind, name, config, url?, token?, everyMin? }
async function add(req, res, { propertyId: pid }, body) {
  const auth = allowed(req, res, pid, "integrations.manage", true); if (!auth) return;
  const row = await I.create(pid, body, auth.sub);
  await repo.audit(auth.sub, "integration.added", { propertyId: pid, integrationId: row.id, kind: row.kind, name: row.name });
  // the first fetch straight away, so the person sees at once whether it works
  const first = await I.runOne(row, "test");
  const fresh = await db.get("SELECT * FROM integrations WHERE id = ?", [row.id]);
  const data = await db.get("SELECT * FROM integration_data WHERE integration_id = ? AND dkey = 'latest'", [row.id]);
  json(res, 201, { integration: I.shape(fresh, data), firstRun: first });
}
// POST /v1/integrations/:id   { name?, config?, url?, token?, everyMin?, enabled? }
async function change(req, res, { id }, body) {
  const auth = allowed(req, res, null, "integrations.manage"); if (!auth) return;
  const row = await owned("integrations", id, auth);
  if (body.url !== undefined || body.config !== undefined) stepup.requireFresh(auth); // a new address or settings
  const after = await I.update(row, body);
  await repo.audit(auth.sub, "integration.changed", { propertyId: row.property_id, integrationId: row.id, fields: Object.keys(body).filter((k) => k !== "token" && k !== "url").concat(body.url !== undefined ? ["address"] : []) });
  json(res, 200, { integration: I.shape(after, await db.get("SELECT * FROM integration_data WHERE integration_id = ? AND dkey = 'latest'", [row.id])) });
}
// POST /v1/integrations/:id/run
async function runNow(req, res, { id }) {
  const auth = allowed(req, res, null, "integrations.manage"); if (!auth) return;
  const row = await owned("integrations", id, auth);
  const r = await tenant.system(() => I.runOne(row, "manual"));
  await repo.audit(auth.sub, "integration.run", { propertyId: row.property_id, integrationId: row.id, ok: r.ok });
  const after = await db.get("SELECT * FROM integrations WHERE id = ?", [row.id]);
  json(res, 200, { run: r, integration: I.shape(after, await db.get("SELECT * FROM integration_data WHERE integration_id = ? AND dkey = 'latest'", [row.id])) });
}
// POST /v1/integrations/:id/remove
async function removeOne(req, res, { id }) {
  const auth = allowed(req, res, null, "integrations.manage"); if (!auth) return;
  const row = await owned("integrations", id, auth);
  const cleared = await tenant.system(() => I.beforeRemove(row));
  await db.atomic(() => I.remove(row));
  await repo.audit(auth.sub, "integration.removed", { propertyId: row.property_id, integrationId: row.id, kind: row.kind, name: row.name });
  json(res, 200, { removed: true, ...(cleared ? {} : { keysLeft: true }) });
}
// GET /v1/integrations/:id/runs
async function runs(req, res, { id }) {
  const auth = allowed(req, res, null, "integrations.view"); if (!auth) return;
  const row = await owned("integrations", id, auth);
  const list = await db.all("SELECT * FROM integration_runs WHERE integration_id = ? ORDER BY started_at DESC LIMIT 30", [row.id]);
  json(res, 200, { runs: list.map((r) => ({ id: r.id, startedAt: r.started_at, ms: r.ms, ok: !!Number(r.ok), items: r.items, note: r.note, via: r.via })) });
}

// ------------------------------------------------------------------ staff: API keys
// POST /v1/properties/:propertyId/api-keys   { name, scopes } -> { key } (shown once)
async function keyAdd(req, res, { propertyId: pid }, body) {
  const auth = allowed(req, res, pid, "integrations.manage", true); if (!auth) return;
  const k = await K.create(pid, body, auth.sub);
  await repo.audit(auth.sub, "apikey.created", { propertyId: pid, keyId: k.id, prefix: k.prefix, scopes: k.scopes });
  json(res, 201, { apiKey: K.shape(await db.get("SELECT * FROM api_keys WHERE id = ?", [k.id])), key: k.key });
}
// POST /v1/integrations/api-keys/:id/revoke
async function keyRevoke(req, res, { id }) {
  const auth = allowed(req, res, null, "integrations.manage"); if (!auth) return;
  const row = await owned("api_keys", id, auth);
  await K.revoke(row);
  await repo.audit(auth.sub, "apikey.revoked", { propertyId: row.property_id, keyId: row.id, prefix: row.prefix });
  json(res, 200, { apiKey: K.shape(await db.get("SELECT * FROM api_keys WHERE id = ?", [row.id])) });
}

// ------------------------------------------------------------------ staff: webhooks
// POST /v1/properties/:propertyId/webhooks   { name, format, url, events } -> { secret } (maiki format, shown once)
async function hookAdd(req, res, { propertyId: pid }, body) {
  const auth = allowed(req, res, pid, "integrations.manage", true); if (!auth) return;
  const { row, secret } = await W.create(pid, body, auth.sub);
  await repo.audit(auth.sub, "webhook.added", { propertyId: pid, webhookId: row.id, format: row.format, host: row.host, events: row.events });
  json(res, 201, { webhook: W.shape(row), secret });
}
// POST /v1/integrations/webhooks/:id   { name?, events?, enabled? }
async function hookChange(req, res, { id }, body) {
  const auth = allowed(req, res, null, "integrations.manage"); if (!auth) return;
  const row = await owned("webhooks", id, auth);
  const after = await W.update(row, body);
  await repo.audit(auth.sub, "webhook.changed", { propertyId: row.property_id, webhookId: row.id, fields: Object.keys(body) });
  json(res, 200, { webhook: W.shape(after) });
}
// POST /v1/integrations/webhooks/:id/test
async function hookTest(req, res, { id }) {
  const auth = allowed(req, res, null, "integrations.manage"); if (!auth) return;
  const row = await owned("webhooks", id, auth);
  const r = await W.test(row);
  await repo.audit(auth.sub, "webhook.tested", { propertyId: row.property_id, webhookId: row.id, ok: r.ok, status: r.status });
  json(res, 200, { result: r, webhook: W.shape(await db.get("SELECT * FROM webhooks WHERE id = ?", [row.id])) });
}
// POST /v1/integrations/webhooks/:id/remove
async function hookRemove(req, res, { id }) {
  const auth = allowed(req, res, null, "integrations.manage"); if (!auth) return;
  const row = await owned("webhooks", id, auth);
  await db.atomic(() => W.remove(row));
  await repo.audit(auth.sub, "webhook.removed", { propertyId: row.property_id, webhookId: row.id, host: row.host });
  json(res, 200, { removed: true });
}
// GET /v1/integrations/webhooks/:id/deliveries
async function hookDeliveries(req, res, { id }) {
  const auth = allowed(req, res, null, "integrations.manage"); if (!auth) return;
  const row = await owned("webhooks", id, auth);
  const list = await db.all("SELECT id, event, created_at, state, attempts, status, error FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT 30", [row.id]);
  json(res, 200, { deliveries: list.map((d) => ({ id: d.id, event: d.event, createdAt: d.created_at, state: d.state, attempts: d.attempts, status: d.status, error: d.error })) });
}

// ------------------------------------------------------------------ other apps: the open, read-only API
/** Check the key, then answer inside that one property. */
function open(scopeName, fn, opts) {
  return async (req, res) => {
    const k = await K.authenticate(req, scopeName, opts);
    res.setHeader("cache-control", "no-store");
    await tenant.narrow(k.propertyId, () => fn(req, res, k.propertyId));
  };
}
const sinceOf = (req) => {
  const s = qs(req).get("since");
  if (!s) return null;
  if (Number.isNaN(Date.parse(s))) throw new HttpError(400, "invalid_request", "since must be a date such as 2027-01-31 or 2027-01-31T08:00:00Z");
  return new Date(Date.parse(s)).toISOString();
};

const openRooms = open("rooms.read", async (req, res, pid) => {
  const rooms = await db.all("SELECT id, number, floor, status FROM rooms WHERE property_id = ? ORDER BY floor, number", [pid]);
  json(res, 200, { propertyId: pid, rooms: rooms.map((r) => ({ id: r.id, number: r.number, floor: r.floor, status: r.status })) });
});
const openOccupancy = open("rooms.read", async (req, res, pid) => {
  const by = await db.all("SELECT status, COUNT(*) AS n FROM rooms WHERE property_id = ? GROUP BY status", [pid]);
  const inHouse = await db.get("SELECT COUNT(*) AS n FROM room_stays WHERE property_id = ? AND status = 'in_house'", [pid]);
  const byStatus = Object.fromEntries(by.map((r) => [r.status, Number(r.n)]));
  const total = by.reduce((s, r) => s + Number(r.n), 0);
  json(res, 200, { propertyId: pid, at: new Date().toISOString(), rooms: total, byStatus, staysInHouse: Number(inHouse.n), occupiedPercent: total ? Math.round((Number(inHouse.n) / total) * 1000) / 10 : 0 });
});
const openBookings = open("bookings.read", async (req, res, pid) => {
  const q = qs(req);
  const from = q.get("from") || new Date().toISOString().slice(0, 10), to = q.get("to") || new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
  if (!YMD.test(from) || !YMD.test(to) || to < from) throw new HttpError(400, "invalid_request", "from and to must be dates (YYYY-MM-DD), to not before from");
  const stays = await db.all(`SELECT s.id, s.status, s.arrival_at, s.departure_at, s.guests, r.number AS room_number, s.room_id FROM room_stays s JOIN rooms r ON r.id = s.room_id
                              WHERE s.property_id = ? AND s.status IN ('confirmed','waiting','in_house') AND s.arrival_at <= ? AND (s.departure_at IS NULL OR s.departure_at >= ?)
                              ORDER BY s.arrival_at LIMIT 2000`, [pid, to + "T23:59:59Z", from]);
  const channel = await db.all(`SELECT b.id, b.starts_on, b.ends_on, b.summary, b.room_id, r.number AS room_number, i.name AS source FROM channel_bookings b
                                LEFT JOIN rooms r ON r.id = b.room_id LEFT JOIN integrations i ON i.id = b.integration_id
                                WHERE b.property_id = ? AND b.starts_on <= ? AND b.ends_on >= ? ORDER BY b.starts_on LIMIT 2000`, [pid, to, from]);
  json(res, 200, {
    propertyId: pid, from, to,
    bookings: stays.map((s) => ({ id: s.id, source: "maiki", roomId: s.room_id, roomNumber: s.room_number, status: s.status, arrivalAt: s.arrival_at, departureAt: s.departure_at, guests: s.guests })),
    channelBookings: channel.map((b) => ({ id: b.id, source: b.source, roomId: b.room_id, roomNumber: b.room_number, startsOn: b.starts_on, endsOn: b.ends_on, kind: b.summary })),
  });
});
const openTickets = open("tickets.read", async (req, res, pid) => {
  const since = sinceOf(req);
  const list = await db.all(`SELECT t.id, t.number, t.category, t.priority, t.status, t.created_at, t.updated_at, t.resolved_at, t.closed_at, r.number AS room_number
                             FROM tickets t LEFT JOIN rooms r ON r.id = t.room_id WHERE t.property_id = ?${since ? " AND t.updated_at >= ?" : ""} ORDER BY t.updated_at DESC LIMIT 500`,
  since ? [pid, since] : [pid]);
  json(res, 200, { propertyId: pid, tickets: list.map((t) => ({ id: t.id, number: t.number, category: t.category, priority: t.priority, status: t.status, roomNumber: t.room_number, createdAt: t.created_at, updatedAt: t.updated_at, resolvedAt: t.resolved_at, closedAt: t.closed_at })) });
});
const openInvoices = open("invoices.read", async (req, res, pid) => {
  const since = sinceOf(req);
  const list = await db.all(`SELECT i.id, i.category, i.amount, i.currency, i.status, i.created_at, r.number AS room_number FROM invoices i LEFT JOIN rooms r ON r.id = i.room_id
                             WHERE i.property_id = ?${since ? " AND i.created_at >= ?" : ""} ORDER BY i.created_at DESC LIMIT 1000`, since ? [pid, since] : [pid]);
  json(res, 200, { propertyId: pid, invoices: list.map((i) => ({ id: i.id, category: i.category, amount: Number(i.amount), currency: i.currency, status: i.status, roomNumber: i.room_number, createdAt: i.created_at })) });
});

// iCal text: escape, and fold lines longer than 75 characters
const icsText = (s) => String(s).replace(/\\/g, "\\\\").replace(/[,;]/g, (c) => "\\" + c).replace(/\r?\n/g, "\\n");
const fold = (line) => { const out = []; let s = line; while (s.length > 74) { out.push(s.slice(0, 74)); s = " " + s.slice(74); } out.push(s); return out.join("\r\n"); };
const ymd = (v) => String(v || "").slice(0, 10).replace(/-/g, "");
const nextDay = (d) => { const x = new Date(String(d).slice(0, 10) + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
const openCalendar = open("calendar.read", async (req, res, pid) => {
  const room = qs(req).get("room");
  if (room !== null && !/^[A-Za-z0-9 ._-]{1,20}$/.test(room)) throw new HttpError(400, "invalid_request", "room must be a room number");
  const prop = await db.get("SELECT name FROM properties WHERE id = ?", [pid]);
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const stays = await db.all(`SELECT s.id, s.status, s.arrival_at, s.departure_at, r.number AS room_number FROM room_stays s JOIN rooms r ON r.id = s.room_id
                              WHERE s.property_id = ? AND s.status IN ('confirmed','waiting','in_house') AND (s.departure_at IS NULL OR s.departure_at >= ?)${room ? " AND r.number = ?" : ""}
                              ORDER BY s.arrival_at LIMIT 3000`, room ? [pid, since, room] : [pid, since]);
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Maiki OS//Bookings//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    fold("X-WR-CALNAME:" + icsText(`${(prop && prop.name) || "Property"} bookings${room ? " – room " + room : ""}`))];
  for (const s of stays) {
    if (!s.arrival_at) continue;
    const start = String(s.arrival_at).slice(0, 10);
    let end = s.departure_at ? String(s.departure_at).slice(0, 10) : nextDay(start);
    if (end <= start) end = nextDay(start);
    lines.push("BEGIN:VEVENT", `UID:${s.id}@maiki`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${ymd(start)}`, `DTEND;VALUE=DATE:${ymd(end)}`,
      fold("SUMMARY:" + icsText(room ? "Not available" : `Room ${s.room_number}: ${s.status === "in_house" ? "in house" : "booked"}`)), "TRANSP:OPAQUE", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  res.statusCode = 200;
  res.setHeader("content-type", "text/calendar; charset=utf-8");
  res.end(lines.join("\r\n") + "\r\n");
}, { allowQuery: true });

module.exports = {
  overview, add, change, runNow, removeOne, runs, keyAdd, keyRevoke, hookAdd, hookChange, hookTest, hookRemove, hookDeliveries,
  openRooms, openOccupancy, openBookings, openTickets, openInvoices, openCalendar,
};
