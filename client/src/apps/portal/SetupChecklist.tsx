// "Getting this property ready": the steps a new property needs, each ticked off as it is done.
// Shown on Overview (until everything is done, or hidden) and on each card in Admin › Properties.
import { useState } from "react";
import { CircleCheck, Circle, ChevronDown, ChevronRight, ListChecks, X } from "lucide-react";
import { get } from "../../api/client";
import { Card } from "../../components/ui";
import { useAsync, usePersisted } from "../../hooks";
import { cx } from "../../lib/format";
import { usePortal } from "./context";

export interface ChecklistStep { key: string; label: string; done: boolean; count: number; href: string; byMaiki?: boolean }
export interface Checklist { propertyId: string; steps: ChecklistStep[]; done: number; total: number }

/** Full card for Overview. Renders nothing when the person may not see it, when all is done, or once hidden. */
export function SetupChecklist() {
  const { pid, me, can, propertyName } = usePortal();
  const allowed = me.role === "admin" || can("property.setup");
  const [hidden, setHidden] = usePersisted(`checklist.hidden.${pid}`, false, me.id);
  const r = useAsync(() => (allowed && !hidden ? get<Checklist>(`/v1/properties/${pid}/checklist`) : Promise.resolve(null)), [pid, allowed, hidden], { refreshOnFocus: true });
  const c = r.data;
  if (!c || c.done === c.total) return null;
  const pct = Math.round((c.done / c.total) * 100);
  return (
    <Card className="setup-checklist mb-5 border-gold/30">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold"><ListChecks className="size-4 text-gold" />Getting {propertyName || "this property"} ready</h2>
          <p className="text-sm text-mute">{c.done} of {c.total} done · finish these so staff and guests can use everything.</p>
        </div>
        <button type="button" onClick={() => setHidden(true)} aria-label="Hide the checklist" title="Hide (it stays in Admin › Properties)"
          className="cursor-pointer rounded-lg p-1.5 text-mute hover:bg-edge/[0.06] hover:text-fg"><X className="size-4" /></button>
      </div>
      <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-edge/[0.08]" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Setup progress">
        <div className="h-full rounded-full bg-gold transition-all" style={{ width: pct + "%" }} />
      </div>
      <StepList steps={c.steps} />
    </Card>
  );
}

export function StepList({ steps, className, onPick }: { steps: ChecklistStep[]; className?: string; onPick?: () => void }) {
  return (
    <ul className={cx("grid gap-1 sm:grid-cols-2", className)}>
      {steps.map((s) => (
        <li key={s.key} data-step={s.key} data-done={s.done ? "1" : "0"}>
          <a href={s.href} onClick={onPick} className={cx("flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm no-underline transition hover:bg-edge/[0.05]", s.done ? "text-mute" : "text-fg")}>
            {s.done ? <CircleCheck className="size-4 shrink-0 text-green" /> : <Circle className="size-4 shrink-0 text-mute" />}
            <span className={cx("flex-1", s.done && "line-through decoration-mute/50")}>{s.label}</span>
            {s.done ? <span className="text-xs tabular-nums">{s.count}</span> : !s.byMaiki && <ChevronRight className="size-4 text-mute" />}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Admin › Properties: "Setup 5 of 8" on a property card; opens the steps. Following a step opens that property. */
export function PropertySetup({ propertyId, onOpen }: { propertyId: string; onOpen: () => void }) {
  const r = useAsync(() => get<Checklist>(`/v1/properties/${propertyId}/checklist`), [propertyId]);
  const [open, setOpen] = useState(false);
  const c = r.data;
  if (!c) return null;
  const complete = c.done === c.total;
  return (
    <div className="prop-setup mt-3">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className={cx("flex w-full cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-left text-[13px]", complete ? "border-green/30 text-green" : "border-gold/30 text-gold")}>
        <ListChecks className="size-4" />
        <span className="flex-1">{complete ? "Setup complete" : `Setup ${c.done} of ${c.total}`}</span>
        <ChevronDown className={cx("size-4 transition", open && "rotate-180")} />
      </button>
      {open && <StepList steps={c.steps} className="mt-2" onPick={onOpen} />}
    </div>
  );
}
