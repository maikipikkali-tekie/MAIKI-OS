// Phase 36: Admin → Maiki POS link. One link per property: Maiki POS reads rooms, stays, cleaning and staff from here and
// keeps all the money; guests order from the POS menu. The secret is shown once, to be typed into Maiki POS → Connections.
import { useState } from "react";
import { Copy, Link2, Plug, Power } from "lucide-react";
import { errText, get, post } from "../../api/client";
import { useToast } from "../../components/toast";
import { AsyncButton, Card, Input, Label, LoadError, Loading } from "../../components/ui";
import { useAsync } from "../../hooks";
import { cx, eat } from "../../lib/format";
import { usePortal } from "./context";

interface PosLink { configured: boolean; keyId?: string; posUrl?: string; enabled?: boolean; guestOrdering?: boolean; lastOkAt?: string | null; lastError?: string | null }

export function PosLinkPanel() {
  const { pid, propertyName } = usePortal();
  const toast = useToast();
  const r = useAsync(() => get<{ link: PosLink }>(`/v1/properties/${pid}/pos-link`), [pid]);
  const [url, setUrl] = useState<string | null>(null);
  const [ordering, setOrdering] = useState<boolean | null>(null);
  const [shown, setShown] = useState<{ secret: string; propertyId: string; keyId: string } | null>(null);
  if (!r.data) return r.error != null ? <LoadError error={r.error} /> : <Loading />;
  const l = r.data.link;
  const v = { url: url ?? l.posUrl ?? "", ordering: ordering ?? l.guestOrdering ?? true };

  const save = async (newSecret = false) => {
    try {
      const out = await post<{ link: PosLink; secret?: string; propertyId?: string }>(`/v1/properties/${pid}/pos-link`, { posUrl: v.url.trim(), guestOrdering: v.ordering, newSecret });
      if (out.secret) setShown({ secret: out.secret, propertyId: out.propertyId || pid, keyId: out.link.keyId || "" });
      toast(out.secret ? "Link saved. Copy the secret into Maiki POS now." : "Saved");
      setUrl(null); setOrdering(null); r.reload();
    } catch (x) { toast(errText(x), true); }
  };
  // on or off in one step (admins only, after confirming it's you); Save keeps whatever this is
  const flip = async (on: boolean) => {
    if (!on && !confirm("Switch the Maiki POS link off? Check-out stops asking Maiki POS what the guest owes, and guests cannot order food from their room.")) return;
    try { await post(`/v1/properties/${pid}/pos-link/switch`, { enabled: on }); toast(on ? "Maiki POS link switched on" : "Maiki POS link switched off"); r.reload(); }
    catch (x) { toast(errText(x), true); }
  };
  const copy = (text: string) => navigator.clipboard?.writeText(text).then(() => toast("Copied"), () => toast("Select it and copy", true));

  return (
    <Card className="mb-4" data-testid="pos-link">
      <div className="mb-1 flex items-center gap-2 font-semibold"><Link2 className="size-4" />Maiki POS link</div>
      <p className="mb-3 text-sm text-mute">Maiki POS takes the rooms and guests of {propertyName || "this property"} from here and keeps all the money: room bills, payments, the kitchen and bar. Guests can order from the POS menu on their room page.</p>
      {l.configured && (
        <div className={cx("pos-link-state mb-3 flex flex-wrap items-center gap-3 rounded-xl border p-3 text-sm", l.enabled ? "border-teal/40 bg-teal/5" : "border-amber/50 bg-amber/10")} data-on={l.enabled ? "1" : "0"}>
          <div className="min-w-0 flex-1">
            <b>{l.enabled ? "The link is on." : "The link is off."}</b>{" "}
            {l.enabled ? "Check-out asks Maiki POS what the guest owes first, and guests can order from their room."
              : "Check-out goes ahead without Maiki POS, guests cannot order, and Maiki POS cannot read this property."}
          </div>
          <AsyncButton size="sm" variant={l.enabled ? "ghost" : undefined} className="pos-link-switch" onClick={() => flip(!l.enabled)}><Power className="size-4" />{l.enabled ? "Switch the link off" : "Switch the link on"}</AsyncButton>
        </div>
      )}
      {l.configured && (
        <div className="mb-3 grid gap-1 text-sm sm:grid-cols-2">
          <div>Link ID: <b className="font-mono">{l.keyId}</b></div>
          <div>Property ID: <b className="font-mono">{pid}</b></div>
          <div>Last answer: {l.lastOkAt ? eat(l.lastOkAt) : "not yet"}</div>
          {l.lastError && <div className="text-red-soft">Problem: {l.lastError}</div>}
        </div>
      )}
      {shown && (
        <div className="mb-3 rounded-xl border border-gold/50 bg-gold/10 p-3 text-sm" data-testid="pos-secret">
          <p className="mb-2 font-semibold">In Maiki POS → Settings → Connections → Maiki OS, enter these. The secret is shown only now.</p>
          {([["Maiki OS address", location.origin], ["Link ID", shown.keyId], ["Property ID", shown.propertyId], ["Secret", shown.secret]] as const).map(([k, val]) => (
            <div key={k} className="flex items-center gap-2 py-0.5"><span className="w-32 shrink-0 text-mute">{k}</span><code className="min-w-0 flex-1 break-all">{val}</code>
              <button type="button" aria-label={"Copy " + k} className="cursor-pointer" onClick={() => copy(val)}><Copy className="size-4" /></button></div>
          ))}
        </div>
      )}
      <Label htmlFor="pos-url">Maiki POS address</Label>
      <Input id="pos-url" placeholder="https://192.168.100.8:5280" value={v.url} onChange={(e) => setUrl(e.target.value)} />
      <div className="mt-3 flex flex-wrap gap-4 text-sm">
        <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={v.ordering} onChange={(e) => setOrdering(e.target.checked)} />Guests can order from their room</label>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <AsyncButton size="sm" onClick={() => save(false)}>{l.configured ? "Save" : "Make the link"}</AsyncButton>
        {l.configured && <AsyncButton size="sm" variant="ghost" onClick={async () => {
          try { const t = await post<{ hotel: string; rooms: number }>(`/v1/properties/${pid}/pos-link/test`); toast(`Maiki POS answered: ${t.hotel}`); r.reload(); }
          catch (x) { toast(errText(x), true); r.reload(); }
        }}><Plug className="size-4" />Test the link</AsyncButton>}
        {l.configured && <AsyncButton size="sm" variant="ghost" className={cx("text-amber")} onClick={async () => {
          if (!confirm("Make a new secret? Maiki POS stops reaching this property until the new secret is entered there.")) return;
          await save(true);
        }}>New secret</AsyncButton>}
      </div>
    </Card>
  );
}
