// Change your password (forced at first sign-in, or by choice). The server refuses common, reused and
// guessable passwords and says why.
import { useState, type FormEvent } from "react";
import { errText, isApiError, post, setToken } from "../api/client";
import { useToast } from "../components/toast";
import { NewPasswordFields, pairProblem, PasswordInput } from "../components/password";
import { Button, Label } from "../components/ui";
import { AuthCard, AuthLayout } from "./LoginScreen";
import { t } from "../i18n";

/** Forced after a temporary password, or opened from "My account". */
export function ChangePassword({ forced, onDone }: { forced: boolean; onDone: () => void }) {
  const toast = useToast();
  const [cur, setCur] = useState("");
  const [nw, setNw] = useState("");
  const [again, setAgain] = useState("");
  const [curMsg, setCurMsg] = useState(""); // shown beside the current password
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(""); setCurMsg("");
    const problem = pairProblem(nw, again);
    if (problem) return setMsg(problem);
    setBusy(true);
    try {
      const r = await post<{ token: string }>("/v1/auth/password", { current: cur, next: nw });
      setToken(r.token);
      toast(t("Password changed"));
      onDone();
    } catch (x) {
      if (isApiError(x) && x.code === "wrong_current_password")
        setCurMsg(forced ? t("That is not the temporary password you signed in with. Nothing was changed.") : t("That is not your current password. Nothing was changed."));
      else setMsg(errText(x));
    } finally { setBusy(false); }
  };

  return (
    <AuthLayout>
      <AuthCard>
        <form onSubmit={submit}>
          <h2 className="text-lg font-semibold">{forced ? t("Choose a new password") : t("Change password")}</h2>
          {forced && <p className="mt-1 text-sm text-mute">{t("You are using a temporary password. Choose your own to continue.")}</p>}
          <Label htmlFor="cur">{forced ? t("Temporary password (the one you just used)") : t("Current password")}</Label>
          <PasswordInput id="cur" name="cur" autoComplete="current-password" required aria-invalid={!!curMsg} aria-describedby={curMsg ? "cur-msg" : undefined} value={cur} onChange={(e) => { setCur(e.target.value); setCurMsg(""); }} />
          {curMsg && <div id="cur-msg" className="cur-err mt-1.5 text-[13px] text-red-soft" role="alert">{curMsg}</div>}
          <NewPasswordFields next={nw} again={again} onNext={setNw} onAgain={setAgain} />
          <div className="mt-5 flex gap-2">
            <Button type="submit" className="flex-1" disabled={busy}>{t("Save")}</Button>
            {!forced && <Button variant="ghost" onClick={onDone}>{t("Cancel")}</Button>}
          </div>
          {msg && <div className="err mt-3 text-[13px] text-red-soft" role="alert">{msg}</div>}
        </form>
      </AuthCard>
    </AuthLayout>
  );
}
