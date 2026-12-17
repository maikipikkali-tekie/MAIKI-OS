// Phone alerts (Web Push): the encryption matches the RFC 8291 test vector, the VAPID signature verifies,
// only real push services can be subscribed (no pointing the server at internal addresses), alerts reach the
// right phone with only a short line and a path on this site, and phones are forgotten when they should be.
// A stand-in push service on this machine receives and decrypts what the server sends.
// Usage: node --no-warnings test/test_push.js
const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4420, PUSH_PORT = 4421;
const PUSH = `http://127.0.0.1:${PUSH_PORT}`;
const VAPID_FILE = path.join(ROOT, "test_push-vapid.json");
const ENV = { ...process.env, ...TD.fresh("test_push"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  MAIKI_PUSH_ALLOW_HTTP: "1", MAIKI_PUSH_ALLOW_HOSTS: `127.0.0.1:${PUSH_PORT}`, MAIKI_VAPID_FILE: VAPID_FILE, MAIKI_VAPID_SUBJECT: "mailto:alerts@example.com" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch).toString() || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const K = "/v1/properties/prop_kilimani";
const u = (s) => Buffer.from(s, "base64url");
const b64u = (b) => Buffer.from(b).toString("base64url");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- a phone, as the browser would be: its own key pair and auth secret, and a decryptor (RFC 8291 / 8188)
function phone() {
  const ecdh = crypto.createECDH("prime256v1"); ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) } };
}
function decrypt(ph, body) {
  const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const h = (k, d) => crypto.createHmac("sha256", k).update(d).digest();
  const secret = ph.ecdh.computeSecret(asPublic);
  const ikm = h(h(ph.auth, secret), Buffer.concat([Buffer.from("WebPush: info\0"), ph.ecdh.getPublicKey(), asPublic, Buffer.from([1])]));
  const prk = h(salt, ikm);
  const cek = h(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
  const nonce = h(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);
  const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  if (plain[plain.length - 1] !== 2) throw new Error("bad padding delimiter");
  return { rs, text: plain.subarray(0, plain.length - 1).toString() };
}
function verifyVapid(header, serverKey) {
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header || "");
  if (!m) return { ok: false };
  const pub = u(m[4]);
  const key = crypto.createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) } });
  const ok = crypto.verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, u(m[3]));
  return { ok: ok && m[4] === serverKey, head: JSON.parse(u(m[1])), claims: JSON.parse(u(m[2])) };
}

// ---- the stand-in push service
const got = []; // { path, headers, body }
const statusFor = { "/push/gone": 410 };
const pushSrv = http.createServer((req, res) => {
  const ch = []; req.on("data", (c) => ch.push(c));
  req.on("end", () => { got.push({ path: req.url, headers: req.headers, body: Buffer.concat(ch) }); res.statusCode = statusFor[req.url] || 201; res.end(); });
});
async function waitFor(pred, ms = 4000) { const end = Date.now() + ms; while (Date.now() < end) { const x = got.find(pred); if (x) return x; await sleep(50); } return null; }

let srv;
(async () => {
  // ================= the crypto on its own (no server, no database)
  const wp = require("../lib/webpush");
  const vec = wp.encrypt(Buffer.from("When I grow up, I want to be a watermelon"),
    u("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"), u("BTBZMqHH6r4Tts7J_aSIgg"),
    { asPrivate: u("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), salt: u("DGv6ra1nlYgDCS1FRnbzlw") });
  T("encryption matches the RFC 8291 test vector exactly", b64u(vec) === "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
  const p0 = phone();
  const enc1 = wp.encrypt(Buffer.from("hello"), p0.ecdh.getPublicKey(), p0.auth), enc2 = wp.encrypt(Buffer.from("hello"), p0.ecdh.getPublicKey(), p0.auth);
  T("a phone decrypts what is sent to it", decrypt(p0, enc1).text === "hello");
  T("every message uses a fresh key and salt", !enc1.equals(enc2) && !enc1.subarray(21, 86).equals(enc2.subarray(21, 86)));
  let wrong = false; try { decrypt(phone(), enc1); } catch { wrong = true; }
  T("another phone cannot read it", wrong);
  const kp = crypto.createECDH("prime256v1"); kp.generateKeys();
  const k = { publicKey: b64u(kp.getPublicKey()), privateKey: b64u(kp.getPrivateKey()) };
  const v = verifyVapid(wp.vapidHeader("https://fcm.googleapis.com", { k }), k.publicKey);
  T("the VAPID signature verifies with the server's public key (ES256)", v.ok && v.head.alg === "ES256");
  T("it names the push service and expires within a day", v.claims.aud === "https://fcm.googleapis.com" && v.claims.exp > Date.now() / 1000 && v.claims.exp <= Date.now() / 1000 + 86400 && /^mailto:|^https:/.test(v.claims.sub));
  const ep = (x) => wp.endpointProblem(x) === null;
  T("real push services are accepted", ep("https://fcm.googleapis.com/fcm/send/abc") && ep("https://updates.push.services.mozilla.com/wpush/v2/x") && ep("https://web.push.apple.com/QG9") && ep("https://wns2-db5p.notify.windows.com/w/?token=1"));
  T("anything else is refused: plain http, internal addresses, look-alike hosts, credentials",
    !ep("http://fcm.googleapis.com/x") && !ep("https://127.0.0.1/x") && !ep("https://169.254.169.254/latest") && !ep("https://localhost:4000/v1/admin")
    && !ep("https://fcm.googleapis.com.evil.example/x") && !ep("https://evilpush.services.mozilla.com/x") && !ep("https://user:pw@fcm.googleapis.com/x") && !ep("https://fcm.googleapis.com:8443/x") && !ep("not a url") && !ep(42));
  T("a tapped alert can only open a page on this site", wp.safeUrl("/tech#/job/tkt_1") === "/tech#/job/tkt_1" && wp.safeUrl("//evil.example") === "/" && wp.safeUrl("https://evil.example") === "/" && wp.safeUrl("javascript:alert(1)") === "/");
  T("the crypto needs no database (nothing was opened)", !Object.keys(require.cache).some((f) => f.endsWith(path.join("db", "connection.js"))));

  // ================= through the server
  await new Promise((r) => pushSrv.listen(PUSH_PORT, "127.0.0.1", r));
  try { fs.rmSync(VAPID_FILE, { force: true }); } catch {}
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (x) => (await call("POST", "/v1/auth/login", { userId: x })).j.token;
  const mgr = await tok("u_manager"), front = await tok("u_frontdesk"), hk = await tok("u_housekeeping"), joel = await tok("u_technician");

  let r = await call("GET", "/v1/me/push", null, joel);
  const serverKey = r.j.publicKey;
  T("staff get the server's public key", r.s === 200 && u(serverKey).length === 65 && u(serverKey)[0] === 4 && r.j.devices === 0, JSON.stringify(r));
  const saved = JSON.parse(fs.readFileSync(VAPID_FILE, "utf8"));
  T("the generated private key is stored sealed, never in the clear", saved.publicKey === serverKey && /^v1\./.test(saved.privateKey));
  T("no token: 401", (await call("GET", "/v1/me/push")).s === 401);
  const code = (await call("POST", `${K}/rooms/204/access-code`, {}, front)).j.code;
  const G = (await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "204", code })).j.token;
  const pj = phone();
  T("guests cannot subscribe", (await call("POST", "/v1/me/push", { endpoint: `${PUSH}/push/guest`, keys: pj.keys }, G)).s === 403);
  T("an internal address is refused", (await call("POST", "/v1/me/push", { endpoint: "http://127.0.0.1:4000/v1/admin/users", keys: pj.keys }, joel)).s === 400);
  T("a broken key is refused", (await call("POST", "/v1/me/push", { endpoint: `${PUSH}/push/joel`, keys: { p256dh: b64u(Buffer.alloc(65, 4)), auth: pj.keys.auth } }, joel)).s === 400);
  T("a short auth secret is refused", (await call("POST", "/v1/me/push", { endpoint: `${PUSH}/push/joel`, keys: { p256dh: pj.keys.p256dh, auth: "AAAA" } }, joel)).s === 400);
  r = await call("POST", "/v1/me/push", { endpoint: `${PUSH}/push/joel`, keys: pj.keys }, joel);
  T("the technician allows alerts on his phone", r.s === 201 && r.j.devices === 1, JSON.stringify(r));
  T("saying so twice keeps one phone", (await call("POST", "/v1/me/push", { endpoint: `${PUSH}/push/joel`, keys: pj.keys }, joel)).j.devices === 1);

  // ---- a dispatch reaches his phone
  const t = (await call("POST", `${K}/tickets`, { title: "Push test: no power in 204", description: "Guest Jane Doe, phone 0712 000 111", category: "power", roomNumber: "204", priority: "P2" }, front)).j.ticket;
  await call("POST", `/v1/tickets/${t.id}/dispatch`, { technicianId: "u_technician" }, mgr);
  const m = await waitFor((x) => x.path === "/push/joel");
  T("sending him to a job pushes an alert to his phone", !!m);
  if (m) {
    const h = m.headers;
    T("sent as an encrypted aes128gcm message with a lifetime", h["content-encoding"] === "aes128gcm" && h["content-type"] === "application/octet-stream" && Number(h.ttl) > 0);
    const vv = verifyVapid(h.authorization, serverKey);
    T("signed by this server for that push service (VAPID)", vv.ok && vv.claims.aud === PUSH);
    T("a new job is marked urgent", h.urgency === "high");
    let msg = null; try { msg = JSON.parse(decrypt(pj, m.body).text); } catch {}
    T("only his phone can read it", !!msg);
    T("it opens the job in his app", msg && msg.url === `/tech#/job/${t.id}`, msg && msg.url);
    T("it carries a short line only, never the guest's details", msg && msg.title === "Maiki" && msg.body.length > 0 && msg.body.length <= 160 && !/Jane|0712/.test(JSON.stringify(msg)), msg && msg.body);
  }

  // ---- a phone that changes hands belongs to the last person who subscribed on it
  r = await call("POST", "/v1/me/push", { endpoint: `${PUSH}/push/joel`, keys: pj.keys }, mgr);
  T("the same phone subscribed by someone else moves to them", r.j.devices === 1 && (await call("GET", "/v1/me/push", null, joel)).j.devices === 0);
  T("nobody can remove someone else's phone", (await call("POST", "/v1/me/push/delete", { endpoint: `${PUSH}/push/joel` }, joel)).j.removed === 0 && (await call("GET", "/v1/me/push", null, mgr)).j.devices === 1);
  T("the owner can", (await call("POST", "/v1/me/push/delete", { endpoint: `${PUSH}/push/joel` }, mgr)).j.removed === 1);

  // ---- a phone the push service says is gone is forgotten
  const pg = phone();
  await call("POST", "/v1/me/push", { endpoint: `${PUSH}/push/gone`, keys: pg.keys }, mgr);
  await call("POST", "/v1/me/push", { endpoint: `${PUSH}/push/joel2`, keys: phone().keys }, joel);
  got.length = 0;
  await call("POST", `/v1/tickets/${t.id}/progress`, { step: "on_the_way" }, joel); // tells the manager who sent him
  T("the manager's phone is tried", !!(await waitFor((x) => x.path === "/push/gone")));
  await sleep(300);
  T("and forgotten when the push service says it is gone (410)", (await call("GET", "/v1/me/push", null, mgr)).j.devices === 0);
  T("the technician's own action does not alert himself", !got.some((x) => x.path === "/push/joel2"));

  // ---- sign out everywhere forgets every phone
  await call("POST", "/v1/me/push", { endpoint: `${PUSH}/push/hk`, keys: phone().keys }, hk);
  T("housekeeping allow alerts", (await call("GET", "/v1/me/push", null, hk)).j.devices === 1);
  await call("POST", "/v1/auth/signout-all", {}, hk);
  T("'sign out all my devices' stops alerts to every phone", (await call("GET", "/v1/me/push", null, await tok("u_housekeeping"))).j.devices === 0);

  // ---- a person keeps at most 10 phones
  for (let i = 0; i < 12; i++) await call("POST", "/v1/me/push", { endpoint: `${PUSH}/push/fd${i}`, keys: phone().keys }, front);
  T("at most 10 phones per person (the newest kept)", (await call("GET", "/v1/me/push", null, front)).j.devices === 10);

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL"); pushSrv.close();
  await sleep(400);
  try { fs.rmSync(VAPID_FILE, { force: true }); } catch {}
  try { TD.cleanup("test_push"); } catch { /* Windows may hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
