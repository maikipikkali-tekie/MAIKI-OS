// API keys: how another app (an accounting link through Zapier or Make, a dashboard, a booking engine, a calendar)
// reads from Maiki. One key belongs to one property and can only READ what its scopes allow; it can never change
// anything, see guest names or phone numbers, or reach another property.
//
// A key looks like mk_<40 random characters>. It is shown once when it is made; the server keeps only its SHA-256
// hash and the first characters (to tell keys apart in the list). Keys are made and revoked by people with
// "integrations.manage" and a fresh sign-in, and both are audited. Wrong keys are rate limited per address and
// audited (at most once a minute per address), so guessing is slow and visible.
const crypto = require("crypto");
const db = require("../db/connection");
const tenant = require("./tenant");
const secrets = require("./secrets");
const rl = require("./ratelimit");
const reqctx = require("./reqctx");
const { id: newId } = require("./ids");
const { HttpError } = require("./errors");

const SCOPES = {
  "rooms.read": "Rooms and occupancy (room numbers and their state)",
  "bookings.read": "Bookings: dates and rooms, never guest names",
  "tickets.read": "Tickets: number, kind, priority and state, never what was written",
  "invoices.read": "Invoices: amount, kind and state, for an accounting app",
  "calendar.read": "The bookings calendar feed (.ics) for Google Calendar, Outlook and booking channels",
};
const LIMIT_PER_PROPERTY = 20;
const KEY_RE = /^mk_[A-Za-z0-9_-]{40}$/;
const nowIso = () => new Date().toISOString();

async function create(pid, { name, scopes }, by) {
  const n = String(name || "").trim().slice(0, 80);
  if (!n) throw new HttpError(400, "invalid_request", "name is required");
  const list = [...new Set(Array.isArray(scopes) ? scopes : [])];
  if (!list.length || list.some((s) => !SCOPES[s])) throw new HttpError(400, "invalid_request", `scopes must be one or more of: ${Object.keys(SCOPES).join(", ")}`);
  const count = await db.get("SELECT COUNT(*) AS n FROM api_keys WHERE property_id = ? AND revoked_at IS NULL", [pid]);
  if (Number(count.n) >= LIMIT_PER_PROPERTY) throw new HttpError(409, "too_many", `a property can have at most ${LIMIT_PER_PROPERTY} keys in use: revoke one first`);
  const key = "mk_" + crypto.randomBytes(30).toString("base64url");
  const id = newId("key");
  await db.run("INSERT INTO api_keys (id, property_id, name, prefix, key_hash, scopes, created_at, created_by, uses) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)",
    [id, pid, n, key.slice(0, 10), secrets.sha256(key), list.join(","), nowIso(), by]);
  return { id, key, prefix: key.slice(0, 10), name: n, scopes: list };
}
async function revoke(row) {
  await db.run("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", [nowIso(), row.id]);
}
const shape = (r) => ({ id: r.id, name: r.name, prefix: r.prefix, scopes: String(r.scopes).split(",").filter(Boolean), createdAt: r.created_at, lastUsedAt: r.last_used_at, lastIp: r.last_ip, uses: Number(r.uses || 0), revokedAt: r.revoked_at });

/** The key a request carries: "Authorization: Bearer mk_…", "X-Maiki-Key", or ?key= (calendar apps can only use a link). */
function keyOf(req, { allowQuery = false } = {}) {
  const h = String(req.headers.authorization || "");
  if (/^Bearer\s+mk_/i.test(h)) return h.replace(/^Bearer\s+/i, "").trim();
  if (req.headers["x-maiki-key"]) return String(req.headers["x-maiki-key"]).trim();
  if (allowQuery) return new URL(req.url, "http://x").searchParams.get("key") || "";
  return "";
}

const refusedLogged = new Map();
/**
 * Check the request's key for one scope. Returns { id, propertyId, scopes }. Throws 401 (no or wrong key),
 * 403 (key without that scope) or 429 (too many tries from this address / too many calls with this key).
 */
async function authenticate(req, scope, opts = {}) {
  const ip = (reqctx.current() || {}).ip || "unknown";
  const key = keyOf(req, opts);
  if (!rl.hit(`apikey-ip:${ip}`, 300, 60000).allowed) throw new HttpError(429, "rate_limited", "too many calls from this address: wait a minute");
  const refuse = async (why) => {
    const fails = rl.hit(`apikey-bad:${ip}`, 20, 10 * 60000);
    const last = refusedLogged.get(ip) || 0;
    if (Date.now() - last > 60000) {
      refusedLogged.set(ip, Date.now());
      if (refusedLogged.size > 5000) refusedLogged.clear();
      await require("../db/repository").audit("unknown", "api.key_refused", { why, prefix: key ? key.slice(0, 10) : "" });
    }
    if (!fails.allowed) throw new HttpError(429, "rate_limited", "too many wrong keys from this address: wait ten minutes");
    throw new HttpError(401, "unauthorized", "a valid Maiki API key is needed (Authorization: Bearer mk_…)");
  };
  if (!KEY_RE.test(key)) return refuse(key ? "malformed" : "missing");
  const row = await tenant.system(() => db.get("SELECT * FROM api_keys WHERE key_hash = ?", [secrets.sha256(key)]));
  if (!row || row.revoked_at) return refuse(row ? "revoked" : "unknown");
  const scopes = String(row.scopes).split(",");
  if (!scopes.includes(scope)) throw new HttpError(403, "forbidden", `this key cannot use ${scope}`);
  if (!rl.hit(`apikey:${row.id}`, 120, 60000).allowed) throw new HttpError(429, "rate_limited", "this key made too many calls: at most 120 a minute");
  const last = row.last_used_at ? Date.parse(row.last_used_at) : 0;
  if (Date.now() - last > 60000 || row.last_ip !== ip) {
    await tenant.system(() => db.run("UPDATE api_keys SET last_used_at = ?, last_ip = ?, uses = uses + 1 WHERE id = ?", [nowIso(), ip.slice(0, 64), row.id]));
  } else {
    await tenant.system(() => db.run("UPDATE api_keys SET uses = uses + 1 WHERE id = ?", [row.id]));
  }
  return { id: row.id, propertyId: row.property_id, scopes };
}

module.exports = { SCOPES, create, revoke, shape, authenticate, keyOf, KEY_RE };
