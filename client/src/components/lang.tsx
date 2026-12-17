// The English / Swahili switch. Staff: remembered on their account (follows them to any phone or computer).
// Guests: remembered on their own phone only.
import { Languages } from "lucide-react";
import { post } from "../api/client";
import { setLang, useLang, type Lang } from "../i18n";
import { cx } from "../lib/format";

export function LangButton({ account = true, className }: { account?: boolean; className?: string }) {
  const lang = useLang();
  const next: Lang = lang === "sw" ? "en" : "sw";
  const flip = () => {
    setLang(next);
    if (account) post("/v1/me/lang", { lang: next }).catch(() => { /* kept on this device even if offline */ });
  };
  return (
    <button type="button" onClick={flip} data-lang={lang} className={cx("lang-switch inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-mute hover:bg-edge/[0.06] hover:text-fg", className)}
      title={lang === "sw" ? "Switch to English" : "Badilisha kwa Kiswahili"} aria-label={lang === "sw" ? "Switch to English" : "Badilisha kwa Kiswahili"}>
      <Languages className="size-4" aria-hidden />{lang === "sw" ? "EN" : "SW"}
    </button>
  );
}
