// One ticket: what was reported, photos, the conversation, and the work on it (assign, send a technician, change
// priority or status, escalate, reopen). Every step is recorded on the ticket and in the audit trail.
import { useState, type ReactNode } from "react";
import { ChevronLeft, MessageSquare, Send, Truck, Undo2 } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { Priority, ResolutionCode, Team, Technician, Ticket, TicketDetail } from "../../api/types";
import { useToast } from "../../components/toast";
import { PhotoAttach } from "../../components/photo";
import { AsyncButton, Card, Chip, Input, LinkButton, LoadError, Loading, PageHeader, PriorityPill, SectionTitle, Select, SlaBar, StatusText, Textarea, Timeline } from "../../components/ui";
import { useAsync } from "../../hooks";
import { cx, eat, left } from "../../lib/format";
import { CAT, CODES, NEXT, OPEN_STATUSES, PRIORITIES, PRIORITY_INFO, RUNNING_STATUSES, STATUS, priorityLabel } from "../../lib/labels";
import { loadTeams, usePortal } from "./context";

export function TicketPage({ id }: { id: string }) {
  const { me, fac, can } = usePortal();
  const toast = useToast();
  const d = useAsync(() => get<TicketDetail>("/v1/tickets/" + id), [id], { live: (e) => e.type === "ticket" && e.ticketId === id });
  const t = d.data?.ticket;
  const p = d.data?.permissions;
  const open = !!t && OPEN_STATUSES.includes(t.status);
  const needTeams = !!p && open && (p.work || p.assignOthers);
  const teams = useAsync(() => (needTeams ? loadTeams().catch(() => [] as Team[]) : Promise.resolve([] as Team[])), [needTeams]);

  if (!d.data) return d.error != null ? <LoadError error={d.error} /> : <Loading />;
  const { ticket, timeline, permissions: perm } = d.data;

  /** Run an action, say so, and reload the ticket. */
  const run = (fn: () => Promise<unknown>, ok: string) => async () => {
    try { await fn(); await d.reload(); toast(ok); } catch (x) { toast(errText(x), true); }
  };

  const running = RUNNING_STATUSES.includes(ticket.status);
  const facName = ticket.facilityId ? fac[ticket.facilityId]?.name : undefined;
  const where = ticket.roomNumber ? "Room " + ticket.roomNumber : facName || "Property";
  const isPropertyManager = can("tickets.manage_property") && me.propertyId === ticket.propertyId;
  const teamList = teams.data || [];
  const team = teamList.find((x) => x.id === ticket.teamId);
  const siteTeams = teamList.filter((x) => x.kind === "site" && x.property_id === ticket.propertyId);

  return (
    <>
      <PageHeader
        eyebrow={<>Ticket {ticket.number}</>}
        title={ticket.title}
        sub={<>{ticket.number} · {where}{ticket.guestRef ? " · reported by a guest" : ""}</>}
        actions={<LinkButton href="#/support" variant="ghost" size="sm"><ChevronLeft className="size-4" />Back</LinkButton>}
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          {ticket.description && (
            <Card>
              <SectionTitle>What was reported</SectionTitle>
              <div className="wrap-break-word whitespace-pre-wrap">{ticket.description}</div>
            </Card>
          )}
          <Card>
            <SectionTitle>Timeline</SectionTitle>
            <Timeline events={timeline} />
          </Card>
          {(open || ticket.status === "resolved") && <ReplyBox ticketId={ticket.id} internalAllowed={perm.internalNote} onPosted={d.reload} />}
        </div>

        <div className="space-y-3">
          <InfoCard t={ticket} where={where} />
          {(open || ticket.dispatch) && <DispatchCard t={ticket} onChanged={d.reload} />}

          {open && perm.work && (
            <Panel title="Work on it">
              <div className="flex flex-wrap gap-2">
                {(!ticket.assigneeId || ticket.assigneeId !== me.id) && (
                  <AsyncButton size="sm" onClick={run(() => post(`/v1/tickets/${id}/assign`, { assigneeId: me.id }), "Assigned to you")}>Take it</AsyncButton>
                )}
                {(NEXT[ticket.status] || []).map((to) => (
                  <AsyncButton key={to} size="sm" variant="ghost" onClick={run(() => post(`/v1/tickets/${id}/status`, { status: to }), STATUS[to])}>
                    {to === "pending_customer" ? "Waiting on customer" : to === "in_progress" ? (ticket.status === "pending_customer" ? "Resume work" : "Start work") : STATUS[to]}
                  </AsyncButton>
                ))}
              </div>
            </Panel>
          )}

          {perm.assignOthers && open && team && (
            <SelectAction
              title="Assign to a colleague"
              options={team.members.map((m) => [m.userId, m.name])}
              initial={ticket.assigneeId || team.members[0]?.userId || ""}
              button="Assign"
              onRun={(assigneeId) => run(() => post(`/v1/tickets/${id}/assign`, { assigneeId }), "Assigned")()}
            />
          )}

          {open && perm.work && siteTeams.length > 0 && (
            <SelectAction
              title="Send to on-site team"
              options={siteTeams.map((x) => [x.id, x.name])}
              initial={siteTeams[0].id}
              notePlaceholder="Note for the on-site team (optional)"
              button="Dispatch"
              onRun={(teamId, note) => run(() => post(`/v1/tickets/${id}/assign`, { teamId, note: note || undefined }), "Dispatched")()}
            />
          )}

          {open && perm.work && running && ticket.tier < 3 && (
            <NoteAction
              title={`Escalate to L${ticket.tier + 1}`}
              placeholder="Why? (at least 5 characters)"
              button="Escalate"
              ghost
              onRun={(reason) => run(() => post(`/v1/tickets/${id}/escalate`, { reason }), "Escalated")()}
            />
          )}

          {open && perm.work && (
            <SelectAction
              title="Resolve"
              options={[["", "How was it fixed?"], ...(Object.entries(CODES) as [ResolutionCode, string][])]}
              initial=""
              notePlaceholder="What did you do? (optional)"
              button="Mark resolved"
              onRun={(resolutionCode, note) => run(() => post(`/v1/tickets/${id}/status`, { status: "resolved", resolutionCode, note: note || undefined }), "Resolved")()}
            />
          )}

          {open && (perm.work || isPropertyManager) && (
            <SelectAction
              title="Change priority"
              options={PRIORITIES.filter((x) => x !== ticket.priority).map((x) => [x, `${priorityLabel(x)}: ${PRIORITY_INFO[x].meaning.toLowerCase()}`])}
              initial={PRIORITIES.find((x) => x !== ticket.priority) as Priority}
              notePlaceholder="Reason (shown on the ticket)"
              button="Change"
              ghost
              onRun={(priority, reason) => run(() => post(`/v1/tickets/${id}/priority`, { priority, reason }), "Priority changed")()}
            />
          )}

          {ticket.status === "resolved" && perm.confirm && (
            <Panel title="Is it fixed?">
              <div className="flex flex-wrap gap-2">
                <AsyncButton size="sm" onClick={run(() => post(`/v1/tickets/${id}/status`, { status: "closed" }), "Closed")}>Yes, close it</AsyncButton>
                <AsyncButton size="sm" variant="ghost" onClick={run(() => post(`/v1/tickets/${id}/reopen`, { note: "Not fixed" }), "Reopened")}>Not fixed, reopen</AsyncButton>
              </div>
            </Panel>
          )}

          {open && perm.confirm && (
            <Panel title="Cancel">
              <AsyncButton size="sm" variant="ghost" onClick={run(() => post(`/v1/tickets/${id}/status`, { status: "cancelled" }), "Cancelled")}>Cancel this ticket</AsyncButton>
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}

function ReplyBox({ ticketId, internalAllowed, onPosted }: { ticketId: string; internalAllowed: boolean; onPosted: () => void }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [internal, setInternal] = useState(false);
  return (
    <Card className={cx(internal && "border-amber/50")}>
      <SectionTitle className="flex items-center gap-1.5"><MessageSquare className="size-3.5" />Reply</SectionTitle>
      <Textarea placeholder="Write a reply…" aria-label="Reply" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="mt-2.5 flex flex-wrap items-center gap-3">
        {internalAllowed && (
          <label htmlFor="int" className="flex cursor-pointer items-center gap-2 text-[13px] text-mute">
            <input id="int" type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
            Internal note (engineers only)
          </label>
        )}
        <span className="flex-1" />
        <PhotoAttach
          internalNote={internal ? "Internal note: only support staff will see this photo" : undefined}
          captionMax={500}
          onSend={async (image, caption) => {
            await post(`/v1/tickets/${ticketId}/photos`, { image, caption: caption || undefined, internal });
            toast("Photo sent");
            onPosted();
          }}
        />
        <AsyncButton
          onClick={async () => {
            try {
              await post(`/v1/tickets/${ticketId}/comments`, { body: text, internal });
              toast("Posted");
              setText("");
              onPosted();
            } catch (x) { toast(errText(x), true); }
          }}
        >
          <Send className="size-4" />Send
        </AsyncButton>
      </div>
    </Card>
  );
}

function InfoCard({ t, where }: { t: Ticket; where: string }) {
  const responseLate = new Date(t.responseDue) < new Date();
  const rows: [string, ReactNode][] = [
    ["Category", CAT[t.category]],
    ["Where", where],
    ["Raised", eat(t.createdAt)],
    ["Channel", t.channel],
    ...(t.resolutionCode ? [["Resolution", CODES[t.resolutionCode]] as [string, ReactNode]] : []),
    ...(t.guestRating ? [["Guest rating", (
      <span className="guest-rating inline-flex items-center gap-1" title={t.guestRating.comment || undefined}>
        <span aria-hidden className="tracking-tight text-gold">{"★".repeat(t.guestRating.stars)}<span className="text-mute/50">{"★".repeat(5 - t.guestRating.stars)}</span></span>
        <span className={t.guestRating.stars <= 2 ? "font-semibold text-red-soft" : ""}>{t.guestRating.stars}/5</span>
        {t.guestRating.comment && <span className="text-mute">· “{t.guestRating.comment}”</span>}
      </span>
    )] as [string, ReactNode]] : []),
  ];
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <PriorityPill p={t.priority} />
        <StatusText s={t.status} />
        {t.tier > 1 && <Chip>Level {t.tier}</Chip>}
      </div>
      <SectionTitle className="mt-5">Clocks</SectionTitle>
      <div className="flex justify-between text-sm">
        <span className="text-mute">First reply</span>
        {t.firstResponseAt ? <b className="text-green">done</b> : <b className={cx(responseLate && "text-red")}>{left(t.responseDue)}</b>}
      </div>
      <div className="mt-1.5 mb-2 flex justify-between text-sm">
        <span className="text-mute">Fix</span>
        <b>{t.sla === "done" ? "—" : t.sla === "paused" ? "paused" : left(t.resolveDue)}</b>
      </div>
      <SlaBar t={t} />
      <dl className="mt-4 space-y-1.5 border-t border-edge/10 pt-3 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt className="text-mute">{k}</dt>
            <dd className="text-right">{v}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="p-4">
      <SectionTitle>{title}</SectionTitle>
      {children}
    </Card>
  );
}

/** A panel with a choice, an optional note and one button. */
function SelectAction({ title, options, initial, notePlaceholder, button, ghost, onRun }: {
  title: string; options: [string, string][]; initial: string; notePlaceholder?: string; button: string; ghost?: boolean;
  onRun: (value: string, note: string) => Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  const [note, setNote] = useState("");
  return (
    <Panel title={title}>
      <Select value={value} onChange={(e) => setValue(e.target.value)}>
        {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </Select>
      {notePlaceholder && <Input className="mt-2" placeholder={notePlaceholder} value={note} onChange={(e) => setNote(e.target.value)} />}
      <AsyncButton size="sm" variant={ghost ? "ghost" : "primary"} className="mt-2.5" onClick={() => onRun(value, note)}>{button}</AsyncButton>
    </Panel>
  );
}

function NoteAction({ title, placeholder, button, ghost, onRun }: { title: string; placeholder: string; button: string; ghost?: boolean; onRun: (note: string) => Promise<void> }) {
  const [note, setNote] = useState("");
  return (
    <Panel title={title}>
      <Input placeholder={placeholder} value={note} onChange={(e) => setNote(e.target.value)} />
      <AsyncButton size="sm" variant={ghost ? "ghost" : "primary"} className="mt-2.5" onClick={() => onRun(note)}>{button}</AsyncButton>
    </Panel>
  );
}

/** Send a Maiki technician to this job's property (they reach it until the job ends), or call them back.
 *  Shown to whoever may dispatch: the server answers the technician list only for them. */
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit" });

function DispatchCard({ t, onChanged }: { t: Ticket; onChanged: () => void }) {
  const toast = useToast();
  const pool = useAsync(() => get<{ technicians: Technician[] }>("/v1/technicians").then((r) => r.technicians).catch(() => null), []);
  const [pick, setPick] = useState("");
  const [note, setNote] = useState("");
  const techs = pool.data;
  const sent = t.dispatch;
  if (!techs && !sent) return null; // not someone who sends technicians
  const open = OPEN_STATUSES.includes(t.status);
  const since = sent ? new Date(sent.since).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit" }) : "";
  return (
    <Card className="dispatch-card p-4">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Truck className="size-4 text-gold" />Maiki technician</h3>
      {sent ? (
        <p className="dispatch-now text-sm">
          <b>{sent.technicianName}</b> was sent to {t.propertyName || "this property"} at {since}{sent.byName ? ` by ${sent.byName}` : ""}.
          <span className={cx("dispatch-progress mt-1 block font-semibold", sent.arrivedAt ? "text-green" : sent.onWayAt ? "text-aqua" : "text-mute")}>
            {sent.arrivedAt ? `Arrived ${hhmm(sent.arrivedAt)}` : sent.onWayAt ? `On the way since ${hhmm(sent.onWayAt)}` : "Not set off yet"}
          </span>
        </p>
      ) : <p className="text-sm text-mute">Nobody is on site for this yet. Technicians work for Maiki OS and reach this property only for this job.</p>}
      {techs && open && (
        <div className="mt-3 grid gap-2">
          <Select id="dispatch-tech" value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Choose a technician">
            <option value="">{sent ? "Send someone else…" : "Choose a technician…"}</option>
            {techs.filter((x) => !sent || x.id !== sent.technicianId).map((x) => (
              <option key={x.id} value={x.id}>{x.name}{x.activeJobs ? ` · ${x.activeJobs} job${x.activeJobs > 1 ? "s" : ""} now${x.at.length ? " at " + x.at.join(", ") : ""}` : " · free"}</option>
            ))}
          </Select>
          <Input id="dispatch-note" placeholder="Note for the technician (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <AsyncButton size="sm" disabled={!pick} onClick={async () => {
              try {
                await post(`/v1/tickets/${t.id}/dispatch`, { technicianId: pick, ...(note.trim() ? { note: note.trim() } : {}) });
                toast(`${techs.find((x) => x.id === pick)?.name || "Technician"} is on the way`); setPick(""); setNote(""); onChanged();
              } catch (x) { toast(errText(x), true); }
            }}><Truck className="size-3.5" />Send technician</AsyncButton>
            {sent && (
              <AsyncButton size="sm" variant="ghost" className="recall" onClick={async () => {
                try { await post(`/v1/tickets/${t.id}/recall`); toast(`${sent.technicianName} was called back`); onChanged(); }
                catch (x) { toast(errText(x), true); }
              }}><Undo2 className="size-3.5" />Recall</AsyncButton>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
