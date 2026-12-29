// Hardening pass 5: the boxes on site and what they fill up.
//  1. Forged reports can't silence a real box: the network and CCTV report limits count per sender until the
//     signature is checked, and per property only for reports that are really signed.
//  2. A copied collector password: a second machine reporting while the first still does is refused, alerted and
//     audited; a new password lets the next box in; a box quiet long enough may be replaced (audited); older
//     collectors that send no machine id still work.
//  3. Internet readings: at most one a minute per link unless its state changes, and pruned after
//     MAIKI_ISP_READING_DAYS (they used to grow without end).
//  4. Maiki Media uploads have a per-property space (MAIKI_PROPERTY_MEDIA_GB), uploads under way included.
// Usage: node --no-warnings test/test_hardening5.js
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const C = require(path.join(ROOT, "..", "deploy", "network-collector", "collector.js"));
const A = 4513;
const ENV = {
  ...process.env, ...TD.fresh("test_hardening5"), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_PAYMENT_SIMULATOR: "0",
  MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000", MAIKI_MASTER_KEY: "hardening5-master-key-0123456789abcd", MAIKI_DEV_KEY_FILE: "/tmp/maiki-hardening5-key",
  MAIKI_SESSION_SECRET: "hardening5-session-secret-0123456789abcdef", MAIKI_NET_SWEEP_MS: "3600000", MAIKI_NET_BOX_WINDOW_S: "6",
  MAIKI_PROPERTY_MEDIA_GB: String(10000 / 1024 ** 3), MAIKI_MEDIA_UPLOAD_RATE: "200", MAIKI_PUSH: "off", MAIKI_VISION_DEMO: "0",
};
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const agent = new http.Agent({ keepAlive: false });
const req = (method, p, { body, raw, token, headers = {} } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: A, path: p, method, agent, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j, text: b }); }); });
  r.on("error", reject); if (raw != null) r.write(raw); else if (body != null) r.write(JSON.stringify(body)); r.end();
});
const call = (method, p, body, token) => req(method, p, { body, token });
const dev = async (u) => (await req("POST", "/v1/auth/login", { body: { userId: u } })).j.token;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const D = (x) => (x == null ? "" : typeof x === "string" ? x : JSON.stringify(x));
function sql(q, params = []) {
  const out = execFileSync("node", ["--no-warnings", "-e", `const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
    const rows=await require('./lib/tenant').system(async()=>/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]));console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  const line = out.split("\n").find((l) => l.startsWith("@@"));
  return line ? JSON.parse(line.slice(2)) : { error: "no answer: " + out.slice(0, 300) };
}
function node(code) { // run lib code against the test database in its own process
  const out = execFileSync("node", ["--no-warnings", "-e", `(async()=>{${code}})().then((r)=>console.log('@@'+JSON.stringify(r===undefined?null:r))).catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`],
    { env: ENV, cwd: ROOT }).toString();
  const line = out.split("\n").find((l) => l.startsWith("@@"));
  return line ? JSON.parse(line.slice(2)) : { error: "no answer: " + out.slice(0, 300) };
}
let server = null;
process.on("exit", () => { try { server && server.kill("SIGKILL"); } catch {} });
const P = "/v1/properties/prop_kilimani";
const from = (ip) => ({ "x-forwarded-for": ip }); // the tests talk over loopback, which is a trusted proxy
const signed = (body, password, ip) => {
  const raw = JSON.stringify(body), ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", password).update(`${ts}.${raw}`).digest("hex");
  return req("POST", "/v1/network/collector/prop_kilimani/report", { raw, headers: { "x-maiki-timestamp": String(ts), "x-maiki-signature": sig, ...from(ip) } });
};
const BOX1 = "a".repeat(32), BOX2 = "b".repeat(32);
let n = 0; // every report differs, so none is a replay
const rep = (box, link) => ({ version: "test", ...(box ? { box } : {}), n: ++n, devices: [{ key: "sw", name: "Switch", kind: "switch", address: "10.0.0.9" }],
  ...(link ? { links: [{ linkId: "isp_safaricom", ...link }] } : {}) });
const readings = () => Number(((sql("SELECT COUNT(*) AS n FROM isp_readings WHERE isp_link_id = 'isp_safaricom'").rows || [])[0] || {}).n);

(async () => {
  server = spawn("node", ["--no-warnings", "server.js"], { env: { ...ENV, PORT: String(A) }, cwd: ROOT, stdio: "ignore" });
  await TD.waitReady(A);
  const admin = await dev("u_admin"), mgr = await dev("u_manager");
  let r;

  // ================================================================ 0. the collector sends its machine's id
  const quiet = await C.round({ reverseDns: false, devices: [] }, null, new Map(), null);
  T("the collector sends a machine id with each report", /^[0-9a-f]{32}$/.test(quiet.box) && quiet.box === C.boxId() && quiet.version === C.VERSION, D(quiet.box));
  T("the settings may pin it (a replacement box keeping its predecessor's id)", (await C.round({ reverseDns: false, devices: [], boxId: BOX1 }, null, new Map(), null)).box === BOX1);

  r = await call("POST", `${P}/network/collector`, { action: "password" }, admin);
  let password = r.j.password;
  T("an admin makes a collector password", r.s === 200 && typeof password === "string", `${r.s}`);

  // ================================================================ 1. forged reports can't silence the box
  let limited = 0, refused = 0;
  for (let i = 0; i < 70; i++) {
    r = await req("POST", "/v1/network/collector/prop_kilimani/report", { body: rep(), headers: from("203.0.113.66") });
    if (r.s === 429) limited++; else if (r.s === 401) refused++;
  }
  T("forged reports from one address are refused, then that address is slowed down", refused === 60 && limited === 10, `${refused} refused, ${limited} limited`);
  r = await signed(rep(BOX1), password, "198.51.100.10");
  T("...and the real box, elsewhere, still gets through", r.s === 200, `${r.s} ${r.text.slice(0, 120)}`);
  let vlimited = 0;
  for (let i = 0; i < 245; i++) {
    r = await req("POST", "/v1/vision/relay/prop_kilimani/report", { body: { n: i }, headers: from("203.0.113.67") });
    if (r.s === 429) vlimited++;
  }
  T("forged CCTV relay reports are slowed down per sender", vlimited === 5, `${vlimited} limited`);
  r = await req("POST", "/v1/vision/relay/prop_kilimani/report", { body: { n: 1 }, headers: from("198.51.100.11") });
  T("...without using up the property's allowance (another sender is checked, not slowed down)", r.s === 401 || r.s === 404, `${r.s}`);

  // ================================================================ 2. a copied password
  r = await signed(rep(BOX1), password, "198.51.100.10");
  T("the first box keeps reporting", r.s === 200);
  r = await signed(rep(BOX2), password, "203.0.113.99");
  T("a second machine with the same password is refused while the first one reports", r.s === 409 && r.j.error === "box_conflict", `${r.s} ${r.text.slice(0, 160)}`);
  r = await call("GET", "/v1/security/threats", null, admin);
  const alert = (r.j.alerts || []).find((a) => a.kind === "collector_clone");
  T("it raises a high security alert, with the second machine's address", alert && alert.severity === "high" && alert.ip === "203.0.113.99", D(alert || (r.j.alerts || []).map((a) => a.kind)));
  const audit = sql("SELECT details AS detail FROM audit_log WHERE action = 'network.report_refused' ORDER BY timestamp DESC LIMIT 1").rows || [];
  T("and it is in the audit trail with both addresses", audit[0] && /second box/.test(D(audit[0].detail)) && /198\.51\.100\.10/.test(D(audit[0].detail)) && /203\.0\.113\.99/.test(D(audit[0].detail)), D(audit));
  r = await signed(rep(BOX1), password, "198.51.100.10");
  T("the real box is not affected", r.s === 200);
  r = await signed(rep(), password, "198.51.100.12");
  T("a collector that sends no machine id (older version) still reports", r.s === 200);
  const row = (sql("SELECT box_id, box_ip FROM net_collectors WHERE property_id = 'prop_kilimani'").rows || [])[0] || {};
  T("the server remembers which box reports, and from where", row.box_id === BOX1 && row.box_ip === "198.51.100.10", D(row));
  r = await call("POST", `${P}/network/collector`, { action: "password" }, admin);
  const fresh = r.j.password;
  r = await signed(rep(BOX2), fresh, "203.0.113.99");
  T("after a new password, whichever box has it next is the property's box", r.s === 200, `${r.s} ${r.text.slice(0, 120)}`);
  r = await signed(rep(BOX1), password, "198.51.100.10");
  T("the old password no longer works", r.s === 401);
  password = fresh;
  await sleep(6500);
  r = await signed(rep(BOX1), password, "198.51.100.20");
  T("a box quiet longer than the window may be replaced (a new box on site)", r.s === 200, `${r.s} ${r.text.slice(0, 120)}`);
  const moved = sql("SELECT details AS detail FROM audit_log WHERE action = 'network.collector_box_changed'").rows || [];
  T("the change of box is audited", moved.length >= 1 && /198\.51\.100\.20/.test(D(moved[moved.length - 1].detail)), D(moved));
  r = await call("GET", `${P}/network/collector`, null, mgr);
  T("managers still never see the password", r.s !== 200 || !r.text.includes(password));

  // ================================================================ 3. internet readings
  const before = readings();
  r = await signed(rep(BOX1, { latencyMs: 20, lossPct: 0 }), password, "198.51.100.20");
  T("a report with an internet link stores a reading", r.s === 200 && readings() === before + 1, `${r.s} ${before} -> ${readings()}`);
  await sleep(1100);
  r = await signed(rep(BOX1, { latencyMs: 25, lossPct: 0 }), password, "198.51.100.20");
  T("the next report a moment later, same state: no new row (one a minute)", r.s === 200 && readings() === before + 1, `${readings()}`);
  await sleep(1100);
  r = await signed(rep(BOX1, { latencyMs: 900, lossPct: 40 }), password, "198.51.100.20");
  T("but a link that goes down is stored at once", r.s === 200 && readings() === before + 2, `${readings()}`);
  r = await call("GET", `${P}/network/links`, null, mgr);
  const saf = (r.j.links || []).find((l) => (l.link || l).id === "isp_safaricom" || l.id === "isp_safaricom");
  T("and the links page shows it down", saf && /down/.test(D(saf)), D(saf).slice(0, 200));
  sql("INSERT INTO isp_readings (isp_link_id, timestamp, latency_ms, packet_loss_pct, status) VALUES ('isp_safaricom', '2020-01-01 00:00:00', 10, 0, 'healthy')");
  T("(an old reading from 2020 is there)", readings() === before + 3);
  const pr = node("await require('./lib/tenant').system(()=>require('./lib/netplatform').prune()); return 1;");
  T("pruning removes readings older than the kept period and keeps recent ones", pr === 1 && readings() === before + 2, `${D(pr)} ${readings()}`);

  // ================================================================ 4. media space per property
  r = await call("POST", `${P}/media/uploads`, { name: "Promo.mp4", size: 20000 }, mgr);
  T("an upload bigger than the property's media space is refused", r.s === 409 && r.j.error === "upload_quota_full", `${r.s} ${r.text.slice(0, 160)}`);
  r = await call("POST", `${P}/media/uploads`, { name: "Small.png", size: 6000 }, mgr);
  T("one that fits starts", r.s === 201 && r.j.uploadId, `${r.s} ${r.text.slice(0, 160)}`);
  const first = r.j.uploadId;
  r = await call("POST", `${P}/media/uploads`, { name: "Second.png", size: 6000 }, mgr);
  T("uploads under way count: a second one that would overflow is refused", r.s === 409 && r.j.error === "upload_quota_full", `${r.s}`);
  const qa = sql("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'media.quota_full'").rows || [];
  T("a full media space is audited", Number((qa[0] || {}).n) >= 2, D(qa));
  r = await call("POST", `/v1/media/uploads/${first}/cancel`, { propertyId: "prop_kilimani" }, mgr);
  r = await call("POST", `${P}/media/uploads`, { name: "Second.png", size: 6000 }, mgr);
  T("cancelling frees the space again", r.s === 201, `${r.s}`);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
