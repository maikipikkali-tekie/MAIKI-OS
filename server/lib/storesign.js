// How the app and the property's media server (media-store.js) trust each other. Shared by both, so the rules match.
//
//   requests   every call from the app is signed with the store password: HMAC-SHA256 over
//              "<METHOD>\n<path and query>\n<time ms>\n<nonce>\n<SHA-256 of the body>", sent in X-Maiki-Time,
//              X-Maiki-Nonce, X-Maiki-Body-SHA256 and X-Maiki-Signature. The store refuses a time more than 5 minutes
//              off, a body that does not match its hash, and any signature it has already seen (no replays).
//   playback   a TV's <video> cannot send headers, so films are fetched with an expiring link:
//              /play/<area>/<owner>/<file>?e=<expiry ms>&s=<signature>, signed with a key derived from the password.
//              /thumb/<area>/<owner>/<file>?e=&s= the same for a film's thumbnail, with a key of its own.
//              A link names one file, and only until it expires.
const crypto = require("crypto");

const WINDOW_MS = 5 * 60000;
const sha256 = (buf) => crypto.createHash("sha256").update(buf || Buffer.alloc(0)).digest("hex");
const canonical = (method, pathq, ts, nonce, bodyHash) => `${String(method).toUpperCase()}\n${pathq}\n${ts}\n${nonce}\n${bodyHash}`;
const mac = (secret, text) => crypto.createHmac("sha256", String(secret)).update(text).digest("hex");
const same = (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Headers that sign one request. body: a Buffer (or nothing). */
function headers(secret, method, pathq, body) {
  const ts = String(Date.now()), nonce = crypto.randomBytes(12).toString("hex"), bodyHash = sha256(body);
  return { "X-Maiki-Time": ts, "X-Maiki-Nonce": nonce, "X-Maiki-Body-SHA256": bodyHash, "X-Maiki-Signature": mac(secret, canonical(method, pathq, ts, nonce, bodyHash)) };
}

/**
 * Check a signed request's headers (the body hash is checked by the caller once the body is read).
 * seen: a Map(signature -> time) kept by the caller. Returns null when good, else the reason.
 */
function check(secret, method, pathq, h, seen, now = Date.now()) {
  const ts = String(h["x-maiki-time"] || ""), nonce = String(h["x-maiki-nonce"] || ""), bodyHash = String(h["x-maiki-body-sha256"] || "").toLowerCase();
  const sig = String(h["x-maiki-signature"] || "").toLowerCase();
  if (!/^\d{10,16}$/.test(ts) || Math.abs(now - Number(ts)) > WINDOW_MS) return "stale or missing time";
  if (!/^[0-9a-f]{16,64}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(bodyHash)) return "missing signature details";
  if (!same(sig, mac(secret, canonical(method, pathq, ts, nonce, bodyHash)))) return "bad signature";
  if (seen) {
    for (const [s, at] of seen) if (now - at > 2 * WINDOW_MS) seen.delete(s); else break; // oldest first
    if (seen.has(sig)) return "already received";
    seen.set(sig, now);
  }
  return null;
}

const playKey = (secret) => crypto.createHmac("sha256", String(secret)).update("maiki-media-play").digest();
const playSig = (secret, rel, exp) => crypto.createHmac("sha256", playKey(secret)).update(`${rel}.${exp}`).digest("base64url").slice(0, 32);
/** A play link's path and query for one file: rel is "<area>/<owner>/<file path>". */
function playLink(secret, rel, ttlMs) {
  const exp = Math.ceil((Date.now() + ttlMs) / 60000) * 60000;
  return `/play/${rel.split("/").map(encodeURIComponent).join("/")}?e=${exp}&s=${playSig(secret, rel, exp)}`;
}
function playOk(secret, rel, e, s, now = Date.now()) {
  const exp = Number(e);
  if (!Number.isFinite(exp) || exp < now || exp > now + 3 * 86400000) return false;
  return same(String(s || ""), playSig(secret, rel, exp));
}

// Thumbnails (the still the media server makes of each film) have their own key: a thumbnail link never opens the film,
// and a film's play link never opens its thumbnail.
const thumbKey = (secret) => crypto.createHmac("sha256", String(secret)).update("maiki-media-thumb").digest();
const thumbSig = (secret, rel, exp) => crypto.createHmac("sha256", thumbKey(secret)).update(`${rel}.${exp}`).digest("base64url").slice(0, 32);
/** A thumbnail link's path and query for one file's picture: rel is "<area>/<owner>/<file path>" of the film itself. */
function thumbLink(secret, rel, ttlMs) {
  const exp = Math.ceil((Date.now() + ttlMs) / 60000) * 60000;
  return `/thumb/${rel.split("/").map(encodeURIComponent).join("/")}?e=${exp}&s=${thumbSig(secret, rel, exp)}`;
}
function thumbOk(secret, rel, e, s, now = Date.now()) {
  const exp = Number(e);
  if (!Number.isFinite(exp) || exp < now || exp > now + 3 * 86400000) return false;
  return same(String(s || ""), thumbSig(secret, rel, exp));
}

module.exports = { WINDOW_MS, sha256, headers, check, playLink, playOk, thumbLink, thumbOk };
