// The TV's menu, opened with the remote: the programme guide for every channel (what is on now, how long is left,
// what comes next, and a description), films on demand on room TVs that offer them, and "Your apps": how to cast
// Netflix or YouTube from the guest's own phone, with a code that joins the room's own Wi-Fi.
// Remote: ▲ ▼ ◀ ▶ move, OK watches the channel or starts the film, G opens the guide, F the films, C your apps,
// Back closes.
import { useEffect, useRef, useState } from "react";
import type { AgeRating, CastInfo, TvFilm, TvGuideEntry, TvGuideFeed } from "../../api/types";
import { CAST_APPS, wifiQrText } from "../../components/cast";
import { QrCode } from "../../components/qr";

export type MenuTab = "guide" | "films" | "cast";
const pad = (n: number) => String(n).padStart(2, "0");
export const hhmm = (ms: number) => { const d = new Date(ms + 3 * 3600000); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
export const RATING: Record<AgeRating, string> = { all: "All ages", pg: "PG", "16": "16+", "18": "18+" };
/** "1 h 42 min", "25 min" */
export const length = (sec: number | null | undefined) => {
  if (!sec || sec < 60) return "";
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`;
};
/** "Drama · 2024 · 1 h 42 min · 16+" */
export const metaLine = (i: { genre?: string; year?: number | null; durationSec?: number | null; rating?: AgeRating }, withLength = true) =>
  [i.genre, i.year ? String(i.year) : "", withLength ? length(i.durationSec) : "", i.rating ? RATING[i.rating] : ""].filter(Boolean).join(" · ");
const minsLeft = (e: TvGuideEntry, t: number) => Math.max(0, Math.round((Date.parse(e.end) - t) / 60000));
const progress = (e: TvGuideEntry, t: number) => Math.min(1, Math.max(0, (t - Date.parse(e.start)) / Math.max(1, Date.parse(e.end) - Date.parse(e.start))));
/** A calm two-colour backdrop worked out from the title, so every film has its own card without artwork. */
export const tint = (s: string) => {
  let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const a = h % 360, b = (a + 40 + (h >> 9) % 80) % 360;
  return { background: `linear-gradient(150deg, hsl(${a} 55% 28%), hsl(${b} 60% 12%))` };
};
const titleOf = (f: { kind: string; title: string; series: string; season: number | null; episode: number | null }) =>
  f.kind === "episode" && f.series ? `${f.series}${f.season != null && f.episode != null ? ` · S${pad(f.season)}E${pad(f.episode)}` : ""}` : f.title;

export function TvMenu({ tab, onTab, guide, films, channelId, canSwitch, onDemand, cast, t, onTune, onFilm, onClose, resumeOf }: {
  tab: MenuTab; onTab: (t: MenuTab) => void; guide: TvGuideFeed | null; films: TvFilm[] | null; channelId: string | null; canSwitch: boolean; onDemand: boolean; cast: CastInfo | null; t: number;
  onTune: (id: string) => void; onFilm: (f: TvFilm) => void; onClose: () => void; resumeOf: (id: string) => number;
}) {
  const rows = guide?.channels || [];
  const [row, setRow] = useState(() => Math.max(0, rows.findIndex((c) => c.id === channelId)));
  const [cell, setCell] = useState(0);
  const COLS = 4; // four films a row: big enough to read from the bed
  const list = films || [];
  useEffect(() => { if (rows.length && row >= rows.length) setRow(rows.length - 1); }, [rows.length, row]);
  useEffect(() => { const i = rows.findIndex((c) => c.id === channelId); if (i >= 0) setRow(i); }, [guide === null]); // eslint-disable-line react-hooks/exhaustive-deps
  const listRef = useRef<HTMLOListElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  useEffect(() => { listRef.current?.querySelector<HTMLElement>(`[data-row="${row}"]`)?.scrollIntoView({ block: "nearest" }); }, [row, tab]);
  useEffect(() => { gridRef.current?.querySelector<HTMLElement>(`[data-cell="${cell}"]`)?.scrollIntoView({ block: "nearest" }); }, [cell, tab]);

  // the remote, while the menu is open (the player leaves the keys to the menu)
  const keys = useRef({ tab, row, cell, rows, list });
  keys.current = { tab, row, cell, rows, list };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key, s = keys.current;
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (k === "Escape" || k === "Backspace" || k === "BrowserBack" || k === "GoBack") { stop(); onClose(); return; }
      if (k === "g" || k === "G" || k === "Guide" || k === "Info") { stop(); onTab("guide"); return; }
      if ((k === "f" || k === "F") && onDemand) { stop(); onTab("films"); return; }
      if ((k === "c" || k === "C") && cast) { stop(); onTab("cast"); return; }
      if (s.tab === "cast") {
        if (k === "ArrowLeft") { stop(); onTab(onDemand ? "films" : "guide"); }
        else if (k === "Enter" || k === " ") { stop(); onClose(); }
        else if (k.startsWith("Arrow")) stop();
        return;
      }
      if (s.tab === "guide") {
        if (k === "ArrowDown" || k === "ChannelDown" || k === "PageDown") { stop(); setRow((r) => Math.min(s.rows.length - 1, r + 1)); }
        else if (k === "ArrowUp" || k === "ChannelUp" || k === "PageUp") { stop(); setRow((r) => Math.max(0, r - 1)); }
        else if (k === "ArrowRight" && (onDemand || cast)) { stop(); onTab(onDemand ? "films" : "cast"); }
        else if (k === "Enter" || k === " ") { stop(); const c = s.rows[s.row]; if (c && canSwitch) onTune(c.id); else onClose(); }
      } else {
        const n = s.list.length;
        if (k === "ArrowRight") { stop(); if (cast && (s.cell % COLS === COLS - 1 || s.cell >= n - 1)) onTab("cast"); else setCell((c) => Math.min(n - 1, c + 1)); }
        else if (k === "ArrowLeft") { stop(); if (s.cell % COLS === 0) onTab("guide"); else setCell((c) => Math.max(0, c - 1)); }
        else if (k === "ArrowDown") { stop(); setCell((c) => Math.min(n - 1, c + COLS)); }
        else if (k === "ArrowUp") { stop(); setCell((c) => (c - COLS >= 0 ? c - COLS : c)); }
        else if (k === "Enter" || k === " ") { stop(); const f = s.list[s.cell]; if (f) onFilm(f); }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, onTab, onTune, onFilm, canSwitch, onDemand, cast]);

  const focus = rows[row];
  const film = list[cell];
  return (
    <div className="tv-menu" role="dialog" aria-label={tab === "guide" ? "Programme guide" : tab === "films" ? "Films on demand" : "Watch your own apps"} data-tab={tab} onClick={(e) => e.stopPropagation()}>
      <div className="tv-menu-top">
        <div className="tv-menu-tabs" role="tablist">
          <button role="tab" aria-selected={tab === "guide"} className="tv-menu-tab" data-menu-tab="guide" onClick={() => onTab("guide")}>TV guide</button>
          {onDemand && <button role="tab" aria-selected={tab === "films"} className="tv-menu-tab" data-menu-tab="films" onClick={() => onTab("films")}>Films on demand</button>}
          {cast && <button role="tab" aria-selected={tab === "cast"} className="tv-menu-tab" data-menu-tab="cast" onClick={() => onTab("cast")}>Your apps</button>}
        </div>
        <div className="tv-menu-clock">{hhmm(t)}</div>
      </div>

      {tab === "guide" && (
        <div className="tv-gd">
          <ol className="tv-gd-list" ref={listRef}>
            {!guide && <li className="tv-gd-empty">Loading the guide…</li>}
            {rows.map((c, i) => (
              <li key={c.id} data-row={i} data-channel={c.id} className={`tv-gd-row ${i === row ? "focus" : ""} ${c.id === channelId ? "on" : ""}`}
                onMouseEnter={() => setRow(i)} onClick={() => (canSwitch ? onTune(c.id) : setRow(i))}>
                <div className="tv-gd-ch"><b>{c.number}</b><span>{c.name}</span>{c.live && <i className="tv-gd-live">Live</i>}</div>
                <div className="tv-gd-now">
                  {c.now ? <>
                    <div className="tv-gd-title">{c.now.title}</div>
                    <div className="tv-gd-bar"><span style={{ width: `${progress(c.now, t) * 100}%` }} /></div>
                    <div className="tv-gd-sub">{minsLeft(c.now, t) ? `${minsLeft(c.now, t)} min left` : "ending"}</div>
                  </> : <div className="tv-gd-sub">{c.live ? "Live" : "Nothing on now"}</div>}
                </div>
                <div className="tv-gd-next">{c.next ? <><b>{hhmm(Date.parse(c.next.start))}</b> {c.next.title}</> : ""}</div>
              </li>
            ))}
          </ol>
          <aside className="tv-gd-detail" aria-live="polite">
            {focus && <>
              <div className="tv-gd-kicker">Channel {focus.number} · {focus.name}</div>
              {focus.now ? <>
                <h2 className="tv-gd-h">{focus.now.title}</h2>
                <div className="tv-gd-meta">{hhmm(Date.parse(focus.now.start))} – {hhmm(Date.parse(focus.now.end))}{metaLine(focus.now, false) ? ` · ${metaLine(focus.now, false)}` : ""}</div>
                {focus.now.description && <p className="tv-gd-desc">{focus.now.description}</p>}
              </> : <h2 className="tv-gd-h">{focus.description || focus.name}</h2>}
              {(focus.next || focus.later.length > 0) && <div className="tv-gd-later">
                <div className="tv-gd-kicker">Later</div>
                <ol>{[focus.next, ...focus.later].filter(Boolean).map((e) => <li key={e!.start + e!.mediaId}><b>{hhmm(Date.parse(e!.start))}</b>{e!.title}{e!.fixed && <i> · programme</i>}</li>)}</ol>
              </div>}
              {canSwitch && focus.id !== channelId && <div className="tv-gd-ok">OK to watch</div>}
            </>}
          </aside>
        </div>
      )}

      {tab === "films" && (
        <div className="tv-films">
          <div className="tv-films-grid" ref={gridRef}>
            {!films && <div className="tv-gd-empty">Loading the films…</div>}
            {films && !list.length && <div className="tv-gd-empty">No films on demand right now.</div>}
            {list.map((f, i) => {
              const at = resumeOf(f.id);
              return (
                <button key={f.id} data-cell={i} data-film={f.id} className={`tv-film ${i === cell ? "focus" : ""}`} onMouseEnter={() => setCell(i)} onClick={() => onFilm(f)}>
                  <div className="tv-film-art" style={tint(f.series || f.title)}>{f.thumbUrl && <img className="tv-film-thumb" src={f.thumbUrl} alt="" loading="lazy" decoding="async" onError={(e) => { e.currentTarget.hidden = true; }} />}<span>{titleOf(f)}</span>{f.rating !== "all" && <i>{RATING[f.rating]}</i>}</div>
                  <div className="tv-film-title">{f.kind === "episode" ? f.title : titleOf(f)}</div>
                  <div className="tv-film-meta">{at > 60 ? `Resume at ${Math.floor(at / 60)} min` : metaLine(f, true)}</div>
                  {at > 60 && f.durationSec ? <div className="tv-gd-bar"><span style={{ width: `${Math.min(100, (at / f.durationSec) * 100)}%` }} /></div> : null}
                </button>
              );
            })}
          </div>
          {film && <div className="tv-films-detail">
            <h2 className="tv-gd-h">{titleOf(film)}{film.kind === "episode" ? `: ${film.title}` : ""}</h2>
            <div className="tv-gd-meta">{metaLine(film, true)}</div>
            {film.description && <p className="tv-gd-desc">{film.description}</p>}
          </div>}
        </div>
      )}

      {tab === "cast" && cast && (
        <div className="tv-cast" data-cast={cast.name}>
          <div className="tv-cast-code">
            <QrCode text={wifiQrText(cast.wifi.name, cast.wifi.password)} label="Code to join this room's Wi-Fi" className="tv-cast-qr" />
            <div className="tv-cast-under">Point your phone's camera here to join</div>
          </div>
          <div className="tv-cast-text">
            <h2 className="tv-gd-h">Watch your own apps</h2>
            <p className="tv-cast-lead">Play {CAST_APPS} from your phone on this TV, with your own account.</p>
            <ol className="tv-cast-steps">
              <li><b>1</b><span>Join this room's Wi-Fi: scan the code, or choose <b>{cast.wifi.name}</b> and type <b className="tv-cast-key">{cast.wifi.password}</b></span></li>
              <li><b>2</b><span>Open Netflix, YouTube or another app on your phone and sign in</span></li>
              <li><b>3</b><span>Tap the Cast icon and choose <b className="tv-cast-name">{cast.name}</b></span></li>
            </ol>
            <p className="tv-cast-note">The key works only in this room and stops at check-out.</p>
          </div>
        </div>
      )}

      <div className="tv-menu-hint">{tab === "guide"
        ? `▲ ▼ choose${canSwitch ? " · OK watch" : ""}${onDemand ? " · ▶ films" : cast ? " · ▶ your apps" : ""} · Back close`
        : tab === "films" ? `◀ ▶ ▲ ▼ choose · OK play · ◀ guide${cast ? " · ▶ your apps" : ""} · Back close`
        : `◀ ${onDemand ? "films" : "guide"} · OK or Back close`}</div>
    </div>
  );
}
