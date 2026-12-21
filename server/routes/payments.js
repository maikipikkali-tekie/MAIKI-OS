const db = require("../db/connection");
const finance = require("../db/finance");
const stays = require("../db/stays");
const { HttpError } = require("../lib/errors");
const crypto = require("crypto");
const scope = require("../lib/scope");
const tenant = require("../lib/tenant");
const repo = require("../db/repository");
const { simulateStkPush, verifySignature } = require("../lib/provider");
const { requireAuth, issueGuestToken } = require("../lib/auth");
const perms = require("../lib/permissions");

// POST /v1/properties/:propertyId/invoices
async function createInvoice(req, res, params, body) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!perms.requirePerm(auth, res, "payments.invoice")) return;

  const { roomId, category, amount, description } = body;
  finance.money(amount);
  const validCategories = ["room_charge", "utility", "iptv", "internet_package", "maintenance"];
  if (!validCategories.includes(category) || typeof amount !== "number" || amount <= 0) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: "invalid_request", detail: "category or amount invalid" }));
  }

  if (!scope.canReach(auth,params.propertyId)) throw new HttpError(404,"not_found");
  const { invoice } = await db.atomic(async () => {
    if (roomId) {
      const room = await stays.lock(roomId);
      if (!room || room.property_id !== params.propertyId) throw new HttpError(404,"not_found");
    }
    const stay = roomId ? await stays.active(roomId) : null;
    if (stay?.billing_mode && category==="room_charge") finance.conflict("Automatic billing already covers accommodation");
    if (body.stayId && stay?.id !== body.stayId) throw new HttpError(409,"stay_changed","Refresh before posting this charge");
    return repo.createInvoice({ stayId:stay?.id, propertyId:params.propertyId,roomId,category,amount,description,createdBy:auth.sub });
  });
  await repo.audit(auth.sub, "invoice.create", { invoiceId: invoice.id, amount, category });
  if (invoice.stay_id) finance.publish(params.propertyId,(await repo.getRoom(roomId)).number);

  const guestToken = roomId
    ? issueGuestToken({ propertyId: params.propertyId, roomId, invoiceId: invoice.id, stayId: invoice.stay_id })
    : null;

  res.statusCode = 201;
  res.end(JSON.stringify({ invoice, guestToken }));
}

// GET /v1/invoices/:invoiceId
async function getInvoice(req, res, params) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const result = await repo.getInvoice(params.invoiceId);
  // Row-level security already hides other properties' invoices; the route checks too (defence in depth).
  if (!result || !scope.canReach(auth, result.invoice.property_id)) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: "not_found" }));
  }
  if (!perms.can(auth,"payments.view") && !(auth.role==="guest" && auth.scope?.invoiceId===result.invoice.id))
    throw new HttpError(403,"forbidden");
  res.end(JSON.stringify(result));
}

// POST /v1/invoices/:invoiceId/pay   body: { provider, phoneNumber }
async function payInvoice(req, res, params, body) {
  const auth = requireAuth(req, res);
  if (!auth) return;

  const result = await repo.getInvoice(params.invoiceId);
  // Row-level security already hides other properties' invoices; the route checks too (defence in depth).
  if (!result || !scope.canReach(auth, result.invoice.property_id)) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: "not_found" }));
  }
  const { invoice } = result;

  const isScopedGuest = auth.role === "guest" && auth.scope && auth.scope.invoiceId === invoice.id;
  const isStaff = perms.can(auth, "payments.invoice") && scope.canReach(auth, invoice.property_id);
  if (!isScopedGuest && !isStaff) {
    res.statusCode = 403;
    return res.end(JSON.stringify({ error: "forbidden", detail: "token not scoped to this invoice or property" }));
  }

  const { provider, phoneNumber } = body;
  if (!["mpesa", "airtel_money"].includes(provider) || !phoneNumber || phoneNumber.length < 9) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: "invalid_request", detail: "provider or phoneNumber invalid" }));
  }

  // No live outbound adapter is installed. Do not let a demo callback settle a real stay.
  if (process.env.NODE_ENV==="production")
    throw new HttpError(503,"provider_unavailable","Live mobile collection is not connected");
  const initiatedBy = auth.role === "guest" ? "guest_self_service" : auth.sub;
  const attemptId = await db.atomic(async()=>{
    const current=await finance.lockedInvoice(invoice.id);
    if (["paid","void"].includes(current.status) || Number(current.received)>0 || await finance.pending(invoice.id))
      finance.conflict("Invoice settled, partially collected or awaiting confirmation");
    return repo.createPaymentAttempt({invoiceId: invoice.id, provider, phoneLast4: phoneNumber.slice(-4), initiatedBy});
  });
  await repo.audit(initiatedBy, "payment.initiate", { invoiceId: invoice.id, attemptId, provider });

  const providerKey = provider === "mpesa" ? "mpesa" : "airtel";
  const secret = await repo.getPropertySecret(invoice.property_id, providerKey);

  simulateStkPush(
    { secret, invoiceId: invoice.id, paymentAttemptId: attemptId, amount: invoice.amount },
    ({ body: cbBody, signature }) => {
      processWebhook(invoice.property_id, providerKey, cbBody, signature, true).catch((err) =>
        console.error("[webhook] processing failed:", err.message)
      );
    }
  );

  res.statusCode = 202;
  res.end(JSON.stringify({ paymentAttemptId: attemptId, status: "initiated" }));
}

// Shared by the real webhook HTTP routes and the in-process simulator above.
async function processWebhook(propertyId, provider, rawBody, signature, simulated=false) {
  const secret = await repo.getPropertySecret(propertyId, provider);
  const valid = verifySignature(secret, rawBody, signature);
  const hash = crypto.createHash("sha256").update(rawBody).digest("hex");

  if (!valid) {
    await repo.logWebhook({ provider, rawPayloadHash: hash, invoiceId: null, processed: false });
    await repo.audit("system", "webhook.rejected", { provider, reason: "invalid_signature" });
    return { ok: false, reason: "invalid_signature" };
  }

  // Signed is not enough: a callback must be fresh and must not have been accepted before. Stops an
  // attacker who captured one genuine callback from replaying it later (or flooding it in again).
  const reject = async (reason, invoiceId = null) => {
    await repo.logWebhook({ provider, rawPayloadHash: hash, invoiceId, processed: false });
    await repo.audit("system", "webhook.rejected", { provider, reason });
    return { ok: false, reason };
  };
  let payload;
  try { payload = JSON.parse(rawBody); } catch { payload = null; }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || typeof payload.paymentAttemptId !== "string") return reject("invalid_payload");
  const sentAt = typeof payload.timestamp === "number" ? payload.timestamp : Date.parse(payload.timestamp);
  const windowMs = Number(process.env.MAIKI_WEBHOOK_WINDOW_MS || 5 * 60 * 1000);
  if (!Number.isFinite(sentAt) || Date.now() - sentAt > windowMs || sentAt - Date.now() > 60 * 1000) return reject("stale", payload.invoiceId);
  if (await repo.webhookSeen(hash)) return reject("replayed", payload.invoiceId);

  const attempt = await repo.getPaymentAttempt(payload.paymentAttemptId);
  if (!attempt) {
    await repo.logWebhook({ provider, rawPayloadHash: hash, invoiceId: payload.invoiceId, processed: false });
    return { ok: false, reason: "unknown_payment_attempt" };
  }

  // The callback may only settle the invoice its payment attempt belongs to, through the provider it was sent to.
  const providerOf = attempt.provider === "airtel_money" ? "airtel" : "mpesa";
  if (attempt.invoice_id !== payload.invoiceId || providerOf !== provider) return reject("mismatch", payload.invoiceId);
  // An attempt is settled once: a second, different "result" for it (flip failed -> success) is ignored.
  if (attempt.status !== "initiated" && attempt.status !== "pending" && attempt.provider_reference !== payload.providerReference) {
    await repo.logWebhook({ provider, rawPayloadHash: hash, invoiceId: payload.invoiceId, processed: false });
    await repo.audit("system", "payment.webhook_duplicate_ignored", { invoiceId: payload.invoiceId, attemptId: attempt.id, why: "already_settled" });
    return { ok: true, duplicate: true };
  }

  // Idempotent at both the application layer (this check) and the schema
  // layer (UNIQUE constraint on provider_reference) — belt and suspenders.
  if (!["success","failed"].includes(payload.status) || typeof payload.providerReference!=="string" || !payload.providerReference.trim())
    return reject("invalid_payload",payload.invoiceId);
  const settled = await db.atomic(async()=>{
    const inv=await finance.lockedInvoice(attempt.invoice_id);
    if (inv.property_id!==propertyId || (payload.status==="success" && Number(payload.amount)!==Number(inv.amount)))
      return {invalid:true};
    const latest=await repo.getPaymentAttempt(attempt.id);
    if (!["initiated","pending"].includes(latest.status) || ["paid","void"].includes(inv.status) || Number(inv.received)>0)
      return {alreadyProcessed:true};
    const result=await repo.settlePaymentAttempt({
      attemptId:attempt.id,providerReference:payload.providerReference,status:payload.status,invoiceId:inv.id
    });
    if (!result.alreadyProcessed && payload.status==="success"){
      await db.run("UPDATE invoices SET received=amount WHERE id=?",[inv.id]);
      if(inv.stay_id) await finance.entry(propertyId,inv.stay_id,inv.id,"receipt",simulated?"simulated":provider,
        "provider:"+payload.providerReference,inv.amount,"Callback","system");
    }
    return {...result,stayId:inv.stay_id};
  });
  if(settled.invalid) return reject("mismatch",payload.invoiceId);
  if(settled.stayId) finance.publish(propertyId,(await db.get("SELECT r.number FROM rooms r JOIN room_stays s ON s.room_id=r.id WHERE s.id=?",[settled.stayId]))?.number);

  await repo.logWebhook({ provider, rawPayloadHash: hash, invoiceId: payload.invoiceId, processed: true });

  if (settled.alreadyProcessed) {
    await repo.audit("system", "payment.webhook_duplicate_ignored", { invoiceId: payload.invoiceId, attemptId: attempt.id });
    return { ok: true, duplicate: true };
  }

  await repo.audit("system", "payment.webhook_processed", {
    invoiceId: payload.invoiceId, attemptId: attempt.id, result: payload.status,
  });
  return { ok: true, invoiceId: payload.invoiceId, status: payload.status };
}

function webhookHandler(provider) {
  return async (req, res, params, body, rawBody) => {
    const signature = req.headers["x-webhook-signature"] || "";
    const propertyId = req.headers["x-property-id"] || "prop_kilimani";
    // Before sign-in there is no scope: the callback works inside the property it names, and that
    // property's secret must have signed it, so it can never touch another property's invoices.
    const result = await tenant.narrow(String(propertyId).slice(0, 60), () => processWebhook(propertyId, provider, rawBody, signature));
    res.statusCode = result.ok ? 200 : 400;
    res.end(JSON.stringify(result));
  };
}

// GET /v1/properties/:propertyId/transactions
async function listTransactions(req, res, params) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!perms.requirePerm(auth, res, "payments.view")) return;
  if (!scope.canReach(auth, params.propertyId)) { res.statusCode = 403; return res.end(JSON.stringify({ error: "forbidden", detail: "different property" })); }
  const transactions = await repo.listTransactions(params.propertyId);
  res.end(JSON.stringify({ transactions }));
}

module.exports = { createInvoice, getInvoice, payInvoice, webhookHandler, listTransactions };
