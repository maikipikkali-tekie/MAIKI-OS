// One visual language for room states, used by the Rooms board, its legend and filters, the room panel
// and the technician app. Each state differs by colour AND icon AND fill pattern, so it reads at a glance
// on a dim tablet and does not rely on colour alone.
import { BedDouble, CalendarClock, Sparkles, UserRound, Wrench, type LucideIcon } from "lucide-react";
import type { Permission, RoomAction, RoomState } from "../../api/types";
import { cx } from "../../lib/format";

export interface StateStyle {
  label: string;
  /** Short word for small tiles. */
  short: string;
  /** One line explaining the state, shown in the panel and tooltips. */
  hint: string;
  icon: LucideIcon;
  /** Text / icon colour. */
  text: string;
  /** Solid colour for dots and bar segments. */
  solid: string;
  /** Room tile: border + background (fill, stripes or hatching). */
  tile: string;
  /** Large banner in the room panel. */
  banner: string;
  /** Tinted icon circle on the overview cards. */
  chip: string;
}

export const ROOM_STATE_ORDER: RoomState[] = ["occupied", "booked", "vacant", "cleaning", "maintenance"];

// Full class strings (not built from parts) so Tailwind can see them.
export const ROOM_STATE: Record<RoomState, StateStyle> = {
  occupied: {
    label: "Occupied", short: "In use", hint: "A guest is staying in this room.", icon: UserRound,
    text: "text-teal-soft", solid: "bg-teal",
    tile: "border-teal/80 bg-teal/30",
    banner: "border-teal/60 bg-teal/20",
    chip: "bg-teal/20 text-teal-soft",
  },
  booked: {
    label: "Booked", short: "Booked", hint: "Ready, with a guest expected.", icon: CalendarClock,
    text: "text-violet", solid: "bg-violet",
    tile: "border-dashed border-violet bg-violet/12",
    banner: "border-dashed border-violet/80 bg-violet/12",
    chip: "bg-violet/20 text-violet",
  },
  vacant: {
    label: "Empty", short: "Empty", hint: "Clean and free to give to a guest.", icon: BedDouble,
    text: "text-green", solid: "bg-green",
    tile: "border-green/70 bg-transparent",
    banner: "border-green/60 bg-green/8",
    chip: "bg-green/15 text-green",
  },
  cleaning: {
    label: "Housekeeping", short: "Cleaning", hint: "This room needs cleaning or inspection before check-in.", icon: Sparkles,
    text: "text-gold", solid: "bg-gold",
    tile: "border-gold/80 bg-[repeating-linear-gradient(135deg,rgb(201_162_39/0.26)_0_6px,rgb(201_162_39/0.06)_6px_12px)]",
    banner: "border-gold/60 bg-[repeating-linear-gradient(135deg,rgb(201_162_39/0.16)_0_10px,rgb(201_162_39/0.04)_10px_20px)]",
    chip: "bg-gold/15 text-gold",
  },
  maintenance: {
    label: "Under maintenance", short: "Repair", hint: "Out of service until the fix is done.", icon: Wrench,
    text: "text-red-soft", solid: "bg-red",
    tile: "border-red bg-[repeating-linear-gradient(45deg,rgb(216_96_76/0.38)_0_3px,rgb(216_96_76/0.14)_3px_9px)]",
    banner: "border-red/70 bg-[repeating-linear-gradient(45deg,rgb(216_96_76/0.22)_0_4px,rgb(216_96_76/0.08)_4px_12px)]",
    chip: "bg-red/20 text-red-soft",
  },
};

/** Small coloured pill with icon: "Occupied", "Booked" … */
export function RoomStateBadge({ state, className }: { state: RoomState; className?: string }) {
  const s = ROOM_STATE[state];
  const Icon = s.icon;
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap", s.banner, s.text, className)}>
      <Icon className="size-3.5" aria-hidden />
      {s.label}
    </span>
  );
}

// ---- what can be done from each state, and which permission it takes (the server enforces the same rules)
const NEEDS: Record<RoomAction, Permission> = {
  book: "rooms.front_office",
  cancel_booking: "rooms.front_office",
  check_in: "rooms.front_office",
  check_out: "rooms.front_office",
  start_cleaning: "rooms.mark_clean",
  mark_clean: "rooms.mark_clean",
  needs_cleaning: "rooms.mark_clean",
  service_done: "rooms.mark_clean",
  start_maintenance: "rooms.maintenance",
  end_maintenance: "rooms.maintenance",
};

export const ACTION_LABEL: Record<RoomAction, string> = {
  book: "Book…",
  cancel_booking: "Cancel booking",
  check_in: "Check in",
  check_out: "Check out",
  start_cleaning: "Start cleaning",
  mark_clean: "Mark clean",
  needs_cleaning: "Needs cleaning",
  service_done: "Service done",
  start_maintenance: "Start maintenance",
  end_maintenance: "End maintenance",
};

export const ACTION_DONE: Record<RoomAction, string> = {
  book: "booked",
  cancel_booking: "booking cancelled",
  check_in: "checked in",
  check_out: "checked out, awaiting cleaning",
  start_cleaning: "cleaning started",
  mark_clean: "marked clean",
  needs_cleaning: "sent for cleaning",
  service_done: "service recorded",
  start_maintenance: "now under maintenance",
  end_maintenance: "maintenance finished, awaiting cleaning",
};

/** Main actions (first = most likely) and secondary ones, for a room in `state`. */
export function actionsFor(state: RoomState, hasArrival: boolean, can: (p: Permission) => boolean): { main: RoomAction[]; more: RoomAction[] } {
  const byState: Record<RoomState, RoomAction[]> = {
    occupied: ["check_out"],
    booked: ["check_in", "cancel_booking"],
    vacant: ["check_in", "book"],
    cleaning: ["mark_clean", hasArrival ? "cancel_booking" : "book"],
    maintenance: ["end_maintenance"],
  };
  const more: RoomAction[] = [
    ...(state === "cleaning" ? (["start_cleaning"] as RoomAction[]) : []),
    ...(state === "vacant" || state === "booked" ? (["needs_cleaning"] as RoomAction[]) : []),
    ...(state === "occupied" ? (["service_done"] as RoomAction[]) : []),
    ...(["vacant", "booked", "cleaning"].includes(state) ? (["start_maintenance"] as RoomAction[]) : []),
  ];
  const allowed = (a: RoomAction) => can(NEEDS[a]);
  return { main: byState[state].filter(allowed), more: more.filter(allowed) };
}
