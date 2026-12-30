// Minimal signed-token auth so the prototype needs zero external deps.
// Real version: proper OAuth2/OIDC via the Identity & Access service, with
// MFA enforced for manager/admin roles per the security master prompt.

const crypto = require("crypto");
const repository = require("../db/repository");

// Simulates a secret held by the Identity service — never hardcoded like
// this in production; would live in the secrets manager.
// Set MAIKI_SESSION_SECRET so sign-ins survive a restart; otherwise a new secret is made each boot.
const SESSION_SECRET = process.env.MAIKI_SESSION_SECRET || crypto.randomBytes(32).toString("hex");
if (!process.env.MAIKI_SESSION_SECRET) console.warn("[auth] MAIKI_SESSION_SECRET not set: everyone is signed out when the server restarts.");

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(str) {
  str = str.replace(/-/g, "+").replace(/_/g, "/");
  while (str.length % 4) str += "=";
  return Buffer.from(str, "base64").toString("utf8");
}

// Session tokens are short-lived and scoped to a single property, per the
// access-control section of the security master prompt.
// kind: "session" (normal), "mfa" (password ok, code pending) or "mfa_setup" (must enrol a device first).
// tv  = the account's token version (lib/userstate.js): bumping it revokes every older token at once.
// sat = when the person last PROVED who they are (password / authenticator code). Dangerous admin actions
//       need a recent one (lib/stepup.js); refreshing a token carries it forward, never renews it.
function issueToken({ sub, role, propertyId, scope, expiresInSec = 900, kind = "session", amr, mcp, oiat, tv, sat }) {
  // oiat = when the person ORIGINALLY signed in; refresh can slide the token but never past the absolute limit.
  const payload = { sub, role, propertyId, scope: scope || null, kind, amr: amr || ["pwd"], mcp: mcp ? 1 : 0, iat: Date.now(), oiat: oiat || Date.now(), exp: Date.now() + expiresInSec * 1000, tv: Number(tv || 0), sat: sat || null };
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("hex");
  return `${body}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("hex");
  const a = Buffer.from(sig), b = Buffer.from(expected);
  // timingSafeEqual throws on unequal lengths, so compare lengths first:
  // a malformed token must be a clean 401, never a 500.
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try { payload = JSON.parse(b64urlDecode(body)); } catch { return null; }
  if (!payload || Date.now() > payload.exp) return null; // expired: no long-lived sessions
  return payload;
}

// Guest self-service tokens are scoped to exactly one room + stay, never a
// general account, per the Payments service spec.
function issueGuestToken({ propertyId, roomId, invoiceId, stayId }) {
  return issueToken({ sub: `guest_${roomId}`, role: "guest", propertyId, scope: { roomId, invoiceId, stayId }, expiresInSec: 1800 });
}

// Legacy ID-only sign-in. Only available when MAIKI_DEV_LOGIN=1 (tests / local demos). Never in production.
async function login(userId) {
  const user = await repository.findUser(userId);
  if (!user) return null;
  // amr "dev": a demo sign-in proves nothing, so it is marked and never mistaken for a real one.
  return issueToken({ sub: user.id, role: user.role, propertyId: user.property_id, amr: ["dev"], tv: user.token_version });
}

function requireAuth(req, res) {
  const header = req.headers["authorization"] || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  const payload = verifyToken(token);
  // Only full sessions open the API: a half-finished sign-in (mfa / mfa_setup) never does.
  if (payload && payload.kind && payload.kind !== "session") {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: "unauthorized", detail: "sign-in not complete" }));
    return null;
  }
  if (!payload) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: "unauthorized", detail: "missing or expired token" }));
    return null;
  }
  // An admin may have switched the account off or changed its role / property since the token was issued.
  const { auth: live, reason } = require("./userstate").check(payload);
  if (!live) {
    res.statusCode = 401;
    res.end(JSON.stringify(reason === "disabled"
      ? { error: "account_disabled", detail: "this account has been switched off; ask an admin" }
      : { error: "session_revoked", detail: "this sign-in was ended (password change, sign-out everywhere or an admin); please sign in again" }));
    return null;
  }
  if (live.mcp && !/^\/v1\/auth\//.test(req.url || "")) {
    res.statusCode = 403;
    res.end(JSON.stringify({ error: "password_change_required", detail: "change your password first" }));
    return null;
  }
  // Risk-based re-check (lib/threats.js requireRecheck): after a flagged sign-in, changes need fresh proof that is newer
  // than the flag. The request is only marked here; db/connection.js refuses its first write with 428, so permission
  // answers (403/404) still come first. Reading, signing out and the step-up itself (all of /v1/auth/) still work.
  const flaggedAt = live.role === "guest" ? 0 : require("./userstate").verifyAfterOf(live.sub);
  if (flaggedAt && !["GET", "HEAD", "OPTIONS"].includes(req.method) && !/^\/v1\/auth\//.test(req.url || "")
    && !(process.env.MAIKI_DEV_LOGIN === "1" && (live.amr || []).includes("dev")) && !(Number(live.sat) > flaggedAt)) {
    const ctx = require("./reqctx").current();
    if (ctx) ctx.recheck = true;
  }
  req.auth = live;
  // Row-level security: from here on this request may only touch rows of these properties.
  require("./tenant").set(require("./userstate").scopeOf(live));
  return live;
}

function requireRole(payload, res, ...allowed) {
  if (!allowed.includes(payload.role)) {
    res.statusCode = 403;
    res.end(JSON.stringify({ error: "forbidden", detail: `role '${payload.role}' cannot perform this action`, allowed }));
    return false;
  }
  return true;
}

module.exports = { issueToken, verifyToken, issueGuestToken, login, requireAuth, requireRole };
