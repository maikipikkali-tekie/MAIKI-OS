// Prices & setup: room rates per room type, facility prices, and adding, editing, removing and
// restoring facilities. Admins always; an admin can give "Change prices and set up facilities" to managers.
// Every change goes to the audit trail with the old and new value.
import { useState, type ReactNode } from "react";
import { ArchiveRestore, BedDouble, Building2, DoorOpen, Info, Pencil, Plus, Tag, Trash2, Undo2, Wifi } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { Facility, FacilityKind, PriceUnit, RoomTypeSetup, SetupFacility, SetupOverview } from "../../api/types";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Input, Label, LoadError, Loading, PageHeader, SectionTitle, Select, StatusPill, Textarea, hoursText } from "../../components/ui";
import { useAsync } from "../../hooks";
import { ago, cx } from "../../lib/format";
import { FACILITY_KIND, PRICE_UNIT, kes, priceText } from "../../lib/labels";
import { usePortal } from "./context";
import { RoutineSetup } from "./RoutineSetup";

const digits = (v: string) => v.replace(/[^\d]/g, "");
const num = (v: string) => (digits(v) === "" ? null : Number(digits(v)));
const pct = (from: number, to: number) => (from === 0 ? null : Math.round(((to - from) / from) * 1000) / 10);

export function SetupPage() {
  const { pid, setFacilities } = usePortal();
  const r = useAsync(() => get<SetupOverview>(`/v1/properties/${pid}/setup`), [pid]);
  // Other pages (raise a ticket, facilities) read the facility list from the portal: keep it current.
  const reload = async () => {
    const shown = r.reload();
    try { setFacilities((await get<{ facilities: Facility[] }>(`/v1/properties/${pid}/facilities`)).facilities); } catch { /* the page still reloads */ }
    await shown;
  };

  return (
    <>
      <PageHeader eyebrow="Property" title="Prices & setup" sub="Add room types and rooms, change room rates and facility prices, and add or remove facilities. Guests see new prices straight away; every change is kept in the audit trail." />
      {!r.data && (r.error != null ? <LoadError error={r.error} /> : <Loading />)}
      {r.data && (
        <div className="space-y-8">
          <RoomsSetup data={r.data} pid={pid} onSaved={reload} />
          <FacilitiesSetup data={r.data} pid={pid} onSaved={reload} />
          <RoutineSetup pid={pid} data={r.data} />
          <GuestWifiSetup key={`${pid}:${r.data.guestInfo.wifiName}:${r.data.guestInfo.wifiPassword}`} info={r.data.guestInfo} pid={pid} onSaved={r.reload} />
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- guest Wi-Fi card
function GuestWifiSetup({ info, pid, onSaved }: { info: SetupOverview["guestInfo"]; pid: string; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(info.wifiName);
  const [pass, setPass] = useState(info.wifiPassword);
  const changed = name !== info.wifiName || pass !== info.wifiPassword;
  const save = async () => {
    try {
      await post(`/v1/properties/${pid}/guest-info`, { wifiName: name.trim(), wifiPassword: pass.trim() });
      toast(name.trim() ? "Guests now see the Wi-Fi card" : "Wi-Fi card hidden from guests");
      onSaved();
    } catch (x) { toast(errText(x), true); }
  };
  return (
    <section className="guest-wifi-setup">
      <SectionTitle className="flex items-center gap-1.5"><Wifi className="size-3.5" />Guest Wi-Fi card</SectionTitle>
      <Card>
        <p className="mb-2 text-sm text-mute">Shown on the guest page so guests can connect without calling reception. Leave the name empty to hide it.</p>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <div><Label htmlFor="wifi-name">Network name</Label><Input id="wifi-name" maxLength={64} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Kilimani-Guest" /></div>
          <div><Label htmlFor="wifi-pass">Password</Label><Input id="wifi-pass" maxLength={64} autoComplete="off" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Leave empty for an open network" /></div>
        </div>
        <AsyncButton size="sm" className="wifi-save mt-3" disabled={!changed} onClick={save}>Save Wi-Fi card</AsyncButton>
      </Card>
    </section>
  );
}

// ---------------------------------------------------------------- room types and rooms
type RoomAdding = null | { k: "type" } | { k: "room"; typeId: string };

function RoomsSetup({ data, pid, onSaved }: { data: SetupOverview; pid: string; onSaved: () => Promise<void> }) {
  const { me } = usePortal();
  const superAdmin = !!me.superAdmin;
  const [adding, setAdding] = useState<RoomAdding>(null);
  const labels = Object.fromEntries(data.amenities.map((a) => [a.code, a.label]));
  const done = () => { setAdding(null); onSaved(); };
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <SectionTitle className="mb-0 flex items-center gap-1.5"><BedDouble className="size-3.5" />Room types, rates and rooms</SectionTitle>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => setAdding({ k: "type" })}><Plus className="size-4" />Add room type</Button>
          <Button size="sm" onClick={() => setAdding({ k: "room", typeId: data.roomTypes[0]?.id || "" })} disabled={!data.roomTypes.length}><DoorOpen className="size-4" />Add room</Button>
        </div>
      </div>
      <p className="-mt-1 mb-3 text-sm text-mute">One price per night for each room type; it applies to every room of that type. Guests never see rates on their room page.</p>
      {adding?.k === "type" && (
        <Card className="mb-4 border-aqua/40">
          <h3 className="mb-1 text-base font-semibold">New room type</h3>
          <RoomTypeForm amenities={data.amenities} pid={pid} onCancel={() => setAdding(null)} onSaved={async (id) => { await onSaved(); setAdding({ k: "room", typeId: id }); }} />
        </Card>
      )}
      {adding?.k === "room" && (
        <Card className="mb-4 border-aqua/40">
          <h3 className="mb-1 text-base font-semibold">New room</h3>
          <AddRoomForm data={data} pid={pid} typeId={adding.typeId} onCancel={() => setAdding(null)} onSaved={done} />
        </Card>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        {data.roomTypes.map((t) => <RateCard key={t.id + t.nightlyRateKes + t.name + t.amenities.join()} t={t} labels={labels} amenities={data.amenities} onSaved={onSaved} onAddRoom={() => setAdding({ k: "room", typeId: t.id })} />)}
      </div>
      {superAdmin && data.roomTypes.length > 1 && data.rooms.length > 0 && <RoomTypeChange data={data} onSaved={onSaved} />}
    </section>
  );
}

// ---------------------------------------------------------------- the super admin moves one room to another type
function RoomTypeChange({ data, onSaved }: { data: SetupOverview; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [roomId, setRoomId] = useState("");
  const [typeId, setTypeId] = useState("");
  const room = data.rooms.find((r) => r.id === roomId);
  const typeOf = (id: string | null | undefined) => data.roomTypes.find((t) => t.id === id);
  const from = typeOf(room?.roomTypeId);
  const to = typeOf(typeId);
  const ready = !!room && !!to && to.id !== room.roomTypeId;
  const save = async () => {
    if (!room || !to) return;
    try {
      const r = await post<{ staysKeepingTheirPrice: number }>(`/v1/rooms/${room.id}/type`, { roomTypeId: to.id });
      toast(`Room ${room.number} is now ${to.name} (${kes(to.nightlyRateKes)} a night)${r.staysKeepingTheirPrice ? "; booked stays keep their price" : ""}`);
      setRoomId(""); setTypeId("");
      await onSaved();
    } catch (e) { toast(errText(e), true); }
  };
  return (
    <Card className="room-type-change mt-4">
      <h3 className="flex items-center gap-1.5 text-base font-semibold"><Tag className="size-4" />Change a room's type</h3>
      <p className="mb-2 text-sm text-mute">Moves one room to another type, and so to that type's price and amenities. A stay already booked or in the room keeps the price it was given; the new price applies from the next booking. Super admin only.</p>
      <div className="grid gap-x-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="rtc-room">Room</Label>
          <Select id="rtc-room" value={roomId} onChange={(e) => { setRoomId(e.target.value); setTypeId(""); }}>
            <option value="">Choose a room</option>
            {data.rooms.map((r) => <option key={r.id} value={r.id}>{r.number}{typeOf(r.roomTypeId) ? ` · ${typeOf(r.roomTypeId)!.name}` : ""}</option>)}
          </Select>
        </div>
        <div>
          <Label htmlFor="rtc-type">New type</Label>
          <Select id="rtc-type" value={typeId} disabled={!room} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">Choose a type</option>
            {data.roomTypes.filter((t) => t.id !== room?.roomTypeId).map((t) => <option key={t.id} value={t.id}>{t.name} · {kes(t.nightlyRateKes)} a night</option>)}
          </Select>
        </div>
      </div>
      {ready && (
        <div className="room-type-preview mt-2 rounded-lg border border-edge/10 px-3 py-2 text-[13px]">
          Room {room!.number}: {from ? `${from.name}, ${kes(from.nightlyRateKes)}` : "no type"} → <b>{to!.name}, {kes(to!.nightlyRateKes)}</b> a night
        </div>
      )}
      <AsyncButton size="sm" className="room-type-save mt-3" disabled={!ready} onClick={save}>Change the room's type</AsyncButton>
    </Card>
  );
}

function AmenityPicker({ all, value, onChange, idPrefix }: { all: { code: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; idPrefix: string }) {
  return (
    <div className="amenity-picker flex flex-wrap gap-1.5" role="group" aria-label="What the rooms come with">
      {all.map((a) => {
        const on = value.includes(a.code);
        return (
          <button key={a.code} id={`${idPrefix}-${a.code}`} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== a.code) : [...value, a.code])}
            className={cx("cursor-pointer rounded-full border px-3 py-1 text-[13px] transition", on ? "border-aqua bg-aqua/15 font-semibold" : "border-edge/10 text-mute hover:border-edge/25")}>
            {on ? "✓ " : ""}{a.label}
          </button>
        );
      })}
    </div>
  );
}

function RoomTypeForm({ amenities, pid, onSaved, onCancel }: { amenities: { code: string; label: string }[]; pid: string; onSaved: (id: string) => Promise<void>; onCancel: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: "", description: "", beds: "", maxGuests: "2", sizeSqm: "", rate: "" });
  const [amen, setAmen] = useState<string[]>(["wifi", "tv", "hot_water", "smart_lock"]);
  const [err, setErr] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async () => {
    setErr("");
    if (f.name.trim().length < 2) { setErr("Give the room type a name."); return; }
    if (f.beds.trim().length < 2) { setErr("Say what beds it has, e.g. 1 king bed."); return; }
    if (num(f.sizeSqm) === null) { setErr("Enter the size in square metres."); return; }
    if (num(f.rate) === null) { setErr("Enter the price per night."); return; }
    try {
      const r = await post<{ roomType: RoomTypeSetup }>(`/v1/properties/${pid}/room-types`, { name: f.name.trim(), description: f.description.trim(), beds: f.beds.trim(), maxGuests: num(f.maxGuests), sizeSqm: num(f.sizeSqm), nightlyRateKes: num(f.rate), amenities: amen });
      // the rooms form opens once the page lists the new type, so its type menu already has it
      await onSaved(r.roomType.id);
      toast(`${r.roomType.name} added. Now add its rooms.`);
    } catch (e) { setErr(errText(e)); }
  };
  return (
    <div className="room-type-form">
      <div className="grid gap-x-4 sm:grid-cols-2">
        <div><Label htmlFor="rt-name">Name</Label><Input id="rt-name" placeholder="e.g. Family Suite" value={f.name} onChange={set("name")} maxLength={60} /></div>
        <div><Label htmlFor="rt-beds">Beds</Label><Input id="rt-beds" placeholder="e.g. 2 queen beds" value={f.beds} onChange={set("beds")} maxLength={60} /></div>
        <div><Label htmlFor="rt-guests">Up to how many guests?</Label><Input id="rt-guests" inputMode="numeric" value={f.maxGuests} onChange={(e) => setF({ ...f, maxGuests: digits(e.target.value) })} /></div>
        <div><Label htmlFor="rt-size">Size (m²)</Label><Input id="rt-size" inputMode="numeric" placeholder="e.g. 40" value={f.sizeSqm} onChange={(e) => setF({ ...f, sizeSqm: digits(e.target.value) })} /></div>
      </div>
      <Label htmlFor="rt-desc">Description guests see (optional)</Label>
      <Textarea id="rt-desc" placeholder="e.g. Two bedrooms and a balcony over the garden." value={f.description} onChange={set("description")} maxLength={300} />
      <Label htmlFor="rt-rate">Price per night</Label>
      <div className="flex items-center gap-2">
        <span className="font-semibold text-mute">KES</span>
        <Input id="rt-rate" inputMode="numeric" className="w-44 text-lg font-bold tabular-nums" placeholder="e.g. 15,000" value={f.rate ? Number(f.rate).toLocaleString("en-KE") : ""} onChange={(e) => setF({ ...f, rate: digits(e.target.value) })} />
      </div>
      <Label>What the rooms come with</Label>
      <AmenityPicker all={amenities} value={amen} onChange={setAmen} idPrefix="rt-am" />
      {err && <div className="mt-2 text-sm text-red-soft" role="alert">{err}</div>}
      <div className="mt-3 flex gap-2">
        <AsyncButton onClick={submit}>Add room type</AsyncButton>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

const DEVICES = [["tv", "Smart TV"], ["wifi_ap", "Wi-Fi access point"], ["smart_lock", "Smart lock"]] as const;
/** 501 -> 5, 1203 -> 12, G02 -> 0; otherwise unknown. */
const floorFrom = (n: string) => (/^G/.test(n) ? 0 : /^\d{3,4}$/.test(n) ? Number(n.slice(0, n.length - 2)) : null);

function AddRoomForm({ data, pid, typeId, onSaved, onCancel }: { data: SetupOverview; pid: string; typeId: string; onSaved: () => void; onCancel: () => void }) {
  const toast = useToast();
  const [number, setNumber] = useState("");
  const [type, setType] = useState(typeId || data.roomTypes[0]?.id || "");
  const [floor, setFloor] = useState("");
  const [bedCount, setBedCount] = useState(1);
  const [devices, setDevices] = useState<string[]>(DEVICES.map((d) => d[0]));
  const [err, setErr] = useState("");
  const n = number.trim().toUpperCase();
  const taken = !!n && data.roomNumbers.includes(n);
  const guess = floorFrom(n);
  const floorValue = floor !== "" ? Number(floor) : guess;
  const t = data.roomTypes.find((x) => x.id === type);
  const suggestion = (() => { // the next free number on the highest floor, as a hint
    const top = data.floors.length ? data.floors[data.floors.length - 1] : 1;
    for (let i = 1; i < 100; i++) { const c = `${top}${String(i).padStart(2, "0")}`; if (!data.roomNumbers.includes(c)) return c; }
    return "";
  })();
  const submit = async () => {
    setErr("");
    if (!/^[0-9A-Z]{1,6}$/.test(n)) { setErr("Room number: letters or digits only, e.g. 501 or G02."); return; }
    if (taken) { setErr(`Room ${n} already exists.`); return; }
    if (floorValue === null || Number.isNaN(floorValue)) { setErr("Which floor is it on?"); return; }
    try {
      await post(`/v1/properties/${pid}/rooms`, { number: n, roomTypeId: type, floor: floorValue, devices, bedCount });
      toast(`Room ${n} added. It is empty and ready to book.`);
      onSaved();
    } catch (e) { setErr(errText(e)); }
  };
  return (
    <div className="add-room-form">
      <div className="grid gap-x-4 sm:grid-cols-3">
        <div>
          <Label htmlFor="nr-number">Room number</Label>
          <Input id="nr-number" placeholder={suggestion ? `e.g. ${suggestion}` : "e.g. 501"} value={number} onChange={(e) => setNumber(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 6))} />
          {taken && <div className="mt-1 text-xs text-red-soft">Room {n} already exists.</div>}
        </div>
        <div>
          <Label htmlFor="nr-type">Room type</Label>
          <Select id="nr-type" value={type} onChange={(e) => { setType(e.target.value); setBedCount(1); }}>
            {data.roomTypes.map((x) => <option key={x.id} value={x.id}>{x.name} · {kes(x.nightlyRateKes)}</option>)}
          </Select>
        </div>
        <div>
          <Label htmlFor="nr-floor">Floor</Label>
          <Input id="nr-floor" inputMode="numeric" placeholder={guess !== null ? `${guess === 0 ? "Ground (0)" : guess} from the number` : "e.g. 5"} value={floor} onChange={(e) => setFloor(e.target.value.replace(/[^\d-]/g, "").slice(0, 4))} />
        </div>
      </div>
      <label className="my-3 block text-sm">Allocation
        <select className="ml-3 rounded-lg border border-edge/20 bg-panel p-2" value={bedCount} onChange={e=>setBedCount(Number(e.target.value))}>
          <option value="1">Whole room</option>
          {Array.from({length:Math.max(0,(t?.maxGuests || 1)-1)},(_,i)=><option key={i} value={i+2}>{i+2} separate beds</option>)}
        </select>
      </label>
      {bedCount>1 && <p className="mb-3 text-sm text-mute">Creates {n}A through {n}{String.fromCharCode(64+bedCount)}. Use a room type priced per bed. Shared devices are registered on bed A. Each bed has separate bookings, guest access and cleaning.</p>}
      <Label>Devices installed (they appear in device health)</Label>
      <div className="flex flex-wrap gap-3 text-sm">
        {DEVICES.map(([k, l]) => (
          <label key={k} className="flex cursor-pointer items-center gap-2">
            <input id={"nr-dev-" + k} type="checkbox" checked={devices.includes(k)} onChange={(e) => setDevices(e.target.checked ? [...devices, k] : devices.filter((d) => d !== k))} />{l}
          </label>
        ))}
      </div>
      {t && (
        <div className="mt-3 rounded-lg border border-edge/10 bg-edge/[0.03] px-3 py-2 text-[13px]">
          <span className="text-mute">Adds: </span><b>Room {n || "…"}</b> · {floorValue === null || Number.isNaN(floorValue) ? "floor?" : floorValue === 0 ? "ground floor" : `floor ${floorValue}`} · {t.name}, {kes(t.nightlyRateKes)} per night · starts empty
        </div>
      )}
      {err && <div className="mt-2 text-sm text-red-soft" role="alert">{err}</div>}
      <div className="mt-3 flex gap-2">
        <AsyncButton onClick={submit}>Add room</AsyncButton>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

function RateCard({ t, labels, amenities, onSaved, onAddRoom }: { t: RoomTypeSetup; labels: Record<string, string>; amenities: { code: string; label: string }[]; onSaved: () => void; onAddRoom: () => void }) {
  const toast = useToast();
  const [rate, setRate] = useState(String(t.nightlyRateKes));
  const [confirmBig, setConfirmBig] = useState(false);
  const [details, setDetails] = useState(false);
  const value = num(rate);
  const changed = value !== null && value !== t.nightlyRateKes;
  const change = value !== null ? pct(t.nightlyRateKes, value) : null;
  const big = changed && (value === 0 || (change !== null && Math.abs(change) >= 50));

  const save = async () => {
    if (value === null) return;
    if (big && !confirmBig) { setConfirmBig(true); return; }
    try {
      await post(`/v1/room-types/${t.id}`, { nightlyRateKes: value });
      toast(`${t.name}: now ${kes(value)} per night`);
      onSaved();
    } catch (e) { toast(errText(e), true); }
  };

  return (
    <Card className="rate-card flex flex-col" >
      <div data-type={t.id}>
        <h3 className="text-base font-semibold">{t.name}</h3>
        <div className="text-[13px] text-mute">{t.beds} · up to {t.maxGuests} guests · {t.sizeSqm} m²</div>
        <div className="mt-0.5 text-xs text-mute">{t.rooms} room{t.rooms === 1 ? "" : "s"}{t.roomNumbers.length ? `: ${t.roomNumbers.slice(0, 6).join(", ")}${t.roomNumbers.length > 6 ? "…" : ""}` : " yet"}</div>
        {t.amenities.length > 0 && <div className="mt-1.5 text-xs text-mute">{t.amenities.map((c) => labels[c] || c).join(" · ")}</div>}
      </div>
      <label htmlFor={"rate-" + t.id} className="mt-4 block text-xs font-semibold tracking-[0.08em] text-mute uppercase">Price per night</label>
      <div className="mt-1 flex items-center gap-2">
        <span className="text-lg font-semibold text-mute">KES</span>
        <Input id={"rate-" + t.id} inputMode="numeric" className="text-2xl font-bold tabular-nums" value={value === null ? "" : value.toLocaleString("en-KE")}
          onChange={(e) => { setRate(digits(e.target.value)); setConfirmBig(false); }} aria-label={`${t.name} price per night in shillings`} />
      </div>
      {changed && (
        <div className={cx("mt-2 rounded-lg border px-3 py-2 text-[13px]", big ? "border-amber/50 bg-amber/10" : "border-edge/10")}>
          was {kes(t.nightlyRateKes)} → <b>{kes(value!)}</b>
          {change !== null && <span className={cx("ml-1 font-semibold", change > 0 ? "text-green" : "text-amber")}>({change > 0 ? "+" : ""}{change}%)</span>}
          {big && <div className="mt-1 text-amber">{value === 0 ? "That makes the room free." : "That is a big change."} Check it before saving.</div>}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {changed && <AsyncButton size="sm" variant={confirmBig ? "danger" : "primary"} onClick={save}>{confirmBig ? `Yes, save ${kes(value!)}` : "Save rate"}</AsyncButton>}
        {changed && <Button size="sm" variant="ghost" onClick={() => { setRate(String(t.nightlyRateKes)); setConfirmBig(false); }}><Undo2 className="size-3.5" />Undo</Button>}
        <Button size="sm" variant="subtle" onClick={() => setDetails((v) => !v)}><Pencil className="size-3.5" />{details ? "Close details" : "Edit details"}</Button>
        <Button size="sm" variant="subtle" onClick={onAddRoom}><DoorOpen className="size-3.5" />Add a room</Button>
      </div>
      {details && <TypeDetails t={t} amenities={amenities} onSaved={() => { setDetails(false); onSaved(); }} />}
    </Card>
  );
}

function TypeDetails({ t, amenities, onSaved }: { t: RoomTypeSetup; amenities: { code: string; label: string }[]; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: t.name, description: t.description, beds: t.beds, maxGuests: String(t.maxGuests), sizeSqm: String(t.sizeSqm) });
  const [amen, setAmen] = useState<string[]>(t.amenities);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="mt-3 border-t border-edge/[0.06] pt-3">
      <Label htmlFor={"tn-" + t.id}>Name</Label><Input id={"tn-" + t.id} value={f.name} onChange={set("name")} maxLength={60} />
      <Label htmlFor={"td-" + t.id}>Description</Label><Textarea id={"td-" + t.id} value={f.description} onChange={set("description")} maxLength={300} />
      <Label htmlFor={"tb-" + t.id}>Beds</Label><Input id={"tb-" + t.id} value={f.beds} onChange={set("beds")} maxLength={60} />
      <div className="grid grid-cols-2 gap-2">
        <div><Label htmlFor={"tg-" + t.id}>Max guests</Label><Input id={"tg-" + t.id} inputMode="numeric" value={f.maxGuests} onChange={set("maxGuests")} /></div>
        <div><Label htmlFor={"ts-" + t.id}>Size (m²)</Label><Input id={"ts-" + t.id} inputMode="numeric" value={f.sizeSqm} onChange={set("sizeSqm")} /></div>
      </div>
      <Label>What the rooms come with{t.rooms ? ` (updates all ${t.rooms} rooms)` : ""}</Label>
      <AmenityPicker all={amenities} value={amen} onChange={setAmen} idPrefix={"am-" + t.id} />
      <div className="mt-3 flex flex-wrap gap-2">
        <AsyncButton size="sm" onClick={async () => {
          try {
            await post(`/v1/room-types/${t.id}`, { name: f.name, description: f.description, beds: f.beds, maxGuests: num(f.maxGuests), sizeSqm: num(f.sizeSqm), amenities: amen });
            toast("Room type saved"); onSaved();
          } catch (e) { toast(errText(e), true); }
        }}>Save details</AsyncButton>
        {t.rooms === 0 && (confirmDelete ? (
          <AsyncButton size="sm" variant="danger" onClick={async () => { try { await post(`/v1/room-types/${t.id}/delete`); toast(`${t.name} deleted`); onSaved(); } catch (e) { toast(errText(e), true); } }}>Yes, delete {t.name}</AsyncButton>
        ) : (
          <Button size="sm" variant="subtle" onClick={() => setConfirmDelete(true)}><Trash2 className="size-3.5" />Delete type</Button>
        ))}
      </div>
      {t.rooms > 0 && <p className="mt-2 text-xs text-mute">A room type can be deleted once no rooms use it.</p>}
    </div>
  );
}

// ---------------------------------------------------------------- facilities
function FacilitiesSetup({ data, pid, onSaved }: { data: SetupOverview; pid: string; onSaved: () => void }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const active = data.facilities.filter((f) => !f.removedAt);
  const removed = data.facilities.filter((f) => f.removedAt);
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <SectionTitle className="mb-0 flex items-center gap-1.5"><Building2 className="size-3.5" />Facilities · prices, hours and what exists</SectionTitle>
        {!adding && <Button size="sm" onClick={() => { setAdding(true); setEditing(null); }}><Plus className="size-4" />Add facility</Button>}
      </div>
      {adding && (
        <Card className="mb-4 border-aqua/40">
          <h3 className="mb-1 text-base font-semibold">New facility</h3>
          <FacilityForm units={data.priceUnits} kinds={data.kinds} submitLabel="Add facility" onCancel={() => setAdding(false)}
            onSubmit={async (body) => { await post(`/v1/properties/${pid}/facilities`, body); setAdding(false); onSaved(); return `${body.name} added`; }} />
        </Card>
      )}
      <div className="space-y-3">
        {active.map((f) => (
          <FacilityRow key={f.id} f={f} editing={editing === f.id} onEdit={() => { setEditing(editing === f.id ? null : f.id); setAdding(false); }}
            form={<FacilityForm initial={f} units={data.priceUnits} kinds={data.kinds} submitLabel="Save changes" onCancel={() => setEditing(null)}
              onSubmit={async (body) => { await post(`/v1/facilities/${f.id}/edit`, body); setEditing(null); onSaved(); return `${f.name} saved`; }} />}
            onSaved={onSaved} />
        ))}
      </div>
      {removed.length > 0 && (
        <div className="mt-6">
          <SectionTitle>Removed · hidden from staff and guests</SectionTitle>
          <div className="space-y-2">
            {removed.map((f) => <RemovedRow key={f.id} f={f} onSaved={onSaved} />)}
          </div>
        </div>
      )}
    </section>
  );
}

function FacilityRow({ f, editing, onEdit, form, onSaved }: { f: SetupFacility; editing: boolean; onEdit: () => void; form: ReactNode; onSaved: () => void }) {
  const toast = useToast();
  const [removing, setRemoving] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <Card className={cx("setup-fac", editing && "border-aqua/40")}>
      <div data-fac={f.id} className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <b className="font-semibold">{f.name}</b>
            <span className="text-xs text-mute">{FACILITY_KIND[f.kind as FacilityKind] || f.kind}</span>
            {!f.guestFacing && <StatusPill tone="mute">Staff only</StatusPill>}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-4 text-[13px] text-mute">
            <span>{hoursText(f)}</span>
            {f.location && <span>{f.location}</span>}
            {f.capacity ? <span>capacity {f.capacity}</span> : null}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={cx("price inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-semibold", f.priceKes ? "border-gold/40 text-gold" : "border-green/40 text-green")}>
            <Tag className="size-3.5" />{priceText(f.priceKes, f.priceUnit)}
          </span>
          <Button size="sm" variant="ghost" onClick={onEdit}><Pencil className="size-3.5" />{editing ? "Close" : "Edit"}</Button>
          <Button size="sm" variant="subtle" onClick={() => setRemoving((v) => !v)} aria-label={`Remove ${f.name}`}><Trash2 className="size-3.5" />Remove</Button>
        </div>
      </div>
      {removing && (
        <div className="remove-box mt-3 rounded-xl border border-red/40 bg-red/[0.06] p-3 text-sm">
          {f.openTickets > 0 ? (
            <p className="flex items-start gap-2"><Info className="mt-0.5 size-4 shrink-0 text-amber" />{f.openTickets} open ticket{f.openTickets > 1 ? "s are" : " is"} about {f.name}. Resolve or close {f.openTickets > 1 ? "them" : "it"} first, then remove it.</p>
          ) : (
            <>
              <p><b>Remove {f.name}?</b> Staff and guests stop seeing it and no new tickets can be raised for it. Its tickets and history are kept, and you can restore it any time.</p>
              <Input className="mt-2" placeholder="Why? (optional, e.g. closed for renovation)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
              <div className="mt-2 flex gap-2">
                <AsyncButton size="sm" variant="danger" onClick={async () => { try { await post(`/v1/facilities/${f.id}/remove`, { reason: reason || undefined }); toast(`${f.name} removed`); onSaved(); } catch (e) { toast(errText(e), true); } }}>Yes, remove</AsyncButton>
                <Button size="sm" variant="ghost" onClick={() => setRemoving(false)}>Keep it</Button>
              </div>
            </>
          )}
        </div>
      )}
      {editing && <div className="mt-3 border-t border-edge/[0.06] pt-3">{form}</div>}
    </Card>
  );
}

function RemovedRow({ f, onSaved }: { f: SetupFacility; onSaved: () => void }) {
  const toast = useToast();
  return (
    <div className="removed-fac glass flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 opacity-80" data-fac={f.id}>
      <span><b className="font-semibold">{f.name}</b> <span className="text-[13px] text-mute">· removed {f.removedAt ? ago(f.removedAt) : ""}{f.removedBy ? " by " + f.removedBy : ""}</span></span>
      <AsyncButton size="sm" variant="ghost" onClick={async () => { try { await post(`/v1/facilities/${f.id}/restore`); toast(`${f.name} is back`); onSaved(); } catch (e) { toast(errText(e), true); } }}><ArchiveRestore className="size-3.5" />Restore</AsyncButton>
    </div>
  );
}

// ---------------------------------------------------------------- the add / edit form
interface FacilityBody {
  name: string; kind: FacilityKind; location: string; note: string; guestFacing: boolean; capacity: number | null;
  open24h?: boolean; opens?: string; closes?: string; priceKes: number | null; priceUnit?: PriceUnit;
}

function FacilityForm({ initial, units, kinds, submitLabel, onSubmit, onCancel }: {
  initial?: SetupFacility; units: PriceUnit[]; kinds: FacilityKind[]; submitLabel: string;
  onSubmit: (body: FacilityBody) => Promise<string>; onCancel: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(initial?.name || "");
  const [kind, setKind] = useState<FacilityKind>((initial?.kind as FacilityKind) || "other");
  const [location, setLocation] = useState(initial?.location || "");
  const [allDay, setAllDay] = useState(initial ? initial.open24h : false);
  const [opens, setOpens] = useState(initial && !initial.open24h ? initial.opens : "08:00");
  const [closes, setCloses] = useState(initial && !initial.open24h ? initial.closes : "20:00");
  const [capacity, setCapacity] = useState(initial?.capacity ? String(initial.capacity) : "");
  const [guests, setGuests] = useState(initial ? !!initial.guestFacing : true);
  const [paid, setPaid] = useState(!!initial?.priceKes);
  const [price, setPrice] = useState(initial?.priceKes ? String(initial.priceKes) : "");
  const [unit, setUnit] = useState<PriceUnit>(initial?.priceUnit || "per_visit");
  const [note, setNote] = useState(initial?.note || "");
  const [err, setErr] = useState("");

  const priceValue = paid ? num(price) : null;
  const overnight = !allDay && closes <= opens;
  const preview = `${guests ? "Guests and staff" : "Staff only"} · ${allDay ? "Open 24 hours" : `${opens}–${closes}${overnight ? " (next day)" : ""}`} · ${paid && priceValue ? priceText(priceValue, unit) : "Free"}`;

  const submit = async () => {
    setErr("");
    if (name.trim().length < 2) { setErr("Give it a name."); return; }
    if (paid && !priceValue) { setErr("Enter the price, or choose Free."); return; }
    if (!allDay && opens === closes) { setErr("Opening and closing time are the same. Choose “Open 24 hours” instead."); return; }
    const body: FacilityBody = {
      name: name.trim(), kind, location: location.trim(), note: note.trim(), guestFacing: guests, capacity: num(capacity),
      ...(allDay ? { open24h: true } : { opens, closes }),
      priceKes: paid ? priceValue : null, ...(paid ? { priceUnit: unit } : {}),
    };
    try { toast(await onSubmit(body)); } catch (e) { setErr(errText(e)); }
  };

  return (
    <div className="facility-form">
      <div className="grid gap-x-4 sm:grid-cols-2">
        <div><Label htmlFor="ff-name">Name</Label><Input id="ff-name" placeholder="e.g. Sunset Bar" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} /></div>
        <div>
          <Label htmlFor="ff-kind">Type</Label>
          <Select id="ff-kind" value={kind} onChange={(e) => setKind(e.target.value as FacilityKind)}>
            {kinds.map((k) => <option key={k} value={k}>{FACILITY_KIND[k] || k}</option>)}
          </Select>
        </div>
        <div><Label htmlFor="ff-loc">Where is it?</Label><Input id="ff-loc" placeholder="e.g. Roof terrace" value={location} onChange={(e) => setLocation(e.target.value)} maxLength={80} /></div>
        <div><Label htmlFor="ff-cap">How many people fit? (optional)</Label><Input id="ff-cap" inputMode="numeric" placeholder="e.g. 30" value={capacity} onChange={(e) => setCapacity(digits(e.target.value))} /></div>
      </div>

      <Label>Opening hours</Label>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex cursor-pointer items-center gap-2 text-sm"><input id="ff-24h" type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />Open 24 hours</label>
        {!allDay && (
          <span className="flex items-center gap-2 text-sm">
            <Input id="ff-opens" type="time" className="w-32" value={opens} onChange={(e) => setOpens(e.target.value)} aria-label="Opens at" />
            to
            <Input id="ff-closes" type="time" className="w-32" value={closes} onChange={(e) => setCloses(e.target.value)} aria-label="Closes at" />
          </span>
        )}
      </div>
      {overnight && opens !== closes && <div className="mt-1 text-xs text-mute">Closes after midnight, at {closes} the next day.</div>}

      <Label>Price</Label>
      <div role="radiogroup" aria-label="Price" className="flex flex-wrap gap-2">
        {([[false, "Free / included in the stay"], [true, "Guests pay"]] as const).map(([v, l]) => (
          <button key={l} type="button" role="radio" aria-checked={paid === v} onClick={() => setPaid(v)}
            className={cx("cursor-pointer rounded-full border px-3.5 py-1.5 text-sm transition", paid === v ? "border-aqua bg-aqua/15 font-semibold" : "border-edge/10 hover:border-edge/25")}>{l}</button>
        ))}
      </div>
      {paid && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="font-semibold text-mute">KES</span>
          <Input id="ff-price" inputMode="numeric" className="w-36 font-semibold tabular-nums" placeholder="e.g. 500" value={price ? Number(price).toLocaleString("en-KE") : ""} onChange={(e) => setPrice(digits(e.target.value))} aria-label="Price in shillings" />
          <Select id="ff-unit" className="w-40" value={unit} onChange={(e) => setUnit(e.target.value as PriceUnit)} aria-label="Price is for">
            {units.map((u) => <option key={u} value={u}>{PRICE_UNIT[u]}</option>)}
          </Select>
        </div>
      )}

      <Label>Who can use it?</Label>
      <div role="radiogroup" aria-label="Who can use it" className="flex flex-wrap gap-2">
        {([[true, "Guests and staff"], [false, "Staff only (plant rooms, stores)"]] as const).map(([v, l]) => (
          <button key={l} type="button" role="radio" aria-checked={guests === v} onClick={() => setGuests(v)}
            className={cx("cursor-pointer rounded-full border px-3.5 py-1.5 text-sm transition", guests === v ? "border-aqua bg-aqua/15 font-semibold" : "border-edge/10 hover:border-edge/25")}>{l}</button>
        ))}
      </div>

      <Label htmlFor="ff-note">Note {guests ? "guests see" : "for staff"} (optional)</Label>
      <Input id="ff-note" placeholder="e.g. Happy hour 18:00 to 19:00" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />

      <div className="mt-3 rounded-lg border border-edge/10 bg-edge/[0.03] px-3 py-2 text-[13px]"><span className="text-mute">Shows as: </span><b className="ff-preview">{name.trim() || "New facility"}</b> · {preview}</div>
      {err && <div className="mt-2 text-sm text-red-soft" role="alert">{err}</div>}
      <div className="mt-3 flex gap-2">
        <AsyncButton onClick={submit}>{submitLabel}</AsyncButton>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
