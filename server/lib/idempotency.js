// "Send it again" must never mean "do it twice". A phone that loses its signal after the server accepted an action
// (a comment, a photo, a status change) does not know it worked and sends it again on reconnect. With an
// Idempotency-Key header, the first answer is kept for 24 hours and a repeat of the same request gets that same answer
// back instead of running again.
//
//   - Keys belong to one account: another person's key never matches.
//   - The same key with a different request (another path or body) is refused with 422: a client bug, not a repeat.
//   - While the first request is still running, a repeat gets 409 idempotency_in_progress (try again shortly).
//   - Only answers below 500 are kept. A server error or a thrown error forgets the key, so a retry really runs.
//   - A repeat still needs a valid sign-in: a revoked session gets 401, not the saved answer.
// Used only on the routes the technician outbox sends (server.js); requests without the header work as before.
const crypto = require("node:crypto");
const db = require("../db/connection");
const { HttpError } = require("./errors");

const KEY_RE = /^[A-Za-z0-9_-]{16,100}$/;
const KEEP_MS = 24 * 3600000;
const STUCK_MS = 2 * 60000; // a first request that never finished (the server stopped mid-way) is retried after this

const bearer = (req) => { const h = String(req.headers.authorization || ""); return h.startsWith("Bearer ") ? h.slice(7) : null; };

function idempotent(handler) {
  return async (req, res, params, body, rawBody) => {
    const key = req.headers["idempotency-key"];
    if (key === undefined) return handler(req, res, params, body, rawBody);
    if (typeof key !== "string" || !KEY_RE.test(key)) throw new HttpError(400, "invalid_idempotency_key", "Idempotency-Key must be 16 to 100 letters, digits, - or _");
    const { requireAuth } = require("./auth");
    const payload = require("./auth").verifyToken(bearer(req));
    if (!payload || !payload.sub) return handler(req, res, params, body, rawBody); // the handler answers 401
    const user = payload.sub;
    const hash = crypto.createHash("sha256").update(`${req.method} ${String(req.url).split("?")[0]}\n${rawBody || ""}`).digest("hex");

    const old = await db.get("SELECT request_hash, status, response, created_at FROM idempotency_keys WHERE user_id = ? AND idem_key = ?", [user, key]);
    if (old) {
      if (!requireAuth(req, res)) return;
      if (old.request_hash !== hash) throw new HttpError(422, "idempotency_key_reused", "this Idempotency-Key was already used for a different request");
      if (old.status === null || old.status === undefined) {
        if (Date.now() - Date.parse(old.created_at) < STUCK_MS) throw new HttpError(409, "idempotency_in_progress", "the first copy of this request is still running; try again shortly");
        await db.run("DELETE FROM idempotency_keys WHERE user_id = ? AND idem_key = ? AND status IS NULL", [user, key]);
      } else {
        res.statusCode = Number(old.status);
        res.setHeader("Idempotent-Replayed", "true");
        return res.end(old.response || "");
      }
    }
    try {
      await db.run("INSERT INTO idempotency_keys (user_id, idem_key, request_hash, created_at) VALUES (?, ?, ?, ?)", [user, key, hash, new Date().toISOString()]);
    } catch (e) {
      if (/unique|duplicate/i.test(String(e.message))) throw new HttpError(409, "idempotency_in_progress", "the first copy of this request is still running; try again shortly");
      throw e;
    }

    // Keep what the handler answers.
    let answer;
    const end = res.end.bind(res);
    res.end = (chunk, ...rest) => { if (answer === undefined) answer = chunk === undefined ? "" : String(chunk); return end(chunk, ...rest); };
    const forget = () => db.run("DELETE FROM idempotency_keys WHERE user_id = ? AND idem_key = ?", [user, key]).catch((e) => console.error("[idempotency]", e.message));
    try {
      await handler(req, res, params, body, rawBody);
    } catch (e) {
      await forget();
      throw e;
    }
    if (answer === undefined || res.statusCode >= 500) return forget();
    await db.run("UPDATE idempotency_keys SET status = ?, response = ? WHERE user_id = ? AND idem_key = ?", [res.statusCode, answer, user, key])
      .catch((e) => console.error("[idempotency] could not keep the answer:", e.message));
  };
}

/** Forget keys older than 24 hours. */
const prune = (now = Date.now()) => db.run("DELETE FROM idempotency_keys WHERE created_at < ?", [new Date(now - KEEP_MS).toISOString()]);

module.exports = { idempotent, prune, KEEP_MS };
