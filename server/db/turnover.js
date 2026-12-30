// Turnover: who can clean, spreading new cleaning work across the cleaners on shift (without starting their clock
// for them), and the inspection check after a clean.
const db = require("./connection");
const repo = require("./repository");
const { can } = require("../lib/permissions");
const { HttpError } = require("../lib/errors");

async function cleaners(propertyId) {
  if (!can({role:"housekeeping"}, "rooms.mark_clean")) return [];
  return db.all(`SELECT u.id,u.name,b.until_at,COUNT(r.id) AS workload FROM users u
    LEFT JOIN cleaning_breaks b ON b.property_id=u.property_id AND b.cleaner_id=u.id AND b.until_at>?
    LEFT JOIN rooms r ON r.property_id=u.property_id AND r.status='cleaning'
      AND r.inspection_pending=0 AND COALESCE(r.cleaning_started_by,r.cleaning_assignee)=u.id
    WHERE u.property_id=? AND u.role='housekeeping' AND u.disabled_at IS NULL
    GROUP BY u.id,u.name,b.until_at ORDER BY COUNT(r.id), u.id`, [new Date().toISOString(),propertyId]);
}

// Balance pending work without recording a start time on the worker's behalf.
async function assign(room, requested) {
  if (requested === null) return null;
  const people = (await cleaners(room.property_id)).filter(p=>!p.until_at);
  if (requested === undefined) return people[0]?.id ?? null;
  if (!people.some(p=>p.id===requested)) throw new HttpError(400,"invalid_request","Choose an enabled housekeeper at this property");
  return requested;
}

const items = ["Bedding", "Furniture", "Fixtures", "Appliances"];
async function check(room, actor, body, now) {
  const values = body.items;
  if (!values || !items.every(key=>["ok","missing","damaged","na"].includes(values[key])))
    throw new HttpError(400,"invalid_request","Record the condition of every inventory category");
  const issues = items.filter(key=>["missing","damaged"].includes(values[key]));
  const note = typeof body.note==="string" ? body.note.trim() : "";
  if (note.length>500 || (issues.length && !note))
    throw new HttpError(400,"invalid_request","Describe any missing or damaged items in up to 500 characters");
  let repairId = null;
  if (issues.length) {
    if (!can(actor,"maintenance.create")) throw new HttpError(403,"forbidden","Maintenance reporting permission required");
    const repair = await repo.createMaintenance({
      propertyId:room.property_id, roomId:room.id, title:"Inventory · "+issues.join(", "),
      description:issues.map(k=>k+" "+values[k]).join(", ")+". "+note,
      createdBy:actor.sub, publish:false
    });
    repairId = repair.id;
  }
  return { items:Object.fromEntries(items.map(k=>[k,values[k]])), note, repairId, by:actor.sub, at:now };
}

module.exports = { cleaners, assign, check };
