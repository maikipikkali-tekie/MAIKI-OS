// Sign-in: password (+ authenticator-app code for staff), lockout, recovery codes, emailed codes for a lost phone,
// forgotten passwords.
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
const tenant = require("../lib/tenant");
const mailer = require("../lib/mailer");
const emailcodes = require("../lib/emailcodes");
const lockdown = require("../lib/lockdown");

const MFA_ROLES = (process.env.MAIKI_MFA_ROLES || "manager,admin,technician").split(",");
const MAX_FAILS = Number(process.env.MAIKI_MAX_FAILED_LOGINS || 5);
const LOCK_MIN = Number(process.env.MAIKI_LOCKOUT_MINUTES || 15);
const send = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const bad = () => new HttpError(401, "invalid_credentials", "wrong user ID, password or code");

const mfaRow = (uid) => db.get("SELECT * FROM user_mfa WHERE user_id = ?", [uid]);
const isLocked = (u) => u.locked_until && new Date(u.locked_until).getTime() > Date.now();

const lockedError = (until) => new HttpError(423, "account_locked", `too many failed attempts; try again after ${new Date(until).toISOString()}`);
const lockUntil = () => new Date(Date.now() + LOCK_MIN * 60000).toISOString();

async function recordFailure(u, why) {
  // Counted in one statement, so guesses sent in parallel are all counted (reading first would let them share a count).
  await db.run(
    `UPDATE users SET locked_until = CASE WHEN failed_logins + 1 >= ? THEN ? ELSE locked_until END,
                      failed_logins = CASE WHEN failed_logins + 1 >= ? THEN 0 ELSE failed_logins + 1 END WHERE id = ?`,
    [MAX_FAILS, lockUntil(), MAX_FAILS, u.id]);
  const after = await repo.findUser(u.id);
  const lockedNow = Number(after.failed_logins) === 0 && isLocked(after);
  if (lockedNow) await repo.audit(u.id, "auth.locked", { minutes: LOCK_MIN, why });
  await repo.audit(u.id, "auth.failed", { why, attempt: lockedNow ? MAX_FAILS : Number(after.failed_logins) });
}

// IDs that cannot sign in (unknown, switched off, no password) "lock" after the same number of tries with the same
// answer as real accounts; otherwise the lock itself would tell an attacker which IDs exist. Kept in memory, bounded.
const ghosts = new Map(); // typed ID -> { n, until }
const GHOSTS_MAX = 5000;
async function refuseGhost(userId, why, password, failure = bad) {
  const key = userId || "unknown";
  await S.burn(password);
  const g = ghosts.get(key) || { n: 0, until: null }; // read and counted with no wait between: parallel guesses all count
  if (g.until && new Date(g.until).getTime() > Date.now()) {
    await repo.audit(key, "auth.blocked", { why: "locked" });
    throw lockedError(g.until);
  }
  g.until = null;
  if (++g.n >= MAX_FAILS) { g.n = 0; g.until = lockUntil(); }
  ghosts.delete(key); ghosts.set(key, g); // newest last
  if (ghosts.size > GHOSTS_MAX) ghosts.delete(ghosts.keys().next().value);
  await repo.audit(key, "auth.failed", { why });
  throw failure();
}
async function refuseIfLocked(u, password) {
  if (!isLocked(u)) return;
  await S.burn(password);
  await repo.audit(u.id, "auth.blocked", { why: "locked" }); // someone kept trying while the account was locked
  throw lockedError(u.locked_until);
}
const clearFailures = (uid) => db.run("UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?", [uid]);
// A full session. `proved` = the password / code was checked just now (sets the step-up clock).
// A sign-in the threat detectors flag while it is being recorded (lib/threats.js requireRecheck) gets a session that
// counts as not proved: its first change asks "Confirm it's you", like every other session of that account.
const flaggedSince = (userId, t0) => userstate.verifyAfterOf(userId) >= t0;
const session = (u, amr, proved = true) => issueToken({ sub: u.id, role: u.role, propertyId: u.property_id, amr, mcp: Number(u.must_change_password) === 1, tv: userstate.versionOf(u.id) || u.token_version, sat: proved ? Date.now() : null });

// POST /v1/auth/login {userId, password}
async function login(req, res, params, body) {
  const userId = typeof body.userId === "string" ? body.userId.slice(0, 80) : "";
  // Local demos/tests only: ID-only sign-in when explicitly switched on.
  if (process.env.MAIKI_DEV_LOGIN === "1" && body.password === undefined) {
    const user = await repo.findUser(userId);
    await lockdown.gate(user, userId);
    if (!user || user.disabled_at) throw bad();
    const token = await devLogin(userId);
    if (!token) throw bad();
    await repo.audit(user.id, "auth.login", { mfa: "skipped_dev" }); // demo sign-ins leave a trace too
    return send(res, 200, { token, role: user.role, name: user.name, mfa: "skipped_dev" });
  }
  if (typeof body.password !== "string" || !userId) throw new HttpError(400, "invalid_request", "userId and password are required");
  const u = await repo.findUser(userId);
  await lockdown.gate(u, userId); // during a lockdown only super admins get as far as the password check
  if (!u || !u.password_hash) return refuseGhost(userId, "unknown_user", body.password);
  if (u.disabled_at) return refuseGhost(u.id, "account_disabled", body.password);
  await refuseIfLocked(u, body.password);
  if (!(await S.verifyPassword(body.password, u.password_hash))) { await recordFailure(u, "bad_password"); throw bad(); }
  // Guesses sent in parallel may have locked the account while this one was being checked: then it does not count.
  await refuseIfLocked(await repo.findUser(u.id), body.password);
  if (u.temp_password_expires_at && new Date(u.temp_password_expires_at).getTime() <= Date.now()) {
    // Only someone who knows the temporary password sees this, and it no longer opens anything.
    await repo.audit(u.id, "auth.failed", { why: "temp_password_expired" });
    throw new HttpError(401, "temp_password_expired", "this temporary password has expired; ask your admin for a new one");
  }
  // The one moment we hold the real password: replace a hash made with older, weaker settings.
  if (S.needsRehash(u.password_hash)) await db.run("UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?", [await S.hashPassword(body.password), u.id, u.password_hash]);

  const mfa = await mfaRow(u.id);
  const enrolled = mfa && Number(mfa.confirmed) === 1;
  if (enrolled) {
    // Password is right, but the account is not signed in until the authenticator code is checked.
    const challenge = issueToken({ sub: u.id, role: u.role, propertyId: u.property_id, kind: "mfa", expiresInSec: 300, tv: u.token_version });
    // emailCode: this person can ask for a code by email instead (a confirmed address, and a server that can send).
    return send(res, 200, { mfaRequired: true, challenge, ...(u.email && mailer.enabled() ? { emailCode: true } : {}) });
  }
  if (MFA_ROLES.includes(u.role)) {
    const setupToken = issueToken({ sub: u.id, role: u.role, propertyId: u.property_id, kind: "mfa_setup", expiresInSec: 600, tv: u.token_version });
    return send(res, 200, { mfaSetupRequired: true, setupToken, name: u.name });
  }
  await clearFailures(u.id);
  const t0 = Date.now();
  await repo.audit(u.id, "auth.login", { mfa: false });
  send(res, 200, { token: session(u, ["pwd"], !flaggedSince(u.id, t0)), role: u.role, name: u.name, mustChangePassword: Number(u.must_change_password) === 1 });
}

/** The account behind a half-finished sign-in (code pending, or authenticator set-up), if that step is still good. */
async function halfSignedIn(token, kind) {
  const expired = () => new HttpError(401, "signin_expired", "this sign-in step has expired; please sign in again");
  const t = verifyToken(token);
  if (!t || t.kind !== kind) throw expired();
  const u = await repo.findUser(t.sub);
  // A password reset, authenticator reset or switch-off since the password was checked ends this step too.
  if (!u || u.disabled_at || Number(t.tv || 0) !== Number(u.token_version || 0)) throw expired();
  if (isLocked(u)) throw lockedError(u.locked_until);
  return u;
}

// POST /v1/auth/mfa/email {challenge}   Lost phone: email an 8-digit sign-in code to the person's confirmed address.
// Only after the password was right (the challenge proves it). Limited to 1 a minute and 5 an hour per person.
async function mfaEmail(req, res, params, body) {
  const u = await halfSignedIn(body.challenge, "mfa");
  await lockdown.gate(u);
  if (!u.email) throw new HttpError(409, "no_email", "this account has no confirmed email; use a recovery code, or ask your admin");
  const sent = await emailcodes.issue(u, "signin", u.email);
  await repo.audit(u.id, "auth.email_code_sent", { purpose: "signin" });
  send(res, 200, sent);
}

// POST /v1/auth/mfa/verify {challenge, code}  (code = 6-digit app code, a recovery code, or an 8-digit emailed code)
async function mfaVerify(req, res, params, body) {
  const u = await halfSignedIn(body.challenge, "mfa");
  await lockdown.gate(u); // a password checked just before the lockdown does not finish signing in during it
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
  } else if (/^\d{8}$/.test(code)) {
    if (await emailcodes.use(u.id, "signin", code)) used = "email";
  }
  if (!used) { await recordFailure(u, "bad_mfa_code"); throw bad(); }
  await refuseIfLocked(await repo.findUser(u.id)); // locked by other guesses while this one was being checked
  await clearFailures(u.id);
  const t0 = Date.now();
  await repo.audit(u.id, "auth.login", { mfa: used });
  if (used === "email") {
    await tenant.system(() => require("../lib/inbox").add([u.id], { propertyId: u.property_id, kind: "security", title: "You signed in with an emailed code",
      body: "Lost your phone? Ask your admin to reset your authenticator, then set it up on your new phone. If this was not you, change your password and tell your admin now." }));
  }
  const left = used === "recovery" ? Number((await db.get("SELECT COUNT(*) AS c FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL", [u.id])).c) : undefined;
  send(res, 200, { token: session(u, used === "email" ? ["pwd", "email"] : ["pwd", "otp"], !flaggedSince(u.id, t0)), role: u.role, name: u.name, mustChangePassword: Number(u.must_change_password) === 1, ...(left !== undefined ? { recoveryCodesLeft: left } : {}) });
}

// Who is enrolling? Either a setup token from login (first time) or a normal session (adding MFA voluntarily).
// A session must be live (not signed out or revoked) and freshly proved: otherwise a stolen one could attach the
// thief's own phone to the account and keep it.
async function enrolUser(req, res, body) {
  if (body.setupToken) return { u: await halfSignedIn(body.setupToken, "mfa_setup"), viaSetup: true };
  const auth = requireAuth(req, res); if (!auth) return null;
  if (auth.role === "guest") throw new HttpError(403, "forbidden");
  stepup.requireFresh(auth);
  const u = await repo.findUser(auth.sub);
  if (!u) throw new HttpError(401, "unauthorized");
  if (isLocked(u)) throw lockedError(u.locked_until);
  return { u, viaSetup: false };
}
// POST /v1/auth/mfa/enroll -> shared secret + otpauth:// link (shown once as a QR code in the app)
async function mfaEnroll(req, res, params, body) {
  const who = await enrolUser(req, res, body); if (!who) return;
  const { u } = who;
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
  const who = await enrolUser(req, res, body); if (!who) return;
  const { u, viaSetup } = who;
  if (viaSetup) await lockdown.gate(u);
  const mfa = await mfaRow(u.id);
  if (!mfa || Number(mfa.confirmed) === 1) throw new HttpError(409, "invalid_state", "start enrolment first");
  const step = totp.verify(S.open(mfa.secret_enc), String(body.code || "").trim());
  if (step === null) { await recordFailure(u, "bad_enrol_code"); throw bad(); }
  const on = await db.run("UPDATE user_mfa SET confirmed = 1, last_used_step = ? WHERE user_id = ? AND confirmed = 0", [step, u.id]);
  if (on.changes !== 1) throw new HttpError(409, "invalid_state", "start enrolment first"); // two requests at once: one set of codes
  await clearFailures(u.id);
  await db.run("DELETE FROM mfa_recovery_codes WHERE user_id = ?", [u.id]);
  const codes = Array.from({ length: 8 }, S.randomCode);
  for (const c of codes) await db.run("INSERT INTO mfa_recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)", [id("rc"), u.id, S.sha256(c)]);
  await repo.audit(u.id, "auth.mfa_enrolled", {});
  const t0 = Date.now();
  if (viaSetup) await repo.audit(u.id, "auth.login", { mfa: "enrolled" }); // set-up ends in a signed-in session: record it like any other
  send(res, 200, { enrolled: true, recoveryCodes: codes, note: "Save these now. Each works once and they are not shown again.",
    ...(viaSetup ? { token: session(u, ["pwd", "otp"], !flaggedSince(u.id, t0)), role: u.role, name: u.name, mustChangePassword: Number(u.must_change_password) === 1 } : {}) });
}

// POST /v1/auth/password {current, next}
async function changePassword(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const u = await repo.findUser(auth.sub);
  if (!u || !u.password_hash) throw bad();
  await refuseIfLocked(u, body.current);
  if (typeof body.current !== "string" || !(await S.verifyPassword(body.current, u.password_hash))) {
    await recordFailure(u, "bad_current_password"); // a stolen session must not be a way to guess the password
    throw new HttpError(401, "wrong_current_password", "your current password is not right");
  }
  await checkChoice(u, body.next, body.current);
  await rememberOldPassword(u);
  await db.run("UPDATE users SET password_hash = ?, must_change_password = 0, temp_password_expires_at = NULL, failed_logins = 0, locked_until = NULL WHERE id = ?", [await S.hashPassword(body.next), u.id]);
  await userstate.bump(u.id); // every other device signed in with the old password is signed out now
  await repo.audit(u.id, "auth.password_changed", { otherSessionsEnded: true });
  send(res, 200, { changed: true, token: session({ ...u, must_change_password: 0 }, auth.amr) });
}

const HISTORY = 5;
/** Refuses a new password that is weak, the same, or one of the person's recent ones. */
async function checkChoice(u, next, current) {
  const problem = passwords.choiceProblem(next, { id: u.id, name: u.name });
  if (problem) throw new HttpError(400, "weak_password", problem);
  if (next === current) throw new HttpError(400, "weak_password", "choose a different password");
  const recent = (await db.all("SELECT password_hash FROM password_history WHERE user_id = ? ORDER BY created_at DESC LIMIT ?", [u.id, HISTORY - 1])).map((r) => r.password_hash);
  if (await passwords.reused(next, [u.password_hash, ...recent])) throw new HttpError(400, "weak_password", `choose a password you have not used for your last ${HISTORY} passwords`);
}
async function rememberOldPassword(u) {
  if (!u.password_hash) return;
  await db.run("INSERT INTO password_history (id, user_id, password_hash, created_at) VALUES (?, ?, ?, ?)", [id("ph"), u.id, u.password_hash, new Date().toISOString()]);
  // keep only the most recent ones
  const old = await db.all("SELECT id FROM password_history WHERE user_id = ? ORDER BY created_at DESC LIMIT 100 OFFSET ?", [u.id, HISTORY]);
  for (const r of old) await db.run("DELETE FROM password_history WHERE id = ?", [r.id]);
}

// POST /v1/auth/recover {userId, code, recoveryCode, next}   Forgotten password, without an admin.
// Needs two separate things: a current code from the person's authenticator AND one of their saved recovery codes.
// Every refusal reads the same and takes as long as a password check, so it reveals nothing about who exists or which
// part was wrong, and wrong tries count toward the same lock as sign-in. It sets the password and stops there: the
// person then signs in normally, with the new password and their next code.
const badRecovery = () => new HttpError(401, "invalid_recovery", "those details did not match; check your user ID, authenticator code and recovery code");
async function recover(req, res, params, body) {
  const userId = typeof body.userId === "string" ? body.userId.trim().slice(0, 80) : "";
  if (!userId || typeof body.code !== "string" || typeof body.recoveryCode !== "string" || typeof body.next !== "string") throw new HttpError(400, "invalid_request", "userId, code, recoveryCode and next are required");
  const code = body.code.replace(/\s/g, ""), recovery = body.recoveryCode.trim().toLowerCase();
  const u = await repo.findUser(userId);
  await lockdown.gate(u, userId);
  if (!u || !u.password_hash || u.role === "guest") return refuseGhost(userId, "unknown_user", body.next, badRecovery);
  if (u.disabled_at) return refuseGhost(u.id, "account_disabled", body.next, badRecovery);
  await refuseIfLocked(u, body.next);

  const mfa = await mfaRow(u.id);
  const step = mfa && Number(mfa.confirmed) === 1 ? totp.verify(S.open(mfa.secret_enc), code, { lastUsedStep: Number(mfa.last_used_step) }) : null;
  const saved = await db.get("SELECT id FROM mfa_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL", [u.id, S.sha256(recovery)]);
  await S.burn(body.next);
  await refuseIfLocked(await repo.findUser(u.id), body.next); // locked by other guesses meanwhile
  if (step === null || !saved) { await recordFailure(u, "bad_recovery"); throw badRecovery(); }
  await checkChoice(u, body.next); // before anything is used up: a weak choice must not cost a recovery code

  // Claim both, atomically each: of two requests with the same codes only one goes through.
  const a = await db.run("UPDATE user_mfa SET last_used_step = ? WHERE user_id = ? AND last_used_step < ?", [step, u.id, step]);
  const b = a.changes === 1 ? await db.run("UPDATE mfa_recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL", [new Date().toISOString(), saved.id]) : { changes: 0 };
  if (b.changes !== 1) { await recordFailure(u, "bad_recovery"); throw badRecovery(); }
  await rememberOldPassword(u);
  await db.run("UPDATE users SET password_hash = ?, must_change_password = 0, temp_password_expires_at = NULL, failed_logins = 0, locked_until = NULL WHERE id = ?", [await S.hashPassword(body.next), u.id]);
  await userstate.bump(u.id); // whoever was signed in with the old password is out
  const left = Number((await db.get("SELECT COUNT(*) AS c FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL", [u.id])).c);
  await repo.audit(u.id, "auth.password_recovered", { recoveryCodesLeft: left });
  await tenant.system(() => require("../lib/inbox").add([u.id], { propertyId: u.property_id, kind: "security", title: "Your password was reset",
    body: "It was changed from the sign-in page with your authenticator and a recovery code. If that was not you, tell your admin now." }));
  send(res, 200, { changed: true, recoveryCodesLeft: left });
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
  if (isLocked(u)) throw lockedError(u.locked_until);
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

// A temporary password an admin hands out works for a few days only: one left in a chat or on paper then opens nothing.
const tempExpiry = () => new Date(Date.now() + Number(process.env.MAIKI_TEMP_PASSWORD_DAYS || 7) * 86400000).toISOString();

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
  await db.run("UPDATE users SET password_hash = ?, must_change_password = 1, temp_password_expires_at = ?, failed_logins = 0, locked_until = NULL WHERE id = ?", [await S.hashPassword(temp), tempExpiry(), params.userId]);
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
  const made = await Promise.all(rows.map(async (r) => { const pw = fixed || crypto.randomBytes(9).toString("base64url"); return { id: r.id, pw, hash: await S.hashPassword(pw) }; }));
  for (const m of made) {
    // First-boot passwords do not expire: the owner must never be locked out of a new system.
    await db.run("UPDATE users SET password_hash = ?, must_change_password = 1, temp_password_expires_at = NULL WHERE id = ?", [m.hash, m.id]);
    if (!fixed) lines.push(`  ${m.id.padEnd(14)} ${m.pw}`);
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

module.exports = { mfaEmail, recover, tempExpiry, rememberOldPassword, stepUp, signoutAll, devUsers, refresh, login, mfaVerify, mfaEnroll, mfaConfirm, changePassword, adminResetMfa, adminResetPassword, ensureCredentials, MFA_ROLES };
