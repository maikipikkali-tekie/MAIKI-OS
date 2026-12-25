// Mobile money through the adapters: start a payment, confirm it with the provider, settle it once.
//
// The rule for every provider: what settles a bill is our own question to the provider (STK Push Query for M-Pesa,
// Transaction Enquiry for Airtel), never a callback alone, and only for the request id we sent, the invoice it was
// for and its full amount. A callback just makes us ask sooner; the background check below asks anyway, so a lost
// callback costs only time. The simulator (development only) keeps its signed callbacks (routes/payments.js).
const crypto = require("crypto");
const db = require("../../db/connection");
const repo = require("../../db/repository");
const finance = require("../../db/finance");
const tenant = require("../tenant");
const config = require("./config");

const SETTLE_FROM = ["initiated", "pending", "timeout"];
/** A stored time in ms. SQLite's datetime('now') is UTC written without a zone ("2026-12-22 08:00:00"), which
 *  JavaScript would read as local time; PostgreSQL gives a Date. */
const ms = (v) => v instanceof Date ? v.getTime() : typeof v === "string" ? Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(v) ? v.replace(" ", "T") + "Z" : v) : NaN;
/** The same instant written so it compares right against either database's stored times. */
const sqlTime = (t) => new Date(t).toISOString().replace("T", " ").slice(0, 19);

/** The secret part of a property's M-Pesa callback address: derived from its webhook secret, so it is unguessable and
 *  different per property, and changing the secret changes the address. */
async function callbackToken(propertyId, providerKey) {
  const secret = await repo.getPropertySecret(propertyId, providerKey);
  return crypto.createHmac("sha256", secret || "").update(`maiki-callback:${propertyId}`).digest("hex").slice(0, 40);
}
async function callbackUrl(propertyId, providerKey) {
  const base = (process.env.MAIKI_APP_URL || `http://localhost:${process.env.PORT || 4000}`).replace(/\/+$/, "");
  return `${base}/v1/webhooks/${providerKey}/${encodeURIComponent(propertyId)}/${await callbackToken(propertyId, providerKey)}`;
}
async function tokenMatches(propertyId, providerKey, token) {
  const want = await callbackToken(propertyId, providerKey);
  const d = (v) => crypto.createHash("sha256").update(String(v)).digest();
  return typeof token === "string" && crypto.timingSafeEqual(d(token), d(want)) && token.length === want.length;
}

/** Sends the payment prompt through the property's adapter. The attempt row already exists (status initiated). */
async function start(a, { attemptId, invoice, phone }) {
  const providerKey = a.adapter.provider === "mpesa" ? "mpesa" : "airtel";
  const sent = await a.adapter.start(a.site, {
    attemptId, amount: Number(invoice.amount), phone, reference: invoice.id.replace(/[^a-z0-9]/gi, "").slice(-12) || invoice.id,
    description: "Maiki OS", callbackUrl: await callbackUrl(invoice.property_id, providerKey) });
  await db.run("UPDATE payment_attempts SET status = 'pending', adapter = ?, request_id = ?, amount = ? WHERE id = ? AND status = 'initiated'",
    [a.adapter.name, sent.requestId, invoice.amount, attemptId]);
  return sent;
}

/** Records the outcome of one attempt, once. Money is written only for a success the provider confirmed. */
async function settle(propertyId, attemptId, { state, reference, code, desc }) {
  const out = await db.atomic(async () => {
    const first = await repo.getPaymentAttempt(attemptId);
    if (!first || !SETTLE_FROM.includes(first.status)) return { already: true };
    const inv = await finance.lockedInvoice(first.invoice_id);
    if (!inv || inv.property_id !== propertyId) return { invalid: true };
    // Read again under the invoice's lock: a callback and the background check can confirm the same payment at once,
    // and the second must see that the first has settled it (not mistake it for a second payment).
    const attempt = await repo.getPaymentAttempt(attemptId);
    if (!attempt || !SETTLE_FROM.includes(attempt.status)) return { already: true };
    const ref = `sandbox:${attempt.provider}:${reference || attempt.request_id}`;
    if (state === "failed") {
      await db.run("UPDATE payment_attempts SET status = 'failed', result_code = ?, result_desc = ? WHERE id = ?", [code || null, desc || null, attempt.id]);
      if (!["paid", "void"].includes(inv.status) && Number(inv.received) === 0 && !(await finance.pending(inv.id))) await db.run("UPDATE invoices SET status = 'failed' WHERE id = ?", [inv.id]);
      return { status: "failed", invoiceId: inv.id };
    }
    // success
    if (Number(attempt.amount) !== Number(inv.amount)) return { invalid: true };
    if (["paid", "void"].includes(inv.status) || Number(inv.received) > 0) {
      // Taken twice (a late success after another way of paying): record it, settle nothing, and say so.
      await db.run("UPDATE payment_attempts SET status = 'success', provider_reference = ?, result_code = ?, result_desc = ? WHERE id = ?", [ref, code || null, "paid twice: refund it", attempt.id]);
      return { status: "paid_twice", invoiceId: inv.id };
    }
    await db.run("UPDATE payment_attempts SET status = 'success', provider_reference = ?, result_code = ?, result_desc = ? WHERE id = ?", [ref, code || null, desc || null, attempt.id]);
    await db.run("UPDATE invoices SET received = amount, status = 'paid' WHERE id = ?", [inv.id]);
    // Sandbox money is not real: it is recorded as simulated, which every Finance total leaves out.
    if (inv.stay_id) await finance.entry(propertyId, inv.stay_id, inv.id, "receipt", "simulated", ref, inv.amount, "Confirmed with the provider (sandbox)", "system");
    return { status: "success", invoiceId: inv.id, stayId: inv.stay_id };
  });
  if (out.already) return out;
  if (out.invalid) { await repo.audit("system", "payment.confirm_refused", { attemptId, why: "mismatch" }); return out; }
  await repo.audit("system", out.status === "paid_twice" ? "payment.paid_twice" : "payment.confirmed", { attemptId, invoiceId: out.invoiceId, result: out.status, code: code || null });
  if (out.stayId) {
    const r = await db.get("SELECT r.number FROM rooms r JOIN room_stays s ON s.room_id = r.id WHERE s.id = ?", [out.stayId]);
    finance.publish(propertyId, r && r.number);
  }
  if (out.status === "paid_twice") await alertFinance(propertyId, `payment:twice:${attemptId}`, "A payment was taken twice", `Invoice ${out.invoiceId} was already paid when payment ${attemptId} also went through. Refund one of them, and record the refund on the stay.`);
  return out;
}

/** Asks the provider about one attempt and settles it if the answer is final. */
async function confirm(attempt, propertyId) {
  const a = config.adapterFor(propertyId, attempt.provider);
  if (!a || a.kind !== "sandbox" || !attempt.request_id) return { state: "unknown" };
  let answer;
  try { answer = await a.adapter.check(a.site, attempt.request_id); }
  catch (e) { answer = { state: "unknown", code: "unreachable", desc: String(e.message).slice(0, 120) }; }
  await db.run("UPDATE payment_attempts SET checks = checks + 1, checked_at = ?, result_code = COALESCE(?, result_code) WHERE id = ?", [new Date().toISOString(), answer.code || null, attempt.id]);
  if (answer.state === "success" || answer.state === "failed") return { ...answer, ...(await settle(propertyId, attempt.id, answer)) };
  return answer;
}

/** A callback came in at the property's secret address: find the attempt it names, then ask the provider. */
async function callback(propertyId, providerKey, token, body) {
  if (!(await tokenMatches(propertyId, providerKey, token))) return { status: 404 };
  const provider = providerKey === "mpesa" ? "mpesa" : "airtel_money";
  const a = config.adapterFor(propertyId, provider);
  if (!a || a.kind !== "sandbox") return { status: 404 };
  const said = a.adapter.parseCallback(body);
  const reply = a.adapter.callbackReply;
  if (!said) { await repo.audit("system", "webhook.rejected", { provider: providerKey, reason: "invalid_payload" }); return { status: 200, body: reply }; }
  const attempt = await db.get(`SELECT p.* FROM payment_attempts p JOIN invoices i ON i.id = p.invoice_id WHERE p.provider = ? AND p.request_id = ? AND i.property_id = ?`, [provider, said.requestId, propertyId]);
  if (!attempt) { await repo.audit("system", "webhook.rejected", { provider: providerKey, reason: "unknown_payment_attempt" }); return { status: 200, body: reply }; }
  // An M-Pesa callback states the amount: one that does not match what we asked for is refused outright.
  if (said.code === "0" && said.amount !== undefined && Number(said.amount) !== Number(attempt.amount)) {
    await repo.audit("system", "webhook.rejected", { provider: providerKey, reason: "mismatch", attemptId: attempt.id });
    return { status: 200, body: reply };
  }
  const result = await confirm(attempt, propertyId);
  // The receipt number is only in the callback. Keep it once the provider's own answer has confirmed the payment,
  // whichever check settled it (this one, or the background check just before): it replaces the request id.
  const now = await repo.getPaymentAttempt(attempt.id);
  if (said.code === "0" && said.reference && now && now.status === "success" && now.provider_reference === `sandbox:${provider}:${attempt.request_id}`) {
    const receipt = `sandbox:${provider}:${String(said.reference).replace(/[^A-Za-z0-9]/g, "").slice(0, 40)}`;
    await db.run("UPDATE payment_attempts SET provider_reference = ? WHERE id = ? AND provider_reference = ?", [receipt, attempt.id, now.provider_reference]).catch(() => {});
    await db.run("UPDATE stay_entries SET reference = ? WHERE invoice_id = ? AND reference = ?", [receipt, attempt.invoice_id, now.provider_reference]).catch(() => {});
  }
  await repo.audit("system", "payment.callback", { provider: providerKey, attemptId: attempt.id, said: said.code, confirmed: result.state || "unknown" });
  return { status: 200, body: reply };
}

// ---------------------------------------------------------------- the background check
// Attempts still waiting are asked about at 20 s, 45 s, 90 s, 3 min and then every 5 min. After 15 minutes with no
// final answer the attempt is marked timeout (the bill can be paid another way); the daily reconciliation keeps asking
// about it for 2 days, and settles it if it did go through.
// MAIKI_PAYMENT_CHECK_SCALE shortens every wait in proportion (the tests use 0.01).
const STEPS = [20, 45, 90, 180, 300].map((s) => s * 1000 * Number(process.env.MAIKI_PAYMENT_CHECK_SCALE || 1));
const dueAfter = (checks) => STEPS[Math.min(checks, STEPS.length - 1)];
async function sweep(now = Date.now()) {
  const targets = config.configured();
  if (!targets.length) return 0;
  let n = 0;
  await tenant.system(async () => {
    const open = await db.all(`SELECT p.*, i.property_id FROM payment_attempts p JOIN invoices i ON i.id = p.invoice_id WHERE p.status = 'pending' AND p.adapter <> 'simulator' ORDER BY p.created_at LIMIT 200`);
    for (const p of open) {
      const since = ms(p.checked_at || p.created_at) || now;
      const age = now - (ms(p.created_at) || now);
      if (now - since < dueAfter(Number(p.checks))) continue;
      const r = await confirm(p, p.property_id);
      n++;
      if (r.state !== "success" && r.state !== "failed" && age > Number(process.env.MAIKI_PAYMENT_TIMEOUT_MIN || 15) * 60000) {
        await db.run("UPDATE payment_attempts SET status = 'timeout' WHERE id = ? AND status = 'pending'", [p.id]);
        await db.run("UPDATE invoices SET status = 'failed' WHERE id = ? AND status = 'pending' AND received = 0", [p.invoice_id]);
        await repo.audit("system", "payment.timeout", { attemptId: p.id, invoiceId: p.invoice_id });
      }
    }
  });
  return n;
}
function schedule() {
  if (!config.configured().length) return;
  const every = Number(process.env.MAIKI_PAYMENT_CHECK_MS || 10000);
  let busy = false;
  setInterval(() => {
    if (busy) return; busy = true;
    sweep().catch((e) => console.error("[payments] check failed:", e.message)).finally(() => { busy = false; });
  }, every).unref();
}

/**
 * The payment callback log is also the replay store: a callback is only accepted within its freshness window
 * (minutes), so rows older than that only matter as history. Keep MAIKI_WEBHOOK_LOG_DAYS (default 30, at least 1)
 * and delete the rest, so a flood of forged callbacks can't grow the table, and every replay check, for ever.
 */
async function pruneWebhookLog(days = Number(process.env.MAIKI_WEBHOOK_LOG_DAYS || 30)) {
  const keep = Math.max(1, Number.isFinite(days) ? days : 30);
  const cutoff = Date.now() - keep * 86400000;
  return tenant.system(async () => (await db.run("DELETE FROM payment_webhook_log WHERE received_at < ?",
    [db.driver === "sqlite" ? sqlTime(cutoff) : new Date(cutoff).toISOString()])).changes || 0);
}
function schedulePrune(every = 3600000) {
  const go = () => pruneWebhookLog().catch((e) => console.error("[payments] log prune failed:", e.message));
  setTimeout(go, 60000).unref();
  setInterval(go, every).unref();
}

/** An inbox item for everyone who handles the property's money. */
async function alertFinance(propertyId, dedupeKey, title, body) {
  await tenant.system(async () => {
    const people = await db.all("SELECT id, role FROM users WHERE property_id = ? AND role IN ('manager','admin') AND disabled_at IS NULL", [propertyId]);
    if (people.length) await require("../inbox").add(people.map((u) => u.id), { propertyId, kind: "payment", title, body, dedupeKey });
  });
}

module.exports = { ms, sqlTime, start, settle, confirm, callback, callbackUrl, sweep, schedule, schedulePrune, pruneWebhookLog, alertFinance, config };
