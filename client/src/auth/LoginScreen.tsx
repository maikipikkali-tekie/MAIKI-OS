// Staff sign-in, shared by the portal and the technician app:
// password -> (authenticator code, or for a lost phone a recovery code or an emailed code | authenticator setup ->
// recovery codes) -> signed in.
// Forgotten password: authenticator code + a recovery code -> new password -> sign in as usual.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, KeyRound, LifeBuoy, Mail, ShieldCheck, Smartphone } from "lucide-react";
import { errText, get, isApiError, post, setToken } from "../api/client";
import type { EmailCodeSent, MfaConfirmResult, MfaEnrollment, SignInResult } from "../api/types";
import { useToast } from "../components/toast";
import { AsyncButton, Brand, Button, Input, KeyBox, Label, RecoveryCodes } from "../components/ui";
import { NewPasswordFields, pairProblem, PasswordInput } from "../components/password";
import { QrCode } from "../components/qr";
import { SurfaceWaves } from "../components/underwater";
import { ThemeButton } from "../components/theme";

type Step =
  | { k: "password"; notice?: string; uid?: string }
  | { k: "forgot"; uid: string }
  | { k: "code"; challenge: string; emailCode?: boolean }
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
  const back = () => go({ k: "password" });
  /** A wrong code stays on the step; a step that has run out goes back to the start and says so. */
  const stepFailed = (x: unknown, wrongCode: string) => {
    if (isApiError(x) && x.code === "signin_expired") { go({ k: "password" }); setMsg("That took too long, so this sign-in step has expired. Please sign in again."); }
    else setMsg(isApiError(x) && x.code === "invalid_credentials" ? wrongCode : errText(x));
  };

  return (
    <AuthLayout>
      <AuthCard>
        {step.k === "password" && (
          <PasswordStep
            uid0={step.uid || ""}
            notice={step.notice}
            onForgot={(uid) => go({ k: "forgot", uid })}
            onError={setMsg}
            onResult={async (r) => {
              if (r.token) return done(r);
              if (r.mfaRequired && r.challenge) return go({ k: "code", challenge: r.challenge, emailCode: r.emailCode });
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
            onEmail={step.emailCode ? async () => {
              setMsg("");
              try { return await post<EmailCodeSent>("/v1/auth/mfa/email", { challenge: step.challenge }); }
              catch (x) { stepFailed(x, errText(x)); return null; }
            } : undefined}
            onSubmit={async (code) => {
              try {
                const r = await post<SignInResult>("/v1/auth/mfa/verify", { challenge: step.challenge, code });
                if (r.recoveryCodesLeft !== undefined) toast(`Recovery code used. ${r.recoveryCodesLeft} left.`);
                if (/^\d{8}$/.test(code)) toast("Signed in with an emailed code. Ask your admin to reset your authenticator, then set it up on your new phone.");
                done(r);
              } catch (x) { stepFailed(x, "That code didn't work. Each code works once, so wait for the next one and try again."); }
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
              } catch (x) { stepFailed(x, "That code didn't match. Check the key and try again."); }
            }}
          />
        )}
        {step.k === "forgot" && (
          <ForgotStep
            uid0={step.uid}
            onError={setMsg}
            onDone={(uid, left) => go({ k: "password", uid, notice: `Password changed. Sign in with it now. Your authenticator will ask for a code: wait for a new one, because the last one is used up. Recovery codes left: ${left}.` })}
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
        {(step.k === "code" || step.k === "enrol" || step.k === "forgot") && (
          <button type="button" onClick={back} className="back-signin mt-5 inline-flex cursor-pointer items-center gap-1.5 text-sm text-mute hover:text-fg"><ArrowLeft className="size-3.5" aria-hidden />Back to sign-in</button>
        )}
      </AuthCard>
    </AuthLayout>
  );
}

function PasswordStep({ uid0, notice, onForgot, onResult, onError }: {
  uid0: string; notice?: string; onForgot: (uid: string) => void; onResult: (r: SignInResult) => Promise<void> | void; onError: (m: string) => void;
}) {
  const [uid, setUid] = useState(uid0);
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
      onError(isApiError(x) && x.code === "invalid_credentials" ? "Wrong user ID or password." : errText(x));
    } finally { setBusy(false); }
  };

  return (
    <>
      <form onSubmit={submit}>
        <h2 className="text-lg font-semibold">Staff sign-in</h2>
        {notice
          ? <p className="signin-notice mt-2 rounded-lg border border-green/30 bg-green/10 px-3.5 py-2.5 text-[13px]" role="status">{notice}</p>
          : <p className="mt-0.5 text-sm text-mute">Use the user ID and password from your manager.</p>}
        <Label htmlFor="uid">User ID</Label>
        <Input id="uid" name="uid" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={uid} onChange={(e) => setUid(e.target.value)} />
        <Label htmlFor="pw">Password</Label>
        <PasswordInput id="pw" name="pw" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} />
        <Button type="submit" className="mt-5 w-full" disabled={busy}>Continue</Button>
        <button type="button" onClick={() => onForgot(uid.trim())} className="forgot mt-4 block w-full cursor-pointer text-center text-sm text-aqua hover:underline">Forgot password?</button>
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

function CodeStep({ onSubmit, onEmail }: { onSubmit: (code: string) => Promise<void>; onEmail?: () => Promise<EmailCodeSent | null> }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<EmailCodeSent | null>(null);
  return (
    <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await onSubmit(code.replace(/\s/g, "")); } finally { setBusy(false); } }}>
      <div className="mb-3 grid size-10 place-items-center rounded-full bg-teal/15 text-teal">{sent ? <Mail className="size-5" /> : <Smartphone className="size-5" />}</div>
      {sent ? (
        <>
          <h2 className="text-lg font-semibold">Enter the code we emailed</h2>
          <p className="email-sent mt-1 text-sm text-mute" role="status">We sent an 8-digit code to {sent.to}. It works once, for {Math.round(sent.expiresInSec / 60)} minutes. Not there? Check your spam folder.</p>
        </>
      ) : (
        <>
          <h2 className="text-lg font-semibold">Enter your authenticator code</h2>
          <p className="mt-1 text-sm text-mute">Open your authenticator app and type the 6-digit code for Maiki OS. Lost your phone? Use one of your recovery codes{onEmail ? ", or get a code by email" : ""}.</p>
        </>
      )}
      <Label htmlFor="code">Code</Label>
      <Input id="code" name="code" autoComplete="one-time-code" inputMode="text" required autoFocus value={code} onChange={(e) => setCode(e.target.value)} className="font-mono tracking-widest" />
      <Button type="submit" className="mt-5 w-full" disabled={busy}>Sign in</Button>
      {onEmail && (
        <AsyncButton type="button" variant="ghost" size="sm" className="email-code mt-3 w-full" onClick={async () => { const r = await onEmail(); if (r) { setSent(r); setCode(""); } }}>
          {sent ? "Send another code" : "Lost your phone? Email me a code"}
        </AsyncButton>
      )}
    </form>
  );
}

/** Forgotten password: two separate proofs (the phone and a saved recovery code), then a new password. */
function ForgotStep({ uid0, onDone, onError }: { uid0: string; onDone: (uid: string, recoveryCodesLeft: number) => void; onError: (m: string) => void }) {
  const [uid, setUid] = useState(uid0);
  const [code, setCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [nw, setNw] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    onError("");
    const problem = pairProblem(nw, again);
    if (problem) return onError(problem);
    setBusy(true);
    try {
      const r = await post<{ recoveryCodesLeft: number }>("/v1/auth/recover", { userId: uid.trim(), code: code.trim(), recoveryCode: recoveryCode.trim(), next: nw });
      onDone(uid.trim(), r.recoveryCodesLeft);
    } catch (x) {
      onError(isApiError(x) && x.code === "invalid_recovery" ? "Those details didn't match. Check your user ID and recovery code, and use a new code from your authenticator." : errText(x));
    } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="forgot-form">
      <div className="mb-3 grid size-10 place-items-center rounded-full bg-aqua/15 text-aqua"><LifeBuoy className="size-5" aria-hidden /></div>
      <h2 className="text-lg font-semibold">Forgot your password?</h2>
      <p className="mt-1 text-sm text-mute">Prove it's you with your authenticator app and one of the recovery codes you saved. No authenticator or recovery codes? Ask your admin for a temporary password.</p>
      <Label htmlFor="fuid">User ID</Label>
      <Input id="fuid" name="fuid" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={uid} onChange={(e) => setUid(e.target.value)} />
      <div className="grid gap-x-3 xs:grid-cols-2">
        <div>
          <Label htmlFor="fcode">Authenticator code</Label>
          <Input id="fcode" name="fcode" autoComplete="one-time-code" inputMode="numeric" placeholder="6 digits" required value={code} onChange={(e) => setCode(e.target.value)} className="font-mono tracking-widest" />
        </div>
        <div>
          <Label htmlFor="frc">Recovery code</Label>
          <Input id="frc" name="frc" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="xxxxx-xxxxx" required value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value)} className="font-mono" />
        </div>
      </div>
      <NewPasswordFields next={nw} again={again} onNext={setNw} onAgain={setAgain} />
      <Button type="submit" className="mt-5 w-full" disabled={busy}>Set new password</Button>
    </form>
  );
}

/** The key as a QR code to scan, a link for this phone, and the letters to type if neither works. */
export function AuthenticatorKey({ en }: { en: MfaEnrollment }) {
  return (
    <>
      <QrCode text={en.otpauthUri} label="QR code to scan with your authenticator app" className="auth-qr mx-auto my-4 w-52 rounded-xl" />
      <p className="text-sm"><a href={en.otpauthUri} className="inline-flex items-center gap-1.5"><KeyRound className="size-3.5" aria-hidden />Open in authenticator app on this phone</a></p>
      <p className="mt-3 text-[13px] text-mute">Can't scan it? Type this key instead (time-based):</p>
      <KeyBox className="mt-1.5 mb-3">{groupKey(en.secret)}</KeyBox>
    </>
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
        Managers, engineers and admins sign in with a second step. In your authenticator app (Google Authenticator, Authy, Microsoft Authenticator…) add an account and scan this:
      </p>
      <AuthenticatorKey en={en} />
      <Label htmlFor="code">Then enter the 6-digit code it shows</Label>
      <Input id="code" name="code" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} className="font-mono tracking-widest" />
      <Button type="submit" className="mt-5 w-full" disabled={busy}>Turn on</Button>
    </form>
  );
}

const groupKey = (secret: string) => (secret.match(/.{1,4}/g) || []).join(" ");
