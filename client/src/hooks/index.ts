// Shared React hooks: the page address, loading data (and reloading it on live updates or when the tab comes
// back), the clock, and settings remembered in this browser.
import { useCallback, useEffect, useRef, useState, type DependencyList } from "react";
import { getToken, post, setToken, SIGNED_OUT_EVENT, isApiError } from "../api/client";
import { useLive, type LiveFilter } from "../lib/live";

/** The current location.hash, updated on every hashchange (the apps route with #/…). */
export function useHash(): string {
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const onChange = () => setHash(location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return hash;
}

export interface AsyncState<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  /** Loads again. The promise resolves once the fresh data (or the error) is on screen, so a caller can
   *  show "done" only when the page already agrees with it. */
  reload: () => Promise<void>;
  /** When data last arrived (ms since epoch), for the "Updated 12s ago" label. */
  updatedAt: number | undefined;
}

export interface AsyncOptions {
  /** Reload when the user comes back to this tab or window (at most once every 15 s). For live lists, not forms. */
  refreshOnFocus?: boolean;
  /** Reload when the server says something this page shows has changed (live updates, lib/live.ts). */
  live?: LiveFilter;
}

const FOCUS_THROTTLE_MS = 15_000;

/**
 * Runs `load` when `deps` change (or reload() is called) and tracks data / error / loading.
 * Keeps the previous data on screen while a reload is in flight, so actions don't flash the page.
 */
export function useAsync<T>(load: () => Promise<T>, deps: DependencyList, opts: AsyncOptions = {}): AsyncState<T> {
  const [state, setState] = useState<{ data: T | undefined; error: unknown; loading: boolean; updatedAt: number | undefined }>({ data: undefined, error: undefined, loading: true, updatedAt: undefined });
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const lastRef = useRef(0);
  // reload() promises waiting for the next load to be shown; settled after React has committed it
  const waiters = useRef<(() => void)[]>([]);
  const shown = useRef(false);
  const settle = () => { const w = waiters.current; waiters.current = []; w.forEach((f) => f()); };
  useEffect(() => { if (shown.current) { shown.current = false; settle(); } });
  useEffect(() => () => settle(), []);
  useEffect(() => {
    let alive = true;
    lastRef.current = Date.now();
    setState((s) => ({ ...s, loading: true }));
    loadRef.current().then(
      (data) => { if (alive) { shown.current = true; setState({ data, error: undefined, loading: false, updatedAt: Date.now() }); } },
      (error: unknown) => { if (alive) { shown.current = true; setState((s) => ({ ...s, error, loading: false })); } },
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => new Promise<void>((done) => { waiters.current.push(done); setTick((t) => t + 1); }), []);
  const { refreshOnFocus } = opts;
  useEffect(() => {
    if (!refreshOnFocus) return;
    const back = () => {
      if (document.visibilityState !== "visible" || Date.now() - lastRef.current < FOCUS_THROTTLE_MS) return;
      reload();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
  }, [refreshOnFocus, reload]);
  useLive(opts.live, reload);
  return { ...state, reload };
}

/** Re-renders every `ms` (for relative times such as "12s ago"). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

/**
 * A value kept in localStorage (per signed-in user when `scope` is given), so filters survive reloads.
 * Bad or old stored values fall back to `initial`.
 */
export function usePersisted<T>(key: string, initial: T, scope?: string | null): [T, (v: T | ((old: T) => T)) => void] {
  const full = `maiki.${scope ? scope + "." : ""}${key}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(full);
      if (raw == null) return initial;
      const v = JSON.parse(raw) as unknown;
      return typeof v === typeof initial ? (v as T) : initial;
    } catch { return initial; }
  });
  const set = useCallback((v: T | ((old: T) => T)) => {
    setValue((old) => {
      const next = typeof v === "function" ? (v as (o: T) => T)(old) : v;
      try { localStorage.setItem(full, JSON.stringify(next)); } catch { /* storage blocked */ }
      return next;
    });
  }, [full]);
  return [value, set];
}

/** Keep an active session alive: tokens last 15 min, the server caps the whole sign-in at 8 h (guests 4 h). */
export function useKeepAlive(active: boolean, onExpired?: () => void) {
  const expiredRef = useRef(onExpired);
  expiredRef.current = onExpired;
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(async () => {
      if (!getToken()) return;
      try {
        const r = await post<{ token: string }>("/v1/auth/refresh");
        setToken(r.token);
      } catch (e) {
        if (isApiError(e) && e.status === 401) expiredRef.current?.();
      }
    }, 10 * 60 * 1000);
    return () => window.clearInterval(id);
  }, [active]);
}

/** Called when any API call finds the session gone (401). */
export function useSignedOut(handler: () => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const on = () => ref.current();
    document.addEventListener(SIGNED_OUT_EVENT, on);
    return () => document.removeEventListener(SIGNED_OUT_EVENT, on);
  }, []);
}
