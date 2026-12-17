// Photos on tickets, sent like WhatsApp: tap the camera, take or pick a picture, see it, add a
// caption, send. Before anything leaves the phone the picture is redrawn at most 1600px wide as
// JPEG: that keeps uploads small on hotel Wi-Fi and drops the camera's EXIF data (GPS location,
// phone model). The server checks and strips again; it never trusts the phone.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Camera, ImageOff, Send, X } from "lucide-react";
import { errText, getBlob } from "../api/client";
import { cx } from "../lib/format";
import { buttonClass } from "./ui";

const MAX_SIDE = 1600;
const QUALITY = 0.82;

export interface ShrunkPhoto { dataUrl: string; width: number; height: number; bytes: number }

async function decode(file: File): Promise<{ src: CanvasImageSource; w: number; h: number; done: () => void }> {
  if ("createImageBitmap" in window) {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { src: bmp, w: bmp.width, h: bmp.height, done: () => bmp.close() };
    } catch { /* fall through to <img> (older Safari, HEIC) */ }
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch { URL.revokeObjectURL(url); throw new Error("That file is not a photo this phone can open."); }
  return { src: img, w: img.naturalWidth, h: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
}

/** Redraws a picture as JPEG, longest side at most 1600px. The redraw carries no EXIF / GPS. */
export async function shrinkPhoto(file: File): Promise<ShrunkPhoto> {
  if (!file.type.startsWith("image/")) throw new Error("Choose a photo.");
  if (file.size > 40 * 1024 * 1024) throw new Error("That photo is too big.");
  const { src, w, h, done } = await decode(file);
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement("canvas");
    canvas.width = cw; canvas.height = ch;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser cannot prepare photos.");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cw, ch); // transparent PNGs get a white background, not black
    ctx.drawImage(src, 0, 0, cw, ch);
    const dataUrl = canvas.toDataURL("image/jpeg", QUALITY);
    return { dataUrl, width: cw, height: ch, bytes: Math.round((dataUrl.length - 23) * 0.75) };
  } finally { done(); }
}

const kb = (n: number) => (n > 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");

/**
 * The camera button and the preview sheet that follows it.
 * onSend gets the JPEG data URL and the caption; resolve to close the preview.
 */
export function PhotoAttach({ onSend, label = "Photo", size = "md", variant = "ghost", className, captionMax = 300, internalNote }: {
  onSend: (image: string, caption: string) => Promise<unknown>;
  label?: string;
  size?: "sm" | "md" | "lg" | "bar";
  variant?: "primary" | "ghost" | "subtle";
  className?: string;
  captionMax?: number;
  /** Shown on the preview, e.g. "Internal: only support staff will see it". */
  internalNote?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<ShrunkPhoto | null>(null);
  const [caption, setCaption] = useState("");
  const [busy, setBusy] = useState<"" | "preparing" | "sending">("");
  const [err, setErr] = useState("");

  const pick = async (f: File | undefined) => {
    if (input.current) input.current.value = ""; // picking the same file again still fires
    if (!f) return;
    setErr(""); setBusy("preparing");
    try { setPhoto(await shrinkPhoto(f)); setCaption(""); }
    catch (e) { setErr(errText(e)); }
    finally { setBusy(""); }
  };
  const send = async () => {
    if (!photo) return;
    setBusy("sending"); setErr("");
    try { await onSend(photo.dataUrl, caption.trim()); setPhoto(null); }
    catch (e) { setErr(errText(e)); }
    finally { setBusy(""); }
  };

  useEffect(() => {
    if (!photo) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) setPhoto(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [photo, busy]);

  return (
    <>
      <input ref={input} type="file" accept="image/*" className="photo-input hidden" aria-hidden tabIndex={-1} onChange={(e) => void pick(e.target.files?.[0])} />
      <button type="button" className={cx("photo-btn", buttonClass(variant, size), className)} disabled={busy === "preparing"} onClick={() => input.current?.click()} aria-label="Send a photo">
        <Camera className="size-4" />{busy === "preparing" ? "Preparing…" : label}
      </button>
      {err && !photo && <span className="photo-err text-xs text-red-soft">{err}</span>}
      {photo && (
        <div className="photo-preview fixed inset-0 z-[80] flex flex-col bg-[#050d11]/95 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Send photo">
          <div className="flex items-center justify-between px-4 pt-[calc(12px+env(safe-area-inset-top))] pb-2 text-white">
            <button type="button" className="grid size-10 cursor-pointer place-items-center rounded-full hover:bg-white/10" onClick={() => !busy && setPhoto(null)} aria-label="Cancel"><X className="size-5" /></button>
            <span className="text-xs text-white/60">{photo.width}×{photo.height} · {kb(photo.bytes)} · location removed</span>
          </div>
          <div className="grid min-h-0 flex-1 place-items-center px-3">
            <img src={photo.dataUrl} alt="Photo to send" className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" />
          </div>
          <div className="mx-auto w-full max-w-[640px] px-3 pt-3 pb-[calc(14px+env(safe-area-inset-bottom))]">
            {internalNote && <div className="mb-2 text-center text-xs text-amber">{internalNote}</div>}
            {err && <div className="mb-2 text-center text-sm text-red-soft">{err}</div>}
            <div className="flex items-end gap-2">
              <input id="photo-caption" className="min-w-0 flex-1 rounded-full border border-white/15 bg-white/10 px-4 py-3 text-[15px] text-white placeholder:text-white/50 focus:border-aqua focus:outline-none"
                placeholder="Add a caption…" maxLength={captionMax} value={caption} onChange={(e) => setCaption(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void send(); }} autoFocus />
              <button type="button" className="photo-send grid size-12 shrink-0 cursor-pointer place-items-center rounded-full bg-linear-to-b from-[#45b0c6] to-[#237a8f] text-white shadow-lg disabled:opacity-60" onClick={() => void send()} disabled={busy === "sending"} aria-label="Send photo">
                <Send className={cx("size-5", busy === "sending" && "animate-pulse")} />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------ showing photos
const urls = new Map<string, Promise<string>>(); // attachment ID -> object URL, kept for the page's life

function photoUrl(id: string): Promise<string> {
  let p = urls.get(id);
  if (!p) {
    p = getBlob(`/v1/attachments/${encodeURIComponent(id)}`).then((b) => URL.createObjectURL(b));
    p.catch(() => urls.delete(id)); // try again next time
    urls.set(id, p);
  }
  return p;
}

/** A photo from a ticket: a thumbnail that opens full screen. Fetched with the sign-in, never a public link. */
export function TicketPhoto({ id, className }: { id: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [big, setBig] = useState(false);
  useEffect(() => {
    let live = true;
    photoUrl(id).then((u) => live && setSrc(u), () => live && setFailed(true));
    return () => { live = false; };
  }, [id]);
  const closeRef = useRef<HTMLButtonElement>(null);
  // Full screen: Esc closes, focus sits on Close (and returns to the photo after), the page behind does not scroll.
  useEffect(() => {
    if (!big) return;
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setBig(false); else if (e.key === "Tab") { e.preventDefault(); closeRef.current?.focus(); } };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; before?.focus?.(); };
  }, [big]);

  if (failed) return <span className={cx("tl-photo inline-flex items-center gap-1.5 rounded-xl border border-edge/10 px-3 py-2 text-xs text-mute", className)}><ImageOff className="size-4" />Photo not available offline</span>;
  return (
    <>
      <button type="button" className={cx("tl-photo block cursor-zoom-in overflow-hidden rounded-xl border border-edge/10 bg-abyss/30 p-0", className)} onClick={() => src && setBig(true)} aria-label="Open photo">
        {src ? <img src={src} alt="Photo on the ticket" className="block max-h-56 w-auto max-w-full object-cover" /> : <span className="block h-32 w-44 animate-pulse bg-edge/[0.06]" />}
      </button>
      {big && src && createPortal(
        <div className="lightbox fixed inset-0 z-[90] grid cursor-zoom-out place-items-center bg-[#050d11]/95 p-3" role="dialog" aria-modal="true" aria-label="Photo" onClick={() => setBig(false)}>
          <img src={src} alt="Photo on the ticket, full size" className="max-h-full max-w-full rounded-lg object-contain" />
          <button ref={closeRef} type="button" className="absolute top-[calc(12px+env(safe-area-inset-top))] right-3 grid size-10 cursor-pointer place-items-center rounded-full text-white hover:bg-white/10" aria-label="Close"><X className="size-5" /></button>
        </div>,
        document.body,
      )}
    </>
  );
}
