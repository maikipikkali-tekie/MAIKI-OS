// Emailed one-time codes: confirming an address ("verify") and the lost-phone sign-in ("signin").
// A code is random, kept only as a hash, works once, for 10 minutes, and dies after 5 wrong tries. Asking again
// replaces the previous code. How often one can be asked for is limited per person (on top of the per-address
// sign-in limit in server.js), so this cannot be used to flood someone's mailbox.
const crypto = require("crypto");
const db = require("../db/connection");
const { id } = require("./ids");
const mailer = require("./mailer");
const ratelimit = require("./ratelimit");
const { HttpError } = require("./errors");

const TTL_MS = 10 * 60000, MAX_TRIES = 5;
const LIMITS = { verify: [[3, 10 * 60000]], signin: [[1, 60000], [5, 3600000]] }; // [how many, per how long]
const hash = (codeId, code) => crypto.createHash("sha256").update(`${codeId}:${code}`).digest("hex");
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

const TEXT = {
  verify: (code) => ({ subject: "Confirm your email for Maiki OS", text:
    `Your code to confirm this email address for Maiki OS sign-in is:\n\n    ${code}\n\nIt works once, for 10 minutes. If you did not ask for it, you can ignore this email: nothing changes without the code.\n` }),
  signin: (code) => ({ subject: "Your Maiki OS sign-in code", text:
    `Your Maiki OS sign-in code is:\n\n    ${code}\n\nIt works once, for 10 minutes. Never give it to anyone: Maiki staff will never ask for it.\nIf you did not just sign in, someone has your password: change it, and tell your admin.\n` }),
};

/** Makes a new code for this person and purpose, emails it to `email`, and returns where it went (masked). */
async function issue(user, purpose, email) {
  if (!mailer.enabled()) throw new HttpError(503, "email_off", "this server cannot send email yet; ask your admin");
  for (const [n, ms] of LIMITS[purpose]) {
    const r = ratelimit.hit(`emailcode:${purpose}:${user.id}:${ms}`, n, ms);
    if (!r.allowed) throw new HttpError(429, "too_many_codes", `a code was sent just now; wait ${r.retryAfterSec} s and ask again`);
  }
  const digits = purpose === "signin" ? 8 : 6; // 8: never mistaken for a 6-digit authenticator code
  const code = String(crypto.randomInt(0, 10 ** digits)).padStart(digits, "0");
  const codeId = id("ec"), now = Date.now();
  await db.run("DELETE FROM email_codes WHERE created_at < ?", [new Date(now - 86400000).toISOString()]);
  await db.run("DELETE FROM email_codes WHERE user_id = ? AND purpose = ? AND used_at IS NULL", [user.id, purpose]);
  await db.run("INSERT INTO email_codes (id, user_id, purpose, email, code_hash, attempts, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
    [codeId, user.id, purpose, email, hash(codeId, code), new Date(now).toISOString(), new Date(now + TTL_MS).toISOString()]);
  try { await mailer.send({ to: email, ...TEXT[purpose](code) }); }
  catch (e) {
    await db.run("DELETE FROM email_codes WHERE id = ?", [codeId]);
    console.warn(`[email] ${purpose} code to ${mailer.mask(email)} not sent: ${e.message}`);
    throw new HttpError(502, "email_failed", "the email could not be sent; try again in a minute, or ask your admin");
  }
  return { sent: true, to: mailer.mask(email), expiresInSec: TTL_MS / 1000 };
}

/** Uses the person's current code if `code` matches it. Returns the address it was sent to, or null.
 *  A wrong try counts against the code; only one request can use a right one. */
async function use(userId, purpose, code) {
  const row = await db.get("SELECT * FROM email_codes WHERE user_id = ? AND purpose = ? AND used_at IS NULL ORDER BY created_at DESC LIMIT 1", [userId, purpose]);
  if (!row || new Date(row.expires_at).getTime() <= Date.now() || Number(row.attempts) >= MAX_TRIES) return null;
  if (!same(hash(row.id, code), row.code_hash)) {
    await db.run("UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?", [row.id]);
    return null;
  }
  const r = await db.run("UPDATE email_codes SET used_at = ? WHERE id = ? AND used_at IS NULL AND attempts < ?", [new Date().toISOString(), row.id, MAX_TRIES]);
  return r.changes === 1 ? row.email : null;
}

module.exports = { issue, use, TTL_MS, MAX_TRIES };
