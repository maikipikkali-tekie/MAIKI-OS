// Safaricom M-Pesa Daraja: STK Push (Lipa na M-Pesa Online) and STK Push Query. Sandbox only in this phase.
// Daraja does not sign its callbacks, so a callback is never believed on its own: the payment is settled only after
// STK Push Query, sent by us to Daraja, says the same CheckoutRequestID succeeded (lib/payments/index.js).
//
// Site settings (MAIKI_PAYMENT_SITES, see lib/payments/config.js), all from the Daraja portal:
//   {"adapter":"daraja","shortcode":"174379","passkey":"...","consumerKey":"...","consumerSecret":"..."}
//   optional "base" (default the sandbox), "type" ("CustomerPayBillOnline" default, or "CustomerBuyGoodsOnline"
//   with "till" for a till number).
const { fetchJson } = require("./http");

const SANDBOX = "https://sandbox.safaricom.co.ke";
const tokens = new Map(); // consumerKey -> { token, until }

/** YYYYMMDDHHmmss in Nairobi time, as Daraja wants it. */
function stamp(at = Date.now()) {
  const d = new Date(at + 3 * 3600000).toISOString();
  return d.slice(0, 19).replace(/[-:T]/g, "");
}
const password = (site, ts) => Buffer.from(`${site.shortcode}${site.passkey}${ts}`).toString("base64");
/** +2547XXXXXXXX -> 2547XXXXXXXX (Daraja wants no plus). */
const msisdn = (e164) => e164.replace(/^\+/, "");

async function token(site, { fresh = false } = {}) {
  const t = tokens.get(site.consumerKey);
  if (!fresh && t && t.until > Date.now()) return t.token;
  const r = await fetchJson(site, `${site.base || SANDBOX}/oauth/v1/generate?grant_type=client_credentials`, {
    method: "GET", headers: { Authorization: "Basic " + Buffer.from(`${site.consumerKey}:${site.consumerSecret}`).toString("base64") } });
  if (r.status !== 200 || !r.json || typeof r.json.access_token !== "string") throw new Error(`daraja: sign-in refused (${r.status})`);
  const life = Math.max(60, Number(r.json.expires_in) || 3599);
  tokens.set(site.consumerKey, { token: r.json.access_token, until: Date.now() + (life - 60) * 1000 });
  return r.json.access_token;
}
/** POST with the bearer token; one retry with a new token if Daraja says it has expired. */
async function call(site, path, body) {
  for (let i = 0; i < 2; i++) {
    const r = await fetchJson(site, `${site.base || SANDBOX}${path}`, { method: "POST", headers: { Authorization: "Bearer " + (await token(site, { fresh: i > 0 })) }, body });
    if (r.status === 401 && i === 0) continue;
    return r;
  }
}

/** Sends the payment prompt to the payer's phone. Returns { requestId } (the CheckoutRequestID). */
async function start(site, { amount, phone, reference, description, callbackUrl }) {
  if (!Number.isInteger(Number(amount)) || Number(amount) < 1) throw Object.assign(new Error("daraja: M-Pesa takes whole shillings"), { code: "whole_shillings" });
  const ts = stamp(), buyGoods = site.type === "CustomerBuyGoodsOnline";
  const r = await call(site, "/mpesa/stkpush/v1/processrequest", {
    BusinessShortCode: site.shortcode, Password: password(site, ts), Timestamp: ts,
    TransactionType: buyGoods ? "CustomerBuyGoodsOnline" : "CustomerPayBillOnline", Amount: Number(amount),
    PartyA: msisdn(phone), PartyB: buyGoods ? site.till : site.shortcode, PhoneNumber: msisdn(phone),
    CallBackURL: callbackUrl, AccountReference: String(reference).slice(0, 12), TransactionDesc: String(description || "Payment").slice(0, 13),
  });
  const j = r.json || {};
  if (r.status !== 200 || String(j.ResponseCode) !== "0" || typeof j.CheckoutRequestID !== "string")
    throw new Error(`daraja: payment prompt refused (${r.status} ${String(j.errorCode || j.ResponseCode || "")} ${String(j.errorMessage || j.ResponseDescription || "").slice(0, 120)})`.trim());
  return { requestId: j.CheckoutRequestID };
}

// STK Push Query ResultCode: 0 paid; 1032 cancelled by the payer; 1037 phone not reached; 1 not enough money;
// 2001 wrong PIN; anything else a failure. "500.001.1001" (as an error) means it is still being processed.
async function check(site, requestId) {
  const ts = stamp();
  const r = await call(site, "/mpesa/stkpushquery/v1/query", { BusinessShortCode: site.shortcode, Password: password(site, ts), Timestamp: ts, CheckoutRequestID: requestId });
  const j = r.json || {};
  if (String(j.errorCode || "") === "500.001.1001" || (r.status >= 500 && /process/i.test(String(j.errorMessage || "")))) return { state: "pending" };
  if (r.status !== 200 || j.ResultCode === undefined) return { state: "unknown", code: String(j.errorCode || r.status), desc: String(j.errorMessage || "").slice(0, 120) };
  if (j.CheckoutRequestID !== undefined && j.CheckoutRequestID !== requestId) return { state: "unknown", code: "mismatch", desc: "the answer was for another payment" };
  const code = String(j.ResultCode);
  return { state: code === "0" ? "success" : "failed", code, desc: String(j.ResultDesc || "").slice(0, 120) };
}

/** What a callback says. Only a hint: the payment is settled after check() agrees. */
function parseCallback(body) {
  const cb = body && body.Body && body.Body.stkCallback;
  if (!cb || typeof cb.CheckoutRequestID !== "string") return null;
  const items = {};
  for (const it of (cb.CallbackMetadata && Array.isArray(cb.CallbackMetadata.Item) ? cb.CallbackMetadata.Item : [])) if (it && typeof it.Name === "string") items[it.Name] = it.Value;
  return { requestId: cb.CheckoutRequestID, code: String(cb.ResultCode), amount: items.Amount, reference: typeof items.MpesaReceiptNumber === "string" ? items.MpesaReceiptNumber : null };
}
/** Daraja wants this answer whatever we made of the callback; otherwise it sends it again. */
const callbackReply = { ResultCode: 0, ResultDesc: "Accepted" };

module.exports = { name: "daraja", provider: "mpesa", SANDBOX, start, check, parseCallback, callbackReply, stamp, required: ["shortcode", "passkey", "consumerKey", "consumerSecret"] };
