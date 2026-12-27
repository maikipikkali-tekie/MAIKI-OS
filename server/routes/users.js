// People (admins): add accounts, change name / role / property / phone, switch an account off and on.
// A new account gets a temporary password shown once; the person must change it at first sign-in.
// Every change is audited. Rails: no guest accounts here, you cannot switch yourself off or change your own
// role, and the last active admin always stays.
const crypto = require("crypto");
const db = require("../db/connection");
const repo = require("../db/repository");
const S = require("../lib/secrets");
const notify = require("../lib/notify");
const perms = require("../lib/permissions");
const userstate = require("../lib/userstate");
const V = require("../lib/validate");
const { requireAuth } = require("../lib/auth");
const stepup = require("../lib/stepup");
const scope = require("../lib/scope");
const { HttpError } = require("../lib/errors");
const supportDb = require("../db/support");

const STAFF_ROLES = ["admin", "manager", "frontdesk", "housekeeping", "technician"];
const json = (res, status, obj) => { res.statusCode = status; res.end(JSON.stringify(obj)); };
const iso = (v) => (v == null ? null : v instanceof Date ? v.toISOString() : /Z$|[+-]\d\d:?\d\d$/.test(String(v)) ? String(v) : String(v).replace(" ", "T") + "Z");

function admin(req, res) {
  const auth = requireAuth(req, res); if (!auth) return null;
  if (!perms.requirePerm(auth, res, "users.manage")) return null;
  // Changing who has access needs a fresh proof of identity; reading the list does not.
  if (req.method === "POST" && !/\/signout$/.test(req.url || "")) stepup.requireFresh(auth);
  return auth;
}

async function shapeAll() {
  const rows = await db.all(
    `SELECT u.id, u.name, u.role, u.property_id, p.name AS property_name, u.phone, u.must_change_password, u.temp_password_expires_at, u.locked_until,
            u.disabled_at, u.created_at, u.created_by,
            (SELECT 1 FROM user_mfa m WHERE m.user_id = u.id AND m.confirmed = 1) AS mfa,
            (SELECT MAX(a.timestamp) FROM audit_log a WHERE a.actor_id = u.id AND a.action = 'auth.login') AS last_sign_in
       FROM users u LEFT JOIN properties p ON p.id = u.property_id
      WHERE u.role <> 'guest' ORDER BY u.disabled_at IS NOT NULL, u.name`);
  return rows.map((u) => ({
    id: u.id, name: u.name, role: u.role, propertyId: u.property_id, propertyName: u.property_name,
    phone: notify.maskPhone(notify.normalizePhone(notify.openPhone(u.phone) || "")),
    mustChangePassword: Number(u.must_change_password) === 1,
    tempPasswordExpired: !!u.temp_password_expires_at && new Date(iso(u.temp_password_expires_at)).getTime() <= Date.now(),
    locked: !!u.locked_until && new Date(iso(u.locked_until)).getTime() > Date.now(),
    disabled: !!u.disabled_at, disabledAt: iso(u.disabled_at),
    mfa: !!u.mfa, createdAt: iso(u.created_at), lastSignIn: iso(u.last_sign_in),
  }));
}

/** Property rules. A super admin belongs to no property and oversees all of them; a property admin and everyone
 *  else work at exactly one. Only a super admin places admins or people at another property. */
async function checkPlacement(auth, role, propertyId) {
  if (!scope.isSuper(auth)) {
    if (role === "admin") throw new HttpError(403, "forbidden", "only the super admin can make someone an admin");
    if (role === "technician") throw new HttpError(403, "forbidden", "technicians are Maiki OS staff; the super admin adds them and you send one to a job");
    if (propertyId && propertyId !== auth.propertyId) throw new HttpError(403, "forbidden", "you can only add and move people at your own property");
    return auth.propertyId; // a property admin places people at their own property
  }
  if (role === "admin" && !propertyId) return null; // another super admin
  if (role === "technician") return null;           // Maiki technicians belong to no property; they are dispatched per job
  if (!propertyId) throw new HttpError(400, "invalid_request", "choose the property this person works at");
  if (!(await repo.getProperty(propertyId))) throw new HttpError(400, "invalid_request", "unknown property");
  return propertyId;
}
/** The account, if this admin may manage it; otherwise "not found" so other properties' staff stay invisible. */
async function managed(auth, userId) {
  const u = await repo.findUser(userId);
  if (!u || u.role === "guest" || !scope.canManageUser(auth, u)) throw new HttpError(404, "not_found");
  return u;
}

function cleanPhone(v) {
  if (v === undefined || v === null || v === "") return null;
  const p = notify.normalizePhone(String(v));
  if (!p) throw new HttpError(400, "invalid_request", "phone must be a valid number such as 0712 345 678 or +254712345678");
  return p;
}

// The system must always keep one working super admin (someone has to oversee everything).
const activeSupers = async () => Number((await db.get("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND property_id IS NULL AND disabled_at IS NULL")).n);
const isSuperRow = (u) => u.role === "admin" && !u.property_id;
const remember = (u) => userstate.set(u.id, { role: u.role, propertyId: u.property_id, disabled: !!u.disabled_at, tokenVersion: Number(u.token_version || 0) });

// GET /v1/admin/users
async function list(req, res) {
  const auth = admin(req, res); if (!auth) return;
  const sup = scope.isSuper(auth);
  const properties = await db.all("SELECT id, name FROM properties ORDER BY name");
  const users = (await shapeAll()).filter((u) => sup || (u.role !== "admin" && u.propertyId === auth.propertyId) || u.id === auth.sub);
  json(res, 200, {
    users, superAdmin: sup,
    properties: sup ? properties : properties.filter((p) => p.id === auth.propertyId),
    roles: sup ? STAFF_ROLES : STAFF_ROLES.filter((r) => r !== "admin" && r !== "technician"),
  });
}

// POST /v1/admin/users   { name, role, propertyId?, userId?, phone? }  ->  { user, temporaryPassword }
async function create(req, res, params, body) {
  const auth = admin(req, res); if (!auth) return;
  const name = V.text(body.name, { field: "name", min: 2, max: 80, required: true });
  const role = V.oneOf(body.role, STAFF_ROLES, { field: "role" });
  const propertyId = await checkPlacement(auth, role, body.propertyId ? String(body.propertyId) : null);
  const phone = cleanPhone(body.phone);
  // A readable ID from the name unless one is given: "Mary Wanjiku" -> u_mary_wanjiku (u_mary_wanjiku_2 if taken).
  let id;
  if (body.userId) {
    id = String(body.userId).trim().toLowerCase();
    if (!/^u_[a-z0-9_]{2,38}$/.test(id)) throw new HttpError(400, "invalid_request", "user ID must look like u_mary or u_mary_w (lowercase letters, digits, _)");
    if (await repo.findUser(id)) throw new HttpError(409, "user_exists", "that user ID is already taken");
  } else {
    const base = "u_" + (name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "user");
    id = base;
    for (let n = 2; await repo.findUser(id); n++) id = `${base}_${n}`;
  }
  const temp = crypto.randomBytes(9).toString("base64url");
  await db.run(
    "INSERT INTO users (id, role, name, property_id, phone, password_hash, must_change_password, temp_password_expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
    [id, role, name, propertyId, notify.sealPhone(phone), await S.hashPassword(temp), require("./auth").tempExpiry(), auth.sub]);
  remember(await repo.findUser(id));
  await repo.audit(auth.sub, "user.created", { userId: id, role, propertyId });
  json(res, 201, {
    user: (await shapeAll()).find((u) => u.id === id),
    temporaryPassword: temp,
    note: "Give this to the person securely. It is shown only now; they must change it at first sign-in.",
  });
}

// POST /v1/admin/users/:userId   { name?, role?, propertyId?, phone? }
async function update(req, res, params, body) {
  const auth = admin(req, res); if (!auth) return;
  const u = await managed(auth, params.userId);
  const oldPhone = notify.openPhone(u.phone);
  const next = { name: u.name, role: u.role, property_id: u.property_id, phone: oldPhone };
  if (body.name !== undefined) next.name = V.text(body.name, { field: "name", min: 2, max: 80, required: true });
  if (body.role !== undefined) next.role = V.oneOf(body.role, STAFF_ROLES, { field: "role" });
  if (body.propertyId !== undefined || body.role !== undefined) next.property_id = await checkPlacement(auth, next.role, body.propertyId !== undefined ? body.propertyId || null : u.property_id);
  if (body.phone !== undefined) next.phone = cleanPhone(body.phone);
  if (u.id === auth.sub && next.role !== u.role) throw new HttpError(400, "invalid_request", "you cannot change your own role; ask another admin");
  if (isSuperRow(u) && !isSuperRow(next) && !u.disabled_at && (await activeSupers()) <= 1) throw new HttpError(400, "invalid_request", "this is the last super admin; make someone else a super admin first");
  await db.run("UPDATE users SET name = ?, role = ?, property_id = ?, phone = ? WHERE id = ?", [next.name, next.role, next.property_id, next.phone === oldPhone ? u.phone : notify.sealPhone(next.phone), u.id]);
  remember(await repo.findUser(u.id));
  const changed = {};
  if (next.name !== u.name) changed.name = { from: u.name, to: next.name };
  if (next.role !== u.role) changed.role = { from: u.role, to: next.role };
  if ((next.property_id || null) !== (u.property_id || null)) changed.property = { from: u.property_id, to: next.property_id };
  if ((next.phone || null) !== (oldPhone || null)) changed.phone = "changed";
  // A new role or property means new powers: end the old sessions so nobody keeps acting on stale ones
  // (and a stolen token never quietly gains the new rights).
  if (changed.role || changed.property) {
    await userstate.bump(u.id); changed.signedOut = true;
    // A new role or property can end someone's place in a support team (a technician who becomes a manager, a
    // manager who moves property). Leave those teams now, handing their open tickets back to the team's queue.
    const left = await supportDb.pruneMemberships(await repo.findUser(u.id), auth.sub);
    if (left.length) changed.leftTeams = left;
  }
  if (Object.keys(changed).length) await repo.audit(auth.sub, "user.updated", { userId: u.id, ...changed });
  json(res, 200, { user: (await shapeAll()).find((x) => x.id === u.id), leftTeams: changed.leftTeams || [] });
}

// POST /v1/admin/users/:userId/disable  and  /enable
function setDisabled(off) {
  return async (req, res, params) => {
    const auth = admin(req, res); if (!auth) return;
    const u = await managed(auth, params.userId);
    if (off && u.id === auth.sub) throw new HttpError(400, "invalid_request", "you cannot switch off your own account");
    if (off && isSuperRow(u) && !u.disabled_at && (await activeSupers()) <= 1) throw new HttpError(400, "invalid_request", "this is the last super admin");
    await db.run("UPDATE users SET disabled_at = ? WHERE id = ?", [off ? new Date().toISOString() : null, u.id]);
    remember(await repo.findUser(u.id));
    if (off) await userstate.bump(u.id); // switched back on later, old tokens still never return
    await repo.audit(auth.sub, off ? "user.disabled" : "user.enabled", { userId: u.id });
    json(res, 200, { user: (await shapeAll()).find((x) => x.id === u.id) });
  };
}

// POST /v1/admin/users/:userId/signout   Ends every session of that person now (lost phone, left the job...).
// Protective, so no step-up: an admin must be able to do it fast during an incident.
async function signout(req, res, params) {
  const auth = admin(req, res); if (!auth) return;
  const u = await managed(auth, params.userId);
  await userstate.bump(u.id);
  await repo.audit(auth.sub, "auth.signout_all", { userId: u.id, by: "admin" });
  json(res, 200, { ok: true });
}

// ------------------------------------------------------------ support teams
// The super admin manages every team (the central L1/L2/L3 teams and each property's on-site team); a property admin
// manages their own property's on-site team only. Other teams answer "not found" so they stay invisible.
const mayManageTeam = (auth, team) => scope.isSuper(auth) || (team.kind === "site" && team.property_id === auth.propertyId);
async function managedTeam(auth, teamId) {
  const team = await supportDb.getTeam(String(teamId));
  if (!team || !mayManageTeam(auth, team)) throw new HttpError(404, "not_found");
  return team;
}

// GET /v1/admin/teams  ->  { teams: [{ id, name, kind, tier, propertyId, propertyName, members, eligible }] }
async function teams(req, res) {
  const auth = admin(req, res); if (!auth) return;
  const all = (await db.all("SELECT t.*, p.name AS property_name FROM support_teams t LEFT JOIN properties p ON p.id = t.property_id ORDER BY t.kind, t.tier, p.name"))
    .filter((t) => mayManageTeam(auth, t));
  const people = (await db.all("SELECT id, name, role, property_id, disabled_at FROM users WHERE role <> 'guest' ORDER BY name"));
  const rows = await db.all("SELECT m.team_id, m.user_id, m.is_lead FROM team_members m");
  const byId = new Map(people.map((p) => [p.id, p]));
  json(res, 200, {
    superAdmin: scope.isSuper(auth),
    teams: all.map((t) => {
      const members = rows.filter((m) => m.team_id === t.id).map((m) => {
        const p = byId.get(m.user_id) || {};
        return { userId: m.user_id, name: p.name || m.user_id, role: p.role || null, isLead: Number(m.is_lead) === 1, disabled: !!p.disabled_at };
      }).sort((a, b) => Number(b.isLead) - Number(a.isLead) || a.name.localeCompare(b.name));
      const inTeam = new Set(members.map((m) => m.userId));
      return {
        id: t.id, name: t.name, kind: t.kind, tier: t.tier == null ? null : Number(t.tier),
        propertyId: t.property_id || null, propertyName: t.property_name || null,
        members, hasLead: members.some((m) => m.isLead && !m.disabled),
        eligible: people.filter((p) => !inTeam.has(p.id) && !supportDb.whyNotMember(t, p)).map((p) => ({ userId: p.id, name: p.name, role: p.role })),
      };
    }),
  });
}

// POST /v1/admin/teams/:teamId/members   { userId, lead? }   Adds someone, or makes them (or stops them being) the lead.
async function setTeamMember(req, res, params, body) {
  const auth = admin(req, res); if (!auth) return;
  const team = await managedTeam(auth, params.teamId);
  const userId = V.text(body.userId, { field: "userId", max: 40, required: true });
  const u = await repo.findUser(userId);
  if (!u || u.role === "guest" || !scope.canManageUser(auth, u)) throw new HttpError(404, "not_found");
  const lead = body.lead === undefined ? undefined : !!body.lead;
  const what = await supportDb.setMember(team, u, lead);
  if (what === "added") {
    const isLead = (await supportDb.membersOfTeam(team.id)).some((m) => m.user_id === u.id && Number(m.is_lead) === 1);
    await repo.audit(auth.sub, "team.member_added", { teamId: team.id, userId: u.id, lead: isLead });
  }
  if (what === "lead") await repo.audit(auth.sub, "team.lead_changed", { teamId: team.id, userId: u.id, lead: !!lead });
  json(res, what === "added" ? 201 : 200, { ok: true, changed: what });
}

// POST /v1/admin/teams/:teamId/members/:userId/delete   Their open tickets in this team go back to its queue.
async function removeTeamMember(req, res, params) {
  const auth = admin(req, res); if (!auth) return;
  const team = await managedTeam(auth, params.teamId);
  const out = await supportDb.removeMember(team, String(params.userId), auth.sub);
  if (!out) throw new HttpError(404, "not_found", "that person is not in this team");
  await repo.audit(auth.sub, "team.member_removed", { teamId: team.id, userId: String(params.userId), handedBack: out.handedBack });
  json(res, 200, { ok: true, handedBack: out.handedBack });
}

module.exports = { teams, setTeamMember, removeTeamMember, signout, list, create, update, disable: setDisabled(true), enable: setDisabled(false), STAFF_ROLES };
