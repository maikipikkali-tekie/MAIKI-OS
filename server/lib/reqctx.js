// Who is calling from where, for the audit trail. Set once per request in server.js and read by
// repo.audit(), so every audited action records its machine without each route passing it along.
const { AsyncLocalStorage } = require("node:async_hooks");
const { describeDevice } = require("./device");

const store = new AsyncLocalStorage();

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
// "::ffff:10.0.0.5" -> "10.0.0.5"; "::1" (IPv6 loopback) -> "127.0.0.1", so one machine has one address.
const clean = (ip) => { const v = String(ip || "").trim().replace(/^::ffff:/, "").slice(0, 64); return v === "::1" ? "127.0.0.1" : v; };

/**
 * The caller's address. X-Forwarded-For is only believed when the connection itself comes from this
 * machine (the dev proxy, or a reverse proxy on the same box) or MAIKI_TRUST_PROXY=1 is set;
 * otherwise anyone could write any address into the log.
 */
function clientIp(req) {
  const peer = req.socket.remoteAddress || "";
  const fwd = req.headers["x-forwarded-for"];
  if (fwd && (LOOPBACK.has(peer) || process.env.MAIKI_TRUST_PROXY === "1")) {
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

module.exports = { run, current, fromRequest, clientIp };
