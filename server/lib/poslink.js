// Phase 36: the signed link with Maiki POS (one per property, table pos_links). Maiki POS keeps all the money: room nights,
// bills, payments, cash-ups and KRA. Maiki OS keeps the rooms, guests and staff. Each asks the other over this link.
// Every call, both ways, carries X-Maiki-Key (the link ID), X-Maiki-Time (ms), X-Maiki-Nonce and X-Maiki-Signature:
// HMAC-SHA256(secret, METHOD \n path?query \n time \n nonce \n sha256(body)). More than 5 minutes off, or a nonce seen
// before, is refused. Replies carry X-Maiki-Reply = HMAC(secret, "reply" \n nonce \n sha256(reply body)), so an answer
// cannot be forged on the way back. The secret is sealed with the master key and never shown again after it is made.
const crypto = require("crypto");
const db = require("../db/connection");
const S = require("./secrets");
const tenant = require("./tenant");
const { HttpError } = require("./errors");

const WINDOW_MS = 5 * 60 * 1000, KEEP_MS = 10 * 60 * 1000;
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const signature = (secret, method, target, time, nonce, raw) =>
  crypto.createHmac("sha256", secret).update([String(method).toUpperCase(), target, time, nonce, sha(raw || "")].join("\n")).digest("hex");
const replySignature = (secret, nonce, raw) => crypto.createHmac("sha256", secret).update("reply\n" + nonce + "\n" + sha(raw)).digest("hex");
const equalHex = (a, b) => /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b) && crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

const nonces = new Map();
function fresh(nonce) {
  const now = Date.now();
  if (nonces.size > 5000 || Math.random() < 0.02) for (const [n, exp] of nonces) if (exp < now) nonces.delete(n);
  if (nonces.has(nonce)) return false;
  nonces.set(nonce, now + KEEP_MS);
  return true;
}

/** The link of a property, with its secret opened. Read as the system: the caller may not be signed in. */
async function forProperty(propertyId) {
  if (!require("./modules").on("pos")) return null; // MAIKI_MODULES_OFF=pos: no link, check-out works as before
  const row = await tenant.system(() => db.get("SELECT * FROM pos_links WHERE property_id = ?", [propertyId]));
  return row ? { ...row, secret: S.open(row.secret_sealed) } : null;
}
const usable = (l) => !!(l && Number(l.enabled) === 1 && l.pos_url);

/** Checks a request from Maiki POS. Returns the link (and the nonce to sign the reply with), or null. */
async function verify(req, rawBody) {
  const h = (n) => String(req.headers[n] || "");
  const keyId = h("x-maiki-key"), time = h("x-maiki-time"), nonce = h("x-maiki-nonce"), sig = h("x-maiki-signature").toLowerCase();
  if (!require("./modules").on("pos")) return null;
  if (!/^lnk_[a-f0-9]{12}$/.test(keyId) || !/^\d{12,14}$/.test(time) || Math.abs(Date.now() - Number(time)) > WINDOW_MS || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) return null;
  const row = await tenant.system(() => db.get("SELECT * FROM pos_links WHERE key_id = ?", [keyId]));
  if (!usable(row)) return null;
  const secret = S.open(row.secret_sealed);
  if (!equalHex(sig, signature(secret, req.method, req.url, time, nonce, rawBody || "")) || !fresh("in:" + nonce)) return null;
  return { ...row, secret, nonce };
}
/** Answers a verified request with a signed reply. */
function reply(res, link, status, obj, type = "application/json") {
  const body = Buffer.isBuffer(obj) ? obj : Buffer.from(JSON.stringify(obj));
  res.statusCode = status;
  res.setHeader("Content-Type", type);
  if (link) res.setHeader("X-Maiki-Reply", replySignature(link.secret, link.nonce, body));
  res.end(body);
}

/** Calls Maiki POS for a property: { status, data } (data is a Buffer for images). Throws HttpError 502 when it does not answer. */
async function call(link, method, path, body, { raw = false, timeoutMs = 8000 } = {}) {
  const base = String(link.pos_url).replace(/\/$/, "") + "/";
  const url = new URL(path.replace(/^\//, ""), base);
  const target = url.pathname + url.search;
  const payload = body ? JSON.stringify(body) : "";
  const time = String(Date.now()), nonce = crypto.randomBytes(16).toString("hex");
  let r;
  try {
    r = await fetch(url, { method, body: payload || undefined, signal: AbortSignal.timeout(timeoutMs),
      headers: { ...(payload ? { "content-type": "application/json" } : {}), "x-maiki-key": link.key_id, "x-maiki-time": time, "x-maiki-nonce": nonce,
        "x-maiki-signature": signature(link.secret, method, target, time, nonce, payload) } });
  } catch {
    await note(link.property_id, "Maiki POS did not answer");
    throw new HttpError(502, "pos_unreachable", "Maiki POS did not answer. Check that it is running.");
  }
  const buf = Buffer.from(await r.arrayBuffer());
  if (!equalHex(String(r.headers.get("x-maiki-reply") || "").toLowerCase(), replySignature(link.secret, nonce, buf))) {
    await note(link.property_id, "Maiki POS refused the link (check the link ID and secret there)");
    throw new HttpError(502, "pos_refused", "Maiki POS refused the link. Check the link ID and secret saved there.");
  }
  await note(link.property_id, null);
  if (raw) return { status: r.status, data: buf, type: r.headers.get("content-type") || "application/octet-stream" };
  let data = {};
  try { data = JSON.parse(buf.toString("utf8") || "{}"); } catch { throw new HttpError(502, "pos_bad_answer", "Maiki POS sent an answer that could not be read."); }
  return { status: r.status, data };
}
// Remembers the last success or problem, for the settings screen. Never fails the call it describes.
const lastNote = new Map();
async function note(propertyId, error) {
  const key = propertyId + ":" + (error || "ok");
  if (lastNote.get(propertyId) === key) return;
  lastNote.set(propertyId, key);
  try {
    await tenant.system(() => error
      ? db.run("UPDATE pos_links SET last_error = ? WHERE property_id = ?", [String(error).slice(0, 200), propertyId])
      : db.run("UPDATE pos_links SET last_ok_at = ?, last_error = NULL WHERE property_id = ?", [new Date().toISOString(), propertyId]));
  } catch (e) { console.error("[poslink]", e.message); }
}

/** What the guest owes on the Maiki POS room bill, asked before check-out. reachable:false when POS does not answer. */
async function balance(propertyId, stayId) {
  const link = await forProperty(propertyId);
  if (!usable(link)) return null;
  try {
    const { status, data } = await call(link, "GET", "/api/v1/link/balance?stay=" + encodeURIComponent(stayId), null, { timeoutMs: 6000 });
    if (status !== 200) return { stayId, reachable: false, owed: 0 };
    return { stayId, reachable: true, found: !!data.found, owed: Math.max(0, Number(data.owed) || 0), currency: data.currency || "KES" };
  } catch { return { stayId, reachable: false, owed: 0 }; }
}
/** Tells Maiki POS that rooms or stays changed, so it pulls them now instead of within the minute. Never waits or fails. */
function ping(propertyId) {
  forProperty(propertyId).then((link) => usable(link) && call(link, "POST", "/api/v1/link/ping", {}, { timeoutMs: 4000 })).catch(() => {});
}

module.exports = { signature, replySignature, verify, reply, call, forProperty, usable, balance, ping, WINDOW_MS };
