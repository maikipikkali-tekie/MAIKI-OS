// "Allow phone alerts": one button that shows where this device stands and turns alerts on or off.
import { useEffect, useState } from "react";
import { BellOff, BellRing } from "lucide-react";
import { errText } from "../api/client";
import { t } from "../i18n";
import { cx } from "../lib/format";
import { disablePush, enablePush, pushState, type PushState } from "../lib/push";
import { useToast } from "./toast";
import { AsyncButton } from "./ui";

export function PushButton({ className, compact = false, onState }: { className?: string; compact?: boolean; onState?: (s: PushState) => void }) {
  const toast = useToast();
  const [state, setRaw] = useState<PushState | null>(null);
  const setState = (s: PushState) => { setRaw(s); onState?.(s); };
  useEffect(() => { let live = true; pushState().then((s) => live && setState(s)).catch(() => live && setState("unsupported")); return () => { live = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (state === null) return null;

  const note =
    state === "unsupported" ? t("This browser cannot show phone alerts. On iPhone, add Maiki to the Home Screen first.")
    : state === "blocked" ? t("Alerts are blocked for this site. Allow notifications in the browser's site settings, then try again.")
    : state === "on" ? t("This device gets an alert for new jobs and messages, even when Maiki is closed.")
    : t("Get an alert on this device for new jobs and messages, even when Maiki is closed.");

  const flip = async () => {
    try {
      const next = state === "on" ? await disablePush() : await enablePush();
      setState(next);
      if (next === "on") toast(t("Phone alerts are on"));
      else if (state === "on") toast(t("Phone alerts are off"));
      else if (next === "blocked") toast(t("Alerts were not allowed"), true);
    } catch (e) { toast(errText(e), true); }
  };

  return (
    <div className={cx("push-alerts", className)} data-push={state}>
      {!compact && <p className="mb-2.5 text-sm text-mute">{note}</p>}
      {state !== "unsupported" && state !== "blocked" && (
        <AsyncButton size="sm" variant={state === "on" ? "ghost" : "primary"} className="push-toggle" onClick={flip}>
          {state === "on" ? <><BellOff className="size-4" />{t("Turn off phone alerts")}</> : <><BellRing className="size-4" />{t("Allow phone alerts")}</>}
        </AsyncButton>
      )}
      {compact && (state === "unsupported" || state === "blocked") && <p className="text-xs text-mute">{note}</p>}
    </div>
  );
}
