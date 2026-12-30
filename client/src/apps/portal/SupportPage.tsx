// Support: the service desk queue (most urgent first, clocks amber at 80% of a deadline and red when missed) and
// the property's tickets for everyone else.
import { useState, type ReactNode } from "react";
import { AlarmClock, ChevronRight, Flame, Inbox, Plus, Siren, UserX } from "lucide-react";
import { errText, get, post } from "../../api/client";
import { BulkBar, PickBox, bulkMessage, useSelection, type BulkResult, type Selection } from "../../components/bulk";
import { useToast } from "../../components/toast";
import type { Queue, Ticket } from "../../api/types";
import { AsyncButton, Card, Empty, Freshness, Input, LinkButton, Select, LoadError, Loading, PageHeader, PriorityGuide, PriorityPill, SlaBar, StatusText, slaText, slaTone } from "../../components/ui";
import { useAsync, usePersisted } from "../../hooks";
import { cx } from "../../lib/format";
import { CAT } from "../../lib/labels";
import { IncidentType, PRIORITY_EDGE, PriorityBadge } from "../../components/incident";
import { usePortal } from "./context";

const RaiseButton = () => {
  const { can } = usePortal();
  return can("tickets.raise") ? <LinkButton href="#/raise"><Plus className="size-4" />Raise a ticket</LinkButton> : null;
};

export function SupportPage() {
  const { isSupport } = usePortal();
  return isSupport ? <ServiceDeskQueue /> : <PropertyTickets />;
}

// Quick filters over the list on screen. Several can be on at once (each narrows the list); remembered per person.
type Quick = "mine" | "overdue" | "risk" | "urgent" | "guest";
const QUICK: Record<Quick, { label: string; test: (t: Ticket, me: string) => boolean }> = {
  mine: { label: "Mine", test: (t, me) => t.assigneeId === me },
  overdue: { label: "Overdue", test: (t) => t.sla === "breached" },
  risk: { label: "At risk", test: (t) => t.sla === "at_risk" },
  urgent: { label: "P1 / P2", test: (t) => t.priority === "P1" || t.priority === "P2" },
  guest: { label: "Waiting on guest", test: (t) => t.status === "pending_customer" },
};

function useQuick(key: string) {
  const { me } = usePortal();
  const [on, setOn] = usePersisted<Quick[]>(key, [], me.id);
  const valid = Array.isArray(on) ? on.filter((k) => k in QUICK) : [];
  const apply = (list: Ticket[]) => list.filter((t) => valid.every((k) => QUICK[k].test(t, me.id)));
  const toggle = (k: Quick) => setOn((x) => (Array.isArray(x) && x.includes(k) ? x.filter((y) => y !== k) : [...(Array.isArray(x) ? x : []), k]));
  return { on: valid, apply, toggle, clear: () => setOn([]) };
}

function QuickChips({ q, keys, total, shown }: { q: ReturnType<typeof useQuick>; keys: Quick[]; total: number; shown: number }) {
  return (
    <div className="quick-chips mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="Quick filters">
      {keys.map((k) => {
        const on = q.on.includes(k);
        return (
          <button key={k} type="button" aria-pressed={on} data-quick={k} onClick={() => q.toggle(k)}
            className={cx("cursor-pointer rounded-full border px-3 py-1 text-[13px] transition", on ? "border-gold bg-gold/15 font-semibold text-gold" : "border-edge/12 text-mute hover:text-fg")}>
            {QUICK[k].label}
          </button>
        );
      })}
      {q.on.length > 0 && (
        <>
          <span className="text-xs text-mute">{shown} of {total}</span>
          <button type="button" onClick={q.clear} className="cursor-pointer text-xs text-mute underline hover:text-fg">Clear</button>
        </>
      )}
    </div>
  );
}

/** What can be done to several selected tickets at once. Each ticket is still checked on its own by the server. */
function TicketBulkBar({ sel, onDone }: { sel: Selection; onDone: () => void }) {
  const { isSupport, can } = usePortal();
  const { me } = usePortal();
  const toast = useToast();
  const [prio, setPrio] = useState("");
  const [reason, setReason] = useState("");
  const run = async (body: Record<string, unknown>, what: (n: number) => string) => {
    try {
      const r = await post<BulkResult>("/v1/tickets/bulk", { ids: sel.ids, ...body });
      const m = bulkMessage(r, what, () => "one ticket");
      toast(m.text, m.bad);
    } catch (x) { toast(errText(x), true); return; }
    sel.clear(); setPrio(""); setReason(""); onDone();
  };
  return (
    <BulkBar sel={sel} noun={["ticket", "tickets"]}>
      {isSupport && <AsyncButton size="sm" className="bulk-assign-me" onClick={() => run({ op: "assign", assigneeId: me.id }, (n) => `${n} ticket${n === 1 ? "" : "s"} assigned to you`)}>Assign to me</AsyncButton>}
      <Select aria-label="New priority" className="bulk-prio h-8 w-auto py-0 text-sm" value={prio} onChange={(e) => setPrio(e.target.value)}>
        <option value="">Priority…</option>
        {(can("tickets.urgent") || isSupport ? ["P1", "P2", "P3", "P4"] : ["P2", "P3", "P4"]).map((p) => <option key={p} value={p}>{p}</option>)}
      </Select>
      {prio && (
        <>
          <Input aria-label="Why the priority changes" placeholder="Why? (at least 5 letters)" className="bulk-reason h-8 w-44 py-0 text-sm" value={reason} onChange={(e) => setReason(e.target.value)} />
          <AsyncButton size="sm" className="bulk-prio-apply" onClick={() => (reason.trim().length < 5 ? toast("Say why the priority changes (at least 5 letters)", true) : run({ op: "priority", priority: prio, reason: reason.trim() }, (n) => `${n} ticket${n === 1 ? "" : "s"} now ${prio}`))}>Apply</AsyncButton>
        </>
      )}
    </BulkBar>
  );
}

function ServiceDeskQueue() {
  const { me } = usePortal();
  const sel = useSelection();
  const [mine, setMine] = usePersisted("support.mine", false, me.id);
  const quick = useQuick("support.quick");
  const q = useAsync(() => get<Queue>("/v1/support/queue" + (mine ? "?mine=1" : "")), [mine], { refreshOnFocus: true, live: ["ticket"] });
  const s = q.data?.stats;
  return (
    <>
      <PageHeader eyebrow="Support" title="Service desk queue" sub="Most urgent first. Clocks turn amber at 80% and red when a deadline is missed." actions={<><Freshness at={q.updatedAt} loading={q.loading} onRefresh={q.reload} /><RaiseButton /></>} />
      <PriorityGuide className="-mt-2 mb-4" />
      <div className="mb-4 inline-flex rounded-lg border border-edge/10 bg-abyss/40 p-1" role="tablist">
        {([[false, "Team queue"], [true, "Assigned to me"]] as const).map(([v, label]) => (
          <button
            key={label}
            role="tab"
            aria-selected={mine === v}
            onClick={() => setMine(v)}
            className={cx("cursor-pointer rounded-md px-3.5 py-1.5 text-[13px] font-semibold transition", mine === v ? "bg-gold text-ink" : "text-mute hover:text-fg")}
          >
            {label}
          </button>
        ))}
      </div>
      {!q.data && q.loading && <Loading />}
      {!q.data && q.error != null && <LoadError error={q.error} />}
      {q.data && s && (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
            <Stat icon={<Inbox />} label="Open" n={s.open} />
            <Stat icon={<UserX />} label="Unassigned" n={s.unassigned} tone={s.unassigned ? "warn" : undefined} />
            <Stat icon={<AlarmClock />} label="At risk" n={s.atRisk} tone={s.atRisk ? "warn" : undefined} />
            <Stat icon={<Flame />} label="Breached" n={s.breached} tone={s.breached ? "bad" : undefined} />
            <Stat icon={<Siren />} label="P1 / P2 open" n={s.byPriority.P1 + s.byPriority.P2} tone={s.byPriority.P1 ? "bad" : undefined} />
          </div>
          <QuickChips q={quick} keys={["overdue", "risk", "urgent", "guest"]} total={q.data.tickets.length} shown={quick.apply(q.data.tickets).length} />
          <TicketTable tickets={quick.apply(q.data.tickets)} sel={sel} />
          <TicketBulkBar sel={sel} onDone={q.reload} />
        </>
      )}
    </>
  );
}

function PropertyTickets() {
  const { pid, can } = usePortal();
  const quick = useQuick("tickets.quick");
  const sel = useSelection();
  const manage = can("tickets.manage_property");
  const r = useAsync(() => get<{ tickets: Ticket[] }>(`/v1/properties/${pid}/tickets?limit=100`), [pid], { refreshOnFocus: true, live: (e) => e.type === "ticket" && e.propertyId === pid });
  return (
    <>
      <PageHeader eyebrow="Support" title="Support tickets" sub="Problems reported at your property." actions={<><Freshness at={r.updatedAt} loading={r.loading} onRefresh={r.reload} /><RaiseButton /></>} />
      <PriorityGuide className="-mt-2 mb-4" />
      {!r.data && r.loading && <Loading />}
      {!r.data && r.error != null && <LoadError error={r.error} />}
      {r.data && <QuickChips q={quick} keys={["mine", "overdue", "risk", "urgent", "guest"]} total={r.data.tickets.length} shown={quick.apply(r.data.tickets).length} />}
      {r.data && manage && <TicketBulkBar sel={sel} onDone={r.reload} />}
      {r.data && <TicketTable sel={manage ? sel : undefined} tickets={quick.apply(r.data.tickets)} emptyAction={can("tickets.raise") ? { href: "#/raise", label: "Raise a ticket" } : undefined} />}
    </>
  );
}

function Stat({ icon, label, n, tone }: { icon: ReactNode; label: string; n: number; tone?: "warn" | "bad" }) {
  const color = tone === "bad" ? "text-red" : tone === "warn" ? "text-amber" : "text-fg";
  return (
    <Card className={cx("stat relative overflow-hidden p-4", tone === "bad" && "border-red/40", tone === "warn" && "border-amber/40")}>
      <div className={cx("absolute top-3.5 right-3.5 [&>svg]:size-4", tone ? color : "text-mute/60")}>{icon}</div>
      <b className={cx("block text-3xl leading-none font-semibold tabular-nums", color)}>{n}</b>
      <span className="mt-1.5 block text-[12.5px] text-mute">{label}</span>
    </Card>
  );
}

export function TicketTable({ tickets, emptyAction, sel }: { tickets: Ticket[]; emptyAction?: { href: string; label: string }; sel?: Selection }) {
  const { fac } = usePortal();
  if (!tickets.length) return <Empty icon={<Inbox className="size-6 text-green" />} action={emptyAction}>Nothing here. All clear.</Empty>;
  const open = (id: string) => { location.hash = "#/ticket/" + id; };
  return (
    <>
    {/* Phones and small tablets: one card per ticket (room, incident, priority first). */}
    <div className="ticket-cards grid gap-2 md:hidden">
      {tickets.map((t) => {
        const facName = t.facilityId ? fac[t.facilityId]?.name : undefined;
        return (
          <a key={t.id} href={"#/ticket/" + t.id} className={cx("glass flex items-stretch gap-3 rounded-2xl border border-l-4 p-3 text-fg no-underline", PRIORITY_EDGE[t.priority], sel?.has(t.id) && "ring-2 ring-gold/60")}>
            {sel && <span className="flex items-center" onClick={(e) => e.preventDefault()}><PickBox sel={sel} id={t.id} label={`Select ticket ${t.number}`} /></span>}
            <div className="grid w-14 shrink-0 place-items-center rounded-xl bg-abyss/50 text-center">
              <span className="text-[9.5px] font-semibold tracking-[0.12em] text-mute uppercase">{t.roomNumber ? "Room" : "Where"}</span>
              <b className={cx("leading-none tabular-nums", t.roomNumber ? "text-xl" : "text-[11px]")}>{t.roomNumber || facName || "Property"}</b>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5"><PriorityBadge p={t.priority} /><span className={cx("ml-auto text-xs", slaTone(t.sla))}>{slaText(t)}</span></div>
              <IncidentType category={t.category} className="mt-1 text-xs font-semibold text-aqua" />
              <div className="truncate font-medium">{t.title}</div>
              <div className="flex items-center gap-2 text-xs text-mute"><span className="font-mono">{t.number}</span><StatusText s={t.status} /></div>
            </div>
          </a>
        );
      })}
    </div>
    <Card className="hidden overflow-x-auto p-0 md:block">
      <table className="w-full min-w-[720px] border-collapse text-left">
        <thead>
          <tr className="border-b border-edge/10 text-[11px] tracking-[0.07em] text-mute uppercase">
            {sel && (
              <th className="w-10 py-3 pl-4">
                <input type="checkbox" aria-label="Select all tickets shown" className="pick-all size-4.5 cursor-pointer accent-gold"
                  checked={tickets.length > 0 && tickets.every((t) => sel.has(t.id))} onChange={(e) => sel.set(e.target.checked ? tickets.map((t) => t.id) : [])} />
              </th>
            )}
            {["Ticket", "Problem", "Where", "Priority", "Status", "Clock", ""].map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {tickets.map((t) => {
            const facName = t.facilityId ? fac[t.facilityId]?.name : undefined;
            const where = t.roomNumber ? "Room " + t.roomNumber : facName;
            return (
              <tr
                key={t.id}
                tabIndex={0}
                onClick={() => open(t.id)}
                onKeyDown={(e) => { if (e.key === "Enter") open(t.id); }}
                className="click group cursor-pointer border-b border-edge/[0.06] transition last:border-0 hover:bg-edge/[0.05] focus-visible:bg-edge/[0.05] focus-visible:outline-none"
              >
                {sel && <td className="py-3.5 pl-4" onClick={(e) => e.stopPropagation()}><PickBox sel={sel} id={t.id} label={`Select ticket ${t.number}`} /></td>}
                <td className="px-4 py-3.5 font-mono text-[13px] whitespace-nowrap text-mute">{t.number}</td>
                <td className="px-4 py-3.5">
                  <div className="font-medium">{t.title}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12.5px] text-mute">
                    {CAT[t.category]}
                    {t.channel === "monitoring" && <span> · auto-raised</span>}
                    {t.guestRef && <span className="text-teal-soft"> · reported by guest</span>}
                  </div>
                </td>
                <td className="px-4 py-3.5 whitespace-nowrap">{where || <span className="text-mute">Property</span>}</td>
                <td className="px-4 py-3.5 whitespace-nowrap">
                  <PriorityPill p={t.priority} />
                  {t.tier > 1 && <span className="ml-1.5 text-xs text-mute">L{t.tier}</span>}
                </td>
                <td className="px-4 py-3.5"><StatusText s={t.status} /></td>
                <td className="min-w-32 px-4 py-3.5">
                  <SlaBar t={t} />
                  <div className={cx("mt-1 text-xs", slaTone(t.sla))}>{slaText(t)}</div>
                </td>
                <td className="px-3 text-mute"><ChevronRight className="size-4 transition group-hover:translate-x-0.5" /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
    </>
  );
}
