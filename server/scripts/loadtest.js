// Load test: many staff at once on the volume properties (scripts/seed-volume.js --staff). It signs everyone in at a
// limited rate, holds live-update streams open, then runs mixed reads and writes, with photo uploads, for a while,
// and checks the result against the targets:
//   p95 reads under 300 ms, p95 writes under 800 ms, errors under 0.1 %, every stream still open at the end.
//
//   MAIKI_LOAD_PASSWORD=... node scripts/loadtest.js --base https://staging.example.co.ke
//   node scripts/loadtest.js --base http://localhost:4000 --dev              (local, demo sign-in, no password)
// Options (defaults): --properties 5 --staff 12 (as seeded) --streams 300 --duration 120 (seconds) --rate 40
// (requests a second, all users together) --login-rate 2 (sign-ins a second) --photo-every 10 (seconds)
// --json <file> (the full report). Exit 0 when every target is met, 1 when one is missed, 2 when it could not run.
//
// It only ever writes to the volume properties (vol_*) its accounts belong to. Run it against staging, never against
// a live server. From one machine it needs, on the server: MAIKI_API_RATE and MAIKI_LOGIN_RATE above what it sends
// per minute, MAIKI_LIVE_PER_IP at or above --streams, and its address on MAIKI_NEVER_BLOCK.
const http = require("http");
const https = require("https");
const fs = require("fs");

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i >= 0 ? argv[i + 1] : d; };
const num = (k, d) => Number(opt(k, d));
const BASE = new URL(opt("base", "http://localhost:4000"));
const DEV = argv.includes("--dev");
const PROPS = num("properties", 5), STAFF = num("staff", 12), STREAMS = num("streams", 300), DURATION = num("duration", 120) * 1000;
const RATE = num("rate", 40), LOGIN_RATE = num("login-rate", 2), PHOTO_EVERY = num("photo-every", 10) * 1000;
const TARGET = { readP95: 300, writeP95: 800, errorRate: 0.001, rateShare: 0.9 };
const lib = BASE.protocol === "https:" ? https : http;
const agent = new lib.Agent({ keepAlive: true, maxSockets: 256 });
const streamAgent = new lib.Agent({ keepAlive: false, maxSockets: Infinity });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- measuring
const samples = {}; // op -> { kind, ms: [], errors, conflicts, statuses: {} }
function record(op, kind, ms, status, error) {
  const s = (samples[op] ||= { kind, ms: [], errors: 0, conflicts: 0, statuses: {} });
  s.ms.push(ms);
  s.statuses[status || error || "?"] = (s.statuses[status || error || "?"] || 0) + 1;
  // 409: someone else changed the room first, the normal answer when two people act on one room. Not a failure.
  if (status === 409) s.conflicts++;
  else if (error || !status || status >= 400) s.errors++;
}
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]); };

function request(method, path, { token, body, timeout = 30000 } = {}) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const t0 = performance.now();
    const r = lib.request(new URL(path, BASE), { method, agent, timeout, headers: { "content-type": "application/json", "user-agent": "maiki-loadtest", ...(token ? { authorization: "Bearer " + token } : {}), ...(data ? { "content-length": data.length } : {}) } }, (res) => {
      const ch = []; res.on("data", (c) => ch.push(c));
      res.on("end", () => { let j = null; try { j = JSON.parse(Buffer.concat(ch).toString() || "null"); } catch { /* not JSON */ } resolve({ s: res.statusCode, j, ms: performance.now() - t0 }); });
    });
    r.on("timeout", () => r.destroy(new Error("timeout")));
    r.on("error", (e) => resolve({ s: 0, error: e.message === "timeout" ? "timeout" : e.code || "network", ms: performance.now() - t0 }));
    if (data) r.write(data); r.end();
  });
}
async function timed(op, kind, method, path, o) { const r = await request(method, path, o); record(op, kind, r.ms, r.s, r.error); return r; }

// ---------------------------------------------------------------- the people
const accounts = [];
for (let p = 1; p <= PROPS; p++) for (let i = 1; i <= STAFF; i++) accounts.push({ id: `u_load_${p}_${i}`, pid: `vol_${p}`, role: i % 4 === 0 ? "housekeeping" : "frontdesk" });

async function signIn(a) {
  const body = DEV ? { userId: a.id } : { userId: a.id, password: process.env.MAIKI_LOAD_PASSWORD };
  const r = await timed("sign in", "signin", "POST", "/v1/auth/login", { body });
  if (r.s === 200 && r.j && r.j.token) { a.token = r.j.token; return true; }
  a.fail = r.error || `${r.s} ${(r.j && r.j.error) || ""}`;
  return false;
}

// ---------------------------------------------------------------- live-update streams
const streams = [];
function openStream(a) {
  return new Promise(async (resolve) => {
    const t0 = performance.now();
    const t = await request("POST", "/v1/events/ticket", { token: a.token, body: {} });
    if (t.s !== 200) { record("stream open", "stream", performance.now() - t0, t.s, t.error); return resolve(null); }
    const s = { account: a.id, events: 0, open: false, ended: false };
    const req = lib.get(new URL("/v1/events?t=" + encodeURIComponent(t.j.ticket), BASE), { agent: streamAgent, headers: { accept: "text/event-stream" } }, (res) => {
      record("stream open", "stream", performance.now() - t0, res.statusCode);
      if (res.statusCode !== 200) { res.resume(); return resolve(null); }
      s.open = true; s.res = res;
      res.setEncoding("utf8");
      res.on("data", (c) => { s.events += (c.match(/^event: /gm) || []).length; });
      res.on("end", () => { s.open = false; s.ended = true; });
      res.on("error", () => { s.open = false; s.ended = true; });
      resolve(s);
    });
    req.on("error", (e) => { record("stream open", "stream", performance.now() - t0, 0, e.code || "network"); resolve(null); });
    s.req = req;
  });
}

// ---------------------------------------------------------------- the work
// A tiny but valid JPEG of about 250 KB (a shrunk phone photo): the server checks the bytes, not the picture.
const seg = (m, p) => { const b = Buffer.alloc(4); b[0] = 0xff; b[1] = m; b.writeUInt16BE(p.length + 2, 2); return Buffer.concat([b, p]); };
const JPEG = "data:image/jpeg;base64," + Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")),
  Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]), Buffer.alloc(250000, 0x55), Buffer.from([0xff, 0xd9])]).toString("base64");

const board = {}; // pid -> rooms (refreshed by the board reads)
const tickets = {}; // pid -> ticket ids raised during the run
const pick = (a) => a[Math.floor(Math.random() * a.length)];
async function readBoard(a) {
  const r = await timed("rooms board", "read", "GET", `/v1/properties/${a.pid}/rooms`, { token: a.token });
  if (r.s === 200 && r.j && Array.isArray(r.j.rooms)) board[a.pid] = r.j.rooms;
}
const P = (a) => `/v1/properties/${a.pid}`;
// weight, who, what
const WORK = [
  [22, "any", readBoard],
  [10, "any", (a) => timed("room detail", "read", "GET", `${P(a)}/rooms/${pick(board[a.pid] || [{ number: "101" }]).number}`, { token: a.token })],
  [8, "any", (a) => timed("overview", "read", "GET", `${P(a)}/overview`, { token: a.token })],
  [8, "frontdesk", (a) => timed("tickets", "read", "GET", `${P(a)}/tickets`, { token: a.token })],
  [6, "frontdesk", (a) => timed("front desk", "read", "GET", `${P(a)}/desk`, { token: a.token })],
  [5, "any", (a) => timed("inbox", "read", "GET", "/v1/me/inbox", { token: a.token })],
  [4, "any", (a) => timed("facilities", "read", "GET", `${P(a)}/facilities`, { token: a.token })],
  [6, "housekeeping", async (a) => {
    const r = pick((board[a.pid] || []).filter((x) => x.state === "cleaning")) || null;
    if (!r) return readBoard(a);
    const action = r.cleaningStartedAt ? "mark_clean" : "start_cleaning";
    const res = await timed("clean a room", "write", "POST", `${P(a)}/rooms/${r.number}/action`, { token: a.token, body: { action, revision: r.revision } });
    if (res.s === 200) { r.revision++; if (action === "start_cleaning") r.cleaningStartedAt = new Date().toISOString(); else r.state = "vacant"; }
  }],
  [4, "frontdesk", async (a) => {
    const r = pick((board[a.pid] || []).filter((x) => x.state === "vacant" && !x.arrivalAt)) || null;
    if (!r) return readBoard(a);
    const res = await timed("send a room to cleaning", "write", "POST", `${P(a)}/rooms/${r.number}/action`, { token: a.token, body: { action: "needs_cleaning", revision: r.revision } });
    if (res.s === 200) { r.revision++; r.state = "cleaning"; r.cleaningStartedAt = null; }
  }],
  [3, "frontdesk", async (a) => {
    const room = pick(board[a.pid] || [{ number: "101" }]).number;
    const r = await timed("raise a ticket", "write", "POST", `${P(a)}/tickets`, { token: a.token, body: { title: "Load test: TV remote not working", category: "tv_media", roomNumber: room } });
    if (r.s === 201 && r.j && r.j.ticket) (tickets[a.pid] ||= []).push(r.j.ticket.id);
  }],
  [5, "frontdesk", async (a) => {
    const t = pick(tickets[a.pid] || []); if (!t) return timed("tickets", "read", "GET", `${P(a)}/tickets`, { token: a.token });
    return timed("comment", "write", "POST", `/v1/tickets/${t}/comments`, { token: a.token, body: { body: "Guest says it is still not working.", internal: false } });
  }],
];
function nextJob(a) {
  const mine = WORK.filter(([, who]) => who === "any" || who === a.role);
  let n = Math.random() * mine.reduce((s, [w]) => s + w, 0);
  for (const w of mine) if ((n -= w[0]) <= 0) return w[2];
  return mine[0][2];
}

// ---------------------------------------------------------------- run
async function main() {
  if (!/^https?:$/.test(BASE.protocol)) { console.error("--base must be http(s)://…"); process.exit(2); }
  if (!DEV && (process.env.MAIKI_LOAD_PASSWORD || "").length < 12) { console.error("set MAIKI_LOAD_PASSWORD (the one given to seed-volume --staff), or use --dev on a local demo server"); process.exit(2); }
  const health = await request("GET", "/v1/health");
  if (health.s !== 200) { console.error(`${BASE.href} does not answer /v1/health (${health.s || health.error})`); process.exit(2); }
  console.log(`load test: ${BASE.origin}, ${accounts.length} accounts, ${STREAMS} streams, ${RATE} req/s for ${DURATION / 1000} s`);

  // 1. sign-ins, at a limited rate (each one is a deliberately slow password hash on the server)
  const t1 = Date.now();
  for (const a of accounts) { signIn(a); await sleep(1000 / LOGIN_RATE); }
  while (accounts.some((a) => !a.token && !a.fail) && Date.now() - t1 < 120000) await sleep(100);
  const live = accounts.filter((a) => a.token);
  console.log(`  signed in: ${live.length}/${accounts.length}${live.length < accounts.length ? "  (first refusal: " + (accounts.find((a) => a.fail) || {}).fail + ")" : ""}`);
  if (!live.length) { console.error("nobody could sign in: run seed-volume --staff first, with the same password"); process.exit(2); }
  for (const a of live) { const pid = a.pid; if (!board[pid]) await readBoard(a); }
  if (!live.every((a) => (board[a.pid] || []).length) || live.some((a) => !/^vol_\d+$/.test(a.pid))) { console.error("the accounts must belong to the volume properties (vol_*)"); process.exit(2); }

  // 2. live-update streams, spread over the accounts (up to 5 each, as tabs and phones)
  const want = Math.min(STREAMS, live.length * 5);
  for (let i = 0; i < want; i += 20) {
    const batch = await Promise.all(Array.from({ length: Math.min(20, want - i) }, (_, k) => openStream(live[(i + k) % live.length])));
    streams.push(...batch.filter(Boolean));
  }
  console.log(`  streams open: ${streams.filter((s) => s.open).length}/${want}`);

  // 3. mixed work at the given rate, spread over everyone
  const t3 = Date.now(), pending = new Set();
  let n = 0, lastPhoto = 0;
  while (Date.now() - t3 < DURATION) {
    const a = live[n++ % live.length];
    let job = nextJob(a);
    if (a.role === "frontdesk" && Date.now() - lastPhoto >= PHOTO_EVERY && (tickets[a.pid] || []).length) {
      lastPhoto = Date.now();
      job = (x) => timed("photo upload", "write", "POST", `/v1/tickets/${pick(tickets[x.pid])}/photos`, { token: x.token, body: { image: JPEG, caption: "load test" }, timeout: 60000 });
    }
    const p = Promise.resolve(job(a)).catch(() => {}).finally(() => pending.delete(p));
    pending.add(p);
    if (pending.size > RATE * 10) await Promise.race(pending); // the server has fallen far behind: do not pile up more
    // Pace against the clock: a fixed sleep after each request runs slow, since timers round up (about 16 ms on Windows).
    await sleep(Math.max(0, t3 + (n * 1000) / RATE - Date.now()));
  }
  await Promise.all(pending);
  const elapsed = (Date.now() - t3) / 1000;

  // 4. the streams: still open, and they heard the changes
  await sleep(1500);
  const stillOpen = streams.filter((s) => s.open).length, heard = streams.filter((s) => s.events > 1).length;
  for (const s of streams) { try { s.req.destroy(); } catch { /* closed */ } }

  // ---------------------------------------------------------------- report
  const ops = Object.entries(samples).map(([op, s]) => ({ op, kind: s.kind, count: s.ms.length, p50: pct(s.ms, 50), p95: pct(s.ms, 95), p99: pct(s.ms, 99), max: pct(s.ms, 100), errors: s.errors, conflicts: s.conflicts, statuses: s.statuses }));
  const of = (kind) => ops.filter((o) => o.kind === kind).flatMap((o) => samples[o.op].ms);
  const work = ops.filter((o) => o.kind === "read" || o.kind === "write");
  const total = work.reduce((x, o) => x + o.count, 0), errors = work.reduce((x, o) => x + o.errors, 0);
  const summary = {
    base: BASE.origin, at: new Date().toISOString(), seconds: Math.round(elapsed), accounts: accounts.length, signedIn: live.length,
    requests: total, perSecond: +(total / elapsed).toFixed(1), errors, errorRate: total ? +(errors / total).toFixed(5) : 1,
    reads: { count: of("read").length, p50: pct(of("read"), 50), p95: pct(of("read"), 95), p99: pct(of("read"), 99) },
    writes: { count: of("write").length, p50: pct(of("write"), 50), p95: pct(of("write"), 95), p99: pct(of("write"), 99) },
    signIns: { count: of("signin").length, p95: pct(of("signin"), 95) },
    streams: { wanted: want, opened: streams.length, stillOpen, heardChanges: heard },
  };
  const checks = [
    ["p95 of reads under 300 ms", summary.reads.p95 !== null && summary.reads.p95 < TARGET.readP95, `${summary.reads.p95} ms`],
    ["p95 of writes under 800 ms", summary.writes.p95 !== null && summary.writes.p95 < TARGET.writeP95, `${summary.writes.p95} ms`],
    ["the asked rate was reached", summary.perSecond >= RATE * TARGET.rateShare, `${summary.perSecond} of ${RATE} a second`],
    ["errors under 0.1 %", summary.errorRate < TARGET.errorRate, `${errors} of ${total} (${(summary.errorRate * 100).toFixed(2)} %)`],
    ["everyone signed in", live.length === accounts.length, `${live.length}/${accounts.length}`],
    ["every stream opened and stayed open", streams.length === want && stillOpen === want, `${stillOpen} of ${want} open at the end`],
    ["the streams heard the changes being made", heard >= Math.floor(want * 0.9), `${heard} of ${want}`],
  ];
  console.log("\n  operation                 count    p50    p95    p99    max  errors  409s");
  for (const o of ops.sort((x, y) => x.kind.localeCompare(y.kind) || y.count - x.count))
    console.log(`  ${(o.kind + " · " + o.op).padEnd(24)} ${String(o.count).padStart(6)} ${String(o.p50).padStart(6)} ${String(o.p95).padStart(6)} ${String(o.p99).padStart(6)} ${String(o.max).padStart(6)} ${String(o.errors).padStart(7)} ${String(o.conflicts).padStart(5)}`);
  const bad = ops.filter((o) => o.errors).map((o) => `${o.op}: ` + Object.entries(o.statuses).filter(([k]) => !(Number(k) >= 200 && Number(k) < 300) && k !== "409").map(([k, v]) => `${k}×${v}`).join(", "));
  if (bad.length) console.log("\n  errors by answer: " + bad.join("; "));
  console.log(`\n  ${summary.requests} requests in ${summary.seconds} s (${summary.perSecond}/s); sign-in p95 ${summary.signIns.p95} ms`);
  for (const [name, ok, got] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name}  (${got})`);
  const file = opt("json");
  if (file) fs.writeFileSync(file, JSON.stringify({ summary, targets: TARGET, checks: checks.map(([name, ok, got]) => ({ name, ok, got })), operations: ops }, null, 2));
  console.log("RESULT " + JSON.stringify(summary));
  agent.destroy(); streamAgent.destroy();
  process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
