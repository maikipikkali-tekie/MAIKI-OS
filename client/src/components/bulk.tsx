// Pick several rooms or tickets and act on them together. The bar sits at the bottom of the screen while
// anything is picked (above the tab bar on phones). The server checks each item on its own and says what
// happened to each; bulkMessage() turns that into one short sentence.
import { t } from "../i18n";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { cx } from "../lib/format";

export interface Selection {
  ids: string[];
  has: (id: string) => boolean;
  toggle: (id: string) => void;
  set: (ids: string[]) => void;
  clear: () => void;
}

export function useSelection(): Selection {
  const [ids, setIds] = useState<string[]>([]);
  const toggle = useCallback((id: string) => setIds((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id])), []);
  const clear = useCallback(() => setIds([]), []);
  return useMemo(() => ({ ids, has: (id: string) => ids.includes(id), toggle, set: setIds, clear }), [ids, toggle, clear]);
}

/** A checkbox for one item. Stops the click so it never opens the card or row underneath. */
export function PickBox({ sel, id, label, className }: { sel: Selection; id: string; label: string; className?: string }) {
  return (
    <input type="checkbox" checked={sel.has(id)} onChange={() => sel.toggle(id)} onClick={(e) => e.stopPropagation()} aria-label={label}
      className={cx("pick size-4.5 shrink-0 cursor-pointer accent-gold", className)} />
  );
}

export function BulkBar({ sel, noun, children }: { sel: Selection; noun: [string, string]; children: ReactNode }) {
  if (!sel.ids.length) return null;
  const n = sel.ids.length;
  return (
    <div className="bulk-bar glass-strong glass-blur fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-3xl flex-wrap items-center gap-2 rounded-2xl border px-3 py-2.5 shadow-2xl shadow-black/50 md:bottom-5"
      role="region" aria-label="Selected items">
      <b className="bulk-count mr-1 text-sm">{t("{n} {noun} selected", { n, noun: t(n === 1 ? noun[0] : noun[1]) })}</b>
      <div className="flex flex-1 flex-wrap items-center gap-2">{children}</div>
      <button type="button" onClick={sel.clear} aria-label={t("Clear the selection")} className="cursor-pointer rounded-lg p-1.5 text-mute hover:bg-edge/[0.06] hover:text-fg"><X className="size-4" /></button>
    </div>
  );
}

export interface BulkResult { done: number; failed: number; results: { ok: boolean; error?: string; number?: string; id?: string }[] }

/** "4 rooms marked clean. 1 not done: Room 109 is empty: you cannot mark clean it now" */
export function bulkMessage(r: BulkResult, what: (n: number) => string, nameOf: (x: BulkResult["results"][number]) => string): { text: string; bad: boolean } {
  const misses = r.results.filter((x) => !x.ok);
  const head = r.done ? what(r.done) : "Nothing changed";
  if (!misses.length) return { text: head, bad: false };
  const first = misses[0];
  return { text: `${head}. ${misses.length} not done: ${nameOf(first)}: ${first.error || "refused"}${misses.length > 1 ? ` (+${misses.length - 1} more)` : ""}`, bad: r.done === 0 };
}
