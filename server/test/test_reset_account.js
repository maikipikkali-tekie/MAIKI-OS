// scripts/reset-account.js: the server owner's way back in when nobody can reset the account from the app.
// Usage: node --no-warnings test/test_reset_account.js
const http = require("http");
const { spawn, spawnSync } = require("child_process");
const TD = require("../lib/testdb");
const totp = require("../lib/totp");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4297, PW = "Kilimani-Pilot-2026!";
const ENV = { ...process.env, ...TD.fresh("test_reset_account"), PORT: String(PORT), MAIKI_SEED_PASSWORD: PW, MAIKI_DEV_LOGIN: "1", MAIKI_SESSION_SECRET: "reset-test-session-secret-0123456789", MAIKI_MASTER_KEY: "reset-test-master-key-0123456789abcd", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_LOGIN_RATE: "5000" };
let pass = 0, fail = 0, srv;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const up = async (extra = {}) => { srv = spawn("node", ["--no-warnings", "server.js"], { env: { ...ENV, ...extra }, cwd: ROOT, stdio: "ignore" }); await TD.waitReady(PORT); };
const down = () => new Promise((done) => { srv.once("exit", done); srv.kill("SIGKILL"); });
const reset = (...args) => { const r = spawnSync("node", ["--no-warnings", "scripts/reset-account.js", ...args], { env: ENV, cwd: ROOT, encoding: "utf8" }); return { code: r.status, out: r.stdout + r.stderr, temp: (/Temporary password:\s+(\S+)/.exec(r.stdout) || [])[1] }; };
const login = (password) => call("POST", "/v1/auth/login", { userId: "u_admin", password });

(async () => {
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await up();
  const setUp = async (pw, next) => {
    const l = await login(pw), en = await call("POST", "/v1/auth/mfa/enroll", { setupToken: l.j.setupToken });
    const cf = await call("POST", "/v1/auth/mfa/confirm", { setupToken: l.j.setupToken, code: totp.hotp(en.j.secret, totp.stepOf()) });
    return { token: (await call("POST", "/v1/auth/password", { current: pw, next }, cf.j.token)).j.token, codes: cf.j.recoveryCodes };
  };
  const first = await setUp(PW, "Forgotten-Phrase-Cedar-41");
  T("the admin is set up and signed in", (await call("GET", "/v1/me", null, first.token)).s === 200);
  for (let i = 0; i < 5; i++) await login("not-it-" + i + "-at-all");
  T("then forgets the password and locks the account", (await login("Forgotten-Phrase-Cedar-41")).s === 423);

  await down();
  T("an unknown account is refused and nothing is printed", (({ code, temp, out }) => code === 1 && !temp && /no staff account/.test(out))(reset("u_nobody")));
  T("a mistyped option is refused rather than ignored", (({ code, temp }) => code === 1 && !temp)(reset("u_admin", "--authentcator")));
  const a = reset();
  T("the script gives u_admin a temporary password", a.code === 0 && !!a.temp && a.temp.length >= 12 && /u_admin/.test(a.out));
  await up();
  T("the lock is gone and the old password too", (await login("Forgotten-Phrase-Cedar-41")).s === 401);
  let l = await login(a.temp);
  T("the temporary password still needs the authenticator", l.j.mfaRequired === true && !l.j.token);
  const v = await call("POST", "/v1/auth/mfa/verify", { challenge: l.j.challenge, code: first.codes[0] });
  T("and must be changed", v.s === 200 && v.j.mustChangePassword === true);
  T("sessions from before the reset are over", (await call("GET", "/v1/me", null, first.token)).s === 401);

  await down();
  const b = reset("u_admin", "--authenticator");
  await up();
  l = await login(b.temp);
  T("with --authenticator, a new authenticator is set up", b.code === 0 && l.j.mfaSetupRequired === true);
  const again = await setUp(b.temp, "Fresh-Start-Maple-Reef-58");
  T("and the admin is back in", (await call("GET", "/v1/me", null, again.token)).j.superAdmin === true);
  const log = (await call("GET", "/v1/audit-log?action=auth.account_reset", null, again.token)).j.entries;
  T("both resets are in the audit trail", log.length === 2 && log.every((e) => e.actor_id === "system" && e.details.userId === "u_admin") && log.some((e) => e.details.authenticator) && !JSON.stringify(log).includes(a.temp));
  // deploy/unblock.sh: the owner lifts blocks from the server when their own address is the blocked one
  for (const ip of ["203.0.113.71", "203.0.113.72"]) await call("POST", "/v1/security/blocks", { ip, minutes: 60, reason: "test block" }, again.token);
  await down();
  const unblock = (...args) => { const x = spawnSync("node", ["--no-warnings", "scripts/unblock.js", ...args], { env: ENV, cwd: ROOT, encoding: "utf8" }); return { code: x.status, out: x.stdout + x.stderr }; };
  let ub = unblock("203.0.113.99");
  T("lifting an address that is not blocked is refused, and says which are", ub.code === 1 && /203\.0\.113\.71/.test(ub.out), ub.out);
  ub = unblock("203.0.113.71");
  T("one block is lifted by its address", ub.code === 0 && /lifted\s+203\.0\.113\.71/.test(ub.out) && !/203\.0\.113\.72/.test(ub.out), ub.out);
  ub = unblock();
  T("with no address, every block left is lifted", ub.code === 0 && /lifted\s+203\.0\.113\.72/.test(ub.out), ub.out);
  T("a mistyped option is refused", unblock("--al").code === 1);
  await up();
  const sec = (await call("GET", "/v1/security/threats", null, again.token)).j;
  T("after the restart nothing is blocked", (sec.blocked || []).length === 0 && (await call("GET", "/v1/health", null, null)).s === 200);
  const lifted = (await call("GET", "/v1/audit-log?action=security.ip_unblocked", null, again.token)).j.entries;
  T("each lift is in the audit trail, by the server console", lifted.length === 2 && lifted.every((e) => e.actor_id === "system" && e.details.by === "server console"));
  // An automatic block made before the address was exempted (MAIKI_NEVER_BLOCK) ends when the app restarts
  const own = "203.0.113.80", fromOwn = { "x-forwarded-for": own };
  const callFrom = (method, p, body) => new Promise((resolve, reject) => {
    const q = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...fromOwn } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    q.on("error", reject); if (body) q.write(JSON.stringify(body)); q.end();
  });
  for (const u of ["u_ghost_a", "u_ghost_b", "u_ghost_c"]) await callFrom("POST", "/v1/auth/login", { userId: u, password: "Winter2026!" });
  T("guessing from the owner's address blocks it (not exempt yet)", (await callFrom("GET", "/v1/health")) === 403);
  await down(); await up({ MAIKI_NEVER_BLOCK: own });
  T("once the address is exempt, a restart lifts that automatic block", (await callFrom("GET", "/v1/health")) === 200);
  await down(); await up();
  const chain = await call("GET", "/v1/security/audit-verify", null, again.token);
  T("the audit trail is still intact", chain.j.ok === true, JSON.stringify(chain.j));

  await down();
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_reset_account");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
