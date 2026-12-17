// "Act now, sync later" for technicians in basements and plant rooms with no signal.
// Actions that fail for lack of a connection are saved on the phone (sessionStorage "maiki.outbox")
// and re-sent in order when the signal returns. Reads are cached so a job already opened still shows.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText, get, getToken, isApiError } from "../../api/client";
import { useToast } from "../../components/toast";
import { loadJson, saveJson } from "../../lib/storage";

const OUT = "maiki.outbox";
const CACHE = "maiki.cache";

interface OutboxItem {
  label: string;
  method: "POST";
  path: string;
  body: unknown;
  at: number;
}

export type ActResult = "ok" | "queued" | "failed";

export interface Outbox {
  /** Actions waiting to be sent. */
  count: number;
  /** The last request found no connection. */
  offline: boolean;
  act: (label: string, path: string, body: unknown) => Promise<ActResult>;
  flush: () => Promise<void>;
  cached: <T>(key: string, path: string) => Promise<T>;
}

export function useOutbox(onFlushed: () => void): Outbox {
  const toast = useToast();
  const [count, setCount] = useState(() => loadJson<OutboxItem[]>(OUT, []).length);
  const [offline, setOffline] = useState(false);
  const flushing = useRef(false);
  const onFlushedRef = useRef(onFlushed);
  onFlushedRef.current = onFlushed;

  const write = (q: OutboxItem[]) => { saveJson(OUT, q); setCount(q.length); };

  const act = useCallback(async (label: string, path: string, body: unknown): Promise<ActResult> => {
    try {
      await api("POST", path, body);
      toast(label);
      return "ok";
    } catch (e) {
      if (!(isApiError(e) && e.offline)) { toast(errText(e), true); return "failed"; }
      const before = loadJson<OutboxItem[]>(OUT, []);
      write([...before, { label, method: "POST", path, body, at: Date.now() }]);
      setOffline(true);
      if (loadJson<OutboxItem[]>(OUT, []).length !== before.length + 1) {
        // Phone storage is full (photos are big): nothing was saved, so say so rather than pretend.
        setCount(before.length);
        toast("No signal, and this is too big to keep on the phone. Send it again when you have signal.", true);
        return "failed";
      }
      toast("No signal: saved on this phone. It will send automatically.");
      return "queued";
    }
  }, [toast]);

  const flush = useCallback(async () => {
    if (flushing.current || !getToken()) return;
    const q = loadJson<OutboxItem[]>(OUT, []);
    if (!q.length) { setOffline(false); return; }
    flushing.current = true;
    try {
      while (q.length) {
        try {
          await api(q[0].method, q[0].path, q[0].body);
          q.shift();
          write(q);
          toast("Sent: " + (q.length ? q.length + " more waiting" : "all caught up"));
        } catch (e) {
          if (isApiError(e) && (e.offline || e.status === 401)) { setOffline(e.offline); break; }
          // Refused (e.g. someone else changed the ticket meanwhile): say so and drop it.
          toast(`Could not send “${q[0].label}”: ${errText(e)}`, true);
          q.shift();
          write(q);
        }
      }
    } finally {
      flushing.current = false;
      if (!loadJson<OutboxItem[]>(OUT, []).length) setOffline(false);
      onFlushedRef.current();
    }
  }, [toast]);

  useEffect(() => {
    const onOnline = () => { void flush(); };
    window.addEventListener("online", onOnline);
    const id = window.setInterval(onOnline, 20000);
    return () => { window.removeEventListener("online", onOnline); window.clearInterval(id); };
  }, [flush]);

  const cached = useCallback(async <T,>(key: string, path: string): Promise<T> => {
    try {
      const r = await get<T>(path);
      saveJson(CACHE, { ...loadJson<Record<string, unknown>>(CACHE, {}), [key]: r });
      setOffline(false);
      return r;
    } catch (e) {
      if (isApiError(e) && e.offline) {
        setOffline(true);
        const c = loadJson<Record<string, unknown>>(CACHE, {});
        if (key in c) return c[key] as T;
      }
      throw e;
    }
  }, []);

  return { count, offline, act, flush, cached };
}
