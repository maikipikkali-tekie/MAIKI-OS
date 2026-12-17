// Starts the API server in local demo mode and adds sample tickets on the first run.
// Usually started for you by `npm run dev` at the repository root (with the Vite client).
//   node scripts/dev.js [--reset]
// Reads settings from server/.env if present (copy .env.example). Demo mode only: never for a real property.
const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Maiki OS needs Node.js 22.13 or newer (you have ${process.versions.node}). Install the LTS from https://nodejs.org and try again.`);
  process.exit(1);
}

// 1. settings: .env file, then safe local defaults
const env = { ...process.env };
const envFile = path.join(ROOT, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith("#") && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const defaults = {
  PORT: "4000",
  SQLITE_PATH: path.join(ROOT, "db", "dev.db"),
  MAIKI_DEV_LOGIN: "1",
  MAIKI_SEED_PASSWORD: "Maiki-Local-2026!",
  MAIKI_SESSION_SECRET: "local-dev-only-session-secret-change-me",
  MAIKI_DEV_KEY_FILE: path.join(ROOT, ".maiki-dev-key"),
  MAIKI_LOGIN_RATE: "200",
};
for (const [k, v] of Object.entries(defaults)) if (!env[k]) env[k] = v;
if (env.SQLITE_PATH) env.SQLITE_PATH = path.resolve(ROOT, env.SQLITE_PATH);
const PORT = env.PORT;
const APP = (env.MAIKI_APP_URL || `http://localhost:${PORT}`).replace(/\/$/, ""); // where the web apps are opened

// 2. optional reset
const dbFile = env.SQLITE_PATH;
if (process.argv.includes("--reset")) {
  for (const f of [dbFile, dbFile + "-wal", dbFile + "-shm"]) try { fs.unlinkSync(f); } catch {}
  console.log("Local demo database wiped.");
}
const fresh = !fs.existsSync(dbFile);

// 3. start the server
const server = spawn(process.execPath, ["--no-warnings", "server.js"], { cwd: ROOT, env, stdio: "inherit" });
const stop = () => { try { server.kill(); } catch {} process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
server.on("exit", (code) => process.exit(code || 0));

const up = () => new Promise((resolve) => {
  const r = http.get({ host: "127.0.0.1", port: PORT, path: "/" }, (res) => { res.resume(); resolve(true); });
  r.on("error", () => resolve(false));
});

(async () => {
  for (let i = 0; i < 60 && !(await up()); i++) await new Promise((r) => setTimeout(r, 250));
  let guestCode = "";
  if (fresh) {
    console.log("\nFirst run: adding sample tickets…");
    const out = await new Promise((resolve) => {
      let buf = "";
      const s = spawn(process.execPath, ["--no-warnings", "scripts/seed-demo.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "inherit"] });
      s.stdout.on("data", (c) => (buf += c)); s.on("exit", () => resolve(buf));
    });
    try { guestCode = JSON.parse(out.trim().split("\n").pop()).guestCode; fs.writeFileSync(path.join(ROOT, "db", "dev-guest-code.txt"), guestCode + "\n"); } catch {}
  } else {
    try { guestCode = fs.readFileSync(path.join(ROOT, "db", "dev-guest-code.txt"), "utf8").trim(); } catch {}
  }
  const line = "─".repeat(64);
  console.log(`\n${line}\n  Maiki OS is running (local demo mode)\n${line}`);
  console.log(`  Staff portal     ${APP}/            click a name to sign in`);
  console.log(`  Technician app   ${APP}/tech        try "Joel (Technician)"`);
  console.log(`  Guest page       ${APP}/guest?r=204  room code: ${guestCode || "issue one from Rooms > 204"}`);
  console.log(`\n  Real sign-in (password + forced change + authenticator app) also works:`);
  console.log(`  user ID e.g. u_frontdesk, password ${env.MAIKI_SEED_PASSWORD}`);
  console.log(`\n  Stop: Ctrl+C    Start over: npm run dev:reset\n${line}\n`);
})();
