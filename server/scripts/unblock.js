// Lifts address blocks from the server, for when the blocked address is the admin's own and nobody can reach the app.
//   node --no-warnings scripts/unblock.js              list the blocks and lift them all
//   node --no-warnings scripts/unblock.js 41.90.1.2    lift only this one
// STOP THE APP FIRST: it keeps the blocks in memory. deploy/unblock.sh stops it, runs this and starts it again.
const db = require("../db/connection");
const repo = require("../db/repository");
const threats = require("../lib/threats");

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some((a) => a.startsWith("-"))) throw new Error("usage: unblock.js [address]");
  const blocks = await threats.listBlocks();
  const chosen = args.length ? blocks.filter((b) => b.ip === args[0]) : blocks;
  if (args.length && !chosen.length) throw new Error(`${args[0]} is not blocked${blocks.length ? `; blocked now: ${blocks.map((b) => b.ip).join(", ")}` : ""}`);
  if (!chosen.length) { console.log("No address is blocked."); return; }
  for (const b of chosen) {
    await threats.unblock(b.ip);
    await repo.audit("system", "security.ip_unblocked", { ip: b.ip, reason: b.reason, by: "server console" });
    console.log(`  lifted  ${b.ip.padEnd(40)} ${b.reason}${b.expiresAt ? ` (would have ended ${b.expiresAt})` : ""}`);
  }
}

main().then(() => process.exit(0), (e) => { console.error("Nothing lifted: " + e.message); process.exit(1); });
