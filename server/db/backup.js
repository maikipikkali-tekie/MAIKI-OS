// Consistent online backup of the SQLite file (VACUUM INTO produces a
// clean, compacted snapshot even while the server is running).
// Usage: node db/backup.js [destination-dir]
// Postgres equivalent on the real server: pg_dump -Fc "$DATABASE_URL" > maiki.dump
const path = require("path");
const fs = require("fs");
const db = require("./connection");

async function main() {
  const dir = process.argv[2] || path.join(__dirname, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  if (db.driver !== "sqlite") {
    console.log("Postgres in use — run: pg_dump -Fc \"$DATABASE_URL\" > maiki-$(date +%F).dump");
  } else {
    const dest = path.join(dir, `maiki-${stamp}.db`);
    db.raw.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    console.log(`backup written: ${dest} (${fs.statSync(dest).size} bytes)`);
  }
  // Ticket photos are files, not database rows: copy them alongside.
  const uploads = require("../lib/filestore").root();
  if (fs.existsSync(uploads)) {
    const to = path.join(dir, `maiki-${stamp}-uploads`);
    fs.cpSync(uploads, to, { recursive: true });
    console.log(`photos copied: ${to}`);
  }
}
main();
