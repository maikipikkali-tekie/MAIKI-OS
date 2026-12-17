// Live updates over server-sent events (SSE): pages refresh themselves when something they show changes.
//
// How a browser connects (EventSource cannot send an Authorization header):
//   1. POST /v1/events/ticket  (signed in)  -> { ticket }   one use, 30 seconds, bound to this user and address
//   2. GET  /v1/events?t=<ticket>           -> text/event-stream, held open, a comment every 25 s
//
// What is sent: ids only ({ type, propertyId, ticketId, roomNumber, facilityId, change, priority }), never data.
// The page then re-fetches through the normal endpoints, so roles, permissions and row-level security decide
// what it sees, exactly as before. Each event is checked against the connection's CURRENT access when it
// happens: an account switched off or signed out everywhere is disconnected, a technician recalled from a job
// stops hearing that property at once, and the stream ends when the sign-in token expires.
const crypto = require("crypto");
const events = require("./events");
const userstate = require("./userstate");
const reqctx = require("./reqctx");
const { requireAuth } = require("./auth");
const { HttpError } = require("./errors");

const envN = (k, d) => { const n = Number(process.env[k]); return Number.isFinite(n) && n > 0 ? n : d; };
const TICKET_MS = 30000;
const HEARTBEAT_MS = envN("MAIKI_LIVE_HEARTBEAT_MS", 25000);
const MAX_PER_USER = envN("MAIKI_LIVE_PER_USER", 5);   // tabs and devices; the oldest gives way to a new one
const MAX_PER_IP = envN("MAIKI_LIVE_PER_IP", 40);      // one address cannot hold hundreds of streams open
const MAX_TICKETS = 5000;

const tickets = new Map(); // sha256(ticket) -> { auth, ip, exp }
const conns = new Set();   // { userId, ip, close }
const hash = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const loopback = (ip) => ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";

function pruneTickets(now = Date.now()) { for (const [k, v] of tickets) if (v.exp <= now) tickets.delete(k); }

// POST /v1/events/ticket
async function issue(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden", "live updates are for staff");
  pruneTickets();
  if (tickets.size >= MAX_TICKETS) throw new HttpError(429, "rate_limited", "too many live connections being opened; retry shortly");
  const ticket = crypto.randomBytes(24).toString("base64url");
  tickets.set(hash(ticket), { auth, ip: reqctx.clientIp(req) || null, exp: Date.now() + TICKET_MS });
  res.end(JSON.stringify({ ticket, expiresInMs: TICKET_MS }));
}

/** What one connection may hear of an event, or null. `auth` is brought up to date first. */
function visibleTo(e, auth) {
  if (e.type === "inbox") return e.userId === auth.sub ? { type: "inbox" } : null;
  if (!e.propertyId) return null;
  const sc = userstate.scopeOf(auth);
  if (sc !== "*" && !sc.includes(e.propertyId)) return null;
  const out = { type: e.type, propertyId: e.propertyId };
  for (const k of ["ticketId", "roomNumber", "facilityId", "change", "priority"]) if (e[k] !== undefined && e[k] !== null) out[k] = e[k];
  if (e.technicianId && e.technicianId === auth.sub) out.forYou = true; // "you have been sent a new job"
  return out;
}

// GET /v1/events?t=<ticket>
async function stream(req, res) {
  const t = new URL(req.url, "http://x").searchParams.get("t") || "";
  const key = hash(t);
  const entry = tickets.get(key);
  tickets.delete(key); // one use, whatever happens next
  const ip = reqctx.clientIp(req) || null;
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(t) || !entry || entry.exp <= Date.now() || entry.ip !== ip)
    throw new HttpError(401, "unauthorized", "live-update ticket missing, used or expired; ask for a new one");
  const first = userstate.check(entry.auth);
  if (!first.auth) throw new HttpError(401, first.reason === "disabled" ? "account_disabled" : "session_revoked");
  const userId = entry.auth.sub;

  if (!loopback(ip) || process.env.MAIKI_CONN_CAP_LOOPBACK === "1") {
    let n = 0; for (const c of conns) if (c.ip === ip) n++;
    if (n >= MAX_PER_IP) throw new HttpError(429, "rate_limited", "too many live connections from this address");
  }
  const mine = [...conns].filter((c) => c.userId === userId);
  if (mine.length >= MAX_PER_USER) mine[0].close(); // the oldest tab gives way

  // A held-open stream: no idle-socket cut-off (heartbeats keep proxies awake instead).
  req.socket.setTimeout(0);
  req.socket.setNoDelay(true);
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no", Connection: "keep-alive" });
  res.write("retry: 5000\n\nevent: hello\ndata: {}\n\n");

  let closed = false;
  const conn = { userId, ip, close: () => finish() };
  const send = (name, data) => { if (!closed) res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`); };
  const unsubscribe = events.subscribe((e) => {
    const now = userstate.check(entry.auth);
    if (!now.auth) { send("bye", { reason: now.reason }); return finish(); }
    const out = visibleTo(e, now.auth);
    if (out) send(out.type, out);
  });
  const beat = setInterval(() => { if (!closed) res.write(": ping\n\n"); }, HEARTBEAT_MS);
  // The stream lives no longer than the sign-in it was opened with; the page reconnects with a fresh one.
  const expMs = Number(entry.auth.exp); // milliseconds (lib/auth.js)
  const expire = setTimeout(() => { send("bye", { reason: "expired" }); finish(); }, Math.max(1000, Math.min(2 ** 31 - 1, (Number.isFinite(expMs) ? expMs : Date.now() + 900000) - Date.now())));
  function finish() {
    if (closed) return;
    closed = true;
    clearInterval(beat); clearTimeout(expire); unsubscribe(); conns.delete(conn);
    try { res.end(); } catch { /* already gone */ }
  }
  conns.add(conn);
  req.on("close", finish);
  res.on("error", finish);
}

module.exports = { issue, stream, visibleTo, _conns: conns, _tickets: tickets };
