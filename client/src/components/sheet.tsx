// A sheet that slides up from the bottom of the screen, where a thumb reaches: a real dialog (the focus goes in and
// stays in, Esc or a tap outside closes it, the page behind does not scroll). Used for the guest's dish choices and
// the technician's note and "fixed" forms.
import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { t } from "../i18n";
import { cx } from "../lib/format";

/** focusField: put the focus in the first field (a note is typed straight away); otherwise on the first button, so a
 *  phone's keyboard does not pop up over a list of choices. */
export function BottomSheet({ id, title, onClose, className, focusField, children }: { id: string; title: string; onClose: () => void; className?: string; focusField?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose; // set up once: a new onClose each render must not move the focus
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const focusables = () => [...(box.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])") || [])];
    ((focusField && box.current?.querySelector<HTMLElement>("textarea, select, input:not([type=checkbox])")) || focusables()[0])?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); close.current(); }
      if (e.key === "Tab") {
        const f = focusables(); if (!f.length) return;
        const i = f.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener("keydown", key);
    const overflow = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", key); document.body.style.overflow = overflow; before?.focus?.(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when the sheet opens
  return (
    <div className="sheet-backdrop fixed inset-0 z-[60] flex items-end justify-center bg-black/55" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} id={id} role="dialog" aria-modal="true" aria-labelledby={id + "-title"}
        className={cx("sheet bottom-sheet max-h-[85dvh] w-full max-w-[520px] overflow-y-auto rounded-t-3xl border border-b-0 border-line bg-panel p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[var(--shadow-pop)]", className)}>
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-edge/20" aria-hidden />
        <div className="flex items-start justify-between gap-3">
          <h3 id={id + "-title"} className="font-display text-xl font-bold">{title}</h3>
          <button type="button" onClick={onClose} className="-mt-1 -mr-1 grid size-12 shrink-0 place-items-center rounded-full hover:bg-edge/[0.06]" aria-label={t("Close")}><X className="size-5" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}
