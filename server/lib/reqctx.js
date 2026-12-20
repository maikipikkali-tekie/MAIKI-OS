// Who is calling from where, for the audit trail. Set once per request in server.js and read by
// repo.audit(), so every audited action records its machine without each route passing it along.
const { AsyncLocalStorage } = require("node:async_hooks");
const { describeDevice } = require("./device");

const store = new AsyncLocalStorage();

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
// "::ffff:10.0.0.5" -> "10.0.0.5"; "::1" (IPv6 loopback) -> "127.0.0.1", so one machine has one address.
const clean = (ip) => { const v = String(ip || "").trim().replace(/^::ffff:/, "").slice(0, 64); return v === "::1" ? "127.0.0.1" : v; };

/** A private or loopback address (10/8, 172.16/12, 192.168/16, 127/8, fc00::/7, ::1): where a reverse proxy sits. */
function isPrivate(ip) {
  const v = clean(ip);
  if (/^(10\.|127\.|192\.168\.)/.test(v) || /^172\.(1[6-9]|2\d|3[01])\./.test(v)) return true;
  return /^f[cd][0-9a-f]{2}:/i.test(v) || v === "::1";
}
/** Is this connection from our own reverse proxy? This machine always; a private-network proxy (Caddy in another
 *  container) only when MAIKI_TRUST_PROXY=1. A public address is never a trusted proxy. */
function fromProxy(peer) {
  return LOOPBACK.has(peer) || (process.env.MAIKI_TRUST_PROXY === "1" && isPrivate(peer));
}

/**
 * The caller's address. X-Forwarded-For is only believed when the connection itself comes from our proxy
 * (see fromProxy); otherwise anyone could write any address into the log and dodge the rate limits.
 */
function clientIp(req) {
  const peer = req.socket.remoteAddress || "";
  const fwd = req.headers["x-forwarded-for"];
  if (fwd && fromProxy(peer)) {
    const first = String(fwd).split(",")[0];
    if (first.trim()) return clean(first);
  }
  return clean(peer) || "unknown";
}

/** Per-browser random ID the web apps send (X-Maiki-Device). Informational: a client can change it. */
function deviceId(req) {
  const v = String(req.headers["x-maiki-device"] || "");
  return /^[A-Za-z0-9_-]{8,40}$/.test(v) ? v : null;
}

function fromRequest(req) {
  const ua = String(req.headers["user-agent"] || "").slice(0, 300);
  return { ip: clientIp(req), userAgent: ua || null, device: describeDevice(ua), deviceId: deviceId(req) };
}

const run = (ctx, fn) => store.run(ctx, fn);
const current = () => store.getStore() || null;

module.exports = { run, current, fromRequest, clientIp, fromProxy, isPrivate };
