// Support portal API. Every route: authenticate -> authorise against the
// specific ticket -> validate input -> act -> audit. A ticket you may not see
// answers 404 (never 403), so its existence is not disclosed.
const sup = require("../db/support");
const repo = require("../db/repository");
const { requireAuth } = require("../lib/auth");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");
const rl = require("../lib/ratelimit");
const photos = require("../lib/photos");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const perms = require("../lib/permissions");
const scope = require("../lib/scope");
const tenant = require("../lib/tenant");
const db = require("../db/connection");
const userstate = require("../lib/userstate");

function ticketRate(auth) {
  const limit = Number(process.env.MAIKI_TICKET_RATE || 20); // creations per user per 10 min
  const r = rl.hit(`ticket:${auth.sub}`, limit, 10 * 60 * 1000);
  if (!r.allowed) throw new HttpError(429, "rate_limited", `too many tickets raised; retry in ${r.retryAfterSec}s`);
}

async function load(req, params, { needWork, needLead, needConfirm } = {}) {
  const auth = req.auth;
  if (auth.role === "guest") throw new HttpError(404, "not_found"); // guests use /v1/guest/* only
  const ticket = await sup.getTicket(params.ticketId); // row-level security: another property's ticket is not found
  const memberships = await sup.membershipsOf(auth.sub);
  const access = ticket ? sup.accessFor(auth, ticket, memberships) : null;
  if (!ticket || !access.view) {
    if (ticket) await repo.audit(auth.sub, "ticket.access_denied", { ticketId: ticket.id });
    // Still record a reach into another property (feeds the ticket-enumeration detector). Existence check only.
    else if (await tenant.system(() => sup.getTicket(params.ticketId))) await repo.audit(auth.sub, "ticket.access_denied", { ticketId: params.ticketId, otherProperty: true });
    throw new HttpError(404, "not_found");
  }
  if (needWork && !access.work) throw new HttpError(403, "forbidden", "your team does not own this ticket");
  if (needLead && !access.lead) throw new HttpError(403, "forbidden", "team lead only");
  if (needConfirm && !(access.confirm || access.work)) throw new HttpError(403, "forbidden", "not allowed to do this on this ticket");
  return { auth, ticket, access, memberships };
}

// POST /v1/properties/:propertyId/tickets
async function create(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.can(auth, "tickets.raise")) throw new HttpError(403, "forbidden", `role '${auth.role}' cannot raise tickets`);
  const memberships = await sup.membershipsOf(auth.sub);
  const central = memberships.some((m) => m.kind === "central");
  if (!central && !scope.canReach(auth, params.propertyId)) throw new HttpError(403, "forbidden", "different property");
  if (!(await repo.getProperty(params.propertyId))) throw new HttpError(404, "not_found");
  ticketRate(auth);

  const title = V.text(body.title, { field: "title", min: 3, max: 120, required: true });
  const description = V.text(body.description, { field: "description", max: 4000 });
  const category = V.oneOf(body.category, sup.CATEGORIES, { field: "category" });
  const priority = V.oneOf(body.priority, sup.PRIORITIES, { field: "priority", fallback: "P3" });
  const channel = V.oneOf(body.channel, ["app", "phone", "email"], { field: "channel", fallback: "app" });
  const roomNumber = body.roomNumber === undefined ? undefined : V.text(String(body.roomNumber), { field: "roomNumber", max: 8 });
  const facilityId = body.facilityId === undefined ? undefined : V.text(body.facilityId, { field: "facilityId", max: 60 });
  const privileged = perms.can(auth, "tickets.urgent") || central;
  if (priority === "P1" && !privileged) throw new HttpError(400, "invalid_request", "P1 can only be set by a manager or the service desk; choose P2 and call the service desk");
  if (channel !== "app" && !central && !scope.isSuper(auth)) throw new HttpError(400, "invalid_request", "channel can only be set by the service desk");

  const t = await sup.createTicket({ propertyId: params.propertyId, roomNumber, facilityId, category, title, description, priority, channel, requesterId: auth.sub });
  json(res, 201, { ticket: sup.shape(t) });
}

// GET /v1/properties/:propertyId/tickets?status=&priority=&mine=1
async function listForProperty(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  const memberships = await sup.membershipsOf(auth.sub);
  const url = new URL(req.url, "http://x");
  const status = V.oneOf(url.searchParams.get("status") || undefined, sup.STATUSES, { field: "status", required: false });
  const priority = V.oneOf(url.searchParams.get("priority") || undefined, sup.PRIORITIES, { field: "priority", required: false });
  const rows = await sup.listTickets({ propertyId: params.propertyId, status, priority, limit: url.searchParams.get("limit") || 50 });
  const visible = rows.filter((t) => {
    if (url.searchParams.get("mine") && t.requester_id !== auth.sub && t.assignee_id !== auth.sub) return false;
    return sup.accessFor(auth, t, memberships).view;
  });
  json(res, 200, { tickets: visible.map(sup.shape) });
}

// GET /v1/tickets/:ticketId
async function detail(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  const { ticket, access } = await load(req, params);
  json(res, 200, {
    ticket: sup.shape(ticket),
    timeline: await sup.timeline(ticket.id, access.internal),
    permissions: { comment: true, internalNote: access.internal, work: access.work, assignOthers: access.lead, confirm: access.confirm || access.work },
  });
}

// POST /v1/tickets/:ticketId/comments   { body, internal? }
async function comment(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const { ticket, access } = await load(req, params);
  if (["closed", "cancelled"].includes(ticket.status)) throw new HttpError(409, "invalid_transition", "ticket is closed");
  const internal = body.internal === true;
  if (internal && !access.internal) throw new HttpError(403, "forbidden", "internal notes are for support staff");
  const text = V.text(body.body, { field: "body", min: 1, max: 4000, required: true });
  await sup.addComment({ ticket, actor: auth, access, body: text, internal });
  json(res, 201, { ok: true });
}

// POST /v1/tickets/:ticketId/photos   { image: "data:image/jpeg;base64,...", caption?, internal? }
async function photo(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const { ticket, access } = await load(req, params);
  if (["closed", "cancelled"].includes(ticket.status)) throw new HttpError(409, "invalid_transition", "ticket is closed");
  const internal = body.internal === true;
  if (internal && !access.internal) throw new HttpError(403, "forbidden", "internal notes are for support staff");
  const caption = V.text(body.caption, { field: "caption", max: 500 });
  const r = rl.hit(`photo:${auth.sub}`, Number(process.env.MAIKI_PHOTO_RATE || 30), 10 * 60 * 1000);
  if (!r.allowed) throw new HttpError(429, "rate_limited", `too many photos; retry in ${r.retryAfterSec}s`);
  const attachmentId = await sup.addPhoto({ ticket, actor: auth, access, photo: photos.parse(body.image), caption, internal });
  json(res, 201, { ok: true, attachmentId });
}

// GET /v1/attachments/:attachmentId   (staff with access to the ticket, or the guest whose room raised it)
async function attachment(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  const att = await sup.getAttachment(params.attachmentId);
  if (!att) throw new HttpError(404, "not_found");
  const ticket = await sup.getTicket(att.ticketId);
  let ok = false;
  if (auth.role === "guest") ok = !!(ticket && auth.scope && ticket.guest_ref === `guest:${auth.scope.stayId}` && !att.internal);
  else if (ticket) {
    const access = sup.accessFor(auth, ticket, await sup.membershipsOf(auth.sub));
    ok = access.view && (!att.internal || access.internal);
    if (!ok) await repo.audit(auth.sub, "ticket.access_denied", { ticketId: ticket.id, attachmentId: att.id });
  }
  if (!ok) throw new HttpError(404, "not_found"); // same answer whether it exists or not
  if (!att.data) throw new HttpError(410, "photo_missing", "the photo file is missing or damaged on the server");
  res.statusCode = 200;
  res.setHeader("Content-Type", att.mime); // the type found by reading the bytes, never what the uploader claimed
  res.setHeader("Content-Length", String(att.data.length));
  res.setHeader("Content-Disposition", `inline; filename="${att.id}.${att.mime.split("/")[1]}"`);
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.setHeader("ETag", `"${att.sha256}"`);
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.end(att.data);
}

// POST /v1/tickets/:ticketId/assign   { assigneeId?, teamId?, note? }
async function assign(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const { ticket, access } = await load(req, params, { needWork: true });
  const note = V.text(body.note, { field: "note", max: 1000 });
  const t = await sup.assign({ ticket, actor: auth, access, assigneeId: body.assigneeId, teamId: body.teamId, note });
  json(res, 200, { ticket: sup.shape(t) });
}

// POST /v1/tickets/:ticketId/status   { status, resolutionCode?, note? }
async function status(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const to = V.oneOf(body.status, sup.STATUSES, { field: "status" });
  const needsConfirmSide = ["closed", "cancelled"].includes(to);
  const { ticket } = await load(req, params, needsConfirmSide ? { needConfirm: true } : { needWork: true });
  const note = V.text(body.note, { field: "note", max: 1000 });
  const t = await sup.changeStatus({ ticket, actor: auth, to, resolutionCode: body.resolutionCode, note });
  json(res, 200, { ticket: sup.shape(t) });
}

// POST /v1/tickets/:ticketId/escalate   { reason }
async function escalate(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const { ticket } = await load(req, params, { needWork: true });
  const reason = V.text(body.reason, { field: "reason", min: 5, max: 500, required: true });
  const t = await sup.escalate({ ticket, actor: auth, reason });
  json(res, 200, { ticket: sup.shape(t) });
}

// POST /v1/tickets/:ticketId/priority   { priority, reason }
// Support staff on the ticket, and the property manager (who knows the business impact), may change it.
// P1 follows the same rule as raising one: manager, admin or service desk only.
async function priority(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const { ticket, access, memberships } = await load(req, params);
  const sameProp = auth.propertyId && auth.propertyId === ticket.property_id;
  if (!(access.work || (perms.can(auth, "tickets.manage_property") && sameProp))) throw new HttpError(403, "forbidden", "only the support team or the property manager can change priority");
  const to = V.oneOf(body.priority, sup.PRIORITIES, { field: "priority" });
  const reason = V.text(body.reason, { field: "reason", min: 5, max: 300, required: true });
  const privileged = perms.can(auth, "tickets.urgent") || memberships.some((m) => m.kind === "central");
  if (to === "P1" && !privileged) throw new HttpError(403, "forbidden", "P1 can only be set by a manager or the service desk");
  const t = await sup.changePriority({ ticket, actor: auth, to, reason });
  json(res, 200, { ticket: sup.shape(t) });
}

// POST /v1/tickets/:ticketId/reopen   { note? }
async function reopen(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const { ticket } = await load(req, params, { needConfirm: true });
  const t = await sup.reopen({ ticket, actor: auth, note: V.text(body.note, { field: "note", max: 500 }) });
  json(res, 200, { ticket: sup.shape(t) });
}

// GET /v1/support/queue   — tickets owned by the teams you belong to (admin: all)
async function queue(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  const memberships = await sup.membershipsOf(auth.sub);
  // Maiki technicians always have a queue: their team's work plus the jobs they are dispatched to.
  const dispatched = [...userstate.dispatchedTo(auth.sub).keys()];
  if (!scope.isSuper(auth) && !memberships.length && auth.role !== "technician") throw new HttpError(403, "forbidden", "support staff only");
  const url = new URL(req.url, "http://x");
  if (url.searchParams.has("accessOnly")) return json(res,200,{allowed:true});
  const mine = url.searchParams.get("mine") ? auth.sub : undefined;
  const teamIds = scope.isSuper(auth) ? undefined : memberships.map((m) => m.team_id);
  const rows = await sup.listTickets({ teamIds, openOnly: true, assigneeId: mine, limit: 100 });
  const sent = dispatched.length ? await sup.listTickets({ ids: dispatched, openOnly: true, limit: 100 }) : [];
  const all = [...new Map([...rows, ...sent].map((t) => [t.id, t])).values()];
  json(res, 200, { tickets: sup.sortByUrgency(all).map(sup.shape), stats: await sup.stats({teamIds,dispatched}) });
}

// GET /v1/admin/tickets?propertyId=&status=open|new|…&priority=&q=&limit=
// Admins: every ticket they oversee (super admin: all properties; property admin: their own), with counts.
async function adminList(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role !== "admin") throw new HttpError(403, "forbidden", "admins only");
  const url = new URL(req.url, "http://x");
  const sp = (k) => url.searchParams.get(k) || undefined;
  let propertyId = sp("propertyId");
  if (!scope.isSuper(auth)) propertyId = auth.propertyId; // a property admin sees their own property only
  const status = sp("status") === "open" ? "open" : V.oneOf(sp("status"), sup.STATUSES, { field: "status", required: false });
  const priority = V.oneOf(sp("priority"), sup.PRIORITIES, { field: "priority", required: false });
  const q = (V.text(sp("q"), { field: "q", max: 60 }) || "").toLowerCase();
  const limit = Math.min(Math.max(Number(sp("limit")) || 100, 1), 300);
  const where = [], params = [];
  if (propertyId) { where.push("t.property_id = ?"); params.push(propertyId); }
  const base = [...where], baseParams = [...params];
  if (status === "open") { where.push(`t.status IN (${sup.OPEN.map(() => "?").join(",")})`); params.push(...sup.OPEN); }
  else if (status) { where.push("t.status = ?"); params.push(status); }
  if (priority) { where.push("t.priority = ?"); params.push(priority); }
  if (q) { where.push("(LOWER(t.title) LIKE ? ESCAPE '\\' OR LOWER(t.number) LIKE ? ESCAPE '\\')"); const like = "%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%"; params.push(like, like); }
  const W = (w) => (w.length ? "WHERE " + w.join(" AND ") : "");
  const rows = await db.all(
    `SELECT t.*, a.name AS assignee_name, tm.name AS team_name FROM tickets t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN support_teams tm ON tm.id = t.team_id
      ${W(where)} ORDER BY t.updated_at DESC LIMIT ?`, [...params, limit]);
  // Counts carry property_id, so row-level security filters them like any other row.
  const counts = await db.all(`SELECT t.property_id, t.status, t.priority, COUNT(*) AS n,
      SUM(CASE WHEN t.resolve_breached = 1 OR t.response_breached = 1 THEN 1 ELSE 0 END) AS overdue
      FROM tickets t ${W(base)} GROUP BY t.property_id, t.status, t.priority`, baseParams);
  const byStatus = {}, byProperty = {}; let open = 0, overdue = 0;
  for (const c of counts) {
    const n = Number(c.n);
    byStatus[c.status] = (byStatus[c.status] || 0) + n;
    const pName = require("../lib/propnames").name(c.property_id) || c.property_id;
    byProperty[c.property_id] = byProperty[c.property_id] || { id: c.property_id, name: pName, open: 0, total: 0 };
    byProperty[c.property_id].total += n;
    if (sup.OPEN.includes(c.status)) { byProperty[c.property_id].open += n; open += n; overdue += Number(c.overdue || 0); }
  }
  json(res, 200, {
    superAdmin: scope.isSuper(auth),
    tickets: rows.map((t) => ({ ...sup.shape(t), assigneeName: t.assignee_name || null, teamName: t.team_name || null, updatedAt: new Date(t.updated_at).toISOString() })),
    counts: { byStatus, byProperty: Object.values(byProperty), open, overdue },
  });
}

// GET /v1/support/teams
async function teams(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  const memberships = await sup.membershipsOf(auth.sub);
  if (!scope.isSuper(auth) && !memberships.length) throw new HttpError(403, "forbidden", "support staff only");
  json(res, 200, { teams: await sup.listTeams() });
}

// POST /v1/admin/support/sla-sweep   (admin; the same sweep also runs every minute)
async function sweep(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.can(auth, "alerts.manage")) throw new HttpError(403, "forbidden", "admin only");
  json(res, 200, await sup.slaSweep());
}

module.exports = { adminList, create, listForProperty, detail, comment, photo, attachment, assign, status, escalate, priority, reopen, queue, teams, sweep };
