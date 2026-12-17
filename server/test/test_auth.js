// Sign-in tests: passwords, lockout, MFA (TOTP + recovery codes), replay, forced change,
// admin reset. Dev ID-only login is OFF here, exactly as in production.
// Usage: node --no-warnings test_auth.js
const http = require("http");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, ".."); // tests run with the server folder as the working directory
process.chdir(ROOT);
const totp = require("../lib/totp");
const PW = "Kilimani-Pilot-2026!";
const ENV = { ...process.env, ...TD.fresh("test_auth"), PORT: "4400", MAIKI_SEED_PASSWORD: PW, MAIKI_DEV_LOGIN: "", MAIKI_API_RATE: "2000", MAIKI_LOGIN_RATE: "2000", MAIKI_MASTER_KEY: "test-master-key-0123456789abcdef", MAIKI_DEV_KEY_FILE: "/tmp/maiki-test-key" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({ host: "localhost", port: 4400, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (data) r.write(data); r.end();
});
function sql(q, params = []) {
  const out = execFileSync("node", ["--no-warnings", "-e", `const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
    const rows=/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]);console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  return JSON.parse(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
}
const P = "/v1/properties/prop_kilimani/rooms";

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(4400);

  // --- no shortcuts
  T("ID-only login is refused when dev login is off", (await call("POST", "/v1/auth/login", { userId: "u_manager" })).s === 400);
  T("the demo staff list is hidden when dev login is off", (await call("GET", "/v1/auth/dev-users")).s === 404);
  const unknown = await call("POST", "/v1/auth/login", { userId: "nobody", password: PW });
  const wrong = await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: "wrong-password-1" });
  T("wrong password and unknown user look identical (no account enumeration)", unknown.s === 401 && wrong.s === 401 && JSON.stringify(unknown.j) === JSON.stringify(wrong.j));
  T("passwords are stored as scrypt hashes, never in clear", sql("SELECT password_hash FROM users WHERE id='u_manager'").rows[0].password_hash.startsWith("scrypt$") && !JSON.stringify(sql("SELECT * FROM users").rows).includes(PW));

  // --- staff without MFA need no code; managers must enrol
  const fd = await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: PW });
  T("front desk signs in with password only", fd.s === 200 && !!fd.j.token && fd.j.mustChangePassword === true);
  const mg = await call("POST", "/v1/auth/login", { userId: "u_manager", password: PW });
  T("manager is told to set up an authenticator, and gets no session yet", mg.j.mfaSetupRequired === true && !mg.j.token);
  T("a setup token cannot open the API", (await call("GET", P, null, mg.j.setupToken)).s === 401);
  const en = await call("POST", "/v1/auth/mfa/enroll", { setupToken: mg.j.setupToken });
  T("enrolment returns a secret and an otpauth link", en.s === 200 && /^[A-Z2-7]{32}$/.test(en.j.secret) && en.j.otpauthUri.startsWith("otpauth://totp/"));
  T("the secret is encrypted at rest", !JSON.stringify(sql("SELECT * FROM user_mfa").rows).includes(en.j.secret));
  const secret = en.j.secret; let step = totp.stepOf();
  T("a wrong enrolment code is rejected", (await call("POST", "/v1/auth/mfa/confirm", { setupToken: mg.j.setupToken, code: "000000" })).s === 401);
  const cf = await call("POST", "/v1/auth/mfa/confirm", { setupToken: mg.j.setupToken, code: totp.hotp(secret, step) });
  T("correct code turns MFA on and returns 8 recovery codes + a session", cf.s === 200 && cf.j.recoveryCodes.length === 8 && !!cf.j.token);
  T("recovery codes are stored hashed", !JSON.stringify(sql("SELECT * FROM mfa_recovery_codes").rows).includes(cf.j.recoveryCodes[0]));

  // --- forced password change
  T("until the password is changed, the API is closed", (await call("GET", P, null, cf.j.token)).j.error === "password_change_required");
  T("weak new password is rejected", (await call("POST", "/v1/auth/password", { current: PW, next: "short" }, cf.j.token)).s === 400);
  T("wrong current password is rejected", (await call("POST", "/v1/auth/password", { current: "nope-nope-nope", next: "A-much-better-pass-9" }, cf.j.token)).s === 401);
  const NEW = "A-much-better-pass-9";
  const ch = await call("POST", "/v1/auth/password", { current: PW, next: NEW }, cf.j.token);
  T("password change works and returns a working session", ch.s === 200 && (await call("GET", P, null, ch.j.token)).s === 200);
  T("old password no longer works", (await call("POST", "/v1/auth/login", { userId: "u_manager", password: PW })).s === 401);

  // --- login with MFA
  const l2 = await call("POST", "/v1/auth/login", { userId: "u_manager", password: NEW });
  T("login now asks for the authenticator code", l2.j.mfaRequired === true && !l2.j.token);
  T("a half-finished sign-in cannot open the API", (await call("GET", P, null, l2.j.challenge)).s === 401);
  T("wrong code is rejected", (await call("POST", "/v1/auth/mfa/verify", { challenge: l2.j.challenge, code: "123456" })).s === 401);
  step = totp.stepOf() + 1; const next = totp.hotp(secret, step);
  const v = await call("POST", "/v1/auth/mfa/verify", { challenge: l2.j.challenge, code: next });
  T("correct code completes sign-in", v.s === 200 && !!v.j.token && (await call("GET", P, null, v.j.token)).s === 200);
  const l3 = await call("POST", "/v1/auth/login", { userId: "u_manager", password: NEW });
  T("the same code cannot be used twice (replay blocked)", (await call("POST", "/v1/auth/mfa/verify", { challenge: l3.j.challenge, code: next })).s === 401);
  T("a made-up challenge is rejected", (await call("POST", "/v1/auth/mfa/verify", { challenge: "abc.def", code: next })).s === 401);

  // --- recovery codes
  const rc = cf.j.recoveryCodes[0];
  const l4 = await call("POST", "/v1/auth/login", { userId: "u_manager", password: NEW });
  const r1 = await call("POST", "/v1/auth/mfa/verify", { challenge: l4.j.challenge, code: rc });
  T("a recovery code signs in once and reports how many are left", r1.s === 200 && r1.j.recoveryCodesLeft === 7);
  const l5 = await call("POST", "/v1/auth/login", { userId: "u_manager", password: NEW });
  T("the same recovery code does not work twice", (await call("POST", "/v1/auth/mfa/verify", { challenge: l5.j.challenge, code: rc })).s === 401);

  // --- lockout
  for (let i = 0; i < 5; i++) await call("POST", "/v1/auth/login", { userId: "u_l1_agent", password: "wrong-password-" + i });
  const locked = await call("POST", "/v1/auth/login", { userId: "u_l1_agent", password: PW });
  T("5 wrong passwords lock the account, even for the right password", locked.s === 423 && locked.j.error === "account_locked");
  sql("UPDATE users SET locked_until = ? WHERE id = 'u_l1_agent'", [new Date(Date.now() - 1000).toISOString()]);
  T("the lock lifts after the lockout period", (await call("POST", "/v1/auth/login", { userId: "u_l1_agent", password: PW })).s === 200);

  // --- admin help desk
  const adm = await call("POST", "/v1/auth/login", { userId: "u_admin", password: PW });
  const ae = await call("POST", "/v1/auth/mfa/enroll", { setupToken: adm.j.setupToken });
  const ac = await call("POST", "/v1/auth/mfa/confirm", { setupToken: adm.j.setupToken, code: totp.hotp(ae.j.secret, totp.stepOf()) });
  const aw = await call("POST", "/v1/auth/password", { current: PW, next: "Own-Strong-Phrase-77" }, ac.j.token);
  const A = aw.j.token;
  T("a non-admin cannot reset someone's MFA", (await call("POST", "/v1/admin/users/u_manager/reset-mfa", {}, r1.j.token)).s === 403);
  T("admin can reset a lost authenticator", (await call("POST", "/v1/admin/users/u_manager/reset-mfa", {}, A)).s === 200);
  T("after reset the manager must enrol again", (await call("POST", "/v1/auth/login", { userId: "u_manager", password: NEW })).j.mfaSetupRequired === true);
  const rp = await call("POST", "/v1/admin/users/u_frontdesk/reset-password", {}, A);
  T("admin password reset gives a temporary password that must be changed", rp.s === 200 && (await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: rp.j.temporaryPassword })).j.mustChangePassword === true);
  const audit = (await call("GET", "/v1/audit-log", null, A)).j.entries.map((e) => e.action);
  T("sign-in events are audited", ["auth.failed", "auth.locked", "auth.login", "auth.mfa_enrolled", "auth.mfa_reset", "auth.password_changed", "auth.password_reset"].every((a) => audit.includes(a)));
  const rf = await call("POST", "/v1/auth/refresh", {}, A);
  T("an active session can be refreshed, and the new token works", rf.s === 200 && rf.j.token !== A && (await call("GET", P, null, rf.j.token)).s === 200);
  T("a half-finished sign-in cannot be refreshed into a session", (await call("POST", "/v1/auth/refresh", {}, l2.j.challenge)).s === 401);
  T("refresh needs a token", (await call("POST", "/v1/auth/refresh", {})).s === 401);
  T("an old challenge token cannot be used as a session", (await call("GET", P, null, l2.j.challenge)).s === 401);

  srv.kill("SIGKILL");
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_auth");
  process.exit(fail ? 1 : 0);
})();
