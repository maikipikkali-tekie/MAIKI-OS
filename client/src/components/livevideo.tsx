// Live and recorded video for Maiki Vision (CCTV) and live TV channels.
//
// Video comes from the property's site relay through the Maiki server as short-lived signed links (HLS for live, MP4
// for recordings); the page never learns the relay's address or password. Safari and most smart TVs play HLS
// themselves; everywhere else hls.js (Apache-2.0, its light build) is loaded the first time it is needed, so pages
// without video never download it. Simulated cameras (development, demo) are drawn by the server: live = a fresh picture twice a second,
// playback = the picture of each moment, so every screen works with nothing recorded.
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { errText, get } from "../api/client";
import type { LiveInfo, PlaybackInfo, Recordings } from "../api/types";
import { useFrame } from "./cinema";

const HLS_TYPE = "application/vnd.apple.mpegurl";
type HlsLike = { loadSource(u: string): void; attachMedia(v: HTMLVideoElement): void; destroy(): void; on(e: string, f: (ev: unknown, d: { fatal?: boolean }) => void): void };

/** Plays an HLS link in a <video>. Calls onFail when the stream cannot be played (the caller may ask for a new link). */
export function HlsVideo({ url, muted = true, className, onFail, label }: { url: string; muted?: boolean; className?: string; onFail?: (why: string) => void; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    let hls: HlsLike | null = null, alive = true;
    const play = () => { v.play().catch(() => { v.muted = true; v.play().catch(() => {}); }); };
    if (v.canPlayType(HLS_TYPE)) { v.src = url; v.addEventListener("loadedmetadata", play, { once: true }); }
    else {
      import("hls.js/light").then(({ default: Hls }) => {
        if (!alive) return;
        if (!Hls.isSupported()) { onFail?.("this browser cannot play live video"); return; }
        // no worker: the page's security policy allows scripts from this server only
        hls = new Hls({ enableWorker: false, lowLatencyMode: true, backBufferLength: 30 }) as unknown as HlsLike;
        hls.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) onFail?.("the live stream stopped"); });
        hls.loadSource(url);
        hls.attachMedia(v);
        v.addEventListener("loadedmetadata", play, { once: true });
      }).catch(() => onFail?.("the video player could not load"));
    }
    return () => { alive = false; v.removeEventListener("loadedmetadata", play); if (hls) hls.destroy(); v.removeAttribute("src"); v.load(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  return <video ref={ref} className={className} muted={muted} playsInline autoPlay aria-label={label} data-hls={url ? "on" : ""} />;
}

/** One camera, live: video from the relay, drawn pictures for a simulated camera, or still pictures. */
export function LiveCamera({ cameraId, name, className }: { cameraId: string; name: string; className?: string }) {
  const [info, setInfo] = useState<LiveInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [n, setN] = useState(0); // asks for a fresh link after a failure, or before the link runs out
  useEffect(() => {
    let alive = true;
    get<LiveInfo>(`/v1/vision/cameras/${cameraId}/live`).then((i) => { if (alive) { setInfo(i); setErr(null); } }).catch((e) => { if (alive) setErr(errText(e)); });
    return () => { alive = false; };
  }, [cameraId, n]);
  useEffect(() => {
    if (!info || info.kind !== "hls") return;
    const id = window.setTimeout(() => setN((x) => x + 1), Math.max(60, info.expiresInSec - 60) * 1000);
    return () => clearTimeout(id);
  }, [info]);
  const still = useFrame(info && info.kind !== "hls" ? `/v1/vision/cameras/${cameraId}/frame` : null, info?.kind === "sim" ? 500 : 1000);
  if (err) return <div className={`cam-off ${className || ""}`}>{err}</div>;
  if (!info) return <div className={`cam-off ${className || ""}`}>Connecting…</div>;
  if (info.kind === "hls") return <HlsVideo url={info.url} className={className} label={`${name} live video`} onFail={() => window.setTimeout(() => setN((x) => x + 1), 3000)} />;
  return (
    <div className={`relative h-full ${className || ""}`} data-live={info.kind}>
      {still.src && !still.err ? <img src={still.src} alt={`${name} live`} className="h-full w-full object-cover" /> : <div className="cam-off">{still.err || "Connecting…"}</div>}
      {info.kind === "sim" && <span className="vision-sim-tag">Simulated</span>}
    </div>
  );
}

/** A stretch of a recording: MP4 from the relay, or the drawn pictures of a simulated camera stepped through time. */
export function Playback({ info, framePath, name, onTime }: { info: PlaybackInfo; framePath: (iso: string) => string; name: string; onTime?: (ms: number) => void }) {
  const start = Date.parse(info.start);
  const [pos, setPos] = useState(0); // seconds into the stretch
  const [playing, setPlaying] = useState(true);
  useEffect(() => { setPos(0); setPlaying(true); }, [info.start, info.secs]);
  useEffect(() => {
    if (info.kind !== "sim" || !playing) return;
    const id = window.setInterval(() => setPos((p) => { const q = p + 1 / info.fps; if (q >= info.secs) { setPlaying(false); return info.secs; } return q; }), 1000 / info.fps);
    return () => clearInterval(id);
  }, [info, playing]);
  const at = new Date(start + Math.floor(pos * 2) * 500).toISOString();
  useEffect(() => { onTime?.(Date.parse(at)); }, [at, onTime]);
  const f = useFrame(info.kind === "sim" ? framePath(at) : null, 0);
  if (info.kind === "mp4") return <video className="w-full rounded-lg" src={info.url} controls autoPlay muted playsInline aria-label={`${name} recording`} data-playback="mp4" />;
  return (
    <div className="vision-playback" data-playback="sim" data-at={at}>
      {f.src ? <img src={f.src} alt={`${name} at ${clock(Date.parse(at))}`} className="w-full rounded-lg" /> : <div className="vision-wait">{f.err || "Loading…"}</div>}
      <div className="mt-2 flex items-center gap-3 text-sm">
        <button className="cine-btn vision-play" onClick={() => { if (pos >= info.secs) setPos(0); setPlaying(!playing); }}>{playing ? "Pause" : "Play"}</button>
        <input type="range" min={0} max={info.secs} step={0.5} value={pos} onChange={(e) => { setPos(Number(e.target.value)); setPlaying(false); }} aria-label="Position in the recording" className="flex-1" />
        <span className="tabular-nums text-mute">{clock(Date.parse(at))}</span>
        <span className="vision-sim-tag static">Simulated</span>
      </div>
    </div>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
/** HH:MM:SS in property time (East Africa Time). */
export const clock = (ms: number) => { const d = new Date(ms + 3 * 3600000); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; };

/** A day of recordings as a bar: recorded stretches are filled; click anywhere recorded to watch from there. */
export function Timeline({ rec, at, onPick }: { rec: Recordings; at: number | null; onPick: (ms: number) => void }) {
  const from = Date.parse(rec.from), len = Date.parse(rec.to) - from;
  const pct = (ms: number) => `${Math.max(0, Math.min(100, ((ms - from) / len) * 100))}%`;
  const now = Date.now();
  const pick = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const ms = Math.min(now - 5000, from + ((e.clientX - r.left) / r.width) * len);
    onPick(Math.floor(ms / 1000) * 1000);
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 3600000 : 60000;
    if (e.key === "ArrowLeft" && at != null) { onPick(Math.max(from, at - step)); e.preventDefault(); }
    if (e.key === "ArrowRight" && at != null) { onPick(Math.min(now - 5000, at + step)); e.preventDefault(); }
  };
  return (
    <div>
      <div className="vision-timeline" role="slider" tabIndex={0} aria-label="Choose a moment to watch" aria-valuemin={from} aria-valuemax={from + len} aria-valuenow={at ?? from}
        aria-valuetext={at != null ? clock(at) : "none"} onClick={pick} onKeyDown={keys}>
        {rec.spans.map((s) => <span key={s.start} className="vision-span" style={{ left: pct(Date.parse(s.start)), width: `${(s.secs * 1000 / len) * 100}%` }} />)}
        {now < from + len && <span className="vision-future" style={{ left: pct(now) }} />}
        {at != null && <span className="vision-cursor" style={{ left: pct(at) }} />}
      </div>
      <div className="mt-1 flex justify-between text-[11px] tabular-nums text-mute"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>
    </div>
  );
}
