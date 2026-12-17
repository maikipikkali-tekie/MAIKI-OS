// What kind of problem a ticket is, and how urgent, in a form a technician reads at a glance.
import { t } from "../i18n";
import { Cctv, CircleQuestionMark, CreditCard, DoorClosed, Tv, Wifi, Zap, type LucideIcon } from "lucide-react";
import type { Category, Priority } from "../api/types";
import { CAT, PRIORITY_INFO } from "../lib/labels";
import { cx } from "../lib/format";

export const INCIDENT_ICON: Record<Category, LucideIcon> = {
  network: Wifi, power: Zap, payments: CreditCard, tv_media: Tv, cctv: Cctv, access: DoorClosed, other: CircleQuestionMark,
};
/** Left edge colour of a job card, by priority. */
export const PRIORITY_EDGE: Record<Priority, string> = {
  P1: "border-l-red", P2: "border-l-amber", P3: "border-l-teal", P4: "border-l-mute/50",
};
const PRIORITY_SOLID: Record<Priority, string> = {
  P1: "bg-red text-white", P2: "bg-amber text-ink", P3: "bg-teal text-white", P4: "bg-mute/30 text-fg",
};

/** "Network / Wi-Fi" with its icon. */
export function IncidentType({ category, className }: { category: Category; className?: string }) {
  const Icon = INCIDENT_ICON[category] || CircleQuestionMark;
  return (
    <span className={cx("incident inline-flex items-center gap-1.5", className)} data-category={category}>
      <Icon className="size-4 shrink-0" aria-hidden />{CAT[category] || category}
    </span>
  );
}

/** A solid, unmistakable priority badge: "P1 · Critical". */
export function PriorityBadge({ p, className }: { p: Priority; className?: string }) {
  const i = PRIORITY_INFO[p];
  return (
    <span title={t("{meaning}. Reply within {reply}, fix within {fix}.", { meaning: i.meaning, reply: i.reply, fix: i.fix })} data-priority={p}
      className={cx("priority-badge inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-bold tracking-wide whitespace-nowrap uppercase", PRIORITY_SOLID[p], className)}>
      {p}<span className="font-semibold opacity-90">· {i.name}</span>
    </span>
  );
}
