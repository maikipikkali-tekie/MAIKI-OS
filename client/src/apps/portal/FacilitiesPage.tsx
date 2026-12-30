// Facilities: opening hours, capacity, prices and live status (open now follows Nairobi time) of the pool, gym,
// restaurant and the rest.
import { useState } from "react";
import { Clock, MapPin, Tag, Users, Building2 } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { Facility, FacilityStatus } from "../../api/types";
import { useToast, useUndoToast, type Undoable } from "../../components/toast";
import { priceText } from "../../lib/labels";
import { AsyncButton, Card, Empty, Input, LinkButton, LoadError, Loading, OpenBadge, PageHeader, Select, hoursText } from "../../components/ui";
import { useAsync } from "../../hooks";
import { ago, cx } from "../../lib/format";
import { usePortal } from "./context";

const FACILITY_STATUSES: FacilityStatus[] = ["open", "limited", "closed", "maintenance"];

export function FacilitiesPage() {
  const { pid, setFacilities, can } = usePortal();
  const r = useAsync(async () => {
    const res = await get<{ facilities: Facility[] }>(`/v1/properties/${pid}/facilities`);
    setFacilities(res.facilities);
    return res;
  }, [pid], { live: (e) => e.type === "facility" && e.propertyId === pid });

  return (
    <>
      <PageHeader eyebrow="Operations" title="Facilities" sub="Opening hours, capacity, prices and live status. “Open now” follows Nairobi time and the status you set."
        actions={can("property.setup") ? <LinkButton href="#/setup" variant="ghost" size="sm">Prices &amp; setup</LinkButton> : undefined} />
      {!r.data && (r.error != null ? <LoadError error={r.error} /> : <Loading />)}
      {r.data && r.data.facilities.length === 0 && (
        <Empty icon={<Building2 className="size-6 text-aqua" />} action={can("property.setup") ? { href: "#/setup", label: "Add a facility" } : undefined}>
          No facilities yet: add the pool, gym, restaurant or parking so staff and guests can see hours and prices.
        </Empty>
      )}
      {r.data && r.data.facilities.length > 0 && (
        <div className="fac grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {r.data.facilities.map((f) => <FacilityCard key={`${f.id}:${f.status}:${f.note || ""}`} f={f} onSaved={r.reload} />)}
        </div>
      )}
    </>
  );
}

function FacilityCard({ f, onSaved }: { f: Facility; onSaved: () => void }) {
  const { can } = usePortal();
  const toast = useToast();
  const undoToast = useUndoToast();
  const manage = can("facilities.manage");
  const [status, setStatus] = useState<FacilityStatus>(f.status);
  const [note, setNote] = useState(f.note || "");
  return (
    <Card className="flex flex-col">
      <h2 className="flex items-start justify-between gap-2 text-base font-semibold">{f.name}<OpenBadge open={f.openNow} /></h2>
      <div className="mt-1 flex items-center gap-1.5 text-[13px] text-mute">
        <MapPin className="size-3.5" />{f.location}{f.guestFacing ? "" : " · staff only"}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span className="inline-flex items-center gap-1.5"><Clock className="size-3.5 text-mute" />{hoursText(f)}</span>
        {f.capacity ? <span className="inline-flex items-center gap-1.5"><Users className="size-3.5 text-mute" />capacity {f.capacity}</span> : null}
        <span className="price inline-flex items-center gap-1.5"><Tag className="size-3.5 text-mute" />{priceText(f.priceKes, f.priceUnit)}</span>
      </div>
      <div className="mt-2 text-sm">Status: <b className="capitalize">{f.status}</b></div>
      {(f.cleaningNow || f.lastCleanedAt) && (
        <div className={cx("mt-1 text-[13px]", f.cleaningNow ? "text-aqua" : "text-mute")}>
          {f.cleaningNow ? `Being cleaned${f.cleaningBy ? " by " + f.cleaningBy : ""}` : `Last cleaned ${ago(f.lastCleanedAt!)}${f.lastCleanedBy ? " by " + f.lastCleanedBy : ""}`}
        </div>
      )}
      {f.note && !manage && <p className="mt-1 text-sm text-mute">{f.note}</p>}
      {manage && (
        <div className="mt-4 border-t border-edge/10 pt-4">
          <Select value={status} onChange={(e) => setStatus(e.target.value as FacilityStatus)} aria-label={`${f.name} status`}>
            {FACILITY_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
          <Input className="mt-2" placeholder="Note guests will see" value={note} onChange={(e) => setNote(e.target.value)} />
          <AsyncButton
            size="sm"
            className="mt-2.5"
            onClick={async () => {
              try { const res = await post<Undoable>(`/v1/facilities/${f.id}/status`, { status, note }); undoToast(f.name + " updated", res, onSaved); onSaved(); }
              catch (x) { toast(errText(x), true); }
            }}
          >
            Update status
          </AsyncButton>
        </div>
      )}
    </Card>
  );
}
