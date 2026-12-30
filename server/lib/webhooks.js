// Webhooks: Maiki telling other apps what just happened (a ticket opened, a guest checked in, an invoice made, a
// double booking found). Each webhook belongs to one property and lists the events it wants.
//
// Formats:
//   maiki        JSON { event, at, propertyId, data }, signed: X-Maiki-Signature: v1=<HMAC-SHA256(secret, "<ts>.<body>")>,
//                X-Maiki-Timestamp (seconds), X-Maiki-Event. The secret is shown once when the webhook is made.
//                For Zapier, Make, n8n, an accounting link or your own system.
//   slack, teams, google_chat, discord   a short readable line posted into a team channel. The address must be the
//                chat service's own incoming-webhook host, so a chat webhook cannot be pointed somewhere else.
//
// What leaves: event name, time, ids, room numbers, amounts and states. Never guest names, phone numbers, emails,
// what a guest or staff member wrote, or passwords. Addresses and secrets are sealed with the master key.
// Deliveries are queued (the action never waits for another app), retried with growing gaps (1 min to 4 h, 6 tries),
// and a webhook that keeps failing is paused with the reason so nobody's channel is flooded or forgotten.
const crypto = require("crypto");
const db = require("../db/connection");
const tenant = require("./tenant");
const secrets = require("./secrets");
const out = require("./outbound");
const { id: newId } = require("./ids");
const { HttpError } = require("./errors");

const nowIso = () => new Date().toISOString();
const bad = (msg) => new HttpError(400, "invalid_request", msg);
const short = (s, n) => { s = String(s == null ? "" : s); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

const EVENTS = {
  "ticket.created": "A ticket was opened",
  "ticket.updated": "A ticket changed state",
  "ticket.closed": "A ticket was resolved or closed",
  "booking.created": "A room was booked",
  "booking.cancelled": "A booking was cancelled",
  "guest.checked_in": "A guest checked in",
  "guest.checked_out": "A guest checked out",
  "guest.request": "A guest asked for something from their room",
  "invoice.created": "An invoice was made",
  "payments.reconciled": "Payments were checked against the provider",
  "energy.alert": "An energy problem became a ticket",
  "booking.clash": "A booking channel's booking clashes with a Maiki stay",
  "integration.failed": "An integration stopped updating",
};
const FORMATS = ["maiki", "slack", "teams", "google_chat", "discord"];
const CHAT_HOSTS = {
  slack: [/^hooks\.slack\.com$/],
  discord: [/^(?:discord|discordapp)\.com$/],
  google_chat: [/^chat\.googleapis\.com$/],
  teams: [/\.webhook\.office\.com$/, /\.logic\.azure\.com$/, /\.powerplatform\.com$/, /\.powerautomate\.com$/],
};
const LIMIT_PER_PROPERTY = 20;
const RETRY_MIN = [1, 5, 15, 60, 240];
const MAX_ATTEMPTS = 6;
const PAUSE_AFTER = Math.max(2, Number(process.env.MAIKI_WEBHOOK_PAUSE_AFTER) || 20); // deliveries failing in a row

/** Which audited action is which event (null: not an event other apps hear about). */
function eventOf(action, d) {
  switch (action) {
    case "ticket.create": return "ticket.created";
    case "ticket.status": return ["resolved", "closed"].includes(d.to) ? "ticket.closed" : "ticket.updated";
    case "room.book": return "booking.created";
    case "room.cancel_booking": return "booking.cancelled";
    case "room.check_in": return "guest.checked_in";
    case "room.check_out": return "guest.checked_out";
    case "guest.request": return "guest.request";
    case "invoice.create": return "invoice.created";
    case "payment.reconciled": return "payments.reconciled";
    case "energy.ticket_raised": return "energy.alert";
    case "integration.booking_clash": return "booking.clash";
    case "integration.failed": return "integration.failed";
    default: return null;
  }
}
// Only these detail fields may travel, and only as short plain values.
const SAFE = ["ticketId", "number", "priority", "from", "to", "roomId", "invoiceId", "amount", "category", "requestId", "kind", "insight",
  "integrationId", "name", "checked", "settled", "issues", "startsOn", "endsOn", "fails"];

async function propertyOf(d) {
  if (d.propertyId) return String(d.propertyId);
  if (d.ticketId) { const t = await db.get("SELECT property_id FROM tickets WHERE id = ?", [d.ticketId]); if (t) return t.property_id; }
  if (d.roomId) { const r = await db.get("SELECT property_id FROM rooms WHERE id = ?", [d.roomId]); if (r) return r.property_id; }
  if (d.invoiceId) { const i = await db.get("SELECT property_id FROM invoices WHERE id = ?", [d.invoiceId]); if (i) return i.property_id; }
  if (d.requestId) { const g = await db.get("SELECT property_id FROM guest_requests WHERE id = ?", [d.requestId]); if (g) return g.property_id; }
  return null;
}

/** Called by repo.audit for every audited action: queue it for the property's webhooks that want it. Never throws. */
async function fromAudit(action, details) {
  const event = eventOf(action, details || {});
  if (!event) return 0;
  try {
    return await tenant.system(async () => {
      const d = details || {};
      const pid = await propertyOf(d);
      if (!pid) return 0;
      const hooks = await db.all("SELECT id, events FROM webhooks WHERE property_id = ? AND enabled = 1", [pid]);
      const wanted = hooks.filter((h) => String(h.events).split(",").some((e) => e === event || e === "*"));
      if (!wanted.length) return 0;
      const data = {};
      for (const k of SAFE) if (d[k] !== undefined && d[k] !== null && typeof d[k] !== "object") data[k] = typeof d[k] === "string" ? short(d[k], 100) : d[k];
      if (d.roomId) { const r = await db.get("SELECT number FROM rooms WHERE id = ?", [d.roomId]); if (r) data.roomNumber = r.number; }
      if (d.ticketId && !data.number) { const t = await db.get("SELECT number FROM tickets WHERE id = ?", [d.ticketId]); if (t) data.number = t.number; }
      return enqueue(pid, wanted.map((h) => h.id), event, data);
    });
  } catch (e) { console.error("[webhooks]", e.message); return 0; }
}
async function enqueue(pid, hookIds, event, data) {
  const at = nowIso();
  const body = JSON.stringify({ event, at, propertyId: pid, data });
  for (const hid of hookIds) {
    await db.run("INSERT INTO webhook_deliveries (id, property_id, webhook_id, event, body, created_at, state, attempts, next_at) VALUES (?, ?, ?, ?, ?, ?, 'queued', 0, ?)",
      [newId("whd"), pid, hid, event, body, at, at]);
  }
  return hookIds.length;
}

// ------------------------------------------------------------------ the readable line for team chat
function line(p, propName) {
  const d = p.data || {}, room = d.roomNumber ? `room ${d.roomNumber}` : "";
  const where = propName ? ` at ${propName}` : "";
  switch (p.event) {
    case "ticket.created": return `New ticket ${d.number || ""}${d.priority ? ` (${d.priority})` : ""}${where}`;
    case "ticket.updated": return `Ticket ${d.number || ""} is now ${String(d.to || "").replace(/_/g, " ")}${where}`;
    case "ticket.closed": return `Ticket ${d.number || ""} ${d.to === "closed" ? "closed" : "resolved"}${where}`;
    case "booking.created": return `New booking: ${room}${where}`;
    case "booking.cancelled": return `Booking cancelled: ${room}${where}`;
    case "guest.checked_in": return `Checked in: ${room}${where}`;
    case "guest.checked_out": return `Checked out: ${room}${where}`;
    case "guest.request": return `Guest request (${String(d.kind || "").replace(/_/g, " ")})${where}`;
    case "invoice.created": return `Invoice made: ${d.amount != null ? d.amount : ""} (${String(d.category || "").replace(/_/g, " ")})${where}`;
    case "payments.reconciled": return `Payments checked${where}: ${d.checked || 0} checked, ${d.settled || 0} settled, ${d.issues || 0} to look at`;
    case "energy.alert": return `Energy problem raised as a ticket${where}`;
    case "booking.clash": return `Double booking${where}: ${room} from ${d.startsOn} to ${d.endsOn}. Move one of them.`;
    case "integration.failed": return `Integration "${d.name || ""}" has stopped updating${where}`;
    case "test": return `Test message from Maiki OS${where}: this channel will get the events you chose.`;
    default: return `${p.event}${where}`;
  }
}
function render(format, bodyText, propName) {
  if (format === "maiki") return bodyText;
  const text = "Maiki: " + line(JSON.parse(bodyText), propName);
  if (format === "discord") return JSON.stringify({ content: text });
  return JSON.stringify({ text }); // slack, google_chat, teams
}

// ------------------------------------------------------------------ setting up
function checkUrl(format, raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 2000) throw bad("url is required (at most 2000 characters)");
  let u; try { u = new URL(s); } catch { throw bad("url is not a valid web address"); }
  if (u.protocol !== "https:" && !(process.env.MAIKI_INTEGRATIONS_ALLOW_PRIVATE === "1" && u.protocol === "http:")) throw bad("url must start with https://");
  if (u.username || u.password) throw bad("url must not carry a user name or password");
  const hosts = CHAT_HOSTS[format];
  // tests and local development may post to this machine; any other address must be the chat service's own
  const local = process.env.MAIKI_INTEGRATIONS_ALLOW_PRIVATE === "1" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  if (hosts && !local && !hosts.some((re) => re.test(u.hostname))) {
    throw bad(`a ${format.replace("_", " ")} webhook address must be on ${format === "slack" ? "hooks.slack.com" : format === "discord" ? "discord.com" : format === "google_chat" ? "chat.googleapis.com" : "webhook.office.com or a Power Automate address"}`);
  }
  return { url: s, host: u.host };
}
function checkEvents(list) {
  const ev = [...new Set(Array.isArray(list) ? list : [])];
  if (!ev.length || ev.some((e) => e !== "*" && !EVENTS[e])) throw bad(`events must be one or more of: ${Object.keys(EVENTS).join(", ")} (or * for all)`);
  return ev;
}
async function create(pid, body, by) {
  const name = short(String(body.name || "").trim(), 80);
  if (!name) throw bad("name is required");
  const format = body.format === undefined ? "maiki" : body.format;
  if (!FORMATS.includes(format)) throw bad(`format must be one of: ${FORMATS.join(", ")}`);
  const { url, host } = checkUrl(format, body.url);
  await out.resolve(url).catch((e) => { throw bad(e.message); });
  const events = checkEvents(body.events);
  const count = await db.get("SELECT COUNT(*) AS n FROM webhooks WHERE property_id = ?", [pid]);
  if (Number(count.n) >= LIMIT_PER_PROPERTY) throw new HttpError(409, "too_many", `a property can have at most ${LIMIT_PER_PROPERTY} webhooks`);
  const secret = format === "maiki" ? "whsec_" + crypto.randomBytes(24).toString("base64url") : null;
  const id = newId("whk");
  await db.run(`INSERT INTO webhooks (id, property_id, name, format, url_sealed, host, secret_sealed, events, enabled, fails, created_at, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`,
    [id, pid, name, format, secrets.seal(url), host, secret ? secrets.seal(secret) : null, events.join(","), nowIso(), by]);
  return { row: await db.get("SELECT * FROM webhooks WHERE id = ?", [id]), secret };
}
async function update(row, body) {
  const sets = [], args = [];
  if (body.name !== undefined) { const n = short(String(body.name || "").trim(), 80); if (!n) throw bad("name is required"); sets.push("name = ?"); args.push(n); }
  if (body.events !== undefined) { sets.push("events = ?"); args.push(checkEvents(body.events).join(",")); }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") throw bad("enabled must be true or false");
    sets.push("enabled = ?"); args.push(body.enabled ? 1 : 0);
    if (body.enabled) sets.push("fails = 0", "paused_reason = ''");
  }
  if (!sets.length) throw bad("nothing to change");
  await db.run(`UPDATE webhooks SET ${sets.join(", ")} WHERE id = ?`, [...args, row.id]);
  return db.get("SELECT * FROM webhooks WHERE id = ?", [row.id]);
}
async function remove(row) {
  await db.run("DELETE FROM webhook_deliveries WHERE webhook_id = ?", [row.id]);
  await db.run("DELETE FROM webhooks WHERE id = ?", [row.id]);
}
const shape = (r) => ({
  id: r.id, propertyId: r.property_id, name: r.name, format: r.format, host: r.host, events: String(r.events).split(",").filter(Boolean),
  enabled: !!Number(r.enabled), fails: Number(r.fails || 0), lastStatus: r.last_status, lastAt: r.last_at, pausedReason: r.paused_reason, createdAt: r.created_at, signed: !!r.secret_sealed,
});

// ------------------------------------------------------------------ delivering
/** Send one queued delivery. Returns { ok, status, error }. */
async function deliver(del, hook) {
  let url, secret = null;
  try { url = secrets.open(hook.url_sealed); if (hook.secret_sealed) secret = secrets.open(hook.secret_sealed); }
  catch { return finish(del, hook, { ok: false, status: null, error: "the saved address cannot be opened with this server's key" }, true); }
  const propName = (await db.get("SELECT name FROM properties WHERE id = ?", [hook.property_id]) || {}).name || "";
  const payload = render(hook.format, del.body, propName);
  const headers = { "content-type": "application/json" };
  if (hook.format === "maiki") {
    const ts = String(Math.floor(Date.now() / 1000));
    headers["x-maiki-event"] = del.event;
    headers["x-maiki-timestamp"] = ts;
    headers["x-maiki-delivery"] = del.id;
    if (secret) headers["x-maiki-signature"] = "v1=" + crypto.createHmac("sha256", secret).update(`${ts}.${payload}`).digest("hex");
  }
  let r;
  try {
    const res = await out.request(url, { method: "POST", headers, body: payload, maxBytes: 64 * 1024, timeoutMs: 10000 });
    r = res.status >= 200 && res.status < 300 ? { ok: true, status: res.status, error: "" } : { ok: false, status: res.status, error: `the app answered ${res.status}` };
  } catch (e) { r = { ok: false, status: null, error: short(e.message, 200) }; }
  return finish(del, hook, r, false);
}
async function finish(del, hook, r, fatal) {
  const at = nowIso();
  const attempts = Number(del.attempts || 0) + 1;
  if (r.ok) {
    await db.run("UPDATE webhook_deliveries SET state = 'sent', attempts = ?, status = ?, error = '' WHERE id = ?", [attempts, r.status, del.id]);
    await db.run("UPDATE webhooks SET fails = 0, last_status = ?, last_at = ? WHERE id = ?", [r.status, at, hook.id]);
    return r;
  }
  const giveUp = fatal || attempts >= MAX_ATTEMPTS || (r.status >= 400 && r.status < 500 && ![408, 425, 429].includes(r.status));
  const next = new Date(Date.now() + RETRY_MIN[Math.min(attempts - 1, RETRY_MIN.length - 1)] * 60000).toISOString();
  await db.run("UPDATE webhook_deliveries SET state = ?, attempts = ?, status = ?, error = ?, next_at = ? WHERE id = ?", [giveUp ? "failed" : "queued", attempts, r.status, r.error, next, del.id]);
  const fails = Number(hook.fails || 0) + 1;
  hook.fails = fails;
  await db.run("UPDATE webhooks SET fails = ?, last_status = ?, last_at = ? WHERE id = ?", [fails, r.status, at, hook.id]);
  if (fails >= PAUSE_AFTER && Number(hook.enabled)) {
    hook.enabled = 0;
    const why = short(`paused after ${fails} failed deliveries in a row: ${r.error}`, 200);
    await db.run("UPDATE webhooks SET enabled = 0, paused_reason = ? WHERE id = ?", [why, hook.id]);
    await db.run("UPDATE webhook_deliveries SET state = 'failed', error = 'webhook paused' WHERE webhook_id = ? AND state = 'queued'", [hook.id]);
    await require("../db/repository").audit("system", "webhook.paused", { propertyId: hook.property_id, webhookId: hook.id, fails });
    const staff = await db.all("SELECT id FROM users WHERE property_id = ? AND role IN ('admin','manager') AND disabled_at IS NULL", [hook.property_id]);
    await require("./inbox").add(staff.map((s) => s.id), { propertyId: hook.property_id, kind: "webhook_paused", title: `Webhook "${hook.name}" was paused`, body: why, link: "#/integrations", dedupeKey: `whpause:${hook.id}:${at.slice(0, 10)}` });
  }
  return r;
}

let lastPrune = 0;
/** Every few seconds: send what is due, oldest first, a few at a time. */
async function deliverDue() {
  return tenant.system(async () => {
    const due = await db.all("SELECT * FROM webhook_deliveries WHERE state = 'queued' AND next_at <= ? ORDER BY next_at LIMIT 50", [nowIso()]);
    const hooks = new Map();
    let sent = 0;
    for (let i = 0; i < due.length; i += 5) {
      await Promise.all(due.slice(i, i + 5).map(async (d) => {
        if (!hooks.has(d.webhook_id)) hooks.set(d.webhook_id, await db.get("SELECT * FROM webhooks WHERE id = ?", [d.webhook_id]));
        const h = hooks.get(d.webhook_id);
        if (!h || !Number(h.enabled)) { await db.run("UPDATE webhook_deliveries SET state = 'failed', error = 'webhook paused or removed' WHERE id = ?", [d.id]); return; }
        if ((await deliver(d, h)).ok) sent++;
      }));
    }
    if (Date.now() - lastPrune > 3600000) {
      lastPrune = Date.now();
      await db.run("DELETE FROM webhook_deliveries WHERE state <> 'queued' AND created_at < ?", [new Date(Date.now() - 14 * 86400000).toISOString()]);
    }
    return sent;
  });
}
/** "Send a test": queue one test event for this webhook and send it now. */
async function test(hook) {
  await tenant.system(() => enqueue(hook.property_id, [hook.id], "test", { message: "test" }));
  const del = await tenant.system(() => db.get("SELECT * FROM webhook_deliveries WHERE webhook_id = ? AND event = 'test' ORDER BY created_at DESC LIMIT 1", [hook.id]));
  return tenant.system(() => deliver(del, hook));
}

module.exports = { EVENTS, FORMATS, eventOf, fromAudit, enqueue, render, line, create, update, remove, shape, deliver, deliverDue, test, CHAT_HOSTS };
