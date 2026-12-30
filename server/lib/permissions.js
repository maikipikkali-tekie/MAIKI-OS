// Who may do what: one catalog of permissions, a default set per role, and admin-made changes on top
// (stored in role_permissions). Every route asks can(auth, "key"); nothing else decides access by role.
//
//   admin       always everything (cannot be changed)
//   guest       never a staff permission; guests only reach /v1/guest/* and their own room (fixed)
//   manager, frontdesk, housekeeping, technician   defaults below, adjustable by an admin
//
// Some permissions are platform powers (audit trail, access rules, account help): admin only, never grantable,
// so nobody can lock admins out or quietly give themselves the keys.
// Ticket *work* (queue, status, assign, escalate) is not here: it follows support-team membership.
const db = require("../db/connection");
const modules = require("./modules");

const EDITABLE_ROLES = ["manager", "frontdesk", "housekeeping", "technician"];
const ALL_ROLES = ["admin", ...EDITABLE_ROLES];
const M = "manager", F = "frontdesk", H = "housekeeping", T = "technician";

/** key -> { group, label, description, defaults: roles, adminOnly? } */
const CATALOG = [
  // ---- Support
  ["tickets.raise", "Support", "Raise tickets", "Report a problem for a room or facility.", [M, F, H, T]],
  ["tickets.view_property", "Support", "See every ticket at the property", "Not only their own: the whole property's open and closed tickets.", [M, F]],
  ["tickets.manage_property", "Support", "Change priority and close tickets", "Act for the property on any of its tickets: change priority, confirm a fix, re-open.", [M]],
  ["tickets.urgent", "Support", "Raise or set P1 (urgent)", "Mark a ticket as P1, which pages the service desk.", [M]],
  // ---- Rooms & guests
  ["rooms.view", "Rooms & guests", "See the rooms board and room details", "Room states, arrivals, devices and open tickets per room.", [M, F, H, T]],
  ["rooms.front_office", "Rooms & guests", "Book, check in and check out", "Book a room with an arrival time, cancel a booking, check guests in and out.", [M, F]],
  ["rooms.mark_clean", "Rooms & guests", "Clean rooms and report it", "Start and finish cleaning a room (ready for a guest), send an empty room for cleaning, record a daily service of an occupied room.", [M, F, H]],
  ["rooms.maintenance", "Rooms & guests", "Take rooms in and out of maintenance", "Block a room for repairs and release it again.", [M, F, T]],
  ["guests.codes", "Rooms & guests", "Issue and revoke guest room codes", "The codes guests use to open their room page.", [M, F]],
  // ---- Facilities & maintenance
  ["facilities.view", "Facilities & maintenance", "See facilities", "Opening hours, capacity, live status and staff-only facilities.", [M, F, H, T]],
  ["facilities.cleaning", "Facilities & maintenance", "Record facility cleaning", "Mark that a facility is being cleaned and when it is done. Does not open or close it.", [M, F, H]],
  ["facilities.manage", "Facilities & maintenance", "Change facility status", "Open, limit or close a facility and set the note guests see.", [M, F]],
  ["maintenance.view", "Facilities & maintenance", "See maintenance jobs", "The property's maintenance requests.", [M, F, T]],
  ["maintenance.create", "Facilities & maintenance", "Log maintenance jobs", "Report something in a room that needs fixing.", [M, F, H, T]],
  ["maintenance.assign", "Facilities & maintenance", "Assign maintenance jobs", "Give a job to a technician.", [M]],
  ["maintenance.resolve", "Facilities & maintenance", "Resolve maintenance jobs", "Mark a job as done.", [M, T]],
  // ---- Network
  ["network.view", "Network", "See internet links", "Latency, health and failover history of each link.", [M, F, T]],
  ["network.failover", "Network", "Switch the internet link", "Move the property to another link by hand.", [M]],
  ["network.devices", "Network", "See devices on the network", "Switches, router and access points with their ports, VLANs and traffic, and every device seen on the network (address, name, VLAN, port). Device names can carry guests' names.", [M, T]],
  ["network.setup", "Network", "Set up network monitoring", "Create or change the on-site collector's password, or remove the collector.", []],
  // ---- Energy
  ["energy.view", "Energy", "See energy", "Solar, battery, generator and mains power, what the property uses, costs and carbon.", [M, T]],
  ["energy.control", "Energy", "Switch smart loads and room energy savers", "Switch flexible loads (pool pump, laundry, EV charging) on or off, turn room energy savers on, record panel cleaning. Essential loads can never be switched off.", [M]],
  ["energy.setup", "Energy", "Set up energy equipment and prices", "Solar arrays, batteries, inverters, generator and loads, the electricity and diesel prices, and battery rules.", []],
  // ---- Media (Maiki TV)
  ["media.view", "Media", "See TV channels and screens", "What is on each channel, the programme guide and which screens are on, with what they play.", [M, F]],
  ["media.manage", "Media", "Run the TV channels", "Films, shows and adverts in the library, channels and their playlists, programmes at set times, advert campaigns, ticker lines and announcements, and which channel each screen shows.", [M]],
  ["media.setup", "Media", "Set up screens and the media folder", "Pair and remove screens, choose the media folder and advert breaks.", []],
  // ---- Vision (CCTV)
  ["vision.view", "Vision (CCTV)", "Watch the cameras", "Live camera pictures. Every view is recorded in the viewing log.", [M]],
  ["vision.events", "Vision (CCTV)", "Handle camera events", "See motion, people and vehicle events, acknowledge them, save snapshots and raise tickets from them.", [M]],
  ["vision.setup", "Vision (CCTV)", "Set up cameras", "Add, change and remove cameras, their addresses and passwords, after-hours watching, and see the viewing log.", []],
  // ---- Payments
  ["payments.view", "Payments", "See transactions", "Invoices and payment attempts at the property.", [M, F]],
  ["payments.invoice", "Payments", "Create invoices and take payments", "Bill a room and start an M-Pesa or Airtel Money payment.", [M, F]],
  // ---- Reports
  ["reports.view", "Reports", "See reports", "Tickets raised and fixed, time to fix, repeat problems, guest ratings and internet uptime, with CSV and PDF downloads.", [M]],
  // ---- Integrations (other apps)
  ["integrations.view", "Integrations", "See connected apps", "Weather, exchange rates, booking-channel calendars and other connected apps, their last update and any problem.", [M]],
  ["integrations.manage", "Integrations", "Connect apps, API keys and webhooks", "Connect and remove apps, make and revoke API keys, and set up webhooks to team chat and accounting apps. Needs a fresh sign-in.", []],
  // ---- Prices & setup (admins by default; can be given to managers)
  ["property.setup", "Prices & setup", "Change prices and set up facilities", "Room rates per room type, facility prices, and adding, editing or removing facilities.", []],
  // ---- Platform (admin only, fixed)
  ["audit.view", "Platform", "See the audit trail", "Every sensitive action with who, when and which machine.", [], true],
  ["access.manage", "Platform", "Change roles and access", "This page.", [], true],
  ["users.manage", "Platform", "Add people and change their accounts", "Create accounts, change role or property, switch an account off.", [], true],
  ["users.help", "Platform", "Reset someone's password or authenticator", "Help a person who is locked out.", [], true],
  ["alerts.manage", "Platform", "See and run the alert outbox, and the deadline check", "SMS / WhatsApp delivery and the SLA sweep.", [], true],
].map(([key, group, label, description, defaults, adminOnly]) => ({ key, group, label, description, defaults, adminOnly: !!adminOnly }))
  // a module paused on this deployment (MAIKI_MODULES_OFF) has no permissions, so nobody can reach it and no app shows it
  .filter((p) => { const m = modules.ofPermission(p.key); return !m || modules.on(m); });

const BY_KEY = new Map(CATALOG.map((p) => [p.key, p]));

// role -> Set(permission keys): the effective table. Rebuilt at start and after every change.
let effective = buildEffective([]);

function buildEffective(overrides) {
  const table = {};
  for (const r of EDITABLE_ROLES) table[r] = new Set(CATALOG.filter((p) => !p.adminOnly && p.defaults.includes(r)).map((p) => p.key));
  for (const o of overrides) {
    const p = BY_KEY.get(o.permission);
    if (!p || p.adminOnly || !table[o.role]) continue; // stale or unsafe rows never take effect
    if (Number(o.allowed) === 1) table[o.role].add(p.key); else table[o.role].delete(p.key);
  }
  return table;
}

async function load() {
  const rows = await db.all("SELECT role, permission, allowed FROM role_permissions");
  effective = buildEffective(rows);
}

// System-wide powers: only the super admin (an admin with no property). A property admin has every other
// permission, but only at their own property (lib/scope.js decides which property a request may reach).
const SUPER_ONLY = new Set(["audit.view", "access.manage", "alerts.manage"]);

/** May this signed-in person do `perm`? Super admin: always. Property admin: all but system-wide. Guest: never. */
function can(auth, perm) {
  if (!auth || !BY_KEY.has(perm)) return false;
  if (auth.role === "admin") return !auth.propertyId || !SUPER_ONLY.has(perm);
  const set = effective[auth.role];
  return !!set && set.has(perm);
}

/** Like requireRole: answers 403 and returns false when the person lacks the permission. */
function requirePerm(auth, res, perm) {
  if (can(auth, perm)) return true;
  res.statusCode = 403;
  res.end(JSON.stringify({ error: "forbidden", detail: `your role (${auth.role}) does not have “${BY_KEY.get(perm) ? BY_KEY.get(perm).label : perm}”`, permission: perm }));
  return false;
}

/** Everything this role may do, for the apps to show and hide things (the server still checks each call). */
function listFor(role, propertyId = null) {
  if (role === "admin") return CATALOG.map((p) => p.key).filter((k) => !propertyId || !SUPER_ONLY.has(k));
  return effective[role] ? [...effective[role]] : [];
}

/** The full grid for the Roles & access page. */
async function matrix() {
  const overrides = await db.all("SELECT r.role, r.permission, r.allowed, r.updated_at, r.updated_by, u.name AS updated_by_name FROM role_permissions r LEFT JOIN users u ON u.id = r.updated_by");
  const counts = await db.all("SELECT role, COUNT(*) AS n FROM users GROUP BY role");
  return {
    roles: ALL_ROLES.map((r) => ({ role: r, editable: r !== "admin", people: Number((counts.find((c) => c.role === r) || {}).n || 0) })),
    permissions: CATALOG.map((p) => ({ key: p.key, group: p.group, label: p.label, description: p.description, adminOnly: p.adminOnly, defaults: p.adminOnly ? ["admin"] : ["admin", ...p.defaults] })),
    grants: Object.fromEntries(ALL_ROLES.map((r) => [r, listFor(r)])),
    overrides: overrides.filter((o) => BY_KEY.has(o.permission) && EDITABLE_ROLES.includes(o.role)).map((o) => ({ ...o, allowed: Number(o.allowed) === 1 })),
  };
}

/**
 * Apply a batch of changes [{ role, permission, allowed }]. A change back to the default removes the stored row,
 * so "customised" always means "differs from the default". Returns the changes that actually took effect.
 */
async function applyChanges(changes, actorId) {
  const done = [];
  for (const c of changes) {
    const p = BY_KEY.get(c.permission);
    if (!p) throw Object.assign(new Error("unknown permission " + c.permission), { code: "unknown_permission" });
    if (!EDITABLE_ROLES.includes(c.role)) throw Object.assign(new Error(`the ${c.role} role cannot be changed`), { code: "fixed_role" });
    if (p.adminOnly) throw Object.assign(new Error(`“${p.label}” is for admins only`), { code: "admin_only" });
    const before = effective[c.role].has(p.key);
    const allowed = !!c.allowed;
    if (before === allowed) continue;
    const isDefault = p.defaults.includes(c.role) === allowed;
    await db.run("DELETE FROM role_permissions WHERE role = ? AND permission = ?", [c.role, p.key]);
    if (!isDefault) {
      await db.run("INSERT INTO role_permissions (role, permission, allowed, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)", [c.role, p.key, allowed ? 1 : 0, actorId, new Date().toISOString()]);
    }
    done.push({ role: c.role, permission: p.key, from: before, to: allowed });
  }
  await load();
  return done;
}

/** Back to the defaults for one role (or all editable roles). Returns how many custom rules were removed. */
async function reset(role) {
  if (role && !EDITABLE_ROLES.includes(role)) throw Object.assign(new Error(`the ${role} role cannot be changed`), { code: "fixed_role" });
  const rows = await db.all(role ? "SELECT role FROM role_permissions WHERE role = ?" : "SELECT role FROM role_permissions", role ? [role] : []);
  await db.run(role ? "DELETE FROM role_permissions WHERE role = ?" : "DELETE FROM role_permissions", role ? [role] : []);
  await load();
  return rows.length;
}

module.exports = {
  SUPER_ONLY, CATALOG, EDITABLE_ROLES, ALL_ROLES, can, requirePerm, listFor, load, matrix, applyChanges, reset };
