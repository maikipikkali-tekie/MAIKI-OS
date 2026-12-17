// Where ticket photos live: plain files on disk, not rows in the database. Keeps the database small
// and fast to back up, and lets the files go to a separate disk or a synced folder.
//
//   folder:   MAIKI_UPLOADS_DIR, or server/uploads
//   layout:   <folder>/photos/<2 hex>/<attachment id>.<jpg|png|webp>   (spread over 256 sub-folders)
//
// The database keeps who sent it, on which ticket, its type and its SHA-256. Every read is checked
// against that hash, so a file swapped or damaged on disk is refused instead of shown.
// File names are built only from the attachment ID (checked against a strict pattern) and the type
// the server sniffed itself, so nothing a caller sends can reach the path.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const ID_RE = /^att_[0-9a-f]{12}$/;

function root() {
  return path.resolve(process.env.MAIKI_UPLOADS_DIR || path.join(__dirname, "..", "uploads"));
}
function keyFor(id, mime) {
  if (!ID_RE.test(id) || !EXT[mime]) throw new Error("bad attachment id or type");
  return `photos/${id.slice(4, 6)}/${id}.${EXT[mime]}`;
}
function full(key) {
  const base = root();
  const p = path.resolve(base, key);
  if (!p.startsWith(base + path.sep)) throw new Error("path outside the uploads folder");
  return p;
}

/** Writes the file (to a temporary name, then renamed, so a crash never leaves half a photo). Returns its key. */
async function put(id, mime, buf) {
  const key = keyFor(id, mime);
  const dest = full(key);
  await fs.promises.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = dest + "." + crypto.randomBytes(4).toString("hex") + ".tmp";
  await fs.promises.writeFile(tmp, buf, { mode: 0o600, flag: "wx" });
  await fs.promises.rename(tmp, dest);
  return key;
}

/** Reads a file back and checks it is the one that was stored. Returns null if missing or changed. */
async function get(key, sha256) {
  let buf;
  try { buf = await fs.promises.readFile(full(key)); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
  if (sha256 && crypto.createHash("sha256").update(buf).digest("hex") !== sha256) {
    console.error(`[files] ${key} does not match its recorded hash; refusing to serve it`);
    return null;
  }
  return buf;
}

/** Moves photos still stored inside the database (from before files) out to disk. Safe to run every start. */
async function moveFromDatabase(db) {
  const rows = await db.all("SELECT id, mime FROM attachments WHERE storage_key IS NULL AND data <> ''");
  for (const r of rows) {
    const row = await db.get("SELECT data FROM attachments WHERE id = ?", [r.id]);
    const key = await put(r.id, r.mime, Buffer.from(row.data, "base64"));
    await db.run("UPDATE attachments SET storage_key = ?, data = '' WHERE id = ?", [key, r.id]);
  }
  if (rows.length) console.log(`[files] moved ${rows.length} photo(s) from the database to ${root()}`);
  return rows.length;
}

module.exports = { root, put, get, keyFor, moveFromDatabase };
