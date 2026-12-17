// Stands in for Safaricom Daraja / Airtel Open API in this prototype.
// Maiki never sees a PIN or full mobile money login here either — this
// module only ever produces a provider reference and a later signed
// callback, exactly matching what the real integration will hand back.

const crypto = require("crypto");
const { id } = require("./ids");

function sign(secret, body) {
  return crypto.createHmac("sha256", secret).update(body).digest("hex");
}

// Simulates the provider calling Maiki's webhook some time after STK push,
// with ~90% success — mirrors real-world guest-approves-or-ignores behavior.
// `secret` is fetched by the caller from the database (property_secrets),
// never hardcoded here.
// MAIKI_PAYMENT_SIMULATOR=0 switches the automatic callback off, so only real (or test-sent) callbacks settle a payment.
function simulateStkPush({ secret, invoiceId, paymentAttemptId, amount }, onCallback) {
  if (/^(0|off|false|no)$/i.test(String(process.env.MAIKI_PAYMENT_SIMULATOR || ""))) return;
  const delayMs = 900 + Math.random() * 1600;
  setTimeout(() => {
    const succeeded = Math.random() < 0.9;
    const payload = {
      invoiceId,
      paymentAttemptId,
      providerReference: id("ref").toUpperCase(),
      amount,
      status: succeeded ? "success" : "failed",
      timestamp: Date.now(),
    };
    const body = JSON.stringify(payload);
    const signature = sign(secret, body);
    onCallback({ body, signature });
  }, delayMs);
}

function verifySignature(secret, body, signature) {
  if (!secret) return false;
  const expected = sign(secret, body);
  // Compare fixed-length digests so neither the content nor the length of a guess leaks through timing.
  const d = (v) => crypto.createHash("sha256").update(String(v == null ? "" : v)).digest();
  return crypto.timingSafeEqual(d(signature), d(expected)) && String(signature).length === expected.length;
}

module.exports = { simulateStkPush, verifySignature };
