// The bell: your in-app messages (new jobs, escalations, rooms ready, fixes to confirm, security alerts).
// The badge shows how many are unread; the panel lists the newest 50. Opening an item marks it read and
// takes you to it. Used by the staff portal and the technician app (each says where a ticket opens).
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell, CheckCheck, X } from "lucide-react";
import { get, post } from "../api/client";
import { useAsync } from "../hooks";
import { ago, cx } from "../lib/format";

export interface InboxItem { id: string; kind: string; title: string; body: string; link: string | null; ticketId: string | null; propertyId: string | null; at: string; read: boolean }
interface InboxList { items: InboxItem[]; unread: number }

const POLL_MS = 60_000;

/** Somewhere to hear about new messages without a reload (the live-update stream calls this). */
export const INBOX_EVENT = "maiki:inbox";

export function InboxBell({ ticketHref, className, label = true }: { ticketHref: (ticketId: string) => string; className?: string; label?: boolean }) {
  const [open, setOpen] = useState(false);
  const r = useAsync(() => get<InboxList>("/v1/me/inbox"), [], { refreshOnFocus: true, live: ["inbox"] });
  const { reload } = r;
  useEffect(() => {
    const id = window.setInterval(reload, POLL_MS);
    window.addEventListener(INBOX_EVENT, reload);
    return () => { window.clearInterval(id); window.removeEventListener(INBOX_EVENT, reload); };
  }, [reload]);
  const unread = r.data?.unread ?? 0;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={unread ? `Messages, ${unread} unread` : "Messages"} title="Messages"
        className={cx("inbox-bell relative inline-flex cursor-pointer items-center gap-2 rounded-lg p-2 text-mute transition hover:bg-edge/[0.06] hover:text-fg", className)}>
        <Bell className="size-[18px]" aria-hidden />
        {label && <span className="hidden text-[13px] lg:inline">Messages</span>}
        {unread > 0 && (
          <span className="inbox-count absolute -top-0.5 -right-0.5 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-red px-1 text-[10px] font-bold text-white ring-2 ring-panel lg:static lg:ml-auto lg:ring-0">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && <InboxPanel data={r.data} loading={r.loading} onClose={() => setOpen(false)} onChanged={reload} ticketHref={ticketHref} />}
    </>
  );
}

function InboxPanel({ data, loading, onClose, onChanged, ticketHref }: {
  data: InboxList | undefined; loading: boolean; onClose: () => void; onChanged: () => void; ticketHref: (id: string) => string;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
      if (e.key !== "Tab" || !box.current) return;
      const f = box.current.querySelectorAll<HTMLElement>("button, a[href]");
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; before?.focus?.(); };
  }, [onClose]);

  const openItem = async (i: InboxItem) => {
    if (!i.read) { try { await post("/v1/me/inbox/read", { ids: [i.id] }); } catch { /* still go there */ } onChanged(); }
    const href = i.link || (i.ticketId ? ticketHref(i.ticketId) : null);
    onClose();
    if (href) location.hash = href.replace(/^.*#/, "#");
  };
  const readAll = async () => { try { await post("/v1/me/inbox/read", { all: true }); } finally { onChanged(); } };
  const items = data?.items ?? [];

  return createPortal(
    <div className="fixed inset-0 z-[70] flex justify-end bg-black/45 backdrop-blur-[2px]" onMouseDown={onClose}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="inbox-title" onMouseDown={(e) => e.stopPropagation()}
        className="inbox-panel glass-strong glass-blur flex h-dvh w-full flex-col border-l shadow-2xl shadow-black/60 sm:max-w-md">
        <div className="flex items-center gap-2 border-b border-edge/10 px-4 pt-[calc(14px+env(safe-area-inset-top))] pb-3">
          <h2 id="inbox-title" className="mr-auto flex items-center gap-2 text-base font-semibold"><Bell className="size-4 text-gold" />Messages</h2>
          {(data?.unread ?? 0) > 0 && (
            <button type="button" onClick={readAll} className="inbox-read-all inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-mute hover:bg-edge/[0.06] hover:text-fg">
              <CheckCheck className="size-3.5" />Mark all read
            </button>
          )}
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className="cursor-pointer rounded-lg p-1.5 text-mute hover:bg-edge/[0.06] hover:text-fg"><X className="size-4" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {!data && loading && <p className="p-5 text-sm text-mute">Loading…</p>}
          {data && !items.length && <p className="p-8 text-center text-sm text-mute">No messages yet. New jobs, escalations and rooms that are ready show up here.</p>}
          <ul className="divide-y divide-edge/[0.06]">
            {items.map((i) => (
              <li key={i.id}>
                <button type="button" onClick={() => openItem(i)} data-kind={i.kind} data-read={i.read ? "1" : "0"}
                  className={cx("inbox-item flex w-full cursor-pointer items-start gap-3 px-4 py-3 text-left transition hover:bg-edge/[0.05]", !i.read && "bg-aqua/[0.05]")}>
                  <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", i.read ? "bg-transparent" : "bg-aqua")} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className={cx("block text-sm wrap-break-word", !i.read && "font-semibold")}>{i.title}</span>
                    {i.body && <span className="mt-0.5 block text-xs text-mute">{i.body}</span>}
                    <span className="mt-0.5 block text-xs text-mute">{ago(i.at)}{!i.read && <span className="sr-only"> · unread</span>}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>,
    document.body,
  );
}
