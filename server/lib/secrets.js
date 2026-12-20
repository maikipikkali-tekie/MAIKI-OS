// Password hashing (scrypt) and at-rest encryption for small secrets (AES-256-GCM).
// Zero dependencies: Node's built-in crypto only.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// An OWASP-listed strength (N=2^15, r=8, p=3): about 32 MB and a few tenths of a second per check. That is nothing for
// one person signing in and ruinous for someone guessing through a stolen database. Each hash carries its own
// settings, so older, weaker ones still verify and are replaced at that person's next sign-in (needsRehash).
const SCRYPT = { N: 32768, r: 8, p: 3, keylen: 32 };

// At most three hashes at once: Node has four worker threads, and the fourth stays free for files and DNS, so a burst
// of sign-ins cannot stall the rest of the app or use unbounded memory.
const MAX_PARALLEL = 3;
let running = 0;
const waiting = [];
async function slot(fn) {
  if (running >= MAX_PARALLEL) await new Promise((go) => waiting.push(go)); // the one before hands its place over
  else running++;
  try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else running--; }
}
const scrypt = (pw, salt, o) => slot(() => new Promise((res, rej) => crypto.scrypt(pw, salt, o.keylen, { N: o.N, r: o.r, p: o.p, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? rej(e) : res(k)))));

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}
/** True for a hash made with weaker settings than today's. */
function needsRehash(stored) {
  const [alg, N, r, p] = String(stored || "").split("$");
  return alg === "scrypt" && N * r * p < SCRYPT.N * SCRYPT.r * SCRYPT.p;
}
async function verifyPassword(pw, stored) {
  try {
    const [alg, N, r, p, salt, hash] = String(stored).split("$");
    if (alg !== "scrypt") return false;
    const want = Buffer.from(hash, "base64");
    const got = await scrypt(pw, Buffer.from(salt, "base64"), { N: +N, r: +r, p: +p, keylen: want.length });
    const ok = got.length === want.length && crypto.timingSafeEqual(got, want);
    // A wrong guess against an old, quicker hash must not answer sooner than one against an unknown account.
    if (!ok && needsRehash(stored)) await burn(pw);
    return ok;
  } catch { return false; }
}
// Used to burn the same time for unknown users, so response time doesn't reveal who has an account.
let DUMMY;
const dummy = () => (DUMMY ||= hashPassword("not-a-real-password"));
async function burn(pw) { await verifyPassword(typeof pw === "string" && pw ? pw : "x", await dummy()); }

function passwordProblem(pw) {
  if (typeof pw !== "string") return "password must be text";
  if (pw.length < 10) return "password must be at least 10 characters";
  if (pw.length > 200) return "password is too long";
  if (/^(.)\1+$/.test(pw) || ["password123", "1234567890", "maiki-demo-2026"].includes(pw.toLowerCase())) return "password is too easy to guess";
  return null;
}

// Master key for encrypting MFA secrets. Production: set MAIKI_MASTER_KEY (32+ random chars),
// keep it OUT of the database and backups. Dev fallback: a key file next to the database.
function masterKey() {
  if (process.env.MAIKI_MASTER_KEY) return crypto.createHash("sha256").update(process.env.MAIKI_MASTER_KEY).digest();
  const f = process.env.MAIKI_DEV_KEY_FILE || path.join(__dirname, "..", ".maiki-dev-key");
  if (!fs.existsSync(f)) { fs.writeFileSync(f, crypto.randomBytes(32).toString("hex"), { mode: 0o600 }); console.warn("[auth] MAIKI_MASTER_KEY not set: generated a dev key file. Set MAIKI_MASTER_KEY in production."); }
  return crypto.createHash("sha256").update(fs.readFileSync(f, "utf8")).digest();
}
function seal(plain) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", masterKey(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1.${iv.toString("base64")}.${c.getAuthTag().toString("base64")}.${ct.toString("base64")}`;
}
function open(sealed) {
  const [v, iv, tag, ct] = String(sealed).split(".");
  if (v !== "v1") throw new Error("unknown secret format");
  const d = crypto.createDecipheriv("aes-256-gcm", masterKey(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
}
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
/** A key for one purpose (e.g. signing media links), derived from the master key so it never needs storing. */
const derive = (label) => crypto.createHmac("sha256", masterKey()).update("maiki:" + label).digest();
const randomCode = () => { const a = crypto.randomBytes(5).toString("hex"); return `${a.slice(0, 5)}-${a.slice(5)}`; };

module.exports = { hashPassword, verifyPassword, needsRehash, burn, passwordProblem, seal, open, sha256, randomCode, derive };
