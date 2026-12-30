// Threats & response (admin only, through the audit.view permission which only admins hold).
const repo = require("../db/repository");
const threats = require("../lib/threats");
const reqctx = require("../lib/reqctx");
const { requireAuth } = require("../lib/auth");
const stepup = require("../lib/stepup");
const auditchain = require("../lib/auditchain");
const perms = require("../lib/permissions");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");
const lockdown = require("../lib/lockdown");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const IP_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$|^[0-9a-f:]{2,39}$/i;

function admin(req, res) {
  const auth = requireAuth(req, res); if (!auth) return null;
  if (!perms.requirePerm(auth, res, "audit.view")) return null;
  return auth;
}
function cleanIp(v) {
  const ip = String(v || "").trim().toLowerCase();
  if (!IP_RE.test(ip)) throw new HttpError(400, "invalid_request", "ip must be an IPv4 or IPv6 address");
  return ip;
}

// GET /v1/security/threats?hours=72
async function overview(req, res) {
  if (!admin(req, res)) return;
  const q = new URL(req.url, "http://x").searchParams;
  const hours = Math.min(24 * 30, Math.max(1, Number(q.get("hours")) || 72));
  json(res, 200, await threats.overview({ hours }));
}

// POST /v1/security/alerts/:alertId   { status: "acknowledged" | "resolved" | "open" }
async function alertStatus(req, res, params, body) {
  const auth = admin(req, res); if (!auth) return;
  const status = V.oneOf(body.status, ["open", "acknowledged", "resolved"], { field: "status" });
  if (!(await threats.setStatus(params.alertId, status, auth.sub))) throw new HttpError(404, "not_found");
  await repo.audit(auth.sub, "security.alert_" + status, { alertId: params.alertId });
  json(res, 200, { ok: true });
}

// POST /v1/security/blocks   { ip, minutes?, reason? }   (no minutes = until unblocked)
async function blockIp(req, res, params, body) {
  const auth = admin(req, res); if (!auth) return;
  const ip = cleanIp(body.ip);
  const ctx = reqctx.current() || {};
  if (ip === ctx.ip) throw new HttpError(400, "invalid_request", "that is your own address; blocking it would lock you out");
  if (threats.NEVER_BLOCK.has(ip)) throw new HttpError(400, "invalid_request", "the server's own address cannot be blocked");
  let minutes = null;
  if (body.minutes != null) {
    minutes = Number(body.minutes);
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 60 * 24 * 90) throw new HttpError(400, "invalid_request", "minutes must be a whole number from 5 to 129600");
  }
  const reason = V.text(body.reason, { field: "reason", max: 200 }) || "blocked by an admin";
  await threats.block(ip, { reason, by: auth.sub, minutes });
  await repo.audit(auth.sub, "security.ip_blocked", { ip, minutes, reason });
  json(res, 201, { ok: true, blocked: await threats.listBlocks() });
}

// POST /v1/security/unblock   { ip }
async function unblockIp(req, res, params, body) {
  const auth = admin(req, res); if (!auth) return;
  stepup.requireFresh(auth); // letting an attacker's address back in needs a fresh proof (blocking stays one click)
  const ip = cleanIp(body.ip);
  if (!(await threats.unblock(ip))) throw new HttpError(404, "not_found", "that address is not blocked");
  await repo.audit(auth.sub, "security.ip_unblocked", { ip });
  json(res, 200, { ok: true, blocked: await threats.listBlocks() });
}

// GET /v1/security/lockdown   -> { on, until?, reason?, setBy?, setAt? }
async function lockdownGet(req, res) {
  if (!admin(req, res)) return;
  json(res, 200, { lockdown: await lockdown.state(true) });
}
// POST /v1/security/lockdown   { on: true, minutes, reason?, signOutOthers? } | { on: false }
// Super admins only (a property's admin cannot pause everyone else), with a fresh "Confirm it's you".
async function lockdownSet(req, res, params, body) {
  const auth = admin(req, res); if (!auth) return;
  if (auth.role !== "admin" || auth.propertyId) throw new HttpError(403, "forbidden", "only a super admin can start or end a lockdown");
  stepup.requireFresh(auth);
  if (body.on === false) {
    const was = await lockdown.end();
    await repo.audit(auth.sub, "security.lockdown_ended", { wasOn: was });
    return json(res, 200, { lockdown: await lockdown.state(true) });
  }
  if (body.on !== true) throw new HttpError(400, "invalid_request", "on must be true or false");
  const minutes = Number(body.minutes);
  const reason = V.text(body.reason, { field: "reason", max: 200 }) || "";
  const s = await lockdown.start({ minutes, reason, by: auth.sub });
  const signedOut = body.signOutOthers === true ? await lockdown.signOutOthers() : 0;
  await repo.audit(auth.sub, "security.lockdown_started", { minutes, until: s.until, reason, signedOut });
  json(res, 200, { lockdown: s, signedOut });
}

// GET /v1/security/audit-verify[?seq=N&hash=H]   Re-checks the whole hash chain of the audit trail; with seq and hash
// (from a fingerprint email) it also checks that entry N still has that fingerprint.
async function auditVerify(req, res) {
  const auth = admin(req, res); if (!auth) return;
  const q = new URL(req.url, "http://x").searchParams;
  let anchor = null;
  if (q.has("seq") || q.has("hash")) {
    const seq = Number(q.get("seq")), hash = String(q.get("hash") || "").trim().toLowerCase();
    if (!Number.isInteger(seq) || seq < 1 || !/^[0-9a-f]{64}$/.test(hash)) return json(res, 400, { error: "invalid_request", detail: "seq must be an entry number and hash the 64-character fingerprint" });
    anchor = { seq, hash };
  }
  const result = await auditchain.verify(anchor);
  await repo.audit(auth.sub, "security.audit_verified", { ok: result.ok, checked: result.checked, brokenAt: result.brokenAt, ...(anchor ? { anchorSeq: anchor.seq, anchorOk: result.anchor.ok } : {}) });
  json(res, 200, result);
}

module.exports = { overview, alertStatus, blockIp, unblockIp, auditVerify, lockdownGet, lockdownSet };
