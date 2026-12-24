// Both databases must end up with the same shape. Build each from scratch (base schema + every migration)
// and compare: migration pairs, tables, columns, and row-level security on every table that holds a property's rows.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { PGlite } = require("@electric-sql/pglite");
const { uuid_ossp } = require("@electric-sql/pglite/contrib/uuid_ossp");

const DB = path.join(__dirname, "../db");
const MIG = path.join(DB, "migrations");
const IGNORE = new Set(["sqlite_sequence", "schema_migrations"]);
let passed = 0, failed = 0;
const T = (name, ok, detail = "") => { if (ok) passed++; else failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };

async function run() {
  // 1. every migration number has both files
  const files = fs.readdirSync(MIG).filter((f) => f.endsWith(".sql"));
  const by = {};
  for (const f of files) { const m = f.match(/^(\d+_[\w-]+)\.(sqlite|postgres)\.sql$/); assert.ok(m, `unexpected file name ${f}`); (by[m[1]] ||= new Set()).add(m[2]); }
  const single = Object.entries(by).filter(([, s]) => s.size !== 2).map(([v]) => v);
  T("every migration has a SQLite and a PostgreSQL file", !single.length, single.join(", "));
  const numbers = Object.keys(by).map((v) => v.slice(0, 3));
  const dup = numbers.filter((n, i) => numbers.indexOf(n) !== i);
  T("no two migrations share a number", !dup.length, dup.join(", "));

  // 2. SQLite from scratch
  const lite = new DatabaseSync(":memory:");
  lite.function("maiki_can", { deterministic: false, directOnly: false }, (_p) => 1); // the tenant check triggers call it (connection.js)
  lite.exec(fs.readFileSync(path.join(DB, "schema.sqlite.sql"), "utf8"));
  for (const f of files.filter((f) => f.endsWith(".sqlite.sql")).sort()) lite.exec(fs.readFileSync(path.join(MIG, f), "utf8"));
  const liteShape = {};
  for (const { name } of lite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
    if (IGNORE.has(name)) continue;
    liteShape[name] = new Set(lite.prepare(`PRAGMA table_info("${name}")`).all().map((c) => c.name));
  }

  // 3. PostgreSQL from scratch
  const pg = new PGlite({ extensions: { uuid_ossp } });
  try {
    await pg.exec(fs.readFileSync(path.join(DB, "schema.postgres.sql"), "utf8"));
    await pg.exec("SET maiki.scope='*'");
    for (const f of files.filter((f) => f.endsWith(".postgres.sql")).sort()) await pg.transaction((tx) => tx.exec(fs.readFileSync(path.join(MIG, f), "utf8")));
    const cols = (await pg.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'")).rows;
    const pgShape = {};
    for (const { table_name: t, column_name: c } of cols) if (!IGNORE.has(t)) (pgShape[t] ||= new Set()).add(c);
    // Views appear in information_schema.columns too; keep base tables only.
    const tables = new Set((await pg.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'")).rows.map((r) => r.table_name));
    for (const t of Object.keys(pgShape)) if (!tables.has(t)) delete pgShape[t];

    const onlyLite = Object.keys(liteShape).filter((t) => !pgShape[t]).sort();
    const onlyPg = Object.keys(pgShape).filter((t) => !liteShape[t]).sort();
    T("the same tables on both", !onlyLite.length && !onlyPg.length, JSON.stringify({ onlySqlite: onlyLite, onlyPostgres: onlyPg }));
    const drift = [];
    for (const t of Object.keys(liteShape)) {
      if (!pgShape[t]) continue;
      const a = [...liteShape[t]].filter((c) => !pgShape[t].has(c)), b = [...pgShape[t]].filter((c) => !liteShape[t].has(c));
      if (a.length || b.length) drift.push(`${t}: sqlite+${a.join("+") || "-"} postgres+${b.join("+") || "-"}`);
    }
    T("the same columns in every table", !drift.length, drift.join(" | "));

    // 4. every table with a property_id column is protected by row-level security (properties itself by its id)
    const rls = new Map((await pg.query("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace")).rows.map((r) => [r.relname, r]));
    // The one deliberate exception: sign-in reads an account before any property scope exists, so users can't sit behind
    // the scope. Account changes are checked in the routes (routes/auth.js, routes/users.js). A new table never joins this list.
    const EXEMPT = new Set(["users"]);
    T("only the users table is exempt, and it really has no row-level security", !rls.get("users")?.relrowsecurity);
    const scoped = Object.keys(pgShape).filter((t) => pgShape[t].has("property_id") && !EXEMPT.has(t));
    const open = scoped.filter((t) => !rls.get(t)?.relrowsecurity);
    T(`row-level security is on for all ${scoped.length} tables holding a property's rows`, !open.length, open.join(", "));
    const policies = new Set((await pg.query("SELECT DISTINCT tablename FROM pg_policies WHERE schemaname = 'public'")).rows.map((r) => r.tablename));
    const noPolicy = scoped.filter((t) => rls.get(t)?.relrowsecurity && !policies.has(t));
    T("each of them has a policy (security on without a policy would hide everything)", !noPolicy.length, noPolicy.join(", "));
  } finally { await pg.close(); }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
run().catch((e) => { console.error(e); process.exitCode = 1; });
