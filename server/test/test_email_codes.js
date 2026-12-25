// Emailed sign-in codes, the backup for a lost phone: confirming an address, signing in with an emailed code, and the
// SMTP sender itself (lib/mailer.js) against a stand-in mail server in this process: STARTTLS with a checked
// certificate, sign-in to the mail server only over TLS, a refused message. Dev ID-only login is OFF, as in production.
// Usage: node --no-warnings test/test_email_codes.js
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const totp = require("../lib/totp");
const PORT = 4480, SMTP_PORT = 4481, TLS_SMTP_PORT = 4482;
const PW = "Kilimani-Pilot-2026!", NEW = "A-much-better-pass-9";
const SMTP_USER = "sender@maiki.test", SMTP_PASS = "smtp-" + Math.random().toString(36).slice(2);
const ENV = { ...process.env, ...TD.fresh("test_email_codes"), PORT: String(PORT), MAIKI_SEED_PASSWORD: PW, MAIKI_DEV_LOGIN: "", MAIKI_API_RATE: "2000", MAIKI_LOGIN_RATE: "2000",
  MAIKI_MASTER_KEY: "test-master-key-0123456789abcdef", MAIKI_STEPUP_SECONDS: "8", MAIKI_PUSH: "off",
  MAIKI_SMTP_HOST: "127.0.0.1", MAIKI_SMTP_PORT: String(SMTP_PORT), MAIKI_SMTP_SECURE: "none", MAIKI_SMTP_USER: SMTP_USER, MAIKI_SMTP_PASSWORD: SMTP_PASS, MAIKI_MAIL_FROM: "no-reply@maiki.test" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x && !c ? "  " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (data) r.write(data); r.end();
});
function sql(q, params = []) {
  const out = execFileSync(process.execPath, ["--no-warnings", "-e", `const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
    const rows=/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]);console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  return JSON.parse(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
}

const standin = require("./smtp_standin");
const smtpServer = (opts) => standin.smtpServer(opts, { user: SMTP_USER, password: SMTP_PASS });
const lastCode = standin.lastCode;
/** Runs lib/mailer.js send() in a child process (so NODE_EXTRA_CA_CERTS can be set for it); returns "ok" or the error. */
const sendVia = (env) => new Promise((resolve) => {
  const c = spawn(process.execPath, ["--no-warnings", "-e", "require('./lib/mailer').send({to:'someone@maiki.test',subject:'Hi\\r\\nBcc: x@evil.test',text:'hello'}).then(()=>console.log('@@ok'),e=>console.log('@@'+e.message))"],
    { cwd: ROOT, env: { ...process.env, MAIKI_MAIL_FROM: "no-reply@maiki.test", MAIKI_SMTP_USER: SMTP_USER, MAIKI_SMTP_PASSWORD: SMTP_PASS, MAIKI_SMTP_TIMEOUT_MS: "8000", ...env } });
  let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d));
  c.on("close", () => { const l = out.split("\n").find((x) => x.startsWith("@@")); resolve(l ? l.slice(2).trim() : out.slice(-300)); });
});

(async () => {
  const mailer = require("../lib/mailer");
  // ---------------------------------------------------------------- the sender on its own
  T("email is off without a server and a sender address", !mailer.enabled({}) && !mailer.enabled({ MAIKI_SMTP_HOST: "smtp.x.test" }) && mailer.enabled({ MAIKI_SMTP_HOST: "smtp.x.test", MAIKI_MAIL_FROM: "a@x.test" }));
  T("addresses are checked, and shown masked", mailer.validAddress("jane.doe@hotel.co.ke") && !mailer.validAddress("jane doe@hotel.co.ke") && !mailer.validAddress("a@b\r\nBcc: c@d.test") && !mailer.validAddress("<a@b.test>") && mailer.mask("jane@hotel.co.ke") === "j***@hotel.co.ke");
  let r = await sendVia({ MAIKI_SMTP_HOST: "smtp.example.test", MAIKI_SMTP_PORT: "25", MAIKI_SMTP_SECURE: "none" });
  T("plain text to another machine is refused before connecting", /plain text only to this machine/.test(r), r);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maiki-smtp-"));
  const ssl = (...a) => spawnSync("openssl", a, { cwd: tmp, encoding: "utf8", input: "", timeout: 60000 });
  if (spawnSync("openssl", ["version"]).status !== 0) T("openssl is available for the TLS checks", false, "install openssl (Git for Windows includes it)");
  else {
    ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "30", "-subj", "/CN=Maiki test mail CA");
    fs.writeFileSync(path.join(tmp, "san.ext"), "subjectAltName=DNS:localhost\nbasicConstraints=CA:FALSE\n");
    ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "srv.key", "-out", "srv.csr", "-subj", "/CN=localhost");
    ssl("x509", "-req", "-in", "srv.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "srv.pem", "-days", "30", "-extfile", "san.ext");
    const key = fs.readFileSync(path.join(tmp, "srv.key")), cert = fs.readFileSync(path.join(tmp, "srv.pem"));
    const CA = { NODE_EXTRA_CA_CERTS: path.join(tmp, "ca.pem") };
    let box = smtpServer({ starttls: true, key, cert }); await box.listen(TLS_SMTP_PORT);
    r = await sendVia({ ...CA, MAIKI_SMTP_HOST: "localhost", MAIKI_SMTP_PORT: String(TLS_SMTP_PORT) });
    const m = box.messages[0];
    T("STARTTLS: the message goes over TLS, signed in, with the password never in plain text", r === "ok" && m && m.secure && box.authed[0] === "PLAIN" && !box.plain.includes(Buffer.from(`\0${SMTP_USER}\0${SMTP_PASS}`).toString("base64")) && !box.plain.includes("AUTH"), `${r} ${JSON.stringify(box.authed)}`);
    T("a line break in the subject cannot add a header", m && !/^Bcc:/im.test(m.raw) && /=\?UTF-8\?B\?/.test(box.header(m, "Subject")) && box.text(m).trim() === "hello", m && m.raw.slice(0, 300));
    r = await sendVia({ MAIKI_SMTP_HOST: "localhost", MAIKI_SMTP_PORT: String(TLS_SMTP_PORT) });
    T("a mail server certificate nobody trusts is refused", r !== "ok" && box.messages.length === 1 && box.authed.length === 1, r);
    await box.close();
    box = smtpServer({ starttls: false }); await box.listen(TLS_SMTP_PORT);
    r = await sendVia({ ...CA, MAIKI_SMTP_HOST: "localhost", MAIKI_SMTP_PORT: String(TLS_SMTP_PORT) });
    T("a mail server without STARTTLS gets no password and no message", /does not offer STARTTLS/.test(r) && !box.plain.includes("AUTH") && !box.messages.length, r);
    await box.close();
    box = smtpServer({ tlsFrom: true, key, cert, authLogin: true }); await box.listen(TLS_SMTP_PORT);
    r = await sendVia({ ...CA, MAIKI_SMTP_HOST: "localhost", MAIKI_SMTP_PORT: String(TLS_SMTP_PORT), MAIKI_SMTP_SECURE: "tls" });
    T("TLS from the start (port 465 style), signing in with LOGIN", r === "ok" && box.messages.length === 1 && box.authed[0] === "LOGIN", `${r} ${JSON.stringify(box.authed)}`);
    await box.close();
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}

  // ---------------------------------------------------------------- the app
  const box = smtpServer({}); await box.listen(SMTP_PORT);
  const srv = spawn(process.execPath, ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);

  // a manager with an authenticator, as at a real property
  const mg = await call("POST", "/v1/auth/login", { userId: "u_manager", password: PW });
  const en = await call("POST", "/v1/auth/mfa/enroll", { setupToken: mg.j.setupToken });
  const secret = en.j.secret, step0 = totp.stepOf();
  const cf = await call("POST", "/v1/auth/mfa/confirm", { setupToken: mg.j.setupToken, code: totp.hotp(secret, step0) });
  let tok = (await call("POST", "/v1/auth/password", { current: PW, next: NEW }, cf.j.token)).j.token;
  let me = await call("GET", "/v1/me", null, tok);
  T("before: no email, and the server can send", me.s === 200 && me.j.email === null && me.j.emailCodes === true, JSON.stringify(me.j).slice(0, 200));

  // ---- confirming an address
  T("a malformed address is refused", (await call("POST", "/v1/me/email", { email: "not an address" }, tok)).s === 400);
  r = await call("POST", "/v1/me/email", { email: "Manager@Kilimani.test" }, tok);
  T("a code goes to the new address, which is shown masked", r.s === 200 && r.j.to === "M***@Kilimani.test" && r.j.expiresInSec === 600 && box.messages.length === 1 && box.messages[0].to[0] === "<Manager@Kilimani.test>", JSON.stringify(r.j));
  T("the mail server was signed in to", box.authed.length === 1);
  const vcode = lastCode(box, 6);
  T("the code is stored only as a hash", !!vcode && !JSON.stringify(sql("SELECT * FROM email_codes").rows).includes(vcode));
  me = await call("GET", "/v1/me", null, tok);
  T("an address is not yours until you type its code", me.j.email === null);
  T("a wrong code is refused", (await call("POST", "/v1/me/email/confirm", { code: vcode === "000000" ? "111111" : "000000" }, tok)).s === 400);
  r = await call("POST", "/v1/me/email/confirm", { code: vcode }, tok);
  T("the right code confirms it", r.s === 200 && r.j.email === "M***@Kilimani.test" && !!r.j.emailVerifiedAt, JSON.stringify(r.j).slice(0, 200));
  T("the same code does not work twice", (await call("POST", "/v1/me/email/confirm", { code: vcode }, tok)).s === 400);
  const inbox = await call("GET", "/v1/me/inbox", null, tok);
  T("the inbox says the sign-in email changed", (inbox.j.items || []).some((x) => /sign-in email is now/.test(x.title)), JSON.stringify(inbox.j).slice(0, 300));

  // ---- signing in with an emailed code
  let li = await call("POST", "/v1/auth/login", { userId: "u_manager", password: NEW });
  T("sign-in offers an emailed code next to the authenticator", li.j.mfaRequired === true && li.j.emailCode === true && !li.j.token);
  T("asking without a real challenge is refused", (await call("POST", "/v1/auth/mfa/email", { challenge: "nope" })).s === 401);
  const before = box.messages.length;
  r = await call("POST", "/v1/auth/mfa/email", { challenge: li.j.challenge });
  T("an 8-digit code is emailed to the confirmed address", r.s === 200 && box.messages.length === before + 1 && box.messages.at(-1).to[0] === "<Manager@Kilimani.test>" && !!lastCode(box, 8), JSON.stringify(r.j));
  const scode = lastCode(box, 8);
  T("asking again at once is refused (1 a minute)", (await call("POST", "/v1/auth/mfa/email", { challenge: li.j.challenge })).s === 429 && box.messages.length === before + 1);
  const wrong = scode === "00000000" ? "11111111" : "00000000";
  r = await call("POST", "/v1/auth/mfa/verify", { challenge: li.j.challenge, code: wrong });
  T("a wrong emailed code is refused and counts toward the lock", r.s === 401 && Number(sql("SELECT failed_logins FROM users WHERE id = 'u_manager'").rows[0].failed_logins) === 1);
  r = await call("POST", "/v1/auth/mfa/verify", { challenge: li.j.challenge, code: scode });
  T("the right emailed code signs in", r.s === 200 && !!r.j.token, JSON.stringify(r.j));
  tok = r.j.token;
  const amr = JSON.parse(Buffer.from(tok.split(".")[0], "base64url").toString()).amr;
  T("the session says it was an emailed code, not the authenticator", Array.isArray(amr) && amr.includes("email") && !amr.includes("otp"), JSON.stringify(amr));
  T("...and the failed try is cleared", Number(sql("SELECT failed_logins FROM users WHERE id = 'u_manager'").rows[0].failed_logins) === 0);
  li = await call("POST", "/v1/auth/login", { userId: "u_manager", password: NEW });
  T("the same emailed code does not work twice", (await call("POST", "/v1/auth/mfa/verify", { challenge: li.j.challenge, code: scode })).s === 401);
  const notes = await call("GET", "/v1/me/inbox", null, tok);
  T("the inbox says an emailed code was used", (notes.j.items || []).some((x) => /signed in with an emailed code/.test(x.title)));
  const audit = sql("SELECT action, details FROM audit_log WHERE actor_id = 'u_manager' AND action LIKE 'auth.%' ORDER BY timestamp").rows;
  T("all of it is in the audit trail, with no code in it", audit.some((a) => a.action === "auth.email_confirmed") && audit.filter((a) => a.action === "auth.email_code_sent").length >= 2 && audit.some((a) => a.action === "auth.login" && /"mfa":"email"/.test(typeof a.details === "string" ? a.details : JSON.stringify(a.details))) && !JSON.stringify(audit).includes(scode) && !JSON.stringify(audit).includes(vcode), JSON.stringify(audit.map((a) => a.action)));

  // ---- a code that ran out, and one with 5 wrong tries (on the admin: the manager's 1-a-minute limit is used up)
  const ad = await call("POST", "/v1/auth/login", { userId: "u_admin", password: PW });
  const aen = await call("POST", "/v1/auth/mfa/enroll", { setupToken: ad.j.setupToken });
  const acf = await call("POST", "/v1/auth/mfa/confirm", { setupToken: ad.j.setupToken, code: totp.hotp(aen.j.secret, totp.stepOf()) });
  const atok = (await call("POST", "/v1/auth/password", { current: PW, next: NEW }, acf.j.token)).j.token;
  await call("POST", "/v1/me/email", { email: "admin@kilimani.test" }, atok);
  await call("POST", "/v1/me/email/confirm", { code: lastCode(box, 6) }, atok);
  li = await call("POST", "/v1/auth/login", { userId: "u_admin", password: NEW });
  r = await call("POST", "/v1/auth/mfa/email", { challenge: li.j.challenge });
  const c2 = lastCode(box, 8);
  sql("UPDATE email_codes SET attempts = 5 WHERE user_id = 'u_admin' AND used_at IS NULL");
  T("a code with 5 wrong tries is dead, even when right", r.s === 200 && (await call("POST", "/v1/auth/mfa/verify", { challenge: li.j.challenge, code: c2 })).s === 401);
  sql("UPDATE email_codes SET attempts = 0, expires_at = ? WHERE user_id = 'u_admin' AND used_at IS NULL", [new Date(Date.now() - 1000).toISOString()]);
  T("a code older than 10 minutes is refused", (await call("POST", "/v1/auth/mfa/verify", { challenge: li.j.challenge, code: c2 })).s === 401);
  sql("UPDATE email_codes SET expires_at = ? WHERE user_id = 'u_admin' AND used_at IS NULL", [new Date(Date.now() + 600000).toISOString()]);
  T("...the same code, still in time and with no wrong tries, works (so the two refusals were for those reasons)", (await call("POST", "/v1/auth/mfa/verify", { challenge: li.j.challenge, code: c2 })).s === 200);

  // ---- someone without an address, a shared address, a failing mail server, removing it
  const fd0 = await call("POST", "/v1/auth/login", { userId: "u_frontdesk", password: PW });
  let fd = (await call("POST", "/v1/auth/password", { current: PW, next: NEW }, fd0.j.token)).j.token;
  r = await call("POST", "/v1/me/email", { email: "manager@kilimani.test" }, fd);
  const fcode = lastCode(box, 6);
  T("one address cannot belong to two people", r.s === 200 && (await call("POST", "/v1/me/email/confirm", { code: fcode }, fd)).j.error === "email_in_use");
  box.opts.rejectRcpt = true;
  await sleep(500);
  r = await call("POST", "/v1/me/email", { email: "frontdesk@kilimani.test" }, fd);
  T("when the mail server refuses, it says so and keeps no code", r.s === 502 && r.j.error === "email_failed" && !sql("SELECT id FROM email_codes WHERE user_id = 'u_frontdesk' AND used_at IS NULL").rows.length, JSON.stringify(r.j));
  box.opts.rejectRcpt = false;
  r = await call("POST", "/v1/me/email", { email: "frontdesk@kilimani.test" }, fd);
  T("a third try goes through", r.s === 200 && (await call("POST", "/v1/me/email/confirm", { code: lastCode(box, 6) }, fd)).j.email === "f***@kilimani.test");
  r = await call("POST", "/v1/me/email", { email: "fd2@kilimani.test" }, fd);
  T("3 codes in 10 minutes is the limit for confirming", r.s === 429 && r.j.error === "too_many_codes", String(r.s));
  await sleep(8500); // the step-up window (8 s here) has passed
  T("removing the address needs your password again", (await call("POST", "/v1/me/email/remove", {}, fd)).j.error === "step_up_required");
  T("so does adding one", (await call("POST", "/v1/me/email", { email: "fd2@kilimani.test" }, fd)).j.error === "step_up_required");
  fd = (await call("POST", "/v1/auth/step-up", { password: NEW }, fd)).j.token;
  const n0 = box.messages.length;
  r = await call("POST", "/v1/me/email/remove", {}, fd);
  await sleep(500);
  T("after the password: removed, and the old address is told", r.s === 200 && r.j.email === null && box.messages.length === n0 + 1 && box.messages.at(-1).to[0] === "<frontdesk@kilimani.test>" && /removed/.test(box.text(box.messages.at(-1))), JSON.stringify(r.j).slice(0, 120));

  // a technician with an authenticator but no address: the emailed code is not offered
  const tc = await call("POST", "/v1/auth/login", { userId: "u_technician", password: PW });
  const ten = await call("POST", "/v1/auth/mfa/enroll", { setupToken: tc.j.setupToken });
  const tcf = await call("POST", "/v1/auth/mfa/confirm", { setupToken: tc.j.setupToken, code: totp.hotp(ten.j.secret, totp.stepOf()) });
  await call("POST", "/v1/auth/password", { current: PW, next: NEW }, tcf.j.token);
  li = await call("POST", "/v1/auth/login", { userId: "u_technician", password: NEW });
  T("no confirmed address: no emailed code offered, and asking says why", li.j.mfaRequired === true && !li.j.emailCode && (await call("POST", "/v1/auth/mfa/email", { challenge: li.j.challenge })).j.error === "no_email");

  srv.kill("SIGKILL");
  await box.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_email_codes");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
