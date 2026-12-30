// A stay's money: its account (charges, payments, refunds, the plan for nightly or term billing), the day close
// (the cash counted against what the system says, with the difference kept), and the cost of a repair.
//   who       reading needs payments.view; posting needs rooms.front_office and payments.invoice; closing a day and
//             repair costs need a manager or admin. Every posting is audited (finance.<kind>, finance.close,
//             maintenance.cost). The room is locked while posting so two desks cannot post over each other.
const db = require("../db/connection");
const repo = require("../db/repository");
const stays = require("../db/stays");
const f = require("../db/finance");
const { requireAuth } = require("../lib/auth");
const { can } = require("../lib/permissions");
const scope = require("../lib/scope");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");
const manager = (a) => ["manager", "admin"].includes(a.role);
const forbidden = () => {
  throw new HttpError(403, "forbidden");
};
function endpoint(handler) {
  return async (req, res, { propertyId: pid }, body) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!can(auth, "payments.view") || !scope.canReach(auth, pid)) forbidden();
    try {
      const result = await handler(pid, auth, body, new URL(req.url, "http://localhost").searchParams);
      res.end(JSON.stringify(result));
    } catch (e) {
      if (e.code === "23505" || /UNIQUE constraint failed/.test(e.message))
        f.conflict("Duplicate reference, posting or day close. Refresh the account.");
      throw e;
    }
  };
}
const balance = (entries, positive, negative) =>
  entries.reduce((n, e) => n + (e.kind === positive ? 1 : e.kind === negative ? -1 : 0) * f.cents(e.amount), 0);
async function account(pid, stayId) {
  const stay = require("../lib/pii").openStay(
    await db.get(
      `SELECT s.*,r.number,t.name AS term FROM room_stays s JOIN rooms r ON r.id=s.room_id
    LEFT JOIN academic_terms t ON t.id=s.term_id WHERE s.id=? AND s.property_id=? AND s.status IN ('in_house','departed')`,
      [stayId, pid],
    ),
  );
  if (!stay) throw new HttpError(404, "not_found");
  const invoices = await db.all(
    "SELECT id,description,status,amount,received,category,billing_key FROM invoices WHERE property_id=? AND stay_id=? ORDER BY created_at DESC",
    [pid, stayId],
  );
  const entries = await db.all("SELECT * FROM stay_entries WHERE property_id=? AND stay_id=? ORDER BY created_at DESC", [pid, stayId]);
  const nights = stay.checked_in_at ? f.nights(stay).count : 0;
  return { stay, invoices, entries, nights, held: balance(entries, "deposit", "return") / 100 };
}
const read = endpoint(async (pid, auth, body, q) => {
  if (!can(auth, "rooms.front_office")) forbidden();
  if (q.get("stay")) return account(pid, q.get("stay"));
  // Guest names are sealed (lib/pii.js): the search runs here over the latest stays, after opening them.
  const pii = require("../lib/pii");
  const key = (V.text(q.get("q"), { field: "query", max: 100 }) || "").toLowerCase();
  const rows = (
    await db.all(
      `SELECT s.id,s.resident,s.status,r.number,s.billing_mode FROM room_stays s JOIN rooms r ON r.id=s.room_id
    WHERE s.property_id=? AND s.status IN ('in_house','departed') ORDER BY s.created_at DESC LIMIT 5000`,
      [pid],
    )
  )
    .map(pii.openStay)
    .filter((s) => pii.has(s.id, key) || pii.has(s.resident, key) || pii.has(s.number, key))
    .slice(0, 60);
  return { rows };
});
async function configure(pid, auth, body, a) {
  if (!manager(auth)) forbidden();
  const { stay, invoices, nights } = a;
  if (stay.status !== "in_house") f.conflict("Only active stays can change billing");
  if (body.mode === "manual") {
    if (!stay.billing_mode) f.conflict("Already on manual billing");
    if (stay.billing_mode === "nightly" && nights) f.conflict("Wait for pending nightly charges");
    await db.run("UPDATE room_stays SET billing_mode=NULL WHERE id=?", [stay.id]);
    return { mode: "manual" };
  }
  if (stay.billing_mode || invoices.some((i) => i.category === "room_charge" && i.status !== "void"))
    f.conflict("Accommodation already invoiced. Keep this stay on its existing plan.");
  const mode = V.oneOf(body.mode, ["nightly", "semester"], { field: "mode" });
  if (mode === "semester" && (!stay.term_id || body.termId !== stay.term_id)) f.conflict("Select a current linked semester");
  if (mode === "nightly" && (!nights || body.nights !== nights || Number(stay.rate_kes) !== body.amount))
    f.conflict("Review the updated night count and booked rate");
  const amount = f.money(body.amount);
  if (!Number.isSafeInteger(amount) || amount > 2147483647) f.invalid("Use a whole KES rate up to 2147483647");
  await db.run("UPDATE room_stays SET billing_mode=?,billing_amount=?,billing_by=? WHERE id=?", [mode, amount, auth.sub, stay.id]);
  const enabled = { ...stay, billing_amount: amount, billing_by: auth.sub };
  if (mode === "nightly") await f.bill(enabled);
  else await f.charge(enabled, "term/" + stay.term_id, "Semester · " + stay.term);
  return { mode, amount, count: mode === "nightly" ? nights : 1 };
}
const write = endpoint(async (pid, auth, body) => {
  if (!can(auth, "rooms.front_office") || !can(auth, "payments.invoice")) forbidden();
  const { stayId, kind } = body;
  const data = await db.atomic(async () => {
    const initial = await db.get("SELECT room_id FROM room_stays WHERE property_id=? AND id=?", [pid, stayId]);
    if (!initial) throw new HttpError(404, "not_found");
    const room = await stays.lock(initial.room_id);
    const a = await account(pid, stayId);
    if (!room || room.id !== a.stay.room_id) f.conflict("Resident moved. Refresh first.");
    if (kind === "plan") return { number: room.number, ...(await configure(pid, auth, body, a)) };
    V.oneOf(kind, ["deposit", "return", "receipt", "refund"], { field: "kind" });
    if (["return", "refund"].includes(kind) && !manager(auth)) forbidden();
    const method = V.oneOf(body.method, ["cash", "bank"], { field: "method" });
    const amount = f.money(body.amount);
    const reference = V.text(body.reference, { field: "reference", min: 2, max: 80, required: true }).toUpperCase();
    const reason = V.text(body.reason, { field: "reason", required: true, min: 3, max: 250 });
    let invoiceId = null;
    if (kind === "deposit" && a.stay.status !== "in_house") f.conflict("Deposits require an active stay");
    if (kind === "return" && f.cents(amount) > f.cents(a.held)) f.conflict("Return exceeds deposit held");
    if (kind === "receipt" || kind === "refund") {
      invoiceId = body.invoiceId;
      if (!a.invoices.some((i) => i.id === invoiceId)) f.invalid("Choose an invoice on this stay");
      const inv = await f.lockedInvoice(invoiceId);
      if (inv.status === "void" || (await f.pending(invoiceId))) f.conflict("Invoice void or payment in progress");
      if (kind === "receipt") {
        const paid = f.cents(inv.received) + f.cents(amount);
        if (paid > f.cents(inv.amount)) f.conflict("Payment exceeds the unpaid amount");
        await db.run("UPDATE invoices SET received=?,status=? WHERE id=?", [
          paid / 100,
          paid === f.cents(inv.amount) ? "paid" : "pending",
          invoiceId,
        ]);
      } else {
        const collected = balance(
          a.entries.filter((e) => e.invoice_id === invoiceId && e.method !== "simulated"),
          "receipt",
          "refund",
        );
        if (inv.status !== "paid" || f.cents(amount) > collected)
          f.conflict("Refund requires a paid invoice and sufficient recorded receipts");
      }
    }
    const entryId = await f.entry(pid, stayId, invoiceId, kind, method, reference, amount, reason, auth.sub);
    return { entryId, number: room.number, amount, invoiceId };
  });
  f.publish(pid, data.number);
  await repo.audit(auth.sub, "finance." + kind, { propertyId: pid, stayId, ...data });
  return data;
});

async function summary(pid, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || f.next(day, 0) !== day || day > f.day(Date.now()))
    f.invalid("Choose today or a past date in Nairobi");
  const start = Date.parse(day) - 10800000;
  const args = [pid, new Date(start).toISOString(), new Date(start + 86400000).toISOString()];
  const entries = await db.all(
    "SELECT * FROM stay_entries WHERE property_id=? AND created_at>=? AND created_at<? ORDER BY created_at DESC",
    args,
  );
  const totals = { cash: 0, bank: 0, mobile: 0, simulated: 0, receipts: 0, refunds: 0, deposits: 0, returned: 0 };
  for (const e of entries) {
    const n = f.cents(e.amount);
    if (e.method === "simulated") {
      totals.simulated += n;
      continue;
    }
    totals[{ receipt: "receipts", refund: "refunds", deposit: "deposits", return: "returned" }[e.kind]] += n;
    totals[["cash", "bank"].includes(e.method) ? e.method : "mobile"] += ["return", "refund"].includes(e.kind) ? -n : n;
  }
  for (const k of Object.keys(totals)) totals[k] /= 100;
  const closed = await db.get("SELECT * FROM finance_closes WHERE property_id=? AND day=?", [pid, day]);
  const pending = await db.all(
    `SELECT p.id,p.invoice_id,p.provider,p.created_at FROM payment_attempts p JOIN invoices i ON i.id=p.invoice_id
    WHERE i.property_id=? AND i.stay_id IS NOT NULL AND p.status IN ('pending','initiated') ORDER BY p.created_at`,
    [pid],
  );
  return { entries, totals, pending, closed: closed ? { ...closed, summary: JSON.parse(closed.summary) } : null };
}
const report = endpoint((pid, auth, body, q) => summary(pid, q.get("day")));
const close = endpoint(async (pid, auth, body) => {
  if (!manager(auth) || !can(auth, "payments.invoice")) forbidden();
  const { day, cash } = body;
  const snapshot = await db.atomic(async () => {
    const { totals, closed, entries } = await summary(pid, day);
    if (day >= f.day(Date.now()) || closed) f.conflict("Only unclosed past days can be closed");
    if (!Number.isFinite(cash) || f.cents(cash) / 100 !== cash || !Number.isSafeInteger(f.cents(cash)))
      f.invalid("Enter verified net cash movement");
    const difference = (f.cents(cash) - f.cents(totals.cash)) / 100;
    const note = V.text(body.note, { field: "variance explanation", required: difference !== 0, min: 3, max: 250 });
    const data = { totals, count: entries.length, cash, difference, note };
    await db.run("INSERT INTO finance_closes(property_id,day,summary,created_by,created_at) VALUES(?,?,?,?,?)", [
      pid,
      day,
      JSON.stringify(data),
      auth.sub,
      new Date().toISOString(),
    ]);
    return data;
  });
  await repo.audit(auth.sub, "finance.close", { propertyId: pid, day, difference: snapshot.difference });
  return snapshot;
});
const repairCost = endpoint(async (pid, auth, body) => {
  if (!manager(auth) || !can(auth, "maintenance.assign")) forbidden();
  const amount = body.amount === 0 ? 0 : f.money(body.amount);
  const result = await db.run("UPDATE maintenance_requests SET cost_kes=?,cost_at=? WHERE property_id=? AND id=? AND cost_kes IS NULL", [
    amount,
    new Date().toISOString(),
    pid,
    body.requestId,
  ]);
  if (!result.changes) f.conflict("Cost already recorded or request unavailable");
  await repo.audit(auth.sub, "maintenance.cost", { propertyId: pid, requestId: body.requestId, amount });
  return { ok: true };
});
module.exports = { read, write, report, close, repairCost };
