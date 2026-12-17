// Keyboard shortcuts for the staff portal. Single keys only act when you are not typing in a field,
// and never with Ctrl / ⌘ / Alt held (those belong to the browser), so they cannot get in the way.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Keyboard, X } from "lucide-react";

export const SHORTCUTS: [string[], string][] = [
  [["Ctrl", "K"], "Jump to a page or room"],
  [["N"], "Raise a new ticket"],
  [["/"], "Search on this page"],
  [["G", "O"], "Go to Overview"],
  [["G", "S"], "Go to Support"],
  [["G", "R"], "Go to Rooms"],
  [["G", "C"], "Go to Cleaning"],
  [["G", "F"], "Go to Facilities"],
  [["?"], "Show these shortcuts"],
];
const GO: Record<string, string> = { o: "#/overview", s: "#/support", r: "#/rooms", c: "#/cleaning", f: "#/facilities" };

const typing = (el: EventTarget | null) => {
  const e = el as HTMLElement | null;
  return !!e && (e.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName));
};
const dialogOpen = () => !!document.querySelector('[aria-modal="true"]');

/** Installs the shortcuts. `allowed(href)` says whether this person may open a page; `onJump` opens Ctrl K. */
export function useShortcuts({ allowed, onJump, canRaise }: { allowed: (href: string) => boolean; onJump: () => void; canRaise: boolean }) {
  const [help, setHelp] = useState(false);
  const pending = useRef<number | null>(null); // after "G", wait briefly for the second key
  const opts = useRef({ allowed, onJump, canRaise });
  opts.current = { allowed, onJump, canRaise };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); opts.current.onJump(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || typing(e.target) || dialogOpen()) return;
      const k = e.key.toLowerCase();
      if (pending.current !== null) {
        window.clearTimeout(pending.current); pending.current = null;
        const href = GO[k];
        if (href && opts.current.allowed(href)) { e.preventDefault(); location.hash = href; }
        return;
      }
      if (k === "g") { pending.current = window.setTimeout(() => { pending.current = null; }, 1200); return; }
      if (k === "n" && opts.current.canRaise) { e.preventDefault(); location.hash = "#/raise"; return; }
      if (e.key === "?") { e.preventDefault(); setHelp(true); return; }
      if (e.key === "/") {
        const box = document.querySelector<HTMLInputElement>("main [data-search]");
        e.preventDefault();
        if (box) { box.focus(); box.select(); } else opts.current.onJump();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); if (pending.current !== null) window.clearTimeout(pending.current); };
  }, []);
  return { help, openHelp: () => setHelp(true), closeHelp: () => setHelp(false) };
}

export function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); if (e.key === "Escape") onClose(); } };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); before?.focus?.(); };
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="shortcuts-title" onMouseDown={(e) => e.stopPropagation()}
        className="shortcuts-help glass-strong glass-blur w-full max-w-md rounded-2xl border p-5 shadow-2xl shadow-black/60">
        <div className="mb-4 flex items-center justify-between">
          <h2 id="shortcuts-title" className="flex items-center gap-2 text-base font-semibold"><Keyboard className="size-4 text-gold" />Keyboard shortcuts</h2>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className="cursor-pointer rounded-lg p-1.5 text-mute hover:bg-edge/[0.06] hover:text-fg"><X className="size-4" /></button>
        </div>
        <ul className="divide-y divide-edge/[0.06]">
          {SHORTCUTS.map(([keys, what]) => (
            <li key={what} className="flex items-center justify-between gap-4 py-2 text-sm">
              <span>{what}</span>
              <span className="flex shrink-0 items-center gap-1">
                {keys.map((k, i) => (
                  <span key={k} className="flex items-center gap-1">
                    {i > 0 && <span className="text-xs text-mute">{keys[0] === "Ctrl" ? "+" : "then"}</span>}
                    <kbd className="rounded-md border border-edge/15 bg-abyss/50 px-1.5 py-0.5 font-mono text-[12px]">{k}</kbd>
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-mute">Single keys only work when you are not typing in a box.</p>
      </div>
    </div>,
    document.body,
  );
}
