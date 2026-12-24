// Airtel Money: the Airtel Africa Open API, Collections (USSD push) and Transaction Enquiry. Sandbox only in this phase.
// A payment is settled only when the Transaction Enquiry, sent by us, says it succeeded. An Airtel callback, when one
// is set up, only makes us ask sooner.
//
// Site settings (MAIKI_PAYMENT_SITES, see lib/payments/config.js), from the Airtel Africa developer portal:
//   {"adapter":"airtel","clientId":"...","clientSecret":"..."}   optional "base" (default the sandbox),
//   "country" (KE) and "currency" (KES).
const { fetchJson } = require("./http");

const SANDBOX = "https://openapiuat.airtel.africa";
const tokens = new Map(); // clientId -> { token, until }
const where = (site) => ({ "X-Country": site.country || "KE", "X-Currency": site.currency || "KES" });
/** +2547XXXXXXXX -> 7XXXXXXXX: Airtel wants the number without the country code. */
const msisdn = (e164) => e164.replace(/^\+254/, "").replace(/^\+/, "");

async function token(site, { fresh = false } = {}) {
  const t = tokens.get(site.clientId);
  if (!fresh && t && t.until > Date.now()) return t.token;
  const r = await fetchJson(site, `${site.base || SANDBOX}/auth/oauth2/token`, { body: { client_id: site.clientId, client_secret: site.clientSecret, grant_type: "client_credentials" } });
  if (r.status !== 200 || !r.json || typeof r.json.access_token !== "string") throw new Error(`airtel: sign-in refused (${r.status})`);
  const life = Math.max(60, Number(r.json.expires_in) || 180);
  tokens.set(site.clientId, { token: r.json.access_token, until: Date.now() + (life - 30) * 1000 });
  return r.json.access_token;
}
async function call(site, method, path, body) {
  for (let i = 0; i < 2; i++) {
    const r = await fetchJson(site, `${site.base || SANDBOX}${path}`, { method, headers: { ...where(site), Authorization: "Bearer " + (await token(site, { fresh: i > 0 })) }, body });
    if (r.status === 401 && i === 0) continue;
    return r;
  }
}

/** Sends the payment prompt. Our attempt id is the transaction id, so the enquiry asks about exactly this payment. */
async function start(site, { attemptId, amount, phone, reference }) {
  const r = await call(site, "POST", "/merchant/v1/payments/", {
    reference: String(reference).slice(0, 64),
    subscriber: { country: site.country || "KE", currency: site.currency || "KES", msisdn: msisdn(phone) },
    transaction: { amount: Number(amount), country: site.country || "KE", currency: site.currency || "KES", id: attemptId },
  });
  const j = r.json || {};
  if (r.status !== 200 || !(j.status && j.status.success === true)) throw new Error(`airtel: payment prompt refused (${r.status} ${String((j.status && (j.status.result_code || j.status.code)) || "")})`.trim());
  return { requestId: attemptId };
}

// Enquiry status: TS paid; TF failed; TE expired; TA ambiguous and TIP in progress (ask again later).
async function check(site, requestId) {
  const r = await call(site, "GET", `/standard/v1/payments/${encodeURIComponent(requestId)}`);
  const tx = r.json && r.json.data && r.json.data.transaction;
  if (r.status !== 200 || !tx || typeof tx.status !== "string") return { state: "unknown", code: String(r.status), desc: "" };
  if (tx.id !== undefined && String(tx.id) !== String(requestId)) return { state: "unknown", code: "mismatch", desc: "the answer was for another payment" };
  const s = tx.status.toUpperCase();
  const reference = typeof tx.airtel_money_id === "string" && tx.airtel_money_id ? tx.airtel_money_id : null;
  if (s === "TS") return { state: "success", code: s, reference, desc: String(tx.message || "").slice(0, 120) };
  if (s === "TF" || s === "TE") return { state: "failed", code: s, desc: String(tx.message || "").slice(0, 120) };
  return { state: "pending", code: s };
}

function parseCallback(body) {
  const tx = body && body.transaction;
  if (!tx || (typeof tx.id !== "string" && typeof tx.id !== "number")) return null;
  return { requestId: String(tx.id), code: String(tx.status_code || "") };
}
const callbackReply = { ok: true };

module.exports = { name: "airtel", provider: "airtel_money", SANDBOX, start, check, parseCallback, callbackReply, required: ["clientId", "clientSecret"] };
