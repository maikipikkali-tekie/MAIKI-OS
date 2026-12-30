// The words shown for codes: ticket priorities (P1 to P4, what each means and how fast it is answered), price
// units, facility kinds.
import type { Category, FacilityKind, PriceUnit, Priority, ResolutionCode, TicketStatus } from "../api/types";

/**
 * What P1 to P4 mean, in plain words. The reply and fix times match the service desk's deadlines
 * (sla_policies in the server): the clock starts when the ticket is raised.
 */
export const PRIORITY_INFO: Record<Priority, { name: string; meaning: string; examples: string; reply: string; fix: string }> = {
  P1: { name: "Critical", meaning: "The whole property, or people's safety, is affected", examples: "No internet anywhere, power out, door locks failing, fire or security risk", reply: "15 min", fix: "4 hours" },
  P2: { name: "High", meaning: "Many guests, or money, affected", examples: "A whole floor without Wi-Fi, M-Pesa or card payments failing, a lift stuck", reply: "30 min", fix: "8 hours" },
  P3: { name: "Normal", meaning: "One room or one device", examples: "TV not working in one room, slow Wi-Fi in one room, a lock low on battery", reply: "2 hours", fix: "1 day" },
  P4: { name: "Low", meaning: "A request or small fix that can wait", examples: "Add a TV channel, replace a bulb, a cosmetic fix", reply: "8 hours", fix: "3 days" },
};
/** "P1 · Critical" */
export const priorityLabel = (p: Priority) => `${p} · ${PRIORITY_INFO[p].name}`;

export const PRICE_UNIT: Record<PriceUnit, string> = {
  per_visit: "per visit", per_person: "per person", per_hour: "per hour", per_day: "per day", per_night: "per night", per_kg: "per kg", per_item: "per item",
};
export const kes = (n: number) => "KES " + n.toLocaleString("en-KE");
/** "KES 250 per kg", "Free" (no price, or 0). */
export function priceText(priceKes: number | null | undefined, unit: PriceUnit | null | undefined): string {
  if (priceKes == null || priceKes === 0) return "Free";
  return `${kes(priceKes)} ${PRICE_UNIT[unit || "per_visit"]}`;
}
export const FACILITY_KIND: Record<FacilityKind, string> = {
  reception: "Reception", restaurant: "Restaurant / bar / café", pool: "Pool", gym: "Gym", parking: "Parking", laundry: "Laundry",
  conference: "Meeting room", generator: "Generator (plant)", solar: "Solar (plant)", other: "Other (spa, shop, garden…)",
};

export const CAT: Record<Category, string> = {
  network: "Network / Wi-Fi",
  power: "Power",
  payments: "Payments",
  tv_media: "TV / Media",
  cctv: "CCTV",
  access: "Door access",
  other: "Other",
};

export const STATUS: Record<TicketStatus, string> = {
  new: "New",
  assigned: "Assigned",
  in_progress: "In progress",
  pending_customer: "Waiting on customer",
  resolved: "Resolved",
  closed: "Closed",
  cancelled: "Cancelled",
};

export const CODES: Record<ResolutionCode, string> = {
  fixed: "Fixed",
  workaround: "Workaround in place",
  no_fault_found: "No fault found",
  duplicate: "Duplicate",
  customer_action: "Solved by customer action",
  hardware_replaced: "Hardware replaced",
  config_change: "Configuration change",
  third_party_isp: "Third-party ISP",
};

/** Status moves offered as buttons from each open status. */
export const NEXT: Partial<Record<TicketStatus, TicketStatus[]>> = {
  new: ["in_progress", "pending_customer"],
  assigned: ["in_progress", "pending_customer"],
  in_progress: ["pending_customer"],
  pending_customer: ["in_progress"],
};

export const OPEN_STATUSES: TicketStatus[] = ["new", "assigned", "in_progress", "pending_customer"];
export const RUNNING_STATUSES: TicketStatus[] = ["new", "assigned", "in_progress"];
export const PRIORITIES: Priority[] = ["P1", "P2", "P3", "P4"];

/** Staff who manage the property: guest codes, facility status. */

/** Timeline bodies mention raw statuses ("in_progress"); show the friendly names instead. */
export function friendlyStatusText(body: string): string {
  return body.replace(/\b(new|assigned|in_progress|pending_customer|resolved|closed|cancelled)\b/g, (w) => STATUS[w as TicketStatus]);
}

export const placeOfTicket = (t: { roomNumber: string | null }, facilityName?: string) =>
  t.roomNumber ? "Room " + t.roomNumber : facilityName || "";
