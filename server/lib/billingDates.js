// Billing dates in property time (East Africa, UTC+3): a day key, the next day, and how many nights a stay owes.
const { HttpError } = require("./errors");
const day = (ms) => new Date(ms + 10800000).toISOString().slice(0, 10);
const next = (d, n = 1) => new Date(Date.parse(d) + 86400000 * n).toISOString().slice(0, 10);
// Bill a minimum of one night at enrolment. After that bill completed
// Nairobi nights only. An overdue stay on payment hold stops accruing.
function nights(stay, now = Date.now()) {
  if (!stay.checked_in_at) throw new HttpError(409, "finance_conflict", "Missing check-in time");
  const first = day(Date.parse(stay.checked_in_at));
  const cutoff = day(Math.min(now, stay.departure_at ? Date.parse(stay.departure_at) : now));
  const last = cutoff > first ? next(cutoff, -1) : first;
  const start = stay.billed_through ? next(stay.billed_through) : first;
  return { start, last, count: Math.max(0, 1 + (Date.parse(last) - Date.parse(start)) / 86400000) };
}
// Monthly rent: month k of a stay starts on the check-in day plus k months (a 31st becomes the month's last day:
// 31 Jan, 28 Feb, 31 Mar). A month is owed once it has started, while the stay lasts: the first month at once, then
// one each time the check-in day comes round, until the scheduled departure (a month that would start at or after
// it is not charged). Returns the start days (YYYY-MM-DD, property time) of every month owed so far.
function addMonths(ymd, k) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + k, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}
function months(stay, now = Date.now()) {
  if (!stay.checked_in_at) throw new HttpError(409, "finance_conflict", "Missing check-in time");
  const first = day(Date.parse(stay.checked_in_at)), today = day(now);
  const until = stay.departure_at ? day(Date.parse(stay.departure_at)) : null;
  const out = [];
  for (let k = 0; k < 600; k++) {
    const s = addMonths(first, k);
    if (s > today || (k > 0 && until && s >= until)) break;
    out.push(s);
  }
  return out;
}
module.exports = { day, next, nights, addMonths, months };
