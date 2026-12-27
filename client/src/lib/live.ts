// Live updates: one server-sent-events connection per tab, shared by every page that wants it.
// The server sends ids only ("room 204 changed"); pages then re-fetch through the normal API, so what anyone
// sees is still decided by their role and property. If the stream drops (offline, sign-in renewed, server
// restart) it reconnects with a back-off; pages also still refresh when you come back to the tab.
import { useEffect, useRef, useState } from "react";
import { api, getToken } from "../api/client";

export type LiveType = "ticket" | "room" | "facility" | "inbox" | "energy" | "media" | "vision" | "network";
export interface LiveEvent {
  type: LiveType | "resync";
  propertyId?: string;
  ticketId?: string;
  roomNumber?: string;
  facilityId?: string;
  change?: string;
  priority?: string;
  /** This event is a job sent to you (technicians). */
  forYou?: boolean;
}
type Listener = (e: LiveEvent) => void;

const TYPES: LiveType[] = ["ticket", "room", "facility", "inbox", "energy", "media", "vision", "network"];
const listeners = new Set<Listener>();
const statusListeners = new Set<(on: boolean) => void>();
let source: EventSource | null = null;
let connected = false;
let everConnected = false;
let attempts = 0;
let timer: number | undefined;
let connecting = false;

function setConnected(on: boolean) {
  if (connected === on) return;
  connected = on;
  statusListeners.forEach((f) => f(on));
}
function emit(e: LiveEvent) { listeners.forEach((f) => { try { f(e); } catch { /* one page's bug never stops the rest */ } }); }

function drop() {
  if (source) { source.close(); source = null; }
  setConnected(false);
}
function scheduleReconnect() {
  window.clearTimeout(timer);
  if (!listeners.size) return;
  const delay = Math.min(60_000, 2_000 * 2 ** Math.min(attempts, 5)) + Math.round(Math.random() * 1000);
  attempts++;
  timer = window.setTimeout(() => void connect(), delay);
}

async function connect() {
  if (source || connecting || !listeners.size || !getToken() || typeof EventSource === "undefined") return;
  connecting = true;
  try {
    const { ticket } = await api<{ ticket: string }>("POST", "/v1/events/ticket", {});
    if (!listeners.size) return;
    const es = new EventSource("/v1/events?t=" + encodeURIComponent(ticket));
    source = es;
    es.addEventListener("hello", () => {
      attempts = 0;
      setConnected(true);
      // Back after a gap: something may have changed meanwhile, so every live page refreshes once.
      if (everConnected) emit({ type: "resync" });
      everConnected = true;
    });
    for (const t of TYPES) {
      es.addEventListener(t, (m) => {
        let d: LiveEvent;
        try { d = JSON.parse((m as MessageEvent<string>).data) as LiveEvent; } catch { return; }
        emit({ ...d, type: t });
      });
    }
    // The server ends the stream when the sign-in it was opened with runs out; open a new one.
    es.addEventListener("bye", () => { drop(); attempts = 0; scheduleReconnect(); });
    // The pass is single-use, so the browser's own retry cannot work: close and ask for a new pass.
    es.onerror = () => { if (source === es) { drop(); scheduleReconnect(); } };
  } catch {
    scheduleReconnect();
  } finally {
    connecting = false;
  }
}

/** Listen to live events while mounted. Opens the shared connection on first use. */
export function subscribeLive(fn: Listener): () => void {
  listeners.add(fn);
  if (!source && !connecting) { window.clearTimeout(timer); void connect(); }
  return () => {
    listeners.delete(fn);
    if (!listeners.size) { window.clearTimeout(timer); drop(); }
  };
}

/** Which events a page cares about: a list of types, or a test. */
export type LiveFilter = LiveType[] | ((e: LiveEvent) => boolean);
const matches = (f: LiveFilter, e: LiveEvent) => e.type === "resync" || (Array.isArray(f) ? f.includes(e.type as LiveType) : f(e));

/**
 * Run `onChange` (at most every ~0.6 s, so a burst of changes is one refresh) when a matching event arrives.
 * Pass `filter` = undefined to switch it off.
 */
export function useLive(filter: LiveFilter | undefined, onChange: () => void): void {
  const fnRef = useRef(onChange);
  fnRef.current = onChange;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const on = !!filter;
  useEffect(() => {
    if (!on) return;
    let t: number | undefined;
    const off = subscribeLive((e) => {
      const f = filterRef.current;
      if (!f || !matches(f, e)) return;
      // Bound the delay even while a busy property is sending events continuously.
      if (t === undefined) t = window.setTimeout(() => {
        t = undefined;
        fnRef.current();
      }, 600);
    });
    return () => { window.clearTimeout(t); off(); };
  }, [on]);
}

/** Every event, unfiltered and undelayed (alerts, the bell). */
export function useLiveEvents(fn: Listener, enabled = true): void {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => (enabled ? subscribeLive((e) => fnRef.current(e)) : undefined), [enabled]);
}

/** True while the live connection is open (for the "Live" mark next to "Updated …"). */
export function useLiveStatus(): boolean {
  const [on, setOn] = useState(connected);
  useEffect(() => {
    statusListeners.add(setOn);
    setOn(connected);
    return () => { statusListeners.delete(setOn); };
  }, []);
  return on;
}
