// Hardening, pass 3: request bodies must say they are JSON, staff phone numbers are sealed at rest (and numbers
// stored before that are sealed at start), security.txt, the security headers on the web pages, and a ceiling on
// photo space per property.
// Usage: node --no-warnings test/test_hardening3.js
const http = require("http");
const zlib = require("zlib");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const A = 4504, B = 4505, SMS = 4506;
const ENV = {
  ...process.env, ...TD.fresh("test_hardening3"), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_PAYMENT_SIMULATOR: "0",
  MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000", MAIKI_MASTER_KEY: "hardening3-master-key-0123456789ab", MAIKI_DEV_KEY_FILE: "/tmp/maiki-hardening3-key",
  MAIKI_SESSION_SECRET: "hardening3-session-secret-0123456789abcdef",
  NOTIFY_SMS_PROVIDER: "africastalking", AT_USERNAME: "sandbox", AT_API_KEY: "test-at-key", AT_SENDER_ID: "MAIKI", AT_BASE_URL: `http://localhost:${SMS}`,
};
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const agent = new http.Agent({ keepAlive: false });
// raw: send this exact text as the body; headers replace the defaults entirely when noDefaults is set
const req = (port, method, p, { body, raw, token, headers = {}, noDefaults = false } = {}) => new Promise((resolve, reject) => {
  const h = noDefaults ? { ...headers } : { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers };
  const r = http.request({ host: "127.0.0.1", port, path: p, method, agent, headers: h },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j, text: b, h: res.headers }); }); });
  r.on("error", reject); if (raw != null) r.write(raw); else if (body != null) r.write(JSON.stringify(body)); r.end();
});
const call = (method, p, body, token) => req(A, method, p, { body, token });
const dev = async (u, port = A) => (await req(port, "POST", "/v1/auth/login", { body: { userId: u } })).j.token;
// audit details: text on SQLite, an object on PostgreSQL
const D = (x) => (x == null ? "" : typeof x === "string" ? x : JSON.stringify(x));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function sql(q, params = []) {
  const out = execFileSync("node", ["--no-warnings", "-e", `const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
    const rows=/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]);console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  const line = out.split("\n").find((l) => l.startsWith("@@"));
  return line ? JSON.parse(line.slice(2)) : { error: "no answer: " + out.slice(0, 300) };
}
async function sqlRetry(q, params = []) {
  let r; for (let i = 0; i < 6; i++) { r = sql(q, params); if (!r.error || !/busy|locked/i.test(r.error)) return r; await sleep(300); }
  return r;
}
const servers = {};
async function start(port, extra = {}) {
  servers[port] = spawn("node", ["--no-warnings", "server.js"], { env: { ...ENV, PORT: String(port), ...extra }, cwd: ROOT, stdio: "ignore" });
  await TD.waitReady(port);
}
async function stop(port) {
  const p = servers[port]; if (!p) return;
  await new Promise((r) => { p.once("exit", r); p.kill(); setTimeout(r, 3000); });
  delete servers[port];
}
process.on("exit", () => { for (const p of Object.values(servers)) try { p.kill("SIGKILL"); } catch {} });
// stand-in SMS provider: records what it was sent
const smsGot = [];
const smsBox = http.createServer((q, s) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { smsGot.push(b); s.setHeader("content-type", "application/json"); s.end(JSON.stringify({ SMSMessageData: { Recipients: [{ status: "Success", messageId: "AT-" + smsGot.length }] } })); }); }).listen(SMS);
// a real 1x1 PNG, made here
function crc32(buf) { let c, crc = 0xffffffff; for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, "latin1"), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]); }
function png(w, h, pixels = Buffer.from([0, 0, 128, 255])) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
const b64 = (buf, mime) => `data:${mime};base64,${buf.toString("base64")}`;

(async () => {
  // one photo of this size fits, two do not (see section 5)
  const onePhoto = png(1, 1).length;
  const quotaMb = (onePhoto * 1.5) / (1024 * 1024);
  await start(A, { MAIKI_SECURITY_CONTACT: "mailto:security@maiki.example", MAIKI_APP_URL: "https://maiki.example", MAIKI_PROPERTY_UPLOAD_MB: String(quotaMb) });
  const admin = await dev("u_admin"), front = await dev("u_frontdesk"), lead = await dev("u_l1_lead"), tech = await dev("u_technician");
  let r;

  // ================================================================ 1. bodies must say they are JSON
  r = await req(A, "POST", "/v1/auth/login", { raw: JSON.stringify({ userId: "u_admin" }), noDefaults: true });
  T("a body with no Content-Type at all is refused (415)", r.s === 415 && r.j.error === "unsupported_media_type", JSON.stringify(r.j));
  r = await req(A, "POST", "/v1/auth/login", { raw: JSON.stringify({ userId: "u_admin" }), noDefaults: true, headers: { "content-type": "text/plain" } });
  T("...and so is text/plain (a cross-site form post)", r.s === 415);
  r = await req(A, "POST", "/v1/auth/login", { raw: "userId=u_admin", noDefaults: true, headers: { "content-type": "application/x-www-form-urlencoded" } });
  T("...and a form-encoded body", r.s === 415);
  r = await req(A, "POST", "/v1/auth/login", { raw: JSON.stringify({ userId: "u_admin" }), noDefaults: true, headers: { "content-type": "application/json; charset=utf-8" } });
  T("JSON with a charset is accepted", r.s === 200 && !!r.j.token, JSON.stringify(r.j).slice(0, 120));
  r = await req(A, "POST", "/v1/auth/signout-all", { noDefaults: true, headers: { authorization: "Bearer " + (await dev("u_housekeeping")) } });
  T("a POST with no body still needs no Content-Type", r.s !== 415, String(r.s));

  // ================================================================ 2. staff phone numbers sealed at rest
  r = await call("POST", "/v1/me/notifications", { phone: "0755 000 555" }, tech);
  T("a technician sets their phone; it comes back masked", r.s === 200 && r.j.phone === "+254••••555", JSON.stringify(r.j).slice(0, 160));
  let row = (await sqlRetry("SELECT phone FROM users WHERE id = 'u_technician'")).rows[0];
  T("the database holds the number sealed, not readable", /^v1\./.test(row.phone) && !row.phone.includes("755000555"), String(row.phone).slice(0, 20));
  r = await call("GET", "/v1/me", null, tech);
  T("the person's own page still shows it masked", r.j.phone === "+254••••555");
  r = await call("GET", "/v1/admin/users", null, admin);
  T("the admin people list shows it masked", (r.j.users || []).find((u) => u.id === "u_technician")?.phone === "+254••••555");
  const sealedBefore = row.phone;
  r = await call("POST", "/v1/admin/users/u_technician", { name: "Joel Otieno" }, admin);
  row = (await sqlRetry("SELECT phone FROM users WHERE id = 'u_technician'")).rows[0];
  let au = (await sqlRetry("SELECT details FROM audit_log WHERE action = 'user.updated' ORDER BY timestamp DESC LIMIT 1")).rows[0];
  T("renaming someone leaves their sealed number as it was, and the audit says nothing about a phone change", r.s === 200 && row.phone === sealedBefore && !/phone/.test(D(au?.details)), JSON.stringify(au));
  r = await call("POST", "/v1/admin/users/u_technician", { phone: "+254755000555" }, admin);
  au = (await sqlRetry("SELECT details FROM audit_log WHERE action = 'user.updated' ORDER BY timestamp DESC LIMIT 1")).rows[0];
  T("typing the same number again is not recorded as a change", r.s === 200 && !/"phone"/.test(D(au?.details)), JSON.stringify(au));
  r = await call("POST", "/v1/admin/users/u_technician", { phone: "0755 000 556" }, admin);
  au = (await sqlRetry("SELECT details FROM audit_log WHERE action = 'user.updated' ORDER BY timestamp DESC LIMIT 1")).rows[0];
  T("a different number is recorded as changed (but never written into the audit)", r.s === 200 && /"phone":"changed"/.test(D(au?.details)) && !/755000556/.test(D(au?.details)), JSON.stringify(au));
  await call("POST", "/v1/me/notifications", { phone: "0755 000 555" }, tech);
  // an alert: queued sealed, delivered with the real number
  r = await call("POST", "/v1/properties/prop_kilimani/tickets", { category: "network", title: "Router down", description: "No internet in the lobby", priority: "P2" }, front);
  const tid = r.j.ticket ? r.j.ticket.id : r.j.id;
  r = await call("POST", `/v1/tickets/${tid}/dispatch`, { technicianId: "u_technician", note: "Please check" }, lead);
  T("a job is dispatched to the technician", r.s === 200, JSON.stringify(r.j).slice(0, 160));
  const q = (await sqlRetry("SELECT to_phone FROM notifications WHERE user_id = 'u_technician' AND to_phone IS NOT NULL")).rows;
  T("the queued alert keeps the number sealed too", q.length >= 1 && q.every((n) => /^v1\./.test(n.to_phone) && !n.to_phone.includes("755000555")), JSON.stringify(q).slice(0, 120));
  r = await call("POST", "/v1/admin/notifications/run", {}, admin);
  T("the alert is sent to the real number", r.s === 200 && smsGot.some((b) => /to=%2B254755000555/.test(b)), JSON.stringify(r.j) + " " + smsGot.length);
  r = await call("GET", "/v1/admin/notifications", null, admin);
  T("the admin outbox still shows numbers masked", r.s === 200 && JSON.stringify(r.j).includes("+254••••555") && !JSON.stringify(r.j).includes("755000555"));
  // numbers stored before sealing (an upgrade) are sealed at the next start, and still work
  await sqlRetry("UPDATE users SET phone = '+254766000666' WHERE id = 'u_frontdesk'");
  await sqlRetry("INSERT INTO notifications (id, channel, user_id, to_phone, template, body, status, next_attempt_at, created_at) VALUES ('ntf_legacy', 'sms', 'u_frontdesk', '+254766000666', 'test', 'old alert', 'skipped', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
  r = await call("GET", "/v1/me", null, front);
  T("a number stored the old way is still read (masked) before the restart", r.j.phone === "+254••••666", JSON.stringify(r.j.phone));
  await stop(A);
  await start(A, { MAIKI_SECURITY_CONTACT: "mailto:security@maiki.example", MAIKI_APP_URL: "https://maiki.example", MAIKI_PROPERTY_UPLOAD_MB: String(quotaMb) });
  const legacy = (await sqlRetry("SELECT phone FROM users WHERE id = 'u_frontdesk'")).rows[0].phone;
  const legacyN = (await sqlRetry("SELECT to_phone FROM notifications WHERE id = 'ntf_legacy'")).rows[0].to_phone;
  T("after a restart, numbers stored the old way are sealed", /^v1\./.test(legacy) && /^v1\./.test(legacyN), `${String(legacy).slice(0, 12)} ${String(legacyN).slice(0, 12)}`);
  r = await call("GET", "/v1/me", null, await dev("u_frontdesk"));
  T("...and read back as the same number", r.j.phone === "+254••••666", JSON.stringify(r.j.phone));
  // a sealed number under another master key is treated as no number, not an error
  await start(B, { MAIKI_MASTER_KEY: "a-completely-different-master-key-0123" });
  r = await req(B, "GET", "/v1/me", { token: await dev("u_frontdesk", B) });
  T("with a different master key the number can't be read, and the page still works", r.s === 200 && r.j.phone === null, JSON.stringify(r.j.phone));
  await stop(B);

  // ================================================================ 3. security.txt
  r = await req(A, "GET", "/.well-known/security.txt", { noDefaults: true });
  const exp = Date.parse(((r.text || "").match(/^Expires: (.+)$/m) || [])[1] || "");
  T("security.txt says where to report a problem, in plain text", r.s === 200 && /^text\/plain/.test(r.h["content-type"]) && /^Contact: mailto:security@maiki\.example$/m.test(r.text), r.text);
  T("...with an expiry inside a year, and its own canonical address", exp > Date.now() && exp < Date.now() + 366 * 86400000 && /^Canonical: https:\/\/maiki\.example\/\.well-known\/security\.txt$/m.test(r.text));
  r = await req(A, "GET", "/security.txt", { noDefaults: true });
  T("it is also at /security.txt", r.s === 200 && /Contact:/.test(r.text));
  r = await req(A, "HEAD", "/.well-known/security.txt", { noDefaults: true });
  T("HEAD answers without a body", r.s === 200 && r.text === "");
  await start(B, { MAIKI_SECURITY_CONTACT: "", MAIKI_DOMAIN: "" });
  r = await req(B, "GET", "/.well-known/security.txt", { noDefaults: true });
  T("with no contact set, nothing is published (never a made-up address)", r.s === 404);
  await stop(B);
  await start(B, { MAIKI_SECURITY_CONTACT: "javascript:alert(1)" });
  r = await req(B, "GET", "/.well-known/security.txt", { noDefaults: true });
  T("a contact that is not a mailto: or https: address is not published", r.s === 404);
  await stop(B);
  await start(B, { MAIKI_SECURITY_CONTACT: "", MAIKI_DOMAIN: "maiki.co.ke" });
  r = await req(B, "GET", "/.well-known/security.txt", { noDefaults: true });
  T("with only the domain set, the contact is security@ that domain", r.s === 200 && /^Contact: mailto:security@maiki\.co\.ke$/m.test(r.text), r.text);
  await stop(B);
  r = await sqlRetry("SELECT COUNT(*) AS n FROM security_alerts WHERE kind = 'honeypot'");
  T("asking for security.txt is not treated as a scanner", Number(r.rows[0].n) === 0, JSON.stringify(r));

  // ================================================================ 4. security headers on the web pages too
  r = await req(A, "GET", "/", { noDefaults: true });
  const pageOk = (h) => h["x-content-type-options"] === "nosniff" && /camera=/.test(h["permissions-policy"] || "") && h["cross-origin-opener-policy"] === "same-origin" && h["cross-origin-resource-policy"] === "same-origin" && h["x-frame-options"] === "DENY" && h["referrer-policy"] === "no-referrer";
  T("the portal page carries the security headers (nosniff, permissions, isolation, no framing, no referrer)", (r.s === 200 || r.s === 503) && pageOk(r.h), JSON.stringify(r.h).slice(0, 300));
  T("...and a strict content-security policy", r.s !== 200 || /script-src 'self'/.test(r.h["content-security-policy"] || ""));
  const asset = (r.text.match(/\/assets\/[^"]+\.js/) || [])[0];
  if (asset) { r = await req(A, "GET", asset, { noDefaults: true }); T("a built script file carries them as well", r.s === 200 && pageOk(r.h)); }
  else T("a built script file carries them as well (client not built here: page answered " + r.s + ")", true);
  r = await req(A, "GET", "/.well-known/security.txt", { noDefaults: true });
  T("security.txt carries them too", pageOk(r.h));

  // ================================================================ 5. photo space per property
  T("(test set-up: one small photo fits the space, two do not)", onePhoto <= quotaMb * 1024 * 1024 && 2 * onePhoto > quotaMb * 1024 * 1024, `${onePhoto} bytes`);
  r = await call("POST", "/v1/properties/prop_kilimani/tickets", { category: "other", title: "Photo space check", description: "testing photo space", roomNumber: "101" }, admin);
  const pt = r.j.ticket && r.j.ticket.id;
  r = await call("POST", `/v1/tickets/${pt}/photos`, { image: b64(png(1, 1), "image/png") }, admin);
  T("a photo that fits is accepted", r.s === 201, JSON.stringify(r.j).slice(0, 160));
  r = await call("POST", "/v1/properties/prop_kilimani/tickets", { category: "other", title: "Photo space check 2", description: "another ticket", roomNumber: "102" }, admin);
  const pt2 = r.j.ticket && r.j.ticket.id;
  r = await call("POST", `/v1/tickets/${pt2}/photos`, { image: b64(png(1, 1, Buffer.from([0, 9, 128, 255])), "image/png") }, admin);
  T("once the property's photo space is full, more are refused, even on another ticket", r.s === 409 && r.j.error === "upload_quota_full" && /full/.test(r.j.detail || ""), JSON.stringify(r));
  const qa = (await sqlRetry("SELECT details FROM audit_log WHERE action = 'ticket.photo_quota_full'")).rows;
  T("the refusal is in the audit trail with the property", qa.length === 1 && /prop_kilimani/.test(D(qa[0].details)), JSON.stringify(qa));
  const files = (await sqlRetry("SELECT COUNT(*) AS n FROM attachments WHERE ticket_id = ?", [pt2])).rows[0];
  T("nothing of the refused photo was kept", Number(files.n) === 0);

  smsBox.close();
  await stop(A);
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup && TD.cleanup("test_hardening3");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
