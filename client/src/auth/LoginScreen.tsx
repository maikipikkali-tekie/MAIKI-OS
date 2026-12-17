// Staff sign-in, shared by the portal and the technician app:
// password -> (authenticator code | authenticator setup -> recovery codes) -> signed in.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { KeyRound, ShieldCheck, Smartphone } from "lucide-react";
import { errText, get, isApiError, post, setToken } from "../api/client";
import type { MfaConfirmResult, MfaEnrollment, SignInResult } from "../api/types";
import { useToast } from "../components/toast";
import { AsyncButton, Brand, Button, Input, KeyBox, Label, RecoveryCodes } from "../components/ui";
import { SurfaceWaves } from "../components/underwater";
import { ThemeButton } from "../components/theme";

type Step =
  | { k: "password" }
  | { k: "code"; challenge: string }
  | { k: "enrol"; setupToken: string; en: MfaEnrollment }
  | { k: "recovery"; result: MfaConfirmResult };

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SurfaceWaves height={110} />
      <ThemeButton className="fixed top-3 right-3 z-40" />
      <div className="login relative z-10 grid min-h-screen place-items-center px-4 pt-32 pb-10">
        <div className="rise w-full max-w-[420px]">
          <Brand className="mb-7 justify-center" />
          {children}
          <p className="mt-7 text-center text-[11px] tracking-[0.18em] text-mute/70 uppercase">Africa's Smart Living OS</p>
        </div>
      </div>
    </>
  );
}

/** The glass card used by every sign-in step. */
export function AuthCard({ children }: { children: ReactNode }) {
  return (
    <div className="glass-strong rounded-3xl border p-7 shadow-[0_30px_80px_-30px_rgb(0_0_0/0.8)]">
      {children}
    </div>
  );
}

export function LoginScreen({ onSignedIn }: { onSignedIn: (r: SignInResult) => void }) {
  const toast = useToast();
  const [step, setStep] = useState<Step>({ k: "password" });
  const [msg, setMsg] = useState("");

  const done = (r: SignInResult) => {
    setToken(r.token);
    onSignedIn(r);
  };
  const go = (s: Step) => { setMsg(""); setStep(s); };

  return (
    <AuthLayout>
      <AuthCard>
        {step.k === "password" && (
          <PasswordStep
            onError={setMsg}
            onResult={async (r) => {
              if (r.token) return done(r);
              if (r.mfaRequired && r.challenge) return go({ k: "code", challenge: r.challenge });
              if (r.mfaSetupRequired && r.setupToken) {
                try {
                  const en = await post<MfaEnrollment>("/v1/auth/mfa/enroll", { setupToken: r.setupToken });
                  go({ k: "enrol", setupToken: r.setupToken, en });
                } catch (x) { setMsg(errText(x)); }
              }
            }}
          />
        )}
        {step.k === "code" && (
          <CodeStep
            onSubmit={async (code) => {
              try {
                const r = await post<SignInResult>("/v1/auth/mfa/verify", { challenge: step.challenge, code });
                if (r.recoveryCodesLeft !== undefined) toast(`Recovery code used. ${r.recoveryCodesLeft} left.`);
                done(r);
              } catch (x) { setMsg(isApiError(x) && x.status === 401 ? "That code didn't work." : errText(x)); }
            }}
          />
        )}
        {step.k === "enrol" && (
          <EnrolStep
            en={step.en}
            onSubmit={async (code) => {
              try {
                const r = await post<MfaConfirmResult>("/v1/auth/mfa/confirm", { setupToken: step.setupToken, code });
                go({ k: "recovery", result: r });
              } catch (x) { setMsg(isApiError(x) && x.status === 401 ? "That code didn't match. Check the key and try again." : errText(x)); }
            }}
          />
        )}
        {step.k === "recovery" && (
          <div>
            <h2 className="mb-1 text-lg font-semibold">Save your recovery codes</h2>
            <p className="text-sm text-mute">Each code works once if you lose your phone. They are shown only now. Write them down or save them in a password manager.</p>
            <RecoveryCodes codes={step.result.recoveryCodes} />
            <Button className="w-full" onClick={() => done(step.result)}>I have saved them</Button>
          </div>
        )}
        {msg && <div className="err mt-3 text-[13px] text-red-soft" role="alert">{msg}</div>}
      </AuthCard>
    </AuthLayout>
  );
}

function PasswordStep({ onResult, onError }: { onResult: (r: SignInResult) => Promise<void> | void; onError: (m: string) => void }) {
  const [uid, setUid] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState<{ id: string; name: string; role: string }[]>([]);

  // Local demo mode only (server started with MAIKI_DEV_LOGIN=1): one-click sign-in per role.
  useEffect(() => {
    let alive = true;
    get<{ users: { id: string; name: string; role: string }[] }>("/v1/auth/dev-users").then((r) => { if (alive && r?.users) setDemo(r.users); }, () => {});
    return () => { alive = false; };
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    onError("");
    setBusy(true);
    try {
      await onResult(await post<SignInResult>("/v1/auth/login", { userId: uid.trim(), password: pw }));
    } catch (x) {
      onError(isApiError(x) && x.status === 401 ? "Wrong user ID or password." : errText(x));
    } finally { setBusy(false); }
  };

  return (
    <>
      <form onSubmit={submit}>
        <h2 className="text-lg font-semibold">Staff sign-in</h2>
        <p className="mt-0.5 text-sm text-mute">Use the user ID and password from your manager.</p>
        <Label htmlFor="uid">User ID</Label>
        <Input id="uid" name="uid" type="text" autoComplete="username" required value={uid} onChange={(e) => setUid(e.target.value)} />
        <Label htmlFor="pw">Password</Label>
        <Input id="pw" name="pw" type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} />
        <Button type="submit" className="mt-5 w-full" disabled={busy}>Continue</Button>
      </form>
      {demo.length > 0 && (
        <div className="demo mt-6 border-t border-edge/10 pt-5">
          <div className="banner mb-3 rounded-lg border border-amber/40 bg-amber/10 px-3.5 py-2 text-[13px] text-amber-soft">
            Demo mode: sign in with one click. Never run a real property like this.
          </div>
          <div className="demo-users flex flex-wrap gap-2">
            {demo.map((u) => (
              <AsyncButton
                key={u.id}
                variant="ghost"
                size="sm"
                data-uid={u.id}
                onClick={async () => {
                  try { await onResult(await post<SignInResult>("/v1/auth/login", { userId: u.id })); } catch (x) { onError(errText(x)); }
                }}
              >
                {u.name}
              </AsyncButton>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

function CodeStep({ onSubmit }: { onSubmit: (code: string) => Promise<void> }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await onSubmit(code.trim()); } finally { setBusy(false); } }}>
      <div className="mb-3 grid size-10 place-items-center rounded-full bg-teal/15 text-teal"><Smartphone className="size-5" /></div>
      <h2 className="text-lg font-semibold">Enter your authenticator code</h2>
      <p className="mt-1 text-sm text-mute">Open your authenticator app and type the 6-digit code for Maiki OS. Lost your phone? Use one of your recovery codes.</p>
      <Label htmlFor="code">Code</Label>
      <Input id="code" name="code" autoComplete="one-time-code" inputMode="text" required autoFocus value={code} onChange={(e) => setCode(e.target.value)} className="font-mono tracking-widest" />
      <Button type="submit" className="mt-5 w-full" disabled={busy}>Sign in</Button>
    </form>
  );
}

function EnrolStep({ en, onSubmit }: { en: MfaEnrollment; onSubmit: (code: string) => Promise<void> }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await onSubmit(code.trim()); } finally { setBusy(false); } }}>
      <div className="mb-3 grid size-10 place-items-center rounded-full bg-gold/15 text-gold"><ShieldCheck className="size-5" /></div>
      <h2 className="text-lg font-semibold">Set up your authenticator</h2>
      <p className="mt-1 text-sm text-mute">
        Managers, engineers and admins sign in with a second step. In your authenticator app (Google Authenticator, Authy, Microsoft Authenticator…) add an account using this key:
      </p>
      <KeyBox className="my-3">{groupKey(en.secret)}</KeyBox>
      <p className="text-sm"><a href={en.otpauthUri} className="inline-flex items-center gap-1.5"><KeyRound className="size-3.5" />Open in authenticator app on this phone</a></p>
      <Label htmlFor="code">Then enter the 6-digit code it shows</Label>
      <Input id="code" name="code" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} className="font-mono tracking-widest" />
      <Button type="submit" className="mt-5 w-full" disabled={busy}>Turn on</Button>
    </form>
  );
}

export const groupKey = (secret: string) => (secret.match(/.{1,4}/g) || []).join(" ");
