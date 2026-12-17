// RFC 6238 time-based one-time passwords (what Google Authenticator, Authy,
// Microsoft Authenticator and 1Password all speak). HMAC-SHA1, 30 s steps.
const crypto = require("crypto");
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(str) {
  let bits = 0, value = 0; const out = [];
  for (const c of str.replace(/=+$/, "").toUpperCase()) { const i = B32.indexOf(c); if (i < 0) throw new Error("bad base32"); value = (value << 5) | i; bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
const newSecret = () => base32(crypto.randomBytes(20));
function hotp(secretB32, counter, digits = 6) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", unbase32(secretB32)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const code = ((h[o] & 0x7f) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 10 ** digits;
  return String(code).padStart(digits, "0");
}
const stepOf = (ms = Date.now()) => Math.floor(ms / 30000);
// Accepts the current step and one either side (clock drift). Returns the matched step or null.
function verify(secretB32, code, { at = Date.now(), lastUsedStep = 0, window = 1, digits = 6 } = {}) {
  if (typeof code !== "string" || !/^\d{6,8}$/.test(code)) return null;
  const now = stepOf(at);
  for (let s = now - window; s <= now + window; s++) {
    const exp = Buffer.from(hotp(secretB32, s, digits)), got = Buffer.from(code);
    if (exp.length === got.length && crypto.timingSafeEqual(exp, got) && s > lastUsedStep) return s;
  }
  return null;
}
const otpauthUri = (secret, account, issuer = "Maiki OS") =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
module.exports = { newSecret, hotp, verify, stepOf, otpauthUri, base32, unbase32 };
