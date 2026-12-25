// Password fields used by every sign-in screen: a Show / Hide button, and a "type it twice" pair for choosing a new one,
// so a slip of the finger is never saved without the person seeing it.
import { useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Input, Label } from "./ui";
import { t } from "../i18n";

export function PasswordInput({ className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <div className="relative">
      {/* no auto-capitals or spell-check: phones would change or send off what is typed while it is shown */}
      <Input {...rest} type={shown ? "text" : "password"} autoCapitalize="none" autoCorrect="off" spellCheck={false} className={`pr-12 ${className || ""}`} />
      <button type="button" onClick={() => setShown((s) => !s)} aria-label={shown ? t("Hide password") : t("Show password")} aria-pressed={shown}
        className="pw-toggle absolute inset-y-0 right-0 grid w-11 cursor-pointer place-items-center rounded-r-xl text-mute hover:text-fg">
        <Icon className="size-4" aria-hidden />
      </button>
    </div>
  );
}

/** What the server insists on (lib/passwords.js), said before the person has to guess. */
const PASSWORD_HINT = "At least 10 characters. A few unrelated words work well. Avoid your name, your user ID and common passwords.";

/** Why the pair cannot be saved yet, or null when it is ready to send. */
export const pairProblem = (next: string, again: string) =>
  next.length < 10 ? t("Your new password needs at least 10 characters.") : next !== again ? t("The two new passwords are not the same. Use the eye button to check them.") : null;

export function NewPasswordFields({ next, again, onNext, onAgain }: { next: string; again: string; onNext: (v: string) => void; onAgain: (v: string) => void }) {
  const differs = again.length > 0 && again.length >= next.length && next !== again;
  return (
    <>
      <Label htmlFor="nw">{t("New password")}</Label>
      <PasswordInput id="nw" name="nw" autoComplete="new-password" required aria-describedby="nw-hint" value={next} onChange={(e) => onNext(e.target.value)} />
      <p id="nw-hint" className="mt-1.5 text-xs text-mute">{t(PASSWORD_HINT)}</p>
      <Label htmlFor="again">{t("New password again")}</Label>
      <PasswordInput id="again" name="again" autoComplete="new-password" required aria-invalid={differs} value={again} onChange={(e) => onAgain(e.target.value)} />
      {differs && <p className="pw-differs mt-1.5 text-xs text-amber" role="status">{t("Not the same as the one above yet.")}</p>}
    </>
  );
}
