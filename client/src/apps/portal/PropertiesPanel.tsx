// Admin › Properties. The super admin sees every property with its live health, a whole-system summary,
// and can add a property (ready to use: support team, internet links, starter rooms) or edit one.
// A property admin sees and edits only their own property's details.
import { useState } from "react";
import { AlertTriangle, ArrowRight, BedDouble, Building, Building2, LifeBuoy, MapPin, Pencil, Plus, Users, Wifi, X } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { LinkProvider, PropertiesList, PropertyKind, PropertySummary } from "../../api/types";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Chip, Input, Label, LoadError, Loading, Select, StatusPill } from "../../components/ui";
import { useAsync } from "../../hooks";
import { cx } from "../../lib/format";
import { kes } from "../../lib/labels";
import { usePortal } from "./context";
import { PropertySetup } from "./SetupChecklist";

export const PROPERTY_KIND: Record<PropertyKind, string> = {
  hotel: "Hotel", serviced_apartments: "Serviced apartments", residence: "Residence", guest_house: "Guest house",
  hostel: "Hostel", office: "Office", estate: "Estate",
};
const PROVIDER: Record<LinkProvider, string> = { safaricom: "Safaricom Fibre", airtel: "Airtel 5G", faiba: "Faiba (JTL)", starlink: "Starlink", liquid: "Liquid Home" };

export function PropertiesPanel() {
  const { pid, setPid, reloadProperties, me } = usePortal();
  const r = useAsync(() => get<PropertiesList>("/v1/properties"), []);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  if (!r.data) return r.error != null ? <LoadError error={r.error} title="Could not load properties" /> : <Loading />;
  const { properties, totals, kinds, providers, superAdmin } = r.data;
  const done = async () => { r.reload(); await reloadProperties(); };
  const occ = totals.rooms ? Math.round((totals.occupied / totals.rooms) * 100) : 0;

  return (
    <Card className="properties mb-4 p-0">
      <div className="flex flex-wrap items-center gap-3 border-b border-edge/10 p-5">
        <div className="mr-auto">
          <h2 className="flex items-center gap-2 text-base font-semibold"><Building2 className="size-4 text-gold" />{superAdmin ? "Properties" : "Your property"}</h2>
          <p className="text-sm text-mute">{superAdmin ? "Every property you oversee, live. Open one to work in it." : "Its details. The super admin adds and oversees properties."}</p>
        </div>
        {superAdmin && <Button variant="gold" onClick={() => setAdding((a) => !a)} aria-expanded={adding}><Plus className="size-4" />Add property</Button>}
      </div>

      {superAdmin && (
        <div className="system-totals grid grid-cols-2 gap-px border-b border-edge/10 bg-edge/[0.06] sm:grid-cols-5">
          <Stat label="Properties" value={totals.properties} />
          <Stat label="Rooms" value={totals.rooms} />
          <Stat label="Occupancy" value={`${occ}%`} />
          <Stat label="Open tickets" value={totals.openTickets} warn={totals.breachedTickets ? `${totals.breachedTickets} overdue` : undefined} />
          <Stat label="Staff" value={totals.people} />
        </div>
      )}

      {adding && <AddProperty kinds={kinds} providers={providers} onCancel={() => setAdding(false)} onCreated={async (p) => { setAdding(false); await done(); setPid(p.id); }} />}

      <div className="grid gap-4 p-5 lg:grid-cols-2">
        {properties.map((p) => (
          <div key={p.id} data-prop={p.id} className={cx("prop-card rounded-2xl border bg-abyss/25 p-4", p.id === pid ? "border-gold/40" : "border-edge/10")}>
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-aqua/12 text-aqua ring-1 ring-aqua/25"><Building className="size-5" /></span>
              <div className="min-w-0 flex-1">
                <b className="block truncate text-[15px]">{p.name}</b>
                <span className="flex items-center gap-1 text-xs text-mute"><MapPin className="size-3" />{PROPERTY_KIND[p.kind] || p.kind}{p.city ? ` · ${p.city}` : ""}{p.address ? `, ${p.address}` : ""}</span>
              </div>
              {p.id === pid && superAdmin && <StatusPill tone="gold">Viewing</StatusPill>}
            </div>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-edge/10" title={`${p.occupied} of ${p.rooms} rooms occupied`}>
              <div className="h-full rounded-full bg-linear-to-r from-aqua to-green" style={{ width: `${p.occupancyPct}%` }} />
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5 text-[13px]">
              <Chip><BedDouble className="size-3.5" />{p.rooms ? `${p.occupancyPct}% of ${p.rooms} rooms` : "No rooms yet"}</Chip>
              <Chip><LifeBuoy className="size-3.5" />{p.openTickets} open</Chip>
              {p.breachedTickets > 0 && <StatusPill tone="red"><AlertTriangle className="size-3" />{p.breachedTickets} overdue</StatusPill>}
              {p.p1Tickets > 0 && <StatusPill tone="red">{p.p1Tickets} critical</StatusPill>}
              <Chip><Users className="size-3.5" />{p.people} staff</Chip>
              <Chip><Wifi className="size-3.5" />{p.primaryLink || "No internet link"}</Chip>
            </div>
            {p.leads.length > 0 && <p className="mt-2 text-xs text-mute">Led by {p.leads.join(", ")}</p>}
            {(superAdmin || me.propertyId === p.id) && <PropertySetup propertyId={p.id} onOpen={() => { if (superAdmin && p.id !== pid) setPid(p.id); }} />}
            <div className="mt-3 flex flex-wrap gap-2">
              {superAdmin && p.id !== pid && (
                <Button size="sm" className="open-prop" onClick={() => { setPid(p.id); location.hash = "#/overview"; }}>Open<ArrowRight className="size-3.5" /></Button>
              )}
              {(superAdmin || me.propertyId === p.id) && (
                <Button variant="subtle" size="sm" onClick={() => setEditing(editing === p.id ? null : p.id)} aria-label={`Edit ${p.name}`}><Pencil className="size-3.5" />Edit details</Button>
              )}
            </div>
            {editing === p.id && <EditProperty p={p} kinds={kinds} onCancel={() => setEditing(null)} onDone={async () => { setEditing(null); await done(); }} />}
          </div>
        ))}
        {!properties.length && <p className="text-sm text-mute">No properties yet.</p>}
      </div>
    </Card>
  );
}

function Stat({ label, value, warn }: { label: string; value: number | string; warn?: string }) {
  return (
    <div className="bg-panel/60 px-5 py-3">
      <div className="text-[10.5px] font-semibold tracking-[0.14em] text-mute uppercase">{label}</div>
      <b className="text-2xl tabular-nums">{value}</b>
      {warn && <span className="ml-2 text-xs font-semibold text-red">{warn}</span>}
    </div>
  );
}

function AddProperty({ kinds, providers, onCreated, onCancel }: {
  kinds: PropertyKind[]; providers: LinkProvider[]; onCreated: (p: PropertySummary) => void | Promise<void>; onCancel: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PropertyKind>("serviced_apartments");
  const [city, setCity] = useState("Nairobi");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [links, setLinks] = useState<LinkProvider[]>(["safaricom"]);
  const [starter, setStarter] = useState(true);
  const [floors, setFloors] = useState("3");
  const [perFloor, setPerFloor] = useState("8");
  const [typeName, setTypeName] = useState("Standard room");
  const [rate, setRate] = useState("6500");
  const f = Number(floors), n = Number(perFloor);
  const okRooms = Number.isInteger(f) && Number.isInteger(n) && f >= 1 && f <= 40 && n >= 1 && n <= 99 && f * n <= 400;
  const okRate = /^\d{1,8}$/.test(rate.trim());
  const last = (fl: number) => String(fl * 100 + n);
  const ready = name.trim().length >= 2 && city.trim().length >= 2 && (!starter || (okRooms && okRate));

  return (
    <form className="add-property m-5 rounded-2xl border border-edge/10 bg-abyss/30 p-4" onSubmit={(e) => e.preventDefault()}>
      <div className="flex items-center justify-between">
        <b>Add a property</b>
        <Button variant="subtle" size="sm" onClick={onCancel} aria-label="Close"><X className="size-4" /></Button>
      </div>
      <div className="mt-2 grid gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
        <div><Label htmlFor="pp-name">Name</Label><Input id="pp-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Westlands Suites" autoFocus /></div>
        <div>
          <Label htmlFor="pp-kind">Kind</Label>
          <Select id="pp-kind" value={kind} onChange={(e) => setKind(e.target.value as PropertyKind)}>
            {kinds.map((k) => <option key={k} value={k}>{PROPERTY_KIND[k] || k}</option>)}
          </Select>
        </div>
        <div><Label htmlFor="pp-city">Town or city</Label><Input id="pp-city" value={city} onChange={(e) => setCity(e.target.value)} /></div>
        <div><Label htmlFor="pp-address">Area or street (optional)</Label><Input id="pp-address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="e.g. Waiyaki Way" /></div>
        <div><Label htmlFor="pp-phone">Reception phone (optional)</Label><Input id="pp-phone" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0712 345 678" /></div>
      </div>

      <fieldset className="mt-3">
        <legend className="mb-1.5 text-[13px] font-semibold">Internet links (the first one is primary)</legend>
        <div className="flex flex-wrap gap-2">
          {providers.map((p) => {
            const on = links.includes(p);
            return (
              <label key={p} className={cx("flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-[13px]", on ? "border-aqua/50 bg-aqua/10" : "border-edge/15")}>
                <input id={`pp-link-${p}`} type="checkbox" checked={on} onChange={() => setLinks((l) => (on ? l.filter((x) => x !== p) : [...l, p]))} />
                {PROVIDER[p] || p}{on && links[0] === p && <span className="text-[11px] text-aqua">primary</span>}
              </label>
            );
          })}
        </div>
      </fieldset>

      <label className="mt-4 flex cursor-pointer items-center gap-2 text-[13px] font-semibold">
        <input id="pp-starter" type="checkbox" checked={starter} onChange={(e) => setStarter(e.target.checked)} />
        Create starter rooms now
      </label>
      {starter && (
        <div className="mt-2 grid gap-x-4 sm:grid-cols-2 lg:grid-cols-4">
          <div><Label htmlFor="pp-floors">Floors</Label><Input id="pp-floors" inputMode="numeric" value={floors} onChange={(e) => setFloors(e.target.value)} /></div>
          <div><Label htmlFor="pp-per-floor">Rooms per floor</Label><Input id="pp-per-floor" inputMode="numeric" value={perFloor} onChange={(e) => setPerFloor(e.target.value)} /></div>
          <div><Label htmlFor="pp-type">Room type</Label><Input id="pp-type" value={typeName} onChange={(e) => setTypeName(e.target.value)} /></div>
          <div><Label htmlFor="pp-rate">Nightly rate (KES)</Label><Input id="pp-rate" inputMode="numeric" value={rate} onChange={(e) => setRate(e.target.value)} /></div>
          <p className={cx("starter-preview text-xs sm:col-span-2 lg:col-span-4", okRooms && okRate ? "text-mute" : "text-amber")}>
            {okRooms && okRate
              ? `${f * n} rooms: ${f === 1 ? `101–${last(1)}` : `101–${last(1)} on floor 1 up to ${f * 100 + 1}–${last(f)} on floor ${f}`}, each with a smart TV, Wi-Fi point and smart lock, at ${kes(Number(rate))} a night. Rooms, types and prices can be changed later in Prices & setup.`
              : "Up to 40 floors and 99 rooms a floor (400 rooms at most), and a whole-number rate."}
          </p>
        </div>
      )}
      <p className="mt-3 text-xs text-mute">The property also gets its own on-site technician team and its own payment keys. Then add its manager and staff under People.</p>
      <div className="mt-3 flex gap-2">
        <AsyncButton disabled={!ready} onClick={async () => {
          try {
            const res = await post<{ property: PropertySummary }>("/v1/properties", {
              name: name.trim(), kind, city: city.trim(), address: address.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}), links,
              ...(starter ? { starter: { floors: f, roomsPerFloor: n, roomType: typeName.trim(), nightlyRateKes: Number(rate) } } : {}),
            });
            toast(`${res.property.name} added${res.property.rooms ? ` with ${res.property.rooms} rooms` : ""}`);
            await onCreated(res.property);
          } catch (x) { toast(errText(x), true); }
        }}><Plus className="size-4" />Add property</AsyncButton>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function EditProperty({ p, kinds, onDone, onCancel }: { p: PropertySummary; kinds: PropertyKind[]; onDone: () => void | Promise<void>; onCancel: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(p.name);
  const [kind, setKind] = useState<PropertyKind>(p.kind);
  const [city, setCity] = useState(p.city);
  const [address, setAddress] = useState(p.address);
  const [phone, setPhone] = useState(p.phone || "");
  return (
    <div className="edit-property mt-3 grid gap-x-4 rounded-xl border border-edge/10 bg-abyss/30 p-4 sm:grid-cols-2">
      <div><Label htmlFor={`ep-name-${p.id}`}>Name</Label><Input id={`ep-name-${p.id}`} value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div>
        <Label htmlFor={`ep-kind-${p.id}`}>Kind</Label>
        <Select id={`ep-kind-${p.id}`} value={kind} onChange={(e) => setKind(e.target.value as PropertyKind)}>{kinds.map((k) => <option key={k} value={k}>{PROPERTY_KIND[k] || k}</option>)}</Select>
      </div>
      <div><Label htmlFor={`ep-city-${p.id}`}>Town or city</Label><Input id={`ep-city-${p.id}`} value={city} onChange={(e) => setCity(e.target.value)} /></div>
      <div><Label htmlFor={`ep-address-${p.id}`}>Area or street</Label><Input id={`ep-address-${p.id}`} value={address} onChange={(e) => setAddress(e.target.value)} /></div>
      <div><Label htmlFor={`ep-phone-${p.id}`}>Reception phone</Label><Input id={`ep-phone-${p.id}`} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
      <div className="flex items-end gap-2 pt-2">
        <AsyncButton onClick={async () => {
          try {
            await post(`/v1/properties/${p.id}`, { name: name.trim(), kind, city: city.trim(), address: address.trim(), phone: phone.trim() });
            toast(`${name.trim()} saved`); await onDone();
          } catch (x) { toast(errText(x), true); }
        }}>Save</AsyncButton>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
