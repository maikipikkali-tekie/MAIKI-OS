// Move a property's uploaded videos and pictures from this app server to its media server (docs/media-server.md).
//   node --no-warnings scripts/move-media-to-store.js <property id>                 copy, check, switch over
//   node --no-warnings scripts/move-media-to-store.js <property id> --dry-run       only say what would be copied
//   node --no-warnings scripts/move-media-to-store.js <property id> --delete-local  afterwards: free the space here
//
// Each file is read here, checked against the SHA-256 recorded when it was uploaded, sent to the media server in 8 MB
// pieces, and the media server's own SHA-256 of what it wrote must match. Only then does the item play from the media
// server. The first mismatch stops the run; nothing already moved is undone, and running it again carries on.
// The copies here are kept until --delete-local, which deletes a local copy only when the media server's copy of that
// file is there and has the recorded SHA-256. Safe while the app runs. Films in a scanned folder are not uploads:
// copy those onto the box's library folder by hand and press "Scan the folder" (see the guide).
const fs = require("fs");
const crypto = require("crypto");
const tenant = require("../lib/tenant");
const db = require("../db/connection");
const repo = require("../db/repository");
const M = require("../lib/media");
const MS = require("../lib/mediastore");

const PIECE = 8 * 1024 * 1024;
const mb = (n) => `${Math.round(n / 1024 / 1024)} MB`;

function hashOf(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  });
}
async function send(t, pid, it, file, size) {
  await MS.startUpload(t, pid, it.id, size);
  const fd = fs.openSync(file, "r");
  try {
    for (let off = 0; off < size; off += PIECE) {
      const buf = Buffer.alloc(Math.min(PIECE, size - off));
      const n = fs.readSync(fd, buf, 0, buf.length, off);
      if (n !== buf.length) throw new Error("the file changed while it was being read");
      await MS.appendPiece(t, it.id, off, buf);
    }
  } catch (e) { await MS.cancelUpload(t, it.id).catch(() => {}); throw e; } finally { fs.closeSync(fd); }
  return MS.finishUpload(t, it.id);
}

async function main() {
  const args = process.argv.slice(2);
  const pid = args.find((a) => !a.startsWith("--"));
  const dry = args.includes("--dry-run"), deleteLocal = args.includes("--delete-local");
  const unknown = args.filter((a) => a.startsWith("--") && !["--dry-run", "--delete-local"].includes(a));
  if (!pid || unknown.length) throw new Error("usage: move-media-to-store.js <property id> [--dry-run | --delete-local]");
  const t = await MS.target(pid);
  if (!t) throw new Error(`${pid} has no media server: set it in the portal first (TV & media › Settings › Media server)`);
  await MS.info(pid, t); // reachable, and the password works

  if (deleteLocal) {
    const rows = await db.all("SELECT * FROM media_items WHERE property_id = ? AND source = 'upload' AND stored_on = 'store'", [pid]);
    let freed = 0, n = 0;
    for (const it of rows) {
      const file = await M.filePath(it);
      if (!fs.existsSync(file)) continue;
      const place = MS.placeOf(it);
      const there = await MS.stat(t, place.area, place.owner, place.file, true);
      if (!there.exists || !it.sha256 || there.sha256 !== it.sha256) { console.log(`  kept   ${it.id}  ${it.title}: the media server's copy is missing or different`); continue; }
      const size = fs.statSync(file).size;
      fs.rmSync(file, { force: true });
      freed += size; n++;
      console.log(`  freed  ${it.id}  ${it.title}  (${mb(size)})`);
    }
    await repo.audit("system", "media.local_copies_deleted", { propertyId: pid, files: n, bytes: freed, by: "server console" });
    console.log(`\n${n} local cop${n === 1 ? "y" : "ies"} deleted, ${mb(freed)} freed on this server.`);
    return;
  }

  const rows = await db.all("SELECT * FROM media_items WHERE property_id = ? AND source = 'upload' AND stored_on = 'local' AND removed_at IS NULL ORDER BY added_at", [pid]);
  if (!rows.length) { console.log("Nothing to move: every upload of this property is already on its media server."); return; }
  let moved = 0, bytes = 0;
  for (const it of rows) {
    const file = await M.filePath(it);
    let size;
    try { size = fs.statSync(file).size; } catch { console.log(`  skip   ${it.id}  ${it.title}: no file on this server`); continue; }
    if (dry) { console.log(`  would  ${it.id}  ${it.title}  (${mb(size)})`); bytes += size; continue; }
    const here = await hashOf(file);
    if (it.sha256 && here !== it.sha256) throw new Error(`${it.id} (${it.title}): the copy on this server does not match the SHA-256 recorded at upload; stopped`);
    const place = MS.placeOf(it);
    const there = await MS.stat(t, place.area, place.owner, place.file, true);
    if (!(there.exists && there.sha256 === here)) {
      const got = await send(t, pid, it, file, size);
      if (!got || got.sha256 !== here || Number(got.size) !== size || got.file !== place.file) {
        await MS.deleteFile(t, pid, place.file).catch(() => {});
        throw new Error(`${it.id} (${it.title}): the media server's copy did not match; stopped`);
      }
    }
    await db.run("UPDATE media_items SET stored_on = 'store', updated_at = ? WHERE id = ?", [new Date().toISOString(), it.id]);
    await repo.audit("system", "media.moved_to_store", { propertyId: pid, mediaId: it.id, bytes: size, sha256: here, by: "server console" });
    moved++; bytes += size;
    console.log(`  moved  ${it.id}  ${it.title}  (${mb(size)}, SHA-256 checked)`);
  }
  console.log(dry ? `\n${rows.length} upload(s), ${mb(bytes)}, would be copied.` : `\n${moved} upload(s), ${mb(bytes)}, now play from the media server. The copies here are kept until --delete-local.`);
}

tenant.system(main).then(() => process.exit(0), (e) => { console.error("Stopped: " + e.message); process.exit(1); });
