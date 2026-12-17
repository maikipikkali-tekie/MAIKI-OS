// Light / dark appearance. "Auto" (the default) follows the device's setting and changes with it,
// for example when a phone switches to dark mode at sunset. A choice made here is kept per browser.
// The colours themselves live in index.css: html[data-theme] picks a palette, no attribute = follow the device.
import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { cx } from "../lib/format";

export type ThemePref = "auto" | "light" | "dark";
const KEY = "maiki.theme";
const EVENT = "maiki:theme";
const ORDER: ThemePref[] = ["auto", "light", "dark"];
const LABEL: Record<ThemePref, string> = { auto: "Auto", light: "Light", dark: "Dark" };
const ICON = { auto: Monitor, light: Sun, dark: Moon } as const;

export function getThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "auto";
  } catch { return "auto"; }
}

/** Put the saved choice on <html>. Call before the first render. */
export function applyThemePref(): void {
  const p = getThemePref();
  if (p === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = p;
}

export function setThemePref(p: ThemePref): void {
  try { if (p === "auto") localStorage.removeItem(KEY); else localStorage.setItem(KEY, p); } catch { /* storage blocked */ }
  applyThemePref();
  document.dispatchEvent(new Event(EVENT));
}

/** The current choice, kept in step across every switch on the page and other tabs. */
export function useThemePref(): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState(getThemePref);
  useEffect(() => {
    const sync = () => { applyThemePref(); setPref(getThemePref()); };
    const onStorage = (e: StorageEvent) => { if (e.key === KEY) sync(); };
    document.addEventListener(EVENT, sync);
    window.addEventListener("storage", onStorage);
    return () => { document.removeEventListener(EVENT, sync); window.removeEventListener("storage", onStorage); };
  }, []);
  return [pref, setThemePref];
}

const describe = (p: ThemePref) => (p === "auto" ? "Auto: follows this device" : `${LABEL[p]} appearance`);

/** Three-way switch: Auto / Light / Dark. */
export function ThemeSwitch({ className, showLabels = false }: { className?: string; showLabels?: boolean }) {
  const [pref, setPref] = useThemePref();
  return (
    <div role="radiogroup" aria-label="Appearance" className={cx("theme-switch grid grid-cols-3 gap-1 rounded-xl border border-edge/10 bg-edge/[0.04] p-1", className)}>
      {ORDER.map((p) => {
        const Icon = ICON[p];
        const on = pref === p;
        return (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={on}
            title={describe(p)}
            data-theme-option={p}
            onClick={() => setPref(p)}
            className={cx(
              "flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold transition",
              on ? "bg-panel text-fg shadow-sm ring-1 ring-edge/10" : "text-mute hover:text-fg",
            )}
          >
            <Icon className="size-3.5" aria-hidden />
            {showLabels ? LABEL[p] : <span className="sr-only">{LABEL[p]}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** One round button that steps Auto → Light → Dark. For compact headers. */
export function ThemeButton({ className }: { className?: string }) {
  const [pref, setPref] = useThemePref();
  const next = ORDER[(ORDER.indexOf(pref) + 1) % ORDER.length];
  const Icon = ICON[pref];
  return (
    <button
      type="button"
      className={cx("theme-button grid size-9 shrink-0 cursor-pointer place-items-center rounded-full border border-edge/10 bg-edge/[0.05] text-fg/85 transition hover:bg-edge/10 hover:text-fg", className)}
      title={`${describe(pref)}. Switch to ${LABEL[next].toLowerCase()}.`}
      aria-label={`Appearance: ${LABEL[pref]}. Switch to ${LABEL[next]}.`}
      onClick={() => setPref(next)}
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );
}
