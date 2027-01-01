// "Act now, sync later" for people working where the signal drops: technicians in plant rooms, housekeeping on upper
// floors. Each action is tried at once; with no connection it is kept on the device (lib/offlineStore.ts, per account)
// and sent in order when the signal is back. Every action carries an Idempotency-Key from the first try, so if a reply
// was lost after the server accepted it, sending it again gets the first answer back instead of doing it twice.
// Pages a person needs offline are kept too (cached / prefetch) and wiped when they are signed out.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errText, get, getToken, isApiError, SIGNED_OUT_EVENT } from "../api/client";
import { useToast } from "../components/toast";
import * as store from "./offlineStore";
import type { StoredAction } from "./offlineStore";

/** The routes an offline action may go to (the server answers repeats on exactly these). */
export const OUTBOX_ROUTES = /^\/v1\/(?:tickets\/[\w-]+\/(?:assign|status|comments|photos|progress)|properties\/[\w-]+\/rooms\/[\w-]+\/action)$/;
/** A send interrupted this long ago is no longer covered by the server's memory of keys (24 h): ask first. */
const SAFE_RETRY_MS = 20 * 3600000;

export type ActResult = "ok" | "queued" | "failed";
export interface ActOptions {
  /** Called with the server's answer when the action went through at once (not when queued). */
  onSent?: (data: unknown) => void;
  /** No "done" toast when it went through at once (the caller shows its own). */
  quiet?: boolean;
}

export interface Outbox {
  /** Actions waiting to be sent. */
  count: number;
  /** Where each waiting action goes, oldest first (to mark the jobs that still have something to send). */
  pending: { path: string; label: string }[];
  problem: string;
  retry: () => void;
  discard: () => void;
  /** The last request found no connection. */
  offline: boolean;
  /** Kept across a reload and a restart (false: memory only, keep the tab open). */
  persistent: boolean;
  /** What waits on this device: actions, and the bytes of their photos. */
  stored: { actions: number; photoBytes: number; persisted: boolean; usedBytes: number | null };
  act: (label: string, path: string, body: unknown, opts?: ActOptions) => Promise<ActResult>;
  flush: () => Promise<void>;
  cached: <T>(key: string, path: string) => Promise<T>;
  /** Fetch and keep pages in the background (the jobs a technician may open in a basement). */
  prefetch: (pages: [key: string, path: string][]) => void;
}

const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, "0")).join(""));
const waitAndRetry = (e: unknown) => isApiError(e) && (e.offline || e.code === "idempotency_in_progress");

/** A photo goes into the store as a Blob, not as text: a few photos no longer fill the browser's small text storage. */
function toStored(owner: string, id: string, label: string, path: string, body: unknown, at = Date.now()): StoredAction {
  const b = body as Record<string, unknown> | null;
  if (b && typeof b.image === "string") {
    const photo = store.dataUrlToBlob(b.image);
    if (photo) { const { image: _image, ...rest } = b; return { id, owner, label, method: "POST", path, body: rest, photo, at }; }
  }
  return { id, owner, label, method: "POST", path, body, at };
}
async function bodyOf(a: StoredAction): Promise<unknown> {
  return a.photo ? { ...(a.body as Record<string, unknown>), image: await store.blobToDataUrl(a.photo) } : a.body;
}

/** Queues from before IndexedDB (localStorage text, or sessionStorage on browsers without Web Locks): moved once. */
async function moveOldQueue(owner: string) {
  const key = "maiki.outbox." + owner;
  for (const area of [localStorage, sessionStorage]) {
    // Taken out in one step, before any wait: two loads at start-up must not both move it (each copy would get its
    // own key and be sent twice). Put back if the device store refuses it.
    let raw: string | null = null, rawProblem: string | null = null;
    try { raw = area.getItem(key); rawProblem = area.getItem(key + ".problem"); if (raw) { area.removeItem(key); area.removeItem(key + ".problem"); } } catch { continue; }
    if (!raw) continue;
    let old: { label: string; path: string; body: unknown; at: number; problem?: string }[] = [];
    try { old = JSON.parse(raw) || []; } catch { old = []; }
    const problem = (() => { try { return JSON.parse(rawProblem || '""'); } catch { return ""; } })();
    const moved = old.map((o, i) => {
      const a = toStored(owner, newKey(), o.label, o.path, o.body, o.at);
      // Sent before keys existed: it may have arrived. Keep any review marker so the person checks before sending.
      if (o.problem || (i === 0 && problem)) a.problem = o.problem || problem;
      return a;
    });
    try { for (const a of moved) await store.putAction(a); }
    catch (e) {
      for (const a of moved) await store.deleteAction(a.id).catch(() => {});
      try { area.setItem(key, raw); if (rawProblem) area.setItem(key + ".problem", rawProblem); } catch { /* ignore */ }
      throw e;
    }
  }
}

export function useOutbox(onFlushed: () => void, owner: string): Outbox {
  const toast = useToast();
  const [items, setItems] = useState<StoredAction[]>([]);
  const [offline, setOffline] = useState(false);
  const [persistent, setPersistent] = useState(true);
  const [space, setSpace] = useState<{ persisted: boolean; usedBytes: number | null }>({ persisted: false, usedBytes: null });
  const onFlushedRef = useRef(onFlushed);
  onFlushedRef.current = onFlushed;

  // One writer at a time, across tabs (Web Locks) or at least within this tab.
  const lock = useMemo(() => {
    const name = "maiki.outbox." + owner;
    let tail = Promise.resolve();
    return <T,>(fn: () => Promise<T>): Promise<T> => {
      if (navigator.locks) return navigator.locks.request(name, fn) as Promise<T>;
      const next = tail.then(fn);
      tail = next.then(() => undefined, () => undefined);
      return next;
    };
  }, [owner]);

  const load = useCallback(async () => { await moveOldQueue(owner); const q = await store.listActions(owner); setItems(q); return q; }, [owner]);
  const storageError = useCallback(() => toast("Device storage unavailable. Check the job before sending again.", true), [toast]);

  useEffect(() => {
    void store.persistent().then((p) => setPersistent(p && !!navigator.locks));
    void store.keepAndMeasure().then(setSpace);
    void load().catch(() => {});
  }, [load]);

  const act = useCallback(async (label: string, path: string, body: unknown, opts: ActOptions = {}): Promise<ActResult> => {
    const token = getToken();
    try {
      return await lock<ActResult>(async () => {
        if (!token || token !== getToken()) return "failed";
        const q = await load();
        const id = newKey();
        if (!q.length) { // nothing waiting ahead of it: send now
          try {
            const data = await api("POST", path, body, { idempotencyKey: id });
            if (!opts.quiet) toast(label);
            opts.onSent?.(data);
            return "ok";
          } catch (e) {
            if (!waitAndRetry(e)) { toast(errText(e), true); return "failed"; }
            setOffline(true);
          }
        }
        // Kept with the same key: if that first try did reach the server, the repeat is answered, not done again.
        await store.putAction(toStored(owner, id, label, path, body));
        setItems(await store.listActions(owner));
        void store.keepAndMeasure().then(setSpace);
        toast(persistent ? "Saved on this device. It is sent when the signal is back." : "Waiting to send. Keep this tab open.");
        return "queued";
      });
    } catch { storageError(); return "failed"; }
  }, [lock, load, owner, toast, storageError, persistent]);

  const syncing = useRef(false);
  const flush = useCallback(async (decision?: { what: "retry" | "discard"; id: string }) => {
    if (syncing.current || !getToken()) return;
    const token = getToken();
    syncing.current = true;
    let sent = false;
    try {
      await lock(async () => {
        if (token !== getToken()) return;
        const q = await load();
        if (decision && q[0]?.id === decision.id && q[0].problem) {
          if (decision.what === "discard") { await store.deleteAction(q[0].id); q.shift(); }
          else { delete q[0].problem; delete q[0].sendingSince; await store.putAction(q[0]); }
        }
        while (q.length && token === getToken() && !q[0].problem) {
          const a = q[0];
          if (!OUTBOX_ROUTES.test(a.path)) { a.problem = "Unrecognised queued action. Review this job before discarding."; await store.putAction(a); break; }
          // Interrupted earlier (the browser closed mid-send): safe to send again while the server still knows the key.
          if (a.sendingSince && Date.now() - a.sendingSince > SAFE_RETRY_MS) {
            a.problem = a.label + " · Sending was interrupted over a day ago. Check the job: it may already be there.";
            await store.putAction(a);
            break;
          }
          a.sendingSince = a.sendingSince || Date.now();
          await store.putAction(a);
          try {
            await api("POST", a.path, await bodyOf(a), { idempotencyKey: a.id });
          } catch (e) {
            if (waitAndRetry(e) || (isApiError(e) && e.status === 401)) { setOffline(isApiError(e) && e.offline); break; }
            a.problem = a.label + " · " + errText(e);
            delete a.sendingSince;
            await store.putAction(a);
            break;
          }
          sent = true;
          await store.deleteAction(a.id);
          q.shift();
          toast("Sent · " + a.label);
        }
        if (!q.length) setOffline(false);
        setItems(await store.listActions(owner));
      });
    } catch { storageError(); }
    finally { syncing.current = false; if (sent) { onFlushedRef.current(); void store.keepAndMeasure().then(setSpace); } }
  }, [lock, load, owner, toast, storageError]);

  useEffect(() => {
    const online = () => void flush();
    const warn = (e: BeforeUnloadEvent) => { if (items.length && !persistent) { e.preventDefault(); e.returnValue = true; } };
    // Signed out: this account's page copies go (its queued actions stay, to be sent when it signs in again).
    const signedOut = () => { void store.wipeCopies(owner); try { sessionStorage.removeItem("maiki.cache." + owner); } catch { /* ignore */ } };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("online", online);
    document.addEventListener(SIGNED_OUT_EVENT, signedOut);
    const timer = window.setInterval(online, 20000);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("online", online);
      document.removeEventListener(SIGNED_OUT_EVENT, signedOut);
      window.clearInterval(timer);
    };
  }, [flush, items.length, persistent, owner]);

  const first = items[0];
  const problem = first?.problem || "";
  const retry = () => { if (first) void flush({ what: "retry", id: first.id }); };
  const discard = () => {
    if (first && problem && window.confirm("Remove this action from the queue and continue with any remaining actions?")) void flush({ what: "discard", id: first.id });
  };

  const cached = useCallback(async <T,>(key: string, path: string): Promise<T> => {
    try {
      const r = await get<T>(path);
      void store.putCopy(owner, key, r).catch(() => {});
      setOffline(false);
      return r;
    } catch (e) {
      if (isApiError(e) && e.offline) {
        setOffline(true);
        const c = await store.getCopy<T>(owner, key).catch(() => undefined);
        if (c !== undefined) return c;
      }
      throw e;
    }
  }, [owner]);

  const prefetching = useRef(false);
  const prefetch = useCallback((pages: [string, string][]) => {
    if (prefetching.current || !pages.length) return;
    prefetching.current = true;
    void (async () => {
      try {
        for (const [key, path] of pages.slice(0, 40)) { // one at a time, so a long list never crowds out the person's own requests
          try { await store.putCopy(owner, key, await get(path)); } catch (e) { if (isApiError(e) && e.offline) break; }
        }
      } finally { prefetching.current = false; }
    })();
  }, [owner]);

  const flushNow = useCallback(() => flush(), [flush]); // stable, so callers can run it from an effect
  const photoBytes = items.reduce((n, a) => n + (a.photo?.size || 0), 0);
  const pending = useMemo(() => items.map((a) => ({ path: a.path, label: a.label })), [items]);
  return { problem, retry, discard, count: items.length, pending, offline, persistent, stored: { actions: items.length, photoBytes, ...space }, act, flush: flushNow, cached, prefetch };
}
