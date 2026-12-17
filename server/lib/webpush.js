// Phone alerts (Web Push), with Node's built-in crypto only.
//   - Message encryption: RFC 8291 (ECDH P-256 + HKDF, "aes128gcm" content coding, RFC 8188).
//   - Server identification: VAPID, RFC 8292 (an ES256-signed JWT).
// The browser vendor's push service carries the message but cannot read it: only the phone that subscribed
// holds the key. Even so, a message says only what the bell says ("New job: Room 112, Wi-Fi"); the phone
// opens the app to see more, through the normal signed-in, property-checked API.
//
// Safety: the server only ever sends to the browser vendors' push services (an allow-list of hosts over
// HTTPS), so a made-up "subscription" cannot point the server at an internal address.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
// The database is loaded on first use, so the crypto can be used (and tested) on its own.
const D = () => require("../db/connection");
const { id } = require("./ids");

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const unb64u = (s) => Buffer.from(String(s), "base64url");

// ---------------------------------------------------------------- VAPID keys
// Production: set MAIKI_VAPID_PUBLIC_KEY and MAIKI_VAPID_PRIVATE_KEY (base64url, as made by any VAPID tool) and
// MAIKI_VAPID_SUBJECT (a mailto: or https: contact for the push services). Otherwise a key pair is made on first
// start and kept next to the dev key, with the private half sealed by the master key (lib/secrets.js).
let KEYS = null;
function keys() {
  if (KEYS) return KEYS;
  if (process.env.MAIKI_VAPID_PUBLIC_KEY && process.env.MAIKI_VAPID_PRIVATE_KEY) {
    KEYS = { publicKey: process.env.MAIKI_VAPID_PUBLIC_KEY, privateKey: process.env.MAIKI_VAPID_PRIVATE_KEY };
  } else {
    const secrets = require("./secrets");
    const f = process.env.MAIKI_VAPID_FILE || path.join(__dirname, "..", ".maiki-vapid.json");
    if (fs.existsSync(f)) {
      const saved = JSON.parse(fs.readFileSync(f, "utf8"));
      KEYS = { publicKey: saved.publicKey, privateKey: secrets.open(saved.privateKey) };
    } else {
      const ecdh = crypto.createECDH("prime256v1"); ecdh.generateKeys();
      KEYS = { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
      try { fs.writeFileSync(f, JSON.stringify({ publicKey: KEYS.publicKey, privateKey: secrets.seal(KEYS.privateKey) }), { mode: 0o600 }); }
      catch (e) { console.error("[push] could not save the generated keys (kept for this run only):", e.code || e.message); } // e.g. a file briefly locked on Windows
      console.warn("[push] MAIKI_VAPID_* not set: generated a key pair for phone alerts. Set them in production so alerts survive a move.");
    }
  }
  const pub = unb64u(KEYS.publicKey);
  if (pub.length !== 65 || pub[0] !== 4 || unb64u(KEYS.privateKey).length !== 32) throw new Error("[push] VAPID keys are not P-256 keys");
  return KEYS;
}
const publicKey = () => keys().publicKey;
const subject = () => process.env.MAIKI_VAPID_SUBJECT || "mailto:alerts@maiki.invalid";

/** A private P-256 key (32 bytes) plus its public point (65 bytes) as a KeyObject for signing. */
function signingKey(privB64u, pubB64u) {
  const pub = unb64u(pubB64u);
  return crypto.createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: privB64u, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) } });
}

/** The VAPID Authorization header for one push service origin (RFC 8292). */
function vapidHeader(audience, { now = Date.now(), k = keys() } = {}) {
  const head = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64u(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject() }));
  const sig = crypto.sign("sha256", Buffer.from(`${head}.${claims}`), { key: signingKey(k.privateKey, k.publicKey), dsaEncoding: "ieee-p1363" });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${k.publicKey}`;
}

// ---------------------------------------------------------------- encryption (RFC 8291)
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();

/**
 * Encrypt one message for one subscription. `uaPublic` (65 bytes) and `authSecret` (16 bytes) come from the
 * browser. `asPrivate` and `salt` are random unless given (the RFC test vector gives them).
 */
function encrypt(plaintext, uaPublic, authSecret, { asPrivate = null, salt = crypto.randomBytes(16) } = {}) {
  const ecdh = crypto.createECDH("prime256v1");
  if (asPrivate) ecdh.setPrivateKey(asPrivate); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, ecdhSecret);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);
  const c = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

// ---------------------------------------------------------------- subscriptions
const DEFAULT_HOSTS = ["fcm.googleapis.com", "*.push.services.mozilla.com", "*.notify.windows.com", "web.push.apple.com", "*.push.apple.com"];
const MAX_PER_USER = 10;

function allowedHosts() {
  const extra = String(process.env.MAIKI_PUSH_ALLOW_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return [...DEFAULT_HOSTS, ...extra];
}
/** Why an endpoint is refused, or null. Only HTTPS push services on the allow-list. */
function endpointProblem(endpoint) {
  if (typeof endpoint !== "string" || endpoint.length > 1000) return "endpoint must be a push service address";
  let u; try { u = new URL(endpoint); } catch { return "endpoint must be a push service address"; }
  const httpOk = process.env.MAIKI_PUSH_ALLOW_HTTP === "1"; // tests only: a stand-in push service on this machine
  if (u.protocol !== "https:" && !(httpOk && u.protocol === "http:")) return "endpoint must use HTTPS";
  if (u.username || u.password) return "endpoint must be a push service address";
  const host = u.host.toLowerCase();
  const ok = allowedHosts().some((h) => (h.startsWith("*.") ? host.endsWith(h.slice(1)) && host.length > h.length - 1 : host === h));
  return ok ? null : "that push service is not supported";
}
/** Validate the browser's keys: a P-256 public point and a 16-byte secret. */
function keyProblem(keysIn) {
  if (!keysIn || typeof keysIn !== "object") return "keys are required";
  const p = typeof keysIn.p256dh === "string" ? unb64u(keysIn.p256dh) : Buffer.alloc(0);
  const a = typeof keysIn.auth === "string" ? unb64u(keysIn.auth) : Buffer.alloc(0);
  if (a.length !== 16) return "keys.auth must be 16 bytes";
  if (p.length !== 65 || p[0] !== 4) return "keys.p256dh must be a P-256 public key";
  try { const e = crypto.createECDH("prime256v1"); e.generateKeys(); e.computeSecret(p); } catch { return "keys.p256dh must be a P-256 public key"; }
  return null;
}

/** Save (or move to this person) one phone's subscription. A phone is one endpoint; it belongs to whoever subscribed last. */
async function subscribe(userId, { endpoint, keys: k }) {
  await D().run("DELETE FROM push_subscriptions WHERE endpoint = ?", [endpoint]);
  await D().run("INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at, fails) VALUES (?, ?, ?, ?, ?, ?, 0)",
    [id("psh"), userId, endpoint, k.p256dh, k.auth, new Date().toISOString()]);
  // Keep each person's newest few phones.
  const extra = await D().all("SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1000 OFFSET ?", [userId, MAX_PER_USER]).catch(() => []);
  for (const r of extra) await D().run("DELETE FROM push_subscriptions WHERE id = ?", [r.id]);
}
async function unsubscribe(userId, endpoint) {
  return (await D().run("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", [userId, endpoint])).changes;
}
async function count(userId) {
  const r = await D().get("SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?", [userId]);
  return Number((r || {}).n || 0);
}
/** Forget every phone of a person (signed out everywhere, switched off). */
async function forget(userId) {
  try { await D().run("DELETE FROM push_subscriptions WHERE user_id = ?", [userId]); } catch { /* table may not exist yet during start-up */ }
}

// ---------------------------------------------------------------- sending
const MAX_FAILS = 5;
const TIMEOUT_MS = 10000;

async function sendOne(sub, payload, { urgency = "normal", ttl = 86400 } = {}) {
  if (endpointProblem(sub.endpoint)) { await D().run("DELETE FROM push_subscriptions WHERE id = ?", [sub.id]); return "dropped"; }
  const body = encrypt(JSON.stringify(payload), unb64u(sub.p256dh), unb64u(sub.auth));
  const u = new URL(sub.endpoint);
  let status = 0;
  try {
    const r = await fetch(sub.endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Authorization: vapidHeader(u.origin), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(ttl), Urgency: urgency },
      body,
    });
    status = r.status;
    try { await r.arrayBuffer(); } catch { /* ignore the body */ }
  } catch { status = 0; }
  if (status >= 200 && status < 300) { await D().run("UPDATE push_subscriptions SET fails = 0, last_ok_at = ? WHERE id = ?", [new Date().toISOString(), sub.id]); return "sent"; }
  // Gone (unsubscribed, app removed): forget it. Anything else: count, and give up after a few.
  if (status === 404 || status === 410) { await D().run("DELETE FROM push_subscriptions WHERE id = ?", [sub.id]); return "gone"; }
  await D().run("UPDATE push_subscriptions SET fails = fails + 1 WHERE id = ?", [sub.id]);
  await D().run("DELETE FROM push_subscriptions WHERE id = ? AND fails >= ?", [sub.id, MAX_FAILS]);
  return "failed";
}

/**
 * Alert one person's phones. Never throws and never waits on the push services for the caller: an alert
 * problem must never break or slow the action that caused it.
 */
function notify(userId, { title, body = "", url = "/", tag = null, urgent = false }) {
  if (process.env.MAIKI_PUSH === "off") return Promise.resolve([]);
  const run = async () => {
    const subs = await D().all("SELECT * FROM push_subscriptions WHERE user_id = ?", [userId]);
    if (!subs.length) return [];
    const u = await D().get("SELECT disabled_at FROM users WHERE id = ?", [userId]);
    if (!u || u.disabled_at) return [];
    const payload = { title: String(title).slice(0, 80), body: String(body).slice(0, 160), url: safeUrl(url), tag: tag ? String(tag).slice(0, 64) : undefined };
    return Promise.all(subs.map((s) => sendOne(s, payload, { urgency: urgent ? "high" : "normal" }).catch(() => "failed")));
  };
  return run().catch((e) => { console.error("[push] could not send:", e.message); return []; });
}
/** Only paths on this site: a message can never send the phone somewhere else. */
const safeUrl = (u) => (typeof u === "string" && /^\/(?!\/)[\w\-./#?=&%]*$/.test(u) ? u : "/");

module.exports = { publicKey, vapidHeader, encrypt, endpointProblem, keyProblem, subscribe, unsubscribe, count, forget, notify, sendOne, safeUrl, signingKey, _reset: () => { KEYS = null; } };
