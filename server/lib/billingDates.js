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
module.exports = { day, next, nights };
