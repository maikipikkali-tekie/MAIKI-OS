// Support & ticketing service. Telco-NOC style: numbered tickets, priority
// SLAs with response + resolve clocks, tiered teams (L1 service desk, L2
// engineers, L3 platform), site dispatch, escalation, pausing the clock while
// waiting on the customer, an append-only timeline with internal notes that
// requesters never see, and a sweep that warns, breaches, escalates and
// auto-closes.
const db = require("./connection");
const repo = require("./repository");
const { id } = require("../lib/ids");
const { HttpError } = require("../lib/errors");
const notify = require("../lib/notify");
const files = require("../lib/filestore");
const userstate = require("../lib/userstate");
const propnames = require("../lib/propnames");

const PRIORITIES = ["P1", "P2", "P3", "P4"];
const CATEGORIES = ["network", "power", "payments", "tv_media", "cctv", "access", "other"];
const CHANNELS = ["app", "phone", "email", "monitoring"];
const STATUSES = ["new", "assigned", "in_progress", "pending_customer", "resolved", "closed", "cancelled"];
const RESOLUTION_CODES = ["fixed", "workaround", "no_fault_found", "duplicate", "customer_action", "hardware_replaced", "config_change", "third_party_isp"];
const OPEN = ["new", "assigned", "in_progress", "pending_customer"];
const RUNNING = ["new", "assigned", "in_progress"]; // SLA clock runs
const AUTO_CLOSE_HOURS = 72;

// status -> statuses it may move to. Anything else is a 409.
const TRANSITIONS = {
  new: ["assigned", "in_progress", "cancelled"],
  assigned: ["new", "in_progress", "pending_customer", "resolved", "cancelled"],
  in_progress: ["assigned", "pending_customer", "resolved", "cancelled"],
  pending_customer: ["in_progress", "resolved", "cancelled"],
  resolved: ["closed"],
  closed: [],
  cancelled: [],
};

const now = () => new Date().toISOString();
const addMin = (iso, m) => new Date(new Date(iso).getTime() + m * 60000).toISOString();
const ms = (v) => new Date(v).getTime();
const parseMeta = (m) => (typeof m === "string" ? JSON.parse(m || "{}") : m || {});

// ------------------------------------------------------------ seed
const SEED_TEAMS = [
  ["team_l1", "Maiki Service Desk (L1)", "central", 1, null],
  ["team_l2", "Maiki Network & Power Engineers (L2)", "central", 2, null],
  ["team_l3", "Maiki Platform Engineering (L3)", "central", 3, null],
  ["team_site_kilimani", "Kilimani On-site Technicians", "site", null, "prop_kilimani"],
];
const SEED_SLA = [["P1", 15, 240], ["P2", 30, 480], ["P3", 120, 1440], ["P4", 480, 4320]];
const SEED_USERS = [
  ["u_l1_agent", "technician", "Wanjiru (Service Desk L1)", null],
  ["u_l1_lead", "technician", "Otieno (Service Desk Lead)", null],
  ["u_l2_eng", "technician", "Kamau (Network Engineer L2)", null],
  ["u_l3_eng", "technician", "Zawadi (Platform Engineer L3)", null],
];
const SEED_MEMBERS = [
  ["team_l1", "u_l1_agent", 0], ["team_l1", "u_l1_lead", 1], ["team_l2", "u_l2_eng", 1], ["team_l3", "u_l3_eng", 1],
  ["team_site_kilimani", "u_manager", 1],
];

/**
 * The support desk's set-up: the central L1/L2/L3 teams, SLA deadlines and the ticket counter. The demo (default)
 * also gets sample service-desk people and Kilimani's site team; a clean production start ({ demo: false }) gets
 * only the set-up, and real people are added from the People page.
 */
async function seedSupportIfEmpty({ demo = true } = {}) {
  const exists = await db.get("SELECT COUNT(*) AS c FROM support_teams");
  if (Number(exists.c) > 0) return false;
  if (demo) for (const u of SEED_USERS) {
    if (!(await repo.findUser(u[0]))) await db.run("INSERT INTO users (id, role, name, property_id) VALUES (?, ?, ?, ?)", u);
  }
  for (const t of SEED_TEAMS.filter((x) => demo || !x[4])) await db.run("INSERT INTO support_teams (id, name, kind, tier, property_id) VALUES (?, ?, ?, ?, ?)", t);
  for (const p of SEED_SLA) await db.run("INSERT INTO sla_policies (priority, response_minutes, resolve_minutes) VALUES (?, ?, ?)", p);
  if (demo) for (const m of SEED_MEMBERS) await db.run("INSERT INTO team_members (team_id, user_id, is_lead) VALUES (?, ?, ?)", m);
  await db.run("INSERT INTO counters (name, value) VALUES ('ticket', 1000)");
  console.log(demo ? "[db] seeded support teams, SLA policies, service-desk staff" : "[db] set up the support desk (teams and SLA deadlines; add its people from the People page)");
  return true;
}

// ------------------------------------------------------------ membership & access
async function membershipsOf(userId) {
  return db.all(
    `SELECT m.team_id, m.is_lead, t.name, t.kind, t.tier, t.property_id
       FROM team_members m JOIN support_teams t ON t.id = m.team_id WHERE m.user_id = ?`, [userId]);
}
async function listTeams() {
  const teams = await db.all("SELECT * FROM support_teams ORDER BY kind, tier");
  const members = await db.all("SELECT m.team_id, m.user_id, m.is_lead, u.name FROM team_members m JOIN users u ON u.id = m.user_id");
  return teams.map((t) => ({ ...t, members: members.filter((m) => m.team_id === t.id).map((m) => ({ userId: m.user_id, name: m.name, isLead: !!m.is_lead })) }));
}
async function getTeam(teamId) { return db.get("SELECT * FROM support_teams WHERE id = ?", [teamId]); }
async function isMember(teamId, userId) {
  return !!(await db.get("SELECT 1 AS x FROM team_members WHERE team_id = ? AND user_id = ?", [teamId, userId]));
}

// ------------------------------------------------------------ team membership (Admin › People › Teams)
// Central teams (L1 service desk, L2 engineers, L3 platform) are Maiki's own technicians: joining one lets the person
// work tickets at every property. A property's on-site team is that property's own manager, front desk and housekeeping.
// A lead assigns work to the others and gets the escalations and deadline warnings, so a team with people keeps a lead.
const SITE_ROLES = ["manager", "frontdesk", "housekeeping"];

/** Why this person cannot be in this team (a sentence for the admin), or null when they can. */
function whyNotMember(team, user) {
  if (!user || user.role === "guest") return "unknown person";
  if (user.disabled_at) return `${user.name}'s account is switched off`;
  if (team.kind === "central") return user.role === "technician" ? null : "only Maiki technicians (service desk and engineers) join the central teams";
  if (!SITE_ROLES.includes(user.role)) return "only the property's manager, front desk and housekeeping join its on-site team";
  return user.property_id === team.property_id ? null : "that person works at another property";
}

async function membersOfTeam(teamId) {
  return db.all("SELECT m.user_id, m.is_lead, u.name FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = ?", [teamId]);
}

/** Refuses a change that would leave people in the team without a lead. */
function keepsALead(members, change) {
  const after = change(members.map((m) => ({ user_id: m.user_id, is_lead: Number(m.is_lead) === 1 })));
  if (after.length && !after.some((m) => m.is_lead)) throw new HttpError(409, "needs_lead", "make someone else the team lead first: a team with people needs a lead for escalations");
}

/** Adds someone to a team, or changes whether they lead it. Returns what changed: "added", "lead", or null. */
async function setMember(team, user, lead) {
  const why = whyNotMember(team, user);
  if (why) throw new HttpError(400, "invalid_request", why);
  const members = await membersOfTeam(team.id);
  const was = members.find((m) => m.user_id === user.id);
  const wantLead = lead === undefined ? (was ? Number(was.is_lead) === 1 : !members.some((m) => Number(m.is_lead) === 1)) : !!lead;
  if (was && (Number(was.is_lead) === 1) === wantLead) return null;
  keepsALead(members, (ms) => (was ? ms.map((m) => (m.user_id === user.id ? { ...m, is_lead: wantLead } : m)) : [...ms, { user_id: user.id, is_lead: wantLead }]));
  if (was) await db.run("UPDATE team_members SET is_lead = ? WHERE team_id = ? AND user_id = ?", [wantLead ? 1 : 0, team.id, user.id]);
  else await db.run("INSERT INTO team_members (team_id, user_id, is_lead) VALUES (?, ?, ?)", [team.id, user.id, wantLead ? 1 : 0]);
  await userstate.loadTeams(); // central membership decides which properties a person reaches: take effect now
  return was ? "lead" : "added";
}

/** Takes someone out of a team. Their open tickets in that team go back to the team's queue. Returns how many. */
async function removeMember(team, userId, actorId, { force = false } = {}) {
  const members = await membersOfTeam(team.id);
  const was = members.find((m) => m.user_id === userId);
  if (!was) return null;
  if (!force) keepsALead(members, (ms) => ms.filter((m) => m.user_id !== userId));
  await db.run("DELETE FROM team_members WHERE team_id = ? AND user_id = ?", [team.id, userId]);
  const open = await db.all(`SELECT id, status FROM tickets WHERE team_id = ? AND assignee_id = ? AND status IN (${OPEN.map(() => "?").join(",")})`, [team.id, userId, ...OPEN]);
  for (const t of open) {
    await touch(t.id, { assignee_id: null, ...(t.status === "assigned" ? { status: "new" } : {}) });
    await addEvent(t.id, actorId, "assigned", "internal", `${was.name} left ${team.name}; the ticket is back in the team's queue`, { teamId: team.id, assigneeId: null, leftTeam: userId });
  }
  await userstate.loadTeams();
  return { name: was.name, handedBack: open.length };
}

/** After a role or property change: leave every team the person no longer qualifies for. Returns the team names. */
async function pruneMemberships(user, actorId) {
  const left = [];
  for (const m of await membershipsOf(user.id)) {
    const team = await getTeam(m.team_id);
    // A switched-off account keeps its places (switching it back on restores the person); only role/property count here.
    if (team && whyNotMember(team, { ...user, disabled_at: null })) { await removeMember(team, user.id, actorId, { force: true }); left.push(team.name); }
  }
  return left;
}

// What may this person do on this ticket? One function, used everywhere.
//   view      see the ticket and its public timeline
//   internal  see/write internal notes (support staff only)
//   work      change status, assign, escalate
//   lead      assign other people (team lead)
//   confirm   close / cancel / reopen on behalf of the customer side
function accessFor(auth, ticket, memberships) {
  const a = { view: false, internal: false, work: false, lead: false, confirm: false };
  // Super admin: every ticket. Property admin: every ticket of their own property, nothing elsewhere.
  if (auth.role === "admin") {
    const ok = !auth.propertyId || auth.propertyId === ticket.property_id;
    return { view: ok, internal: ok, work: ok, lead: ok, confirm: ok };
  }
  // A guest sees (and may reply to, confirm or re-open) only tickets raised from their own room.
  if (auth.role === "guest") {
    const mine = auth.scope && auth.scope.roomId && ticket.guest_ref === `guest:${auth.scope.stayId}`;
    return { view: !!mine, internal: false, work: false, lead: false, confirm: !!mine };
  }
  const m = memberships.find((x) => x.team_id === ticket.team_id);
  if (m) { a.view = a.internal = a.work = true; a.lead = !!m.is_lead; }
  // A Maiki technician dispatched to this job works it until the dispatch ends.
  const d = userstate.dispatchOf(ticket.id);
  if (d && d.technicianId === auth.sub) { a.view = a.internal = a.work = true; }
  // Anyone who ever worked it keeps visibility: central teams at or below the ticket's tier path.
  if (!m && memberships.some((x) => x.kind === "central" && x.tier && x.tier <= ticket.tier)) { a.view = true; a.internal = true; }
  const sameProperty = auth.propertyId && auth.propertyId === ticket.property_id;
  const perms = require("../lib/permissions");
  if (sameProperty && perms.can(auth, "tickets.view_property")) a.view = true;
  if (sameProperty && perms.can(auth, "tickets.manage_property")) a.view = a.confirm = true;
  if (ticket.requester_id && ticket.requester_id === auth.sub) { a.view = true; a.confirm = true; }
  return a;
}

// ------------------------------------------------------------ events
async function addEvent(ticketId, actorId, type, visibility, body, meta = {}) {
  // A guest is a room, not a user account: store no actor, mark the event as guest-made.
  if (typeof actorId === "string" && actorId.startsWith("guest_")) { meta = { ...meta, guest: true }; actorId = null; }
  await db.run(
    "INSERT INTO ticket_events (id, ticket_id, actor_id, type, visibility, body, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [id("tev"), ticketId, actorId || null, type, visibility, body, JSON.stringify(meta), now()]);
  try {
    const t = await db.get("SELECT property_id, priority FROM tickets WHERE id = ?", [ticketId]);
    if (t) require("../lib/events").publish({ type: "ticket", propertyId: t.property_id, ticketId, change: type, priority: t.priority,
      ...(meta.dispatch && meta.assigneeId ? { technicianId: meta.assigneeId } : {}) });
  } catch (e) { console.error("[events]", e.message); } // live updates never break the change itself
}
async function timeline(ticketId, includeInternal) {
  const rows = await db.all(
    `SELECT e.*, u.name AS actor_name, u.role AS actor_role FROM ticket_events e
       LEFT JOIN users u ON u.id = e.actor_id WHERE e.ticket_id = ? ${includeInternal ? "" : "AND e.visibility = 'public'"}
       ORDER BY e.created_at ASC, e.id ASC`, [ticketId]);
  return rows.map((r) => { const meta = parseMeta(r.meta); return { id: r.id, type: r.type, visibility: r.visibility, body: r.body, meta, actor: meta.guest ? "Guest" : r.actor_name || "System", actorRole: meta.guest ? "guest" : r.actor_role || "system", at: new Date(r.created_at).toISOString() }; });
}

// ------------------------------------------------------------ tickets
async function nextNumber() {
  const row = await db.get("UPDATE counters SET value = value + 1 WHERE name = 'ticket' RETURNING value");
  return `MKI-${String(row.value).padStart(6, "0")}`;
}
async function getTicket(ticketId) { return db.get("SELECT * FROM tickets WHERE id = ?", [ticketId]); }
async function getTicketByNumber(number) { return db.get("SELECT * FROM tickets WHERE number = ?", [number]); }
async function centralTeamForTier(tier) { return db.get("SELECT * FROM support_teams WHERE kind = 'central' AND tier = ?", [tier]); }

async function createTicket({ propertyId, roomNumber, facilityId, category, title, description, priority, channel, requesterId, guestRef }) {
  let roomId = null;
  if (roomNumber) {
    const room = await repo.getRoom(`room_${propertyId}_${roomNumber}`);
    if (!room) throw new HttpError(400, "invalid_request", "unknown room");
    roomId = room.id;
  }
  if (facilityId) {
    const f = await db.get("SELECT property_id FROM facilities WHERE id = ? AND removed_at IS NULL", [facilityId]); // removed facilities take no new tickets
    if (!f || f.property_id !== propertyId) throw new HttpError(400, "invalid_request", "unknown facility");
  }
  const policy = await db.get("SELECT * FROM sla_policies WHERE priority = ?", [priority]);
  const t0 = now();
  // Machine-raised P1/P2 alerts go straight to the L2 engineers; people start at the service desk.
  const startTier = channel === "monitoring" && ["P1", "P2"].includes(priority) ? 2 : 1;
  const team = await centralTeamForTier(startTier);
  const ticketId = id("tkt");
  const number = await nextNumber();
  await db.run(
    `INSERT INTO tickets (id, number, property_id, room_id, facility_id, category, title, description, priority, status, channel, requester_id,
       team_id, tier, response_due, resolve_due, created_at, updated_at, guest_ref)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [ticketId, number, propertyId, roomId, facilityId || null, category, title, description, priority, channel, requesterId || null, team.id, startTier,
     addMin(t0, policy.response_minutes), addMin(t0, policy.resolve_minutes), t0, t0, guestRef || null]);
  const who = requesterId || (guestRef ? "guest_" + roomId : null);
  await addEvent(ticketId, who, "created", "public", `Ticket ${number} raised (${priority}, ${category})`, { channel, priority });
  await repo.audit(who || "system", "ticket.create", { ticketId, number, propertyId, priority, channel, ...(guestRef ? { guest: true } : {}) });
  const created = await getTicket(ticketId);
  await notify.ticketEvent("created", created, { actorId: requesterId || null });
  return created;
}

async function listTickets({ propertyId, guestRef, teamIds, ids, assigneeId, status, priority, roomId, facilityId, openOnly, limit = 50 }) {
  const where = [], params = [];
  if (ids) {
    if (!ids.length) return [];
    where.push(`id IN (${ids.map(() => "?").join(",")})`); params.push(...ids);
  }
  if (propertyId) { where.push("property_id = ?"); params.push(propertyId); }
  if (teamIds) {
    if (!teamIds.length) return [];
    where.push(`team_id IN (${teamIds.map(() => "?").join(",")})`); params.push(...teamIds);
  }
  if (assigneeId) { where.push("assignee_id = ?"); params.push(assigneeId); }
  if (guestRef) { where.push("guest_ref = ?"); params.push(guestRef); }
  if (roomId) { where.push("room_id = ?"); params.push(roomId); }
  if (facilityId) { where.push("facility_id = ?"); params.push(facilityId); }
  if (status) { where.push("status = ?"); params.push(status); }
  if (priority) { where.push("priority = ?"); params.push(priority); }
  if (openOnly) where.push(`status IN (${OPEN.map(() => "?").join(",")})`), params.push(...OPEN);
  params.push(Math.min(Number(limit) || 50, 100));
  return db.all(`SELECT * FROM tickets ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC LIMIT ?`, params);
}

// Where is this ticket against its clocks?
function slaState(t, at = Date.now()) {
  if (["resolved", "closed", "cancelled"].includes(t.status)) return "done";
  if (t.paused_at) return "paused";
  const needResponse = !t.first_response_at;
  if ((needResponse && at > ms(t.response_due)) || at > ms(t.resolve_due)) return "breached";
  const total = ms(t.resolve_due) - ms(t.created_at);
  if (at - ms(t.created_at) > total * 0.8) return "at_risk";
  return "ok";
}
const PRI_RANK = { P1: 1, P2: 2, P3: 3, P4: 4 };
function shape(t) {
  return {
    id: t.id, number: t.number, propertyId: t.property_id, propertyName: propnames.name(t.property_id), dispatch: userstate.dispatchOf(t.id), roomId: t.room_id, roomNumber: t.room_id ? String(t.room_id).split("_").pop() : null, facilityId: t.facility_id || null, category: t.category, title: t.title, description: t.description,
    priority: t.priority, status: t.status, channel: t.channel, requesterId: t.requester_id, teamId: t.team_id, assigneeId: t.assignee_id, tier: t.tier,
    responseDue: new Date(t.response_due).toISOString(), resolveDue: new Date(t.resolve_due).toISOString(),
    firstResponseAt: t.first_response_at ? new Date(t.first_response_at).toISOString() : null,
    guestRef: t.guest_ref || null, sla: slaState(t), responseBreached: !!t.response_breached, resolveBreached: !!t.resolve_breached,
    resolutionCode: t.resolution_code, createdAt: new Date(t.created_at).toISOString(), updatedAt: new Date(t.updated_at).toISOString(),
    guestRating: t.guest_rating ? { stars: Number(t.guest_rating), comment: t.guest_comment || "", at: t.rated_at ? new Date(t.rated_at).toISOString() : null } : null,
  };
}
function sortByUrgency(rows) {
  return rows.sort((a, b) => PRI_RANK[a.priority] - PRI_RANK[b.priority] || ms(a.resolve_due) - ms(b.resolve_due));
}

async function touch(ticketId, fields = {}) {
  const cols = Object.keys(fields); const params = cols.map((c) => fields[c]);
  await db.run(`UPDATE tickets SET ${cols.map((c) => c + " = ?").concat("updated_at = ?").join(", ")} WHERE id = ?`, [...params, now(), ticketId]);
}
function markFirstResponse(t) { return t.first_response_at ? {} : { first_response_at: now() }; }

// ------------------------------------------------------------ actions
async function addComment({ ticket, actor, access, body, internal, meta }) {
  await addEvent(ticket.id, actor.sub, internal ? "internal_note" : "comment", internal ? "internal" : "public", body, meta || {});
  // A public reply from the support side is the "first response" the SLA measures.
  if (!internal && access.work) await touch(ticket.id, markFirstResponse(ticket));
  await repo.audit(actor.sub, internal ? "ticket.internal_note" : "ticket.comment", { ticketId: ticket.id });
  if (!internal && access.work) await notify.ticketEvent("reply", await getTicket(ticket.id), { actorId: actor.sub });
}

/** A note from Maiki itself (monitoring) on a ticket: staff see it in the timeline, guests never do. */
async function addSystemNote(ticketId, body) { await addEvent(ticketId, null, "internal_note", "internal", String(body).slice(0, 2000), { system: true }); }

// A photo is a comment with a picture: it appears in the timeline like a WhatsApp image message.
async function addPhoto({ ticket, actor, access, photo, caption, internal }) {
  const isGuest = typeof actor.sub === "string" && actor.sub.startsWith("guest_");
  // A ceiling per ticket, so one ticket (or one guest's phone) can't fill the disk with photos.
  const cap = isGuest ? Number(process.env.MAIKI_GUEST_PHOTO_MAX || 10) : Number(process.env.MAIKI_TICKET_PHOTO_MAX || 30);
  const have = Number((await db.get(`SELECT COUNT(*) AS n FROM attachments WHERE ticket_id = ?${isGuest ? " AND guest = 1" : ""}`, [ticket.id])).n || 0);
  if (have >= cap) throw new HttpError(409, "too_many_photos", isGuest ? `this report already has ${have} photos; tell us more in a message instead` : `this ticket already has ${have} photos, the most allowed`);
  // And a ceiling per property, so photos spread over many tickets can't fill the disk either.
  if (ticket.property_id) {
    const quotaMb = Number(process.env.MAIKI_PROPERTY_UPLOAD_MB) > 0 ? Number(process.env.MAIKI_PROPERTY_UPLOAD_MB) : 2048;
    const used = Number((await db.get("SELECT COALESCE(SUM(a.size), 0) AS b FROM attachments a JOIN tickets t ON t.id = a.ticket_id WHERE t.property_id = ?", [ticket.property_id])).b || 0);
    if (used + Number(photo.size || 0) > quotaMb * 1024 * 1024) {
      await repo.audit(actor.sub, "ticket.photo_quota_full", { ticketId: ticket.id, propertyId: ticket.property_id, usedBytes: used, quotaMb });
      throw new HttpError(409, "upload_quota_full", isGuest ? "photos can't be added right now; please describe the problem in a message" : `this property's photo space (${quotaMb} MB) is full; ask an admin to make room`);
    }
  }
  const attId = id("att");
  const key = await files.put(attId, photo.mime, photo.data); // the picture goes to disk; the database keeps who, where and its hash
  await db.run(
    `INSERT INTO attachments (id, ticket_id, uploaded_by, guest, internal, mime, size, sha256, data, storage_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
    [attId, ticket.id, isGuest ? null : actor.sub, isGuest ? 1 : 0, internal ? 1 : 0, photo.mime, photo.size, photo.sha256, key, now()]);
  await addEvent(ticket.id, actor.sub, internal ? "internal_note" : "comment", internal ? "internal" : "public", caption || "Photo", { photo: attId });
  if (!internal && access.work) await touch(ticket.id, markFirstResponse(ticket));
  await repo.audit(actor.sub, "ticket.photo", { ticketId: ticket.id, attachmentId: attId, bytes: photo.size, internal: !!internal });
  if (!internal && access.work) await notify.ticketEvent("reply", await getTicket(ticket.id), { actorId: actor.sub });
  return attId;
}
async function getAttachment(attId) {
  const r = await db.get("SELECT * FROM attachments WHERE id = ?", [attId]);
  if (!r) return null;
  const data = r.storage_key ? await files.get(r.storage_key, r.sha256) : r.data ? Buffer.from(r.data, "base64") : null;
  return { id: r.id, ticketId: r.ticket_id, internal: !!r.internal, mime: r.mime, size: Number(r.size), sha256: r.sha256, data };
}

async function assign({ ticket, actor, access, assigneeId, teamId, note }) {
  const fields = {}; let team = await getTeam(ticket.team_id);
  if (teamId && teamId !== ticket.team_id) {
    const t = await getTeam(teamId);
    if (!t) throw new HttpError(400, "invalid_request", "unknown team");
    if (t.kind === "site" && t.property_id !== ticket.property_id) throw new HttpError(403, "forbidden", "that site team belongs to another property");
    team = t; fields.team_id = t.id; fields.assignee_id = null;
    if (t.kind === "central") fields.tier = t.tier;
    if (ticket.status === "assigned") fields.status = "new";
  }
  if (assigneeId !== undefined && assigneeId !== null) {
    if (assigneeId !== actor.sub && !access.lead) throw new HttpError(403, "forbidden", "only a team lead can assign work to someone else");
    if (!(await isMember(team.id, assigneeId))) throw new HttpError(400, "invalid_request", "assignee is not a member of that team");
    fields.assignee_id = assigneeId;
    if (["new", "assigned"].includes(fields.status || ticket.status)) fields.status = "assigned";
    Object.assign(fields, markFirstResponse(ticket));
  }
  if (!Object.keys(fields).length) throw new HttpError(400, "invalid_request", "nothing to assign");
  await touch(ticket.id, fields);
  // Work handed to someone else (or back to the queue): a dispatched technician's access ends.
  const d = userstate.dispatchOf(ticket.id);
  if (d && "assignee_id" in fields && fields.assignee_id !== d.technicianId) await endDispatch(ticket, actor, "reassigned");
  const who = fields.assignee_id ? (await repo.findUser(fields.assignee_id)).name : "the queue";
  await addEvent(ticket.id, actor.sub, "assigned", "public", `Assigned to ${team.name}${fields.assignee_id ? " (" + who + ")" : ""}`, { teamId: team.id, assigneeId: fields.assignee_id || null });
  if (note) await addEvent(ticket.id, actor.sub, "internal_note", "internal", note);
  await repo.audit(actor.sub, "ticket.assign", { ticketId: ticket.id, teamId: team.id, assigneeId: fields.assignee_id || null });
  const after = await getTicket(ticket.id);
  await notify.ticketEvent("assigned", after, { actorId: actor.sub, version: id("v") });
  return after;
}

async function changeStatus({ ticket, actor, to, resolutionCode, note }) {
  if (!STATUSES.includes(to)) throw new HttpError(400, "invalid_request", "unknown status");
  if (!TRANSITIONS[ticket.status].includes(to)) throw new HttpError(409, "invalid_transition", `cannot move a ${ticket.status} ticket to ${to}`);
  if (to === "resolved" && !RESOLUTION_CODES.includes(resolutionCode)) {
    throw new HttpError(400, "invalid_request", `resolutionCode is required: ${RESOLUTION_CODES.join(", ")}`);
  }
  const fields = { status: to }; const t = now();
  // Clock pause: while we wait on the customer, neither SLA clock runs.
  if (to === "pending_customer") fields.paused_at = t;
  if (ticket.status === "pending_customer" && ticket.paused_at) {
    const delta = Date.now() - ms(ticket.paused_at);
    fields.paused_at = null;
    fields.resolve_due = new Date(ms(ticket.resolve_due) + delta).toISOString();
    if (!ticket.first_response_at) fields.response_due = new Date(ms(ticket.response_due) + delta).toISOString();
  }
  if (to === "in_progress") Object.assign(fields, markFirstResponse(ticket));
  if (to === "resolved") { fields.resolution_code = resolutionCode; fields.resolved_at = t; Object.assign(fields, markFirstResponse(ticket)); }
  if (to === "closed") fields.closed_at = t;
  await touch(ticket.id, fields);
  if (["resolved", "closed", "cancelled"].includes(to) && userstate.dispatchOf(ticket.id)) await endDispatch(ticket, actor, to);
  await addEvent(ticket.id, actor.sub, "status_change", "public", `Status: ${ticket.status} → ${to}${to === "resolved" ? ` (${resolutionCode})` : ""}`, { from: ticket.status, to });
  if (note) await addEvent(ticket.id, actor.sub, "internal_note", "internal", note);
  await repo.audit(actor.sub, "ticket.status", { ticketId: ticket.id, from: ticket.status, to });
  const after = await getTicket(ticket.id);
  if (to === "resolved") await notify.ticketEvent("resolved", after, { actorId: actor.sub });
  return after;
}

async function escalate({ ticket, actor, reason, auto = false }) {
  if (ticket.tier >= 3) throw new HttpError(409, "invalid_transition", "already at the highest tier (L3)");
  if (!["new", "assigned", "in_progress"].includes(ticket.status)) throw new HttpError(409, "invalid_transition", `cannot escalate a ${ticket.status} ticket`);
  const nextTier = ticket.tier + 1;
  const team = await centralTeamForTier(nextTier);
  await touch(ticket.id, { tier: nextTier, team_id: team.id, assignee_id: null, status: "new" });
  await addEvent(ticket.id, actor ? actor.sub : null, "escalated", "public", `Escalated to ${team.name}`, { tier: nextTier, auto });
  await addEvent(ticket.id, actor ? actor.sub : null, "internal_note", "internal", `Escalation reason: ${reason}`);
  await repo.audit(actor ? actor.sub : "system", auto ? "ticket.auto_escalate" : "ticket.escalate", { ticketId: ticket.id, tier: nextTier });
  const after = await getTicket(ticket.id);
  await notify.ticketEvent("escalated", after, { actorId: actor ? actor.sub : null });
  return after;
}

// Change priority on a live ticket. Deadlines are re-derived from the ORIGINAL raise time using the
// new priority's targets, keeping any time already credited for waiting on the customer.
async function changePriority({ ticket, actor, to, reason }) {
  if (!PRIORITIES.includes(to)) throw new HttpError(400, "invalid_request", "unknown priority");
  if (!OPEN.includes(ticket.status)) throw new HttpError(409, "invalid_transition", `cannot change priority of a ${ticket.status} ticket`);
  if (to === ticket.priority) throw new HttpError(409, "invalid_transition", `already ${to}`);
  const [oldP, newP] = await Promise.all([ticket.priority, to].map((p) => db.get("SELECT * FROM sla_policies WHERE priority = ?", [p])));
  const created = ms(ticket.created_at);
  const shiftResolve = ms(ticket.resolve_due) - (created + oldP.resolve_minutes * 60000);
  const shiftResponse = ms(ticket.response_due) - (created + oldP.response_minutes * 60000);
  const fields = { priority: to,
    resolve_due: new Date(created + newP.resolve_minutes * 60000 + shiftResolve).toISOString(),
    response_due: new Date(created + newP.response_minutes * 60000 + shiftResponse).toISOString() };
  // A fresh deadline in the future earns a fresh 80% warning; breaches already recorded stay recorded.
  if (ms(fields.resolve_due) > Date.now() && !ticket.resolve_breached) fields.resolve_warned = 0;
  await touch(ticket.id, fields);
  await addEvent(ticket.id, actor.sub, "priority_change", "public", `Priority changed ${ticket.priority} → ${to}: ${reason}`, { from: ticket.priority, to });
  await repo.audit(actor.sub, "ticket.priority", { ticketId: ticket.id, from: ticket.priority, to });
  const after = await getTicket(ticket.id);
  await notify.ticketEvent("priority", after, { actorId: actor.sub, from: ticket.priority });
  return after;
}

async function reopen({ ticket, actor, note }) {
  if (ticket.status !== "resolved") throw new HttpError(409, "invalid_transition", "only a resolved ticket can be reopened (closed tickets are final)");
  const policy = await db.get("SELECT * FROM sla_policies WHERE priority = ?", [ticket.priority]);
  const t = now();
  await touch(ticket.id, { status: ticket.assignee_id ? "in_progress" : "new", resolved_at: null, resolution_code: null,
    resolve_due: addMin(t, policy.resolve_minutes), resolve_breached: 0, resolve_warned: 0 });
  await addEvent(ticket.id, actor.sub, "reopened", "public", note ? `Reopened: ${note}` : "Reopened", {});
  await repo.audit(actor.sub, "ticket.reopen", { ticketId: ticket.id });
  return getTicket(ticket.id);
}

// ------------------------------------------------------------ SLA sweep
async function slaSweep(at = new Date()) {
  const t = at.getTime(); const out = { warned: 0, responseBreaches: 0, resolveBreaches: 0, escalated: 0, autoClosed: 0 };
  const running = await db.all(`SELECT * FROM tickets WHERE status IN ('new','assigned','in_progress') AND paused_at IS NULL`);
  for (const k of running) {
    let cur = k; let escalatedNow = false;
    const total = ms(k.resolve_due) - ms(k.created_at);
    if (!k.resolve_warned && !k.resolve_breached && t - ms(k.created_at) > total * 0.8 && t <= ms(k.resolve_due)) {
      await touch(k.id, { resolve_warned: 1 });
      await addEvent(k.id, null, "sla_warning", "internal", "80% of the resolution time has elapsed");
      await notify.ticketEvent("warning", await getTicket(k.id));
      out.warned++;
    }
    if (!k.first_response_at && !k.response_breached && t > ms(k.response_due)) {
      await touch(k.id, { response_breached: 1 });
      await addEvent(k.id, null, "sla_breach", "internal", "Response SLA breached", { kind: "response" });
      await repo.audit("system", "ticket.sla_breach", { ticketId: k.id, kind: "response" });
      await notify.ticketEvent("breach", await getTicket(k.id), { what: "first reply" });
      out.responseBreaches++;
      if (cur.tier < 3) { cur = await escalate({ ticket: cur, actor: null, reason: "Auto-escalated: response SLA breached", auto: true }); out.escalated++; escalatedNow = true; }
    }
    if (!k.resolve_breached && t > ms(k.resolve_due)) {
      await touch(k.id, { resolve_breached: 1 });
      await addEvent(k.id, null, "sla_breach", "internal", "Resolution SLA breached", { kind: "resolve" });
      await repo.audit("system", "ticket.sla_breach", { ticketId: k.id, kind: "resolve" });
      await notify.ticketEvent("breach", await getTicket(k.id), { what: "fix time" });
      out.resolveBreaches++;
      if (!escalatedNow && cur.tier < 3 && ["new", "assigned", "in_progress"].includes((await getTicket(k.id)).status)) {
        cur = await escalate({ ticket: await getTicket(k.id), actor: null, reason: "Auto-escalated: resolution SLA breached", auto: true }); out.escalated++;
      }
    }
  }
  // Resolved tickets nobody confirmed are closed after 72h; closed is final.
  const resolved = await db.all("SELECT * FROM tickets WHERE status = 'resolved'");
  for (const k of resolved) {
    if (t - ms(k.resolved_at) > AUTO_CLOSE_HOURS * 3600000) {
      await touch(k.id, { status: "closed", closed_at: at.toISOString() });
      await addEvent(k.id, null, "auto_closed", "public", `Closed automatically after ${AUTO_CLOSE_HOURS} hours with no reply`);
      out.autoClosed++;
    }
  }
  return out;
}

// Machine-raised tickets (e.g. every internet link down). One open ticket per
// property + category, so a flapping alarm never floods the queue.
async function raiseMonitoringTicket({ propertyId, category, title, description, priority = "P1" }) {
  const existing = await db.get(
    `SELECT id FROM tickets WHERE property_id = ? AND category = ? AND channel = 'monitoring' AND status IN ('new','assigned','in_progress','pending_customer')`,
    [propertyId, category]);
  if (existing) return { ticket: await getTicket(existing.id), created: false };
  return { ticket: await createTicket({ propertyId, category, title, description, priority, channel: "monitoring", requesterId: null }), created: true };
}

async function openRows({teamIds,propertyId,dispatched=[]}){
  const args=[...OPEN];
  const inList=(key,ids)=>{args.push(...ids);return key+" IN ("+ids.map(()=>"?").join(",")+")";};
  let where="status IN ("+OPEN.map(()=>"?").join(",")+")";
  if(propertyId){where+=" AND property_id=?";args.push(propertyId);}
  if(teamIds){
    const clauses=[];
    if(teamIds.length)clauses.push(inList("team_id",teamIds));
    if(dispatched.length)clauses.push(inList("id",dispatched));
    if(!clauses.length)return [];
    where+=" AND ("+clauses.join(" OR ")+")";
  }
  return db.all("SELECT id,number,title,room_id,requester_id,team_id,tier,property_id,priority,status,created_at,first_response_at,paused_at,response_due,resolve_due FROM tickets WHERE "+where,args);
}
async function stats(options){return countOpen(await openRows(options));}
function countOpen(rows){
  const by = { P1: 0, P2: 0, P3: 0, P4: 0 }; let breached = 0, atRisk = 0, unassigned = 0;
  for (const r of rows) { by[r.priority]++; const s = slaState(r); if (s === "breached") breached++; if (s === "at_risk") atRisk++; if (r.status === "new") unassigned++; }
  return { open: rows.length, unassigned, breached, atRisk, byPriority: by };
}

// ------------------------------------------------------------ dispatch (Maiki technicians)
/** Send a Maiki technician to this ticket's property. Replaces any earlier dispatch on the ticket. */
async function dispatch({ ticket, actor, technician, note }) {
  const before = userstate.dispatchOf(ticket.id);
  if (before && before.technicianId === technician.id) throw new HttpError(409, "already_dispatched", `${technician.name} is already on this job`);
  if (before) await endDispatch(ticket, actor, "reassigned");
  const at = now();
  await db.run("INSERT INTO dispatches (id, ticket_id, property_id, technician_id, dispatched_by, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [id("dsp"), ticket.id, ticket.property_id, technician.id, actor.sub, note || "", at]);
  const by = await repo.findUser(actor.sub);
  userstate.addDispatch({ ticketId: ticket.id, propertyId: ticket.property_id, technicianId: technician.id, technicianName: technician.name, since: new Date(at).toISOString(), byName: by ? by.name : null, onWayAt: null, arrivedAt: null });
  const fields = { assignee_id: technician.id, ...markFirstResponse(ticket) };
  if (["new", "assigned"].includes(ticket.status)) fields.status = "assigned";
  await touch(ticket.id, fields);
  await addEvent(ticket.id, actor.sub, "assigned", "public", `${technician.name} (Maiki technician) was sent to ${propnames.name(ticket.property_id) || "the property"}`, { assigneeId: technician.id, dispatch: true });
  if (note) await addEvent(ticket.id, actor.sub, "internal_note", "internal", note);
  await repo.audit(actor.sub, "ticket.dispatched", { ticketId: ticket.id, number: ticket.number, technicianId: technician.id, propertyId: ticket.property_id });
  const after = await getTicket(ticket.id);
  await notify.ticketEvent("assigned", after, { actorId: actor.sub, version: id("v") });
  return after;
}
/** End the dispatch on a ticket (job done, handed on, or recalled). The technician loses the property at once. */
async function endDispatch(ticket, actor, reason) {
  const d = userstate.dispatchOf(ticket.id); if (!d) return false;
  await db.run("UPDATE dispatches SET ended_at = ?, end_reason = ? WHERE ticket_id = ? AND ended_at IS NULL", [now(), reason, ticket.id]);
  userstate.endDispatch(ticket.id);
  await repo.audit(actor.sub, reason === "recalled" ? "ticket.recalled" : "ticket.dispatch_ended", { ticketId: ticket.id, number: ticket.number, technicianId: d.technicianId, reason });
  return true;
}
const PROGRESS = {
  on_the_way: { col: "on_way_at", key: "onWayAt", text: "On my way.", says: (n, where) => `${n} is on the way to ${where}` },
  arrived: { col: "arrived_at", key: "arrivedAt", text: "Arrived. Working on it now.", says: (n, where) => `${n} has arrived at ${where}` },
};
/**
 * The dispatched technician says they set off / arrived. Recorded on the dispatch (shown on the ticket), added to
 * the ticket's history, and the person who sent them plus the property's front desk and managers are told.
 * Arriving also starts the work when the job allows it.
 */
async function progress({ ticket, actor, step }) {
  const p = PROGRESS[step];
  if (!p) throw new HttpError(400, "invalid_request", "step must be on_the_way or arrived");
  const d = userstate.dispatchOf(ticket.id);
  if (!d || d.technicianId !== actor.sub) throw new HttpError(403, "forbidden", "only the technician sent to this job can say this");
  const at = now();
  await db.run(`UPDATE dispatches SET ${p.col} = ? WHERE ticket_id = ? AND ended_at IS NULL`, [at, ticket.id]);
  userstate.addDispatch({ ...d, [p.key]: new Date(at).toISOString() }); // a refresh reading at this moment keeps this
  await addEvent(ticket.id, actor.sub, "comment", "public", p.text, { progress: step });
  if (step === "arrived" && (TRANSITIONS[ticket.status] || []).includes("in_progress")) {
    try { await changeStatus({ ticket: await getTicket(ticket.id), actor, to: "in_progress" }); } catch (e) { if (!(e instanceof HttpError)) throw e; }
  }
  const row = await db.get("SELECT dispatched_by FROM dispatches WHERE ticket_id = ? AND ended_at IS NULL", [ticket.id]);
  const reception = (await db.all("SELECT id FROM users WHERE property_id = ? AND role IN ('frontdesk','manager') AND disabled_at IS NULL", [ticket.property_id])).map((r) => r.id);
  const roomNo = ticket.room_id ? String(ticket.room_id).split("_").pop() : null;
  await require("../lib/inbox").add([row && row.dispatched_by, ...reception].filter((u) => u && u !== actor.sub), {
    propertyId: ticket.property_id, kind: "tech_" + step, ticketId: ticket.id, dedupeKey: `${step}:${ticket.id}:${d.since}`,
    title: `${p.says(d.technicianName, roomNo ? "room " + roomNo : propnames.name(ticket.property_id) || "the property")} (${ticket.number})`,
  });
  await repo.audit(actor.sub, "ticket.progress", { ticketId: ticket.id, step });
  return getTicket(ticket.id);
}

async function recall({ ticket, actor }) {
  const d = userstate.dispatchOf(ticket.id);
  if (!d) throw new HttpError(409, "not_dispatched", "no technician is dispatched to this job");
  await endDispatch(ticket, actor, "recalled");
  await touch(ticket.id, { assignee_id: null, ...(ticket.status === "assigned" ? { status: "new" } : {}) });
  await addEvent(ticket.id, actor.sub, "assigned", "public", `${d.technicianName} was called back; the job is waiting for someone`, { assigneeId: null, recall: true });
  await require("../lib/inbox").add([d.technicianId], { propertyId: ticket.property_id, kind: "recalled", ticketId: ticket.id,
    title: `Called back from ${ticket.number} at ${propnames.name(ticket.property_id) || "the property"}: you no longer need to go.` });
  return getTicket(ticket.id);
}

module.exports = {
  dispatch, recall, endDispatch, progress, addSystemNote,
  PRIORITIES, CATEGORIES, CHANNELS, STATUSES, RESOLUTION_CODES, TRANSITIONS, OPEN, AUTO_CLOSE_HOURS,
  seedSupportIfEmpty, membershipsOf, listTeams, getTeam, accessFor, whyNotMember, membersOfTeam, setMember, removeMember, pruneMemberships,
  createTicket, getTicket, getTicketByNumber, listTickets, timeline, shape, sortByUrgency, slaState,openRows,countOpen,
  addComment, addPhoto, getAttachment, assign, changeStatus, escalate, changePriority, reopen, slaSweep, stats, raiseMonitoringTicket,
};
