// "Confirm it's you" dialog. The server asks for it (428 step_up_required) before the most dangerous
// admin actions when the password has not been checked in the last few minutes. Mounted once in the
// portal; the API client calls it and retries the action when it resolves true.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ShieldCheck } from "lucide-react";
import { ApiError, errText, post, setStepUpHandler, setToken } from "../api/client";
import { PasswordInput } from "./password";
import { Button, Input, Label } from "./ui";

export function StepUpDialog() {
  const [open, setOpen] = useState(false);
  const [needCode, setNeedCode] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unusual, setUnusual] = useState(false); // asked because the threat detectors flagged a sign-in on this account
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  useEffect(() => {
    setStepUpHandler((reason) => new Promise<boolean>((resolve) => {
      resolver.current?.(false); // only one prompt at a time
      resolver.current = resolve;
      setUnusual(/unusual sign-in/i.test(reason || ""));
      setPassword(""); setCode(""); setError(null); setNeedCode(false); setOpen(true);
    }));
    return () => setStepUpHandler(null);
  }, []);

  const finish = (ok: boolean) => {
    setOpen(false); setPassword(""); setCode("");
    const r = resolver.current; resolver.current = null; r?.(ok);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await post<{ token: string }>("/v1/auth/step-up", needCode ? { password, code } : { password });
      setToken(r.token);
      finish(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === "code_required") { setNeedCode(true); setError(null); }
      else setError(errText(err));
    } finally { setBusy(false); }
  }

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/60 px-4 pt-[14vh] backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-labelledby="stepup-title" id="stepup">
      <form onSubmit={submit} className="glass-strong glass-blur w-full max-w-sm rounded-2xl border p-6">
        <div className="mb-3 flex items-center gap-2">
          <ShieldCheck className="size-5 text-aqua" aria-hidden />
          <b id="stepup-title">Confirm it's you</b>
        </div>
        <p className="stepup-why mb-4 text-[13px] text-mute">{unusual ? "We noticed an unusual sign-in on your account, so changes need proof it's you. " : "This is a sensitive change. "}Enter your password{needCode ? " and the code from your authenticator app" : ""} to continue.</p>
        <Label htmlFor="stepup-pw">Password</Label>
        <PasswordInput id="stepup-pw" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} required />
        {needCode && (
          <div className="mt-3">
            <Label htmlFor="stepup-code">Authenticator code</Label>
            <Input id="stepup-code" inputMode="numeric" autoComplete="one-time-code" maxLength={8} autoFocus value={code} onChange={(e) => setCode(e.target.value)} required />
          </div>
        )}
        {error && <p className="stepup-error mt-3 text-[13px] text-red-soft" role="alert">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => finish(false)} disabled={busy}>Cancel</Button>
          <Button type="submit" id="stepup-go" disabled={busy || !password}>Confirm</Button>
        </div>
      </form>
    </div>
  );
}
