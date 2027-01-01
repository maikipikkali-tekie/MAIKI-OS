// Short messages at the corner of the screen ("Saved", or what went wrong), with an Undo button where an action
// can be undone.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import { CircleAlert, CircleCheck, Undo2 } from "lucide-react";
import { cx } from "../lib/format";
import { post, errText } from "../api/client";

export interface ToastAction { label: string; run: () => Promise<unknown> | void }
export interface ToastOptions { action?: ToastAction; ms?: number }
type ShowToast = (message: string, isError?: boolean, opts?: ToastOptions) => void;
const ToastContext = createContext<ShowToast>(() => {});

interface ToastItem { id: number; message: string; isError: boolean; action?: ToastAction; busy?: boolean }
let nextId = 1;
const UNDO_SHOW_MS = 8000;

/** Short messages that slide in and disappear: bottom right on desktop, bottom centre on phones. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const drop = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);
  const show = useCallback<ShowToast>((message, isError = false, opts = {}) => {
    const id = nextId++;
    setItems((list) => [...list, { id, message, isError, action: opts.action }]);
    window.setTimeout(() => drop(id), opts.ms ?? (opts.action ? UNDO_SHOW_MS : isError ? 6000 : 3200));
  }, [drop]);
  const runAction = async (t: ToastItem) => {
    if (!t.action || t.busy) return;
    setItems((list) => list.map((x) => (x.id === t.id ? { ...x, busy: true } : x)));
    try { await t.action.run(); } finally { drop(t.id); }
  };
  const value = useMemo(() => show, [show]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-stack pointer-events-none fixed inset-x-3 z-50 flex flex-col items-center gap-2 sm:inset-x-auto sm:right-5 sm:items-end">
        {items.map((t) => (
          <div
            key={t.id}
            role="status"
            className={cx(
              "toast animate-toast-in pointer-events-auto flex max-w-sm items-start gap-2.5 rounded-xl border px-4 py-3 text-sm shadow-xl shadow-black/30 backdrop-blur",
              t.isError ? "err border-red/60 bg-toast-err/95 text-red-soft" : "border-green/50 bg-toast-ok/95 text-green-soft",
            )}
          >
            {t.isError ? <CircleAlert className="mt-0.5 size-4 shrink-0 text-red" /> : <CircleCheck className="mt-0.5 size-4 shrink-0 text-green" />}
            <span>{t.message}</span>
            {t.action && (
              <button type="button" onClick={() => runAction(t)} disabled={t.busy}
                className="toast-action -my-1 ml-1 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-current/30 px-2 py-1 text-xs font-semibold hover:bg-white/10 disabled:opacity-50">
                {t.action.label === "Undo" && <Undo2 className="size-3.5" aria-hidden />}{t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

// Bars fixed to the bottom of the screen (the technician's action bar, the guest's tabs and basket bar) register here,
// so toasts come up above the tallest of them instead of covering it (index.css: .toast-stack uses --toast-clear).
const bars = new Set<HTMLElement>();
let watcher: ResizeObserver | null = null;
function measure() {
  const clear = Math.max(0, ...[...bars].filter((e) => e.getClientRects().length && getComputedStyle(e).position === "fixed").map((e) => Math.ceil(innerHeight - e.getBoundingClientRect().top)));
  if (clear > 0) document.documentElement.style.setProperty("--toast-clear", clear + "px");
  else document.documentElement.style.removeProperty("--toast-clear");
}
/** Keep toasts above this bottom bar while it is on screen. */
export function useToastClearance(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current; if (!el) return;
    if (!watcher) { watcher = new ResizeObserver(measure); addEventListener("resize", measure); }
    bars.add(el); watcher.observe(el); measure();
    return () => { bars.delete(el); watcher?.unobserve(el); measure(); };
  });
}

/** The server's answer to a change that can be taken back for a few seconds. */
export interface Undoable { undo?: string }

/**
 * Show "done" with an Undo button when the server offered one. `after` runs once the undo went through
 * (reload the page's data there).
 */
export function useUndoToast() {
  const toast = useToast();
  return useCallback((message: string, res: Undoable | undefined, after: () => void) => {
    if (!res?.undo) { toast(message); return; }
    const token = res.undo;
    toast(message, false, { action: { label: "Undo", run: async () => {
      try { const r = await post<{ label: string }>("/v1/undo", { token }); toast(`${r.label}: change undone`); }
      catch (x) { toast(errText(x), true); }
      after();
    } } });
  }, [toast]);
}
