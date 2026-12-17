// Live alerts for the whole app (mounted once per app). They also keep the live connection open while you
// move between pages, so pages that listen do not reconnect each time.
//   portal: a new P1 / P2 ticket at the property you're looking at (or any, for the Maiki service desk)
//   tech:   a job you have just been sent
import { useRef } from "react";
import { useLiveEvents } from "../lib/live";
import { useToast } from "./toast";

export function LiveAlerts({ mode, pid, watchAll, canSeeTickets }: { mode: "portal" | "tech"; pid?: string; watchAll?: boolean; canSeeTickets?: boolean }) {
  const toast = useToast();
  const seen = useRef(new Set<string>());
  useLiveEvents((e) => {
    if (e.type !== "ticket" || !e.ticketId) return;
    const key = `${e.ticketId}:${e.change}`;
    if (mode === "tech") {
      if (!e.forYou || e.change !== "assigned" || seen.current.has(key)) return;
      seen.current.add(key);
      const id = e.ticketId;
      toast("You've been sent a new job", false, { action: { label: "Open", run: () => { location.hash = "#/job/" + id; } }, ms: 10_000 });
      return;
    }
    if (!canSeeTickets || e.change !== "created" || (e.priority !== "P1" && e.priority !== "P2")) return;
    if (!watchAll && e.propertyId !== pid) return;
    if (seen.current.has(key) || location.hash.includes(e.ticketId)) return;
    seen.current.add(key);
    const id = e.ticketId;
    toast(e.priority === "P1" ? "New urgent ticket (P1)" : "New high-priority ticket (P2)", true, { action: { label: "Open", run: () => { location.hash = "#/ticket/" + id; } }, ms: 10_000 });
  });
  return null;
}
