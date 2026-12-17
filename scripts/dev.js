// One command for local development, on any OS:
//   npm run dev          API server (port 4000, demo mode + sample data) and the Vite client (port 5173)
//   npm run dev:reset    same, after wiping the local demo database
// Open http://localhost:5173. Vite reloads the page when you edit client files; restart this after editing server files.
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");

const ROOT = path.join(__dirname, "..");
if (!fs.existsSync(path.join(ROOT, "node_modules", "vite"))) {
  console.error("Dependencies are not installed yet. Run `npm install` in this folder first.");
  process.exit(1);
}
const CLIENT_PORT = process.env.CLIENT_PORT || "5173";
const env = { ...process.env, MAIKI_APP_URL: `http://localhost:${CLIENT_PORT}`, FORCE_COLOR: "1" };
const kids = [];
const run = (name, cmd, args, cwd) => {
  const p = spawn(cmd, args, { cwd, env, stdio: "inherit", shell: process.platform === "win32" });
  p.on("exit", (code) => { console.log(`[${name}] stopped${code ? ` (exit ${code})` : ""}`); stopAll(code || 0); });
  kids.push(p);
};
let stopping = false;
const stopAll = (code) => { if (stopping) return; stopping = true; for (const k of kids) try { k.kill(); } catch {} process.exit(code); };
process.on("SIGINT", () => stopAll(0)); process.on("SIGTERM", () => stopAll(0));

run("server", process.execPath, [path.join("scripts", "dev.js"), ...process.argv.slice(2)], path.join(ROOT, "server"));
run("client", process.platform === "win32" ? "npx.cmd" : "npx", ["vite", "--port", CLIENT_PORT, "--strictPort"], path.join(ROOT, "client"));
