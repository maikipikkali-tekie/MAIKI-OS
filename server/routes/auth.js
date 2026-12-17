// Sign-in: password (+ authenticator-app code for staff), lockout, recovery codes.
const crypto = require("crypto");
const db = require("../db/connection");
const repo = require("../db/repository");
const S = require("../lib/secrets");
const totp = require("../lib/totp");
const { issueToken, verifyToken, requireAuth, login: devLogin } = require("../lib/auth");
const perms = require("../lib/permissions");
const scope = require("../lib/scope");
const { HttpError } = require("../lib/errors");
const { id } = require("../lib/ids");
const userstate = require("../lib/userstate");
const stepup = require("../lib/stepup");
const passwords = require("../lib/passwords");

const MFA_ROLES = (process.env.MAIKI_MFA_ROLES || "manager,admin,technician").split(",");
const MAX_FAILS = Number(process.env.MAIKI_MAX_FAILED_LOGINS || 5);
const LOCK_MIN = Number(process.env.MAIKI_LOCKOUT_MINUTES || 15);
const send = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const bad = () => new HttpError(401, "invalid_credentials", "wrong user ID, password or code");

const mfaRow = (uid) => db.get("SELECT * FROM user_mfa WHERE user_id = ?", [uid]);
const isLocked = (u) => u.locked_until && new Date(u.locked_until).getTime() > Date.now();

async function recordFailure(u, why) {
  const n = Number(u.failed_logins || 0) + 1;
  if (n >= MAX_FAILS) {
    await db.run("UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ?", [new Date(Date.now() + LOCK_MIN * 60000).toISOString(), u.id]);
    await repo.audit(u.id, "auth.locked", { minutes: LOCK_MIN, why });
  } else await db.run("UPDATE users SET failed_logins = ? WHERE id = ?", [n, u.id]);
  await repo.audit(u.id, "auth.failed", { why, attempt: n });
}
const clearFailures = (uid) => db.run("UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?", [uid]);
// A full session. `proved` = the password / code was checked just now (sets the step-up clock).
const session = (u, amr, proved = true) => issueToken({ sub: u.id, role: u.role, propertyId: u.property_id, amr, mcp: Number(u.must_change_password) === 1, tv: userstate.versionOf(u.id) || u.token_version, sat: proved ? Date.now() : null });

// POST /v1/auth/login {userId, password}
async function login(req, res, params, body) {
  const userId = typeof body.userId === "string" ? body.userId.slice(0, 80) : "";
  // Local demos/tests only: ID-only sign-in when explicitly switched on.
  if (process.env.MAIKI_DEV_LOGIN === "1" && body.password === undefined) {
    const user = await repo.findUser(userId);
    if (!user || user.disabled_at) throw bad();
    const token = await devLogin(userId);
    if (!token) throw bad();
    await repo.audit(user.id, "auth.login", { mfa: "skipped_dev" }); // demo sign-ins leave a trace too
    return send(res, 200, { token, role: user.role, name: user.name, mfa: "skipped_dev" });
  }
  if (typeof body.password !== "string" || !userId) throw new HttpError(400, "invalid_request", "userId and password are required");
  const u = await repo.findUser(userId);
  if (!u || !u.password_hash) { await S.burn(body.password); await repo.audit(userId || "unknown", "auth.failed", { why: "unknown_user" }); throw bad(); }
  if (u.disabled_at) { await S.burn(body.password); await repo.audit(u.id, "auth.failed", { why: "account_disabled" }); throw bad(); }
  if (isLocked(u)) {
    await S.burn(body.password);
    await repo.audit(u.id, "auth.blocked", { why: "locked" }); // someone kept trying while the account was locked
    throw new HttpError(423, "account_locked", `too many failed attempts; try again after ${new Date(u.locked_until).toISOString()}`);
  }
  if (!(await S.verifyPassword(body.password, u.password_hash))) { await recordFailure(u, "bad_password"); throw bad(); }

  const mfa = await mfaRow(u.id);
  const enrolled = mfa && Number(mfa.confirmed) === 1;
  if (enrolled) {
    // Password is right, but the account is not signed in until the authenticator code is checked.
    const challenge = issueToken({ sub: u.id, role: u.role, propertyId: u.property_id, kind: "mfa", expiresInSec: 300 });
    return send(res, 200, { mfaRequired: true, challenge });
  }
  if (MFA_ROLES.includes(u.role)) {
    const setupToken = issueToken({ sub: u.id, role: u.role, propertyId: u.property_id, kind: "mfa_setup", expiresInSec: 600 });
    return send(res, 200, { mfaSetupRequired: true, setupToken, name: u.name });
  }
  await clearFailures(u.id);
  await repo.audit(u.id, "auth.login", { mfa: false });
  send(res, 200, { token: session(u, ["pwd"]), role: u.role, name: u.name, mustChangePassword: Number(u.must_change_password) === 1 });
}

// POST /v1/auth/mfa/verify {challenge, code}  (code = 6-digit app code OR a recovery code)
async function mfaVerify(req, res, params, body) {
  const t = verifyToken(body.challenge);
  if (!t || t.kind !== "mfa") throw new HttpError(401, "unauthorized", "challenge missing or expired; sign in again");
  const u = await repo.findUser(t.sub);
  if (!u || u.disabled_at) throw bad();
  if (isLocked(u)) throw new HttpError(423, "account_locked", "too many failed attempts");
  const mfa = await mfaRow(u.id);
  if (!mfa || Number(mfa.confirmed) !== 1) throw bad();
  const code = typeof body.code === "string" ? body.code.trim() : "";
  let used = null;
  const step = totp.verify(S.open(mfa.secret_enc), code, { lastUsedStep: Number(mfa.last_used_step) });
  if (step !== null) {
    // Atomic: only one request can claim a given 30s step, so a code can't be replayed.
    const r = await db.run("UPDATE user_mfa SET last_used_step = ? WHERE user_id = ? AND last_used_step < ?", [step, u.id, step]);
    if (r.changes === 1) used = "totp";
  } else if (/^[0-9a-f]{5}-[0-9a-f]{5}$/i.test(code)) {
    const r = await db.run("UPDATE mfa_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL", [new Date().toISOString(), u.id, S.sha256(code.toLowerCase())]);
    if (r.changes === 1) used = "recovery";
  }
  if (!used) { await recordFailure(u, "bad_mfa_code"); throw bad(); }
  await clearFailures(u.id);
  await repo.audit(u.id, "auth.login", { mfa: used });
  const left = used === "recovery" ? Number((await db.get("SELECT COUNT(*) AS c FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL", [u.id])).c) : undefined;
  send(res, 200, { token: session(u, ["pwd", "otp"]), role: u.role, name: u.name, mustChangePassword: Number(u.must_change_password) === 1, ...(left !== undefined ? { recoveryCodesLeft: left } : {}) });
}

// Who is enrolling? Either a setup token from login (first time) or a normal session (adding MFA voluntarily).
async function enrolUser(req, body) {
  const bearer = (req.headers.authorization || "").replace(/^Bearer /, "");
  const t = verifyToken(body.setupToken || bearer);
  if (!t || !["mfa_setup", "session"].includes(t.kind || "session")) throw new HttpError(401, "unauthorized", "sign in first");
  const u = await repo.findUser(t.sub);
  if (!u) throw new HttpError(401, "unauthorized");
  return { u, viaSetup: t.kind === "mfa_setup" };
}
// POST /v1/auth/mfa/enroll -> shared secret + otpauth:// link (shown once as a QR code in the app)
async function mfaEnroll(req, res, params, body) {
  const { u } = await enrolUser(req, body);
  const existing = await mfaRow(u.id);
  if (existing && Number(existing.confirmed) === 1) throw new HttpError(409, "already_enrolled", "ask an admin to reset your authenticator");
  const secret = totp.newSecret();
  await db.run("DELETE FROM user_mfa WHERE user_id = ?", [u.id]);
  await db.run("INSERT INTO user_mfa (user_id, secret_enc, confirmed) VALUES (?, ?, 0)", [u.id, S.seal(secret)]);
  await repo.audit(u.id, "auth.mfa_enroll_started", {});
  send(res, 200, { secret, otpauthUri: totp.otpauthUri(secret, u.id) });
}
// POST /v1/auth/mfa/confirm {code} -> turns MFA on, returns one-time recovery codes (+ session if via setup)
async function mfaConfirm(req, res, params, body) {
  const { u, viaSetup } = await enrolUser(req, body);
  const mfa = await mfaRow(u.id);
  if (!mfa || Number(mfa.confirmed) === 1) throw new HttpError(409, "invalid_state", "start enrolment first");
  const step = totp.verify(S.open(mfa.secret_enc), String(body.code || "").trim());
  if (step === null) { await recordFailure(u, "bad_enrol_code"); throw bad(); }
  await db.run("UPDATE user_mfa SET confirmed = 1, last_used_step = ? WHERE user_id = ?", [step, u.id]);
  await db.run("DELETE FROM mfa_recovery_codes WHERE user_id = ?", [u.id]);
  const codes = Array.from({ length: 8 }, S.randomCode);
  for (const c of codes) await db.run("INSERT INTO mfa_recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)", [id("rc"), u.id, S.sha256(c)]);
  await repo.audit(u.id, "auth.mfa_enrolled", {});
  send(res, 200, { enrolled: true, recoveryCodes: codes, note: "Save these now. Each works once and they are not shown again.",
    ...(viaSetup ? { token: session(u, ["pwd", "otp"]), role: u.role, name: u.name, mustChangePassword: Number(u.must_change_password) === 1 } : {}) });
}

// POST /v1/auth/password {current, next}
async function changePassword(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const u = await repo.findUser(auth.sub);
  if (!u || !u.password_hash || !(await S.verifyPassword(String(body.current || ""), u.password_hash))) throw bad();
  const problem = passwords.choiceProblem(body.next, { id: u.id, name: u.name });
  if (problem) throw new HttpError(400, "weak_password", problem);
  if (body.next === body.current) throw new HttpError(400, "weak_password", "choose a different password");
  const recent = (await db.all("SELECT password_hash FROM password_history WHERE user_id = ? ORDER BY created_at DESC LIMIT ?", [u.id, HISTORY - 1])).map((r) => r.password_hash);
  if (await passwords.reused(body.next, [u.password_hash, ...recent])) throw new HttpError(400, "weak_password", `choose a password you have not used for your last ${HISTORY} passwords`);
  await rememberOldPassword(u);
  await db.run("UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?", [await S.hashPassword(body.next), u.id]);
  await userstate.bump(u.id); // every other device signed in with the old password is signed out now
  await repo.audit(u.id, "auth.password_changed", { otherSessionsEnded: true });
  send(res, 200, { changed: true, token: session({ ...u, must_change_password: 0 }, auth.amr) });
}

const HISTORY = 5;
async function rememberOldPassword(u) {
  if (!u.password_hash) return;
  await db.run("INSERT INTO password_history (id, user_id, password_hash, created_at) VALUES (?, ?, ?, ?)", [id("ph"), u.id, u.password_hash, new Date().toISOString()]);
  // keep only the most recent ones
  const old = await db.all("SELECT id FROM password_history WHERE user_id = ? ORDER BY created_at DESC LIMIT 100 OFFSET ?", [u.id, HISTORY]);
  for (const r of old) await db.run("DELETE FROM password_history WHERE id = ?", [r.id]);
}

// POST /v1/auth/step-up {password, code?} -> a token that counts as "just proved it's you" for a few minutes.
// Needed before the most dangerous admin actions (lib/stepup.js). Wrong passwords count toward the lockout.
async function stepUp(req, res, params, body) {
  const a = requireAuth(req, res); if (!a) return;
  if (a.role === "guest") throw new HttpError(403, "forbidden");
  const u = await repo.findUser(a.sub);
  if (!u || u.disabled_at) throw new HttpError(401, "unauthorized");
  const fresh = (amr) => send(res, 200, { token: issueToken({ sub: u.id, role: u.role, propertyId: u.property_id, amr, tv: userstate.versionOf(u.id) || u.token_version, oiat: a.oiat, sat: Date.now() }) });
  if (process.env.MAIKI_DEV_LOGIN === "1" && (a.amr || []).includes("dev")) return fresh(a.amr); // demo sign-in: nothing to check
  if (isLocked(u)) throw new HttpError(423, "account_locked", "too many failed attempts");
  if (typeof body.password !== "string" || !(await S.verifyPassword(body.password, u.password_hash || ""))) {
    await recordFailure(u, "bad_step_up_password");
    throw new HttpError(401, "invalid_credentials", "that password is not right");
  }
  const mfa = await mfaRow(u.id);
  if (mfa && Number(mfa.confirmed) === 1) {
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!code) throw new HttpError(400, "code_required", "also enter the code from your authenticator app");
    const step = totp.verify(S.open(mfa.secret_enc), code, { lastUsedStep: Number(mfa.last_used_step) });
    const ok = step !== null && (await db.run("UPDATE user_mfa SET last_used_step = ? WHERE user_id = ? AND last_used_step < ?", [step, u.id, step])).changes === 1;
    if (!ok) { await recordFailure(u, "bad_step_up_code"); throw new HttpError(401, "invalid_credentials", "that code did not work"); }
  }
  await clearFailures(u.id);
  await repo.audit(u.id, "auth.step_up", {});
  fresh(mfa && Number(mfa.confirmed) === 1 ? ["pwd", "otp"] : ["pwd"]);
}

// POST /v1/auth/signout-all -> ends every session of this account (other devices included; this one too).
async function signoutAll(req, res) {
  const a = requireAuth(req, res); if (!a) return;
  if (a.role === "guest") throw new HttpError(403, "forbidden");
  await userstate.bump(a.sub);
  await repo.audit(a.sub, "auth.signout_all", { by: "self" });
  send(res, 200, { ok: true });
}

// POST /v1/auth/refresh -> a fresh 15-minute token while the original sign-in is under 8 hours old (guests: 4).
async function refresh(req, res) {
  const a = requireAuth(req, res); if (!a) return;
  if (a.mcp) throw new HttpError(403, "password_change_required");
  const limitMs = (a.role === "guest" ? 4 : Number(process.env.MAIKI_SESSION_HOURS || 8)) * 3600000;
  if (Date.now() - (a.oiat || a.iat) > limitMs) throw new HttpError(401, "session_expired", "please sign in again");
  if (a.role === "guest") return send(res, 200, { token: issueToken({ sub: a.sub, role: "guest", propertyId: a.propertyId, scope: a.scope, expiresInSec: 900, oiat: a.oiat }) });
  const u = await repo.findUser(a.sub);                       // pick up role changes, deleted users, lockouts
  if (!u || isLocked(u) || u.disabled_at) throw new HttpError(401, "unauthorized", "please sign in again");
  send(res, 200, { token: issueToken({ sub: u.id, role: u.role, propertyId: u.property_id, amr: a.amr, oiat: a.oiat, tv: userstate.versionOf(u.id) || u.token_version, sat: a.sat }) });
}

// Admin: help someone who lost their phone or password. Both actions are audited.
async function adminResetMfa(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.requirePerm(auth, res, "users.help")) return;
  stepup.requireFresh(auth);
  if (!scope.canManageUser(auth, await repo.findUser(params.userId))) throw new HttpError(404, "not_found");
  await db.run("DELETE FROM mfa_recovery_codes WHERE user_id = ?", [params.userId]);
  await db.run("DELETE FROM user_mfa WHERE user_id = ?", [params.userId]);
  await userstate.bump(params.userId); // whoever holds a session made with the old authenticator is out
  await repo.audit(auth.sub, "auth.mfa_reset", { userId: params.userId });
  send(res, 200, { reset: true });
}
async function adminResetPassword(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.requirePerm(auth, res, "users.help")) return;
  stepup.requireFresh(auth);
  const target = await repo.findUser(params.userId);
  if (!scope.canManageUser(auth, target)) throw new HttpError(404, "not_found");
  await rememberOldPassword(target);
  const temp = crypto.randomBytes(9).toString("base64url");
  await db.run("UPDATE users SET password_hash = ?, must_change_password = 1, failed_logins = 0, locked_until = NULL WHERE id = ?", [await S.hashPassword(temp), params.userId]);
  await userstate.bump(params.userId);
  await repo.audit(auth.sub, "auth.password_reset", { userId: params.userId });
  send(res, 200, { temporaryPassword: temp, note: "Give this to the user securely. They must change it at first sign-in." });
}

// First boot: everyone seeded without a password gets one. Set MAIKI_SEED_PASSWORD to choose it,
// otherwise a random one is printed ONCE to the server log. All must change it at first sign-in.
async function ensureCredentials() {
  const rows = await db.all("SELECT id FROM users WHERE password_hash IS NULL AND role <> 'guest'");
  if (!rows.length) return 0;
  const fixed = process.env.MAIKI_SEED_PASSWORD;
  if (fixed) { const p = S.passwordProblem(fixed); if (p) throw new Error("MAIKI_SEED_PASSWORD: " + p); }
  const lines = [];
  for (const r of rows) {
    const pw = fixed || crypto.randomBytes(9).toString("base64url");
    await db.run("UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?", [await S.hashPassword(pw), r.id]);
    if (!fixed) lines.push(`  ${r.id.padEnd(14)} ${pw}`);
  }
  console.log(`[auth] set initial passwords for ${rows.length} user(s); each must change it at first sign-in.`);
  if (lines.length) console.log("[auth] initial passwords (shown once):\n" + lines.join("\n"));
  return rows.length;
}

// Local demos only: lists staff accounts for one-click sign-in. 404 unless MAIKI_DEV_LOGIN=1.
async function devUsers(req, res) {
  if (process.env.MAIKI_DEV_LOGIN !== "1") throw new HttpError(404, "not_found", "not found");
  const rows = await db.all("SELECT id, name, role FROM users WHERE role <> 'guest' AND disabled_at IS NULL ORDER BY id");
  send(res, 200, { users: rows });
}

module.exports = { stepUp, signoutAll, devUsers, refresh, login, mfaVerify, mfaEnroll, mfaConfirm, changePassword, adminResetMfa, adminResetPassword, ensureCredentials, MFA_ROLES };
