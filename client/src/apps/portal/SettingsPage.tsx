import { useState, type ReactNode } from "react";
import { BellRing, KeyRound, Languages, LogOut, ShieldCheck, SunMoon, Waves } from "lucide-react";
import { errText, get, post, setToken } from "../../api/client";
import type { MfaConfirmResult, MfaEnrollment, Me, NotifyChannel } from "../../api/types";
import { groupKey } from "../../auth/LoginScreen";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Input, KeyBox, Label, LoadError, Loading, PageHeader, RecoveryCodes, Select } from "../../components/ui";
import { useAsync } from "../../hooks";
import { usePortal } from "./context";
import { isMotionOff, setMotionOff } from "../../components/underwater";
import { ThemeSwitch } from "../../components/theme";
import { setLang, useLang, type Lang } from "../../i18n";
import { cx } from "../../lib/format";
import { PushButton } from "../../components/push";

function LangChoice() {
  const lang = useLang();
  const pick = (next: Lang) => { if (next === lang) return; setLang(next); post("/v1/me/lang", { lang: next }).catch(() => { /* kept on this device */ }); };
  return (
    <div className="lang-choice inline-flex gap-1 rounded-full border border-edge/10 bg-abyss/40 p-1" role="group" aria-label="Language">
      {([["en", "English"], ["sw", "Kiswahili"]] as const).map(([k, label]) => (
        <button key={k} type="button" data-lang={k} aria-pressed={lang === k} onClick={() => pick(k)}
          className={cx("cursor-pointer rounded-full px-3.5 py-1.5 text-sm", lang === k ? "bg-gold font-semibold text-ink" : "text-fg")}>{label}</button>
      ))}
    </div>
  );
}

export function SettingsPage() {
  const { setMe, openChangePassword } = usePortal();
  const r = useAsync(async () => { const me = await get<Me>("/v1/me"); setMe(me); return me; }, []);
  if (!r.data) return r.error != null ? <LoadError error={r.error} /> : <Loading />;
  const me = r.data;
  return (
    <>
      <PageHeader eyebrow="Account" title="My account" sub={`${me.name} · ${me.role}`} />
      <div className="grid gap-4 lg:grid-cols-3">
        <AlertsCard me={me} onSaved={r.reload} />
        <Card>
          <CardTitle icon={<ShieldCheck className="size-4" />}>Two-step sign-in</CardTitle>
          <MfaSetup me={me} />
        </Card>
        <Card>
          <CardTitle icon={<KeyRound className="size-4" />}>Password</CardTitle>
          <p className="mb-3 text-sm text-mute">Use at least 10 characters.</p>
          <Button variant="ghost" size="sm" onClick={openChangePassword}>Change password</Button>
          <SignOutEverywhere />
          <div className="mt-6 border-t border-edge/[0.07] pt-5">
            <CardTitle icon={<SunMoon className="size-4" />}>Appearance</CardTitle>
            <p className="mb-2.5 text-sm text-mute">Auto follows this device's light or dark setting.</p>
            <ThemeSwitch showLabels />
          </div>
          <div className="mt-6 border-t border-edge/[0.07] pt-5">
            <CardTitle icon={<Waves className="size-4" />}>Motion</CardTitle>
            <MotionSwitch />
          </div>
          <div className="language mt-6 border-t border-edge/[0.07] pt-5">
            <CardTitle icon={<Languages className="size-4" />}>Language</CardTitle>
            <p className="mb-2.5 text-sm text-mute">Kiswahili covers the Cleaning page, the technician app and the guest page. It follows your account to any device.</p>
            <LangChoice />
          </div>
        </Card>
      </div>
    </>
  );
}

function CardTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <h2 className="mb-2 flex items-center gap-2 text-base font-semibold"><span className="text-gold">{icon}</span>{children}</h2>;
}

/** Ends every session of this account: lost phone, used a shared computer, or just to be safe. */
function SignOutEverywhere() {
  const toast = useToast();
  return (
    <div className="mt-4">
      <p className="mb-2 text-sm text-mute">Signed in somewhere you shouldn't still be? End every sign-in, this one included.</p>
      <AsyncButton
        id="signout-all"
        variant="ghost"
        size="sm"
        onClick={async () => {
          if (!confirm("Sign out on every device, including this one?")) return;
          try {
            await post("/v1/auth/signout-all");
            setToken(null); location.hash = ""; location.reload();
          } catch (x) { toast(errText(x), true); }
        }}
      >
        <LogOut className="size-4" />Sign out all my devices
      </AsyncButton>
    </div>
  );
}

function AlertsCard({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const toast = useToast();
  const [phone, setPhone] = useState("");
  const [channel, setChannel] = useState<NotifyChannel>(me.notifyChannel);
  return (
    <Card>
      <CardTitle icon={<BellRing className="size-4" />}>Job alerts</CardTitle>
      <div className="mb-5 border-b border-edge/[0.07] pb-5">
        <div className="mb-1 text-sm font-semibold">Phone alerts on this device</div>
        <PushButton />
      </div>
      <p className="text-sm text-mute">We text or WhatsApp you when a ticket is assigned to you or is about to miss its deadline.</p>
      <Label htmlFor="s-phone">Phone number</Label>
      <Input id="s-phone" placeholder={me.phone || "0712 345 678"} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      <Label htmlFor="s-ch">How should we alert you?</Label>
      <Select id="s-ch" value={channel} onChange={(e) => setChannel(e.target.value as NotifyChannel)}>
        <option value="sms">SMS</option>
        <option value="whatsapp">WhatsApp</option>
        <option value="none">No alerts</option>
      </Select>
      <AsyncButton
        size="sm"
        className="mt-3"
        onClick={async () => {
          try {
            const b: Record<string, string> = { channel };
            if (phone.trim()) b.phone = phone.trim();
            await post("/v1/me/notifications", b);
            toast("Saved");
            setPhone("");
            onSaved();
          } catch (x) { toast(errText(x), true); }
        }}
      >
        Save
      </AsyncButton>
    </Card>
  );
}

/** Turn on an authenticator from "My account" (outside the sign-in flow). */
function MfaSetup({ me }: { me: Me }) {
  const toast = useToast();
  const [en, setEn] = useState<MfaEnrollment | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);

  if (codes) {
    return (
      <>
        <p className="text-sm"><b className="text-green">Turned on.</b> Save these recovery codes now:</p>
        <RecoveryCodes codes={codes} />
      </>
    );
  }
  if (me.mfaEnrolled) {
    return <p className="text-sm"><b className="text-green">On.</b> Your account asks for an authenticator code at sign-in. Lost your phone? Ask an admin to reset it.</p>;
  }
  if (en) {
    return (
      <>
        <p className="text-sm text-mute">Add this key in your authenticator app:</p>
        <KeyBox className="my-2">{groupKey(en.secret)}</KeyBox>
        <p className="text-sm"><a href={en.otpauthUri}>Open in authenticator app</a></p>
        <Input className="mt-2" placeholder="6-digit code" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} />
        <AsyncButton
          size="sm"
          className="mt-2.5"
          onClick={async () => {
            try { setCodes((await post<MfaConfirmResult>("/v1/auth/mfa/confirm", { code: code.trim() })).recoveryCodes); }
            catch (x) { toast(errText(x), true); }
          }}
        >
          Confirm
        </AsyncButton>
      </>
    );
  }
  return (
    <>
      <p className="mb-3 text-sm"><b className="text-amber">Off. </b>{me.mfaRequiredForRole ? "Your role requires it." : "Recommended."}</p>
      <AsyncButton
        size="sm"
        onClick={async () => {
          try { setEn(await post<MfaEnrollment>("/v1/auth/mfa/enroll")); } catch (x) { toast(errText(x), true); }
        }}
      >
        Set up authenticator
      </AsyncButton>
    </>
  );
}

/** Still water: stops the waves, light and bubbles on this browser (the OS "reduce motion" setting also does). */
function MotionSwitch() {
  const [off, setOff] = useState(isMotionOff);
  return (
    <label htmlFor="motion" className="flex cursor-pointer items-start justify-between gap-4">
      <span className="text-sm text-mute">Reduce motion: keep the water still on this browser.</span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input
          id="motion"
          type="checkbox"
          role="switch"
          className="peer sr-only"
          checked={off}
          onChange={(e) => { setMotionOff(e.target.checked); setOff(e.target.checked); }}
        />
        <span className="h-6 w-11 rounded-full border border-edge/15 bg-edge/[0.06] transition peer-checked:border-aqua/60 peer-checked:bg-aqua/30 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-aqua" />
        <span className="absolute top-1 left-1 size-4 rounded-full bg-fg/80 transition peer-checked:translate-x-5 peer-checked:bg-aqua" />
      </span>
    </label>
  );
}
