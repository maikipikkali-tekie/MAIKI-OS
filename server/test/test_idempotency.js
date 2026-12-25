// Idempotency-Key on the routes the technician outbox uses: a repeat of an action whose reply was lost gets the first
// answer back and is not done twice; keys are per account; a key reused for another request is refused; failures are
// not kept; a revoked sign-in is not answered from the store.
// Usage: node --no-warnings test/test_idempotency.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4474;
const FIX = TD.fresh("test_idempotency");
const ENV = { ...process.env, ...FIX, PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token, key) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...(key ? { "idempotency-key": key } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { const raw = Buffer.concat(ch).toString(); let j = {}; try { j = JSON.parse(raw || "{}"); } catch {} resolve({ s: res.statusCode, j, raw, replayed: res.headers["idempotent-replayed"] === "true" }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const K = "/v1/properties/prop_kilimani";
const newKey = (s) => ("k-" + s + "-" + Math.random().toString(36).slice(2) + "0000000000000000").slice(0, 40);
const inHours = (h) => new Date(Date.now() + h * 3600000).toISOString();
let srv, r;
// Write rows straight into this suite's database (SQLite file or PostgreSQL), bypassing the API.
async function direct(stmts) {
  if (!TD.PG) {
    const { DatabaseSync } = require("node:sqlite");
    const lite = new DatabaseSync(FIX.SQLITE_PATH);
    for (const [q, p] of stmts) lite.prepare(q).run(...p);
    lite.close();
    return;
  }
  const { Client } = require("pg");
  const c = new Client({ connectionString: FIX.DATABASE_URL });
  await c.connect();
  try { for (const [q, p] of stmts) { let n = 0; await c.query(q.replace(/\?/g, () => "$" + ++n), p); } } finally { await c.end(); }
}

(async () => {
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const mgr = await tok("u_manager"), front = await tok("u_frontdesk"), sup = await tok("u_admin");
  const t = (await call("POST", `${K}/tickets`, { title: "Idempotency: no water in 204", category: "other", roomNumber: "204", priority: "P3" }, front)).j.ticket;
  const comments = async () => (await call("GET", `/v1/tickets/${t.id}`, null, mgr)).j.timeline.filter((e) => e.type === "comment" && !(e.meta && e.meta.attachmentId)).length;

  // ---- a comment sent twice with one key is added once
  const k1 = newKey("c");
  const first = await call("POST", `/v1/tickets/${t.id}/comments`, { body: "On my way.", internal: false }, mgr, k1);
  const again = await call("POST", `/v1/tickets/${t.id}/comments`, { body: "On my way.", internal: false }, mgr, k1);
  T("the first comment is accepted", first.s === 201 || first.s === 200, `${first.s} ${first.raw.slice(0, 120)}`);
  T("the repeat gets the same answer, marked as a replay", again.s === first.s && again.raw === first.raw && again.replayed && !first.replayed);
  T("...and the comment is there once", (await comments()) === 1);
  T("without a key, sending twice adds twice (unchanged behaviour)", (await call("POST", `/v1/tickets/${t.id}/comments`, { body: "Second.", internal: false }, mgr)).s < 300
    && (await call("POST", `/v1/tickets/${t.id}/comments`, { body: "Second.", internal: false }, mgr)).s < 300 && (await comments()) === 3);

  // ---- misuse
  r = await call("POST", `/v1/tickets/${t.id}/comments`, { body: "Something else", internal: false }, mgr, k1);
  T("the same key with a different body is refused (422)", r.s === 422 && r.j.error === "idempotency_key_reused" && (await comments()) === 3);
  r = await call("POST", `/v1/tickets/${t.id}/status`, { status: "in_progress" }, mgr, k1);
  T("...and with a different action too", r.s === 422);
  T("a malformed key is refused (400)", (await call("POST", `/v1/tickets/${t.id}/comments`, { body: "x", internal: false }, mgr, "short")).s === 400);
  r = await call("POST", `/v1/tickets/${t.id}/comments`, { body: "On my way.", internal: false }, front, k1);
  T("another account's identical key is its own: it runs", r.s < 300 && !r.replayed && (await comments()) === 4);

  // ---- a status change: a real repeat would be refused, a replay is not
  const k2 = newKey("s");
  const s1 = await call("POST", `/v1/tickets/${t.id}/status`, { status: "in_progress" }, sup, k2);
  const s2 = await call("POST", `/v1/tickets/${t.id}/status`, { status: "in_progress" }, sup, k2);
  T("a status change replays its first answer", s1.s === 200 && s2.s === 200 && s2.replayed && s2.raw === s1.raw, `${s1.s}/${s2.s} ${s2.raw.slice(0, 100)}`);
  T("...while the same change without the key is refused", (await call("POST", `/v1/tickets/${t.id}/status`, { status: "in_progress" }, sup)).s === 409);
  T("...and the history shows one change", (await call("GET", `/v1/tickets/${t.id}`, null, mgr)).j.timeline.filter((e) => e.type === "status_change" && /in_progress/.test(JSON.stringify(e))).length === 1);

  // ---- a photo sent twice is stored once
  const seg = (m, p) => { const b = Buffer.alloc(4); b[0] = 0xff; b[1] = m; b.writeUInt16BE(p.length + 2, 2); return Buffer.concat([b, p]); };
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")), Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]), Buffer.alloc(300, 0x55), Buffer.from([0xff, 0xd9])]);
  const img = { image: `data:image/jpeg;base64,${jpeg.toString("base64")}`, caption: "meter" };
  const k3 = newKey("p");
  const p1 = await call("POST", `/v1/tickets/${t.id}/photos`, img, mgr, k3);
  const p2 = await call("POST", `/v1/tickets/${t.id}/photos`, img, mgr, k3);
  const photos = (await call("GET", `/v1/tickets/${t.id}`, null, mgr)).j.timeline.filter((e) => JSON.stringify(e.meta || {}).includes(p1.j.attachmentId || "none"));
  T("a photo sent twice is stored once, with the same attachment ID in both answers", p1.s === 201 && p2.replayed && p1.j.attachmentId === p2.j.attachmentId && photos.length === 1, `${p1.s} ${photos.length}`);

  // ---- a room action: booking twice for real is refused, a replay is not
  const k4 = newKey("r"), booking = { action: "book", arrivalAt: inHours(20) };
  const b1 = await call("POST", `${K}/rooms/109/action`, booking, front, k4);
  const b2 = await call("POST", `${K}/rooms/109/action`, booking, front, k4);
  T("a room booking replays its answer", b1.s === 200 && b2.s === 200 && b2.replayed, `${b1.s} ${b2.s}`);
  T("...while a second booking without the key is refused as already booked", (await call("POST", `${K}/rooms/109/action`, booking, front)).s === 409);

  // ---- failures are not kept: fix the request and the same key runs
  const k5 = newKey("f");
  r = await call("POST", `/v1/tickets/${t.id}/progress`, { step: "teleported" }, mgr, k5);
  T("a refused request answers its error", r.s >= 400 && r.s < 500);
  r = await call("POST", `/v1/tickets/${t.id}/comments`, { body: "", internal: false }, mgr, k5);
  T("...and its key is not kept (a different request with it is not 422)", r.s !== 422, String(r.s));

  // ---- the first copy still running (rows written straight into the test database, on either driver)
  {
    const hash = require("crypto").createHash("sha256").update(`POST /v1/tickets/${t.id}/comments\n${JSON.stringify({ body: "slow", internal: false })}`).digest("hex");
    const k6 = newKey("busy"), k7 = newKey("stuck");
    await direct([
      ["INSERT INTO idempotency_keys (user_id, idem_key, request_hash, created_at) VALUES ('u_manager', ?, ?, ?)", [k6, hash, new Date().toISOString()]],
      ["INSERT INTO idempotency_keys (user_id, idem_key, request_hash, created_at) VALUES ('u_manager', ?, ?, ?)", [k7, hash, new Date(Date.now() - 5 * 60000).toISOString()]],
      ["INSERT INTO idempotency_keys (user_id, idem_key, request_hash, status, response, created_at) VALUES ('u_manager', 'old-key-0000000000000', 'x', 200, '{}', ?)", [new Date(Date.now() - 25 * 3600000).toISOString()]],
    ]);
    r = await call("POST", `/v1/tickets/${t.id}/comments`, { body: "slow", internal: false }, mgr, k6);
    T("while the first copy is running, a repeat waits (409 idempotency_in_progress)", r.s === 409 && r.j.error === "idempotency_in_progress", r.raw);
    r = await call("POST", `/v1/tickets/${t.id}/comments`, { body: "slow", internal: false }, mgr, k7);
    T("a first copy that never finished (server stopped) is run again after a while", r.s < 300 && !r.replayed, r.raw.slice(0, 100));
  }

  // ---- a revoked sign-in is not answered from the store
  const old = mgr;
  await call("POST", "/v1/auth/signout-all", {}, old);
  r = await call("POST", `/v1/tickets/${t.id}/comments`, { body: "On my way.", internal: false }, old, k1);
  T("after sign-out everywhere, a repeat is refused (401), not replayed", r.s === 401 && !r.replayed, `${r.s} ${r.raw.slice(0, 80)}`);
  srv.kill("SIGKILL");

  // ---- keys are forgotten after 24 hours (the prune the hourly timer runs, against this suite's own database)
  {
    for (const [k, v] of Object.entries(FIX)) process.env[k] = v;
    const db = require("../db/connection");
    await require("../lib/idempotency").prune();
    const left = await db.all("SELECT idem_key FROM idempotency_keys");
    T("pruning removes keys older than 24 hours and keeps the rest", !left.some((x) => x.idem_key === "old-key-0000000000000") && left.some((x) => x.idem_key === k1));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_idempotency");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
