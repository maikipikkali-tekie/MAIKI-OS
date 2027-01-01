// Movies & series: the property's on-demand films and series, watched on this phone, tablet or laptop. Used by the
// guest app (Watch tab) and the portal (Movies & series). The property switches it on for guests and staff apart (TV
// settings); the titles are the ones marked "On demand", up to its age rating. Pictures come from the media server
// (thumbnails), else a still cut from the video here. No download button; where you stopped is kept on this device.
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, Clapperboard, Film, Play, Search, Tv, X } from "lucide-react";
import type { AgeRating, WatchTitle } from "../api/types";
import { Artwork } from "./cinema";
import { cx } from "../lib/format";
import { t } from "../i18n";

const RATING: Record<AgeRating, string> = { all: "All ages", pg: "PG", "16": "16+", "18": "18+" };
const mins = (s: number | null) => (s && s > 0 ? (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`) : "");
const RESUME = "maiki.watch.resume";
type Resume = Record<string, number>;
// kept in this browser (localStorage), so a guest can stop tonight and carry on tomorrow; never sent anywhere
function loadResume(): Resume { try { const r = JSON.parse(localStorage.getItem(RESUME) || "{}"); return r && typeof r === "object" ? r : {}; } catch { return {}; } }
const resumeOf = (id: string) => Number(loadResume()[id]) || 0;
function keepResume(id: string, at: number, length: number) {
  const all = loadResume();
  if (at < 30 || (length > 0 && at > length - 60)) delete all[id]; else all[id] = Math.floor(at); // near the start or the end: start afresh next time
  const ids = Object.keys(all);
  for (const k of ids.slice(0, Math.max(0, ids.length - 50))) delete all[k]; // the 50 most recent only
  try { localStorage.setItem(RESUME, JSON.stringify(all)); } catch { /* private mode: no resume */ }
}

interface Series { name: string; episodes: WatchTitle[]; seasons: number[] }
function seriesOf(titles: WatchTitle[]): Series[] {
  const by = new Map<string, WatchTitle[]>();
  for (const x of titles) if (x.kind === "episode") { const k = x.series || x.title; by.set(k, [...(by.get(k) || []), x]); }
  return [...by.entries()].map(([name, eps]) => ({ name, episodes: eps, seasons: [...new Set(eps.map((e) => e.season ?? 0))].sort((a, b) => a - b) })).sort((a, b) => a.name.localeCompare(b.name));
}
const epLabel = (e: WatchTitle) => (e.season != null && e.episode != null ? t("S{s} · E{e}", { s: e.season, e: e.episode }) : "");

/** The whole Movies & series view: search, Movies or Series, a series' seasons and episodes, and the player. */
export function Watch({ titles, rating, className }: { titles: WatchTitle[]; rating?: AgeRating; className?: string }) {
  const films = useMemo(() => titles.filter((x) => x.kind === "film"), [titles]);
  const series = useMemo(() => seriesOf(titles), [titles]);
  const [shelf, setShelf] = useState<"films" | "series">(films.length || !series.length ? "films" : "series");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null); // a series by name
  const [playing, setPlaying] = useState<WatchTitle | null>(null);
  const match = (x: { title?: string; name?: string; genre?: string }) => !q.trim() || `${x.title || x.name || ""} ${x.genre || ""}`.toLowerCase().includes(q.trim().toLowerCase());
  const shownFilms = films.filter(match);
  const shownSeries = series.filter((s) => match({ name: s.name }) || s.episodes.some((e) => match(e)));
  const current = open ? series.find((s) => s.name === open) : null;

  if (!titles.length) return (
    <div className={cx("watch rounded-[var(--radius-card)] border border-line bg-panel p-6 text-center", className)}>
      <Clapperboard className="mx-auto size-8 text-mute" aria-hidden />
      <p className="mt-3 font-semibold">{t("Nothing to watch yet")}</p>
      <p className="mt-1 text-sm text-mute">{t("Films and series appear here once they are added to the library and marked On demand.")}</p>
    </div>
  );

  return (
    <div className={cx("watch", className)}>
      {current ? <SeriesView s={current} onBack={() => setOpen(null)} onPlay={setPlaying} /> : <>
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label={t("Movies & series")} className="watch-shelves inline-flex rounded-full border border-line bg-field p-1">
            {([["films", t("Movies"), Film, films.length], ["series", t("Series"), Tv, series.length]] as const).map(([k, label, Icon, n]) => (
              <button key={k} role="tab" aria-selected={shelf === k} onClick={() => setShelf(k)}
                className={cx("inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors", shelf === k ? "bg-gold text-ink" : "text-fg hover:bg-edge/[0.06]")}>
                <Icon className="size-4" aria-hidden />{label}<span className={cx("tabular-nums", shelf === k ? "text-ink/70" : "text-mute")}>{n}</span>
              </button>
            ))}
          </div>
          <label className="relative ml-auto min-w-0 flex-1 basis-48 sm:max-w-xs">
            <span className="sr-only">{t("Search films and series")}</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-mute" aria-hidden />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Search")}
              className="watch-search min-h-11 w-full rounded-full border border-line bg-field pr-3 pl-9 text-[15px] focus:border-aqua focus:ring-3 focus:ring-aqua/20 focus:outline-none" />
          </label>
        </div>
        {rating && rating !== "18" && <p className="mt-2 text-xs text-mute">{t("Titles up to {r}.", { r: t(RATING[rating]) })}</p>}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {shelf === "films" ? shownFilms.map((f) => (
            <Card key={f.id} id={f.id} title={f.title} thumb={f.thumbUrl} url={f.url} at={Math.min(120, Math.max(1, (f.durationSec || 60) / 10))}
              meta={[f.year, mins(f.durationSec), f.rating !== "all" ? t(RATING[f.rating]) : ""].filter(Boolean).join(" · ")}
              resume={resumeOf(f.id)} length={f.durationSec || 0} onClick={() => setPlaying(f)} />
          )) : shownSeries.map((s) => {
            const first = s.episodes[0];
            return <Card key={s.name} id={`series:${s.name}`} title={s.name} thumb={first.thumbUrl} url={first.url} at={Math.min(120, Math.max(1, (first.durationSec || 60) / 10))}
              meta={[s.seasons.length > 1 ? t("{n} seasons", { n: s.seasons.length }) : "", s.episodes.length === 1 ? t("1 episode") : t("{n} episodes", { n: s.episodes.length })].filter(Boolean).join(" · ")}
              onClick={() => setOpen(s.name)} />;
          })}
        </div>
        {(shelf === "films" ? shownFilms : shownSeries).length === 0 && <p className="mt-6 text-center text-sm text-mute">{q ? t("Nothing matches “{q}”.", { q }) : shelf === "films" ? t("No films yet.") : t("No series yet.")}</p>}
      </>}
      {playing && <Player title={playing} onClose={() => setPlaying(null)} />}
    </div>
  );
}

function Card({ id, title, thumb, url, at, meta, resume = 0, length = 0, onClick }: { id: string; title: string; thumb?: string; url: string; at: number; meta: string; resume?: number; length?: number; onClick: () => void }) {
  return (
    <button className="watch-card group min-w-0 cursor-pointer text-left" data-title={id} onClick={onClick}>
      <div className="relative aspect-video overflow-hidden rounded-[12px] border border-line bg-field">
        <Artwork url={url} thumb={thumb} title={title} at={at} className="transition-transform duration-300 ease-[var(--ease-out)] group-hover:scale-[1.03] motion-reduce:transition-none" />
        <span className="absolute inset-0 grid place-items-center bg-black/0 opacity-0 transition-opacity group-hover:bg-black/25 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden>
          <span className="grid size-11 place-items-center rounded-full bg-gold text-ink"><Play className="size-5 translate-x-px" /></span>
        </span>
        {resume > 0 && length > 0 && <span className="absolute inset-x-0 bottom-0 h-1 bg-black/40" aria-hidden><span className="block h-full bg-gold" style={{ width: `${Math.min(100, (resume / length) * 100)}%` }} /></span>}
      </div>
      <div className="mt-2 truncate text-[15px] font-semibold">{title}</div>
      {meta && <div className="truncate text-[13px] text-mute">{meta}</div>}
    </button>
  );
}

function SeriesView({ s, onBack, onPlay }: { s: Series; onBack: () => void; onPlay: (e: WatchTitle) => void }) {
  const [season, setSeason] = useState(s.seasons[0] ?? 0);
  const eps = s.episodes.filter((e) => (e.season ?? 0) === season);
  return (
    <section className="watch-series" aria-label={s.name}>
      <button onClick={onBack} className="inline-flex min-h-11 items-center gap-1 rounded-full pr-3 text-sm font-semibold text-aqua hover:underline"><ChevronLeft className="size-4" aria-hidden />{t("All series")}</button>
      <h2 className="mt-1 font-display text-2xl font-bold">{s.name}</h2>
      {s.seasons.length > 1 && (
        <div role="tablist" aria-label={t("Seasons")} className="mt-3 flex flex-wrap gap-2">
          {s.seasons.map((n) => <button key={n} role="tab" aria-selected={season === n} onClick={() => setSeason(n)} className={cx("min-h-11 rounded-full border px-4 text-sm font-semibold", season === n ? "border-gold bg-gold text-ink" : "border-line bg-field")}>{n ? t("Season {n}", { n }) : t("Extras")}</button>)}
        </div>
      )}
      <ul className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-2">
        {eps.map((e) => (
          <li key={e.id}>
            <button className="watch-episode flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-[12px] border border-line bg-panel p-2 text-left hover:border-aqua/50" data-title={e.id} onClick={() => onPlay(e)}>
              <span className="relative aspect-video w-32 shrink-0 overflow-hidden rounded-[8px] bg-field sm:w-40"><Artwork url={e.url} thumb={e.thumbUrl} title={e.title} at={Math.min(120, Math.max(1, (e.durationSec || 60) / 10))} /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] text-mute">{[epLabel(e), mins(e.durationSec)].filter(Boolean).join(" · ")}</span>
                <span className="block truncate font-semibold">{e.title}</span>
                {e.description && <span className="line-clamp-2 block text-[13px] text-mute">{e.description}</span>}
              </span>
              <Play className="mr-2 size-5 shrink-0 text-gold" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Full-screen player: the browser's own controls without download or picture-in-picture; Esc or Close ends it. */
function Player({ title: x, onClose }: { title: WatchTitle; onClose: () => void }) {
  const v = useRef<HTMLVideoElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      if (e.key === "Tab") { // focus stays in the player: Close and the video's controls
        const stops = [closeBtn.current, v.current].filter(Boolean) as HTMLElement[];
        const i = stops.indexOf(document.activeElement as HTMLElement);
        e.preventDefault(); stops[(i + (e.shiftKey ? stops.length - 1 : 1)) % stops.length]?.focus();
      }
    };
    window.addEventListener("keydown", key);
    const overflow = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", key); document.body.style.overflow = overflow; before?.focus?.(); };
  }, []);
  useEffect(() => {
    const el = v.current; if (!el) return;
    const keep = () => keepResume(x.id, el.currentTime, el.duration || x.durationSec || 0);
    const id = window.setInterval(keep, 10000);
    return () => { window.clearInterval(id); keep(); };
  }, [x]);
  const label = [x.kind === "episode" ? x.series : "", epLabel(x)].filter(Boolean).join(" · ");
  return (
    <div className="watch-player fixed inset-0 z-[80] flex flex-col bg-black" role="dialog" aria-modal="true" aria-label={x.title}>
      <div className="flex items-center gap-3 px-4 py-3 text-white" style={{ paddingTop: "max(0.75rem, env(safe-area-inset-top))" }}>
        <div className="min-w-0 flex-1">
          {label && <div className="truncate text-[13px] text-white/70">{label}</div>}
          <div className="truncate font-display text-lg font-bold">{x.title}</div>
        </div>
        <button ref={closeBtn} onClick={onClose} className="grid size-11 place-items-center rounded-full bg-white/10 hover:bg-white/20" aria-label={t("Close")}><X className="size-5" /></button>
      </div>
      <video ref={v} className="watch-video min-h-0 w-full flex-1 bg-black" src={x.url} poster={x.thumbUrl} controls autoPlay playsInline
        controlsList="nodownload noremoteplayback" disablePictureInPicture onContextMenu={(e) => e.preventDefault()}
        onLoadedMetadata={(e) => { const at = resumeOf(x.id); if (at > 0 && at < e.currentTarget.duration - 60) e.currentTarget.currentTime = at; }} />
      {x.description && <p className="px-4 py-3 text-sm text-white/75" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>{x.description}</p>}
    </div>
  );
}
