// Alerts to people's phones (SMS and WhatsApp) for ticket events.
//  - Outbox pattern: an alert is a database row first; a worker delivers it. Restarts lose nothing.
//  - Retries with back-off (1, 5, 15, 60 min), then 'failed'. A stuck 'sending' row is re-queued.
//  - Providers are adapters. Default is "log" (prints, sends nothing) so a fresh install never
//    texts anyone by accident. Real ones: Africa's Talking (SMS) and Meta WhatsApp Cloud API.
//  - Messages are short and contain no internal notes, no passwords, no guest details.
const db = require("../db/connection");
const { id } = require("./ids");

const BACKOFF_MIN = [1, 5, 15, 60];
const MAX_ATTEMPTS = 5;
const iso = (d = new Date()) => new Date(d).toISOString();

const { normalizePhone, maskPhone, holdUntil, sealPhone, openPhone, isSealedPhone } = require("./phone");

// ---------------------------------------------------------------- providers
const providers = {
  log: {
    async send(n) { console.log(`[notify:dry-run] ${n.channel} -> ${maskPhone(n.to_phone)}: ${n.body}`); return { ref: "dry-run" }; },
  },
  // https://developers.africastalking.com  (set AT_BASE_URL to the sandbox to test)
  africastalking: {
    async send(n) {
      const { AT_USERNAME, AT_API_KEY, AT_SENDER_ID } = process.env;
      if (!AT_USERNAME || !AT_API_KEY) throw new Error("Africa's Talking not configured (AT_USERNAME, AT_API_KEY)");
      const base = process.env.AT_BASE_URL || "https://api.africastalking.com";
      const form = new URLSearchParams({ username: AT_USERNAME, to: n.to_phone, message: n.body });
      if (AT_SENDER_ID) form.set("from", AT_SENDER_ID);
      const r = await fetch(`${base}/version1/messaging`, { method: "POST", headers: { apiKey: AT_API_KEY, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" }, body: form, signal: AbortSignal.timeout(15000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`SMS provider HTTP ${r.status}`);
      const rec = j.SMSMessageData && j.SMSMessageData.Recipients && j.SMSMessageData.Recipients[0];
      if (rec && !/success/i.test(rec.status || "")) throw new Error(`SMS rejected: ${rec.status}`);
      return { ref: rec ? rec.messageId : null };
    },
  },
  // https://developers.facebook.com/docs/whatsapp/cloud-api  (business-initiated messages must use an approved template)
  meta: {
    async send(n) {
      const { WA_PHONE_ID, WA_TOKEN } = process.env;
      if (!WA_PHONE_ID || !WA_TOKEN) throw new Error("WhatsApp not configured (WA_PHONE_ID, WA_TOKEN)");
      const base = process.env.WA_BASE_URL || "https://graph.facebook.com/v20.0";
      const payload = { messaging_product: "whatsapp", to: n.to_phone.replace("+", ""), type: "template",
        template: { name: process.env.WA_TEMPLATE || "maiki_ticket_alert", language: { code: process.env.WA_LANG || "en" }, components: [{ type: "body", parameters: [{ type: "text", text: n.body }] }] } };
      const r = await fetch(`${base}/${WA_PHONE_ID}/messages`, { method: "POST", headers: { Authorization: `Bearer ${WA_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`WhatsApp provider HTTP ${r.status}`);
      return { ref: j.messages && j.messages[0] ? j.messages[0].id : null };
    },
  },
};
const providerFor = (channel) => providers[(channel === "whatsapp" ? process.env.NOTIFY_WHATSAPP_PROVIDER : process.env.NOTIFY_SMS_PROVIDER) || "log"];

// ---------------------------------------------------------------- queue
// dedupeKey makes the same alert idempotent: a second attempt to queue it is silently ignored.
async function enqueue({ userId, template, body, ticketId, priority = "P3", dedupeKey }) {
  const u = await db.get("SELECT id, phone, notify_channel FROM users WHERE id = ?", [userId]);
  if (!u || u.notify_channel === "none") return null;
  const phone = normalizePhone(openPhone(u.phone) || "");
  const t0 = new Date();
  const row = { id: id("ntf"), channel: u.notify_channel, user_id: u.id, to_phone: phone, template, body: String(body).slice(0, 320), ticket_id: ticketId || null,
    dedupe_key: dedupeKey || null, status: phone ? "queued" : "skipped", next_attempt_at: iso(phone ? holdUntil(priority, t0) : t0), last_error: phone ? null : "no phone number on file", created_at: iso(t0) };
  try {
    await db.run(`INSERT INTO notifications (id, channel, user_id, to_phone, template, body, ticket_id, dedupe_key, status, next_attempt_at, last_error, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.channel, row.user_id, sealPhone(row.to_phone), row.template, row.body, row.ticket_id, row.dedupe_key, row.status, row.next_attempt_at, row.last_error, row.created_at]);
  } catch (e) { if (dedupeKey && /unique|duplicate/i.test(e.message)) return null; throw e; }
  return row.id;
}

// Deliver everything that is due. Safe to call from several places: each row is claimed atomically.
async function deliverDue({ limit = 20, at = new Date() } = {}) {
  await db.run("UPDATE notifications SET status = 'queued' WHERE status = 'sending' AND next_attempt_at < ?", [iso(new Date(at.getTime() - 5 * 60000))]); // crashed mid-send
  const due = await db.all("SELECT * FROM notifications WHERE status = 'queued' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?", [iso(at), limit]);
  const out = { sent: 0, retried: 0, failed: 0 };
  for (const n of due) {
    const claim = await db.run("UPDATE notifications SET status = 'sending', attempts = attempts + 1, next_attempt_at = ? WHERE id = ? AND status = 'queued'", [iso(at), n.id]);
    if (claim.changes !== 1) continue;
    const attempts = Number(n.attempts) + 1;
    try {
      const to = openPhone(n.to_phone);
      if (!to) throw new Error("phone number cannot be read (was the master key changed?)");
      const { ref } = await providerFor(n.channel).send({ ...n, to_phone: to });
      await db.run("UPDATE notifications SET status = 'sent', provider_ref = ?, sent_at = ?, last_error = NULL WHERE id = ?", [ref || null, iso(), n.id]);
      out.sent++;
    } catch (e) {
      const msg = String(e.message || e).slice(0, 300);
      if (attempts >= MAX_ATTEMPTS) { await db.run("UPDATE notifications SET status = 'failed', last_error = ? WHERE id = ?", [msg, n.id]); out.failed++; }
      else { await db.run("UPDATE notifications SET status = 'queued', last_error = ?, next_attempt_at = ? WHERE id = ?", [msg, iso(new Date(at.getTime() + BACKOFF_MIN[attempts - 1] * 60000)), n.id]); out.retried++; }
    }
  }
  return out;
}

// ---------------------------------------------------------------- ticket events -> alerts
const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
async function where(t) {
  const p = await db.get("SELECT name FROM properties WHERE id = ?", [t.property_id]);
  const r = t.room_id ? await db.get("SELECT number FROM rooms WHERE id = ?", [t.room_id]) : null;
  const f = t.facility_id ? await db.get("SELECT name FROM facilities WHERE id = ?", [t.facility_id]) : null;
  return `${p ? p.name : t.property_id}${r ? " room " + r.number : f ? " " + f.name : ""}`;
}
async function leadsOf(teamId) { return (await db.all("SELECT user_id FROM team_members WHERE team_id = ? AND is_lead = 1", [teamId])).map((r) => r.user_id); }
// Reception staff at a property (who talk to guests): front desk + managers.
async function receptionOf(propertyId) { return (await db.all("SELECT id FROM users WHERE property_id = ? AND role IN ('frontdesk','manager')", [propertyId])).map((r) => r.id); }
async function membersOf(teamId) { return (await db.all("SELECT user_id FROM team_members WHERE team_id = ?", [teamId])).map((r) => r.user_id); }

// kind: created | assigned | escalated | warning | breach | resolved | reply
async function ticketEvent(kind, t, ctx = {}) {
  try {
    const w = await where(t); const head = `${t.number} ${t.priority}`; const title = short(t.title, 60);
    // Each alert goes out by SMS / WhatsApp (if the person has that on) and always into their in-app inbox.
    const send = async (userIds, template, text, key) => {
      const to = [...new Set(userIds)].filter((u) => u && u !== ctx.actorId);
      await require("./inbox").add(to, { propertyId: t.property_id, kind: template, title: text, ticketId: t.id, dedupeKey: key });
      return Promise.all(to.map((u) => enqueue({ userId: u, template, body: text, ticketId: t.id, priority: t.priority, dedupeKey: key ? `${key}:${u}` : null })));
    };
    if (kind === "created") {
      if (t.guest_ref) await send(await receptionOf(t.property_id), "guest_ticket", `Guest report ${head} (${w}): ${title}.`, `guest:${t.id}`);
      if (["P1", "P2"].includes(t.priority)) await send(await leadsOf(t.team_id), "ticket_new", `NEW ${head}: ${title} (${w}). Open Maiki Support.`, `created:${t.id}`);
    } else if (kind === "assigned") {
      if (t.assignee_id) await send([t.assignee_id], "ticket_assigned", `${head} assigned to you: ${title} (${w}).`, `assigned:${t.id}:${t.assignee_id}:${ctx.version || t.updated_at}`);
      else await send(await membersOf(t.team_id), "ticket_dispatched", `${head} sent to your team: ${title} (${w}).`, `dispatch:${t.id}:${t.team_id}:${ctx.version || t.updated_at}`);
    } else if (kind === "escalated") {
      await send(await leadsOf(t.team_id), "ticket_escalated", `ESCALATED ${head} to L${t.tier}: ${title} (${w}).`, `esc:${t.id}:${t.tier}`);
    } else if (kind === "warning") {
      await send(t.assignee_id ? [t.assignee_id] : await leadsOf(t.team_id), "sla_warning", `SLA at 80% ${head}: ${title} (${w}).`, `warn:${t.id}`);
    } else if (kind === "breach") {
      await send(await leadsOf(t.team_id), "sla_breach", `SLA MISSED ${head} (${ctx.what || "deadline"}): ${title} (${w}).`, `breach:${t.id}:${ctx.what || "x"}`);
    } else if (kind === "priority") {
      if (["P1", "P2"].includes(t.priority)) await send(t.assignee_id ? [t.assignee_id, ...(await leadsOf(t.team_id))] : await leadsOf(t.team_id), "ticket_priority", `PRIORITY ${ctx.from} -> ${t.priority}: ${t.number} ${title} (${w}).`, `prio:${t.id}:${t.priority}:${t.updated_at}`);
    } else if (kind === "resolved") {
      if (t.guest_ref) await send(await receptionOf(t.property_id), "guest_resolved", `${t.number} fixed (${w}). Please let the guest know and confirm.`, `gres:${t.id}:${t.resolved_at || ""}`);
      if (t.requester_id) await send([t.requester_id], "ticket_resolved", `${t.number} resolved: ${title}. Please check and confirm in Maiki Support.`, `resolved:${t.id}:${t.resolved_at || ""}`);
    } else if (kind === "reply") {
      if (t.requester_id) await send([t.requester_id], "ticket_reply", `${t.number}: support replied. Open Maiki Support to read it.`, null);
    }
  } catch (e) { console.error("[notify] could not queue alert:", e.message); } // an alert problem must never break the ticket action
}

// Seals numbers stored before sealing existed (staff phones and queued messages). Runs at start; safe to repeat.
async function sealStoredPhones() {
  let n = 0;
  for (const u of await db.all("SELECT id, phone FROM users WHERE phone IS NOT NULL AND phone <> ''"))
    if (!isSealedPhone(u.phone)) n += (await db.run("UPDATE users SET phone = ? WHERE id = ? AND phone = ?", [sealPhone(u.phone), u.id, u.phone])).changes || 0;
  for (const m of await db.all("SELECT id, to_phone FROM notifications WHERE to_phone IS NOT NULL AND to_phone <> ''"))
    if (!isSealedPhone(m.to_phone)) n += (await db.run("UPDATE notifications SET to_phone = ? WHERE id = ? AND to_phone = ?", [sealPhone(m.to_phone), m.id, m.to_phone])).changes || 0;
  return n;
}

module.exports = { normalizePhone, maskPhone, holdUntil, sealPhone, openPhone, sealStoredPhones, enqueue, deliverDue, ticketEvent, providers, MAX_ATTEMPTS, BACKOFF_MIN };
