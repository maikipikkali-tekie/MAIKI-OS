// Ctrl/⌘ K: type to jump to a page, a room, or start a ticket. Arrow keys + Enter, Escape closes.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BedDouble, CornerDownLeft, Plus, Search } from "lucide-react";
import { get } from "../../api/client";
import type { RoomBoard } from "../../api/types";
import { cx } from "../../lib/format";
import { usePortal } from "./context";
import { ROOM_STATE } from "./roomStates";

interface Item { key: string; label: string; hint?: string; href: string; icon: ReactNode }

export function QuickJump({ onClose, pages }: { onClose: () => void; pages: { href: string; label: string; icon: ReactNode }[] }) {
  const { pid } = usePortal();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [rooms, setRooms] = useState<RoomBoard["rooms"]>([]);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    get<RoomBoard>(`/v1/properties/${pid}/rooms`).then((r) => setRooms(r.rooms), () => {});
  }, [pid]);

  const items = useMemo<Item[]>(() => {
    const t = q.trim().toLowerCase();
    const all: Item[] = [
      ...pages.map((p) => ({ key: p.href, label: p.label, hint: "Page", href: p.href, icon: p.icon })),
      { key: "raise", label: "Raise a ticket", hint: "Action", href: "#/raise", icon: <Plus className="size-[18px]" /> },
      ...rooms.map((r) => ({
        key: r.id, label: `Room ${r.number}`, hint: ROOM_STATE[r.state].label, href: "#/rooms/" + r.number,
        icon: <BedDouble className={cx("size-[18px]", ROOM_STATE[r.state].text)} />,
      })),
    ];
    const hits = t ? all.filter((i) => i.label.toLowerCase().includes(t) || (i.hint || "").toLowerCase().includes(t)) : all.filter((i) => i.hint !== ROOM_STATE.occupied.label);
    return hits.slice(0, 9);
  }, [q, pages, rooms]);

  useEffect(() => { setSel(0); }, [q]);
  const go = (i: Item | undefined) => { if (!i) return; location.hash = i.href; onClose(); };

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/55 px-4 pt-[12vh] backdrop-blur-[2px]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Jump to"
        className="glass-strong glass-blur w-full max-w-lg overflow-hidden rounded-2xl border shadow-2xl shadow-black/60"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          else if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, items.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
          else if (e.key === "Enter") go(items[sel]);
        }}
      >
        <div className="flex items-center gap-3 border-b border-edge/[0.07] px-4">
          <Search className="size-[18px] text-mute" />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Go to a page or room, e.g. 204, network…"
            aria-label="Search pages and rooms"
            className="h-14 w-full bg-transparent text-[15px] text-fg placeholder:text-mute/60 focus:outline-none"
          />
          <kbd className="rounded-md border border-edge/10 px-1.5 text-[11px] text-mute">Esc</kbd>
        </div>
        <ul className="max-h-[50vh] overflow-y-auto p-2" role="listbox">
          {items.length === 0 && <li className="px-3 py-6 text-center text-sm text-mute">Nothing matches “{q}”.</li>}
          {items.map((i, n) => (
            <li key={i.key} role="option" aria-selected={n === sel}>
              <button
                type="button"
                onMouseEnter={() => setSel(n)}
                onClick={() => go(i)}
                className={cx("flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left", n === sel ? "bg-edge/[0.07] text-fg" : "text-fg/85")}
              >
                <span className="text-mute">{i.icon}</span>
                <span className="flex-1">{i.label}</span>
                {i.hint && <span className="text-xs text-mute">{i.hint}</span>}
                {n === sel && <CornerDownLeft className="size-3.5 text-mute" />}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
