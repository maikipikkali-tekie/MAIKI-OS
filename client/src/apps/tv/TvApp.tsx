// Maiki TV: the player that runs on room TVs, lobby and restaurant monitors (any browser: smart TV, Android TV box,
// Fire TV stick, a PC on a monitor). Open /tv once, pair it in the portal with the 6-digit code, and it plays its
// channel from then on, in step with every other screen on that channel (the running order follows the clock).
//
// Remote: ▲ ▼ (or Channel +/−, Page Up/Down) change channel, digits jump to a channel, OK turns the sound on, G (or Info)
// opens the guide for every channel (TvMenu.tsx), F the films on demand, Back / Esc closes it. Lobby and restaurant
// screens stay on the channel staff chose.
// Films on demand (room TVs, when the property offers them): a film starts from the beginning, or where this stay
// left it. OK pauses, ◀ ▶ jump 30 seconds, Back returns to the channel. A new stay forgets where the last guest was.
// A room TV is also run from the guest's phone (the guest page's "Your TV" card): it waits for commands and carries
// them out. A new stay in the room starts the TV fresh (its own channel, full volume, the welcome with the new name).
// Live channels (IPTV) play the site relay's stream; on a development machine they are simulated by the channel's
// own running order, marked LIVE.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TvEntry, TvFilm, TvGuideFeed, TvSchedule, TvState } from "../../api/types";
import { progressOf } from "../../components/cinema";
import { HlsVideo } from "../../components/livevideo";
import { TvMenu, metaLine, type MenuTab } from "./TvMenu";

const KEY = "maiki.tv.key";
const SOUND = "maiki.tv.sound";
const RESUME = "maiki.tv.resume"; // { stay, at: { mediaId: seconds } }: where this stay stopped each film
const readResume = (stay: string | null): Record<string, number> => {
  try { const r = JSON.parse(localStorage.getItem(RESUME) || "{}"); return r && r.stay === stay && r.at && typeof r.at === "object" ? r.at : {}; } catch { return {}; }
};
const writeResume = (stay: string | null, at: Record<string, number>) => { try { localStorage.setItem(RESUME, JSON.stringify({ stay, at })); } catch { /* storage blocked */ } };
const STATE_MS = 15_000;
const CAST_STATE_MS = 3_000;
const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (ms: number) => { const d = new Date(ms + 3 * 3600000); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
// short clips: "07:31 · 20 s" instead of "07:31 – 07:31"
const span = (a: number, b: number) => (b - a < 120000 ? `${hhmm(a)} · ${Math.round((b - a) / 1000)} s` : `${hhmm(a)} – ${hhmm(b)}`);
// "Fri 27 Dec, 10:00" in property time
const checkout = (iso: string) => `${new Date(Date.parse(iso)).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Africa/Nairobi" })}, ${hhmm(Date.parse(iso))}`;

class ScreenGone extends Error {}
async function tv<T>(method: "GET" | "POST", path: string, body?: unknown, key?: string | null): Promise<T> {
  const res = await fetch(path, {
    method, headers: { "content-type": "application/json", ...(key ? { "x-maiki-screen": key } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) throw new ScreenGone();
  if (!res.ok) throw new Error(String(res.status));
  return res.json() as Promise<T>;
}
const readKey = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const writeKey = (k: string | null) => { try { if (k) localStorage.setItem(KEY, k); else localStorage.removeItem(KEY); } catch { /* storage blocked */ } };

export function TvApp() {
  const [key, setKey] = useState<string | null>(readKey);
  useEffect(() => { document.title = "Maiki TV"; }, []);
  return key ? <Player screenKey={key} onUnpaired={() => { writeKey(null); setKey(null); }} /> : <Pairing onPaired={(k) => { writeKey(k); setKey(k); }} />;
}

// ------------------------------------------------------------------ pairing
function Pairing({ onPaired }: { onPaired: (key: string) => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let alive = true, timer = 0;
    let pair: { pairId: string; secret: string; code: string } | null = null;
    const start = async () => {
      try { pair = await tv("POST", "/v1/tv/pair", {}); if (alive) { setCode(pair!.code); setErr(false); } } catch { if (alive) setErr(true); timer = window.setTimeout(start, 10_000); return; }
      poll();
    };
    const poll = async () => {
      if (!alive || !pair) return;
      try {
        const r = await tv<{ status: string; token?: string }>("POST", "/v1/tv/pair/poll", { pairId: pair.pairId, secret: pair.secret });
        if (r.status === "paired" && r.token) return onPaired(r.token);
        if (r.status === "expired") return start();
      } catch { /* network: keep trying */ }
      timer = window.setTimeout(poll, 3000);
    };
    start();
    return () => { alive = false; clearTimeout(timer); };
  }, [onPaired]);
  return (
    <div className="tv-root grid place-items-center text-center">
      {/* the column grows with the screen like the text does, so a 4K screen looks like a 1080p one, only sharper */}
      <div className="w-full max-w-[72vw] px-[3vw]">
        <div className="tv-kicker text-[2vw] font-bold text-[var(--tv-gold)]">Maiki TV</div>
        <h1 className="tv-title mt-4 text-[3.6vw] font-bold text-white">Pair this screen</h1>
        <p className="mt-3 text-[1.6vw] text-white/70">In the Maiki portal open <b className="text-white">Media › Screens › Pair a screen</b> and type this code:</p>
        <div className="tv-code mt-8 font-mono text-[9vw] font-bold tracking-[0.12em] text-white" data-code={code || ""}>{code ? `${code.slice(0, 3)} ${code.slice(3)}` : "··· ···"}</div>
        <p className="mt-6 text-[1.4vw] text-white/65">{err ? "Cannot reach the Maiki server. Retrying…" : "The code changes every 10 minutes. This screen remembers its pairing."}</p>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ playing
interface Plays { campaignId: string; at: string }
function Player({ screenKey, onUnpaired }: { screenKey: string; onUnpaired: () => void }) {
  const [state, setState] = useState<TvState | null>(null);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [sched, setSched] = useState<TvSchedule | null>(null);
  const [offset, setOffset] = useState(0); // server clock minus ours
  const [now, setNow] = useState(Date.now());
  const [menu, setMenu] = useState<MenuTab | null>(null);
  const [guideFeed, setGuideFeed] = useState<TvGuideFeed | null>(null);
  const [films, setFilms] = useState<TvFilm[] | null>(null);
  const [film, setFilm] = useState<{ item: TvFilm; from: number } | null>(null);
  const [filmPaused, setFilmPaused] = useState(false);
  const [filmPos, setFilmPos] = useState(0);
  const [filmBanner, setFilmBanner] = useState(0);
  const filmVideo = useRef<HTMLVideoElement>(null);
  const menuOpen = useRef(false);
  menuOpen.current = menu !== null;
  const [banner, setBanner] = useState(0); // show the channel / programme banner until this time
  const [welcome, setWelcome] = useState(true);
  const [sound, setSound] = useState(() => { try { return localStorage.getItem(SOUND) === "1"; } catch { return false; } });
  const [failed, setFailed] = useState<string | null>(null);
  const [digits, setDigits] = useState("");
  const [idle, setIdle] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const plays = useRef<Plays[]>([]);
  const playingTitle = useRef("");
  const manual = useRef(false); // the guest picked a channel: keep it until staff push another
  const pushed = useRef<string | null>(null);
  const stayMark = useRef<string | null | undefined>(undefined); // the stay the TV is set up for (undefined: not loaded yet)
  const [volume, setVolume] = useState(100);
  const [remoteNote, setRemoteNote] = useState<{ text: string; until: number } | null>(null);
  const [live, setLive] = useState<{ channelId: string; kind: "hls" | "sim" | "off"; url?: string } | null>(null);

  const t = now + offset;
  const fail = useCallback((e: unknown) => { if (e instanceof ScreenGone) onUnpaired(); }, [onUnpaired]);

  // state (and heartbeat) every 15 s
  const loadState = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const s = await tv<TvState>("GET", `/v1/tv/state?playing=${encodeURIComponent(playingTitle.current)}`, undefined, screenKey);
        if (!alive) return;
        setOffset(Date.parse(s.serverTime) - Date.now());
        setState((old) => (old && old.version === s.version ? old : s));
        // a new guest (or the guest left): back to the TV's own channel and volume, and greet whoever is in now
        if (stayMark.current !== undefined && s.stay !== stayMark.current) { manual.current = false; pushed.current = s.channelId; setChannelId(s.channelId); setVolume(100); setWelcome(!!s.stay); setBanner(Date.now() + 6000); setFilm(null); setMenu(null); writeResume(s.stay, {}); }
        stayMark.current = s.stay;
        // staff pushed a channel (or this is the first load): follow it
        if (s.channelId !== pushed.current) { pushed.current = s.channelId; manual.current = false; setChannelId(s.channelId); setBanner(Date.now() + 6000); }
        else setChannelId((cur) => (cur && s.channels.some((c) => c.id === cur) ? cur : s.channelId));
      } catch (e) { fail(e); }
    };
    loadState.current = load;
    load();
    const id = window.setInterval(load, STATE_MS);
    return () => { alive = false; loadState.current = null; clearInterval(id); };
  }, [screenKey, fail]);

  // the channel's running order: on change, when the state changes, and before it runs out
  const loadSchedule = useCallback(async (cid: string) => {
    try { const s = await tv<TvSchedule>("GET", `/v1/tv/channels/${cid}/schedule`, undefined, screenKey); setSched(s); setOffset(Date.parse(s.serverTime) - Date.now()); } catch (e) { fail(e); }
  }, [screenKey, fail]);
  useEffect(() => { if (channelId) loadSchedule(channelId); }, [channelId, state?.version, loadSchedule]);
  // (depends on "running low", not on the clock itself: a timer reset every tick would never fire)
  const lastEnd = sched && sched.entries.length ? Date.parse(sched.entries[sched.entries.length - 1].end) : 0;
  const low = !!sched && !!channelId && lastEnd - t < 20 * 60000;
  useEffect(() => {
    if (!low || !channelId) return;
    const id = window.setTimeout(() => loadSchedule(channelId), lastEnd ? 5000 : 60_000); // an empty channel: ask once a minute
    return () => clearTimeout(id);
  }, [low, sched, channelId, lastEnd, loadSchedule]);

  // clock
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 500); return () => clearInterval(id); }, []);
  useEffect(() => { if (!welcome) return; const id = window.setTimeout(() => setWelcome(false), 12_000); return () => clearTimeout(id); }, [welcome]);

  const entries = sched && sched.channel.id === channelId ? sched.entries : [];
  const idx = entries.findIndex((e) => Date.parse(e.start) <= t && Date.parse(e.end) > t);
  const cur: TvEntry | null = idx >= 0 ? entries[idx] : null;
  const upNext = entries.slice(idx + 1).filter((e) => e.kind !== "ad").slice(0, 8);
  const media = cur && sched ? sched.media[cur.mediaId] : null;
  const curKey = cur ? `${cur.mediaId}@${cur.start}` : "";

  // start each entry at the right point in time
  const filmOn = !!film;
  useEffect(() => {
    setFailed(null);
    playingTitle.current = film ? `On demand: ${film.item.title}` : cur ? cur.title : "";
    if (filmOn) { video.current?.pause(); return; }
    if (!cur) return;
    setBanner(Date.now() + (cur.kind === "ad" ? 0 : 6000));
    if (cur.kind === "ad" && cur.campaignId && plays.current.length < 500) plays.current.push({ campaignId: cur.campaignId, at: new Date().toISOString() });
    const v = video.current;
    if (!v || cur.image || !media) return;
    const want = media.url;
    if (v.getAttribute("src") !== want) v.setAttribute("src", want);
    const seek = () => { const pos = (Date.now() + offset - Date.parse(cur.start)) / 1000; if (Number.isFinite(pos) && pos > 0.5 && Math.abs(v.currentTime - pos) > 2) v.currentTime = pos; };
    v.muted = !sound;
    const play = () => { seek(); v.play().catch(() => { v.muted = true; v.play().catch(() => {}); }); };
    if (v.readyState >= 1) play(); else v.addEventListener("loadedmetadata", play, { once: true });
    return () => v.removeEventListener("loadedmetadata", play);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curKey, filmOn]);
  useEffect(() => { if (video.current) video.current.muted = !sound; }, [sound]);
  useEffect(() => { for (const v of document.querySelectorAll<HTMLVideoElement>(".tv-root video")) v.volume = volume / 100; }, [volume, curKey, live, film]);
  useEffect(() => { if (filmVideo.current) filmVideo.current.muted = !sound; }, [sound, film]);

  // films on demand: the list when the menu needs it, playing, pausing, and where each one stopped
  const onDemand = !!state?.onDemand;
  const loadFilms = useCallback(async () => {
    try { const r = await tv<{ films: TvFilm[] }>("GET", "/v1/tv/films", undefined, screenKey); setFilms(r.films); return r.films; } catch (e) { fail(e); setFilms([]); return [] as TvFilm[]; }
  }, [screenKey, fail]);
  useEffect(() => { if (menu === "films" && onDemand) loadFilms(); }, [menu, onDemand, loadFilms]);
  useEffect(() => { if (!onDemand) { setFilm(null); setFilms(null); } }, [onDemand]);
  const saveSpot = useCallback((done = false) => {
    const v = filmVideo.current; if (!film || !v) return;
    const at = readResume(stayMark.current ?? null);
    if (done || (v.duration && v.currentTime > v.duration - 120)) delete at[film.item.id]; else if (v.currentTime > 30) at[film.item.id] = Math.floor(v.currentTime);
    writeResume(stayMark.current ?? null, at);
  }, [film]);
  const startFilm = useCallback((f: TvFilm) => {
    const from = readResume(stayMark.current ?? null)[f.id] || 0;
    setFilm({ item: f, from }); setFilmPaused(false); setFilmPos(from); setFilmBanner(Date.now() + 6000); setMenu(null); setWelcome(false); setSound(true);
  }, []);
  const stopFilm = useCallback((done = false) => { saveSpot(done); setFilm(null); setFilmPaused(false); setBanner(Date.now() + 6000); }, [saveSpot]);
  const pauseFilm = useCallback((pause: boolean) => {
    const v = filmVideo.current; if (!v) return;
    if (pause) { v.pause(); saveSpot(); } else v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
    setFilmPaused(pause); setFilmBanner(Date.now() + 6000);
  }, [saveSpot]);
  const seekFilm = useCallback((d: number) => { const v = filmVideo.current; if (v) { v.currentTime = Math.max(0, Math.min((v.duration || 1e9) - 1, v.currentTime + d)); setFilmBanner(Date.now() + 4000); } }, []);
  useEffect(() => { if (!film) return; const id = window.setInterval(() => saveSpot(), 10_000); return () => clearInterval(id); }, [film, saveSpot]);
  // the menu's guide: every channel, now and next, kept fresh while it is open
  useEffect(() => {
    if (menu !== "guide") return;
    let alive = true;
    const load = () => tv<TvGuideFeed>("GET", "/v1/tv/guide", undefined, screenKey).then((g) => { if (alive) setGuideFeed(g); }).catch(fail);
    load();
    const id = window.setInterval(load, 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [menu, screenKey, fail]);

  // advert plays, sent in batches
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!plays.current.length) return;
      const batch = plays.current.splice(0, 50);
      tv("POST", "/v1/tv/plays", { plays: batch }, screenKey).catch((e) => { fail(e); if (plays.current.length < 450) plays.current.unshift(...batch); });
    }, 30_000);
    return () => clearInterval(id);
  }, [screenKey, fail]);

  // remote control
  const channels = useMemo(() => state?.channels || [], [state]);
  const tune = useCallback((cid: string) => { manual.current = true; setChannelId(cid); setBanner(Date.now() + 6000); setWelcome(false); setMenu(null); setFilm((f) => { if (f) saveSpot(); return null; }); }, [saveSpot]);
  const step = useCallback((d: number) => {
    if (!state?.canSwitch || channels.length < 2) return;
    const i = Math.max(0, channels.findIndex((c) => c.id === channelId));
    tune(channels[(i + d + channels.length) % channels.length].id);
  }, [state, channels, channelId, tune]);
  // the guest's phone: wait for commands (long poll); the first ask only learns where the queue is
  const remote = useRef({ step, tune, channels, canSwitch: !!state?.canSwitch, startFilm, stopFilm, pauseFilm, loadFilms, films, filmOn: false });
  remote.current = { step, tune, channels, canSwitch: !!state?.canSwitch, startFilm, stopFilm, pauseFilm, loadFilms, films, filmOn: !!film };
  const isRoom = state?.screen.place === "room";
  useEffect(() => {
    if (!isRoom) return;
    let alive = true, seq: number | null = null, timer = 0;
    const note = (text: string) => setRemoteNote({ text, until: Date.now() + 3500 });
    const run = async (c: { kind: string; channelId?: string; mediaId?: string; volume?: number }) => {
      const r = remote.current;
      if (c.kind === "film" && c.mediaId) { const list = r.films && r.films.some((f) => f.id === c.mediaId) ? r.films : await r.loadFilms(); const f = list.find((x) => x.id === c.mediaId); if (f) { r.startFilm(f); note(`${f.title} · from your phone`); } return; }
      if (c.kind === "pause" && r.filmOn) { r.pauseFilm(true); note("Paused · from your phone"); return; }
      if (c.kind === "resume" && r.filmOn) { r.pauseFilm(false); note("Playing · from your phone"); return; }
      if (c.kind === "stop" && r.filmOn) { r.stopFilm(); note("Back to TV · from your phone"); return; }
      if (c.kind === "channel" && c.channelId && r.canSwitch) { const ch = r.channels.find((x) => x.id === c.channelId); if (ch) { r.tune(ch.id); note(`Channel ${ch.number} · from your phone`); } }
      else if (c.kind === "next") { r.step(1); note("Next channel · from your phone"); }
      else if (c.kind === "prev") { r.step(-1); note("Previous channel · from your phone"); }
      else if (c.kind === "volume" && typeof c.volume === "number") { setVolume(c.volume); setSound(c.volume > 0); note(`Volume ${c.volume}`); }
      else if (c.kind === "mute") { setSound((x) => { note(x ? "Sound off" : "Sound on"); return !x; }); }
    };
    const poll = async () => {
      if (!alive) return;
      try {
        const r = await tv<{ seq: number; commands: { seq: number; kind: string; channelId?: string; mediaId?: string; volume?: number }[] }>("GET", seq == null ? "/v1/tv/commands" : `/v1/tv/commands?after=${seq}&wait=25`, undefined, screenKey);
        if (!alive) return;
        if (seq != null) for (const c of r.commands) await run(c);
        seq = r.seq;
        timer = window.setTimeout(poll, 50);
      } catch (e) { fail(e); timer = window.setTimeout(poll, 10_000); }
    };
    poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [isRoom, screenKey, fail]);

  // a live channel: ask how to play it whenever it is tuned
  const tunedLive = !!channels.find((c) => c.id === channelId)?.live;
  useEffect(() => {
    if (!channelId || !tunedLive) { setLive(null); return; }
    let alive = true;
    tv<{ kind: "hls" | "sim"; url?: string }>("GET", `/v1/tv/channels/${channelId}/live`, undefined, screenKey)
      .then((r) => { if (alive) setLive({ channelId, kind: r.kind, url: r.url }); })
      .catch((e) => { fail(e); if (alive) setLive({ channelId, kind: "off" }); });
    return () => { alive = false; };
  }, [channelId, tunedLive, screenKey, fail]);
  const liveNow = live && live.channelId === channelId ? live : null;

  const onDemandRef = useRef(false); onDemandRef.current = onDemand;
  const cast = state?.cast || null;
  const castRef = useRef(false); castRef.current = !!cast;
  useEffect(() => { if (menu === "cast" && !cast) setMenu(null); }, [menu, cast]); // the stay ended: the key is gone
  // "Your apps" shows the room's Wi-Fi key: ask for it as the page opens and every 3 s while it is open, so a key
  // reception has just made shows at once (not at the next 15 s check)
  useEffect(() => {
    if (menu !== "cast") return;
    loadState.current?.();
    const id = window.setInterval(() => loadState.current?.(), CAST_STATE_MS);
    return () => clearInterval(id);
  }, [menu]);
  const filmRef = useRef(false); filmRef.current = !!film;
  const filmPausedRef = useRef(false); filmPausedRef.current = filmPaused;
  useEffect(() => {
    if (!digits) return;
    const id = window.setTimeout(() => { const c = channels.find((x) => x.number === Number(digits)); if (c && state?.canSwitch) tune(c.id); setDigits(""); }, 1300);
    return () => clearTimeout(id);
  }, [digits, channels, state, tune]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key;
      setIdle(false);
      if (menuOpen.current) return; // the menu has the keys
      if (k === "g" || k === "G" || k === "Info" || k === "Guide" || k === "ContextMenu") { setMenu("guide"); setWelcome(false); return; }
      if ((k === "f" || k === "F") && onDemandRef.current) { setMenu("films"); setWelcome(false); return; }
      if ((k === "c" || k === "C") && castRef.current) { setMenu("cast"); setWelcome(false); return; }
      if (filmRef.current) {
        if (k === "Enter" || k === " " || k === "MediaPlayPause") { pauseFilm(!filmPausedRef.current); e.preventDefault(); }
        else if (k === "ArrowLeft" || k === "MediaRewind") { seekFilm(-30); e.preventDefault(); }
        else if (k === "ArrowRight" || k === "MediaFastForward") { seekFilm(30); e.preventDefault(); }
        else if (k === "Escape" || k === "Backspace" || k === "BrowserBack" || k === "GoBack" || k === "MediaStop") { stopFilm(); e.preventDefault(); }
        else if (["ArrowUp", "PageUp", "ChannelUp", "ArrowDown", "PageDown", "ChannelDown"].includes(k)) { stopFilm(); step(["ArrowUp", "PageUp", "ChannelUp"].includes(k) ? 1 : -1); e.preventDefault(); }
        return;
      }
      if (["ArrowUp", "PageUp", "ChannelUp", "MediaTrackNext"].includes(k)) { step(1); e.preventDefault(); }
      else if (["ArrowDown", "PageDown", "ChannelDown", "MediaTrackPrevious"].includes(k)) { step(-1); e.preventDefault(); }
      else if (/^[0-9]$/.test(k)) setDigits((d) => (d + k).slice(-3));
      else if (k === "Escape" || k === "Backspace" || k === "BrowserBack" || k === "GoBack") setWelcome(false);
      else if (k === "Enter" || k === " ") { setSound(true); try { localStorage.setItem(SOUND, "1"); } catch { /* ignore */ } setBanner(Date.now() + 6000); setWelcome(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, pauseFilm, seekFilm, stopFilm]);
  // hide the mouse pointer when nobody is using it
  useEffect(() => {
    let id = window.setTimeout(() => setIdle(true), 4000);
    const move = () => { setIdle(false); clearTimeout(id); id = window.setTimeout(() => setIdle(true), 4000); };
    window.addEventListener("mousemove", move);
    return () => { clearTimeout(id); window.removeEventListener("mousemove", move); };
  }, []);

  const ch = channels.find((c) => c.id === channelId);
  const showBanner = now < banner;
  const progress = cur ? progressOf(cur, t) : 0;
  const ann = state?.announcement && Date.parse(state.announcement.endsAt) > t ? state.announcement : null;

  const streaming = liveNow?.kind === "hls" && !!liveNow.url;
  const info = cur && sched ? sched.media[cur.mediaId] : undefined;
  const left = cur ? Math.max(0, Math.round((Date.parse(cur.end) - t) / 60000)) : 0;
  const showFilmBar = !!film && (filmPaused || now < filmBanner);
  return (
    <div className={`tv-root ${idle ? "tv-idle" : ""}`} data-screen={state?.screen.id || ""} data-channel={channelId || ""} data-live={liveNow ? liveNow.kind : ""} onClick={() => { setSound(true); setWelcome(false); }}>
      <video ref={video} className={`tv-video ${cur && !cur.image && !failed && !streaming && liveNow?.kind !== "off" && !film ? "" : "hidden"}`} playsInline autoPlay muted
        onError={() => setFailed(cur ? cur.title : "")} onEnded={() => setNow(Date.now())} data-entry={cur && !cur.image ? cur.mediaId : ""} />
      {film && (
        <video ref={filmVideo} key={film.item.id} className="tv-video tv-film-video" src={film.item.url} autoPlay playsInline data-film={film.item.id}
          onLoadedMetadata={(e) => { const v = e.currentTarget; if (film.from > 0 && film.from < (v.duration || 0) - 5) v.currentTime = film.from; v.muted = !sound; v.play().catch(() => { v.muted = true; v.play().catch(() => {}); }); }}
          onTimeUpdate={(e) => setFilmPos(e.currentTarget.currentTime)} onEnded={() => stopFilm(true)} onError={() => { setFilm(null); setFailed(`${film.item.title}`); }} />
      )}
      {film && showFilmBar && (
        <div className="tv-banner tv-film-bar" data-paused={filmPaused ? "1" : ""}>
          <div className="tv-kicker text-[1.35vw] font-semibold text-white/75">{filmPaused ? "Paused" : "On demand"}{metaLine(film.item, false) ? ` · ${metaLine(film.item, false)}` : ""}</div>
          <div className="tv-title text-[2.6vw] font-bold">{film.item.title}</div>
          <div className="tv-progress"><span style={{ width: `${film.item.durationSec ? Math.min(100, (filmPos / film.item.durationSec) * 100) : 0}%` }} /></div>
          <div className="mt-1 flex justify-between gap-[2vw] text-[1.3vw] text-white/75"><span>{Math.floor(filmPos / 60)} min{film.item.durationSec ? ` of ${Math.round(film.item.durationSec / 60)}` : ""}</span><span>OK {filmPaused ? "play" : "pause"} · ◀ ▶ 30 s · Back to TV</span></div>
        </div>
      )}
      {!film && streaming && <HlsVideo url={liveNow!.url!} muted={!sound} className="tv-video" label={`${ch ? ch.name : "Live channel"}, live`} onFail={() => setLive({ channelId: liveNow!.channelId, kind: "off" })} />}
      {!film && cur?.image && media && !streaming && <img className="tv-picture" src={media.url} alt={cur.title} data-entry={cur.mediaId} />}
      {!film && liveNow?.kind === "off" && (
        <div className="tv-card">
          <div className="tv-kicker text-[1.6vw] font-bold text-[var(--tv-gold)]">{ch ? `Channel ${ch.number} · live` : "Live"}</div>
          <div className="tv-title mt-4 text-[3.6vw] font-bold text-white">{ch ? ch.name : "Live channel"}</div>
          <div className="mt-2 text-[1.6vw] text-white/70">This live channel is not available right now.</div>
        </div>
      )}
      {!film && !streaming && liveNow?.kind !== "off" && (!cur || failed) && (
        <div className="tv-card">
          <div className="tv-kicker text-[1.6vw] font-bold text-[var(--tv-gold)]">{ch ? `Channel ${ch.number}` : "Maiki TV"}</div>
          <div className="tv-title mt-4 text-[3.6vw] font-bold text-white">{failed ? failed : ch ? ch.name : state?.property.name || "Maiki TV"}</div>
          <div className="mt-2 text-[1.6vw] text-white/70">{failed ? "This programme cannot be played right now." : sched ? "Nothing is scheduled right now." : "Tuning…"}</div>
          {upNext[0] && <div className="mt-6 text-[1.5vw] text-white/75">Next at {hhmm(Date.parse(upNext[0].start))}: {upNext[0].title}</div>}
        </div>
      )}

      {/* top: channel and clock */}
      <div className="tv-top">
        <div className={`tv-chip transition-opacity ${(showBanner && !film) || menu ? "opacity-100" : "opacity-0"}`}>{ch ? <><b>{ch.number}</b> {ch.name}</> : null}{digits && <b className="ml-3">{digits}_</b>}</div>
        <div className="tv-clock">{liveNow && liveNow.kind !== "off" && <span className="tv-live" data-sim={liveNow.kind === "sim" ? "1" : ""}>Live{liveNow.kind === "sim" ? " · simulated" : ""}</span>}{cur?.kind === "ad" && !streaming && !film && <span className="tv-ad">Advert</span>}{hhmm(t)}</div>
      </div>
      {remoteNote && now < remoteNote.until && <div className="tv-remote-note" role="status">{remoteNote.text}</div>}

      {/* bottom: what is on, then the ticker */}
      {cur && cur.kind !== "ad" && !streaming && !film && (
        <div className={`tv-banner transition-opacity ${showBanner ? "opacity-100" : "opacity-0"}`}>
          <div className="tv-kicker text-[1.35vw] font-semibold text-white/75">Now · {span(Date.parse(cur.start), Date.parse(cur.end))}{left >= 2 ? ` · ${left} min left` : ""}</div>
          <div className="tv-title text-[2.6vw] font-bold">{cur.title}</div>
          {info && metaLine({ genre: info.genre, year: info.year, rating: cur.rating }, false) && <div className="tv-meta text-[1.3vw] text-white/75">{metaLine({ genre: info.genre, year: info.year, rating: cur.rating }, false)}</div>}
          {info?.description && <div className="tv-desc mt-1 text-[1.35vw] text-white/85">{info.description}</div>}
          <div className="tv-progress"><span style={{ width: `${progress * 100}%` }} /></div>
          {upNext[0] && <div className="mt-1 text-[1.35vw] text-white/75">Next {hhmm(Date.parse(upNext[0].start))}: {upNext[0].title}</div>}
          <div className="mt-2 text-[1.3vw] text-white/65">{!sound ? "Press OK for sound · " : ""}G guide{onDemand ? " · F films on demand" : ""}</div>
        </div>
      )}
      {state && state.ticker.length > 0 && (
        <div className="tv-ticker" aria-live="off"><div className="tv-ticker-run">{[...state.ticker, ...state.ticker].map((x, i) => <span key={i}>{x}</span>)}</div></div>
      )}

      {/* the menu: the guide for every channel, and films on demand */}
      {menu && (
        <TvMenu tab={menu} onTab={(x) => setMenu((x === "films" && !onDemand) || (x === "cast" && !cast) ? "guide" : x)} guide={guideFeed} films={films} channelId={channelId} canSwitch={!!state?.canSwitch} onDemand={onDemand} cast={cast} t={t}
          onTune={tune} onFilm={startFilm} onClose={() => setMenu(null)} resumeOf={(id) => readResume(stayMark.current ?? null)[id] || 0} />
      )}

      {/* room welcome */}
      {welcome && state?.welcome && !ann && (
        <div className="tv-welcome" onClick={(e) => { e.stopPropagation(); setWelcome(false); }}>
          <div className="tv-kicker text-[1.6vw] font-bold text-[var(--tv-gold)]">{state.property.name}</div>
          <div className="tv-title mt-4 text-[5vw] font-bold" data-guest={state.welcome.guestName || ""}>{state.welcome.guestName ? `${state.welcome.title.replace(/[!.]+$/, "")}, ${state.welcome.guestName}!` : state.welcome.title}</div>
          {state.screen.roomNumber && <div className="mt-1 text-[2vw] text-white/85">Room {state.screen.roomNumber}{state.welcome.checkoutAt ? ` · check-out ${checkout(state.welcome.checkoutAt)}` : ""}</div>}
          {state.welcome.text && <p className="mx-auto mt-4 max-w-[60vw] text-[1.6vw] text-white/85">{state.welcome.text}</p>}
          {state.welcome.openNow.length > 0 && <div className="tv-open-now mt-4 text-[1.4vw] text-white/75">Open now: {state.welcome.openNow.join(" · ")}</div>}
          {state.welcome.wifi && (
            <div className="tv-wifi mt-6 inline-block text-left text-[1.5vw]">
              <div className="text-white/70">Wi-Fi</div>
              <div><b>{state.welcome.wifi.name}</b>{state.welcome.wifi.password ? <> · password <b className="font-mono">{state.welcome.wifi.password}</b></> : state.welcome.wifi.perRoom ? <> · ask reception for the key</> : null}</div>
            </div>
          )}
          {cast && <div className="tv-cast-hint mt-4 text-[1.4vw] text-white/80">Watch Netflix or YouTube from your phone: open the menu, then <b>Your apps</b></div>}
          <div className="mt-6 text-[1.4vw] text-white/65">Press OK to start watching</div>
        </div>
      )}

      {/* announcement from staff: over everything */}
      {ann && (
        <div className="tv-announce" role="alert" data-announcement={ann.id}>
          <div className="tv-kicker text-[1.6vw] font-bold text-white/80">{state?.property.name} · Announcement</div>
          <div className="tv-title mt-6 text-[3.8vw] font-bold leading-tight">{ann.text}</div>
        </div>
      )}
    </div>
  );
}
