// Test helper: a throwaway database per suite, on SQLite (default) or on a
// real PostgreSQL server when DB_DRIVER=postgres (see scripts/pg-fresh.sh).
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
const PG = process.env.DB_DRIVER === "postgres";
const temporary=new Map();
const uploads = (name) => path.join(__dirname, "..", `${name}-uploads`);
function fresh(name) {
  fs.rmSync(uploads(name), { recursive: true, force: true });
  if (PG) {
    execFileSync(path.join(__dirname, "..", "scripts", "pg-fresh.sh"), [name], { stdio: "ignore" });
    const base = process.env.PG_TEST_URL || "postgresql://postgres@127.0.0.1:5433";
    return { DB_DRIVER: "postgres", MAIKI_PG_MINI: process.env.MAIKI_PG_MINI || "1", DATABASE_URL: `${base}/${name}`, MAIKI_UPLOADS_DIR: uploads(name) };
  }
  if(!temporary.has(name)) temporary.set(name,fs.mkdtempSync(path.join(require("node:os").tmpdir(),"maiki-test-")));
  const f = path.join(temporary.get(name), "fixture.db");
  for (const x of [f, f + "-journal", f + "-wal", f + "-shm"]) if (fs.existsSync(x)) fs.unlinkSync(x);
  return { SQLITE_PATH: f, MAIKI_UPLOADS_DIR: uploads(name), MAIKI_BACKUP_DIR:"", MAIKI_TEST_FIXTURE:"1",
    MAIKI_VISION_BACKFILL_HOURS: process.env.MAIKI_VISION_BACKFILL_HOURS || "1",
    MAIKI_ENERGY_BACKFILL_HOURS: process.env.MAIKI_ENERGY_BACKFILL_HOURS || "96" };
}
function cleanup(name) {
  try { fs.rmSync(uploads(name), { recursive: true, force: true }); } catch { /* a file still open on Windows */ }
  if (PG) return;
  if(!temporary.has(name))return;
  const f = path.join(temporary.get(name), "fixture.db");
  // Windows can hold the file for a moment after the server stops; fresh() removes any leftover next run.
  for (const x of [f, f + "-journal", f + "-wal", f + "-shm"]) {
    try { if (fs.existsSync(x)) fs.unlinkSync(x); } catch (e) { if (!["EBUSY", "EPERM"].includes(e.code)) throw e; }
  }
}
process.on("exit",()=>{
  for(const [name,dir] of temporary){
    try{cleanup(name);fs.rmdirSync(dir);}catch{/* a server may still be stopping */}
  }
});
module.exports = { fresh, cleanup, PG };
// Wait until the server answers /v1/health (start-up time differs per database).
const http = require("http");
function waitReady(port, timeoutMs = 20000) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const r = http.get({ host: "localhost", port, path: "/v1/health" }, (res) => { res.resume(); resolve(); });
      r.on("error", () => (Date.now() - t0 > timeoutMs ? reject(new Error("server did not start")) : setTimeout(tryOnce, 150)));
    };
    tryOnce();
  });
}
module.exports.waitReady = waitReady;
