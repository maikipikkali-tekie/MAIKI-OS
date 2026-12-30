// My account: name and role, password, the authenticator app, sign out of every device, alerts by phone.
import type { ReactNode } from "react";
import { BellRing, KeyRound, Languages, ShieldCheck, SunMoon, Waves } from "lucide-react";
import { get } from "../../api/client";
import type { Me } from "../../api/types";
import { Button, Card, LoadError, Loading, PageHeader } from "../../components/ui";
import { useAsync } from "../../hooks";
import { usePortal } from "./context";
import { ThemeSwitch } from "../../components/theme";
import { PushButton } from "../../components/push";
import { AlertsForm, LangChoice, MfaSetup, MotionSwitch, SignInEmail, SignOutEverywhere } from "../../components/account";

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
          <SignInEmail me={me} onSaved={r.reload} />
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

function AlertsCard({ me, onSaved }: { me: Me; onSaved: () => void }) {
  return (
    <Card>
      <CardTitle icon={<BellRing className="size-4" />}>Job alerts</CardTitle>
      <div className="mb-5 border-b border-edge/[0.07] pb-5">
        <div className="mb-1 text-sm font-semibold">Phone alerts on this device</div>
        <PushButton />
      </div>
      <AlertsForm me={me} onSaved={onSaved} />
    </Card>
  );
}
