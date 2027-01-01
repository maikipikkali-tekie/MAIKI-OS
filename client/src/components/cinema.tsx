// Maiki Cinema: the shared look of TV & media and CCTV. It follows the system theme (index.css, "Maiki Cinema"): only
// pictures are dark screens in both themes. A hero billboard, rows that scroll sideways with arrow buttons, cards that lift and show their details on hover or keyboard
// focus, and a details sheet. Artwork is the media itself: a still from the video, the picture, or (with no file) a
// colour field drawn from the title, so every card looks different without any poster files.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { getBlob } from "../api/client";
import { cx } from "../lib/format";

/** A colour field from any text: the same title always gets the same two hues. */
export function tint(text: string): CSSProperties {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const a = Math.abs(h) % 360, b = (a + 40 + (Math.abs(h >> 8) % 80)) % 360;
  return { background: `radial-gradient(120% 90% at 15% 10%, hsl(${a} 70% 42% / .95), transparent 60%), radial-gradient(90% 90% at 90% 100%, hsl(${b} 65% 30%), transparent 65%), #0b1216` };
}

// ---- stills: one frame of a video, drawn once into a small JPEG and kept for the session (a row of cards is then just
// pictures, not dozens of video players). At most three are made at a time.
const stills = new Map<string, Promise<string | null>>();
let running = 0;
const waiting: (() => void)[] = [];
const slot = () => (running < 3 ? (running++, Promise.resolve()) : new Promise<void>((r) => waiting.push(() => { running++; r(); })));
const release = () => { running--; waiting.shift()?.(); };
function makeStill(url: string, at: number): Promise<string | null> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.muted = true; v.preload = "auto"; v.playsInline = true;
    let done = false;
    const finish = (src: string | null) => { if (done) return; done = true; clearTimeout(timer); v.removeAttribute("src"); v.load(); resolve(src); };
    const timer = window.setTimeout(() => finish(null), 15000);
    v.addEventListener("error", () => finish(null), { once: true });
    // Like a poster frame: if the chosen moment is nearly black (a fade-in, a night opening), look further in.
    const tries: number[] = [];
    v.addEventListener("loadedmetadata", () => {
      const d = v.duration && isFinite(v.duration) ? v.duration : at * 3;
      const end = Math.max(0, d - 0.5);
      for (const t of [at, at * 2.5, d * 0.4, d * 0.6]) { const c = Math.min(t, end); if (!tries.some((x) => Math.abs(x - c) < 0.5)) tries.push(c); }
      v.currentTime = tries.shift()!;
    }, { once: true });
    const w = 480;
    const c = document.createElement("canvas");
    v.addEventListener("seeked", () => {
      try {
        const h = Math.round((w * (v.videoHeight || 9)) / (v.videoWidth || 16));
        c.width = w; c.height = h;
        const g = c.getContext("2d", { willReadFrequently: true })!;
        g.drawImage(v, 0, 0, w, h);
        if (tries.length) {
          const px = g.getImageData(0, 0, w, h).data; let sum = 0, n = 0;
          for (let i = 0; i < px.length; i += 4 * 97) { sum += px[i] + px[i + 1] + px[i + 2]; n += 3; }
          if (sum / n < 22) { v.currentTime = tries.shift()!; return; }
        }
        c.toBlob((b) => finish(b ? URL.createObjectURL(b) : null), "image/jpeg", 0.82);
      } catch { finish(null); }
    });
    v.src = url;
  });
}
export function useStill(url: string | null | undefined, at: number) {
  const key = url ? `${url.split("?")[0]}@${Math.round(at)}` : "";
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!url) return;
    let alive = true;
    if (!stills.has(key)) stills.set(key, slot().then(() => makeStill(url, at)).finally(release));
    stills.get(key)!.then((s) => { if (!alive) return; if (s) setSrc(s); else { setFailed(true); stills.delete(key); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { src, failed };
}

/** The picture of a film, show, advert or channel: the thumbnail its media server made (`thumb`), else a still of the
 *  video at `at` seconds cut out here, the image itself, or a colour field. */
export function Artwork({ url, thumb, image, title, at = 8, className }: { url?: string | null; thumb?: string | null; image?: boolean; title: string; at?: number; className?: string }) {
  const [bad, setBad] = useState(false);
  const [thumbBad, setThumbBad] = useState(false);
  const useThumb = !!thumb && !thumbBad && !image;
  const still = useStill(!image && !bad && !useThumb ? url : null, at);
  if (useThumb) return <img className={cx("cine-art cine-thumb", className)} src={thumb!} alt="" loading="lazy" decoding="async" onError={() => setThumbBad(true)} />;
  if (!url || bad || still.failed) return <div className={cx("cine-art cine-art-tint", className)} style={tint(title)} aria-hidden><span>{title}</span></div>;
  if (image) return <img className={cx("cine-art", className)} src={url} alt="" loading="lazy" onError={() => setBad(true)} />;
  return still.src ? <img className={cx("cine-art cine-fadein", className)} src={still.src} alt="" /> : <div className={cx("cine-art cine-art-tint cine-loading", className)} style={tint(title)} aria-hidden />;
}

/** A titled row of cards that scrolls sideways (wheel, swipe, or the arrow buttons). */
export function Rail({ title, sub, action, children, className }: { title: string; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  const row = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ start: true, end: true });
  const measure = () => { const el = row.current; if (el) setEdge({ start: el.scrollLeft < 8, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 8 }); };
  useEffect(() => {
    measure();
    const el = row.current; if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const go = (d: number) => row.current?.scrollBy({ left: d * row.current.clientWidth * 0.85, behavior: scrollBehavior() });
  return (
    <section className={cx("cine-rail", className)} aria-label={title}>
      <div className="cine-rail-head"><h3>{title}</h3>{sub && <span className="cine-rail-sub">{sub}</span>}{action && <span className="ml-auto">{action}</span>}</div>
      <div className="cine-rail-wrap">
        {!edge.start && <button className="cine-arrow cine-arrow-l" onClick={() => go(-1)} aria-label={`Back in ${title}`}><ChevronLeft className="size-6" /></button>}
        <div ref={row} className="cine-row" onScroll={measure}>{children}</div>
        {!edge.end && <button className="cine-arrow cine-arrow-r" onClick={() => go(1)} aria-label={`More in ${title}`}><ChevronRight className="size-6" /></button>}
      </div>
    </section>
  );
}

/** A card in a rail: lifts on hover or focus; Enter or a click opens it. */
export function CineCard({ shape = "wide", art, title, meta, badge, progress, onOpen, className, children, ...rest }: {
  shape?: "wide" | "tall"; art: ReactNode; title: string; meta?: ReactNode; badge?: ReactNode; progress?: number; onOpen?: () => void; className?: string; children?: ReactNode;
} & Record<`data-${string}`, string>) {
  return (
    <div className={cx("cine-card", shape === "tall" ? "cine-tall" : "cine-wide", onOpen && "cursor-pointer", className)} {...rest}
      role={onOpen ? "button" : undefined} tabIndex={onOpen ? 0 : undefined} aria-label={onOpen ? `Open ${title}` : undefined}
      onClick={onOpen} onKeyDown={(e) => { if (onOpen && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(); } }}>
      <div className="cine-card-art">
        {art}
        {badge && <div className="cine-badge">{badge}</div>}
        {progress != null && <div className="cine-progress"><span style={{ width: `${Math.min(100, Math.max(0, progress * 100))}%` }} /></div>}
      </div>
      <div className="cine-card-text"><div className="cine-card-title">{title}</div>{meta && <div className="cine-card-meta">{meta}</div>}</div>
      {children}
    </div>
  );
}

/** A details sheet over the page (Esc or the close button; focus returns to where it was). */
export function Sheet({ title, onClose, hero, children, className }: { title: string; onClose: () => void; hero?: ReactNode; children: ReactNode; className?: string }) {
  const close = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // Callers pass a new onClose on every render (pages re-render each second for clocks); keep the latest in a ref so
  // the open/close set-up below runs once, and focus is not pulled back to Close while someone is typing.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onCloseRef.current(); return; }
      if (e.key !== "Tab" || !box.current) return;
      // keep Tab inside the sheet (it is modal)
      const f = [...box.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex='-1'])")].filter((el) => el.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      else if (!box.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    const o = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = o; before?.focus?.(); };
  }, []);
  return createPortal(
    <div className="cine-sheet-back" onMouseDown={() => onCloseRef.current()}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={title} className={cx("cine-sheet", className)} onMouseDown={(e) => e.stopPropagation()}>
        <button ref={close} className="cine-sheet-close" onClick={() => onCloseRef.current()} aria-label="Close"><X className="size-5" /></button>
        {hero && <div className="cine-sheet-hero">{hero}<div className="cine-vignette" /></div>}
        <div className="cine-sheet-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** True when the person asked their device for less motion: no auto-advancing heroes, no smooth scrolling. */
export function reducedMotion() {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
export const scrollBehavior = (): ScrollBehavior => (reducedMotion() ? "auto" : "smooth");

/** How far through something running from start to end is, 0 to 1 (a programme, an advert). */
export function progressOf(e: { start: string; end: string }, now: number) {
  const a = Date.parse(e.start), b = Date.parse(e.end);
  return b > a ? Math.min(1, Math.max(0, (now - a) / (b - a))) : 0;
}
/** A picture rather than a video (pictures have no length and are shown for a set time). */
export const isImage = (i: { mime: string }) => i.mime.startsWith("image/");

/** "48 min left", "2 h 5 min", "20 s". */
export function minutesText(sec: number) {
  if (sec < 60) return `${Math.max(0, Math.round(sec))} s`;
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

/** A live camera picture, fetched with the sign-in every `everyMs` (only while the page is visible). */
export function useFrame(path: string | null, everyMs: number) {
  const [src, setSrc] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!path) return;
    let alive = true, timer = 0, last: string | null = null;
    const pull = async () => {
      if (document.visibilityState === "visible") {
        try {
          const b = await getBlob(path);
          if (!alive) return;
          const u = URL.createObjectURL(b);
          setSrc(u); setErr(null);
          if (last) URL.revokeObjectURL(last);
          last = u;
        } catch (e) { if (alive) setErr((e as { status?: number }).status === 503 ? "No picture: camera offline" : "Cannot load the picture"); }
      }
      if (alive && everyMs > 0) timer = window.setTimeout(pull, everyMs);
    };
    pull();
    return () => { alive = false; clearTimeout(timer); if (last) URL.revokeObjectURL(last); };
  }, [path, everyMs]);
  return { src, err };
}

// ------------------------------------------------------------------ editing: one panel for every editor in TV & media and CCTV
/** A section of an edit panel: a heading, an optional hint, then its fields. */
export function EditSection({ title, hint, children, className }: { title: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("cine-edit-sec", className)}>
      <h3 className="cine-edit-sec-title">{title}</h3>
      {hint && <p className="cine-edit-hint">{hint}</p>}
      <div className="cine-edit-fields">{children}</div>
    </section>
  );
}
/** A destructive button that asks for a second tap instead of a browser pop-up. */
export function TwoStep({ label, confirm, run, className }: { label: string; confirm?: string; run: () => Promise<void> | void; className?: string }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!armed) return; const id = window.setTimeout(() => setArmed(false), 4000); return () => clearTimeout(id); }, [armed]);
  return (
    <button type="button" className={cx("cine-btn cine-btn-danger", armed && "is-armed", className)} disabled={busy}
      onClick={async () => { if (!armed) { setArmed(true); return; } setBusy(true); try { await run(); } finally { setBusy(false); setArmed(false); } }}>
      {armed ? confirm || `Tap again to ${label.toLowerCase()}` : label}
    </button>
  );
}
/**
 * The edit panel: a sheet with a title, sections, and a footer that stays in view (Save · Cancel · a danger action).
 * Unsaved changes are never lost by accident: Esc, the backdrop or Cancel ask first. Ctrl/⌘+Enter saves.
 * `onSave` returns true (or nothing) when saved; the caller closes the panel or keeps it open.
 */
export function EditPanel({ title, sub, onClose, onSave, dirty = false, canSave = true, saveLabel = "Save", danger, readOnly, className, children }: {
  title: string; sub?: ReactNode; onClose: () => void; onSave?: () => Promise<unknown> | unknown; dirty?: boolean; canSave?: boolean; saveLabel?: string;
  danger?: ReactNode; readOnly?: boolean; className?: string; children: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = () => { if (dirty && !readOnly) setAsking(true); else onClose(); };
  const save = async () => { if (!onSave || busy || !canSave) return; setBusy(true); try { await onSave(); } finally { setBusy(false); } };
  return (
    <Sheet title={title} onClose={request} className={cx("cine-edit", className)}>
      <div onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && onSave && !readOnly) { e.preventDefault(); save(); } }}>
        <header className="cine-edit-head">
          <h2 className="cine-edit-title">{title}</h2>
          {sub && <div className="cine-edit-sub">{sub}</div>}
          {readOnly && <div className="cine-edit-ro">You can look but not change this.</div>}
        </header>
        <fieldset disabled={readOnly} className="cine-edit-body">{children}</fieldset>
        <footer className="cine-edit-foot">
          {asking ? (
            <div className="cine-edit-ask" role="alert">
              <span>You have changes that are not saved.</span>
              <button type="button" className="cine-btn" onClick={() => setAsking(false)}>Keep editing</button>
              <button type="button" className="cine-btn cine-btn-danger is-armed cine-edit-discard" onClick={onClose}>Discard</button>
            </div>
          ) : (
            <>
              {!readOnly && danger}
              <span className="flex-1" />
              {dirty && !readOnly && <span className="cine-edit-dirty">Unsaved changes</span>}
              <button type="button" className="cine-btn" onClick={request}>{readOnly || !onSave ? "Close" : "Cancel"}</button>
              {onSave && !readOnly && <button type="button" className="cine-btn cine-btn-primary cine-edit-save" disabled={busy || !canSave} onClick={save} title="Ctrl + Enter">{busy ? "Saving…" : saveLabel}</button>}
            </>
          )}
        </footer>
      </div>
    </Sheet>
  );
}
/** A row of toggle chips (days, channels, filters). */
export function ChipToggles<T extends string>({ options, value, onChange, label }: { options: { key: T; label: string }[]; value: T[]; onChange: (v: T[]) => void; label: string }) {
  return (
    <div className="cine-chips" role="group" aria-label={label}>
      {options.map((o) => { const on = value.includes(o.key); return (
        <button key={o.key} type="button" aria-pressed={on} className="cine-chip" onClick={() => onChange(on ? value.filter((x) => x !== o.key) : [...value, o.key])}>{o.label}</button>
      ); })}
    </div>
  );
}

/** A save bar for settings pages: slides in at the bottom once something changed, with Undo and Save. */
export function SaveBar({ dirty, onSave, onReset, label = "Save changes" }: { dirty: boolean; onSave: () => Promise<void> | void; onReset: () => void; label?: string }) {
  const [busy, setBusy] = useState(false);
  if (!dirty) return null;
  const save = async () => { setBusy(true); try { await onSave(); } finally { setBusy(false); } };
  return (
    <div className="cine-savebar" role="status">
      <span className="cine-savebar-note">Unsaved changes</span>
      <button type="button" className="cine-btn" onClick={onReset} disabled={busy}>Undo</button>
      <button type="button" className="cine-btn cine-btn-primary cine-savebar-save" onClick={save} disabled={busy}>{busy ? "Saving…" : label}</button>
    </div>
  );
}
