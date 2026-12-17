// Maiki technicians: the pool, sending one to a ticket's property, and calling them back.
//  - GET  /v1/technicians                  the pool (for whoever may dispatch)
//  - POST /v1/tickets/:ticketId/dispatch   { technicianId, note? }
//  - POST /v1/tickets/:ticketId/recall
// Who may dispatch: the super admin; the ticket property's admin or manager (tickets.manage_property);
// a Maiki service-desk team lead. A dispatch lets the technician reach that property (row-level security
// scope and route checks) until the job is resolved, closed, cancelled, handed on or recalled.
const db = require("../db/connection");
const repo = require("../db/repository");
const sup = require("../db/support");
const perms = require("../lib/permissions");
const scope = require("../lib/scope");
const userstate = require("../lib/userstate");
const propnames = require("../lib/propnames");
const { requireAuth } = require("../lib/auth");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };

async function isCentralLead(userId) {
  return !!(await db.get("SELECT 1 AS x FROM team_members m JOIN support_teams t ON t.id = m.team_id WHERE m.user_id = ? AND m.is_lead = 1 AND t.kind = 'central'", [userId]));
}
/** May this person send technicians at all (and, given a ticket, to that ticket)? */
async function mayDispatch(auth, ticket) {
  if (scope.isSuper(auth)) return true;
  if (await isCentralLead(auth.sub)) return true;
  const atProperty = (pid) => !!auth.propertyId && auth.propertyId === pid;
  const manager = auth.role === "admin" || perms.can(auth, "tickets.manage_property");
  return manager && (ticket ? atProperty(ticket.property_id) : !!auth.propertyId);
}

// GET /v1/technicians
async function pool(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!(await mayDispatch(auth, null))) throw new HttpError(403, "forbidden", "only managers, admins and service-desk leads send technicians");
  const techs = await db.all("SELECT id, name, phone FROM users WHERE role = 'technician' AND property_id IS NULL AND disabled_at IS NULL ORDER BY name");
  json(res, 200, {
    technicians: techs.map((t) => {
      const jobs = [...userstate.dispatchedTo(t.id).entries()];
      return {
        id: t.id, name: t.name, hasPhone: !!t.phone, serviceDesk: userstate.isCentral(t.id),
        activeJobs: jobs.length,
        // Where they are now (property names only: no other property's ticket details).
        at: [...new Set(jobs.map(([, pid]) => propnames.name(pid) || "another property"))],
      };
    }),
  });
}

async function ticketFor(req, params) {
  const ticket = await sup.getTicket(params.ticketId); // row-level security: out of scope = not found
  if (!ticket) throw new HttpError(404, "not_found");
  if (!(await mayDispatch(req.auth, ticket))) throw new HttpError(403, "forbidden", "only this property's managers and admins, or a service-desk lead, can send a technician");
  if (!sup.OPEN.includes(ticket.status)) throw new HttpError(409, "ticket_closed", "this job is already finished");
  return ticket;
}

// POST /v1/tickets/:ticketId/dispatch
async function send(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const ticket = await ticketFor(req, params);
  const techId = V.text(body.technicianId, { field: "technicianId", required: true, max: 60 });
  const tech = await repo.findUser(techId);
  if (!tech || tech.role !== "technician" || tech.property_id || tech.disabled_at) throw new HttpError(400, "invalid_request", "choose an active Maiki technician");
  const note = V.text(body.note, { field: "note", max: 500 });
  const t = await sup.dispatch({ ticket, actor: auth, technician: tech, note });
  json(res, 200, { ticket: sup.shape(t) });
}

// POST /v1/tickets/:ticketId/recall
async function recall(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  const ticket = await ticketFor(req, params);
  const t = await sup.recall({ ticket, actor: auth });
  json(res, 200, { ticket: sup.shape(t) });
}

// POST /v1/tickets/:ticketId/progress   { step: "on_the_way" | "arrived" }   (the dispatched technician)
async function progress(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const ticket = await sup.getTicket(params.ticketId); // out of scope = not found
  if (!ticket) throw new HttpError(404, "not_found");
  if (!sup.OPEN.includes(ticket.status)) throw new HttpError(409, "ticket_closed", "this job is already finished");
  const t = await sup.progress({ ticket, actor: auth, step: body.step });
  json(res, 200, { ticket: sup.shape(t) });
}

module.exports = { pool, send, recall, progress, mayDispatch };
