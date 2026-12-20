// Photos on tickets (WhatsApp-style) and threat intelligence: detectors mapped to MITRE ATT&CK,
// attack paths per source, automatic blocking, the admin response API and security headers.
// Attacker addresses are simulated with X-Forwarded-For, which the server trusts from loopback only.
// Usage: node --no-warnings test/test_security.js
const http = require("http");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4300;
const ENV = { ...process.env, ...TD.fresh("test_security"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000", MAIKI_NEVER_BLOCK: "198.18.0.0/24, 192.0.2.120" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => { const buf = Buffer.concat(chunks); let j = {}; try { j = JSON.parse(buf.toString() || "{}"); } catch {} resolve({ s: res.statusCode, j, buf, h: res.headers }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const from = (ip) => ({ "x-forwarded-for": ip });
const P = "/v1/properties/prop_kilimani";

// A tiny JPEG-shaped file: SOI, JFIF header, an EXIF block carrying a GPS position, then the scan.
function jpegWithGps() {
  const seg = (marker, payload) => { const b = Buffer.alloc(4); b[0] = 0xff; b[1] = marker; b.writeUInt16BE(payload.length + 2, 2); return Buffer.concat([b, payload]); };
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")),
    seg(0xe1, Buffer.from("Exif\0\0GPSLatitude -1.2921 GPSLongitude 36.8219 secret-home-location", "latin1")),
    seg(0xfe, Buffer.from("comment from the camera", "latin1")),
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]),
    Buffer.alloc(200, 0x55),
    Buffer.from([0xff, 0xd9]),
  ]);
}
const dataUrl = (buf, mime = "image/jpeg") => `data:${mime};base64,${buf.toString("base64")}`;

(async () => {
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u, h) => (await call("POST", "/v1/auth/login", { userId: u }, null, h)).j.token;
  const admin = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk");

  // ================= photos
  let r = await call("POST", `${P}/tickets`, { title: "Router dead in 204", description: "No lights at all", category: "network", roomNumber: "204", priority: "P3" }, mgr);
  const tid = r.j.ticket && r.j.ticket.id;
  T("setup: a ticket to send photos on", r.s === 201 && !!tid, r.s);

  r = await call("POST", `/v1/tickets/${tid}/photos`, { image: dataUrl(jpegWithGps()), caption: "Router after reset" }, mgr);
  T("a photo is sent on a ticket like a chat message", r.s === 201 && /^att_/.test(r.j.attachmentId || ""), JSON.stringify(r.j));
  const att = r.j.attachmentId;
  r = await call("GET", `/v1/tickets/${tid}`, null, mgr);
  const ev = (r.j.timeline || []).find((e) => e.meta && e.meta.photo === att);
  T("the timeline shows the photo with its caption", !!ev && ev.body === "Router after reset" && ev.type === "comment");

  r = await call("GET", `/v1/attachments/${att}`, null, mgr);
  T("the photo is served as an image to someone who can see the ticket", r.s === 200 && r.h["content-type"] === "image/jpeg" && r.buf[0] === 0xff && r.buf[1] === 0xd8);
  T("the camera's EXIF / GPS location and comments are stripped on the server", !r.buf.toString("latin1").includes("GPS") && !r.buf.toString("latin1").includes("Exif") && !r.buf.toString("latin1").includes("comment from"));
  T("served photos are locked down: nosniff, sandbox CSP, private cache", r.h["x-content-type-options"] === "nosniff" && /sandbox/.test(r.h["content-security-policy"] || "") && /private/.test(r.h["cache-control"] || ""));
  T("no sign-in, no photo (401)", (await call("GET", `/v1/attachments/${att}`)).s === 401);
  T("an unknown photo ID answers 404", (await call("GET", "/v1/attachments/att_000000000000", null, mgr)).s === 404);

  const html = Buffer.from("<html><script>alert(document.cookie)</script>" + " ".repeat(100) + "</html>");
  T("a web page disguised as a JPEG is refused by its bytes (415)", (await call("POST", `/v1/tickets/${tid}/photos`, { image: dataUrl(html) }, mgr)).s === 415);
  T("not base64 / missing image is refused (400)", (await call("POST", `/v1/tickets/${tid}/photos`, { image: "data:image/jpeg;base64,@@@" }, mgr)).s === 400 && (await call("POST", `/v1/tickets/${tid}/photos`, {}, mgr)).s === 400);
  const big = Buffer.concat([jpegWithGps().subarray(0, 2), Buffer.alloc(3.2 * 1024 * 1024, 1)]);
  T("a photo over 3 MB is refused (413)", (await call("POST", `/v1/tickets/${tid}/photos`, { image: dataUrl(big) }, mgr)).s === 413);
  T("other requests keep the small 100 KB body limit", (await call("POST", `/v1/tickets/${tid}/comments`, { body: "x".repeat(150 * 1024) }, mgr)).s === 413);
  const bigOnes = []; for (let i = 0; i < 30; i++) bigOnes.push(await call("POST", `/v1/tickets/${tid}/comments`, { body: "x".repeat([150, 1000, 4000][i % 3] * 1024) }, mgr).then((x) => x.s, (e) => e.code));
  T("and the sender always gets that answer, never a cut connection", bigOnes.every((x) => x === 413), [...new Set(bigOnes)].join(","));

  // guest photos
  r = await call("POST", `${P}/rooms/204/access-code`, { hours: 24 }, front);
  const code = r.j.code;
  const g204 = (await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "204", code })).j.token;
  T("setup: a guest session for room 204", !!g204, JSON.stringify(r.j));
  r = await call("POST", "/v1/guest/tickets", { title: "TV has no signal", description: "Black screen", category: "tv_media" }, g204);
  const gt = r.j.ticket && r.j.ticket.id;
  r = await call("POST", `/v1/guest/tickets/${gt}/photos`, { image: dataUrl(jpegWithGps()) }, g204);
  const gPhoto = r.s === 201 && (r.j.ticket.timeline || []).find((e) => e.photo);
  T("a guest sends a photo of the problem and sees it in their chat", !!gPhoto && gPhoto.by === "you" && gPhoto.text === "", r.s);
  T("the guest can open their own photo", (await call("GET", `/v1/attachments/${gPhoto && gPhoto.photo}`, null, g204)).s === 200);
  T("a guest cannot open a staff ticket's photo (404)", (await call("GET", `/v1/attachments/${att}`, null, g204)).s === 404);
  r = await call("GET", `/v1/guest/tickets/${gt}`, null, g204);
  const staffInt = await call("POST", `/v1/tickets/${gt}/photos`, { image: dataUrl(jpegWithGps()), caption: "Internal: cable chewed", internal: true }, admin);
  T("support can attach an internal photo", staffInt.s === 201, staffInt.s);
  T("the guest never sees internal photos", (await call("GET", `/v1/attachments/${staffInt.j.attachmentId}`, null, g204)).s === 404
    && !(await call("GET", `/v1/guest/tickets/${gt}`, null, g204)).j.ticket.timeline.some((e) => e.photo === staffInt.j.attachmentId));
  T("photos are audited", (await call("GET", "/v1/audit-log?action=ticket.photo", null, admin)).j.entries.length >= 3);

  // ================= threats: password spraying -> automatic block
  const spray = "203.0.113.7";
  for (const u of ["u_frontdesk", "u_manager", "u_admin"]) await call("POST", "/v1/auth/login", { userId: u, password: "Winter2026!" }, null, from(spray));
  r = await call("GET", "/v1/health", null, null, from(spray));
  T("password spraying from one address gets it blocked automatically", r.s === 403 && r.j.error === "ip_blocked", r.s);
  T("the refusal says when the block ends", typeof r.j.until === "string" && new Date(r.j.until).getTime() > Date.now() + 25 * 60000 && r.j.detail.includes(r.j.until), JSON.stringify(r.j));
  T("other addresses are unaffected", (await call("GET", "/v1/health", null, null, from("203.0.113.8"))).s === 200);
  // MAIKI_NEVER_BLOCK: the owner's own addresses are never blocked automatically, but the attack is still raised
  const own = "198.18.0.5";
  for (const u of ["u_ghost_a", "u_ghost_b", "u_ghost_c"]) await call("POST", "/v1/auth/login", { userId: u, password: "Winter2026!" }, null, from(own)); // made-up IDs: real accounts would lock
  T("spraying from an exempt address (a listed range) blocks nothing", (await call("GET", "/v1/health", null, null, from(own))).s === 200);
  T("...but is still raised as an alert", ((await call("GET", "/v1/security/threats", null, admin)).j.alerts || []).some((a) => a.kind === "password_spray" && a.ip === own));
  { const near = "198.18.1.5"; // just outside the range
    for (const u of ["u_ghost_a", "u_ghost_b", "u_ghost_c"]) await call("POST", "/v1/auth/login", { userId: u, password: "Winter2026!" }, null, from(near));
    T("an address outside the exempt range is still blocked", (await call("GET", "/v1/health", null, null, from(near))).s === 403); }
  r = await call("POST", "/v1/security/blocks", { ip: "192.0.2.120", minutes: 60, reason: "exempt, but blocked by hand" }, admin);
  T("an admin can still block an exempt address by hand", r.s === 201 && (await call("GET", "/v1/health", null, null, from("192.0.2.120"))).s === 403);
  await call("POST", "/v1/security/unblock", { ip: "192.0.2.120" }, admin);
  { const out = execFileSync("node", ["--no-warnings", "-e", "const t=require('./lib/threats');console.log(['192.168.144.1','172.28.240.1','10.0.0.9','fd00::1','41.90.64.10','100.101.1.1'].map(t.exempt).join())"],
      { env: { ...ENV, MAIKI_NEVER_BLOCK: "private" }, cwd: ROOT }).toString().trim().split("\n").pop();
    T("\"private\" covers the private networks and nothing public", out === "true,true,true,true,false,false", out); }
  let o = (await call("GET", "/v1/security/threats", null, admin)).j;
  const sprayAlert = (o.alerts || []).find((a) => a.kind === "password_spray" && a.ip === spray);
  T("the spray is an alert mapped to MITRE ATT&CK T1110.003 (credential access)", !!sprayAlert && sprayAlert.technique === "T1110.003" && sprayAlert.tactic === "credential_access" && sprayAlert.tacticId === "TA0006");
  const sprayPath = (o.paths || []).find((p) => p.source.value === spray);
  T("its attack path shows the stage reached, what usually comes next and advice", !!sprayPath && sprayPath.reached === "Credential access" && sprayPath.likelyNext === "Initial access" && !!sprayPath.advice && sprayPath.blocked === true);
  T("the block is listed as automatic", (o.blocked || []).some((b) => b.ip === spray && b.auto && b.expiresAt));
  T("the automatic block is in the audit trail", (await call("GET", "/v1/audit-log?action=security.auto_block", null, admin)).j.entries.some((e) => e.details.ip === spray));

  // brute force then a successful sign-in from the same address: a likely compromised account
  const bf = "198.51.100.4";
  for (let i = 0; i < 5; i++) await call("POST", "/v1/auth/login", { userId: "u_technician", password: "guess" + i }, null, from(bf));
  await tok("u_technician", from(bf));
  o = (await call("GET", "/v1/security/threats", null, admin)).j;
  T("password guessing on one account is detected (T1110.001)", o.alerts.some((a) => a.kind === "brute_force" && a.actorId === "u_technician" && a.technique === "T1110.001"));
  const sus = o.alerts.find((a) => a.kind === "suspicious_login" && a.ip === bf);
  T("a sign-in right after the failures is flagged critical (T1078 valid accounts)", !!sus && sus.severity === "critical" && sus.technique === "T1078");
  const bfPath = o.paths.find((p) => p.source.value === bf);
  T("the path links both steps: credential access -> initial access", !!bfPath && bfPath.stages.filter((s) => s.hit).map((s) => s.key).join(",") === "credential_access,initial_access" && bfPath.likelyNext === "Discovery");
  T("the overall threat level reflects the worst path", ["high", "critical"].includes(o.level) && o.score >= 50 && o.counts.critical >= 1, `${o.level} ${o.score}`);

  // guest code guessing
  const gg = "192.0.2.50";
  for (let i = 0; i < 5; i++) await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "205", code: "AAAA-BBB" + i }, null, from(gg));
  T("guessing guest room codes gets the address blocked", (await call("GET", "/v1/health", null, null, from(gg))).s === 403);

  // probing: a run of refused requests
  const pr = "203.0.113.80";
  const mgrP = await tok("u_manager", from(pr));
  for (let i = 0; i < 10; i++) await call("GET", "/v1/security/threats", null, mgrP, from(pr));
  for (let i = 0; i < 20; i++) { // the alert is saved just after the refused answer goes out
    o = (await call("GET", "/v1/security/threats", null, admin)).j;
    if (o.alerts.some((a) => a.kind === "probing" && a.ip === pr)) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  T("a burst of refused requests is flagged as probing (T1595, reconnaissance)", o.alerts.some((a) => a.kind === "probing" && a.ip === pr && a.tactic === "reconnaissance"));

  // privilege changes
  await call("POST", "/v1/admin/users", { name: "Shadow Admin", role: "admin" }, admin);
  await call("POST", "/v1/admin/access", { changes: [{ role: "frontdesk", permission: "network.failover", allowed: true }] }, admin);
  o = (await call("GET", "/v1/security/threats", null, admin)).j;
  T("a new admin account is flagged (T1136 create account, persistence)", o.alerts.some((a) => a.kind === "admin_created" && a.technique === "T1136" && a.tactic === "persistence"));
  T("a permission change is flagged (T1098 account manipulation)", o.alerts.some((a) => a.kind === "privilege_change" && a.technique === "T1098"));

  // ================= response API
  T("only admins see threats", (await call("GET", "/v1/security/threats", null, mgr)).s === 403 && (await call("GET", "/v1/security/threats")).s === 401);
  r = await call("POST", `/v1/security/alerts/${sus.id}`, { status: "acknowledged" }, admin);
  T("an admin acknowledges an alert", r.s === 200 && (await call("GET", "/v1/security/threats", null, admin)).j.alerts.find((a) => a.id === sus.id).status === "acknowledged");
  r = await call("POST", `/v1/security/alerts/${sus.id}`, { status: "resolved" }, admin);
  o = (await call("GET", "/v1/security/threats", null, admin)).j;
  T("resolved alerts leave the attack paths", r.s === 200 && !o.paths.find((p) => p.source.value === bf && p.alertIds.includes(sus.id)));
  T("bad alert status / unknown alert are refused", (await call("POST", `/v1/security/alerts/${sus.id}`, { status: "deleted" }, admin)).s === 400 && (await call("POST", "/v1/security/alerts/sec_nope", { status: "resolved" }, admin)).s === 404);

  r = await call("POST", "/v1/security/blocks", { ip: "192.0.2.99", minutes: 60, reason: "seen on CCTV laptop" }, admin);
  T("an admin blocks an address by hand", r.s === 201 && (await call("GET", "/v1/health", null, null, from("192.0.2.99"))).s === 403);
  r = await call("POST", "/v1/security/unblock", { ip: "192.0.2.99" }, admin);
  T("and unblocks it", r.s === 200 && (await call("GET", "/v1/health", null, null, from("192.0.2.99"))).s === 200);
  T("unblocking an automatic block works too", (await call("POST", "/v1/security/unblock", { ip: spray }, admin)).s === 200 && (await call("GET", "/v1/health", null, null, from(spray))).s === 200);
  T("bad input is refused: not an address, the server itself, too-short block",
    (await call("POST", "/v1/security/blocks", { ip: "not-an-ip" }, admin)).s === 400
    && (await call("POST", "/v1/security/blocks", { ip: "127.0.0.1" }, admin)).s === 400
    && (await call("POST", "/v1/security/blocks", { ip: "192.0.2.98", minutes: 1 }, admin)).s === 400);
  T("an admin cannot block their own address", (await call("POST", "/v1/security/blocks", { ip: "198.51.100.200" }, await tok("u_admin", from("198.51.100.200")), from("198.51.100.200"))).s === 400);
  T("only admins block", (await call("POST", "/v1/security/blocks", { ip: "192.0.2.97" }, mgr)).s === 403);
  const acts = (await call("GET", "/v1/audit-log?action=security.", null, admin)).j.entries.map((e) => e.action);
  T("responses are audited", ["security.alert_acknowledged", "security.alert_resolved", "security.ip_blocked", "security.ip_unblocked"].every((a) => acts.includes(a)));

  // ================= headers
  r = await call("GET", "/v1/health");
  T("hardening headers on every reply", /camera=\(self\)/.test(r.h["permissions-policy"] || "") && r.h["cross-origin-opener-policy"] === "same-origin" && r.h["cross-origin-resource-policy"] === "same-origin" && !r.h["strict-transport-security"]);
  T("HSTS only when the request came over HTTPS (behind the proxy)", /max-age=31536000/.test((await call("GET", "/v1/health", null, null, { "x-forwarded-proto": "https" })).h["strict-transport-security"] || ""));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
