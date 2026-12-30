// Money helpers shared by the finance routes and the nightly sweep: amounts in cents, day keys in property time,
// locking an invoice before it is paid, posting an entry, and billing nightly stays (sweep: each night is charged
// once, by its billing key, so running it twice never bills twice).
const db = require("./connection");
const repo = require("./repository");
const { id } = require("../lib/ids");
const { HttpError } = require("../lib/errors");
const tenant = require("../lib/tenant");
const conflict = (msg) => {
  throw new HttpError(409, "finance_conflict", msg);
};
const invalid = (msg) => {
  throw new HttpError(400, "invalid_request", msg);
};
const { day, next, nights } = require("../lib/billingDates");
const cents = (v) => Math.round(Number(v) * 100);
function money(amount) {
  if (typeof amount !== "number" || !(amount > 0 && amount < 1e10) || cents(amount) / 100 !== amount)
    invalid("Enter a positive KES amount with up to two decimal places");
  return amount;
}
function publish(propertyId, roomNumber) {
  require("../lib/events").publish({ type: "room", propertyId, roomNumber, change: "finance" });
}
const lockSuffix = () => (db.driver === "postgres" ? " FOR UPDATE" : "");
async function lockedInvoice(invoiceId) {
  const inv = await db.get("SELECT * FROM invoices WHERE id=?" + lockSuffix(), [invoiceId]);
  if (!inv) throw new HttpError(404, "not_found");
  return inv;
}
async function pending(invoiceId) {
  return db.get("SELECT id FROM payment_attempts WHERE invoice_id=? AND status IN ('initiated','pending')", [invoiceId]);
}
async function entry(pid, stayId, invoiceId, kind, method, reference, amount, reason, by) {
  const entryId = id("entry");
  await db.run(
    `INSERT INTO stay_entries(id,property_id,stay_id,invoice_id,kind,method,reference,amount,reason,created_by,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    [entryId, pid, stayId, invoiceId, kind, method, reference, amount, reason, by, new Date().toISOString()],
  );
  return entryId;
}

async function bill(stay, now = Date.now()) {
  const { start, last, count } = nights(stay, now);
  if (!count) return 0;
  for (let n = 0; n < count; n++) {
    const d = next(start, n);
    await charge(stay, "night/" + d, "Accommodation · " + d);
  }
  await db.run("UPDATE room_stays SET billed_through=? WHERE id=?", [last, stay.id]);
  return count;
}
async function charge(stay, key, label) {
  const invoiceId = id("inv");
  await db.run(
    `INSERT INTO invoices(id,property_id,room_id,stay_id,category,amount,description,status,created_by,billing_key)
    VALUES(?,?,?,?,'room_charge',?,?,'pending',?,?)`,
    [invoiceId, stay.property_id, stay.room_id, stay.id, stay.billing_amount, label, stay.billing_by, key],
  );
  return invoiceId;
}
async function sweep() {
  const yesterday = next(day(Date.now()), -1);
  const rows = await db.all(
    `SELECT s.id,s.property_id,s.room_id,r.number FROM room_stays s JOIN rooms r ON r.id=s.room_id
    WHERE s.status='in_house' AND s.billing_mode='nightly' AND s.billed_through<?`,
    [yesterday],
  );
  for (const row of rows) {
    try {
      await tenant.narrow(row.property_id, async () => {
        const count = await db.atomic(async () => {
          await require("./stays").lock(row.room_id);
          const stay = await require("./stays").active(row.room_id);
          return stay?.id === row.id && stay.billing_mode === "nightly" ? bill(stay) : 0;
        });
        if (count) {
          publish(row.property_id, row.number);
          await repo.audit("system", "finance.nightly", { propertyId: row.property_id, stayId: row.id, count });
        }
      });
    } catch (e) {
      console.error("[nightly]", row.id, e.message);
    }
  }
}
module.exports = { day, next, cents, money, invalid, conflict, publish, lockedInvoice, pending, entry, nights, bill, charge, sweep };
