// Live date and time, read from the server, shown in Nairobi time (EAT, UTC+3).
// A tablet's own clock is often wrong (flat battery, wrong time zone, set by hand), and deadlines,
// check-ins and the audit trail all run on the server's clock. So the apps ask the server for the time,
// correct for the network delay, and tick every second from there. One shared clock for the whole page.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Clock3, RefreshCw, TriangleAlert } from "lucide-react";
import { cx } from "../lib/format";

const TZ = "Africa/Nairobi";
const RESYNC_MS = 10 * 60 * 1000;

interface Sync { offsetMs: number; rttMs: number | null; syncedAt: number | null; failed: boolean }
let sync: Sync = { offsetMs: 0, rttMs: null, syncedAt: null, failed: false };
let now = Date.now();
const listeners = new Set<() => void>();
let timer: number | null = null;
let resync: number | null = null;

async function syncWithServer() {
  try {
    const t0 = Date.now();
    const r = await fetch("/v1/health", { cache: "no-store" });
    const t1 = Date.now();
    const body = (await r.json()) as { timestamp?: number };
    if (typeof body.timestamp !== "number") throw new Error("no time");
    // The server read its clock about halfway through the round trip.
    sync = { offsetMs: body.timestamp - (t0 + t1) / 2, rttMs: t1 - t0, syncedAt: t1, failed: false };
  } catch {
    sync = { ...sync, failed: true }; // keep the last good offset; the device clock is the fallback
  }
  tick();
}

function tick() {
  now = Date.now() + sync.offsetMs;
  listeners.forEach((l) => l());
}

function start() {
  void syncWithServer();
  const schedule = () => { // land each tick just after the second changes, so seconds never skip
    const ms = 1000 - ((Date.now() + sync.offsetMs) % 1000) + 5;
    timer = window.setTimeout(() => { tick(); schedule(); }, ms);
  };
  schedule();
  resync = window.setInterval(() => void syncWithServer(), RESYNC_MS);
  document.addEventListener("visibilitychange", onVisible);
}
function stop() {
  if (timer) window.clearTimeout(timer);
  if (resync) window.clearInterval(resync);
  timer = resync = null;
  document.removeEventListener("visibilitychange", onVisible);
}
function onVisible() { if (document.visibilityState === "visible") void syncWithServer(); } // phones sleep; check again on wake

function subscribe(l: () => void) {
  listeners.add(l);
  if (listeners.size === 1) start();
  return () => { listeners.delete(l); if (!listeners.size) stop(); };
}

/** The server's current time (ms), updated every second. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now);
}
export function clockSync(): Sync { return sync; }
export function resyncClock() { void syncWithServer(); }

// ---------------------------------------------------------------- formatting (Nairobi)
const fmt = (ms: number, o: Intl.DateTimeFormatOptions) => new Date(ms).toLocaleString("en-GB", { timeZone: TZ, ...o });
export const timeText = (ms: number, seconds = true) => fmt(ms, { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hour12: false });
export const dateText = (ms: number) => fmt(ms, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
function nairobiParts(ms: number) {
  const d = new Date(ms + 3 * 3600 * 1000); // EAT has no daylight saving: UTC+3 all year
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), day: d.getUTCDate(), h: d.getUTCHours(), dow: d.getUTCDay() };
}
/** ISO week number and day of the year, in Nairobi. */
function calendar(ms: number) {
  const { y, m, day } = nairobiParts(ms);
  const date = Date.UTC(y, m, day);
  const dayOfYear = Math.round((date - Date.UTC(y, 0, 1)) / 86400000) + 1;
  const dowMon = (new Date(date).getUTCDay() + 6) % 7; // Monday = 0
  const thursday = date - dowMon * 86400000 + 3 * 86400000;
  const ty = new Date(thursday).getUTCFullYear();
  const week = Math.floor((thursday - Date.UTC(ty, 0, 1)) / (7 * 86400000)) + 1;
  const daysInYear = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 366 : 365;
  return { week, dayOfYear, daysLeft: daysInYear - dayOfYear };
}
/** Which part of the day it is at the property: helps staff read "now" at a glance. */
export function partOfDay(ms: number): string {
  const h = nairobiParts(ms).h;
  return h < 5 ? "Night" : h < 12 ? "Morning" : h < 17 ? "Afternoon" : h < 21 ? "Evening" : "Night";
}

function syncLine(s: Sync, deviceMs: number, serverMs: number): { text: string; warn: boolean } {
  if (s.syncedAt === null) return { text: s.failed ? "Server unreachable · device clock" : "Syncing with server…", warn: s.failed };
  const drift = Math.round((deviceMs - serverMs) / 1000);
  if (Math.abs(drift) >= 60) {
    const mins = Math.round(Math.abs(drift) / 60);
    return { text: `This device's clock is ${mins} min ${drift > 0 ? "fast" : "slow"} · showing server time`, warn: true };
  }
  return { text: `Synced with server${s.rttMs !== null ? ` · ±${Math.max(1, Math.round(s.rttMs / 2))} ms` : ""}${s.failed ? " · last sync failed" : ""}`, warn: s.failed };
}

/** The full clock card (portal sidebar, overview). */
export function LiveClock({ className }: { className?: string }) {
  const ms = useNow();
  const [open, setOpen] = useState(false);
  const s = clockSync();
  const c = calendar(ms);
  const line = syncLine(s, Date.now(), ms);
  return (
    <div className={cx("live-clock rounded-xl border border-edge/10 bg-abyss/40 px-3 py-2.5", className)}>
      <button type="button" className="w-full cursor-pointer text-left" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label="Date and time details">
        <div className="flex items-baseline justify-between gap-2">
          <time dateTime={new Date(ms).toISOString()} className="clock-time font-mono text-xl font-semibold tabular-nums">{timeText(ms)}</time>
          <span className="text-[11px] font-semibold tracking-widest text-aqua uppercase">{partOfDay(ms)}</span>
        </div>
        <div className="clock-date mt-0.5 text-[12px] text-fg/85">{dateText(ms)}</div>
        <div className={cx("mt-1 flex items-center gap-1.5 text-[11px]", line.warn ? "text-amber" : "text-mute")}>
          {line.warn ? <TriangleAlert className="size-3" /> : <Clock3 className="size-3" />}{line.text}
        </div>
      </button>
      {open && (
        <dl className="clock-details mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-t border-edge/6 pt-2 text-[11px]">
          <dt className="text-mute">Time zone</dt><dd>East Africa Time (UTC+3), Nairobi</dd>
          <dt className="text-mute">UTC</dt><dd className="font-mono tabular-nums">{new Date(ms).toISOString().slice(11, 19)}</dd>
          <dt className="text-mute">Week</dt><dd>{c.week} of the year</dd>
          <dt className="text-mute">Day</dt><dd>{c.dayOfYear} · {c.daysLeft} left this year</dd>
          <dt className="text-mute">This device</dt>
          <dd><span className="font-mono tabular-nums">{timeText(Date.now())}</span>{Math.abs(Date.now() - ms) < 2000 ? " · matches the server" : ` · ${Math.round(Math.abs(Date.now() - ms) / 1000)} s ${Date.now() > ms ? "fast" : "slow"}`}</dd>
          <dd className="col-span-2 mt-1">
            <button type="button" className="inline-flex cursor-pointer items-center gap-1 text-aqua" onClick={resyncClock}><RefreshCw className="size-3" />Sync again</button>
          </dd>
        </dl>
      )}
    </div>
  );
}

/** One line for headers and phones: "14:32:07 · Wed 16 Dec". */
export function ClockLine({ className, seconds = true }: { className?: string; seconds?: boolean }) {
  const ms = useNow();
  return (
    <time dateTime={new Date(ms).toISOString()} title={`${dateText(ms)} · East Africa Time`} className={cx("clock-line font-mono tabular-nums", className)}>
      {timeText(ms, seconds)}
      <span className="ml-1.5 font-sans text-mute">{fmt(ms, { weekday: "short", day: "numeric", month: "short" })}</span>
    </time>
  );
}

/** Re-render a component when the minute changes (greetings, "today" lines) without ticking every second. */
export function useMinute(): number {
  const ms = useNow();
  const [minute, setMinute] = useState(Math.floor(ms / 60000));
  useEffect(() => { const m = Math.floor(ms / 60000); if (m !== minute) setMinute(m); }, [ms, minute]);
  return minute * 60000;
}
