// Times and dates in plain words, in Nairobi time: "5 min ago", "in 2 h", arrival times, and reading the database's
// time strings.
import { t } from "../i18n";
const tr = t;
// Time formatting. Staff work in Nairobi time.

/** "just now", "5 min ago", "3 h ago", "2 d ago" */
export function ago(iso: string): string {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return t("just now");
  const m = Math.round(s / 60);
  if (m < 60) return t("{n} min ago", { n: m });
  const h = Math.round(m / 60);
  if (h < 24) return t("{n} h ago", { n: h });
  return t("{n} d ago", { n: Math.round(h / 24) });
}
/** How long since: "12 min", "3 h", "2 d" (no "ago"; for "waiting 12 min"). */
export function since(iso: string): string {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 60) return t("{n} min", { n: m });
  const h = Math.round(m / 60);
  return h < 24 ? t("{n} h", { n: h }) : t("{n} d", { n: Math.round(h / 24) });
}

/** "14 Dec, 09:30" in East Africa Time */
export function eat(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Nairobi", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** "2h 15m left" or "40m late" */
export function left(iso: string): string {
  const m = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  const a = Math.abs(m);
  const t = a >= 1440 ? Math.floor(a / 1440) + "d " + Math.round((a % 1440) / 60) + "h" : a >= 60 ? Math.floor(a / 60) + "h " + (a % 60) + "m" : a + "m";
  return m >= 0 ? tr("{t} left", { t }) : tr("{t} late", { t });
}

// ---- Nairobi wall-clock helpers (East Africa Time is UTC+3 all year, no daylight saving)
const EAT_OFFSET_MS = 3 * 3600000;
const eatParts = (d: Date) => {
  const x = new Date(d.getTime() + EAT_OFFSET_MS);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), hh: x.getUTCHours(), mm: x.getUTCMinutes() };
};
const pad = (n: number) => String(n).padStart(2, "0");
const dayNumber = (d: Date) => Math.floor((d.getTime() + EAT_OFFSET_MS) / 86400000);

/** "Today 14:00", "Tomorrow 09:30", "Tue 14:00", "12 Jan 14:00" in Nairobi time. */
export function arrivalText(iso: string, withTime = true): string {
  const t = new Date(iso);
  const p = eatParts(t);
  const time = withTime ? ` ${pad(p.hh)}:${pad(p.mm)}` : "";
  const diff = dayNumber(t) - dayNumber(new Date());
  if (diff === 0) return "Today" + time;
  if (diff === 1) return "Tomorrow" + time;
  if (diff > 1 && diff < 7) return t.toLocaleDateString("en-GB", { timeZone: "Africa/Nairobi", weekday: "short" }) + time;
  return t.toLocaleDateString("en-GB", { timeZone: "Africa/Nairobi", day: "numeric", month: "short" }) + time;
}

/** Database times: SQLite gives "2026-12-15 08:42:00" (UTC, no zone); Postgres gives ISO. Always a Date. */
export function dbTime(v: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2} \d/.test(v) ? v.replace(" ", "T") + "Z" : v);
}

/** "11:42" today, "Yesterday 20:03", otherwise "12 Dec 09:15" (Nairobi time). */
export function whenShort(d: Date): string {
  const p = eatParts(d);
  const time = `${pad(p.hh)}:${pad(p.mm)}`;
  const diff = dayNumber(new Date()) - dayNumber(d);
  if (diff === 0) return time;
  if (diff === 1) return "Yesterday " + time;
  return d.toLocaleDateString("en-GB", { timeZone: "Africa/Nairobi", day: "numeric", month: "short" }) + " " + time;
}

/** "Good morning" / "Good afternoon" / "Good evening" in Nairobi. */
export function greeting(at: Date = new Date()): string {
  const h = eatParts(at).hh;
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/** Very short arrival for small room tiles: "14:00" (today), "Tmrw", "Thu", "12 Jan". */
export function arrivalShort(iso: string): string {
  const t = new Date(iso);
  const diff = dayNumber(t) - dayNumber(new Date());
  if (diff === 0) { const p = eatParts(t); return `${pad(p.hh)}:${pad(p.mm)}`; }
  if (diff === 1) return tr("Tmrw");
  if (diff > 1 && diff < 7) return t.toLocaleDateString("en-GB", { timeZone: "Africa/Nairobi", weekday: "short" });
  return t.toLocaleDateString("en-GB", { timeZone: "Africa/Nairobi", day: "numeric", month: "short" });
}

/** "Today", "Yesterday" or "Mon 14 Dec" (Nairobi days), for grouping a history by day. */
export function dayLabel(iso: string): string {
  const t = new Date(iso);
  const diff = dayNumber(new Date()) - dayNumber(t);
  if (diff === 0) return tr("Today");
  if (diff === 1) return tr("Yesterday");
  return t.toLocaleDateString("en-GB", { timeZone: "Africa/Nairobi", weekday: "short", day: "numeric", month: "short" });
}

export const isTodayInNairobi =(iso: string) => dayNumber(new Date(iso)) === dayNumber(new Date());

/** Value for <input type="datetime-local"> showing a Nairobi wall-clock time. */
export function toNairobiInput(d: Date): string {
  const p = eatParts(d);
  return `${p.y}-${pad(p.m + 1)}-${pad(p.d)}T${pad(p.hh)}:${pad(p.mm)}`;
}

/** Read a datetime-local value as Nairobi time and return an ISO instant. */
export function fromNairobiInput(v: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - EAT_OFFSET_MS).toISOString();
}

/** Tomorrow at 14:00 Nairobi time: the usual check-in. */
export function defaultArrivalInput(): string {
  const p = eatParts(new Date(Date.now() + 86400000));
  return `${p.y}-${pad(p.m + 1)}-${pad(p.d)}T14:00`;
}

/** The usual check-out, 10:00 Nairobi time, on the day after `from` (a datetime-local value; default: today). */
export function defaultDepartureInput(from?: string): string {
  const start = from ? fromNairobiInput(from) : null;
  const p = eatParts(new Date((start ? Date.parse(start) : Date.now()) + 86400000));
  return `${p.y}-${pad(p.m + 1)}-${pad(p.d)}T10:00`;
}

export function initials(name: string): string {
  return name.replace(/\(.*\)/, "").trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
}

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");
