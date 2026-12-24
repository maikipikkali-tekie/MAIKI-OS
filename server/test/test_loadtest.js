// The load-test tooling itself: seed-volume --staff makes sign-in-able accounts on the volume properties only, and a
// short scripts/loadtest.js run signs them in with their password, holds live streams, reads and writes (photos too)
// and reports correctly. The speed targets are for staging; here only that the run and its report are right.
// Usage: node --no-warnings test/test_loadtest.js
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4478, BASE = `http://localhost:${PORT}`;
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x && !c ? "  " + x : ""}`); };
const PW = "Load-Test-Pass-" + Math.random().toString(36).slice(2);
const FIX = TD.fresh("test_loadtest");
const ENV = { ...process.env, ...FIX, PORT: String(PORT), MAIKI_SEED: "demo", MAIKI_API_RATE: "1000000", MAIKI_LOGIN_RATE: "100000", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_PUSH: "off", MAIKI_DEV_LOGIN: "0" };
const start = async () => { const s = spawn(process.execPath, ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: "ignore" }); await TD.waitReady(PORT, 60000); return s; };
const run = (args, env = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, ["scripts/loadtest.js", "--base", BASE, ...args], { env: { ...process.env, ...env }, cwd: ROOT });
  let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d));
  c.on("close", (code) => resolve({ code, out, result: (() => { const m = /^RESULT (.+)$/m.exec(out); try { return m ? JSON.parse(m[1]) : null; } catch { return null; } })() }));
});

// The journal settings of a file database, read through db/connection itself (synchronous: 2 = FULL, 1 = NORMAL).
const journal = (env) => {
  const x = spawnSync(process.execPath, ["--no-warnings", "-e", "const db=require('./db/connection');(async()=>{console.log('J '+JSON.stringify([(await db.get('PRAGMA journal_mode')).journal_mode,(await db.get('PRAGMA synchronous')).synchronous]));process.exit(0)})()"],
    { env: { ...process.env, DB_DRIVER: "sqlite", MAIKI_BACKUP_DIR: "", ...env }, cwd: ROOT, encoding: "utf8" });
  const m = /^J (.+)$/m.exec(x.stdout); return m ? JSON.parse(m[1]) : x.stdout + x.stderr;
};

(async () => {
  const fs = require("fs"), os = require("os");
  const plain = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "maiki-journal-")), "maiki.db");
  let j = journal({ SQLITE_PATH: plain, MAIKI_TEST_FIXTURE: "" });
  T("a file database writes ahead (WAL) with full sync, so a commit survives a power cut", JSON.stringify(j) === '["wal",2]', JSON.stringify(j));
  fs.rmSync(path.dirname(plain), { recursive: true, force: true });
  j = journal({ SQLITE_PATH: FIX.SQLITE_PATH, MAIKI_TEST_FIXTURE: "1" });
  T("a throwaway test fixture writes ahead with normal sync", JSON.stringify(j) === '["wal",1]', JSON.stringify(j));
  TD.fresh("test_loadtest"); // start the suite on an empty fixture again
  let srv = await start(); // makes the demo property the volume data is copied from
  srv.kill("SIGKILL"); await new Promise((r) => setTimeout(r, 800));
  let x = spawnSync(process.execPath, ["--no-warnings", "scripts/seed-volume.js", "--properties", "1", "--units", "30", "--months", "1", "--staff", "4"], { env: { ...ENV, MAIKI_LOAD_PASSWORD: "short" }, encoding: "utf8" });
  T("seed-volume --staff refuses a short load-test password", x.status === 1 && /MAIKI_LOAD_PASSWORD/.test(x.stderr), x.stderr);
  x = spawnSync(process.execPath, ["--no-warnings", "scripts/seed-volume.js", "--properties", "1", "--units", "30", "--months", "1", "--staff", "4"], { env: { ...ENV, MAIKI_LOAD_PASSWORD: PW }, encoding: "utf8" });
  T("seed-volume adds the volume property and 4 load-test accounts", x.status === 0 && /4 added/.test(x.stdout), x.stdout + x.stderr);
  x = spawnSync(process.execPath, ["--no-warnings", "scripts/seed-volume.js", "--properties", "1", "--staff", "4", "--staff-only"], { env: { ...ENV, MAIKI_LOAD_PASSWORD: PW }, encoding: "utf8" });
  T("--staff-only again adds nobody twice", x.status === 0 && /0 added/.test(x.stdout), x.stdout + x.stderr);
  x = spawnSync(process.execPath, ["--no-warnings", "scripts/seed-volume.js"], { env: { ...ENV, NODE_ENV: "production" }, encoding: "utf8" });
  T("seed-volume refuses a production server", x.status === 1 && /production/.test(x.stderr));

  srv = await start();
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  let r = await run(["--properties", "1", "--staff", "4"]);
  T("the load test will not run without the accounts' password", r.code === 2 && /MAIKI_LOAD_PASSWORD/.test(r.out));
  r = await run(["--properties", "1", "--staff", "4", "--streams", "12", "--duration", "8", "--rate", "15", "--login-rate", "4", "--photo-every", "2"], { MAIKI_LOAD_PASSWORD: PW });
  const s = r.result || {};
  T("a short run finishes with a report", !!r.result && [0, 1].includes(r.code), r.out.slice(-600));
  T("every account signed in with its password", s.signedIn === 4 && s.signIns && s.signIns.count === 4, JSON.stringify(s.signIns));
  T("reads and writes were made, with no errors", s.reads && s.reads.count > 40 && s.writes && s.writes.count > 3 && s.errors === 0, `${s.reads && s.reads.count} reads, ${s.writes && s.writes.count} writes, ${s.errors} errors`);
  T("photos were uploaded", /write · photo upload\s+\d+/.test(r.out) && !/photo upload\s+\d+\s+\S+\s+\S+\s+\S+\s+\S+\s+[1-9]/.test(r.out), r.out.split("\n").filter((l) => /photo/.test(l)).join(" | "));
  T("12 live streams opened, stayed open and heard the changes", s.streams && s.streams.opened === 12 && s.streams.stillOpen === 12 && s.streams.heardChanges >= 10, JSON.stringify(s.streams));
  T("the report gives p50, p95 and p99 for reads and writes", ["p50", "p95", "p99"].every((k) => Number.isFinite(s.reads[k]) && Number.isFinite(s.writes[k])));
  T("it prints a PASS/FAIL line per target", (r.out.match(/^(PASS|FAIL) {2}/gm) || []).length === 7);
  srv.kill("SIGKILL");
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_loadtest");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
