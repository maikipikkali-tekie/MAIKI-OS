// Admin › Tickets: every raised ticket and where it stands, in a drawer (full-screen sheet on phones).
// Super admin: all properties (filter by one); property admin: their own. Rows expand for the details.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ExternalLink, Search, Ticket as TicketIcon, Truck, X } from "lucide-react";
import { get } from "../../api/client";
import type { AdminTicket, AdminTickets, Priority, TicketStatus } from "../../api/types";
import { IncidentType, PRIORITY_EDGE, PriorityBadge } from "../../components/incident";
import { Button, buttonClass, Input, LoadError, Loading, Select, SlaBar, StatusText } from "../../components/ui";
import { useAsync, usePersisted } from "../../hooks";
import { usePortal } from "./context";
import { ago, cx, left } from "../../lib/format";
import { PRIORITIES, PRIORITY_INFO, STATUS } from "../../lib/labels";

const TABS: { key: "open" | TicketStatus | ""; label: string }[] = [
  { key: "open", label: "Open" }, { key: "new", label: "New" }, { key: "assigned", label: "Assigned" },
  { key: "in_progress", label: "In progress" }, { key: "pending_customer", label: "Waiting" },
  { key: "resolved", label: "Resolved" }, { key: "closed", label: "Closed" }, { key: "", label: "All" },
];
const OPEN: TicketStatus[] = ["new", "assigned", "in_progress", "pending_customer"];

/** The button on the Admin page, with live counts; opens the drawer. */
export function TicketsButton() {
  const [open, setOpen] = useState(false);
  const c = useAsync(() => get<AdminTickets>("/v1/admin/tickets?status=open&limit=1"), [open]);
  const counts = c.data?.counts;
  return (
    <>
      <Button variant="ghost" className="tickets-open" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <TicketIcon className="size-4" />Tickets
        {counts && <span className="rounded-full bg-aqua/15 px-2 text-xs font-bold text-aqua tabular-nums">{counts.open} open</span>}
        {counts && counts.overdue > 0 && <span className="rounded-full bg-red/15 px-2 text-xs font-bold text-red-soft tabular-nums">{counts.overdue} overdue</span>}
      </Button>
      {/* Rendered on <body>: inside the animated page it would sit under the page's own cards. */}
      {open && createPortal(<TicketsDrawer onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

export function TicketsDrawer({ onClose }: { onClose: () => void }) {
  const { me } = usePortal();
  // Tab, property and priority are remembered per person; the search box is not.
  const [tab, setTab] = usePersisted<(typeof TABS)[number]["key"]>("drawer.tab", "open", me.id);
  const [prop, setProp] = usePersisted("drawer.prop", "", me.id);
  const [prio, setPrio] = usePersisted<Priority | "">("drawer.prio", "", me.id);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const params = new URLSearchParams({ limit: "200", ...(tab ? { status: tab } : {}), ...(prop ? { propertyId: prop } : {}), ...(prio ? { priority: prio } : {}), ...(query ? { q: query } : {}) });
  const r = useAsync(() => get<AdminTickets>("/v1/admin/tickets?" + params.toString()), [params.toString()]);
  // Counts for the tabs come from the same property filter, without the status filter.
  const all = useAsync(() => get<AdminTickets>("/v1/admin/tickets?limit=1" + (prop ? "&propertyId=" + prop : "")), [prop]);

  // Esc closes; Tab stays inside the drawer; focus starts on Close and returns where it was.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      if (e.key === "Tab" && box.current) {
        const f = [...box.current.querySelectorAll<HTMLElement>("button, a[href], input, select, [tabindex]:not([tabindex='-1'])")].filter((x) => !x.hasAttribute("disabled"));
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", onKey);
    document.body.classList.add("overflow-hidden");
    return () => { window.removeEventListener("keydown", onKey); document.body.classList.remove("overflow-hidden"); before?.focus?.(); };
  }, [onClose]);

  const byStatus = all.data?.counts.byStatus || {};
  const countOf = (k: string) => k === "open" ? OPEN.reduce((a, s) => a + (byStatus[s] || 0), 0) : k === "" ? Object.values(byStatus).reduce((a, n) => a + (n || 0), 0) : byStatus[k as TicketStatus] || 0;
  const superAdmin = !!(r.data || all.data)?.superAdmin;
  const properties = all.data?.counts.byProperty || [];

  return (
    <div className="fixed inset-0 z-50">
      <button type="button" aria-label="Close tickets" tabIndex={-1} className="absolute inset-0 cursor-default bg-black/55" onClick={onClose} />
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="tickets-title"
        className="tickets-drawer glass-strong glass-blur absolute inset-0 flex flex-col sm:inset-y-0 sm:right-0 sm:left-auto sm:w-[min(100vw,640px)] sm:border-l lg:w-[760px] 2xl:w-[880px]">
        <div className="flex items-center gap-3 border-b border-edge/10 px-4 py-3 sm:px-5">
          <TicketIcon className="size-5 text-gold" />
          <div className="min-w-0 flex-1">
            <h2 id="tickets-title" className="text-base font-semibold">Raised tickets</h2>
            <p className="truncate text-xs text-mute">{superAdmin ? "Every property you oversee" : "Your property"} · {all.data ? `${all.data.counts.open} open, ${all.data.counts.overdue} overdue` : "…"}</p>
          </div>
          <button ref={closeRef} type="button" className={buttonClass("subtle", "sm")} onClick={onClose} aria-label="Close"><X className="size-4" /></button>
        </div>

        <div className="border-b border-edge/10 px-4 pt-3 pb-3 sm:px-5">
          <div className="status-tabs -mx-1 flex gap-1 overflow-x-auto pb-1" role="tablist" aria-label="Status">
            {TABS.map((t) => (
              <button key={t.key || "all"} type="button" role="tab" aria-selected={tab === t.key} data-tab={t.key || "all"} onClick={() => { setTab(t.key); setExpanded(null); }}
                className={cx("shrink-0 cursor-pointer rounded-full border px-3 py-1.5 text-[13px] whitespace-nowrap transition", tab === t.key ? "border-gold/50 bg-gold/15 font-semibold text-fg" : "border-edge/10 text-mute hover:text-fg")}>
                {t.label} <span className="tabular-nums opacity-80">{countOf(t.key)}</span>
              </button>
            ))}
          </div>
          <div className="mt-2 grid gap-2 xs:grid-cols-2 sm:grid-cols-[1fr_auto_auto]">
            <div className="relative xs:col-span-2 sm:col-span-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-mute" />
              <Input id="tickets-q" className="pl-9" placeholder="Search title or number…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search tickets" />
            </div>
            {superAdmin && (
              <Select id="tickets-prop" value={prop} onChange={(e) => setProp(e.target.value)} aria-label="Property">
                <option value="">All properties</option>
                {properties.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.open} open)</option>)}
              </Select>
            )}
            <Select id="tickets-prio" value={prio} onChange={(e) => setPrio(e.target.value as Priority | "")} aria-label="Priority">
              <option value="">Any priority</option>
              {PRIORITIES.map((p) => <option key={p} value={p}>{p} · {PRIORITY_INFO[p].name}</option>)}
            </Select>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 sm:px-5">
          {!r.data ? (r.error != null ? <LoadError error={r.error} title="Could not load tickets" /> : <Loading />)
            : r.data.tickets.length ? r.data.tickets.map((t) => <Row key={t.id} t={t} showProperty={superAdmin && !prop} open={expanded === t.id} onToggle={() => setExpanded(expanded === t.id ? null : t.id)} onOpen={onClose} />)
            : <p className="py-10 text-center text-sm text-mute">No tickets here.</p>}
        </div>
      </div>
    </div>
  );
}

function Row({ t, open, onToggle, onOpen, showProperty }: { t: AdminTicket; open: boolean; onToggle: () => void; onOpen: () => void; showProperty: boolean }) {
  const who = t.dispatch ? `${t.dispatch.technicianName} (sent)` : t.assigneeName || "Nobody yet";
  return (
    <div className={cx("ticket-row my-2 rounded-xl border border-l-4 border-edge/10 bg-abyss/30", PRIORITY_EDGE[t.priority])} data-ticket={t.id} data-status={t.status}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left">
        <div className="grid w-14 shrink-0 place-items-center text-center">
          <span className="text-[9.5px] font-semibold tracking-[0.12em] text-mute uppercase">{t.roomNumber ? "Room" : "Where"}</span>
          <b className={cx("leading-none tabular-nums", t.roomNumber ? "text-xl" : "text-xs")}>{t.roomNumber || "Property"}</b>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <PriorityBadge p={t.priority} />
            <IncidentType category={t.category} className="text-xs font-semibold text-aqua" />
          </div>
          <div className="mt-0.5 truncate text-[14px] font-semibold">{t.title}</div>
          <div className="truncate text-xs text-mute">{[t.number, showProperty ? t.propertyName : null, `updated ${ago(t.updatedAt)}`].filter(Boolean).join(" · ")}</div>
        </div>
        <div className="hidden shrink-0 text-right xs:block">
          <StatusText s={t.status} />
          <div className="text-xs text-mute">{t.sla === "done" ? "" : t.sla === "paused" ? "paused" : t.sla === "breached" ? "overdue" : left(t.resolveDue)}</div>
        </div>
        <ChevronDown className={cx("size-4 shrink-0 text-mute transition", open && "rotate-180")} />
      </button>
      {open && (
        <div className="row-detail border-t border-edge/[0.06] px-3 py-3 text-sm">
          {t.description && <p className="mb-3 wrap-break-word whitespace-pre-wrap text-fg/90">{t.description}</p>}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            <D k="Status" v={STATUS[t.status]} />
            <D k="Property" v={t.propertyName || "—"} />
            <D k="Room" v={t.roomNumber || "Whole property"} />
            <D k="Team" v={t.teamName || "—"} />
            <D k="Working on it" v={<span className="inline-flex items-center gap-1">{t.dispatch && <Truck className="size-3.5 text-gold" />}{who}</span>} />
            <D k="Raised" v={new Date(t.createdAt).toLocaleString("en-KE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} />
          </dl>
          {OPEN.includes(t.status) && <div className="mt-3"><SlaBar t={t} /></div>}
          <a href={`#/ticket/${t.id}`} onClick={onOpen} className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-semibold text-aqua no-underline hover:underline">Open ticket<ExternalLink className="size-3.5" /></a>
        </div>
      )}
    </div>
  );
}

function D({ k, v }: { k: string; v: ReactNode }) {
  return <div className="min-w-0"><dt className="text-[10.5px] font-semibold tracking-[0.1em] text-mute uppercase">{k}</dt><dd className="truncate">{v}</dd></div>;
}
