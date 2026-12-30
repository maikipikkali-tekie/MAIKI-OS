// Hardening pass 6: answers to an attack in progress.
//   - risk-based re-check: after a flagged sign-in (a success right after repeated failures, or a privileged sign-in
//     from an unknown device and address) every change from that account needs the password again, also from sessions
//     that were open before; reading still works, a fresh "Confirm it's you" clears it, and it is audited and told;
//   - lockdown: a super admin pauses every sign-in except the super admins' own for a set time, optionally signing
//     everyone else out; this machine is never locked out, refused sign-ins never count as failed passwords (no
//     address blocks, no account lockouts), and starting or ending it needs a fresh proof and is audited.
// Usage: node --no-warnings test/test_hardening6.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4526;
const PW = "Harden6-Pilot-2026!";
const STEPUP_S = 2;
const ENV = { ...process.env, ...TD.fresh("test_hardening6"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_SEED_PASSWORD: PW, MAIKI_MFA_ROLES: "nobody",
  MAIKI_STEPUP_SECONDS: String(STEPUP_S), MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000", MAIKI_PAYMENT_SIMULATOR: "0",
  MAIKI_VISION_DEMO: "0", MAIKI_PUSH: "off" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const from = (ip, device) => ({ "x-forwarded-for": ip, ...(device ? { "x-maiki-device": device } : {}) });

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const dev = async (u, h) => (await call("POST", "/v1/auth/login", { userId: u }, null, h)).j.token;
  let admin = await dev("u_admin");
  /** A real password sign-in; the first one changes the seed password. Returns { token, password }. */
  const real = async (u, next, h = {}) => {
    const first = await call("POST", "/v1/auth/login", { userId: u, password: PW }, null, h);
    const changed = await call("POST", "/v1/auth/password", { current: PW, next }, first.j.token, h);
    return { token: changed.j.token, first, changed };
  };
  const write = (tok, h) => call("POST", "/v1/me/inbox/read", { all: true }, tok, h); // any small change will do
  const audit = async (a) => (await call("GET", `/v1/audit-log?action=${a}&limit=50`, null, admin)).j.entries || [];

  // ================= risk-based re-check after a sign-in that followed repeated failures
  const FD = "Kettle-Harbor-Lantern-61";
  const home = "198.51.100.20", bf = "198.51.100.21";
  const fd = await real("u_frontdesk", FD, from(home, "dev-fd-1"));
  T("front desk signs in with a real password", fd.changed.s === 200 && !!fd.token, JSON.stringify(fd.changed.j).slice(0, 200));
  T("...and can make changes", (await write(fd.token, from(home, "dev-fd-1"))).s === 200);
  for (let i = 0; i < 3; i++) await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: "guess-" + i }, null, from(bf));
  const after = await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: FD }, null, from(bf, "dev-bf"));
  T("the password is then right from the guessing address (a likely stolen password)", after.s === 200 && !!after.j.token);
  let r = await write(after.j.token, from(bf, "dev-bf"));
  T("that session must confirm it's you before any change (428)", r.s === 428 && r.j.error === "step_up_required" && /unusual sign-in/.test(r.j.detail), JSON.stringify(r.j));
  r = await write(fd.token, from(home, "dev-fd-1"));
  T("...so must the sessions opened before it", r.s === 428 && r.j.error === "step_up_required");
  T("reading still works, so the real person is never locked out", (await call("GET", "/v1/me", null, fd.token, from(home))).s === 200);
  T("...and signing out works", (await call("POST", "/v1/auth/signout-all", {}, after.j.token, from(bf))).s !== 428);
  const fd2 = (await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: FD }, null, from(home, "dev-fd-1"))).j.token;
  r = await call("POST", "/v1/auth/step-up", { password: "wrong-password" }, fd2, from(home));
  T("a wrong password does not clear it", r.s === 401);
  r = await call("POST", "/v1/auth/step-up", { password: FD }, fd2, from(home));
  T("the right password does", r.s === 200 && !!r.j.token);
  T("...and changes work again", (await write(r.j.token, from(home))).s === 200);
  let rows = await audit("auth.recheck_required");
  T("the re-check is audited with the reason and address", rows.some((e) => e.details.userId === "u_frontdesk" && e.details.reason === "suspicious_login" && e.details.ip === bf), JSON.stringify(rows.map((e) => e.details)));
  const inbox = (await call("GET", "/v1/me/inbox", null, r.j.token, from(home))).j;
  T("the person is told in their inbox", JSON.stringify(inbox).includes("Unusual sign-in: confirm it's you"));
  T("demo sign-ins keep working as before (MAIKI_DEV_LOGIN)", (await write(await dev("u_frontdesk"))).s === 200);

  // ================= a privileged sign-in from an unknown device and address
  const MG = "Saffron-Glacier-Meadow-27";
  const mg = await real("u_manager", MG, from("203.0.113.10", "dev-mg-office"));
  T("the manager signs in at the office", !!mg.token && (await write(mg.token, from("203.0.113.10", "dev-mg-office"))).s === 200);
  const away = await call("POST", "/v1/auth/login", { userId: "u_manager", password: MG }, null, from("203.0.113.99", "dev-mg-unknown"));
  r = await write(away.j.token, from("203.0.113.99", "dev-mg-unknown"));
  T("a manager's sign-in from a new device and a new address must confirm before changes", away.s === 200 && r.s === 428, JSON.stringify(r.j));
  rows = await audit("auth.recheck_required");
  T("...audited as a new privileged device", rows.some((e) => e.details.userId === "u_manager" && e.details.reason === "new_device_privileged"));
  const again = await call("POST", "/v1/auth/login", { userId: "u_manager", password: MG }, null, from("203.0.113.10", "dev-mg-office"));
  r = await call("POST", "/v1/auth/step-up", { password: MG }, again.j.token, from("203.0.113.10"));
  T("back at the office, one confirm clears it", (await write(r.j.token, from("203.0.113.10"))).s === 200);

  // ================= lockdown
  r = await call("GET", "/v1/security/lockdown", null, admin);
  T("no lockdown to begin with", r.s === 200 && r.j.lockdown.on === false);
  T("front desk cannot start one", [403, 404].includes((await call("POST", "/v1/security/lockdown", { on: true, minutes: 30 }, await dev("u_frontdesk"))).s));
  T("a manager cannot either", [403, 404].includes((await call("POST", "/v1/security/lockdown", { on: true, minutes: 30 }, await dev("u_manager"))).s));
  T("less than 5 minutes is refused", (await call("POST", "/v1/security/lockdown", { on: true, minutes: 2 }, admin)).s === 400);
  T("more than a day is refused", (await call("POST", "/v1/security/lockdown", { on: true, minutes: 2000 }, admin)).s === 400);
  // a real super admin session needs a fresh proof
  const AD = "Marble-Falcon-Thunder-84";
  const ad = await real("u_admin", AD, from("203.0.113.30", "dev-ad"));
  admin = await dev("u_admin"); // the password change ended the earlier demo sign-in, as it should
  await sleep(STEPUP_S * 1000 + 600);
  r = await call("POST", "/v1/security/lockdown", { on: true, minutes: 30 }, ad.token, from("203.0.113.30", "dev-ad"));
  T("starting a lockdown needs a fresh 'Confirm it's you'", r.s === 428 && r.j.error === "step_up_required", JSON.stringify(r.j));
  const fdBefore = (await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: FD }, null, from(home, "dev-fd-1"))).j.token;
  r = await call("POST", "/v1/security/lockdown", { on: true, minutes: 30, reason: "password spraying from abroad", signOutOthers: true }, admin);
  T("the super admin starts a 30-minute lockdown and signs everyone else out", r.s === 200 && r.j.lockdown.on === true && r.j.signedOut >= 3 && Math.abs(Date.parse(r.j.lockdown.until) - Date.now() - 30 * 60000) < 60000, JSON.stringify(r.j));
  T("...front desk's open session ends", (await call("GET", "/v1/me", null, fdBefore, from(home))).j.error === "session_revoked");
  T("...the super admin's own stays", (await call("GET", "/v1/me", null, admin)).s === 200);
  r = await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: FD }, null, from(home, "dev-fd-1"));
  T("staff sign-in is paused, with a plain reason", r.s === 503 && r.j.error === "lockdown" && /paused by the administrators/.test(r.j.detail), JSON.stringify(r.j));
  T("...a made-up account gets the same answer", (await call("POST", "/v1/auth/login", { userId: "u_nobody_here", password: "x" }, null, from(home))).j.error === "lockdown");
  T("...demo sign-ins too", (await call("POST", "/v1/auth/login", { userId: "u_frontdesk" }, null, from(home))).s === 503);
  T("...and password recovery", (await call("POST", "/v1/auth/recover", { userId: "u_frontdesk", code: "123456", recoveryCode: "aaaa-bbbb", next: "Some-New-Password-55" }, null, from(home))).s === 503);
  T("a super admin can still sign in", (await call("POST", "/v1/auth/login", { userId: "u_admin", password: AD }, null, from("203.0.113.30", "dev-ad"))).s === 200);
  T("this machine itself is never locked out", (await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: FD })).s === 200);
  const spray = "192.0.2.77";
  for (let i = 0; i < 8; i++) await call("POST", "/v1/auth/login", { userId: ["u_frontdesk", "u_manager", "u_technician"][i % 3], password: "Spring2026!" }, null, from(spray));
  T("refused sign-ins never count as wrong passwords: the address is not blocked", (await call("GET", "/v1/health", null, null, from(spray))).s === 200);
  T("...and no account is locked", (await call("POST", "/v1/auth/login", { userId: "u_manager", password: MG })).s === 200);
  rows = await audit("auth.lockdown_refused");
  T("refused sign-ins are audited", rows.length >= 8 && rows.some((e) => e.details.userId === "u_nobody_here"));
  r = await call("GET", "/v1/security/lockdown", null, admin);
  T("the portal shows the lockdown, its reason and its end", r.j.lockdown.on === true && r.j.lockdown.reason === "password spraying from abroad" && r.j.lockdown.setBy === "u_admin");
  r = await call("POST", "/v1/security/lockdown", { on: false }, admin);
  T("the super admin ends it", r.s === 200 && r.j.lockdown.on === false);
  T("staff can sign in again", (await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: FD }, null, from(home, "dev-fd-1"))).s === 200);
  const started = await audit("security.lockdown_started"), ended = await audit("security.lockdown_ended");
  T("starting and ending are audited (who, how long, why, how many signed out)", started.length === 1 && started[0].details.minutes === 30 && started[0].details.reason === "password spraying from abroad" && started[0].details.signedOut >= 3 && ended.length === 1);

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  await sleep(300);
  TD.cleanup("test_hardening6");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
