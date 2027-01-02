// Shared database work used across the server: the demo seed, users, the audit trail (repo.audit: every sensitive
// action, hash-chained and sealed, lib/auditchain.js), invoices and payments, internet links, rooms and maintenance.
const db = require("./connection");
const { id } = require("../lib/ids");

// ============================================================ Seeding
/** A clean production start: no demo property, people or secrets, only the platform admin who sets everything up.
 *  Its first password is MAIKI_SEED_PASSWORD (or printed once) and must be changed at the first sign-in. */
async function seedAdminIfEmpty() {
  const any = await db.get("SELECT COUNT(*) AS n FROM users WHERE role <> 'guest'");
  if (Number(any.n) > 0) return false;
  await db.run("INSERT INTO users (id, role, name, property_id) VALUES (?, ?, ?, ?)", ["u_admin", "admin", "Platform Admin", null]);
  console.log("[db] clean start: created the platform admin (u_admin). Add properties and people from the portal.");
  return true;
}

async function seedIfEmpty() {
  const existing = await db.get("SELECT id FROM properties WHERE id = ?", ["prop_kilimani"]);
  if (existing) return false;

  await db.run("INSERT INTO properties (id, name, kind, city, address) VALUES (?, ?, ?, ?, ?)", ["prop_kilimani", "Kilimani Residence", "serviced_apartments", "Nairobi", "Kilimani"]);
  await db.run(
    "INSERT INTO property_secrets (property_id, mpesa_webhook_secret, airtel_webhook_secret) VALUES (?, ?, ?)",
    ["prop_kilimani", "sim-mpesa-secret-kilimani", "sim-airtel-secret-kilimani"]
  );

  const users = [
    ["u_admin", "admin", "Platform Admin", null],
    ["u_manager", "manager", "Amina (Property Manager)", "prop_kilimani"],
    ["u_frontdesk", "frontdesk", "Brian (Front Desk)", "prop_kilimani"],
    ["u_technician", "technician", "Joel (Technician)", null], // Maiki field technician: dispatched to properties per job
    ["u_housekeeping", "housekeeping", "Grace (Housekeeping)", "prop_kilimani"],
  ];
  for (const u of users) {
    await db.run("INSERT INTO users (id, role, name, property_id) VALUES (?, ?, ?, ?)", u);
  }

  const links = [
    ["isp_safaricom", "prop_kilimani", "safaricom", "Safaricom Home Fibre", 1],
    ["isp_starlink", "prop_kilimani", "starlink", "Starlink", 0],
    ["isp_faiba", "prop_kilimani", "faiba", "Faiba (JTL)", 0],
  ];
  for (const l of links) {
    await db.run("INSERT INTO isp_links (id, property_id, provider, label, is_primary) VALUES (?, ?, ?, ?, ?)", l);
  }

  console.log("[db] seed data inserted (property, users, isp links)");
  return true;
}

// ============================================================ Users
async function findUser(userId) {
  return db.get("SELECT * FROM users WHERE id = ?", [userId]);
}

// ============================================================ Audit
// Every entry records when (UTC), who (ID plus the name and role they had at the time) and, for actions
// made through the API, which machine: network address, a readable device name, the raw browser string
// and the per-browser device ID. Background jobs ("system") have no machine.
const reqctx = require("../lib/reqctx");

async function actorSnapshot(actorId) {
  if (!actorId || actorId === "system") return { name: "System", role: "system" };
  if (actorId === "unknown") return { name: null, role: null };
  if (actorId.startsWith("guest_")) return { name: "Guest", role: "guest" };
  const u = await db.get("SELECT name, role FROM users WHERE id = ?", [actorId]);
  return u ? { name: u.name, role: u.role } : { name: null, role: null };
}

async function audit(actorId, action, details) {
  const entry = { id: id("audit"), actorId, action, details, timestamp: Date.now() };
  const ctx = reqctx.current() || {};
  const who = await actorSnapshot(actorId);
  // Chained: each row carries the hash of the one before it, so later tampering shows up.
  await require("../lib/auditchain").append({
    id: entry.id, actor_id: actorId, action, details: JSON.stringify(details || {}), timestamp: new Date(entry.timestamp).toISOString(),
    actor_name: who.name, actor_role: who.role, ip: ctx.ip || null, device: ctx.device || null, user_agent: ctx.userAgent || null, device_id: ctx.deviceId || null,
  });
  // Threat detectors read every audited action; a detector failure never breaks the action itself.
  try {
    await require("../lib/threats").observe({ actorId, action, details: details || {}, actorRole: who.role, ip: ctx.ip || null, device: ctx.device || null, deviceId: ctx.deviceId || null });
  } catch (e) { console.error("[threats]", e); }
  // Other apps that asked to hear about this kind of action get it queued (lib/webhooks.js); never breaks the action.
  await require("../lib/webhooks").fromAudit(action, details || {});
  return entry;
}

/**
 * Newest first. Filters: actor (exact user ID), action (prefix, e.g. "auth." or "ticket.status"),
 * q (text in the action, actor, name, address, device or device ID), since / until (ISO dates).
 */
async function listAuditLog(limit = 100, filters = {}) {
  const where = [], args = [];
  if (filters.actor) { where.push("a.actor_id = ?"); args.push(filters.actor); }
  const esc = (v) => v.replace(/[\\%_]/g, (c) => "\\" + c); // match % and _ literally
  if (filters.action) { where.push("a.action LIKE ? ESCAPE '\\'"); args.push(esc(filters.action) + "%"); }
  if (filters.q) {
    const like = "%" + esc(filters.q.toLowerCase()) + "%";
    where.push(["LOWER(a.action)", "LOWER(a.actor_id)", "LOWER(COALESCE(a.actor_name, u.name, ''))", "LOWER(COALESCE(a.ip, ''))", "LOWER(COALESCE(a.device, ''))", "LOWER(COALESCE(a.device_id, ''))"]
      .map((c) => `${c} LIKE ? ESCAPE '\\'`).join(" OR ").replace(/^/, "(") + ")");
    args.push(like, like, like, like, like, like);
  }
  if (filters.since) { where.push("a.timestamp >= ?"); args.push(filters.since); }
  if (filters.until) { where.push("a.timestamp < ?"); args.push(filters.until); }
  args.push(limit);
  // Entries from before names were recorded borrow the account's current name.
  const rows = await db.all(
    `SELECT a.id, a.actor_id, a.action, a.details, a.timestamp, a.ip, a.device, a.user_agent, a.device_id,
            COALESCE(a.actor_name, u.name) AS actor_name, COALESCE(a.actor_role, u.role) AS actor_role
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY a.timestamp DESC LIMIT ?`,
    args
  );
  return rows.map((r) => ({
    ...r,
    timestamp: r.timestamp instanceof Date ? r.timestamp.toISOString() : r.timestamp,
    details: typeof r.details === "string" ? JSON.parse(r.details || "{}") : r.details || {}, // JSONB arrives parsed on Postgres
  }));
}

// ============================================================ Invoices
async function createInvoice({ propertyId, roomId, stayId, category, amount, description, createdBy }) {
  const invoiceId = id("inv");
  await db.run(
    `INSERT INTO invoices (id, stay_id, property_id, room_id, category, amount, description, status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [invoiceId, stayId || null, propertyId, roomId || null, category, amount, description || "", createdBy]
  );
  return getInvoice(invoiceId);
}

async function getInvoice(invoiceId) {
  const invoice = await db.get("SELECT * FROM invoices WHERE id = ?", [invoiceId]);
  if (!invoice) return null;
  const attempts = await db.all(
    "SELECT * FROM payment_attempts WHERE invoice_id = ? ORDER BY created_at ASC",
    [invoiceId]
  );
  return { invoice, attempts };
}

async function setInvoiceStatus(invoiceId, status) {
  await db.run("UPDATE invoices SET status = ? WHERE id = ?", [status, invoiceId]);
}

async function getPropertySecret(propertyId, provider) {
  const row = await db.get("SELECT * FROM property_secrets WHERE property_id = ?", [propertyId]);
  if (!row) return null;
  return provider === "mpesa" ? row.mpesa_webhook_secret : row.airtel_webhook_secret;
}

// ============================================================ Payments
async function createPaymentAttempt({ invoiceId, provider, phoneLast4, initiatedBy }) {
  const attemptId = id("pay");
  await db.run(
    `INSERT INTO payment_attempts (id, invoice_id, provider, phone_last4, status, initiated_by)
     VALUES (?, ?, ?, ?, 'initiated', ?)`,
    [attemptId, invoiceId, provider, phoneLast4, initiatedBy]
  );
  await setInvoiceStatus(invoiceId, "pending");
  return attemptId;
}

async function getPaymentAttempt(attemptId) {
  return db.get("SELECT * FROM payment_attempts WHERE id = ?", [attemptId]);
}

// Idempotent by design: providerReference carries a UNIQUE constraint at
// the schema level, so even if application logic somehow allowed a second
// call for the same reference, the database itself is the last line of
// defense against a duplicate charge being recorded.
async function settlePaymentAttempt({ attemptId, providerReference, status, invoiceId }) {
  const already = await db.get("SELECT * FROM payment_attempts WHERE provider_reference = ?", [providerReference]);
  if (already) {
    return { alreadyProcessed: true, attempt: already };
  }
  await db.run(
    "UPDATE payment_attempts SET status = ?, provider_reference = ? WHERE id = ?",
    [status, providerReference, attemptId]
  );
  await setInvoiceStatus(invoiceId, status === "success" ? "paid" : "failed");
  return { alreadyProcessed: false };
}

async function logWebhook({ provider, rawPayloadHash, invoiceId, processed }) {
  await db.run(
    "INSERT INTO payment_webhook_log (id, provider, raw_payload_hash, invoice_id, processed) VALUES (?, ?, ?, ?, ?)",
    [id("wh"), provider, rawPayloadHash, invoiceId || null, processed ? 1 : 0]
  );
}

/** True when a callback with exactly these bytes was already accepted (replay). */
async function webhookSeen(rawPayloadHash) {
  return !!(await db.get("SELECT 1 AS x FROM payment_webhook_log WHERE raw_payload_hash = ? AND processed = TRUE LIMIT 1", [rawPayloadHash]));
}

async function listTransactions(propertyId, limit = 50) {
  return db.all(
    `SELECT pa.*, i.category AS invoice_category, i.amount AS amount, i.room_id AS room_id
     FROM payment_attempts pa
     JOIN invoices i ON i.id = pa.invoice_id
     WHERE i.property_id = ?
     ORDER BY pa.created_at DESC
     LIMIT ?`,
    [propertyId, limit]
  );
}

// ============================================================ Network
async function listIspLinks(propertyId) {
  return db.all("SELECT * FROM isp_links WHERE property_id = ?", [propertyId]);
}

async function getIspLink(linkId) {
  return db.get("SELECT * FROM isp_links WHERE id = ?", [linkId]);
}

async function insertReading(reading) {
  await db.run(
    `INSERT INTO isp_readings (isp_link_id, latency_ms, packet_loss_pct, throughput_down_mbps, throughput_up_mbps, status)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [reading.ispLinkId, reading.latencyMs, reading.packetLossPct, reading.throughputDownMbps, reading.throughputUpMbps, reading.status]
  );
}

async function readingsHistory(linkId, limit = 12) {
  return db.all(
    "SELECT * FROM isp_readings WHERE isp_link_id = ? ORDER BY timestamp DESC LIMIT ?",
    [linkId, limit]
  );
}

async function setPrimaryLink(propertyId, linkId) {
  await db.run("UPDATE isp_links SET is_primary = FALSE WHERE property_id = ?", [propertyId]);
  await db.run("UPDATE isp_links SET is_primary = TRUE WHERE id = ?", [linkId]);
}

async function recordFailover({ propertyId, fromLinkId, toLinkId, trigger, triggeredBy, reason }) {
  const eventId = id("fo");
  await db.run(
    `INSERT INTO failover_events (id, property_id, from_link_id, to_link_id, trigger, triggered_by, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [eventId, propertyId, fromLinkId || null, toLinkId, trigger, triggeredBy, reason || ""]
  );
  return eventId;
}

async function listFailoverHistory(propertyId, limit = 50) {
  return db.all(
    `SELECT f.*, u.name AS triggered_by_name FROM failover_events f LEFT JOIN users u ON u.id = f.triggered_by
      WHERE f.property_id = ? ORDER BY f.timestamp DESC LIMIT ?`,
    [propertyId, limit]
  );
}


// ============================================================ Rooms
// 4 floors x 10 rooms = 40 rooms, matching the front-end mock property.
// No guest names are stored on a room row: data minimization per the
// security standard. Occupancy is a status, not a person record.
async function seedRoomsIfEmpty(propertyId) {
  const existing = await db.get("SELECT COUNT(*) AS c FROM rooms WHERE property_id = ?", [propertyId]);
  if (Number(existing.c) > 0) return false;
  for (let floor = 1; floor <= 4; floor++) {
    for (let i = 1; i <= 10; i++) {
      const number = `${floor}${String(i).padStart(2, "0")}`;
      let status = "occupied";
      if (i % 9 === 0) status = "vacant";
      else if (i % 6 === 0) status = "cleaning";
      if (number === "203") status = "maintenance";
      await db.run(
        "INSERT INTO rooms (id, property_id, number, floor, status) VALUES (?, ?, ?, ?, ?)",
        [`room_${propertyId}_${number}`, propertyId, number, floor, status]
      );
    }
  }
  await db.run("INSERT INTO room_stays(id, property_id, room_id, status, created_at) SELECT 'seed_' || id, property_id, id, 'in_house', created_at FROM rooms WHERE property_id = ? AND status = 'occupied'", [propertyId]);
  await fillDemoStays(propertyId);
  console.log("[db] seeded 40 rooms");
  return true;
}

// Made-up guests for the demo property's in-house stays, so the stay desk, calendar and Exceptions look like a real
// property: a name, how many people, when they arrived (1 to 9 days ago, at 14:00 Nairobi) and when they leave (2 to 14
// days ahead, at 10:00 Nairobi). No billing, so no invoices appear. Demo only (MAIKI_SEED=demo); it fills in only the
// seeded stays (seed_…, or legacy_… in demo databases older than migration 031) that still have no guest and no dates, so
// an existing demo database gets them once and nothing else changes. A check-in time already recorded is kept.
const DEMO_GUESTS = ["Achieng Otieno", "Brian Mwangi", "Njeri Kariuki", "David Kiprop", "Faith Wambui", "Hassan Abdi",
  "Mercy Chebet", "Kevin Omondi", "Grace Nyambura", "Samuel Mutua", "Aisha Mohamed", "Peter Kamau", "Lucy Akinyi",
  "James Njoroge", "Ruth Jepkosgei", "Daniel Ouma", "Esther Wairimu", "Joseph Kiplagat", "Mary Atieno", "Tom Maina",
  "Zawadi Mwende", "Collins Barasa", "Irene Moraa", "Victor Langat", "Sharon Adhiambo", "Paul Gitau", "Janet Nekesa",
  "Ali Hassan", "Caroline Muthoni", "Eric Kibet", "Agnes Wanjiku", "Moses Odhiambo"];
async function fillDemoStays(propertyId) {
  const rows = await db.all(`SELECT s.id, s.checked_in_at, r.number FROM room_stays s JOIN rooms r ON r.id = s.room_id
    WHERE s.property_id = ? AND (s.id LIKE 'seed_%' OR s.id LIKE 'legacy_%') AND s.status = 'in_house' AND s.resident IS NULL AND s.arrival_at IS NULL AND s.departure_at IS NULL
    ORDER BY r.number`, [propertyId]);
  const DAY = 86400000, today = Date.parse(new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10) + "T00:00:00+03:00");
  let i = 0;
  for (const s of rows) {
    const n = Number(s.number) || i;
    const arrival = s.checked_in_at instanceof Date ? s.checked_in_at.toISOString() // PostgreSQL gives a Date
      : s.checked_in_at ? new Date(Date.parse(String(s.checked_in_at).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(s.checked_in_at)) ? "" : "Z"))).toISOString()
      : new Date(today - (1 + (n % 9)) * DAY + 14 * 3600000).toISOString();
    const departure = new Date(today + (2 + ((n * 7) % 13)) * DAY + 10 * 3600000).toISOString();
    await db.run("UPDATE room_stays SET resident = ?, guests = ?, arrival_at = ?, checked_in_at = ?, departure_at = ? WHERE id = ?",
      [DEMO_GUESTS[i % DEMO_GUESTS.length], 1 + (n % 3 === 0 ? 1 : 0), arrival, arrival, departure, s.id]);
    i++;
  }
  return rows.length;
}

async function listRooms(propertyId) {
  return db.all("SELECT * FROM rooms WHERE property_id = ? ORDER BY number ASC", [propertyId]);
}

async function getProperty(propertyId) {
  return db.get("SELECT * FROM properties WHERE id = ?", [propertyId]);
}

async function getRoom(roomId) {
  return db.get("SELECT * FROM rooms WHERE id = ?", [roomId]);
}

async function setRoomStatus(roomId, status) {
  await db.run("UPDATE rooms SET status = ?, status_changed_at = ? WHERE id = ?", [status, new Date().toISOString(), roomId]);
}

async function occupancySummary(propertyId) {
  return db.all("SELECT status, COUNT(*) AS count FROM rooms WHERE property_id = ? GROUP BY status", [propertyId]);
}

// ============================================================ Maintenance
async function createMaintenance({ propertyId, roomId, title, description, priority, createdBy, publish = true }) {
  const reqId = id("mnt");
  await db.run(
    `INSERT INTO maintenance_requests (id, property_id, room_id, title, description, priority, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [reqId, propertyId, roomId, title, description || "", priority || "normal", createdBy]
  );
  // A repair is independent of occupancy. Only an explicit room block removes inventory.
  if (publish) require("../lib/events").publish({ type: "room", propertyId, roomNumber: roomId.split("_").pop(), change: "repair_logged" });
  return db.get("SELECT * FROM maintenance_requests WHERE id = ?", [reqId]);
}

async function assignMaintenance(reqId, technicianId) {
  await db.run("UPDATE maintenance_requests SET assigned_to = ?, status = 'assigned' WHERE id = ?", [technicianId, reqId]);
  return db.get("SELECT * FROM maintenance_requests WHERE id = ?", [reqId]);
}

async function resolveMaintenance(reqId) {
  const row = await db.get("SELECT * FROM maintenance_requests WHERE id = ?", [reqId]);
  if (!row) return null;
  await db.run(
    db.driver === "sqlite"
      ? "UPDATE maintenance_requests SET status = 'resolved', resolved_at = datetime('now') WHERE id = ?"
      : "UPDATE maintenance_requests SET status = 'resolved', resolved_at = now() WHERE id = ?",
    [reqId]
  );
  require("../lib/events").publish({ type: "room", propertyId: row.property_id, roomNumber: row.room_id.split("_").pop(), change: "repair_resolved" });
  return db.get("SELECT * FROM maintenance_requests WHERE id = ?", [reqId]);
}

async function listMaintenance(propertyId, status) {
  if (status) {
    return db.all(
      "SELECT * FROM maintenance_requests WHERE property_id = ? AND status = ? ORDER BY created_at DESC",
      [propertyId, status]
    );
  }
  return db.all("SELECT * FROM maintenance_requests WHERE property_id = ? ORDER BY created_at DESC", [propertyId]);
}

module.exports = {
  getProperty,
  seedRoomsIfEmpty, fillDemoStays, listRooms, getRoom, setRoomStatus, occupancySummary,
  createMaintenance, assignMaintenance, resolveMaintenance, listMaintenance,
  seedIfEmpty,
  seedAdminIfEmpty,
  findUser,
  audit,
  listAuditLog,
  createInvoice,
  getInvoice,
  setInvoiceStatus,
  getPropertySecret,
  createPaymentAttempt,
  getPaymentAttempt,
  settlePaymentAttempt,
  logWebhook,
  webhookSeen,
  listTransactions,
  listIspLinks,
  getIspLink,
  insertReading,
  readingsHistory,
  setPrimaryLink,
  recordFailover,
  listFailoverHistory,
};
