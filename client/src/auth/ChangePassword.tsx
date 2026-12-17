import { useState, type FormEvent } from "react";
import { errText, post, setToken } from "../api/client";
import { useToast } from "../components/toast";
import { Button, Input, Label } from "../components/ui";
import { AuthCard, AuthLayout } from "./LoginScreen";

/** Forced after a temporary password, or opened from "My account". */
export function ChangePassword({ forced, onDone }: { forced: boolean; onDone: () => void }) {
  const toast = useToast();
  const [cur, setCur] = useState("");
  const [nw, setNw] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMsg("");
    setBusy(true);
    try {
      const r = await post<{ token: string }>("/v1/auth/password", { current: cur, next: nw });
      setToken(r.token);
      toast("Password changed");
      onDone();
    } catch (x) { setMsg(errText(x)); } finally { setBusy(false); }
  };

  return (
    <AuthLayout>
      <AuthCard>
        <form onSubmit={submit}>
          <h2 className="text-lg font-semibold">{forced ? "Choose a new password" : "Change password"}</h2>
          {forced && <p className="mt-1 text-sm text-mute">You are using a temporary password. Choose your own to continue.</p>}
          <Label htmlFor="cur">Current password</Label>
          <Input id="cur" name="cur" type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} />
          <Label htmlFor="nw">New password (at least 10 characters)</Label>
          <Input id="nw" name="nw" type="password" autoComplete="new-password" required value={nw} onChange={(e) => setNw(e.target.value)} />
          <div className="mt-5 flex gap-2">
            <Button type="submit" className="flex-1" disabled={busy}>Save</Button>
            {!forced && <Button variant="ghost" onClick={onDone}>Cancel</Button>}
          </div>
          {msg && <div className="err mt-3 text-[13px] text-red-soft" role="alert">{msg}</div>}
        </form>
      </AuthCard>
    </AuthLayout>
  );
}
