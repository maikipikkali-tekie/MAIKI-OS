// Tiny migration runner. Each migration is a numbered file per driver;
// applied ones are recorded in schema_migrations so a restart never
// re-runs them. 001 is the base schema (applied by connection.js on a
// brand-new SQLite file, or by psql on Postgres), recorded here so the
// history is complete.
const fs = require("fs");
const path = require("path");
const db = require("./connection");

const DIR = path.join(__dirname, "migrations");

async function run() {
  await db.run(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       version     TEXT PRIMARY KEY,
       applied_at  TEXT NOT NULL DEFAULT (datetime('now'))
     )`.replace("TEXT NOT NULL DEFAULT (datetime('now'))", db.driver === "sqlite" ? "TEXT NOT NULL DEFAULT (datetime('now'))" : "TIMESTAMPTZ NOT NULL DEFAULT now()")
  );

  await db.run(
    db.driver === "sqlite"
      ? "INSERT OR IGNORE INTO schema_migrations (version) VALUES ('001_init')"
      : "INSERT INTO schema_migrations (version) VALUES ('001_init') ON CONFLICT DO NOTHING"
  );

  const suffix = `.${db.driver}.sql`;
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith(suffix)).sort();
  const applied = [];

  for (const file of files) {
    const version = file.slice(0, -suffix.length);
    const done = await db.get("SELECT version FROM schema_migrations WHERE version = ?", [version]);
    if (done) continue;

    const sql = fs.readFileSync(path.join(DIR, file), "utf8");
    // One migration = one transaction: it fully applies or not at all.
    if (db.driver === "sqlite") {
      await db.exec("BEGIN");
      try {
        await db.exec(sql);
        await db.run("INSERT INTO schema_migrations (version) VALUES (?)", [version]);
        await db.exec("COMMIT");
        applied.push(version);
      } catch (err) {
        await db.exec("ROLLBACK");
        throw new Error(`migration ${version} failed and was rolled back: ${err.message}`);
      }
    } else {
      // Postgres: a multi-statement simple query runs as ONE implicit
      // transaction, so the schema change and the history row commit
      // together. (Separate BEGIN/COMMIT calls through a pool could land
      // on different connections and silently not be atomic.) SET LOCAL lifts the
      // query time limit (PG_STATEMENT_TIMEOUT_MS) for this migration only.
      try {
        await db.exec(`SET LOCAL statement_timeout = 0;\n${sql}\nINSERT INTO schema_migrations (version) VALUES ('${version}');`);
        applied.push(version);
      } catch (err) {
        throw new Error(`migration ${version} failed and was rolled back: ${err.message}`);
      }
    }
  }
  if (applied.length) console.log(`[db] migrations applied: ${applied.join(", ")}`);
  return applied;
}

module.exports = { run };
