// Doing the same thing to several rooms or tickets at once ("Mark 6 rooms clean", "Assign these 4 to me").
// Every item goes through the very same handler as a single change: the same permission checks, property
// isolation (RLS), validation and audit entry. A bulk call is only a loop with a per-item result, so it can
// never do more than the person could do one by one.
//  - POST /v1/properties/:propertyId/rooms/bulk   { numbers: [...], action }
//  - POST /v1/tickets/bulk                        { ids: [...], op: "assign" | "priority" | "status", ...fields }
const repo = require("../db/repository");
const property = require("./property");
const support = require("./support");
const { requireAuth } = require("../lib/auth");
const { HttpError } = require("../lib/errors");

const MAX_ITEMS = 100;
const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };

function list(v, field, re) {
  if (!Array.isArray(v) || !v.length) throw new HttpError(400, "invalid_request", `${field} must be a list with at least one item`);
  if (v.length > MAX_ITEMS) throw new HttpError(400, "invalid_request", `at most ${MAX_ITEMS} at a time`);
  if (!v.every((x) => typeof x === "string" && re.test(x))) throw new HttpError(400, "invalid_request", `${field} has an item that is not valid`);
  return [...new Set(v)];
}

/** Run one single-item handler and capture its answer instead of sending it. */
async function runOne(req, handler, params, body) {
  const out = { statusCode: 200, body: "", headersSent: false, setHeader() {}, getHeader() {}, end(b) { this.body = b || ""; this.headersSent = true; } };
  try {
    await handler(req, out, params, body);
    let data = {}; try { data = JSON.parse(out.body || "{}"); } catch { /* not JSON */ }
    return out.statusCode < 400 ? { ok: true, data } : { ok: false, status: out.statusCode, error: data.message || data.error || "failed" };
  } catch (e) {
    if (e instanceof HttpError) return { ok: false, status: e.status, error: e.message || e.code };
    console.error("[bulk]", e);
    return { ok: false, status: 500, error: "something went wrong with this one" };
  }
}

// POST /v1/properties/:propertyId/rooms/bulk
async function rooms(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden");
  const numbers = list(body.numbers, "numbers", /^[A-Za-z0-9-]{1,12}$/);
  const action = typeof body.action === "string" ? body.action : "";
  if (!["mark_clean", "start_cleaning", "needs_cleaning", "service_done"].includes(action)) throw new HttpError(400, "invalid_request", "action must be mark_clean, start_cleaning, needs_cleaning or service_done");
  const results = [];
  for (const number of numbers) {
    const r = await runOne(req, property.roomAction, { propertyId: params.propertyId, number }, { action });
    results.push({ number, ok: r.ok, ...(r.ok ? { state: r.data.room && r.data.room.state } : { status: r.status, error: r.error }) });
  }
  const done = results.filter((r) => r.ok).length;
  await repo.audit(auth.sub, "rooms.bulk", { propertyId: params.propertyId, action, asked: numbers.length, done });
  json(res, 200, { done, failed: results.length - done, results });
}

const TICKET_OPS = {
  assign: { handler: () => support.assign, body: (b) => ({ assigneeId: b.assigneeId, teamId: b.teamId, note: b.note }) },
  priority: { handler: () => support.priority, body: (b) => ({ priority: b.priority, reason: b.reason }) },
  status: { handler: () => support.status, body: (b) => ({ status: b.status, resolutionCode: b.resolutionCode, note: b.note }) },
};

// POST /v1/tickets/bulk
async function tickets(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden");
  const op = TICKET_OPS[body.op];
  if (!op) throw new HttpError(400, "invalid_request", "op must be assign, priority or status");
  const ids = list(body.ids, "ids", /^[\w-]{1,64}$/);
  const itemBody = op.body(body);
  const results = [];
  for (const id of ids) {
    const r = await runOne(req, op.handler(), { ticketId: id }, itemBody);
    results.push({ id, ok: r.ok, ...(r.ok ? { status: r.data.ticket && r.data.ticket.status } : { code: r.status, error: r.error }) });
  }
  const done = results.filter((r) => r.ok).length;
  await repo.audit(auth.sub, "tickets.bulk", { op: body.op, asked: ids.length, done });
  json(res, 200, { done, failed: results.length - done, results });
}

module.exports = { rooms, tickets, MAX_ITEMS };
