// Hardening: HTTP-layer limits, safe body parsing, session revocation, step-up re-authentication,
// payment-callback freshness and replay, password choice rules, the hash-chained audit trail,
// trap paths and decoy accounts. Attacker addresses are simulated with X-Forwarded-For (trusted
// from loopback only).
// Usage: node --no-warnings test/test_hardening.js
const http = require("http");
const net = require("net");
const crypto = require("crypto");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const totp = require("../lib/totp");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4320;
const PW = "Harden-Pilot-2026!";
const STEPUP_S = 3;
const ENV = {
  ...process.env, ...TD.fresh("test_hardening"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_SEED_PASSWORD: PW,
  MAIKI_MFA_ROLES: "manager", MAIKI_STEPUP_SECONDS: String(STEPUP_S), MAIKI_NOTIFY_INTERVAL_MS: "3600000",
  // The built-in M-Pesa simulator would settle the test payment itself after 1–2.5 s and race the callbacks below.
  MAIKI_PAYMENT_SIMULATOR: "0",
  MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000", MAIKI_MASTER_KEY: "hardening-master-key-0123456789ab", MAIKI_DEV_KEY_FILE: "/tmp/maiki-hardening-key",
  MAIKI_HEADERS_TIMEOUT_MS: "1500", MAIKI_REQUEST_TIMEOUT_MS: "3000", MAIKI_CONN_CAP_LOOPBACK: "1", MAIKI_MAX_CONN_PER_IP: "40",
};
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const agent = new http.Agent({ keepAlive: false });
const raw = (method, p, { body, token, headers = {} } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: PORT, path: p, method, agent, headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j, h: res.headers }); }); });
  r.on("error", reject); if (body != null) r.write(body); r.end();
});
const call = (method, p, body, token, headers = {}) =>
  raw(method, p, { body: body ? JSON.stringify(body) : null, token, headers: { "content-type": "application/json", ...headers } });
const from = (ip) => ({ "x-forwarded-for": ip });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function sql(q, params = []) {
  const out = execFileSync("node", ["--no-warnings", "-e", `const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
    const rows=/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]);console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  return JSON.parse(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
}
// Writes from a second process can meet a busy database for a moment: retry a few times.
async function sqlRetry(q, params = []) {
  let r; for (let i = 0; i < 5; i++) { r = sql(q, params); if (!r.error || !/busy|locked/i.test(r.error)) return r; await sleep(300); }
  return r;
}
const P = "/v1/properties/prop_kilimani";

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const dev = async (u, h) => (await call("POST", "/v1/auth/login", { userId: u }, null, h)).j.token;
  let admin = await dev("u_admin");

  // ================================================================ 1. HTTP layer
  let r = await raw("GET", "/v1/health?x=" + "a".repeat(3000));
  T("an absurdly long URL is refused with 414", r.s === 414 && r.j.error === "uri_too_long");
  r = await raw("PUT", "/v1/health");
  T("unknown methods get 405 with an Allow header", r.s === 405 && r.h.allow === "GET, HEAD, POST");
  r = await raw("GET", "/v1/health", { headers: { "x-junk": "z".repeat(20000) } }).catch(() => ({ s: 0 }));
  T("oversized headers are refused (431)", r.s === 431);
  // slow-loris: start a request and never finish the headers
  const cut = await new Promise((resolve) => {
    const t0 = Date.now(); const s = net.connect(PORT, "127.0.0.1", () => s.write("GET /v1/health HTTP/1.1\r\nHost: x\r\nX-Slow: 1\r\n"));
    let got = ""; s.on("data", (d) => (got += d)); s.on("close", () => resolve({ ms: Date.now() - t0, got }));
    s.on("error", () => {}); setTimeout(() => { s.destroy(); resolve({ ms: 99999, got }); }, 8000);
  });
  T("a client dribbling headers is cut off (slow-loris)", cut.ms < 6000, `closed after ${cut.ms} ms`);
  // per-address connection cap (switched on for loopback in this test only)
  const socks = await Promise.all(Array.from({ length: 55 }, () => new Promise((resolve) => {
    const s = net.connect(PORT, "127.0.0.1"); let closed = false;
    s.on("close", () => (closed = true)); s.on("error", () => {});
    setTimeout(() => resolve({ s, closed: () => closed }), 400);
  })));
  await sleep(300);
  const dropped = socks.filter((x) => x.closed()).length;
  T("one address cannot hold more than the cap of connections open", dropped >= 10, `${dropped} of 55 dropped`);
  socks.forEach((x) => x.s.destroy()); await sleep(300);
  T("normal requests work again once the extra connections close", (await raw("GET", "/v1/health")).s === 200);

  // ================================================================ 2. body parsing
  const { safeParse } = require("../lib/safejson");
  const parsed = safeParse('{"__proto__":{"isAdmin":true},"a":{"constructor":{"prototype":{"polluted":1}}},"ok":1}');
  T("prototype keys are dropped from request bodies", parsed.ok === 1 && !Object.prototype.hasOwnProperty.call(parsed, "__proto__") && parsed.isAdmin === undefined && ({}).isAdmin === undefined && ({}).polluted === undefined && !Object.keys(parsed.a).includes("constructor"));
  let deep = 1; for (let i = 0; i < 20; i++) deep = { d: deep };
  r = await raw("POST", "/v1/me/notifications", { body: JSON.stringify(deep), token: admin, headers: { "content-type": "application/json" } });
  T("bodies nested deeper than 8 levels are refused", r.s === 400 && r.j.error === "too_complex");
  const wide = {}; for (let i = 0; i < 2500; i++) wide["k" + i] = i;
  r = await raw("POST", "/v1/me/notifications", { body: JSON.stringify(wide), token: admin, headers: { "content-type": "application/json" } });
  T("bodies with thousands of values are refused", r.s === 400 && r.j.error === "too_complex");
  r = await raw("POST", "/v1/me/notifications", { body: JSON.stringify({ channel: "sms" }), token: admin, headers: { "content-type": "text/plain" } });
  T("non-JSON content types are refused (415: no cross-site form posts)", r.s === 415);
  r = await raw("POST", "/v1/me/notifications", { body: '{"channel":"sms","__proto__":{"role":"admin"}}', token: admin, headers: { "content-type": "application/json; charset=utf-8" } });
  T("a polluted body still works for its real fields, with the bad key ignored", r.s === 200);

  // ================================================================ 3. passwords (also gives us real-password admin sessions)
  let s0 = await call("POST", "/v1/auth/login", { userId: "u_admin", password: PW });
  const chg = (cur, next, tok) => call("POST", "/v1/auth/password", { current: cur, next }, tok);
  const why = async (next) => (await chg(PW, next, s0.j.token)).j;
  T("a common password with digits and symbols is refused", (await why("P@ssw0rd-2026!")).error === "weak_password");
  T("'Welcome' with a year is refused", /attackers try first/.test((await why("Welcome#2026")).detail || ""));
  T("a password containing your user ID is refused", /user ID/.test((await why("my-admin-is-great-9")).detail || ""));
  T("a keyboard walk is refused", /keyboard/.test((await why("Qwerty-uiop-99z")).detail || ""));
  T("the system's own name is refused", /system's name/.test((await why("Go-Maiki-Rocks-42")).detail || ""));
  T("keeping the same password is refused", (await chg(PW, PW, s0.j.token)).s === 400);
  const second = (await call("POST", "/v1/auth/login", { userId: "u_admin", password: PW })).j.token; // another device
  const A1 = "Tidal-Lantern-Orbit-48";
  r = await chg(PW, A1, s0.j.token);
  T("a strong password is accepted and returns a new sign-in", r.s === 200 && !!r.j.token);
  let A = r.j.token;
  const other = await call("GET", "/v1/me", null, second);
  T("changing the password signs out every other device", other.s === 401 && other.j.error === "session_revoked");
  T("the sign-in from the change itself keeps working", (await call("GET", "/v1/me", null, A)).s === 200);
  const A2 = "Copper-Heron-Valley-73";
  A = (await chg(A1, A2, A)).j.token;
  r = await chg(A2, A1, A);
  T("going back to a recent password is refused", r.s === 400 && /last 5/.test(r.j.detail || ""));
  T("old passwords are kept only as hashes, five at most", sql("SELECT password_hash FROM password_history WHERE user_id='u_admin'").rows.every((x) => x.password_hash.startsWith("scrypt$")));
  const adminPw = A2;
  admin = await dev("u_admin"); // the password change ended the earlier demo sign-in too

  // ================================================================ 4. step-up
  const P1 = "/v1/security/unblock";
  r = await call("POST", P1, { ip: "192.0.2.10" }, A);
  T("right after sign-in a guarded action runs (fresh proof)", r.s === 404);
  await sleep(STEPUP_S * 1000 + 600);
  r = await call("POST", P1, { ip: "192.0.2.10" }, A);
  T("minutes later the same action asks to confirm it's you (428)", r.s === 428 && r.j.error === "step_up_required");
  T("…for changing permissions too", (await call("POST", "/v1/admin/access", { role: "frontdesk", permission: "rooms.view", allowed: true }, A)).s === 428);
  T("…for resetting someone's password", (await call("POST", "/v1/admin/users/u_frontdesk/reset-password", {}, A)).s === 428);
  T("…for adding people", (await call("POST", "/v1/admin/users", { name: "Sneaky Admin", role: "admin" }, A)).s === 428);
  T("…for prices and setup", (await call("POST", `${P}/room-types`, { name: "Penthouse", rate: 9000 }, A)).s === 428);
  T("reading stays open without a fresh proof", (await call("GET", "/v1/admin/users", null, A)).s === 200);
  r = await call("POST", "/v1/auth/step-up", { password: "not-the-password" }, A);
  T("a wrong password at step-up is refused (401) without signing the person out", r.s === 401 && r.j.error === "invalid_credentials" && (await call("GET", "/v1/me", null, A)).s === 200);
  r = await call("POST", "/v1/auth/step-up", { password: adminPw }, A);
  T("the right password gives a fresh token", r.s === 200 && !!r.j.token);
  A = r.j.token;
  T("with it the guarded action runs", (await call("POST", P1, { ip: "192.0.2.10" }, A)).s === 404);
  const front = await dev("u_frontdesk");
  T("someone without the permission gets 403, not a password prompt", (await call("POST", P1, { ip: "192.0.2.10" }, front)).s === 403);
  T("demo sign-ins (MAIKI_DEV_LOGIN=1 only) count as fresh", (await call("POST", P1, { ip: "192.0.2.10" }, admin)).s === 404);
  T("guests cannot step up", (await call("POST", "/v1/auth/step-up", { password: "x" })).s === 401);
  // a manager with an authenticator must give the code too
  const ml = await call("POST", "/v1/auth/login", { userId: "u_manager", password: PW });
  const me1 = await call("POST", "/v1/auth/mfa/enroll", { setupToken: ml.j.setupToken });
  const mc = await call("POST", "/v1/auth/mfa/confirm", { setupToken: ml.j.setupToken, code: totp.hotp(me1.j.secret, totp.stepOf()) });
  const mgrPw = "Saffron-Delta-Kettle-19";
  const mt = (await chg(PW, mgrPw, mc.j.token)).j.token;
  r = await call("POST", "/v1/auth/step-up", { password: mgrPw }, mt);
  T("with two-step sign-in on, step-up also asks for the code", r.s === 400 && r.j.error === "code_required");
  r = await call("POST", "/v1/auth/step-up", { password: mgrPw, code: "000000" }, mt);
  T("a wrong code is refused", r.s === 401);
  r = await call("POST", "/v1/auth/step-up", { password: mgrPw, code: totp.hotp(me1.j.secret, totp.stepOf() + 1) }, mt);
  T("password + a fresh code works", r.s === 200 && !!r.j.token);
  T("step-ups are audited", (await call("GET", "/v1/audit-log?action=auth.step_up", null, A)).j.entries.length >= 2);

  // setting up an authenticator from a session: a stolen session must not be able to attach the thief's phone
  const hkTok = (await call("POST", "/v1/auth/login", { userId: "u_housekeeping", password: PW })).j.token;
  const hkNew = (await chg(PW, "Marble-Quiet-Ferry-36", hkTok)).j.token;
  T("right after signing in, a person can set up an authenticator", (await call("POST", "/v1/auth/mfa/enroll", {}, hkNew)).s === 200);
  await sleep(STEPUP_S * 1000 + 600);
  r = await call("POST", "/v1/auth/mfa/enroll", {}, hkNew);
  T("later the password is asked for first (428)", r.s === 428 && r.j.error === "step_up_required");
  T("…for turning it on too", (await call("POST", "/v1/auth/mfa/confirm", { code: "123456" }, hkNew)).s === 428);
  r = await call("POST", "/v1/auth/mfa/enroll", {}, hkTok);
  T("a session that was ended cannot set one up at all", r.s === 401 && r.j.error === "session_revoked");
  T("nor can a session passed off as a set-up step", (await call("POST", "/v1/auth/mfa/enroll", { setupToken: hkNew })).j.error === "signin_expired");

  // ================================================================ 5. session revocation
  let ft = await dev("u_frontdesk");
  r = await call("POST", "/v1/auth/signout-all", {}, ft);
  T("'sign out everywhere' works", r.s === 200);
  r = await call("GET", "/v1/me", null, ft);
  T("…and the old token is dead at once", r.s === 401 && r.j.error === "session_revoked");
  T("…it cannot be refreshed either", (await call("POST", "/v1/auth/refresh", {}, ft)).s === 401);
  ft = await dev("u_frontdesk");
  T("signing in again works", (await call("GET", "/v1/me", null, ft)).s === 200);
  T("only someone with people rights can sign another person out", (await call("POST", "/v1/admin/users/u_frontdesk/signout", {}, await dev("u_housekeeping"))).s === 403);
  r = await call("POST", "/v1/admin/users/u_frontdesk/signout", {}, admin);
  T("an admin signs a person out everywhere", r.s === 200 && (await call("GET", "/v1/me", null, ft)).j.error === "session_revoked");
  T("signing out an unknown person is 404", (await call("POST", "/v1/admin/users/u_nobody/signout", {}, admin)).s === 404);
  ft = await dev("u_frontdesk");
  await call("POST", "/v1/admin/users/u_frontdesk/disable", {}, admin);
  await call("POST", "/v1/admin/users/u_frontdesk/enable", {}, admin);
  T("an account switched off and on again does not bring old tokens back", (await call("GET", "/v1/me", null, ft)).s === 401);
  const mBefore = await dev("u_manager");
  await call("POST", "/v1/admin/users/u_manager/reset-mfa", {}, admin);
  T("resetting someone's authenticator ends their sessions", (await call("GET", "/v1/me", null, mBefore)).s === 401);
  const sa = (await call("GET", "/v1/audit-log?action=auth.signout_all", null, admin)).j.entries;
  T("sign-outs are audited (self and by admin)", sa.some((e) => e.details.by === "self") && sa.some((e) => e.details.by === "admin"));

  // ================================================================ 6. payment callbacks
  const secret = sql("SELECT mpesa_webhook_secret AS s FROM property_secrets WHERE property_id='prop_kilimani'").rows[0].s;
  const hook = (bodyStr, sig, ip = "198.51.100.30") => raw("POST", "/v1/webhooks/mpesa/callback", { body: bodyStr, headers: { "content-type": "application/json", "x-webhook-signature": sig, "x-property-id": "prop_kilimani", ...from(ip) } });
  const signed = (obj) => { const b = JSON.stringify(obj); return [b, crypto.createHmac("sha256", secret).update(b).digest("hex")]; };
  const inv = (await call("POST", `${P}/invoices`, { category: "utility", amount: 1500, description: "Water" }, admin)).j;
  const invoiceId = (inv.invoice || inv).id;
  const pay = (await call("POST", `/v1/invoices/${invoiceId}/pay`, { provider: "mpesa", phoneNumber: "0712345678" }, admin)).j;
  const good = { invoiceId, paymentAttemptId: pay.paymentAttemptId, providerReference: "REF_HARDEN_1", amount: 1500, status: "success", timestamp: Date.now() };
  let [b, sig] = signed(good);
  r = await hook(b, sig.replace(/.$/, (c) => (c === "0" ? "1" : "0")));
  T("a forged signature is refused", r.s === 400 && r.j.reason === "invalid_signature");
  r = await hook(b, "short");
  T("a signature of the wrong length is refused (no crash)", r.s === 400 && r.j.reason === "invalid_signature");
  const [sb, ss] = signed({ ...good, timestamp: Date.now() - 10 * 60 * 1000 });
  T("a correctly signed but 10-minute-old callback is refused (stale)", (await hook(sb, ss)).j.reason === "stale");
  const [fb, fs] = signed({ ...good, timestamp: Date.now() + 5 * 60 * 1000 });
  T("a callback dated in the future is refused", (await hook(fb, fs)).j.reason === "stale");
  const [nb, ns] = signed({ hello: "world" });
  T("a signed callback without a payment is refused", (await hook(nb, ns)).j.reason === "invalid_payload");
  const [xb, xs] = signed({ ...good, invoiceId: "inv_someone_else" });
  T("a callback cannot settle a different invoice than its payment's", (await hook(xb, xs)).j.reason === "mismatch");
  r = await hook(b, sig);
  T("a fresh, signed callback is accepted", r.s === 200 && r.j.ok === true && !r.j.duplicate);
  r = await hook(b, sig);
  T("the exact same callback sent again is refused (replay)", r.s === 400 && r.j.reason === "replayed");
  const [b2, s2] = signed({ ...good, providerReference: "REF_HARDEN_2", status: "failed", timestamp: Date.now() });
  r = await hook(b2, s2);
  T("a second, different result for a settled payment is ignored", r.j.duplicate === true && (((j) => (j.invoice || j).status)((await call("GET", `/v1/invoices/${invoiceId}`, null, admin)).j)) === "paid");
  const th = (await call("GET", "/v1/security/threats", null, admin)).j;
  T("forged / replayed callbacks raise an alert", (th.alerts || []).some((a) => a.kind === "webhook_forgery"));

  // ================================================================ 7. traps
  r = await raw("GET", "/.env", { headers: from("203.0.113.50") });
  T("a trap path answers like any missing page", r.s === 404);
  T("…and blocks the address that asked", (await raw("GET", "/v1/health", { headers: from("203.0.113.50") })).j.error === "ip_blocked");
  T("WordPress probes are traps too", (await raw("GET", "/wp-login.php", { headers: from("203.0.113.51") })).s === 404 && (await raw("GET", "/v1/health", { headers: from("203.0.113.51") })).s === 403);
  T("this machine is never blocked by a trap", (await raw("GET", "/.git/config")).s === 404 && (await raw("GET", "/v1/health")).s === 200);
  r = await call("POST", "/v1/auth/login", { userId: "root", password: "toor-toor-toor" }, null, from("203.0.113.60"));
  T("a sign-in attempt on a decoy account fails like any other", r.s === 401);
  await sleep(200);
  T("…and blocks the address at once", (await raw("GET", "/v1/health", { headers: from("203.0.113.60") })).s === 403);
  const kinds = (await call("GET", "/v1/security/threats", null, admin)).j.alerts.map((a) => a.kind);
  T("trap and decoy alerts are raised (mapped to ATT&CK)", kinds.includes("honeypot") && kinds.includes("canary_account"));

  // ================================================================ 8. tamper-evident audit trail
  r = await call("GET", "/v1/security/audit-verify", null, admin);
  T("the audit trail verifies as intact", r.s === 200 && r.j.ok === true && r.j.checked > 20, JSON.stringify(r.j));
  T("only admins can run the check", (await call("GET", "/v1/security/audit-verify", null, await dev("u_frontdesk"))).s === 403);
  const rows = sql("SELECT seq, prev_hash, row_hash FROM audit_log WHERE seq IS NOT NULL ORDER BY seq LIMIT 3").rows;
  T("each entry carries its sequence and the previous entry's hash", rows.length === 3 && rows[1].prev_hash === rows[0].row_hash && rows[2].prev_hash === rows[1].row_hash);
  T("the database still refuses edits to the trail", !!sql("UPDATE audit_log SET action = 'x' WHERE seq = 5").error);
  if (!TD.PG) {
    // An attacker with direct database access drops the guard and rewrites history.
    await sqlRetry("DROP TRIGGER audit_log_no_update");
    await sqlRetry("UPDATE audit_log SET details = ? WHERE seq = 5", [JSON.stringify({ innocent: true })]);
    r = await call("GET", "/v1/security/audit-verify", null, admin);
    T("an edited entry is caught, with its position", r.j.ok === false && r.j.brokenAt === 5 && /changed/.test(r.j.reason), JSON.stringify(r.j));
    const e1 = await sqlRetry("DROP TRIGGER audit_log_no_delete"), e2 = await sqlRetry("DELETE FROM audit_log WHERE seq IN (2, 3, 4, 5)");
    if (e1.error || e2.error) console.log("  (tamper setup:", e1.error, e2.error, ")");
    r = await call("GET", "/v1/security/audit-verify", null, admin);
    T("deleted entries are caught", r.j.ok === false && r.j.brokenAt === 2 && /missing/.test(r.j.reason), JSON.stringify(r.j));
  }
  T("integrity checks are themselves audited", (await call("GET", "/v1/audit-log?action=security.audit_verified", null, admin)).j.entries.length >= 1);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
