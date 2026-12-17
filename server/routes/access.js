// Roles & access (admins): see and change what each role may do. Every change is audited.
const perms = require("../lib/permissions");
const repo = require("../db/repository");
const { requireAuth } = require("../lib/auth");
const stepup = require("../lib/stepup");
const { HttpError } = require("../lib/errors");

const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const fail = (e) => { if (e.code === "unknown_permission" || e.code === "fixed_role" || e.code === "admin_only") throw new HttpError(400, e.code, e.message); throw e; };

// GET /v1/admin/access
async function get(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.requirePerm(auth, res, "access.manage")) return;
  json(res, 200, await perms.matrix());
}

// POST /v1/admin/access   { changes: [{ role, permission, allowed }] }   (at most 100 per call)
async function change(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.requirePerm(auth, res, "access.manage")) return;
  stepup.requireFresh(auth); // changing what roles may do: prove it's really you
  const changes = body.changes;
  if (!Array.isArray(changes) || !changes.length || changes.length > 100) throw new HttpError(400, "invalid_request", "changes must be a list of 1 to 100 { role, permission, allowed }");
  for (const c of changes) {
    if (!c || typeof c.role !== "string" || typeof c.permission !== "string" || typeof c.allowed !== "boolean") throw new HttpError(400, "invalid_request", "each change needs role, permission and allowed (true/false)");
  }
  let done;
  try { done = await perms.applyChanges(changes, auth.sub); } catch (e) { fail(e); }
  for (const d of done) await repo.audit(auth.sub, d.to ? "access.granted" : "access.revoked", { role: d.role, permission: d.permission });
  json(res, 200, { applied: done.length, ...(await perms.matrix()) });
}

// POST /v1/admin/access/reset   { role? }   (no role: every role back to its defaults)
async function reset(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.requirePerm(auth, res, "access.manage")) return;
  stepup.requireFresh(auth);
  const role = body.role === undefined || body.role === null ? null : String(body.role);
  let removed;
  try { removed = await perms.reset(role); } catch (e) { fail(e); }
  await repo.audit(auth.sub, "access.reset", { role: role || "all", removed });
  json(res, 200, { removed, ...(await perms.matrix()) });
}

module.exports = { get, change, reset };
