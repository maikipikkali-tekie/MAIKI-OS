// Maiki TV: the player that runs on room TVs, lobby and restaurant monitors (any browser: smart TV, Android TV box,
// Fire TV stick, a PC on a monitor). Open /tv once, pair it in the portal with the 6-digit code, and it plays its
// channel from then on, in step with every other screen on that channel (the running order follows the clock).
//
// Remote: ▲ ▼ (or Channel +/−, Page Up/Down) change channel, digits jump to a channel, OK turns the sound on, G (or Info)
// opens the guide, Back / Esc closes it. Lobby and restaurant screens stay on the channel staff chose.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TvEntry, TvSchedule, TvState } from "../../api/types";
import { progressOf } from "../../components/cinema";

const KEY = "maiki.tv.key";
const SOUND = "maiki.tv.sound";
const STATE_MS = 15_000;
const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (ms: number) => { const d = new Date(ms + 3 * 3600000); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
// short clips: "07:31 · 20 s" instead of "07:31 – 07:31"
const span = (a: number, b: number) => (b - a < 120000 ? `${hhmm(a)} · ${Math.round((b - a) / 1000)} s` : `${hhmm(a)} – ${hhmm(b)}`);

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
      <div className="max-w-3xl px-10">
        <div className="text-[2vw] font-semibold tracking-[0.3em] text-white/60">MAIKI TV</div>
        <h1 className="mt-6 text-[3.2vw] font-semibold text-white">Pair this screen</h1>
        <p className="mt-3 text-[1.6vw] text-white/70">In the Maiki portal open <b className="text-white">Media › Screens › Pair a screen</b> and type this code:</p>
        <div className="tv-code mt-8 font-mono text-[9vw] font-bold tracking-[0.12em] text-white" data-code={code || ""}>{code ? `${code.slice(0, 3)} ${code.slice(3)}` : "··· ···"}</div>
        <p className="mt-6 text-[1.2vw] text-white/50">{err ? "Cannot reach the Maiki server. Retrying…" : "The code changes every 10 minutes. This screen remembers its pairing."}</p>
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
  const [guide, setGuide] = useState(false);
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

  const t = now + offset;
  const fail = useCallback((e: unknown) => { if (e instanceof ScreenGone) onUnpaired(); }, [onUnpaired]);

  // state (and heartbeat) every 15 s
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const s = await tv<TvState>("GET", `/v1/tv/state?playing=${encodeURIComponent(playingTitle.current)}`, undefined, screenKey);
        if (!alive) return;
        setOffset(Date.parse(s.serverTime) - Date.now());
        setState((old) => (old && old.version === s.version ? old : s));
        // staff pushed a channel (or this is the first load): follow it
        if (s.channelId !== pushed.current) { pushed.current = s.channelId; manual.current = false; setChannelId(s.channelId); setBanner(Date.now() + 6000); }
        else setChannelId((cur) => (cur && s.channels.some((c) => c.id === cur) ? cur : s.channelId));
      } catch (e) { fail(e); }
    };
    load();
    const id = window.setInterval(load, STATE_MS);
    return () => { alive = false; clearInterval(id); };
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
  useEffect(() => { const id = window.setTimeout(() => setWelcome(false), 12_000); return () => clearTimeout(id); }, []);

  const entries = sched && sched.channel.id === channelId ? sched.entries : [];
  const idx = entries.findIndex((e) => Date.parse(e.start) <= t && Date.parse(e.end) > t);
  const cur: TvEntry | null = idx >= 0 ? entries[idx] : null;
  const upNext = entries.slice(idx + 1).filter((e) => e.kind !== "ad").slice(0, 8);
  const media = cur && sched ? sched.media[cur.mediaId] : null;
  const curKey = cur ? `${cur.mediaId}@${cur.start}` : "";

  // start each entry at the right point in time
  useEffect(() => {
    setFailed(null);
    playingTitle.current = cur ? cur.title : "";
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
  }, [curKey]);
  useEffect(() => { if (video.current) video.current.muted = !sound; }, [sound]);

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
  const tune = useCallback((cid: string) => { manual.current = true; setChannelId(cid); setBanner(Date.now() + 6000); setWelcome(false); }, []);
  const step = useCallback((d: number) => {
    if (!state?.canSwitch || channels.length < 2) return;
    const i = Math.max(0, channels.findIndex((c) => c.id === channelId));
    tune(channels[(i + d + channels.length) % channels.length].id);
  }, [state, channels, channelId, tune]);
  useEffect(() => {
    if (!digits) return;
    const id = window.setTimeout(() => { const c = channels.find((x) => x.number === Number(digits)); if (c && state?.canSwitch) tune(c.id); setDigits(""); }, 1300);
    return () => clearTimeout(id);
  }, [digits, channels, state, tune]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key;
      if (["ArrowUp", "PageUp", "ChannelUp", "MediaTrackNext"].includes(k)) { step(1); e.preventDefault(); }
      else if (["ArrowDown", "PageDown", "ChannelDown", "MediaTrackPrevious"].includes(k)) { step(-1); e.preventDefault(); }
      else if (/^[0-9]$/.test(k)) setDigits((d) => (d + k).slice(-3));
      else if (k === "g" || k === "G" || k === "Info" || k === "Guide" || k === "ContextMenu") setGuide((g) => !g);
      else if (k === "Escape" || k === "Backspace" || k === "BrowserBack" || k === "GoBack") { setGuide(false); setWelcome(false); }
      else if (k === "Enter" || k === " ") { setSound(true); try { localStorage.setItem(SOUND, "1"); } catch { /* ignore */ } setBanner(Date.now() + 6000); setWelcome(false); }
      setIdle(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);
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

  return (
    <div className={`tv-root ${idle ? "tv-idle" : ""}`} data-screen={state?.screen.id || ""} data-channel={channelId || ""} onClick={() => { setSound(true); setWelcome(false); }}>
      <video ref={video} className={`tv-video ${cur && !cur.image && !failed ? "" : "hidden"}`} playsInline autoPlay muted
        onError={() => setFailed(cur ? cur.title : "")} onEnded={() => setNow(Date.now())} data-entry={cur && !cur.image ? cur.mediaId : ""} />
      {cur?.image && media && <img className="tv-picture" src={media.url} alt={cur.title} data-entry={cur.mediaId} />}
      {(!cur || failed) && (
        <div className="tv-card">
          <div className="text-[1.6vw] tracking-[0.3em] text-white/50">{ch ? `CHANNEL ${ch.number}` : "MAIKI TV"}</div>
          <div className="mt-4 text-[3.4vw] font-semibold text-white">{failed ? failed : ch ? ch.name : state?.property.name || "Maiki TV"}</div>
          <div className="mt-2 text-[1.5vw] text-white/60">{failed ? "This programme cannot be played right now." : sched ? "Nothing is scheduled right now." : "Tuning…"}</div>
          {upNext[0] && <div className="mt-6 text-[1.4vw] text-white/70">Next at {hhmm(Date.parse(upNext[0].start))}: {upNext[0].title}</div>}
        </div>
      )}

      {/* top: channel and clock */}
      <div className="tv-top">
        <div className={`tv-chip transition-opacity ${showBanner || guide ? "opacity-100" : "opacity-0"}`}>{ch ? <><b>{ch.number}</b> {ch.name}</> : null}{digits && <b className="ml-3">{digits}_</b>}</div>
        <div className="tv-clock">{cur?.kind === "ad" && <span className="tv-ad">Advert</span>}{hhmm(t)}</div>
      </div>

      {/* bottom: what is on, then the ticker */}
      {cur && cur.kind !== "ad" && (
        <div className={`tv-banner transition-opacity ${showBanner ? "opacity-100" : "opacity-0"}`}>
          <div className="text-[1.1vw] uppercase tracking-widest text-white/60">Now · {span(Date.parse(cur.start), Date.parse(cur.end))}</div>
          <div className="text-[2.4vw] font-semibold">{cur.title}</div>
          <div className="tv-progress"><span style={{ width: `${progress * 100}%` }} /></div>
          {upNext[0] && <div className="mt-1 text-[1.2vw] text-white/70">Next {hhmm(Date.parse(upNext[0].start))}: {upNext[0].title}</div>}
          {!sound && <div className="mt-2 text-[1.1vw] text-white/60">Press OK for sound</div>}
        </div>
      )}
      {state && state.ticker.length > 0 && (
        <div className="tv-ticker" aria-live="off"><div className="tv-ticker-run">{[...state.ticker, ...state.ticker].map((x, i) => <span key={i}>{x}</span>)}</div></div>
      )}

      {/* guide */}
      {guide && (
        <div className="tv-guide" role="dialog" aria-label="Programme guide">
          <div className="text-[1.2vw] uppercase tracking-widest text-white/60">Guide</div>
          {state?.canSwitch && (
            <div className="mt-3 flex flex-wrap gap-2">
              {channels.map((c) => <button key={c.id} onClick={(e) => { e.stopPropagation(); tune(c.id); }} className={`tv-guide-ch ${c.id === channelId ? "on" : ""}`}><b>{c.number}</b> {c.name}</button>)}
            </div>
          )}
          <div className="mt-4 text-[1.6vw] font-semibold">{ch ? `${ch.number} · ${ch.name}` : ""}</div>
          <ol className="mt-2 space-y-1 text-[1.3vw]">
            {cur && cur.kind !== "ad" && <li className="text-white"><b className="tv-time">{hhmm(Date.parse(cur.start))}</b>{cur.title} <span className="text-white/50">· now</span></li>}
            {upNext.map((e) => <li key={e.start + e.mediaId} className="text-white/80"><b className="tv-time">{hhmm(Date.parse(e.start))}</b>{e.title}{e.fixed && <span className="text-white/50"> · programme</span>}</li>)}
          </ol>
          <div className="mt-4 text-[1vw] text-white/50">{state?.canSwitch ? "▲ ▼ change channel · " : ""}Back to close</div>
        </div>
      )}

      {/* room welcome */}
      {welcome && state?.welcome && !ann && (
        <div className="tv-welcome" onClick={(e) => { e.stopPropagation(); setWelcome(false); }}>
          <div className="text-[1.4vw] tracking-[0.3em] text-white/60">{state.property.name.toUpperCase()}</div>
          <div className="mt-4 text-[5vw] font-semibold">{state.welcome.title}</div>
          {state.screen.roomNumber && <div className="mt-1 text-[2vw] text-white/80">Room {state.screen.roomNumber}</div>}
          {state.welcome.text && <p className="mx-auto mt-4 max-w-[60vw] text-[1.6vw] text-white/80">{state.welcome.text}</p>}
          {state.welcome.wifi && (
            <div className="tv-wifi mt-6 inline-block text-left text-[1.5vw]">
              <div className="text-white/60">Wi-Fi</div>
              <div><b>{state.welcome.wifi.name}</b>{state.welcome.wifi.password && <> · password <b className="font-mono">{state.welcome.wifi.password}</b></>}</div>
            </div>
          )}
          <div className="mt-6 text-[1.1vw] text-white/50">Press OK to start watching</div>
        </div>
      )}

      {/* announcement from staff: over everything */}
      {ann && (
        <div className="tv-announce" role="alert" data-announcement={ann.id}>
          <div className="text-[1.3vw] tracking-[0.3em] text-white/70">{state?.property.name.toUpperCase()} · ANNOUNCEMENT</div>
          <div className="mt-6 text-[3.6vw] font-semibold leading-tight">{ann.text}</div>
        </div>
      )}
    </div>
  );
}
