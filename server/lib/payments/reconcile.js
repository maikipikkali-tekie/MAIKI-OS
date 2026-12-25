// Daily reconciliation of mobile money, per property: our records against the provider's answers.
// For the last 2 days it asks the provider again about every attempt that has no final answer yet (and settles those
// that did go through), then lists what does not add up:
//   paid_not_applied     the provider took the money but the bill is not paid
//   paid_twice           the money was taken twice for one bill: refund one
//   receipt_without_payment  a mobile-money receipt on a stay with no confirmed payment behind it
//   unconfirmed          no final answer from the provider after the check window
// Each run is kept (payment_reconciliations) for the Finance page; a run with issues tells the managers in the inbox.
// What it cannot do yet: compare with the provider's own statement (Daraja's account statement and Airtel's
// reports need their own approvals). Until then, check the totals against the statement by hand each week.
const db = require("../../db/connection");
const repo = require("../../db/repository");
const tenant = require("../tenant");
const { id } = require("../ids");
const payments = require("./index");

const WINDOW_MS = 2 * 86400000;
const nairobiDay = (t = Date.now()) => new Date(t + 3 * 3600000).toISOString().slice(0, 10);

async function run(propertyId, by = "system", now = Date.now()) {
  return tenant.narrow(propertyId, async () => {
    const since = payments.sqlTime(now - WINDOW_MS);
    const attempts = await db.all(`SELECT p.*, i.property_id, i.amount AS invoice_amount, i.status AS invoice_status, i.received
      FROM payment_attempts p JOIN invoices i ON i.id = p.invoice_id WHERE i.property_id = ? AND p.created_at >= ? ORDER BY p.created_at`, [propertyId, since]);
    let checked = 0, settled = 0;
    for (const p of attempts.filter((x) => ["pending", "initiated", "timeout"].includes(x.status) && x.adapter !== "simulator")) {
      const r = await payments.confirm(p, propertyId);
      checked++;
      if (r.status) settled++;
    }
    const fresh = await db.all(`SELECT p.*, i.amount AS invoice_amount, i.status AS invoice_status, i.received, i.stay_id
      FROM payment_attempts p JOIN invoices i ON i.id = p.invoice_id WHERE i.property_id = ? AND p.created_at >= ? ORDER BY p.created_at`, [propertyId, since]);
    const issues = [];
    const live = fresh.filter((p) => p.adapter !== "simulator");
    const byInvoice = new Map();
    for (const p of live.filter((x) => x.status === "success")) byInvoice.set(p.invoice_id, [...(byInvoice.get(p.invoice_id) || []), p]);
    for (const [invoiceId, list] of byInvoice) {
      const inv = list[0];
      if (list.length > 1) issues.push({ kind: "paid_twice", invoiceId, attempts: list.map((x) => x.id), amount: Number(inv.invoice_amount) });
      else if (inv.invoice_status !== "paid" || Number(inv.received) < Number(inv.invoice_amount)) issues.push({ kind: "paid_not_applied", invoiceId, attempts: [inv.id], amount: Number(inv.invoice_amount) });
    }
    // a single success that came in after the bill was already paid another way (cash, or another payment)
    for (const p of live.filter((x) => x.status === "success" && /paid twice/.test(x.result_desc || "")))
      if (!issues.some((i) => i.kind === "paid_twice" && i.invoiceId === p.invoice_id)) issues.push({ kind: "paid_twice", invoiceId: p.invoice_id, attempts: [p.id], amount: Number(p.invoice_amount) });
    for (const p of live.filter((x) => x.status === "timeout" || (x.status === "pending" && now - payments.ms(x.created_at) > 3600000)))
      issues.push({ kind: "unconfirmed", invoiceId: p.invoice_id, attempts: [p.id], amount: Number(p.invoice_amount) });
    const receipts = await db.all(`SELECT e.invoice_id, e.reference, e.amount FROM stay_entries e WHERE e.property_id = ? AND e.kind = 'receipt' AND e.reference LIKE 'sandbox:%' AND e.created_at >= ?`, [propertyId, new Date(now - WINDOW_MS).toISOString()]);
    for (const e of receipts) {
      const ok = fresh.some((p) => p.invoice_id === e.invoice_id && p.status === "success" && p.adapter !== "simulator");
      if (!ok) issues.push({ kind: "receipt_without_payment", invoiceId: e.invoice_id, attempts: [], amount: Number(e.amount) });
    }

    const totals = { attempts: live.length, paid: live.filter((p) => p.status === "success").length, failed: live.filter((p) => p.status === "failed").length,
      amountPaid: live.filter((p) => p.status === "success").reduce((s, p) => s + Number(p.invoice_amount), 0) };
    const row = { id: id("rec"), property_id: propertyId, day: nairobiDay(now), ran_at: new Date(now).toISOString(), checked, settled, issues: issues.length, details: JSON.stringify({ issues, totals }), ran_by: by };
    await db.run("INSERT INTO payment_reconciliations (id, property_id, day, ran_at, checked, settled, issues, details, ran_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [row.id, row.property_id, row.day, row.ran_at, row.checked, row.settled, row.issues, row.details, row.ran_by]);
    await repo.audit(by, "payment.reconciled", { propertyId, checked, settled, issues: issues.length });
    if (issues.length)
      await payments.alertFinance(propertyId, `payment:reconcile:${propertyId}:${row.day}`, "Mobile money does not add up",
        `The reconciliation for ${row.day} found ${issues.length} thing(s) to check. Open Finance, Mobile money.`);
    return { ...row, details: { issues, totals } };
  });
}

/** The newest runs for the Finance page. */
async function recent(propertyId, limit = 14) {
  const rows = await db.all("SELECT * FROM payment_reconciliations WHERE property_id = ? ORDER BY ran_at DESC LIMIT ?", [propertyId, limit]);
  return rows.map((r) => ({ ...r, details: JSON.parse(r.details) }));
}

/** Every night at about 02:30 in Nairobi, for each property with an adapter. */
function schedule() {
  const tick = async () => {
    const now = Date.now(), day = nairobiDay(now), hour = new Date(now + 3 * 3600000).getUTCHours();
    if (hour < 2) return;
    for (const { propertyId } of uniq(payments.config.configured())) {
      const done = await tenant.system(() => db.get("SELECT id FROM payment_reconciliations WHERE property_id = ? AND day = ? AND ran_by = 'system'", [propertyId, day]));
      if (!done) await run(propertyId).catch((e) => console.error("[payments] reconciliation failed:", e.message));
    }
  };
  if (!payments.config.configured().length) return;
  setInterval(() => { tick().catch(() => {}); }, 15 * 60000).unref();
}
const uniq = (list) => [...new Map(list.map((x) => [x.propertyId, x])).values()];

module.exports = { run, recent, schedule, nairobiDay };
