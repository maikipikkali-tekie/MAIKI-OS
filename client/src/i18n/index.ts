// English and Swahili. Screens write English and wrap it: t("Start work"), t("Room {n} is clean", { n }).
// The English text is the key, so a missing Swahili line simply shows English. The shared labels (priority,
// status, kind of problem, how it was fixed) switch language in place, so every screen that shows them follows.
// The Swahili wording (sw.ts) is a first translation and should be reviewed by a native speaker.
import { useSyncExternalStore } from "react";
import { CAT, CODES, PRICE_UNIT, PRIORITY_INFO, STATUS } from "../lib/labels";
import { SW, SW_LABELS } from "./sw";

export type Lang = "en" | "sw";
const KEY = "maiki.lang";
const listeners = new Set<() => void>();

function stored(): Lang {
  try { return localStorage.getItem(KEY) === "sw" ? "sw" : "en"; } catch { return "en"; }
}
let lang: Lang = stored();

// English labels, kept so switching back restores them exactly.
const EN_LABELS = {
  cat: { ...CAT }, status: { ...STATUS }, codes: { ...CODES }, unit: { ...PRICE_UNIT },
  prio: Object.fromEntries(Object.entries(PRIORITY_INFO).map(([k, v]) => [k, { ...v }])) as typeof PRIORITY_INFO,
};
function applyLabels() {
  const sw = lang === "sw";
  Object.assign(CAT, EN_LABELS.cat, sw ? SW_LABELS.cat : {});
  Object.assign(STATUS, EN_LABELS.status, sw ? SW_LABELS.status : {});
  Object.assign(CODES, EN_LABELS.codes, sw ? SW_LABELS.codes : {});
  Object.assign(PRICE_UNIT, EN_LABELS.unit, sw ? SW_LABELS.unit : {});
  for (const k of Object.keys(PRIORITY_INFO) as (keyof typeof PRIORITY_INFO)[]) Object.assign(PRIORITY_INFO[k], EN_LABELS.prio[k], sw ? SW_LABELS.prio[k] : {});
  if (typeof document !== "undefined") document.documentElement.lang = lang;
}
applyLabels();

/** Translate an English line, filling {placeholders}. */
export function t(en: string, vars?: Record<string, string | number>): string {
  let s = lang === "sw" ? SW[en] ?? en : en;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m: string, k: string) => (k in vars ? String(vars[k]) : m));
  return s;
}
/** One or many: tn(n, "{n} job", "{n} jobs"). Swahili lines carry their own number word order. */
export const tn = (n: number, one: string, many: string) => t(n === 1 ? one : many, { n });

export const getLang = (): Lang => lang;
export function setLang(next: Lang): void {
  if (next === lang) return;
  lang = next;
  try { localStorage.setItem(KEY, next); } catch { /* storage blocked: this tab only */ }
  applyLabels();
  listeners.forEach((f) => f());
}
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
/** The language now; re-renders when it changes. */
export function useLang(): Lang { return useSyncExternalStore(subscribe, getLang, getLang); }
/** Locale for dates and numbers. */
export const locale = () => (lang === "sw" ? "sw-KE" : "en-GB");
