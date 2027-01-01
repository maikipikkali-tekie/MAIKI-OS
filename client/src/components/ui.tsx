// Shared building blocks for all three apps. Everything a person typed is rendered as React text
// (never as HTML), so hostile text in a ticket can never run.
import { useState, type ButtonHTMLAttributes, type PointerEvent as ReactPointerEvent, type ComponentType, type SVGProps, type InputHTMLAttributes, type Ref, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes, type HTMLAttributes } from "react";
import {
  AlarmClockOff, Archive, ArrowRight, ArrowUpRight, Camera, CheckCheck, ChevronDown, Flag, LoaderCircle, Lock, MessageSquare, Plus, RefreshCw, RotateCcw, Timer, TriangleAlert, Truck, Undo2, UserCheck,
} from "lucide-react";
import { useNow } from "../hooks";
import { useLiveStatus } from "../lib/live";
import { t } from "../i18n";
import type { Priority, SlaState, Ticket, TicketStatus, TimelineEvent } from "../api/types";
import { errText } from "../api/client";
import { cx, eat, ago, left, dayLabel } from "../lib/format";
import { PRIORITY_INFO, STATUS, friendlyStatusText } from "../lib/labels";
import { TicketPhoto } from "./photo";

// ------------------------------------------------------------ buttons
type Variant = "primary" | "gold" | "ghost" | "danger" | "subtle" | "violet";
type Size = "sm" | "md" | "lg" | "bar";
// Modern Maiki: flat, solid buttons. Teal for the usual action, gold for the one main action on a screen.
// White text on every filled button reads at 4.5:1 or better, in both themes.
const VARIANT: Record<Variant, string> = {
  primary: "bg-primary text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.12),0_1px_2px_rgb(0_0_0/0.2)] hover:bg-primary-hover",
  gold: "bg-gold text-ink shadow-[inset_0_1px_0_rgb(255_255_255/0.25),0_1px_2px_rgb(0_0_0/0.2)] hover:brightness-105",
  ghost: "border border-edge/12 bg-edge/[0.03] text-fg hover:bg-edge/[0.07] hover:border-edge/20",
  danger: "bg-danger text-white hover:brightness-110",
  subtle: "text-mute hover:text-fg hover:bg-edge/[0.06]",
  violet: "bg-violet-strong text-white hover:brightness-110",
};
const SIZE: Record<Size, string> = {
  sm: "min-h-8 px-3 py-1 text-[13px] gap-1.5 rounded-lg",
  md: "min-h-10 px-4 py-2 text-sm gap-2 rounded-[10px] pointer-coarse:min-h-11",
  lg: "min-h-12 px-5 py-2.5 text-[15px] gap-2 rounded-xl",
  bar: "min-h-14 min-w-0 flex-1 flex-col gap-1 px-1 py-2 text-[13.5px] leading-tight rounded-xl", // phone action bar: icon above label, 56 px
};
export const buttonClass = (variant: Variant = "primary", size: Size = "md", extra?: string) =>
  cx(
    "btn inline-flex cursor-pointer items-center justify-center font-semibold no-underline transition-[background-color,border-color,color,box-shadow,filter,scale] duration-150 active:scale-[0.98]",
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aqua disabled:cursor-not-allowed disabled:opacity-55 disabled:saturate-50 disabled:active:scale-100",
    VARIANT[variant], SIZE[size], extra,
  );

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { variant?: Variant; size?: Size }
export function Button({ variant, size, className, type = "button", onPointerDown, ...rest }: ButtonProps) {
  return <button type={type} className={buttonClass(variant, size, className)} onPointerDown={(e) => { ripple(e); onPointerDown?.(e); }} {...rest} />;
}

/** Starts the tap ripple where the finger touched. It only shows inside `.fx` (the technician and guest apps). */
export function ripple(e: ReactPointerEvent<HTMLElement>) {
  const el = e.currentTarget;
  if (!el.closest(".fx")) return;
  const r = el.getBoundingClientRect();
  el.style.setProperty("--rx", `${e.clientX - r.left}px`);
  el.style.setProperty("--ry", `${e.clientY - r.top}px`);
  el.style.setProperty("--rd", `${Math.max(r.width, r.height) * 2.4}px`);
  el.classList.remove("rippling");
  void el.offsetWidth; // restart the animation on a second tap
  el.classList.add("rippling");
}

// ------------------------------------------------------------ icon tiles
export type TileTone = "aqua" | "gold" | "green" | "amber" | "red" | "violet" | "teal" | "mute" | "current";
type IconComponent = ComponentType<SVGProps<SVGSVGElement> & { className?: string }>;
/** An icon in a rounded glass tile with a soft glow in its colour. Decorative: the label next to it carries the meaning. */
export function IconTile({ icon: Icon, tone = "aqua", size = "md", pulse, className, children }: { icon?: IconComponent; tone?: TileTone; size?: "sm" | "md" | "lg" | "xl"; pulse?: boolean; className?: string; children?: ReactNode }) {
  return (
    <span aria-hidden className={cx("icon-tile", "tile-" + size, "tone-" + tone, pulse && "pulse", className)}>
      {Icon ? <Icon /> : children}
    </span>
  );
}

/** A button that runs an async action and stays disabled until it finishes. */
export function AsyncButton({ onClick, children, ...rest }: Omit<ButtonProps, "onClick"> & { onClick: () => Promise<unknown> | void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      {...rest}
      disabled={busy || rest.disabled}
      onClick={async () => {
        setBusy(true);
        try { await onClick(); } finally { setBusy(false); }
      }}
    >
      {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
      {children}
    </Button>
  );
}

export function LinkButton({ href, variant, size, className, children }: { href: string; variant?: Variant; size?: Size; className?: string; children: ReactNode }) {
  return <a href={href} className={buttonClass(variant, size, className)} onPointerDown={ripple}>{children}</a>;
}

// ------------------------------------------------------------ surfaces and text
/** Glass card. Pass p-* to change the padding, border-* to tint the edge. */
export function Card({ className = "", children, ...rest }: { className?: string; children: ReactNode } & Omit<HTMLAttributes<HTMLDivElement>, "className" | "children">) {
  const pad = /(^|\s)p-\S/.test(className) ? "" : "p-5";
  const edge = /(^|\s)border-(?!dashed|solid|\d|[xytblr]-)\S/.test(className) ? "" : "border-edge/[0.06]";
  return <div {...rest} className={cx("card glass rounded-2xl border", pad, edge, className)}>{children}</div>;
}

export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h3 className={cx("mb-3 text-[13px] font-semibold text-fg/75", className)}>{children}</h3>;
}

export function PageHeader({ title, sub, actions, eyebrow }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="page-header mb-6 flex flex-wrap items-end justify-between gap-4 md:mb-8">
      <div className="min-w-0">
        {eyebrow && <div className="mb-1 text-[13px] font-medium text-mute">{eyebrow}</div>}
        <h1 className="text-[1.75rem] leading-tight font-bold wrap-break-word md:text-[2.125rem] md:leading-[1.15]">{title}</h1>
        {sub && <div className="mt-1.5 max-w-[70ch] text-[15px] text-mute">{sub}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** The Maiki mark and name. `rail`: on the tablet icon rail (md–lg) only the mark shows. */
export function Brand({ label = "Maiki OS", sub, className, rail }: { label?: string; sub?: string | null; className?: string; rail?: boolean }) {
  return (
    <div className={cx("brand flex items-center gap-3 font-bold tracking-tight", rail && "justify-center lg:justify-start", className)} title={rail ? [label, sub].filter(Boolean).join(" · ") : undefined}>
      <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-linear-to-br from-[#e9b94a] to-[#c9902a] font-display text-[17px] font-extrabold text-[#16222a] shadow-[inset_0_1px_0_rgb(255_255_255/0.35)]">M</span>
      <span className={cx("min-w-0 leading-tight", rail && "hidden lg:block")}>
        <span className="block font-display text-[16px]">{label}</span>
        {sub && <span className="block truncate text-[12px] font-medium text-mute">{sub}</span>}
      </span>
    </div>
  );
}

type Tone = "green" | "amber" | "red" | "aqua" | "gold" | "violet" | "mute";
const TONE: Record<Tone, [string, string]> = {
  green: ["border-green/30 bg-green/10 text-green", "bg-green"],
  amber: ["border-amber/35 bg-amber/10 text-amber", "bg-amber"],
  red: ["border-red/40 bg-red/12 text-red-soft", "bg-red"],
  aqua: ["border-aqua/30 bg-aqua/10 text-aqua", "bg-aqua"],
  gold: ["border-gold/35 bg-gold/10 text-gold", "bg-gold"],
  violet: ["border-violet/35 bg-violet/10 text-violet", "bg-violet"],
  mute: ["border-edge/10 bg-edge/[0.04] text-mute", "bg-mute"],
};
/** "● Healthy", "● Online via Faiba": a pill with a status dot. `pulse` makes the dot breathe. `wrap` lets a long
 *  sentence break onto a second line on a narrow phone instead of running off the screen. */
export function StatusPill({ tone, children, caps, pulse, wrap, className }: { tone: Tone; children: ReactNode; caps?: boolean; pulse?: boolean; wrap?: boolean; className?: string }) {
  const [pill, dot] = TONE[tone];
  return (
    <span className={cx("inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold", wrap ? "rounded-2xl" : "whitespace-nowrap", caps && "capitalize", pill, className)}>
      <span className="relative flex size-2">
        {pulse && <span className={cx("absolute inline-flex size-full animate-ping rounded-full opacity-60", dot)} />}
        <span className={cx("relative inline-flex size-2 rounded-full", dot)} />
      </span>
      {children}
    </span>
  );
}

export function Chip({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cx("chip inline-flex items-center gap-1 rounded-full border border-edge/10 bg-edge/[0.04] px-2.5 py-0.5 text-[12.5px]", className)}>{children}</span>;
}

export function Note({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("note rounded-xl border border-edge/10 bg-edge/[0.03] px-3.5 py-3 text-[13px] text-mute", className)}>{children}</div>;
}

// ------------------------------------------------------------ form fields
// One border width in every state (no jump); the focus shows as a ring; a field marked aria-invalid turns red.
const fieldClass =
  "w-full min-h-10 rounded-[10px] border border-line bg-field px-3.5 py-2 text-fg placeholder:text-mute/70 transition-[border-color,box-shadow] duration-150 hover:border-edge/25 focus:border-aqua focus:ring-3 focus:ring-aqua/20 focus:outline-none aria-[invalid=true]:border-red aria-[invalid=true]:ring-red/20 pointer-coarse:min-h-11";

export function Label({ htmlFor, children, className }: { htmlFor?: string; children: ReactNode; className?: string }) {
  return <label htmlFor={htmlFor} className={cx("mt-3 mb-1.5 block text-[12.5px] font-medium text-mute", className)}>{children}</label>;
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input className={cx(fieldClass, className)} {...rest} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx(fieldClass, "min-h-24 resize-y pointer-coarse:min-h-24", className)} {...rest} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={cx("relative", className)}>
      <select className={cx(fieldClass, "cursor-pointer appearance-none pr-9")} {...rest}>{children}</select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-mute" aria-hidden />
    </div>
  );
}

// ------------------------------------------------------------ ticket bits
const PRI_CLASS: Record<Priority, string> = {
  P1: "bg-red/15 text-red-soft border-red/50",
  P2: "bg-amber/15 text-amber-soft border-amber/50",
  P3: "bg-teal/15 text-teal-soft border-teal/50",
  P4: "bg-mute/15 text-slate-soft border-edge/10",
};
/** "P1 Critical": the code staff know, plus a plain word; hover explains it and gives the deadlines. */
export function PriorityPill({ p, short }: { p: Priority; short?: boolean }) {
  const i = PRIORITY_INFO[p];
  return (
    <span title={`${p} · ${i.name}: ${i.meaning}. Reply within ${i.reply}, fix within ${i.fix}.`} className={cx("pill inline-flex items-baseline gap-1 rounded-full border px-2.5 py-px text-xs font-semibold whitespace-nowrap", PRI_CLASS[p])}>
      {p}{!short && <span className="font-medium opacity-85">{i.name}</span>}
    </span>
  );
}

/** A short key to P1-P4 that can be opened anywhere tickets are listed. */
export function PriorityGuide({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={cx("priority-guide", className)}>
      <button type="button" className="cursor-pointer text-[13px] text-aqua hover:underline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? "Hide" : "What do P1 to P4 mean?"}
      </button>
      {open && (
        <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {(Object.keys(PRIORITY_INFO) as Priority[]).map((k) => {
            const i = PRIORITY_INFO[k];
            return (
              <div key={k} className="glass rounded-xl border p-3 text-[13px]">
                <PriorityPill p={k} />
                <div className="mt-1.5 font-semibold">{i.meaning}</div>
                <div className="mt-0.5 text-mute">e.g. {i.examples}</div>
                <div className="mt-1.5 text-xs text-mute">Reply within <b className="text-fg">{i.reply}</b> · fixed within <b className="text-fg">{i.fix}</b></div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const STATUS_CLASS: Record<TicketStatus, string> = {
  new: "text-amber-soft",
  assigned: "text-teal-soft",
  in_progress: "text-teal-soft",
  pending_customer: "text-slate-soft",
  resolved: "text-green",
  closed: "text-green",
  cancelled: "text-mute",
};
const STATUS_DOT: Record<TicketStatus, string> = {
  new: "bg-amber", assigned: "bg-teal", in_progress: "bg-teal", pending_customer: "bg-mute", resolved: "bg-green", closed: "bg-green", cancelled: "bg-mute/60",
};
export function StatusText({ s }: { s: TicketStatus }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap", STATUS_CLASS[s])}>
      <span className={cx("size-1.5 rounded-full", STATUS_DOT[s])} />
      {STATUS[s] ?? s}
    </span>
  );
}

const SLA_FILL: Record<SlaState, string> = { ok: "bg-green", at_risk: "bg-amber", breached: "bg-red", paused: "bg-mute", done: "bg-green" };
/** Thin clock bar: how much of the fix window has been used. */
export function SlaBar({ t }: { t: Pick<Ticket, "resolveDue" | "createdAt" | "sla"> }) {
  const total = new Date(t.resolveDue).getTime() - new Date(t.createdAt).getTime();
  const used = Math.min(1, Math.max(0, (Date.now() - new Date(t.createdAt).getTime()) / total));
  const pct = t.sla === "done" ? 100 : Math.round(used * 100);
  return (
    <div className={cx("sla h-1.5 min-w-16 overflow-hidden rounded-full bg-line/60", t.sla)} title={t.sla === "done" ? "Done" : left(t.resolveDue)}>
      <i className={cx("block h-full rounded-full transition-[width]", SLA_FILL[t.sla])} style={{ width: pct + "%" }} />
    </div>
  );
}

export const slaTone = (sla: SlaState) => (sla === "breached" ? "text-red" : sla === "at_risk" ? "text-amber" : "text-mute");
export const slaText = (t: Pick<Ticket, "sla" | "resolveDue">, pausedText = "Paused") =>
  t.sla === "done" ? "—" : t.sla === "paused" ? pausedText : left(t.resolveDue);

/** What each kind of history entry looks like: an icon and a colour for its dot. */
function eventLook(e: TimelineEvent): { icon: ReactNode; dot: string } {
  const i = "size-3 text-ink";
  if (e.meta?.dispatch) return { icon: <Truck className={i} />, dot: "bg-aqua" };
  if (e.meta?.recall) return { icon: <Undo2 className={i} />, dot: "bg-amber" };
  if (typeof e.meta?.photo === "string") return { icon: <Camera className={i} />, dot: "bg-teal" };
  switch (e.type) {
    case "created": return { icon: <Plus className={i} />, dot: "bg-gold" };
    case "assigned": return { icon: <UserCheck className={i} />, dot: "bg-aqua" };
    case "status_change": return { icon: e.meta?.to === "resolved" || e.meta?.to === "closed" ? <CheckCheck className={i} /> : <ArrowRight className={i} />, dot: e.meta?.to === "resolved" || e.meta?.to === "closed" ? "bg-green" : "bg-mute" };
    case "escalated": return { icon: <ArrowUpRight className={i} />, dot: "bg-violet" };
    case "priority_change": return { icon: <Flag className={i} />, dot: "bg-amber" };
    case "sla_warning": return { icon: <Timer className={i} />, dot: "bg-amber" };
    case "sla_breach": return { icon: <AlarmClockOff className={i} />, dot: "bg-red" };
    case "reopened": return { icon: <RotateCcw className={i} />, dot: "bg-amber" };
    case "auto_closed": return { icon: <Archive className={i} />, dot: "bg-mute" };
    case "internal_note": return { icon: <Lock className={i} />, dot: "bg-amber" };
    default: return { icon: <MessageSquare className={i} />, dot: "bg-teal" };
  }
}

/** A ticket's history, grouped by day, each entry with an icon for what happened. Internal notes are marked in amber. */
export function Timeline({ events, relative = false }: { events: TimelineEvent[]; relative?: boolean }) {
  const days: { label: string; items: TimelineEvent[] }[] = [];
  for (const e of events) {
    const label = dayLabel(e.at);
    if (days.length && days[days.length - 1].label === label) days[days.length - 1].items.push(e);
    else days.push({ label, items: [e] });
  }
  return (
    <div className="tl">
      {days.map((d) => (
        <section key={d.label + d.items[0].id} className="tl-day">
          <h4 className="tl-day-label mt-2 mb-1 text-[12px] font-semibold text-mute">{d.label}</h4>
          <ul className="m-0 list-none p-0">
            {d.items.map((e) => {
              const internal = e.visibility === "internal";
              const system = !internal && e.type !== "comment";
              const look = eventLook(e);
              return (
                <li key={e.id} data-type={e.type} className={cx("relative ml-2.5 border-l-2 py-2.5 pl-6", internal ? "internal border-amber/70" : "border-edge/10", system && "sys")}>
                  <span className={cx("absolute top-[11px] -left-[10px] grid size-[18px] place-items-center rounded-full ring-4 ring-panel", look.dot)} aria-hidden>{look.icon}</span>
                  <div className="meta text-xs text-mute">
                    <b className="font-semibold text-fg/90">{e.actor}</b> · {relative ? ago(e.at) : eat(e.at)}
                    {internal && <span className="tag-int ml-1.5 rounded border border-amber/50 px-1.5 text-[11px] text-amber">internal</span>}
                  </div>
                  {typeof e.meta?.photo === "string" && <TicketPhoto id={e.meta.photo} className="mt-1.5" />}
                  {!(typeof e.meta?.photo === "string" && e.body === "Photo") && (
                    <div className="body mt-0.5 wrap-break-word whitespace-pre-wrap">{e.type === "status_change" ? friendlyStatusText(e.body) : e.body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ------------------------------------------------------------ property bits
export function OpenBadge({ open }: { open: boolean }) {
  return (
    <span className={cx("pill inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap", open ? "border-green/50 bg-green/10 text-green" : "border-red/50 bg-red/10 text-red")}>
      <span className={cx("size-1.5 rounded-full", open ? "bg-green" : "bg-red")} />
      {open ? t("Open now") : t("Closed now")}
    </span>
  );
}

export const hoursText = (f: { open24h: boolean; opens: string; closes: string }) => (f.open24h ? t("Open 24 hours") : `${f.opens} – ${f.closes}`);

/** Two-column grid of small facts: Beds 2, Sleeps 3, … */
export function FactGrid({ facts }: { facts: [string, ReactNode][] }) {
  return (
    <div className="am grid grid-cols-2 gap-2">
      {facts.map(([k, v]) => (
        <div key={k} className="rounded-lg bg-edge/[0.06] px-3 py-2">
          <div className="text-xs text-mute">{k}</div>
          <div className="font-medium">{v}</div>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------ MFA bits
export function KeyBox({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("keybox rounded-lg border border-edge/10 bg-abyss/45 p-3 text-center font-mono text-base tracking-[0.14em] break-all", className)}>{children}</div>;
}

export function RecoveryCodes({ codes }: { codes: string[] }) {
  return (
    <div className="codes my-3 grid grid-cols-2 gap-1.5 font-mono">
      {codes.map((c) => <span key={c} className="rounded-md border border-edge/10 bg-abyss/45 px-2 py-1.5 text-center">{c}</span>)}
    </div>
  );
}

// ------------------------------------------------------------ loading states
export function Loading({ label = t("Loading…") }: { label?: string }) {
  return (
    <p className="flex items-center gap-2 py-6 text-mute">
      <LoaderCircle className="size-4 animate-spin" aria-hidden /> {label}
    </p>
  );
}

export function LoadError({ error, title = "Could not load this page" }: { error: unknown; title?: string }) {
  return (
    <Card className="flex items-start gap-3 border-red/40">
      <TriangleAlert className="mt-0.5 size-5 shrink-0 text-red" />
      <div>
        <b>{title}</b>
        <p className="err mt-1 text-red-soft">{errText(error)}</p>
      </div>
    </Card>
  );
}

export function Empty({ children, icon, action }: { children: ReactNode; icon?: ReactNode; action?: { href: string; label: string } }) {
  return (
    <Card className="empty flex flex-col items-center gap-2 py-10 text-center text-mute">
      {icon}
      <div>{children}</div>
      {action && <LinkButton href={action.href} size="sm" className="empty-action mt-2">{action.label}</LinkButton>}
    </Card>
  );
}

const sinceText = (s: number) => (s < 5 ? t("just now") : s < 60 ? t("{n}s ago", { n: s }) : s < 3600 ? t("{n} min ago", { n: Math.floor(s / 60) }) : t("{n} h ago", { n: Math.floor(s / 3600) }));

/** "Updated 12s ago" with a refresh button, so staff can trust what a list shows. */
export function Freshness({ at, onRefresh, loading, className }: { at: number | undefined; onRefresh: () => void; loading?: boolean; className?: string }) {
  const now = useNow(5000);
  const live = useLiveStatus();
  if (!at) return null;
  const s = Math.max(0, Math.round((now - at) / 1000));
  return (
    <button type="button" onClick={onRefresh} title={live ? "Live: changes appear by themselves. Tap to refresh now." : "Refresh now"} data-live={live ? "on" : "off"} className={cx("freshness inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-mute hover:bg-edge/[0.06] hover:text-fg", className)}>
      <RefreshCw className={cx("size-3.5", loading && "animate-spin")} aria-hidden />
      <span>{t("Updated {when}", { when: sinceText(s) })}</span>
      {live && <span className="live-mark inline-flex items-center gap-1 text-green"><span className="size-1.5 rounded-full bg-green" aria-hidden />{t("Live")}</span>}
    </button>
  );
}
