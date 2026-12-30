// SQLite only. Execute in a separate process so snapshot I/O never blocks requests.
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const files = require("../lib/filestore");
const hash = (file) => {
  const stream = fs.createReadStream(file);
  const digest = crypto.createHash("sha256");
  return new Promise((resolve, reject) => {
    stream
      .on("error", reject)
      .on("data", (chunk) => digest.update(chunk))
      .on("end", () => resolve(digest.digest("hex")));
  });
};
const open = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec("PRAGMA busy_timeout=10000");
  return db;
};
async function inspect(dir, source) {
  const file = path.join(dir, "maiki.db");
  const db = open(file);
  try {
    if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok" || db.prepare("PRAGMA foreign_key_check").get())
      throw new Error("SQLite integrity check failed");
    const version = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get().version;
    if (!version) throw new Error("Missing schema version");
    const photos = db.prepare("SELECT id,mime,storage_key,sha256 FROM attachments WHERE storage_key IS NOT NULL").all();
    const media = db.prepare("SELECT DISTINCT file_ref AS storage_key,sha256 FROM media_items WHERE source='upload'").all();
    const frames = db
      .prepare("SELECT DISTINCT frame_key AS storage_key,frame_sha AS sha256 FROM camera_events WHERE frame_key IS NOT NULL")
      .all();
    for (const photo of photos) {
      if (files.keyFor(photo.id, photo.mime) !== photo.storage_key) throw new Error("Unexpected photo path");
    }
    for (const { storage_key: key, sha256 } of [...photos, ...media, ...frames]) {
      if (!/^(photos|vision|media)\/[\da-f]{2}\/[\w-]+\.[a-z0-9]+$/i.test(key)) throw new Error("Invalid upload key");
      const dest = path.join(dir, "uploads", key);
      if (source) {
        fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
        fs.copyFileSync(path.join(source, key), dest, fs.constants.COPYFILE_EXCL);
      }
      if ((await hash(dest)) !== sha256) throw new Error("Upload integrity check failed for " + key);
    }
    return { version, photos: photos.length, media: media.length, frames: frames.length, sha256: await hash(file) };
  } finally {
    db.close();
  }
}
async function verify(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  const summary = await inspect(dir);
  for (const key of Object.keys(summary)) if (summary[key] !== manifest[key]) throw new Error("Snapshot mismatch for " + key);
  return summary;
}
async function snapshot(root) {
  if (process.env.DB_DRIVER === "postgres") throw new Error("Use pg_dump and back up uploads separately for PostgreSQL");
  const source = process.env.SQLITE_PATH || path.join(__dirname, "maiki.db");
  if (source === ":memory:" || !fs.existsSync(source)) throw new Error("Existing file-backed SQLite database required");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const name = "maiki-" + new Date().toISOString().replace(/[:.]/g, "-") + "-" + crypto.randomUUID();
  const dir = path.join(root, ".partial-" + name);
  fs.mkdirSync(dir, { mode: 0o700 });
  const dest = path.resolve(dir, "maiki.db");
  const db = open(source);
  try {
    db.exec("VACUUM INTO '" + dest.replaceAll("'", "''") + "'");
  } finally {
    db.close();
  }
  const details = await inspect(dir, files.root());
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ ...details, createdAt: new Date().toISOString() }, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
  const final = path.join(root, name);
  fs.renameSync(dir, final);
  return final;
}
async function restore(dir, target) {
  if (!target) throw new Error("Provide a new empty destination path");
  const original = await verify(dir);
  fs.mkdirSync(target, { mode: 0o700 });
  fs.copyFileSync(path.join(dir, "maiki.db"), path.join(target, "maiki.db"), fs.constants.COPYFILE_EXCL);
  const summary = await inspect(target, path.join(dir, "uploads"));
  if (summary.sha256 !== original.sha256) throw new Error("Restore copy mismatch");
  return summary;
}
async function health(root, hours = Number(process.env.MAIKI_BACKUP_HOURS || 24)) {
  if (!Number.isFinite(hours) || hours < 1 || hours > 168) throw new Error("Expected 1 to 168 backup hours");
  const latest = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^maiki-\d{4}-/.test(d.name))
    .map((d) => d.name)
    .sort()
    .pop();
  if (!latest) throw new Error("No completed snapshots");
  const dir = path.join(root, latest);
  const { createdAt } = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  const age = Date.now() - Date.parse(createdAt);
  if (!Number.isFinite(age) || age < 0 || age > (hours * 60 + 15) * 60000) throw new Error("Snapshot stale or clock incorrect");
  return { latest, createdAt, ...(await verify(dir)) };
}
function schedule() {
  const root = process.env.MAIKI_BACKUP_DIR;
  if (!root || process.env.DB_DRIVER === "postgres" || process.env.SQLITE_PATH === ":memory:") return;
  const hours = Number(process.env.MAIKI_BACKUP_HOURS || 24);
  if (!Number.isFinite(hours) || hours < 1 || hours > 168 || !path.isAbsolute(root))
    throw new Error("Set an absolute MAIKI_BACKUP_DIR and 1 to 168 backup hours");
  let busy = false;
  const run = () => {
    if (busy) return;
    busy = true;
    require("node:child_process").execFile(process.execPath, ["--no-warnings", __filename, root], { windowsHide: true }, (err, out) => {
      busy = false;
      if (err) console.error("[backup] failed", err.message);
      else console.log("[backup]", out.trim());
    });
  };
  run();
  const timer = setInterval(run, hours * 3600000);
  timer.unref();
  return timer;
}
module.exports = { schedule, snapshot, verify, restore, health };
if (require.main === module) {
  const [arg, dir, target] = process.argv.slice(2);
  const root = process.env.MAIKI_BACKUP_DIR || path.join(__dirname, "backups");
  const task =
    arg === "--verify"
      ? verify(dir)
      : arg === "--restore"
        ? restore(dir, target)
        : arg === "--health"
          ? health(dir || root)
          : snapshot(arg || root);
  task
    .then((value) => console.log(value))
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
}
