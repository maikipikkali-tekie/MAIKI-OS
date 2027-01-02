// Money helpers shared by the finance routes and the nightly sweep: amounts in cents, day keys in property time,
// locking an invoice before it is paid, posting an entry, and billing nightly and monthly stays (sweep: each night or
// month is charged once, by its billing key, so running it twice never bills twice).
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
const { day, next, nights, addMonths, months } = require("../lib/billingDates");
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
// Monthly rent: the months owed so far that have no invoice yet (each month posts once, by its billing key).
async function monthsDue(stay, now = Date.now()) {
  const posted = new Set((await db.all("SELECT billing_key FROM invoices WHERE stay_id=? AND billing_key LIKE 'month/%'", [stay.id])).map((r) => r.billing_key));
  return months(stay, now).filter((s) => !posted.has("month/" + s));
}
async function billMonths(stay, now = Date.now()) {
  const due = await monthsDue(stay, now);
  for (const s of due) await charge(stay, "month/" + s, "Rent · " + s + " to " + next(addMonths(s, 1), -1));
  if (due.length) await db.run("UPDATE room_stays SET billed_through=? WHERE id=?", [due[due.length - 1], stay.id]);
  return due.length;
}
async function sweep() {
  const yesterday = next(day(Date.now()), -1);
  const rows = await db.all(
    `SELECT s.id,s.property_id,s.room_id,s.billing_mode,r.number FROM room_stays s JOIN rooms r ON r.id=s.room_id
    WHERE s.status='in_house' AND ((s.billing_mode='nightly' AND s.billed_through<?) OR s.billing_mode='monthly')`,
    [yesterday],
  );
  for (const row of rows) {
    try {
      await tenant.narrow(row.property_id, async () => {
        const count = await db.atomic(async () => {
          await require("./stays").lock(row.room_id);
          const stay = await require("./stays").active(row.room_id);
          if (stay?.id !== row.id) return 0;
          return stay.billing_mode === "nightly" ? bill(stay) : stay.billing_mode === "monthly" ? billMonths(stay) : 0;
        });
        if (count) {
          publish(row.property_id, row.number);
          await repo.audit("system", row.billing_mode === "monthly" ? "finance.monthly" : "finance.nightly", { propertyId: row.property_id, stayId: row.id, count });
        }
      });
    } catch (e) {
      console.error("[nightly]", row.id, e.message);
    }
  }
}
module.exports = { day, next, cents, money, invalid, conflict, publish, lockedInvoice, pending, entry, nights, bill, charge, monthsDue, billMonths, sweep };
