// Routine maintenance in Prices & setup: jobs that come round on their own ("service the generator every 90
// days"). When one falls due the server raises a normal ticket for it; nothing piles up while the last one is open.
import { useState, type FormEvent } from "react";
import { CalendarClock, Pause, Play, Plus, Repeat, Trash2 } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { Category, MaintenanceSchedule, Priority, SetupOverview } from "../../api/types";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Input, Label, LoadError, Loading, SectionTitle, Select, Textarea } from "../../components/ui";
import { useAsync } from "../../hooks";
import { cx, dayLabel } from "../../lib/format";
import { CAT, PRIORITY_INFO } from "../../lib/labels";

const EVERY: [number, string][] = [[7, "Every week"], [14, "Every 2 weeks"], [30, "Every month"], [90, "Every 3 months"], [180, "Every 6 months"], [365, "Every year"]];
const everyText = (d: number) => EVERY.find(([n]) => n === d)?.[1] ?? `Every ${d} day${d === 1 ? "" : "s"}`;
const todayIso = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10); // Nairobi date

export function RoutineSetup({ pid, data }: { pid: string; data: SetupOverview }) {
  const toast = useToast();
  const r = useAsync(() => get<{ schedules: MaintenanceSchedule[]; categories: Category[]; priorities: Priority[] }>(`/v1/properties/${pid}/schedules`), [pid]);
  const [adding, setAdding] = useState(false);
  const facName = (id: string | null) => data.facilities.find((f) => f.id === id)?.name ?? "a facility";
  const where = (s: MaintenanceSchedule) => (s.roomNumber ? `Room ${s.roomNumber}` : s.facilityId ? facName(s.facilityId) : "Whole property");

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); await r.reload(); toast(ok); } catch (x) { toast(errText(x), true); }
  };

  return (
    <section className="routine-setup">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <SectionTitle className="mb-0 flex items-center gap-1.5"><Repeat className="size-3.5" />Routine maintenance · jobs that come round on their own</SectionTitle>
        {!adding && <Button size="sm" className="add-routine" onClick={() => setAdding(true)}><Plus className="size-4" />Add routine job</Button>}
      </div>
      {adding && r.data && (
        <Card className="mb-4 border-aqua/40">
          <h3 className="mb-1 text-base font-semibold">New routine job</h3>
          <RoutineForm data={data} categories={r.data.categories} priorities={r.data.priorities} onCancel={() => setAdding(false)}
            onSubmit={async (body) => { await post(`/v1/properties/${pid}/schedules`, body); setAdding(false); r.reload(); return `${body.title} added`; }} />
        </Card>
      )}
      {!r.data && (r.error != null ? <LoadError error={r.error} /> : <Loading />)}
      {r.data && r.data.schedules.length === 0 && !adding && (
        <Card><p className="text-sm text-mute">No routine jobs yet. Add things like “Service the generator” every 3 months or “Clean AC filters” every month, and a ticket is raised for each when it comes round.</p></Card>
      )}
      <div className="space-y-2">
        {r.data?.schedules.map((s) => (
          <Card key={s.id} className={cx("routine flex flex-wrap items-center justify-between gap-3 p-4", !s.active && "opacity-70")} data-schedule={s.id} data-active={s.active ? "1" : "0"}>
            <div className="min-w-0">
              <div className="font-semibold">{s.title}{!s.active && <span className="ml-2 text-xs font-normal text-amber">Paused</span>}</div>
              <div className="text-sm text-mute">{where(s)} · {CAT[s.category]} · {PRIORITY_INFO[s.priority].name} · {everyText(s.everyDays)}</div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-mute">
                <span className="inline-flex items-center gap-1"><CalendarClock className="size-3.5" />Next: {dayLabel(s.nextDue)}</span>
                {s.lastTicket && <a className="underline hover:text-fg" href={`#/ticket/${s.lastTicket.id}`}>Last: {s.lastTicket.number}</a>}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <AsyncButton size="sm" variant="ghost" className="routine-toggle" onClick={() => act(() => post(`/v1/schedules/${s.id}`, { active: !s.active }), s.active ? `${s.title} paused` : `${s.title} resumed`)}>
                {s.active ? <><Pause className="size-4" />Pause</> : <><Play className="size-4" />Resume</>}
              </AsyncButton>
              <AsyncButton size="sm" variant="ghost" className="routine-delete" onClick={() => { if (!window.confirm(`Delete the routine job “${s.title}”? Tickets it already raised are kept.`)) return; return act(() => post(`/v1/schedules/${s.id}/delete`, {}), `${s.title} deleted`); }}>
                <Trash2 className="size-4" />Delete
              </AsyncButton>
            </div>
          </Card>
        ))}
      </div>
    </section>
  );
}

interface RoutineBody { title: string; description?: string; category: Category; priority: Priority; everyDays: number; firstDue: string; roomNumber?: string; facilityId?: string }

function RoutineForm({ data, categories, priorities, onSubmit, onCancel }: {
  data: SetupOverview; categories: Category[]; priorities: Priority[]; onSubmit: (b: RoutineBody) => Promise<string>; onCancel: () => void;
}) {
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<Category>("other");
  const [priority, setPriority] = useState<Priority>("P3");
  const [every, setEvery] = useState("30");
  const [custom, setCustom] = useState("");
  const [first, setFirst] = useState(todayIso());
  const [where, setWhere] = useState("");
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const days = every === "custom" ? Number(custom) : Number(every);
    if (!Number.isInteger(days) || days < 1 || days > 366) { toast("Choose how often: 1 to 366 days", true); return; }
    const [kind, id] = where.split(":");
    try {
      // 08:00 Nairobi on the first day, so the job is waiting when the day starts.
      const firstDue = new Date(`${first}T08:00:00+03:00`).toISOString();
      toast(await onSubmit({ title: title.trim(), description: description.trim() || undefined, category, priority, everyDays: days, firstDue,
        ...(kind === "room" ? { roomNumber: id } : kind === "fac" ? { facilityId: id } : {}) }));
    } catch (x) { toast(errText(x), true); }
  };
  const facilities = data.facilities.filter((f) => !f.removedAt);
  return (
    <form onSubmit={submit} className="routine-form">
      <div className="grid gap-x-4 sm:grid-cols-2">
        <div><Label htmlFor="rt-title">What needs doing</Label><Input id="rt-title" required minLength={3} maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Service the generator" /></div>
        <div>
          <Label htmlFor="rt-where">Where</Label>
          <Select id="rt-where" value={where} onChange={(e) => setWhere(e.target.value)}>
            <option value="">Whole property</option>
            {facilities.length > 0 && <optgroup label="Facilities">{facilities.map((f) => <option key={f.id} value={`fac:${f.id}`}>{f.name}</option>)}</optgroup>}
            {data.roomNumbers.length > 0 && <optgroup label="Rooms">{data.roomNumbers.map((n) => <option key={n} value={`room:${n}`}>Room {n}</option>)}</optgroup>}
          </Select>
        </div>
        <div>
          <Label htmlFor="rt-every">How often</Label>
          <Select id="rt-every" value={every} onChange={(e) => setEvery(e.target.value)}>
            {EVERY.map(([n, label]) => <option key={n} value={String(n)}>{label}</option>)}
            <option value="custom">Every … days</option>
          </Select>
          {every === "custom" && <Input aria-label="Every how many days" inputMode="numeric" className="mt-2" value={custom} onChange={(e) => setCustom(e.target.value.replace(/\D/g, ""))} placeholder="Days, e.g. 45" />}
        </div>
        <div><Label htmlFor="rt-first">First time</Label><Input id="rt-first" type="date" required value={first} onChange={(e) => setFirst(e.target.value)} /></div>
        <div>
          <Label htmlFor="rt-cat">Kind of job</Label>
          <Select id="rt-cat" value={category} onChange={(e) => setCategory(e.target.value as Category)}>{categories.map((c) => <option key={c} value={c}>{CAT[c]}</option>)}</Select>
        </div>
        <div>
          <Label htmlFor="rt-prio">Priority</Label>
          <Select id="rt-prio" value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>{priorities.map((p) => <option key={p} value={p}>{PRIORITY_INFO[p].name}</option>)}</Select>
        </div>
      </div>
      <Label htmlFor="rt-desc">Notes for whoever does it</Label>
      <Textarea id="rt-desc" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional: checklist, parts, who to call" />
      <div className="mt-4 flex gap-2">
        <AsyncButton size="sm" className="routine-save" onClick={() => submit()}>Add routine job</AsyncButton>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
