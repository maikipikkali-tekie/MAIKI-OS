// Integrations: other apps connected to this property, both ways.
//   In:  weather and exchange rates (outside data), booking-channel and team calendars (.ics), any app's JSON.
//   Out: API keys for accounting links, dashboards and other systems (read-only, chosen scopes, no personal details),
//        the bookings calendar feed, and webhooks to team chat (Slack, Teams, Google Chat, Discord) or any app.
// Managers see what is connected; admins (integrations.manage) connect apps, make keys and webhooks with a fresh sign-in.
// Addresses, tokens and secrets are never shown again after they are saved; keys and webhook secrets show once.
import { useMemo, useState, type ReactNode } from "react";
import { CalendarDays, CloudSun, Copy, KeyRound, Link2, Play, Plug, Plus, Trash2, Webhook } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { ApiKeyRow, CatalogueEntry, Integration, IntegrationKind, IntegrationRun, IntegrationsOverview, WebhookFormat, WebhookRow } from "../../api/types";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Empty, Freshness, Input, Label, LoadError, Loading, PageHeader, SectionTitle, Select, StatusPill, Textarea } from "../../components/ui";
import { useAsync, useNow } from "../../hooks";
import { cx } from "../../lib/format";
import { usePortal } from "./context";

type Tab = "connected" | "add" | "keys" | "hooks";
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Nairobi" });
const dayText = (ymd: string) => new Date(ymd + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const ago = (iso: string | null, now: number) => { if (!iso) return "never"; const s = Math.max(0, (now - Date.parse(iso)) / 1000); return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : when(iso); };
const KIND_LABEL: Record<IntegrationKind, string> = { weather: "Weather", fx: "Exchange rates", ical: "Calendar (.ics)", json: "JSON app", unifi_ppsk: "Room Wi-Fi keys" };
const FORMAT_LABEL: Record<WebhookFormat, string> = { maiki: "Any app (signed JSON)", slack: "Slack", teams: "Microsoft Teams", google_chat: "Google Chat", discord: "Discord" };
const CHANNELS: [string, string][] = [["booking", "Booking.com"], ["airbnb", "Airbnb"], ["expedia", "Expedia"], ["vrbo", "Vrbo"], ["other", "Another channel"], ["calendar", "Team calendar (no room)"]];

async function copy(text: string, toast: (m: string, e?: boolean) => void, what: string) {
  try { await navigator.clipboard.writeText(text); toast(`${what} copied`); } catch { toast("Copy it by hand: the browser refused", true); }
}

export function IntegrationsPage() {
  const { pid, propertyName } = usePortal();
  const o = useAsync(() => get<IntegrationsOverview>(`/v1/properties/${pid}/integrations`), [pid], { refreshOnFocus: true });
  const [tab, setTab] = useState<Tab>("connected");
  const [preset, setPreset] = useState<CatalogueEntry | null>(null);
  const d = o.data;
  const tabs: [Tab, string][] = [["connected", "Connected apps"], ...(d?.canManage ? ([["add", "Add an app"], ["keys", "API keys"], ["hooks", "Webhooks"]] as [Tab, string][]) : [])];
  const errors = d ? d.integrations.filter((i) => i.enabled && i.status === "error").length : 0;
  return (
    <div className="intg-page">
      <PageHeader eyebrow="Maiki OS" title="Integrations" sub={`${propertyName || "This property"}${d ? ` · ${d.integrations.length} connected app${d.integrations.length === 1 ? "" : "s"}${errors ? ` · ${errors} with a problem` : ""}` : ""}`}
        actions={<Freshness at={o.updatedAt} onRefresh={o.reload} loading={o.loading} />} />
      <div className="mb-5 flex max-w-full overflow-x-auto"><div className="inline-flex rounded-lg border border-edge/10 bg-abyss/40 p-1" role="tablist">
        {tabs.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} data-tab={k} onClick={() => setTab(k)}
            className={cx("cursor-pointer whitespace-nowrap rounded-md px-3.5 py-1.5 text-[13px] font-semibold transition", tab === k ? "bg-gold text-ink" : "text-mute hover:text-fg")}>{label}</button>
        ))}
      </div></div>
      {!d ? (o.error != null ? <LoadError error={o.error} /> : <Loading label="Checking connected apps…" />) : (
        <>
          {tab === "connected" && <Connected d={d} reload={o.reload} onAdd={() => setTab("add")} />}
          {tab === "add" && <AddApp d={d} reload={o.reload} preset={preset} setPreset={setPreset} done={() => { setPreset(null); setTab("connected"); }} goTab={setTab} />}
          {tab === "keys" && <ApiKeys d={d} reload={o.reload} />}
          {tab === "hooks" && <Webhooks d={d} reload={o.reload} />}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ what the connected apps say now
function LiveStrip({ d }: { d: IntegrationsOverview }) {
  const weather = d.integrations.find((i) => i.kind === "weather" && i.latest?.current);
  const fx = d.integrations.find((i) => i.kind === "fx" && i.latest?.rates);
  const upcoming = d.channelBookings.filter((b) => b.summary === "reserved").slice(0, 5);
  if (!weather && !fx && !upcoming.length) return null;
  return (
    <div className="intg-live mb-5 grid gap-4 md:grid-cols-3">
      {weather?.latest?.current && (
        <Card className="intg-weather p-4">
          <p className="flex items-center gap-2 text-[12px] font-semibold text-mute"><CloudSun className="size-4" />Weather{weather.latest.place ? ` · ${weather.latest.place}` : ""}</p>
          <p className="mt-2 text-[28px] font-semibold leading-none">{Math.round(weather.latest.current.temperatureC)} °C</p>
          <p className="mt-1 text-[13.5px] text-fg/80">{weather.latest.current.words}{weather.latest.current.windKmh != null ? ` · wind ${Math.round(weather.latest.current.windKmh)} km/h` : ""}</p>
          <ul className="mt-3 grid gap-1 text-[13px] text-fg/85">
            {(weather.latest.days || []).map((x) => (
              <li key={x.day} className="flex justify-between gap-2"><span>{dayText(x.day)}</span><span className="text-mute">{x.words}{x.sunHours != null ? ` · ${x.sunHours} h sun` : ""}</span><span>{x.minC != null ? Math.round(x.minC) : "–"}–{x.maxC != null ? Math.round(x.maxC) : "–"} °C</span></li>
            ))}
          </ul>
        </Card>
      )}
      {fx?.latest?.rates && (
        <Card className="intg-fx p-4">
          <p className="text-[12px] font-semibold text-mute">Exchange rates</p>
          <ul className="mt-2 grid gap-1.5 text-[14px]">
            {Object.entries(fx.latest.rates).map(([cur, r]) => <li key={cur} className="flex justify-between"><span>1 {cur}</span><span className="font-semibold">{r.base1.toLocaleString("en-GB", { maximumFractionDigits: 2 })} {fx.latest!.base}</span></li>)}
          </ul>
          {fx.latestAt && <p className="mt-2 text-[12px] text-mute">Updated {when(fx.latestAt)}</p>}
        </Card>
      )}
      {upcoming.length > 0 && (
        <Card className="intg-channel p-4">
          <p className="flex items-center gap-2 text-[12px] font-semibold text-mute"><CalendarDays className="size-4" />From booking channels</p>
          <ul className="mt-2 grid gap-1.5 text-[13.5px]">
            {upcoming.map((b) => <li key={b.id} className="flex justify-between gap-2"><span>{b.roomNumber ? `Room ${b.roomNumber}` : "Event"}</span><span className="text-mute">{dayText(b.startsOn)} – {dayText(b.endsOn)}</span></li>)}
          </ul>
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ connected apps
function statusPill(i: Integration) {
  if (!i.enabled) return <StatusPill tone="mute">Off</StatusPill>;
  if (i.status === "ok") return <StatusPill tone="green">Working</StatusPill>;
  if (i.status === "error") return <StatusPill tone="red">Problem</StatusPill>;
  return <StatusPill tone="amber">Not run yet</StatusPill>;
}
function Connected({ d, reload, onAdd }: { d: IntegrationsOverview; reload: () => Promise<void>; onAdd: () => void }) {
  const now = useNow(30000);
  return (
    <>
      <LiveStrip d={d} />
      {d.integrations.length === 0 ? (
        <Empty icon={<Plug className="size-6" />}>{d.canManage ? <>No apps connected yet. <button className="cursor-pointer text-gold underline" onClick={onAdd}>Add one</button>: weather, exchange rates, booking channels or any app with a JSON address.</> : "No apps connected yet. An admin can connect weather, exchange rates, booking channels and other apps."}</Empty>
      ) : (
        <div className="grid gap-3">
          {d.integrations.map((i) => <IntegrationCard key={i.id} i={i} canManage={d.canManage} reload={reload} now={now} />)}
        </div>
      )}
    </>
  );
}
function IntegrationCard({ i, canManage, reload, now }: { i: Integration; canManage: boolean; reload: () => Promise<void>; now: number }) {
  const toast = useToast();
  const [runs, setRuns] = useState<IntegrationRun[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const cfg = i.config as Record<string, string>;
  const detail = i.kind === "unifi_ppsk" ? `${(i.config.rooms as unknown[] || []).length} rooms · site ${cfg.site}${i.latest?.ssid ? ` · ${i.latest.ssid}` : ""}` : i.kind === "ical" ? (cfg.roomNumber ? `Room ${cfg.roomNumber} · ${CHANNELS.find((c) => c[0] === cfg.channel)?.[1] || "channel"}` : "Calendar") : i.kind === "fx" ? `${cfg.base} against ${(i.config.symbols as string[] || []).join(", ")}` : i.kind === "weather" ? `${cfg.latitude}, ${cfg.longitude}` : `${(i.config.fields as unknown[] || []).length} values`;
  return (
    <Card className="intg-item p-4" data-id={i.id} data-kind={i.kind} data-status={i.enabled ? i.status : "off"}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[15.5px] font-semibold">{i.name}</p>
          <p className="text-[13px] text-mute">{KIND_LABEL[i.kind]} · {detail} · every {i.everyMin >= 60 ? `${i.everyMin / 60} h` : `${i.everyMin} min`}</p>
        </div>
        {statusPill(i)}
      </div>
      <p className="mt-2 text-[13.5px] text-fg/85">
        {i.status === "error" && i.enabled ? <span className="intg-error text-red">{i.lastError}</span> : i.lastNote || "—"}
        <span className="text-mute"> · last update {ago(i.lastOkAt, now)}</span>
      </p>
      {i.kind === "json" && i.latest?.values && (
        <dl className="intg-values mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13.5px]">
          {Object.entries(i.latest.values).map(([k, v]) => <FragmentRow key={k} k={k} v={v == null ? "not found" : String(v)} />)}
        </dl>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {canManage && <AsyncButton size="sm" className="intg-run" onClick={async () => { try { const r = await post<{ run: { ok: boolean; note: string } }>(`/v1/integrations/${i.id}/run`); await reload(); toast(r.run.ok ? `Updated: ${r.run.note}` : `Still failing: ${r.run.note}`, !r.run.ok); } catch (x) { toast(errText(x), true); } }}><Play className="size-4" />Update now</AsyncButton>}
        {canManage && <AsyncButton size="sm" variant="ghost" className="intg-toggle" onClick={async () => { try { await post(`/v1/integrations/${i.id}`, { enabled: !i.enabled }); await reload(); toast(i.enabled ? "Switched off" : "Switched on"); } catch (x) { toast(errText(x), true); } }}>{i.enabled ? "Switch off" : "Switch on"}</AsyncButton>}
        <AsyncButton size="sm" variant="ghost" className="intg-history" onClick={async () => { try { setRuns(runs ? null : (await get<{ runs: IntegrationRun[] }>(`/v1/integrations/${i.id}/runs`)).runs); } catch (x) { toast(errText(x), true); } }}>{runs ? "Hide history" : "History"}</AsyncButton>
        {canManage && !confirm && <Button size="sm" variant="ghost" className="intg-remove" onClick={() => setConfirm(true)}><Trash2 className="size-4" />Remove</Button>}
      </div>
      {confirm && (
        <div className="mt-3 rounded-xl border border-amber/35 bg-amber/[0.07] p-3.5">
          <p className="text-[13.5px]">Remove {i.name}? Its saved address, history{i.kind === "ical" ? " and the bookings it brought in" : ""}{i.kind === "unifi_ppsk" ? " and the room keys (taken off the controller first)" : ""} are deleted.</p>
          <div className="mt-3 flex gap-2">
            <AsyncButton className="intg-remove-confirm" onClick={async () => { try { const r = await post<{ keysLeft?: boolean }>(`/v1/integrations/${i.id}/remove`); await reload(); toast(r.keysLeft ? `${i.name} removed. The controller could not be reached: remove Maiki's room keys there by hand.` : `${i.name} removed`, !!r.keysLeft); } catch (x) { toast(errText(x), true); } }}>Yes, remove</AsyncButton>
            <Button variant="ghost" onClick={() => setConfirm(false)}>Keep it</Button>
          </div>
        </div>
      )}
      {runs && (
        <ul className="intg-runs mt-3 grid gap-1 text-[13px]">
          {runs.length === 0 && <li className="text-mute">No runs yet.</li>}
          {runs.map((r) => <li key={r.id} className="flex flex-wrap gap-x-3"><span className={r.ok ? "text-green" : "text-red"}>{r.ok ? "OK" : "Failed"}</span><span className="text-mute">{when(r.startedAt)} · {r.ms} ms · {r.via === "schedule" ? "on schedule" : r.via === "manual" ? "update now" : r.via === "stay" ? "after a check-in or check-out" : "first try"}</span><span>{r.note}</span></li>)}
        </ul>
      )}
    </Card>
  );
}
const FragmentRow = ({ k, v }: { k: string; v: string }) => (<><dt className="text-mute">{k}</dt><dd className="font-semibold">{v}</dd></>);

// ------------------------------------------------------------------ adding an app
function AddApp({ d, reload, preset, setPreset, done, goTab }: { d: IntegrationsOverview; reload: () => Promise<void>; preset: CatalogueEntry | null; setPreset: (c: CatalogueEntry | null) => void; done: () => void; goTab: (t: Tab) => void }) {
  const groups = useMemo(() => {
    const m = new Map<string, CatalogueEntry[]>();
    for (const c of d.catalogue) m.set(c.category, [...(m.get(c.category) || []), c]);
    return [...m.entries()];
  }, [d.catalogue]);
  if (preset?.kind) return <AddForm entry={preset} reload={reload} cancel={() => setPreset(null)} done={done} />;
  return (
    <div className="intg-catalogue grid gap-6">
      {groups.map(([cat, list]) => (
        <section key={cat}>
          <SectionTitle className="tracking-[0.16em]">{cat}</SectionTitle>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {list.map((c) => (
              <Card key={c.label} className="intg-entry flex flex-col p-4" data-kind={c.kind || c.connect}>
                <p className="text-[15px] font-semibold">{c.label}</p>
                <p className="mt-1 flex-1 text-[13.5px] leading-relaxed text-fg/80">{c.about}</p>
                <div className="mt-3">
                  {c.kind ? <Button size="sm" className="intg-connect" onClick={() => setPreset(c)}><Plus className="size-4" />Connect</Button>
                    : <Button size="sm" variant="ghost" className="intg-connect" onClick={() => goTab(c.connect === "webhook" ? "hooks" : "keys")}>{c.connect === "webhook" ? "Set up a webhook" : c.connect === "calendar" ? "Make a calendar key" : "Make an API key"}</Button>}
                </div>
              </Card>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function AddForm({ entry, reload, cancel, done }: { entry: CatalogueEntry; reload: () => Promise<void>; cancel: () => void; done: () => void }) {
  const toast = useToast();
  const { pid } = usePortal();
  const kind = entry.kind!;
  const [name, setName] = useState(entry.label === "Team calendar" ? "Team calendar" : entry.label);
  const [lat, setLat] = useState(""); const [lon, setLon] = useState(""); const [place, setPlace] = useState("");
  const [base, setBase] = useState("KES"); const [symbols, setSymbols] = useState("USD, EUR, GBP");
  const [channel, setChannel] = useState(entry.preset?.channel || "booking"); const [room, setRoom] = useState("");
  const [url, setUrl] = useState(""); const [token, setToken] = useState("");
  const [fields, setFields] = useState<{ label: string; path: string }[]>([{ label: "", path: "" }]);
  const [site, setSite] = useState("default"); const [wlanId, setWlanId] = useState(""); const [roomMap, setRoomMap] = useState(""); const [cert, setCert] = useState("");
  const [error, setError] = useState("");
  const submit = async () => {
    setError("");
    const config: Record<string, unknown> =
      kind === "weather" ? { latitude: Number(lat), longitude: Number(lon), place }
      : kind === "fx" ? { base: base.trim().toUpperCase(), symbols: symbols.split(/[,\s]+/).filter(Boolean) }
      : kind === "ical" ? { channel, roomNumber: channel === "calendar" ? "" : room.trim() }
      : kind === "unifi_ppsk" ? { site: site.trim(), wlanId: wlanId.trim(), rooms: roomMap, certSha256: cert.trim() }
      : { fields: fields.filter((f) => f.label || f.path) };
    try {
      const r = await post<{ integration: Integration; firstRun: { ok: boolean; note: string } }>(`/v1/properties/${pid}/integrations`, { kind, name, config, ...(kind === "ical" || kind === "json" || kind === "unifi_ppsk" ? { url } : {}), ...((kind === "json" || kind === "unifi_ppsk") && token ? { token } : {}) });
      await reload();
      toast(r.firstRun.ok ? `${r.integration.name} connected: ${r.firstRun.note}` : `${r.integration.name} saved, but the first try failed: ${r.firstRun.note}`, !r.firstRun.ok);
      done();
    } catch (x) { setError(errText(x)); }
  };
  const row = (label: string, el: ReactNode, hint?: string) => <div><Label>{label}</Label>{el}{hint && <p className="mt-1 text-[12.5px] text-mute">{hint}</p>}</div>;
  return (
    <Card className="intg-add-form max-w-2xl p-5" data-kind={kind}>
      <SectionTitle className="tracking-[0.16em]">Connect: {entry.label}</SectionTitle>
      <p className="mb-4 text-[13.5px] text-fg/80">{entry.about}</p>
      <div className="grid gap-3.5">
        {row("Name", <Input className="intg-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />)}
        {kind === "weather" && <div className="grid gap-3 sm:grid-cols-3">
          {row("Latitude", <Input className="intg-lat" inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} placeholder="-1.2921" />)}
          {row("Longitude", <Input className="intg-lon" inputMode="decimal" value={lon} onChange={(e) => setLon(e.target.value)} placeholder="36.8219" />)}
          {row("Place (optional)", <Input value={place} onChange={(e) => setPlace(e.target.value)} placeholder="Kilimani" maxLength={60} />)}
        </div>}
        {kind === "weather" && <p className="-mt-1 text-[12.5px] text-mute">Find them on a map app: press and hold on the property to see its latitude and longitude.</p>}
        {kind === "fx" && <div className="grid gap-3 sm:grid-cols-[120px_1fr]">
          {row("Your currency", <Input className="intg-base" value={base} onChange={(e) => setBase(e.target.value)} maxLength={3} />)}
          {row("Show rates for", <Input className="intg-symbols" value={symbols} onChange={(e) => setSymbols(e.target.value)} />, "Three-letter codes, separated by commas.")}
        </div>}
        {kind === "ical" && <>
          <div className="grid gap-3 sm:grid-cols-2">
            {row("From", <Select className="intg-channel-pick" value={channel} onChange={(e) => setChannel(e.target.value)}>{CHANNELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>)}
            {channel !== "calendar" && row("Room number", <Input className="intg-room" value={room} onChange={(e) => setRoom(e.target.value)} placeholder="109" maxLength={20} />, "The Maiki room this listing is. Double bookings with Maiki stays are raised at once.")}
          </div>
          {row("Calendar address (.ics)", <Input className="intg-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/calendar.ics" autoComplete="off" />,
            channel === "airbnb" ? "Airbnb: Listing → Availability → Connect calendars → Export calendar." : channel === "booking" ? "Booking.com extranet: Rates & availability → Sync calendars → Export." : channel === "calendar" ? "Google Calendar: Settings → the calendar → Secret address in iCal format." : "The channel's export (iCal) link. It is saved sealed and never shown again.")}
        </>}
        {kind === "unifi_ppsk" && <>
          {row("Controller address", <Input className="intg-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://192.168.1.1" autoComplete="off" />, "The UniFi console on the property's own network (Dream Machine, Cloud Gateway or Cloud Key). Saved sealed and never shown again.")}
          {row("API key", <Input className="intg-token" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />, "Made on the console under Settings → Control Plane → Integrations. Saved sealed.")}
          <div className="grid gap-3 sm:grid-cols-[160px_1fr]">
            {row("Site", <Input className="intg-site" value={site} onChange={(e) => setSite(e.target.value)} maxLength={40} />, "Usually default.")}
            {row("Guest Wi-Fi network ID", <Input className="intg-wlan" value={wlanId} onChange={(e) => setWlanId(e.target.value)} placeholder="64f0c2a1b2c3d4e5f6a7b8c9" maxLength={24} autoComplete="off" />, "The guest Wi-Fi with private pre-shared keys switched on.")}
          </div>
          {row("Rooms and their networks", <Textarea className="intg-rooms font-mono" rows={5} value={roomMap} onChange={(e) => setRoomMap(e.target.value)} placeholder={"204 = 64f0c2a1b2c3d4e5f6a7b8d0\n205 = 64f0c2a1b2c3d4e5f6a7b8d1"} />, "One room a line: the room number, then the ID of that room's own network (VLAN), the one its TV is on.")}
          {row("Certificate fingerprint (optional)", <Input className="intg-cert font-mono" value={cert} onChange={(e) => setCert(e.target.value)} placeholder="SHA-256, 64 letters and digits" autoComplete="off" />, "When given, Maiki talks only to the console with this certificate.")}
          <p className="text-[12.5px] text-mute">Maiki makes a key when a guest checks in and removes it at check-out, every 5 minutes and straight after each stay change. Keys you added on the console yourself are left alone. See the guide “Guests cast their own apps”.</p>
        </>}
        {kind === "json" && <>
          {row("Address", <Input className="intg-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.example.com/v1/status" autoComplete="off" />, "Must answer in JSON. Saved sealed and never shown again.")}
          {row("Token (optional)", <Input className="intg-token" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />, "Sent as Authorization: Bearer …")}
          <div>
            <Label>Values to keep</Label>
            <div className="grid gap-2">
              {fields.map((f, n) => (
                <div key={n} className="grid grid-cols-[1fr_1.4fr_auto] gap-2">
                  <Input className="intg-field-label" value={f.label} placeholder="Label, e.g. Price" onChange={(e) => setFields(fields.map((x, i) => (i === n ? { ...x, label: e.target.value } : x)))} maxLength={40} />
                  <Input className="intg-field-path" value={f.path} placeholder="Path, e.g. data.price" onChange={(e) => setFields(fields.map((x, i) => (i === n ? { ...x, path: e.target.value } : x)))} />
                  <Button size="sm" variant="ghost" aria-label="Remove this value" onClick={() => setFields(fields.length > 1 ? fields.filter((_, i) => i !== n) : [{ label: "", path: "" }])}><Trash2 className="size-4" /></Button>
                </div>
              ))}
              {fields.length < 20 && <Button size="sm" variant="ghost" onClick={() => setFields([...fields, { label: "", path: "" }])}><Plus className="size-4" />Another value</Button>}
            </div>
          </div>
        </>}
        {error && <p className="intg-form-error text-[13.5px] text-red" role="alert">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <AsyncButton className="intg-save" onClick={submit}><Plug className="size-4" />Connect and fetch now</AsyncButton>
          <Button variant="ghost" onClick={cancel}>Back</Button>
        </div>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ API keys and the calendar feed
function ApiKeys({ d, reload }: { d: IntegrationsOverview; reload: () => Promise<void> }) {
  const toast = useToast();
  const { pid } = usePortal();
  const now = useNow(30000);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["rooms.read"]);
  const [made, setMade] = useState<{ key: string; scopes: string[] } | null>(null);
  const [error, setError] = useState("");
  const origin = window.location.origin;
  const live = d.apiKeys.filter((k) => !k.revokedAt);
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[1.1fr_1fr]">
      <Card className="apikey-new p-5">
        <SectionTitle className="tracking-[0.16em]">New API key</SectionTitle>
        <p className="mb-3 text-[13.5px] text-fg/80">For an accounting link (QuickBooks, Xero, Zoho Books through Zapier or Make), a dashboard or another system. A key can only read what you tick, only at this property, and never guest names or phone numbers.</p>
        {made ? (
          <div className="apikey-secret rounded-xl border border-gold/35 bg-gold/[0.06] p-4">
            <p className="flex items-center gap-2 text-[14px] font-semibold text-gold"><KeyRound className="size-4" />The key. It is shown only now.</p>
            <code className="mt-2 block break-all rounded-lg bg-abyss/60 p-3 font-mono text-[13px]">{made.key}</code>
            {made.scopes.includes("calendar.read") && <>
              <p className="mt-3 text-[13px] text-fg/85">Calendar link for Google Calendar or Outlook (Add calendar → From URL):</p>
              <code className="apikey-calendar mt-1 block break-all rounded-lg bg-abyss/60 p-3 font-mono text-[12.5px]">{`${origin}/v1/open/calendar.ics?key=${made.key}`}</code>
              <p className="mt-1 text-[12.5px] text-mute">Add <code>&amp;room=109</code> for one room that only says Not available, for a booking channel to import and block those dates.</p>
            </>}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => copy(made.key, toast, "Key")}><Copy className="size-4" />Copy key</Button>
              {made.scopes.includes("calendar.read") && <Button size="sm" variant="ghost" onClick={() => copy(`${origin}/v1/open/calendar.ics?key=${made.key}`, toast, "Calendar link")}><Link2 className="size-4" />Copy calendar link</Button>}
              <Button size="sm" variant="ghost" onClick={() => setMade(null)}>I have saved it</Button>
            </div>
          </div>
        ) : (
          <div className="grid gap-3">
            <div><Label>Name</Label><Input className="apikey-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Accounting (Zapier)" maxLength={80} /></div>
            <fieldset className="grid gap-2"><legend className="mb-1 text-[13px] font-semibold">It may read</legend>
              {Object.entries(d.scopes).map(([k, label]) => (
                <label key={k} className="flex items-start gap-2 text-[13.5px]">
                  <input type="checkbox" className="apikey-scope mt-0.5" data-scope={k} checked={scopes.includes(k)} onChange={(e) => setScopes(e.target.checked ? [...scopes, k] : scopes.filter((s) => s !== k))} />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
            {error && <p className="text-[13.5px] text-red" role="alert">{error}</p>}
            <div><AsyncButton className="apikey-make" onClick={async () => { setError(""); try { const r = await post<{ key: string; apiKey: ApiKeyRow }>(`/v1/properties/${pid}/api-keys`, { name, scopes }); await reload(); setMade({ key: r.key, scopes: r.apiKey.scopes }); setName(""); toast("Key made: copy it now"); } catch (x) { setError(errText(x)); } }}><KeyRound className="size-4" />Make the key</AsyncButton></div>
          </div>
        )}
        <details className="mt-4 text-[13px] text-fg/80"><summary className="cursor-pointer font-semibold">What other apps can call</summary>
          <ul className="mt-2 grid gap-1 font-mono text-[12.5px]">
            <li>GET {origin}/v1/open/rooms</li><li>GET {origin}/v1/open/occupancy</li><li>GET {origin}/v1/open/bookings?from=2027-01-01&amp;to=2027-01-31</li>
            <li>GET {origin}/v1/open/tickets?since=2027-01-01</li><li>GET {origin}/v1/open/invoices?since=2027-01-01</li><li>GET {origin}/v1/open/calendar.ics?key=…</li>
          </ul>
          <p className="mt-2">Send the key as <code>Authorization: Bearer mk_…</code>. At most 120 calls a minute per key.</p>
        </details>
      </Card>
      <Card className="apikey-list p-5">
        <SectionTitle className="tracking-[0.16em]">Keys in use</SectionTitle>
        {live.length === 0 ? <p className="text-[13.5px] text-mute">No keys yet.</p> : (
          <ul className="grid gap-3">
            {live.map((k) => (
              <li key={k.id} className="apikey-row rounded-xl border border-edge/10 p-3" data-id={k.id}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">{k.name} <code className="ml-1 text-[12px] text-mute">{k.prefix}…</code></p>
                  <AsyncButton size="sm" variant="ghost" className="apikey-revoke" onClick={async () => { try { await post(`/v1/integrations/api-keys/${k.id}/revoke`); await reload(); toast(`${k.name} revoked: it stops working at once`); } catch (x) { toast(errText(x), true); } }}>Revoke</AsyncButton>
                </div>
                <p className="mt-1 text-[12.5px] text-mute">{k.scopes.join(", ")} · used {k.uses} time{k.uses === 1 ? "" : "s"}{k.lastUsedAt ? `, last ${ago(k.lastUsedAt, now)} from ${k.lastIp}` : ""}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ webhooks
function Webhooks({ d, reload }: { d: IntegrationsOverview; reload: () => Promise<void> }) {
  const toast = useToast();
  const { pid } = usePortal();
  const now = useNow(30000);
  const [name, setName] = useState(""); const [format, setFormat] = useState<WebhookFormat>("slack"); const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["ticket.created", "guest.request", "booking.clash"]);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState("");
  const hint: Record<WebhookFormat, string> = {
    slack: "Slack: Apps → Incoming Webhooks → Add to a channel; the address starts https://hooks.slack.com/",
    teams: "Teams: the channel → Workflows → Post to a channel when a webhook request is received.",
    google_chat: "Google Chat: the space → Apps & integrations → Webhooks; starts https://chat.googleapis.com/",
    discord: "Discord: Channel settings → Integrations → Webhooks → Copy webhook URL.",
    maiki: "Zapier (Catch Hook), Make (Custom webhook), n8n or your own system. Each call is signed so the other app can check it came from here.",
  };
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[1.1fr_1fr]">
      <Card className="webhook-new p-5">
        <SectionTitle className="tracking-[0.16em]">New webhook</SectionTitle>
        <p className="mb-3 text-[13.5px] text-fg/80">Tell a team channel or another app the moment something happens. Only numbers, rooms and states are sent: never guest names or what anyone wrote.</p>
        {secret ? (
          <div className="webhook-secret rounded-xl border border-gold/35 bg-gold/[0.06] p-4">
            <p className="flex items-center gap-2 text-[14px] font-semibold text-gold"><KeyRound className="size-4" />The signing secret. It is shown only now.</p>
            <code className="mt-2 block break-all rounded-lg bg-abyss/60 p-3 font-mono text-[13px]">{secret}</code>
            <p className="mt-2 text-[12.5px] text-fg/80">The other app checks <code>X-Maiki-Signature: v1=HMAC-SHA256(secret, timestamp + "." + body)</code> with <code>X-Maiki-Timestamp</code>.</p>
            <div className="mt-3 flex gap-2"><Button size="sm" onClick={() => copy(secret, toast, "Secret")}><Copy className="size-4" />Copy</Button><Button size="sm" variant="ghost" onClick={() => setSecret(null)}>I have saved it</Button></div>
          </div>
        ) : (
          <div className="grid gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label>Name</Label><Input className="webhook-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Front office channel" maxLength={80} /></div>
              <div><Label>Send to</Label><Select className="webhook-format" value={format} onChange={(e) => setFormat(e.target.value as WebhookFormat)}>{d.formats.map((f) => <option key={f} value={f}>{FORMAT_LABEL[f]}</option>)}</Select></div>
            </div>
            <div><Label>Webhook address</Label><Input className="webhook-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" autoComplete="off" /><p className="mt-1 text-[12.5px] text-mute">{hint[format]}</p></div>
            <fieldset className="grid gap-1.5 sm:grid-cols-2"><legend className="mb-1 text-[13px] font-semibold">Send when</legend>
              {Object.entries(d.events).map(([k, label]) => (
                <label key={k} className="flex items-start gap-2 text-[13.5px]"><input type="checkbox" className="webhook-event mt-0.5" data-event={k} checked={events.includes(k)} onChange={(e) => setEvents(e.target.checked ? [...events, k] : events.filter((x) => x !== k))} /><span>{label}</span></label>
              ))}
            </fieldset>
            {error && <p className="webhook-error text-[13.5px] text-red" role="alert">{error}</p>}
            <div><AsyncButton className="webhook-make" onClick={async () => { setError(""); try { const r = await post<{ webhook: WebhookRow; secret: string | null }>(`/v1/properties/${pid}/webhooks`, { name, format, url, events }); await reload(); setUrl(""); setName(""); if (r.secret) setSecret(r.secret); toast(`${r.webhook.name} added: send a test to check it`); } catch (x) { setError(errText(x)); } }}><Webhook className="size-4" />Add the webhook</AsyncButton></div>
          </div>
        )}
      </Card>
      <Card className="webhook-list p-5">
        <SectionTitle className="tracking-[0.16em]">Webhooks</SectionTitle>
        {d.webhooks.length === 0 ? <p className="text-[13.5px] text-mute">None yet.</p> : (
          <ul className="grid gap-3">
            {d.webhooks.map((w) => (
              <li key={w.id} className="webhook-row rounded-xl border border-edge/10 p-3" data-id={w.id} data-on={w.enabled ? "1" : "0"}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">{w.name} <span className="ml-1 text-[12px] font-normal text-mute">{FORMAT_LABEL[w.format]} · {w.host}</span></p>
                  {w.enabled ? (w.fails > 0 ? <StatusPill tone="amber">{w.fails} failed</StatusPill> : <StatusPill tone="green">On</StatusPill>) : <StatusPill tone="red">Paused</StatusPill>}
                </div>
                <p className="mt-1 text-[12.5px] text-mute">{w.events.map((e) => d.events[e] || e).join(" · ")}</p>
                {w.pausedReason && <p className="mt-1 text-[12.5px] text-red">{w.pausedReason}</p>}
                {w.lastAt && <p className="mt-1 text-[12.5px] text-mute">Last sent {ago(w.lastAt, now)}{w.lastStatus ? ` (answer ${w.lastStatus})` : ""}</p>}
                <div className="mt-2 flex flex-wrap gap-2">
                  <AsyncButton size="sm" className="webhook-test" onClick={async () => { try { const r = await post<{ result: { ok: boolean; error: string } }>(`/v1/integrations/webhooks/${w.id}/test`); await reload(); toast(r.result.ok ? "Test sent: check the channel" : `The test failed: ${r.result.error}`, !r.result.ok); } catch (x) { toast(errText(x), true); } }}>Send a test</AsyncButton>
                  <AsyncButton size="sm" variant="ghost" className="webhook-toggle" onClick={async () => { try { await post(`/v1/integrations/webhooks/${w.id}`, { enabled: !w.enabled }); await reload(); } catch (x) { toast(errText(x), true); } }}>{w.enabled ? "Pause" : "Switch on"}</AsyncButton>
                  <AsyncButton size="sm" variant="ghost" className="webhook-remove" onClick={async () => { try { await post(`/v1/integrations/webhooks/${w.id}/remove`); await reload(); toast(`${w.name} removed`); } catch (x) { toast(errText(x), true); } }}><Trash2 className="size-4" />Remove</AsyncButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
