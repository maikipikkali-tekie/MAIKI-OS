// Which queries do the busy pages run, how long do they take, and does each one use an index?
//
//   SQLITE_PATH=db/volume.db node scripts/explain.js
//   DB_DRIVER=postgres DATABASE_URL=... node scripts/explain.js       (staging)
//
// Fill the database first with scripts/seed-volume.js. The script starts its own copy of the app on that database (a
// spare port, demo sign-in on, never with NODE_ENV=production), opens each busy page as the platform admin for the
// property vol_1, and records every statement the pages run. It then prints, slowest first, each distinct statement with
// its time and query plan, and marks those that read a whole large table (a full scan) where an index would serve.
// Exit code 1 when a page fails or a full scan of a large table takes 10 ms or more, so a release check can use it.
const path = require("node:path"), fs = require("node:fs"), os = require("node:os");

// ---- inside the app's process: record each statement (loaded with --require by the parent below)
if (process.env.MAIKI_EXPLAIN_CAPTURE) {
  const db = require(path.join(__dirname, "..", "db", "connection"));
  const out = fs.openSync(process.env.MAIKI_EXPLAIN_CAPTURE, "a");
  for (const method of ["all", "get"]) {
    const query = db[method];
    db[method] = async (sql, params = []) => {
      const at = performance.now();
      try { return await query(sql, params); }
      finally { fs.writeSync(out, JSON.stringify({ sql, params, ms: performance.now() - at }) + "\n"); }
    };
  }
  return;
}

if (process.env.NODE_ENV === "production") { console.error("explain: refused, NODE_ENV=production"); process.exit(1); }
const PG = process.env.DB_DRIVER === "postgres";
if (!PG && !process.env.SQLITE_PATH) { console.error("explain: set SQLITE_PATH, or DB_DRIVER=postgres and DATABASE_URL"); process.exit(1); }
const PROPERTY = process.argv[2] || "vol_1", PORT = 4797, BIG = 5000, SLOW_MS = 10;
const PAGES = ["overview", "rooms", "rooms/101", "residents", "desk", "tickets", "finance", "transactions", "energy", "energy/history?hours=168",
  "energy/days?days=30", "guest-requests", "maintenance", "checklist"].map((p) => `/v1/properties/${PROPERTY}/${p}`)
  .concat([`/v1/reports?days=30&propertyId=${PROPERTY}`, "/v1/support/queue", "/v1/admin/tickets", "/v1/properties", "/v1/energy/portfolio", "/v1/me/inbox"]);

async function main() {
  const capture = path.join(os.tmpdir(), `maiki-explain-${process.pid}.jsonl`);
  const { spawn } = require("node:child_process");
  const child = spawn(process.execPath, ["--no-warnings", "--require", __filename, "server.js"], {
    cwd: path.join(__dirname, ".."), stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, PORT: String(PORT), NODE_ENV: "development", MAIKI_DEV_LOGIN: "1", MAIKI_MFA_ROLES: "none", MAIKI_API_RATE: "100000",
      MAIKI_PUSH: "off", MAIKI_BACKUP_DIR: "", MAIKI_ROOM_SITES: "{}", MAIKI_NOVA_SITES: "{}", MAIKI_EXPLAIN_CAPTURE: capture } });
  const base = `http://127.0.0.1:${PORT}`;
  const pages = [];
  try {
    await require("../lib/testdb").waitReady(PORT, 120000);
    fs.writeFileSync(capture, ""); // forget start-up queries: only the pages count
    const login = await fetch(base + "/v1/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: "u_admin" }) });
    const { token } = await login.json();
    if (!token) throw new Error(`demo sign-in failed (${login.status})`);
    for (const p of PAGES) {
      const at = performance.now();
      const r = await fetch(base + p, { headers: { authorization: "Bearer " + token }, signal: AbortSignal.timeout(60000) });
      await r.arrayBuffer();
      pages.push({ page: p, status: r.status, ms: Math.round(performance.now() - at) });
    }
  } finally { child.kill(); }

  // Group the statements by text; keep the slowest call's parameters for its plan.
  const groups = new Map();
  for (const line of fs.readFileSync(capture, "utf8").split("\n").filter(Boolean)) {
    const q = JSON.parse(line); if (!/^\s*(SELECT|WITH)\b/i.test(q.sql)) continue;
    const g = groups.get(q.sql) || { sql: q.sql, calls: 0, total: 0, max: 0, params: q.params };
    g.calls++; g.total += q.ms; if (q.ms >= g.max) { g.max = q.ms; g.params = q.params; }
    groups.set(q.sql, g);
  }
  fs.rmSync(capture, { force: true });

  const db = require("../db/connection");
  const sizes = {};
  const size = async (t) => sizes[t] ??= Number((await db.get(`SELECT COUNT(*) AS c FROM ${t}`).catch(() => ({ c: 0 }))).c);
  const scans = [];
  const list = [...groups.values()].sort((a, b) => b.total - a.total);
  for (const g of list) {
    let plan;
    if (PG) plan = (await db.all(`EXPLAIN ${g.sql}`, g.params)).map((r) => r["QUERY PLAN"]);
    else plan = db.raw.prepare(`EXPLAIN QUERY PLAN ${g.sql}`).all(...g.params).map((r) => r.detail);
    g.plan = plan;
    // A full read of a table: SQLite "SCAN t" (not "USING INDEX"), PostgreSQL "Seq Scan on t".
    for (const line of plan) {
      const m = PG ? /Seq Scan on (\w+)/.exec(line) : /^SCAN (\w+)(?! USING (?:COVERING )?INDEX)(?!.*USING (?:COVERING )?INDEX)/.exec(line);
      if (!m) continue;
      const table = PG ? m[1] : await realTable(g.sql, m[1]);
      const rows = await size(table);
      if (rows >= BIG) scans.push({ table, rows, ms: g.max, sql: g.sql.replace(/\s+/g, " ").slice(0, 160) });
    }
  }

  console.log(`\nPages (as u_admin, property ${PROPERTY}, ${PG ? "PostgreSQL" : "SQLite"}):`);
  for (const p of pages) console.log(`  ${String(p.ms).padStart(6)} ms  ${p.status}  ${p.page}`);
  console.log(`\nStatements, most total time first (${list.length} distinct):`);
  for (const g of list.slice(0, Number(process.env.EXPLAIN_TOP || 25))) {
    console.log(`\n  ${g.total.toFixed(1)} ms total, ${g.calls} call(s), slowest ${g.max.toFixed(1)} ms`);
    console.log("  " + g.sql.replace(/\s+/g, " ").slice(0, 300));
    for (const line of g.plan) console.log("      " + line);
  }
  const unique = [...new Map(scans.map((s) => [s.table + s.sql, s])).values()];
  // A full scan that is still quick is listed to watch as data grows; one that is already slow fails the check.
  const slow = unique.filter((s) => s.ms >= SLOW_MS);
  console.log(`\nFull scans of tables with ${BIG}+ rows: ${slow.length} slow (${SLOW_MS}+ ms), ${unique.length - slow.length} to watch`);
  for (const s of unique) console.log(`  ${s.ms >= SLOW_MS ? "SLOW " : "watch"} ${s.ms.toFixed(1)} ms  ${s.table} (${s.rows} rows): ${s.sql}`);
  const bad = pages.filter((p) => p.status !== 200);
  if (bad.length) console.log("Pages that did not answer 200: " + bad.map((p) => `${p.page} ${p.status}`).join(", "));
  process.exit(slow.length || bad.length ? 1 : 0);
}

// SQLite plans name the alias ("SCAN s"); find the table it stands for in the statement.
async function realTable(sql, name) {
  const m = new RegExp(`\\b(?:FROM|JOIN)\\s+(\\w+)\\s+(?:AS\\s+)?${name}\\b`, "i").exec(sql);
  return m ? m[1] : name;
}
main().catch((e) => { console.error("explain:", e.message); process.exit(1); });
