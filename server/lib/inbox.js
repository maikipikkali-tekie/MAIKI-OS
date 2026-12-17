// The in-app inbox (the bell). Every alert that goes to a person also lands here, whatever their SMS /
// WhatsApp setting, so nothing is missed by someone who has no phone on file. Rows carry the property they
// are about, so property isolation (RLS) applies to them like every other property row.
const db = require("../db/connection");
const { id } = require("./ids");

const KEEP_DAYS = 60;
const MAX_LIST = 50;
const short = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

/**
 * Add one item for each user in `userIds` (duplicates and the actor are skipped by the caller).
 * Never throws: an inbox problem must never break the action that caused it.
 */
async function add(userIds, { propertyId = null, kind, title, body = "", link = null, ticketId = null, dedupeKey = null }) {
  const at = new Date().toISOString();
  for (const userId of [...new Set(userIds)].filter(Boolean)) {
    try {
      // Maiki technicians belong to no property and lose a property when their dispatch ends; their own
      // messages (the same text as their SMS) stay readable to them, so their rows carry no property.
      const u = await db.get("SELECT role FROM users WHERE id = ?", [userId]);
      if (!u) continue;
      const pid = u.role === "technician" ? null : propertyId;
      await db.run(`INSERT INTO inbox (id, user_id, property_id, kind, title, body, link, ticket_id, dedupe_key, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id("inb"), userId, pid, short(kind, 40), short(title, 140), short(body, 400), link, ticketId, dedupeKey ? short(dedupeKey, 200) : null, at]);
      try { require("./events").publish({ type: "inbox", userId, propertyId: pid }); } catch { /* live updates are optional */ }
      // And to their phone, if they allowed alerts. Only the title travels (never a guest's own words);
      // the phone opens the app to see more. Not awaited: a slow push service never slows the action.
      require("./webpush").notify(userId, { title: "Maiki", body: title, url: pushUrl(u.role, { link, ticketId }), tag: ticketId || kind, urgent: URGENT.test(kind) });
    } catch (e) {
      if (!(dedupeKey && /unique|duplicate/i.test(e.message))) console.error("[inbox] could not add:", e.message);
    }
  }
}

const URGENT = /assigned|dispatch|escalat|breach|security|p1/i;
/** Where tapping the alert opens: technicians go to the job in their app, everyone else to the portal page. */
function pushUrl(role, { link, ticketId }) {
  if (role === "technician") return ticketId ? `/tech#/job/${ticketId}` : "/tech";
  if (ticketId && !link) return `/#/ticket/${ticketId}`;
  return typeof link === "string" && link.startsWith("#/") ? "/" + link : "/";
}

const shape = (r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, link: r.link, ticketId: r.ticket_id, propertyId: r.property_id,
  at: new Date(r.created_at).toISOString(), read: !!r.read_at });

/** A person's newest items (unreadOnly: only unread) and their unread count. */
async function list(userId, { unreadOnly = false, limit = MAX_LIST } = {}) {
  const rows = await db.all(`SELECT * FROM inbox WHERE user_id = ? ${unreadOnly ? "AND read_at IS NULL" : ""} ORDER BY created_at DESC LIMIT ?`,
    [userId, Math.min(Math.max(1, limit | 0), MAX_LIST)]);
  const c = await db.get("SELECT COUNT(*) AS n FROM inbox WHERE user_id = ? AND read_at IS NULL", [userId]);
  return { items: rows.map(shape), unread: Number((c || {}).n || 0) };
}

/** Mark some (ids) or all of a person's items read. Only ever touches that person's own rows. */
async function markRead(userId, ids) {
  const at = new Date().toISOString();
  if (ids === "all") return (await db.run("UPDATE inbox SET read_at = ? WHERE user_id = ? AND read_at IS NULL", [at, userId])).changes;
  let n = 0;
  for (const i of ids.slice(0, 100)) n += (await db.run("UPDATE inbox SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL", [at, i, userId])).changes;
  return n;
}

/** Drop items older than KEEP_DAYS (run from the background sweep, in system scope). */
async function prune(now = new Date()) {
  const cutoff = new Date(now.getTime() - KEEP_DAYS * 86400000).toISOString();
  return (await db.run("DELETE FROM inbox WHERE created_at < ?", [cutoff])).changes;
}

module.exports = { add, list, markRead, prune, KEEP_DAYS };
