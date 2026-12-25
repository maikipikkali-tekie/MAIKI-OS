// Hardening, pass 2: the keyed seal on the audit trail (a rewritten history can't be re-sealed without the
// master key), sign-outs and switch-offs reaching a second server process, the allowed-hosts check (421),
// the payment callback log's index and pruning, and photo limits (decompression bombs, photos per ticket).
// Usage: node --no-warnings test/test_hardening2.js
const http = require("http");
const zlib = require("zlib");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const A = 4493, B = 4494;
const ENV = {
  ...process.env, ...TD.fresh("test_hardening2"), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_PAYMENT_SIMULATOR: "0",
  MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000", MAIKI_MASTER_KEY: "hardening2-master-key-0123456789ab", MAIKI_DEV_KEY_FILE: "/tmp/maiki-hardening2-key",
  MAIKI_SESSION_SECRET: "hardening2-session-secret-0123456789abcdef", // both processes must accept the same sign-ins
  MAIKI_STATE_REFRESH_MS: "400", MAIKI_ALLOWED_HOSTS: "maiki.test", MAIKI_TICKET_PHOTO_MAX: "3",
};
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const agent = new http.Agent({ keepAlive: false });
const req = (port, method, p, { body, token, headers = {} } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port, path: p, method, agent, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (body != null) r.write(JSON.stringify(body)); r.end();
});
const call = (method, p, body, token, headers) => req(A, method, p, { body, token, headers });
const dev = async (u, port = A) => (await req(port, "POST", "/v1/auth/login", { body: { userId: u } })).j.token;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function node(code, extra = {}) {
  const out = execFileSync("node", ["--no-warnings", "-e", code], { env: { ...ENV, ...extra }, cwd: ROOT }).toString();
  const line = out.split("\n").find((l) => l.startsWith("@@"));
  return line ? JSON.parse(line.slice(2)) : { error: "no answer: " + out.slice(0, 300) };
}
// The same, without blocking this process (needed when the child talks to a stand-in server running here).
function nodeAsync(code, extra = {}) {
  return new Promise((resolve) => {
    const p = spawn("node", ["--no-warnings", "-e", code], { env: { ...ENV, ...extra }, cwd: ROOT });
    let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", () => {});
    p.on("close", () => { const line = out.split("\n").find((l) => l.startsWith("@@")); resolve(line ? JSON.parse(line.slice(2)) : { error: "no answer: " + out.slice(0, 300) }); });
  });
}
const sql = (q, params = []) => node(`const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
  const rows=/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]);console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`, { Q: q, P: JSON.stringify(params) });
async function sqlRetry(q, params = []) {
  let r; for (let i = 0; i < 5; i++) { r = sql(q, params); if (!r.error || !/busy|locked/i.test(r.error)) return r; await sleep(300); }
  return r;
}
const servers = {};
async function start(port) {
  servers[port] = spawn("node", ["--no-warnings", "server.js"], { env: { ...ENV, PORT: String(port) }, cwd: ROOT, stdio: "ignore" });
  await TD.waitReady(port);
}
async function stop(port) {
  const p = servers[port]; if (!p) return;
  await new Promise((r) => { p.once("exit", r); p.kill(); setTimeout(r, 3000); });
  delete servers[port];
}
process.on("exit", () => { for (const p of Object.values(servers)) try { p.kill("SIGKILL"); } catch {} });

// Small pictures, made here so nothing is read from disk. A real 1x1 PNG, and headers that claim huge sizes.
function crc32(buf) { let c, crc = 0xffffffff; for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, "latin1"), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]); }
function png(w, h, pixels = Buffer.from([0, 0, 128, 255])) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
function jpeg(w, h) {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, sos, Buffer.alloc(40, 0x55), Buffer.from([0xff, 0xd9])]);
}
function webpX(w, h) {
  const vp8x = Buffer.alloc(10); vp8x.writeUIntLE(w - 1, 4, 3); vp8x.writeUIntLE(h - 1, 7, 3);
  const body = Buffer.concat([Buffer.from("VP8X", "latin1"), Buffer.from([10, 0, 0, 0]), vp8x, Buffer.from("ALPH", "latin1"), Buffer.from([40, 0, 0, 0]), Buffer.alloc(40)]);
  const head = Buffer.alloc(12); head.write("RIFF", 0, "latin1"); head.writeUInt32LE(body.length + 4, 4); head.write("WEBP", 8, "latin1");
  return Buffer.concat([head, body]);
}
const b64 = (buf, mime) => `data:${mime};base64,${buf.toString("base64")}`;

(async () => {
  await start(A);
  const admin = await dev("u_admin");

  // ================================================================ 1. the keyed seal on the audit trail
  // Each integrity check is itself audited: a quick way to build up some history.
  for (let i = 0; i < 12; i++) await call("GET", "/v1/security/audit-verify", null, admin);
  let r = await call("GET", "/v1/security/audit-verify", null, admin);
  T("every audit row is sealed with the server's key", r.j.ok === true && r.j.checked > 10 && r.j.sealed === r.j.checked, JSON.stringify(r.j));
  const one = sql("SELECT row_hash, row_mac FROM audit_log WHERE seq = 3").rows[0];
  T("the seal is an HMAC, not the plain hash", /^[0-9a-f]{64}$/.test(one.row_mac) && one.row_mac !== one.row_hash);

  if (!TD.PG) {
    // An install from before the seal: chained rows without one. The first start after the upgrade seals the chain.
    await stop(A);
    for (const q of ["DROP INDEX IF EXISTS payment_webhook_log_hash", "DROP INDEX IF EXISTS payment_webhook_log_received", "ALTER TABLE audit_log DROP COLUMN row_mac", "DELETE FROM schema_migrations WHERE version = '048_audit_seal'"]) {
      const e = await sqlRetry(q); if (e.error) console.log("  (upgrade setup:", q, e.error, ")");
    }
    await start(A);
    r = await call("GET", "/v1/security/audit-verify", null, admin);
    const last = sql("SELECT action, row_mac FROM audit_log WHERE seq IS NOT NULL ORDER BY seq DESC LIMIT 2").rows;
    T("upgrading seals the existing chain with one new row", r.j.ok === true && r.j.sealed >= 1 && r.j.sealed < r.j.checked && last.some((x) => x.action === "audit.chain_sealed" && x.row_mac), JSON.stringify(r.j));

    for (let i = 0; i < 5; i++) await call("GET", "/v1/security/audit-verify", null, admin); // some sealed history after the marker
    const marker = Number(sql("SELECT seq FROM audit_log WHERE action = 'audit.chain_sealed'").rows[0].seq);
    // The fingerprint that would have been emailed out today (section 6 tests the email itself).
    const sent = node("require('./lib/auditchain').head().then(h=>console.log('@@'+JSON.stringify(h)))");
    await stop(A);
    // Each attack starts from the same copy of the database, so one can't hide another.
    const fs = require("fs"), dbFile = ENV.SQLITE_PATH, snap = dbFile + ".snap";
    // The database is three files in WAL mode; the newest writes may still be in the -wal file.
    const parts = ["", "-wal", "-shm"];
    for (const x of parts) if (fs.existsSync(dbFile + x)) fs.copyFileSync(dbFile + x, snap + x); else fs.rmSync(snap + x, { force: true });
    const restore = () => { for (const x of parts) { fs.rmSync(dbFile + x, { force: true }); if (fs.existsSync(snap + x)) fs.copyFileSync(snap + x, dbFile + x); } };
    // An intruder with the database file: drops the guards, edits, and recomputes every hash after the edit.
    const tamper = (mode, at) => node(`const db=require('./db/connection'),c=require('./lib/auditchain');(async()=>{
      for(const t of ["audit_log_no_update","audit_log_no_delete"]) await db.run("DROP TRIGGER IF EXISTS "+t);
      const mode=process.env.MODE, at=Number(process.env.AT);
      if(mode==="wipe"){await db.run("UPDATE audit_log SET row_mac=NULL");console.log('@@{"ok":1}');return;}
      let rows=await db.all("SELECT * FROM audit_log WHERE seq IS NOT NULL ORDER BY seq");
      if(mode==="drop"){await db.run("DELETE FROM audit_log WHERE seq=?",[at]);rows=rows.filter(x=>Number(x.seq)!==at);}
      let prev="",n=0;
      for(const x of rows){n++;const old=Number(x.seq);if(mode==="edit"&&old===at)x.details=JSON.stringify({innocent:true});
        if(mode==="reseal"&&old===at)x.details=JSON.stringify({innocent:true});
        if(old>=at){const h=c.hashRow(n,prev,x);await db.run("UPDATE audit_log SET seq=?, details=?, prev_hash=?, row_hash=?"+(mode==="reseal"&&x.row_mac?", row_mac=?":"")+" WHERE id=?",mode==="reseal"&&x.row_mac?[n,x.details,prev,h,c.sealOf(h),x.id]:[n,x.details,prev,h,x.id]);x.row_hash=h;}
        prev=x.row_hash;}
      console.log('@@{"ok":1}')})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`, { MODE: mode, AT: String(at) });
    const attack = async (mode, at) => { restore(); const t = tamper(mode, at); if (t.error) console.log("  (tamper setup:", mode, t.error, ")"); await start(A); const v = (await call("GET", "/v1/security/audit-verify", null, admin)).j; return v; };

    r = { j: await attack("edit", 5) };
    T("rewriting an older row and recomputing every hash after it is caught at the seal marker", r.j.ok === false && r.j.brokenAt === marker && /seal does not match/.test(r.j.reason), JSON.stringify(r.j));
    await stop(A);
    r = { j: await attack("edit", marker + 2) };
    T("rewriting a sealed row and recomputing the hashes is caught at that row", r.j.ok === false && r.j.brokenAt === marker + 2 && /seal does not match/.test(r.j.reason), JSON.stringify(r.j));
    await stop(A);
    r = { j: await attack("wipe", 0) };
    T("wiping every seal is caught", r.j.ok === false && r.j.brokenAt === marker && /seal missing/.test(r.j.reason), JSON.stringify(r.j));
    r = await call("GET", "/v1/security/audit-verify", null, admin);
    T("...and genuine sealed rows written afterwards don't hide it (no quiet re-seal after a restart)", r.j.ok === false && r.j.brokenAt === marker, JSON.stringify(r.j));
    await stop(A);
    r = { j: await attack("drop", marker) };
    T("removing the seal marker and renumbering the trail is caught", r.j.ok === false && r.j.brokenAt === 1 && /seal missing/.test(r.j.reason), JSON.stringify(r.j));
    await stop(A);
    // The gap the email closes: an intruder who has the master key too can re-seal a rewritten history...
    r = { j: await attack("reseal", 5) };
    T("with the master key as well, a rewritten history re-seals and passes the chain check alone", r.j.ok === true, JSON.stringify(r.j));
    r = await call("GET", `/v1/security/audit-verify?seq=${sent.seq}&hash=${sent.hash}`, null, admin);
    T("...but not the fingerprint emailed out before the rewrite", r.s === 200 && r.j.ok === false && r.j.anchor && r.j.anchor.ok === false && /rewritten/.test(r.j.anchor.reason), JSON.stringify(r.j));
    await stop(A);
    restore(); for (const x of parts) fs.rmSync(snap + x, { force: true });
    await start(A);
    T("the untouched copy still verifies", (await call("GET", "/v1/security/audit-verify", null, admin)).j.ok === true);
  }

  // ================================================================ 2. sign-outs reach a second server process
  await start(B);
  let fd = await dev("u_frontdesk");
  T("a sign-in from one process works on the other", (await req(B, "GET", "/v1/me", { token: fd })).s === 200);
  await call("POST", "/v1/auth/signout-all", {}, fd);
  await sleep(1300);
  r = await req(B, "GET", "/v1/me", { token: fd });
  T("'sign out everywhere' on one process ends the session on the other within seconds", r.s === 401 && r.j.error === "session_revoked", JSON.stringify(r));
  const hk = await dev("u_housekeeping");
  T("the housekeeper is signed in on the second process", (await req(B, "GET", "/v1/me", { token: hk })).s === 200);
  r = await call("POST", "/v1/admin/users/u_housekeeping/disable", { reason: "left the company" }, admin);
  await sleep(1300);
  const after = await req(B, "GET", "/v1/me", { token: hk });
  T("switching an account off on one process locks it out on the other", r.s === 200 && after.s === 401 && after.j.error === "account_disabled", `${r.s} ${JSON.stringify(r.j).slice(0, 120)} / ${JSON.stringify(after)}`);
  await call("POST", "/v1/admin/users/u_housekeeping/enable", {}, admin);
  // A technician sent to a job by one process may open it on the other; recalled, they lose it there too.
  const joel = await dev("u_technician");
  const job = (await call("POST", "/v1/properties/prop_kilimani/tickets", { category: "other", title: "Dispatch across processes", description: "two server processes", roomNumber: "101" }, admin)).j.ticket;
  T("before being sent, the technician cannot open the job on the second process", (await req(B, "GET", `/v1/tickets/${job.id}`, { token: joel })).s === 404);
  r = await call("POST", `/v1/tickets/${job.id}/dispatch`, { technicianId: "u_technician" }, admin);
  await sleep(1300);
  const seen = await req(B, "GET", `/v1/tickets/${job.id}`, { token: joel });
  T("sent on one process, the technician can open the job on the other within seconds", r.s === 200 && seen.s === 200 && seen.j.ticket.dispatch && seen.j.ticket.dispatch.technicianId === "u_technician", `${r.s} / ${seen.s}`);
  r = await call("POST", `/v1/tickets/${job.id}/recall`, {}, admin);
  await sleep(1300);
  const gone = await req(B, "GET", `/v1/tickets/${job.id}`, { token: joel });
  T("recalled on one process, the job is closed to them on the other too", r.s === 200 && gone.s === 404, `${r.s} / ${gone.s}`);
  await stop(B);

  // ================================================================ 3. only the server's own names
  r = await call("GET", "/v1/health", null, null, { host: "evil.example" });
  T("a request naming another host is refused (421)", r.s === 421 && r.j.error === "misdirected_request", JSON.stringify(r));
  T("...for pages as well as the API", (await call("GET", "/", null, null, { host: "rebind.attacker.test:4493" })).s === 421);
  T("the allowed name works, in any case and with a port", (await call("GET", "/v1/health", null, null, { host: "MAIKI.test:443" })).s === 200);
  T("this machine's own names always work", (await call("GET", "/v1/health", null, null, { host: "localhost:4493" })).s === 200 && (await call("GET", "/v1/health", null, null, { host: "[::1]:4493" })).s === 200);
  const H = require("../lib/hosts");
  const prod = H.allowed({ NODE_ENV: "production", MAIKI_DOMAIN: "maiki.example.co.ke", MAIKI_APP_URL: "https://pilot.tail1234.ts.net" });
  T("in production the domain and the app's address are allowed by default", prod.has("maiki.example.co.ke") && prod.has("pilot.tail1234.ts.net") && prod.has("127.0.0.1") && !prod.has("evil.example"));
  T("development with nothing set does not check", H.allowed({}) === null && H.ok("anything", {}));

  // ================================================================ 4. the payment callback log
  const idx = TD.PG ? sql("SELECT indexname AS name FROM pg_indexes WHERE indexname = 'payment_webhook_log_hash'") : sql("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'payment_webhook_log_hash'");
  T("the replay check has an index", idx.rows && idx.rows.length === 1, JSON.stringify(idx));
  const when = (ms) => (TD.PG ? new Date(ms).toISOString() : new Date(ms).toISOString().replace("T", " ").slice(0, 19));
  const seeded = await sqlRetry("INSERT INTO payment_webhook_log (id, provider, raw_payload_hash, processed, received_at) VALUES ('wh_old', 'mpesa', 'old', true, ?), ('wh_new', 'mpesa', 'new', true, ?)", [when(Date.now() - 40 * 86400000), when(Date.now())]);
  T("two callbacks are in the log, one 40 days old", !seeded.error, JSON.stringify(seeded));
  const pruned = node("require('./lib/payments').pruneWebhookLog().then((n)=>console.log('@@'+JSON.stringify({n}))).catch(e=>console.log('@@'+JSON.stringify({error:e.message})))");
  const left = sql("SELECT id FROM payment_webhook_log WHERE id IN ('wh_old', 'wh_new')").rows || [];
  T("callbacks older than 30 days are pruned, recent ones kept", pruned.n >= 1 && left.length === 1 && left[0].id === "wh_new", JSON.stringify({ pruned, left }));
  const keepOne = node("require('./lib/payments').pruneWebhookLog(0).then((n)=>console.log('@@'+JSON.stringify({n}))).catch(e=>console.log('@@'+JSON.stringify({error:e.message})))");
  T("pruning never goes below one day (inside it, the replay check needs the rows)", keepOne.n === 0 && (sql("SELECT id FROM payment_webhook_log WHERE id = 'wh_new'").rows || []).length === 1, JSON.stringify(keepOne));

  // ================================================================ 5. photos: decompression bombs and a ceiling per ticket
  const P = require("../lib/photos");
  T("the size a picture declares is read from PNG, JPEG and WebP headers",
    JSON.stringify(P.dimensions(png(3, 2), "image/png")) === '{"w":3,"h":2}' && JSON.stringify(P.dimensions(jpeg(640, 480), "image/jpeg")) === '{"h":480,"w":640}' && JSON.stringify(P.dimensions(webpX(800, 600), "image/webp")) === '{"w":800,"h":600}');
  r = await call("POST", "/v1/properties/prop_kilimani/tickets", { category: "other", title: "Photo limits check", description: "testing photo limits", roomNumber: "101" }, admin);
  const tid = r.j.ticket && r.j.ticket.id;
  T("a ticket to attach photos to", r.s === 201 && !!tid, JSON.stringify(r.j).slice(0, 200));
  const up = (image) => call("POST", `/v1/tickets/${tid}/photos`, { image }, admin);
  for (const [name, image] of [["PNG", b64(png(60000, 60000), "image/png")], ["JPEG", b64(jpeg(30000, 30000), "image/jpeg")], ["WebP", b64(webpX(20000, 20000), "image/webp")]]) {
    r = await up(image);
    T(`a ${name} that claims a huge size is refused`, r.s === 400 && r.j.error === "image_too_large", JSON.stringify(r));
  }
  const ok = [];
  for (let i = 0; i < 3; i++) ok.push((await up(b64(png(1, 1, Buffer.from([0, i * 40, 128, 200])), "image/png"))).s);
  T("ordinary photos are still accepted", ok.every((s) => s === 201), ok.join(","));
  r = await up(b64(png(1, 1), "image/png"));
  T("past the ceiling per ticket, more photos are refused", r.s === 409 && r.j.error === "too_many_photos", JSON.stringify(r));

  // ================================================================ 6. the audit fingerprint, emailed off the server
  const offCfg = node("const W=require('./lib/auditwitness');console.log('@@'+JSON.stringify({n:W.recipients({}).length,s:W.schedule({MAIKI_AUDIT_WITNESS_TO:''})}))");
  T("with no recipients the fingerprint email is off", offCfg.n === 0 && offCfg.s === false, JSON.stringify(offCfg));
  const SMTP = { user: "sender@maiki.test", password: "smtp-" + Math.random().toString(36).slice(2) };
  const box = require("./smtp_standin").smtpServer({}, SMTP); await box.listen(4495);
  const mail = { MAIKI_SMTP_HOST: "127.0.0.1", MAIKI_SMTP_PORT: "4495", MAIKI_SMTP_SECURE: "none", MAIKI_SMTP_USER: SMTP.user, MAIKI_SMTP_PASSWORD: SMTP.password, MAIKI_MAIL_FROM: "no-reply@maiki.test" };
  const off = node("require('./lib/auditwitness').send().then(r=>console.log('@@'+JSON.stringify(r)))", { MAIKI_AUDIT_WITNESS_TO: "owner@maiki.test" });
  T("without a mail server nothing is sent", off.sent === false && /email/.test(off.reason), JSON.stringify(off));
  const w = await nodeAsync("require('./lib/auditwitness').send().then(r=>console.log('@@'+JSON.stringify(r)))", { ...mail, MAIKI_AUDIT_WITNESS_TO: "owner@maiki.test, not an address" });
  const msg = box.messages[box.messages.length - 1];
  const body = msg ? box.text(msg) : "";
  const fp = /Fingerprint:\s+([0-9a-f]{64})/.exec(body), no = /Entry number: (\d+)/.exec(body);
  T("the newest entry's number and fingerprint are emailed to the named mailbox (bad addresses skipped)", w.sent === true && box.messages.length === 1 && /owner@maiki\.test/.test(msg.to.join(",")) && !!fp && Number(no[1]) === w.seq, JSON.stringify(w));
  const head = node("require('./lib/auditchain').head().then(h=>console.log('@@'+JSON.stringify(h)))");
  T("sending it is itself audited", head.seq > w.seq, JSON.stringify(head));
  if (!fp || !no) throw new Error("no fingerprint email arrived; the checks below need it");
  r = await call("GET", `/v1/security/audit-verify?seq=${no[1]}&hash=${fp[1]}`, null, admin);
  T("Verify integrity with the emailed fingerprint: matches, even after newer entries", r.s === 200 && r.j.ok === true && r.j.anchor && r.j.anchor.ok === true && r.j.anchor.seq === Number(no[1]), JSON.stringify(r.j));
  const wrong = fp[1].slice(0, -1) + (fp[1].endsWith("0") ? "1" : "0");
  r = await call("GET", `/v1/security/audit-verify?seq=${no[1]}&hash=${wrong}`, null, admin);
  T("a fingerprint that differs is reported as a rewrite", r.s === 200 && r.j.ok === false && r.j.anchor.ok === false, JSON.stringify(r.j));
  r = await call("GET", `/v1/security/audit-verify?seq=abc&hash=xyz`, null, admin);
  T("a malformed entry number or fingerprint is refused", r.s === 400, JSON.stringify(r));
  await box.close();

  await stop(A);
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup && TD.cleanup("test_hardening2");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
