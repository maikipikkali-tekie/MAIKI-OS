// Maiki Vision: the property's CCTV. A wall of live cameras (1, 4 or 9 at a time, by zone), one camera large with its
// recent events and a snapshot button, everything the cameras saw (people, vehicles, people after hours, cameras going
// offline) to acknowledge or turn into a ticket, the cameras and their health, and who watched what.
// Pictures come through the Maiki server with the sign-in (camera addresses and passwords never reach the browser),
// and every look at a camera is written to the viewing log.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Camera as CameraIcon, CarFront, CheckCheck, Cctv, Eye, Film, Footprints, Grid2x2, Grid3x3, HardDrive, Maximize2, Moon, Pause, Play, Plus, Rewind, Save, ScanLine, Server, ShieldX, Square, Ticket, User, VideoOff, Wifi, WifiOff } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { Camera, CameraBrand, CameraBrandId, CameraConnection, CameraEvent, CameraEventKind, CameraProbe, CameraView, CameraZone, ClipInfo, PlaybackInfo, Recordings, SiteRelay, VisionOverview } from "../../api/types";
import { LiveCamera, Playback, Timeline, clock } from "../../components/livevideo";
import { ChartCard, Nothing, SimpleTable, Stat, download } from "../../components/charts";
import { CineCard, EditPanel, EditSection, Rail, SaveBar, Sheet, TwoStep, reducedMotion, tint, useFrame } from "../../components/cinema";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Chip, Empty, Freshness, Input, Label, LoadError, Loading, Note, PageHeader, Select, StatusPill } from "../../components/ui";
import { useAsync, useNow } from "../../hooks";
import { cx } from "../../lib/format";
import { usePortal } from "./context";

export const ZONE: Record<CameraZone, string> = {
  entrance: "Entrance", reception: "Reception", lobby: "Lobby", corridor: "Corridor", stairs: "Stairs", lift: "Lift", parking: "Parking", gate: "Gate", perimeter: "Perimeter",
  pool: "Pool", restaurant: "Restaurant", bar: "Bar", gym: "Gym", kitchen: "Kitchen", store: "Store room", back_office: "Back office", server_room: "Server room", other: "Other",
};
const ZONES = Object.keys(ZONE) as CameraZone[];
const EVENT: Record<CameraEventKind, [string, ReactNode]> = {
  motion: ["Movement", <Footprints className="size-4 text-mute" />], person: ["People", <User className="size-4 text-aqua" />], vehicle: ["Vehicle", <CarFront className="size-4 text-aqua" />],
  after_hours: ["After hours", <Moon className="size-4 text-red-soft" />], offline: ["Camera offline", <WifiOff className="size-4 text-amber" />], online: ["Camera back", <Wifi className="size-4 text-green" />],
  snapshot: ["Snapshot", <CameraIcon className="size-4 text-gold" />],
  line: ["Line crossed", <ScanLine className="size-4 text-amber" />], tamper: ["Tampering", <ShieldX className="size-4 text-red-soft" />],
  storage: ["Relay storage", <HardDrive className="size-4 text-amber" />], recording_stopped: ["Not recording", <VideoOff className="size-4 text-red-soft" />],
};
/** A camera on the site relay with no snapshot address: it has live video, but no still pictures for the wall. */
const videoOnly = (c: Camera) => c.source !== "simulated" && !!c.streamPath && !c.host;
const KINDS: Camera["kind"][] = ["dome", "bullet", "turret", "ptz", "fisheye", "doorbell"];
const KIND_LABEL: Record<Camera["kind"], string> = { dome: "Dome", bullet: "Bullet", turret: "Turret", ptz: "Pan-tilt-zoom", fisheye: "Fisheye (360°)", doorbell: "Doorbell" };
const STATUS: Record<Camera["status"], { tone: "green" | "red" | "mute"; label: string }> = { online: { tone: "green", label: "Live" }, offline: { tone: "red", label: "Offline" }, unknown: { tone: "mute", label: "Checking" } };
const RECORDING: Record<Camera["recording"], { short: string; long: string }> = { continuous: { short: "Recording", long: "all the time" }, motion: { short: "Records on movement", long: "on movement" }, off: { short: "Not recording", long: "off" } };
const ticketLink = (id: string, number: string | null) => <a className="underline decoration-dotted underline-offset-2" href={`#/ticket/${id}`}>ticket {number || "raised"}</a>;
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Africa/Nairobi" });
const ago = (iso: string | null, now: number) => { if (!iso) return "never"; const s = Math.max(0, (now - Date.parse(iso)) / 1000); return s < 60 ? `${Math.round(s)} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : when(iso); };

type Tab = "live" | "events" | "cameras" | "views";

export function VisionPage() {
  const { pid, propertyName } = usePortal();
  const o = useAsync(() => get<VisionOverview>(`/v1/properties/${pid}/vision`), [pid], { refreshOnFocus: true, live: (e) => e.type === "vision" && e.propertyId === pid });
  const [tab, setTab] = useState<Tab>("live");
  const d = o.data;
  const tabs: [Tab, string][] = [["live", "Live"], ...(d?.can.events ? [["events", "Events"] as [Tab, string]] : []), ["cameras", "Cameras"], ...(d?.can.setup ? [["views", "Viewing log"] as [Tab, string]] : [])];
  return (
    <div className="vision">
      <PageHeader eyebrow="Maiki Vision" title="CCTV" sub={`${propertyName || "This property"}${d ? ` · ${d.cameras.length} cameras · ${d.online} live${d.offline ? ` · ${d.offline} offline` : ""}` : ""}`}
        actions={<span className="flex items-center gap-2">{d && d.needsAttention ? <StatusPill tone="red" pulse className="vision-attention">{d.needsAttention} to check</StatusPill> : null}<Freshness at={o.updatedAt} onRefresh={o.reload} loading={o.loading} /></span>} />
      <div className="mb-5 inline-flex rounded-lg border border-edge/10 bg-abyss/40 p-1" role="tablist">
        {tabs.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} data-tab={k} onClick={() => setTab(k)}
            className={cx("cursor-pointer whitespace-nowrap rounded-md px-3.5 py-1.5 text-[13px] font-semibold transition", tab === k ? "bg-gold text-ink" : "text-mute hover:text-fg")}>{label}</button>
        ))}
      </div>
      {!d ? (o.error != null ? <LoadError error={o.error} /> : <Loading label="Connecting to the cameras…" />) : (
        <>
          {d.simulated && <Note className="mb-4">Demo cameras: pictures and events are simulated until real cameras are added under Cameras.</Note>}
          {tab === "live" && <Live d={d} />}
          {tab === "events" && d.can.events && <Events d={d} />}
          {tab === "cameras" && <Cameras d={d} reload={o.reload} />}
          {tab === "views" && d.can.setup && <Views />}
        </>
      )}
    </div>
  );
}

function CamTile({ cam, everyMs, onOpen, big }: { cam: Camera; everyMs: number; onOpen?: () => void; big?: boolean }) {
  const f = useFrame(videoOnly(cam) ? null : `/v1/vision/cameras/${cam.id}/frame`, everyMs);
  return (
    <div className={cx("cam-tile", onOpen && "cursor-pointer")} onClick={onOpen} data-camera={cam.id} role={onOpen ? "button" : undefined} tabIndex={onOpen ? 0 : undefined}
      onKeyDown={(e) => { if (onOpen && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(); } }} aria-label={onOpen ? `Open ${cam.name}` : undefined}>
      {videoOnly(cam) ? <div className="cam-off"><Play className="mr-1 inline size-4" />{cam.status === "offline" ? "Offline" : "Live video: open to watch"}</div>
        : f.src && !f.err ? <img src={f.src} alt={`${cam.name} live`} /> : <div className="cam-off">{f.err || "Connecting…"}</div>}
      <div className={cx("cam-label", big && "text-sm")}>
        <span className="truncate">{cam.source === "simulated" ? "" : <><b>{String(cam.index).padStart(2, "0")}</b> {cam.name}</>}</span>
        <span className="flex items-center gap-1.5">{cam.recording !== "off" && <span className="inline-block size-2 rounded-full bg-red" aria-label="Recording" />}{ZONE[cam.zone]}</span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ the wall
function Live({ d }: { d: VisionOverview }) {
  const [layout, setLayout] = useState<1 | 4 | 9>(4);
  const [zone, setZone] = useState<"all" | CameraZone>("all");
  const [page, setPage] = useState(0);
  const [focus, setFocus] = useState<Camera | null>(null);
  const cams = d.cameras.filter((c) => zone === "all" || c.zone === zone);
  const pages = Math.max(1, Math.ceil(cams.length / layout));
  const shown = cams.slice(Math.min(page, pages - 1) * layout, Math.min(page, pages - 1) * layout + layout);
  if (!d.cameras.length) return <Empty icon={<Cctv className="size-8 opacity-60" />}>No cameras yet.{d.can.setup ? " Add them under Cameras." : " An admin can add them."}</Empty>;
  if (focus) return <Focus cam={d.cameras.find((c) => c.id === focus.id) || focus} d={d} onBack={() => setFocus(null)} />;
  const zones = [...new Set(d.cameras.map((c) => c.zone))];
  return (
    <div className="space-y-4">
      <div className="cine-stage vision-cinema">
        <Spotlight d={d} onOpen={(c) => setFocus(c)} />
        <div className="vision-kpis cine-strip">
          <Stat label="Cameras live" value={`${d.online} / ${d.cameras.length}`} note={d.offline ? `${d.offline} offline` : "all answering"} />
          <Stat label="People seen (24 h)" value={d.last24h ? (d.last24h.person + d.last24h.motion).toLocaleString("en-GB") : "–"} note="movement and people events" />
          <Stat label="Vehicles (24 h)" value={d.last24h ? d.last24h.vehicle.toLocaleString("en-GB") : "–"} note="gate and parking" />
          <Stat label="After hours (24 h)" value={d.last24h ? d.last24h.after_hours : "–"} note={`${d.settings.afterFrom} – ${d.settings.afterTo} in watched areas`} />
        </div>
        {d.can.events && <Moments />}
      </div>
      <h3 className="pt-2 text-lg font-semibold">All cameras</h3>
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-edge/10 bg-abyss/40 p-1" role="group" aria-label="Layout">
          {([[1, <Square className="size-4" />], [4, <Grid2x2 className="size-4" />], [9, <Grid3x3 className="size-4" />]] as const).map(([n, icon]) => (
            <button key={n} aria-pressed={layout === n} aria-label={`${n} at a time`} onClick={() => { setLayout(n); setPage(0); }} className={cx("cursor-pointer rounded-md px-2.5 py-1.5", layout === n ? "bg-gold text-ink" : "text-mute hover:text-fg")}>{icon}</button>
          ))}
        </div>
        <Select aria-label="Zone" className="w-44" value={zone} onChange={(e) => { setZone(e.target.value as typeof zone); setPage(0); }}>
          <option value="all">All zones</option>{zones.map((z) => <option key={z} value={z}>{ZONE[z]}</option>)}
        </Select>
        {pages > 1 && <span className="ml-auto flex items-center gap-2 text-sm text-mute">
          <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>{Math.min(page, pages - 1) + 1} / {pages}<Button size="sm" variant="ghost" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</Button>
        </span>}
      </div>
      <div className={cx("vision-wall grid gap-2", layout === 1 ? "grid-cols-1" : layout === 4 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-2 lg:grid-cols-3")}>
        {shown.map((c) => <CamTile key={c.id} cam={c} everyMs={layout === 1 ? 1000 : layout === 4 ? 2000 : 3500} onOpen={() => setFocus(c)} big={layout === 1} />)}
      </div>
      <p className="text-xs text-mute">Pictures refresh every {layout === 1 ? 1 : layout === 4 ? 2 : 3.5} s. Tap a camera to open it. Every view is recorded in the viewing log.</p>
    </div>
  );
}
// ------------------------------------------------------------------ the spotlight: one camera large, patrolling the rest
const two = (n: number) => String(n).padStart(2, "0");
export function Spotlight({ d, onOpen }: { d: VisionOverview; onOpen: (c: Camera) => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const now = useNow(5000);
  const answering = d.cameras.filter((c) => c.status !== "offline");
  const list = answering.length ? answering : d.cameras;
  const [pick, setPick] = useState<string | null>(null);
  const [patrol, setPatrol] = useState(() => !reducedMotion());
  const cam = d.cameras.find((c) => c.id === pick) || list[0];
  const ids = list.map((c) => c.id).join();
  // patrol: a new camera every 8 s, like a guard walking the screens
  useEffect(() => {
    if (!patrol || list.length < 2) return;
    const id = window.setInterval(() => setPick((p) => { const all = ids.split(","); return all[(all.indexOf(p || all[0]) + 1) % all.length]; }), 8000);
    return () => clearInterval(id);
  }, [patrol, ids, list.length]);
  const f = useFrame(cam && !videoOnly(cam) ? `/v1/vision/cameras/${cam.id}/frame` : null, 1000);
  const last = useAsync(() => (d.can.events && cam ? get<{ events: CameraEvent[] }>(`/v1/properties/${pid}/vision/events?camera=${cam.id}&limit=1&kind=motion,person,vehicle,after_hours,snapshot`) : Promise.resolve(null)), [pid, cam?.id]);
  if (!cam) return null;
  const e = last.data?.events[0];
  const snap = async () => { try { await post(`/v1/vision/cameras/${cam.id}/snapshot`, {}); toast("Snapshot saved with the time and your name"); } catch (er) { toast(errText(er), true); } };
  return (
    <section className="cine-billboard vision-spotlight" data-camera={cam.id}>
      <div className="cine-billboard-art">{f.src && !f.err ? <img className="cine-art" src={f.src} alt={`${cam.name} live`} /> : <div className="cine-art grid place-items-center text-sm text-mute">{videoOnly(cam) ? "Live video: open the camera to watch" : f.err || "Connecting…"}</div>}</div>
      <div className="cine-vignette" />
      <div className="cine-billboard-body">
        <div className="cine-live"><span className="cine-dot" />{cam.status === "offline" ? "Offline" : "Live"} · camera {two(cam.index)} · {patrol ? "patrolling" : "held"}</div>
        <h2 className="cine-title">{cam.name}</h2>
        <div className="cine-meta">
          <span>{ZONE[cam.zone]}</span><span className="capitalize">{cam.kind}</span>{cam.resolution && <span className="cine-hd">{cam.resolution}</span>}
          <span className="cine-rating">{RECORDING[cam.recording].short}</span>
          {cam.watchAfterHours && <span>Watched {d.settings.afterFrom} – {d.settings.afterTo}</span>}
        </div>
        {e && <p className="cine-desc">Last: {EVENT[e.kind][0].toLowerCase()} · {e.detail} · {ago(e.at, now)}</p>}
        <div className="cine-actions">
          <button className="cine-btn cine-btn-primary" onClick={() => onOpen(cam)}><Maximize2 />Open camera</button>
          <button className="cine-btn vision-patrol" aria-pressed={patrol} onClick={() => setPatrol(!patrol)}>{patrol ? <Pause /> : <Play />}{patrol ? "Hold this camera" : "Patrol"}</button>
          {d.can.events && <button className="cine-btn" onClick={snap}><Save />Snapshot</button>}
        </div>
      </div>
      {list.length > 1 && (
        <div className="cine-pager" role="group" aria-label="Spotlight camera">
          {list.slice(0, 12).map((c) => <button key={c.id} aria-pressed={c.id === cam.id} aria-label={`Spotlight ${c.name}`} onClick={() => { setPick(c.id); setPatrol(false); }}>{two(c.index)}</button>)}
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ moments: what the cameras caught, as pictures
const MOMENT_KINDS = "person,vehicle,after_hours,snapshot";
function MomentArt({ id, title }: { id: string; title: string }) {
  const f = useFrame(`/v1/vision/events/${id}/frame`, 0);
  return f.src ? <img className="cine-art" src={f.src} alt="" /> : <div className="cine-art cine-art-tint" style={tint(title)}><span>{f.err ? "No picture kept" : ""}</span></div>;
}
function Moments() {
  const { pid } = usePortal();
  const toast = useToast();
  const now = useNow(30000);
  const ev = useAsync(() => get<{ events: CameraEvent[] }>(`/v1/properties/${pid}/vision/events?limit=16&kind=${MOMENT_KINDS}`), [pid], { live: (e) => e.type === "vision" && e.propertyId === pid });
  const [open, setOpen] = useState<CameraEvent | null>(null);
  const list = ev.data?.events || [];
  if (ev.data && !list.length) return null;
  const act = async (fn: () => Promise<unknown>, msg: string) => { try { await fn(); setOpen(null); await ev.reload(); toast(msg); } catch (er) { toast(errText(er), true); } };
  return (
    <>
      <Rail title="Moments" sub="People, vehicles and after-hours movement, newest first" className="vision-moments">
        {list.map((e) => (
          <CineCard key={e.id} data-moment={e.id} title={`${EVENT[e.kind][0]} · ${e.cameraName}`} art={<MomentArt id={e.id} title={e.cameraName} />}
            badge={e.severity === "critical" && !e.ackAt ? <><span className="cine-dot" />Check</> : EVENT[e.kind][0]} meta={`${ago(e.at, now)} · ${e.detail}`} onOpen={() => setOpen(e)} />
        ))}
        {!ev.data && <div className="px-1 py-6 text-sm text-mute">Loading…</div>}
      </Rail>
      {open && (
        <Sheet title={`${EVENT[open.kind][0]} at ${open.cameraName}`} onClose={() => setOpen(null)} hero={<MomentArt id={open.id} title={open.cameraName} />}>
          <div className="cine-live">{open.severity === "critical" && <span className="cine-dot" />}{EVENT[open.kind][0]} · {when(open.at)}</div>
          <h2 className="cine-title text-[clamp(1.5rem,3.2vw,2.4rem)]">{open.cameraName}</h2>
          <p className="cine-desc">{open.detail}{open.ackByName ? ` · seen by ${open.ackByName}` : ""}{open.ticketId && <> · {ticketLink(open.ticketId, open.ticketNumber)}</>}</p>
          <div className="cine-actions">
            {!open.ackAt && open.severity !== "info" && <button className="cine-btn cine-btn-primary" onClick={() => act(() => post(`/v1/vision/events/${open.id}/ack`), "Marked as seen")}><CheckCheck />Seen</button>}
            {!open.ticketId && <button className="cine-btn" onClick={() => act(() => post(`/v1/vision/events/${open.id}/ticket`, {}), "Ticket raised")}><Ticket />Raise a ticket</button>}
          </div>
          {open.hasClip && <div className="mt-4"><EventClip id={open.id} /></div>}
        </Sheet>
      )}
    </>
  );
}

function Focus({ cam, d, onBack }: { cam: Camera; d: VisionOverview; onBack: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const now = useNow(10000);
  const ev = useAsync(() => (d.can.events ? get<{ events: CameraEvent[] }>(`/v1/properties/${pid}/vision/events?camera=${cam.id}&limit=12`) : Promise.resolve(null)), [pid, cam.id], { live: (e) => e.type === "vision" });
  const [view, setView] = useState<"live" | "recordings">("live");
  return (
    <div className="vision-focus grid gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onBack}>← All cameras</Button>
          <b className="text-lg">{cam.name}</b><Chip>{ZONE[cam.zone]}</Chip>
          <StatusPill tone={STATUS[cam.status].tone}>{STATUS[cam.status].label}</StatusPill>
          {d.can.events && <AsyncButton size="sm" className="ml-auto vision-snapshot" onClick={async () => { try { await post(`/v1/vision/cameras/${cam.id}/snapshot`, {}); await ev.reload(); toast("Snapshot saved with the time and your name"); } catch (e) { toast(errText(e), true); } }}><Save className="size-4" />Save snapshot</AsyncButton>}
        </div>
        <div className="inline-flex rounded-lg border border-edge/10 bg-abyss/40 p-1" role="tablist" aria-label="Live or recordings">
          {([["live", "Live"], ["recordings", "Recordings"]] as const).map(([k, label]) => (
            <button key={k} role="tab" aria-selected={view === k} data-focus-tab={k} onClick={() => setView(k)} className={cx("cursor-pointer rounded-md px-3 py-1 text-[13px] font-semibold", view === k ? "bg-gold text-ink" : "text-mute hover:text-fg")}>{label}</button>
          ))}
        </div>
        {view === "live" ? (cam.live ? <div className="cam-tile vision-live"><LiveCamera cameraId={cam.id} name={cam.name} className="w-full" /><div className="cam-label text-sm"><span className="truncate"><b>{String(cam.index).padStart(2, "0")}</b> {cam.name}</span><span className="flex items-center gap-1.5"><span className="cine-dot" />Live</span></div></div> : <CamTile cam={cam} everyMs={1000} big />)
          : <CameraRecordings cam={cam} />}
        <div className="text-xs text-mute">{cam.make || cam.model ? `${[cam.make, cam.model].filter(Boolean).join(" ")} · ` : ""}{cam.resolution || "resolution not set"} · recording {RECORDING[cam.recording].long} · kept {cam.retentionDays} days{cam.watchAfterHours ? " · watched after hours" : ""}{cam.connection ? "" : cam.streamPath ? ` · stream ${cam.streamPath} on the site relay` : ` · last picture ${ago(cam.lastFrameAt, now)}`}</div>
        {cam.connection && <div className={cx("text-xs vision-conn-line", cam.connection.relayState === "error" ? "text-red-soft" : "text-mute")}>{connectionLine(cam.connection)}</div>}
      </div>
      {d.can.events && (
        <Card className="p-4">
          <div className="font-semibold">Recent events here</div>
          <div className="mt-2 divide-y divide-edge/10">
            {(ev.data?.events || []).map((e) => <EventRow key={e.id} e={e} reload={ev.reload} compact />)}
            {ev.data && !ev.data.events.length && <Nothing>Nothing seen recently.</Nothing>}
          </div>
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ events
function EventRow({ e, reload, compact }: { e: CameraEvent; reload: () => void; compact?: boolean }) {
  const toast = useToast();
  const [pic, setPic] = useState(false);
  const [clip, setClip] = useState(false);
  const f = useFrame(pic && e.hasFrame ? `/v1/vision/events/${e.id}/frame` : null, 0);
  const open = !e.ackAt && e.severity !== "info";
  return (
    <div className="py-2 text-sm" data-event={e.id}>
      <div className="flex flex-wrap items-center gap-2">
        {EVENT[e.kind][1]}
        <div className="min-w-0 flex-1"><div className={cx("truncate", e.severity === "critical" && "font-semibold")}>{EVENT[e.kind][0]}{compact ? "" : ` · ${e.cameraName}`}</div><div className="truncate text-xs text-mute">{when(e.at)} · {e.detail}{e.ackByName ? ` · seen by ${e.ackByName}` : ""}{e.ticketId && <> · {ticketLink(e.ticketId, e.ticketNumber)}</>}</div></div>
        {e.severity === "critical" && <StatusPill tone="red">Check</StatusPill>}
        {e.hasFrame && <Button size="sm" variant="ghost" onClick={() => setPic(!pic)} aria-expanded={pic}><Eye className="size-4" />{pic ? "Hide" : "Picture"}</Button>}
        {e.hasClip && <Button size="sm" variant="ghost" className="vision-clip" onClick={() => setClip(!clip)} aria-expanded={clip}><Film className="size-4" />{clip ? "Hide clip" : "Clip"}</Button>}
        {!compact && open && <AsyncButton size="sm" variant="ghost" className="vision-ack" onClick={async () => { await post(`/v1/vision/events/${e.id}/ack`); reload(); }}><CheckCheck className="size-4" />Seen</AsyncButton>}
        {!compact && !e.ticketId && e.kind !== "online" && <AsyncButton size="sm" variant="ghost" onClick={async () => { try { const r = await post<{ ticketId: string; ticketNumber: string | null }>(`/v1/vision/events/${e.id}/ticket`, {}); toast(`Ticket ${r.ticketNumber || ""} raised`.replace("  ", " "), false, { action: { label: "Open", run: () => { location.hash = `#/ticket/${r.ticketId}`; } } }); reload(); } catch (er) { toast(errText(er), true); } }}><Ticket className="size-4" />Ticket</AsyncButton>}
      </div>
      {pic && <div className="mt-2 max-w-xl">{f.src ? <img src={f.src} alt={`${EVENT[e.kind][0]} at ${e.cameraName}`} className="w-full rounded-lg" /> : <div className="text-xs text-mute">{f.err || "Loading the picture…"}</div>}</div>}
      {clip && <div className="mt-2 max-w-xl"><EventClip id={e.id} /></div>}
    </div>
  );
}
function Events({ d }: { d: VisionOverview }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [kinds, setKinds] = useState<CameraEventKind[]>([]);
  const [openOnly, setOpenOnly] = useState(false);
  const [cam, setCam] = useState("");
  const ev = useAsync(() => get<{ events: CameraEvent[]; more: boolean }>(`/v1/properties/${pid}/vision/events?limit=150&kind=${kinds.join(",")}${openOnly ? "&open=1" : ""}${cam ? `&camera=${cam}` : ""}`), [pid, kinds.join(","), openOnly, cam], { live: (e) => e.type === "vision" && e.propertyId === pid });
  const all = ev.data?.events || [];
  const [show, setShow] = useState(30);
  useEffect(() => setShow(30), [kinds.join(","), openOnly, cam]);
  const list = all.slice(0, show);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(Object.keys(EVENT) as CameraEventKind[]).map((k) => { const on = kinds.includes(k); return (
          <button key={k} aria-pressed={on} onClick={() => setKinds(on ? kinds.filter((x) => x !== k) : [...kinds, k])} className={cx("flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold", on ? "bg-gold text-ink" : "bg-edge/10 text-mute hover:text-fg")}>{EVENT[k][0]}</button>
        ); })}
        <Select aria-label="Camera" className="w-48" value={cam} onChange={(e) => setCam(e.target.value)}><option value="">All cameras</option>{d.cameras.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        <label className="flex items-center gap-2 text-sm text-mute"><input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />Only ones to check</label>
        {d.needsAttention ? <AsyncButton size="sm" variant="ghost" className="ml-auto" onClick={async () => { const r = await post<{ acknowledged: number }>(`/v1/properties/${pid}/vision/events/ack-all`); await ev.reload(); toast(`${r.acknowledged} marked as seen`); }}><CheckCheck className="size-4" />Mark all seen</AsyncButton> : null}
      </div>
      {!ev.data ? <Loading /> : (
        <ChartCard title="What the cameras saw" sub={`${all.length}${ev.data.more ? "+" : ""} events, newest first`} className="vision-events"
          csv={() => download("maiki-cctv-events", [["Time", "Camera", "What", "Detail", "Severity", "Seen by", "Ticket"], ...all.map((e) => [e.at, e.cameraName, EVENT[e.kind][0], e.detail, e.severity, e.ackByName || "", e.ticketNumber || ""])])}>
          <div className="divide-y divide-edge/10">{list.map((e) => <EventRow key={e.id} e={e} reload={ev.reload} />)}{!list.length && <Nothing>No events match.</Nothing>}</div>
          {all.length > show && <div className="pt-3 text-center"><Button size="sm" variant="ghost" className="vision-more" onClick={() => setShow(show + 30)}>Show 30 more ({all.length - show} left)</Button></div>}
        </ChartCard>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ cameras
function Cameras({ d, reload }: { d: VisionOverview; reload: () => void }) {
  const now = useNow(15000);
  const toast = useToast();
  const [edit, setEdit] = useState<Camera | "new" | null>(null);
  const [moving, setMoving] = useState(false);
  /** Moves a camera up or down the wall: renumbers the positions of every camera whose place changed. */
  const move = async (i: number, by: number) => {
    const order = [...d.cameras]; const [c] = order.splice(i, 1); order.splice(i + by, 0, c);
    setMoving(true);
    try {
      for (const [k, x] of order.entries()) if (x.position !== k) await post(`/v1/vision/cameras/${x.id}`, { position: k });
      reload();
    } catch (e) { toast(errText(e), true); } finally { setMoving(false); }
  };
  return (
    <div className="space-y-4">
      <ChartCard title="Cameras" sub={`${d.online} live · ${d.offline} offline${d.can.setup ? " · the order here is the order on the wall" : ""}`} className="vision-cameras"
        actions={d.can.setup ? <Button size="sm" onClick={() => setEdit("new")} className="vision-add"><Plus className="size-4" />Add a camera</Button> : undefined}
        csv={() => download("maiki-cameras", [["#", "Name", "Zone", "Type", "Source", "Address", "Status", "Last picture", "Recording", "Kept (days)", "After hours"], ...d.cameras.map((c) => [c.index, c.name, ZONE[c.zone], c.kind, c.source, c.host, c.status, c.lastFrameAt, c.recording, c.retentionDays, c.watchAfterHours ? "watched" : ""])])}>
        <div className="vision-cams divide-y divide-edge/10">
          {d.cameras.map((c, i) => (
            <div key={c.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm" data-camera-row={c.id}>
              <span className="w-6 text-right text-xs tabular-nums text-mute">{String(c.index).padStart(2, "0")}</span>
              <StatusPill tone={STATUS[c.status].tone}>{STATUS[c.status].label}</StatusPill>
              <div className="min-w-0 flex-1"><div className="truncate font-medium">{c.name}</div>
                <div className="truncate text-xs text-mute">{ZONE[c.zone]} · {KIND_LABEL[c.kind]} · {c.source === "simulated" ? "demo camera" : c.connection ? connectionLine(c.connection) : c.host} · {c.status === "offline" ? `offline since ${ago(c.offlineSince, now)}${c.lastError ? `: ${c.lastError}` : ""}` : c.connection ? (c.status === "online" ? "live" : "checking") : `last picture ${ago(c.lastFrameAt, now)}`}{c.watchAfterHours ? " · watched after hours" : ""}</div></div>
              {c.ticketId && <a href={`#/ticket/${c.ticketId}`}><Chip><AlertTriangle className="mr-1 inline size-3" />Ticket {c.ticketNumber || ""}</Chip></a>}
              {d.can.setup && <span className="flex items-center">
                <Button size="sm" variant="ghost" aria-label={`Move ${c.name} up`} disabled={moving || i === 0} onClick={() => move(i, -1)} className="vision-up"><ArrowUp className="size-4" /></Button>
                <Button size="sm" variant="ghost" aria-label={`Move ${c.name} down`} disabled={moving || i === d.cameras.length - 1} onClick={() => move(i, 1)} className="vision-down"><ArrowDown className="size-4" /></Button>
                <Button size="sm" variant="ghost" onClick={() => setEdit(c)} className="vision-edit">Edit</Button>
              </span>}
            </div>
          ))}
          {!d.cameras.length && <Nothing>No cameras yet.</Nothing>}
        </div>
      </ChartCard>
      {edit && <CameraForm cam={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {d.can.setup && <RelaySettings reload={reload} />}
      {d.can.setup && <VisionSettings d={d} reload={reload} />}
      <Note>Cameras are only allowed in shared areas: never in guest rooms. Camera addresses and passwords are stored encrypted and never shown again; pictures pass through the Maiki server.</Note>
    </div>
  );
}
type FormMode = "stream" | "snapshot" | "simulated";
const MAKE_NAME: Record<CameraBrandId, string> = { hikvision: "Hikvision", dahua: "Dahua", uniview: "Uniview", axis: "Axis", hanwha: "Hanwha Vision", reolink: "Reolink", tplink: "TP-Link", ezviz: "EZVIZ", unifi: "UniFi", other: "Camera" };
const NEEDS_CHANNEL = new Set<CameraBrandId>(["hikvision", "dahua", "uniview", "axis", "hanwha", "reolink", "ezviz"]);
const NO_SUB = new Set<CameraBrandId>(["hanwha", "unifi", "other"]);
const RELAY_STATE: Record<CameraConnection["relayState"], string> = { "": "", pending: "waiting for the site relay", synced: "on the site relay", error: "not on the site relay" };
/** One line about how a connected camera reaches the relay, for the camera's details. */
export function connectionLine(c: CameraConnection, brands?: CameraBrand[]) {
  const make = brands?.find((b) => b.id === c.brand)?.label.split(" (")[0] || MAKE_NAME[c.brand];
  const where = c.brand === "unifi" ? `UniFi Protect at ${c.ip}` : `${make} at ${c.ip}${c.rtspPort !== 554 ? `:${c.rtspPort}` : ""}`;
  const ch = c.device === "nvr" || c.channel > 1 ? ` · channel ${c.channel}` : "";
  const video = c.codec ? ` · ${c.codec === "H264" ? "H.264" : c.codec === "H265" ? "H.265" : c.codec}${c.videoSize ? ` ${c.videoSize.replace("x", "×")}` : ""}` : "";
  return `${where}${ch} · ${c.stream} stream${video} · ${RELAY_STATE[c.relayState]}${c.relayState === "error" && c.relayError ? ` (${c.relayError})` : ""}`;
}
function CameraForm({ cam, onClose, onSaved }: { cam: Camera | null; onClose: () => void; onSaved: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const brands = useAsync(() => get<{ brands: CameraBrand[] }>(`/v1/properties/${pid}/vision/brands`), [pid]);
  const cc = cam?.connection;
  const start = useMemo(() => ({
    name: cam?.name || "", zone: (cam?.zone || "entrance") as CameraZone, kind: cam?.kind || "dome",
    mode: (cc ? "stream" : cam?.source === "simulated" ? "simulated" : cam ? "snapshot" : "stream") as FormMode,
    url: "", auth: cam?.auth === "none" || !cam ? "digest" : cam.auth,
    username: "", password: "", streamPath: cc ? "" : cam?.streamPath || "", make: cam?.make || "", model: cam?.model || "", resolution: cam?.resolution || "", recording: cam?.recording || "continuous", retentionDays: cam?.retentionDays || 30, watchAfterHours: cam?.watchAfterHours || false,
    brand: (cc?.brand || "hikvision") as CameraBrandId, device: cc?.device || "camera", channel: cc?.channel || 1, stream: cc?.stream || "main", ip: cc?.ip || "", rtspPort: cc?.rtspPort || 554, httpPort: 80,
    transport: cc?.transport || "tcp", path: cc?.path || "", address: "", stills: cc ? cc.stills : true,
  }), [cam, cc]);
  const [f, setF] = useState(start);
  const dirty = JSON.stringify(f) !== JSON.stringify(start);
  const [test, setTest] = useState<{ ok: boolean; reason?: string; preview?: string; ms?: number } | null>(null);
  const [probe, setProbe] = useState<CameraProbe | null>(null);
  const brand = brands.data?.brands.find((b) => b.id === f.brand);
  const connection = () => {
    const c: Record<string, unknown> = { brand: f.brand, transport: f.transport };
    if (f.brand === "unifi") { if (f.address.trim()) c.address = f.address.trim(); return c; }
    Object.assign(c, { ip: f.ip.trim(), rtspPort: Number(f.rtspPort) || 554, httpPort: Number(f.httpPort) || 80, channel: Number(f.channel) || 1, stream: f.stream, device: f.device, stills: f.stills });
    // "Other": the typed path. Any make: the address "Test connection" found is the one kept.
    if (f.brand === "other") c.path = f.path.trim();
    else if (probe?.ok && probe.path) c.path = probe.path;
    return c;
  };
  const body = () => {
    const b: Record<string, unknown> = { name: f.name, zone: f.zone, kind: f.kind, source: f.mode === "simulated" ? "simulated" : "snapshot", make: f.make, model: f.model, resolution: f.resolution, recording: f.recording, retentionDays: Number(f.retentionDays), watchAfterHours: f.mode === "simulated" && f.watchAfterHours };
    if (f.mode === "snapshot") { if (f.url) b.url = f.url; b.auth = f.auth; if (f.username) b.username = f.username; if (f.password) b.password = f.password; b.streamPath = f.streamPath.trim(); if (cc) b.connection = null; }
    if (f.mode === "stream") { b.connection = connection(); if (f.brand !== "unifi") { if (f.username) b.username = f.username; if (f.password) b.password = f.password; } }
    return b;
  };
  const save = async () => {
    try { await post(cam ? `/v1/vision/cameras/${cam.id}` : `/v1/properties/${pid}/vision/cameras`, body()); toast(cam ? "Camera saved" : "Camera added"); onSaved(); } catch (e) { toast(errText(e), true); }
  };
  const tryIt = async () => {
    try { setTest(await post(`/v1/properties/${pid}/vision/cameras/test`, { url: f.url || undefined, auth: f.auth, username: f.username || undefined, password: f.password || undefined, cameraId: cam?.id })); } catch (e) { setTest({ ok: false, reason: errText(e) }); }
  };
  const tryStream = async () => {
    setProbe(null);
    try { setProbe(await post<CameraProbe>(`/v1/properties/${pid}/vision/cameras/probe`, { connection: { ...connection(), path: f.brand === "other" ? f.path.trim() : undefined }, username: f.username || undefined, password: f.password || undefined, cameraId: cam?.id })); }
    catch (e) { setProbe({ ok: false, reason: errText(e), warnings: [], codec: "", shown: "", path: "", camera: { ok: false, reason: errText(e), code: "", tried: 0 }, relay: null, relaySet: false }); }
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setProbe(null); };
  const num = (k: "channel" | "rtspPort" | "httpPort") => (e: { target: { value: string } }) => { setF({ ...f, [k]: Number(e.target.value.replace(/\D/g, "")) || 0 }); setProbe(null); };
  const codecName = (c: string) => (c === "H264" ? "H.264" : c === "H265" ? "H.265" : c === "MJPEG" ? "Motion JPEG" : c);
  return (
    <EditPanel title={cam ? cam.name : "Add a camera"} sub={cam ? `Camera ${String(cam.index).padStart(2, "0")} · ${ZONE[cam.zone]} · ${STATUS[cam.status].label}` : "Shared areas only: never in guest rooms."}
      onClose={onClose} onSave={save} dirty={dirty} canSave={!!f.name.trim()} saveLabel={cam ? "Save camera" : "Add camera"} className="vision-camera-form"
      danger={cam && <TwoStep label="Remove" confirm="Tap again: its events stay until they age out" run={async () => { try { await post(`/v1/vision/cameras/${cam.id}/delete`); toast(`${cam.name} removed`); onSaved(); } catch (e) { toast(errText(e), true); } }} />}>
      <EditSection title="Basics">
        <div className="grid gap-3 sm:grid-cols-3">
          <div><Label>Name</Label><Input value={f.name} maxLength={60} onChange={set("name")} placeholder="Front gate" /></div>
          <div><Label>Zone</Label><Select value={f.zone} onChange={set("zone")}>{ZONES.map((z) => <option key={z} value={z}>{ZONE[z]}</option>)}</Select></div>
          <div><Label>Type</Label><Select value={f.kind} onChange={set("kind")}>{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</Select></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div><Label>Make</Label><Input value={f.make} maxLength={40} onChange={set("make")} /></div>
          <div><Label>Model</Label><Input value={f.model} maxLength={60} onChange={set("model")} /></div>
          <div><Label>Resolution</Label><Input value={f.resolution} maxLength={20} onChange={set("resolution")} placeholder="4 MP, 1080p…" /></div>
        </div>
      </EditSection>
      <EditSection title="Connection" hint={f.mode === "stream"
        ? <>Use a viewer account made on the camera (or recorder), not the admin one. The camera must be on the property network, with RTSP switched on. Maiki builds the address, tests it and sets the camera up on the site relay.</>
        : f.mode === "snapshot" ? <>Common addresses: Hikvision <span className="font-mono">/ISAPI/Streaming/channels/101/picture</span> · Dahua <span className="font-mono">/cgi-bin/snapshot.cgi?channel=1</span>. Use a viewer account, not the admin one. The camera must be on the property network.</> : undefined}>
        <div><Label>How it connects</Label><Select value={f.mode} onChange={set("mode")} className="vision-mode">
          <option value="stream">Video stream: pick the make (recommended)</option>
          <option value="snapshot">Snapshot address, or a stream set up on the relay by hand</option>
          <option value="simulated">Demo (simulated)</option>
        </Select></div>
        {f.mode === "stream" && <>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2"><Label>Make</Label><Select value={f.brand} onChange={set("brand")} className="vision-brand">{(brands.data?.brands || []).map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</Select></div>
            {brand?.nvr && <div><Label>Connected to</Label><Select value={f.device} onChange={set("device")}><option value="camera">The camera itself</option><option value="nvr">A recorder (NVR/DVR)</option></Select></div>}
          </div>
          {brand && <p className="text-xs text-mute">Account: {brand.user}.{brand.tips ? ` ${brand.tips}` : ""}</p>}
          {f.brand === "unifi"
            ? <div><Label>RTSP address from Protect</Label><Input value={f.address} onChange={set("address")} placeholder={cc ? "saved: leave empty to keep" : "rtsps://192.168.1.1:7441/…"} className="font-mono vision-address" autoComplete="off" /></div>
            : <>
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="sm:col-span-2"><Label>{f.device === "nvr" ? "Recorder's IP address" : "Camera's IP address"}</Label><Input value={f.ip} onChange={set("ip")} placeholder="192.168.1.64" className="font-mono vision-ip" inputMode="decimal" /></div>
                {NEEDS_CHANNEL.has(f.brand) && <div><Label>{f.device === "nvr" ? "Channel (camera number)" : "Channel"}</Label><Input inputMode="numeric" value={f.channel} onChange={num("channel")} /></div>}
                {!NO_SUB.has(f.brand) && <div><Label>Stream</Label><Select value={f.stream} onChange={set("stream")}><option value="main">Main (full)</option><option value="sub">Sub (smaller)</option></Select></div>}
              </div>
              {f.brand === "other" && <div><Label>Stream path</Label><Input value={f.path} onChange={set("path")} placeholder="/stream1" className="font-mono" /></div>}
              <div className="grid gap-3 sm:grid-cols-3">
                <div><Label>User name</Label><Input value={f.username} onChange={set("username")} autoComplete="off" placeholder={cc?.hasUser ? "saved: leave empty to keep" : "e.g. viewer"} className="vision-user" /></div>
                <div><Label>Password</Label><Input type="password" value={f.password} onChange={set("password")} autoComplete="new-password" placeholder={cam?.hasPassword ? "saved: leave empty to keep" : ""} className="vision-pass" /></div>
                <div><Label>RTSP port</Label><Input inputMode="numeric" value={f.rtspPort} onChange={num("rtspPort")} /></div>
              </div>
            </>}
          <details className="text-sm">
            <summary className="cursor-pointer text-mute">More settings</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <div><Label>Transport</Label><Select value={f.transport} onChange={set("transport")}><option value="tcp">TCP (steady, recommended)</option><option value="udp">UDP</option><option value="automatic">Automatic</option></Select></div>
              {brand?.snapshot && <div><Label>Web port (still pictures)</Label><Input inputMode="numeric" value={f.httpPort} onChange={num("httpPort")} /></div>}
              {brand?.snapshot && <label className="flex items-center gap-2 self-end pb-2"><input type="checkbox" checked={f.stills} onChange={(e) => setF({ ...f, stills: e.target.checked })} />Still pictures from the camera too</label>}
            </div>
          </details>
          <div className="flex flex-wrap items-center gap-3">
            <AsyncButton variant="ghost" onClick={tryStream} className="vision-probe">Test connection</AsyncButton>
            {probe && <span className={cx("text-sm", probe.ok ? "text-green" : "text-red-soft")}>{probe.ok ? "Connected. Save to put the camera on the relay." : probe.reason}</span>}
          </div>
          {probe && (probe.shown || probe.camera.tried > 0) && <div className="vision-probe-result grid gap-1 rounded border border-line p-3 text-sm">
            <div>{probe.camera.ok ? <Wifi className="mr-1 inline size-4 text-green" /> : <WifiOff className="mr-1 inline size-4 text-amber" />}Camera: {probe.camera.ok ? `answers${probe.codec ? ` · ${codecName(probe.codec)}` : ""}` : probe.camera.reason}</div>
            {probe.relay ? <div>{probe.relay.ok ? <Server className="mr-1 inline size-4 text-green" /> : <Server className="mr-1 inline size-4 text-red-soft" />}Site relay: {probe.relay.ok ? `receives the video${probe.relay.width ? ` · ${probe.relay.width}×${probe.relay.height}` : ""}` : probe.relay.reason}</div>
              : <div className="text-mute"><Server className="mr-1 inline size-4" />{probe.relaySet ? "Site relay: not tried until the camera accepts the address and account." : "Site relay: none set yet. The camera waits for one and goes on it when the relay is saved."}</div>}
            {probe.warnings.map((w) => <div key={w} className="text-amber"><AlertTriangle className="mr-1 inline size-4" />{w}</div>)}
            {probe.shown && <div className="font-mono text-xs text-mute break-all">{probe.shown}</div>}
          </div>}
          {cc && !probe && <p className="text-xs text-mute vision-conn-line">{connectionLine(cc, brands.data?.brands)}</p>}
        </>}
        {f.mode === "snapshot" && <>
          <div><Label>Stream on the site relay (for live video and recordings)</Label><Input value={f.streamPath} maxLength={100} onChange={set("streamPath")} placeholder="e.g. cam-gate: the camera's path in the relay's settings" className="font-mono vision-stream-path" /></div>
          <div><Label>Snapshot address{f.streamPath ? " (optional)" : ""}</Label><Input value={f.url} onChange={set("url")} placeholder={cam ? `${cam.host || "none"}: leave empty to keep` : "http://192.168.1.64/ISAPI/Streaming/channels/101/picture"} className="font-mono" /></div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div><Label>Sign-in</Label><Select value={f.auth} onChange={set("auth")}><option value="digest">Digest (Hikvision, Dahua…)</option><option value="basic">Basic</option><option value="none">None</option></Select></div>
            <div><Label>User name</Label><Input value={f.username} onChange={set("username")} autoComplete="off" placeholder={cam ? "leave empty to keep" : "e.g. viewer"} /></div>
            <div><Label>Password</Label><Input type="password" value={f.password} onChange={set("password")} autoComplete="new-password" placeholder={cam?.hasPassword ? "saved: leave empty to keep" : ""} /></div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <AsyncButton variant="ghost" onClick={tryIt} className="vision-test">Test the picture</AsyncButton>
            {test && (test.ok ? <span className="flex items-center gap-3 text-sm text-green">{test.preview && <img src={test.preview} alt="Test picture" className="h-20 rounded" />}Picture received in {test.ms} ms.</span> : <span className="text-sm text-red-soft">{test.reason}</span>)}
          </div>
        </>}
      </EditSection>
      <EditSection title="Recording and alerts">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label>Recording</Label><Select value={f.recording} onChange={set("recording")}><option value="continuous">All the time</option><option value="motion">On movement</option><option value="off">Off</option></Select></div>
          <div><Label>Keep recordings (days)</Label><Input inputMode="numeric" value={f.retentionDays} onChange={(e) => setF({ ...f, retentionDays: Number(e.target.value.replace(/\D/g, "")) || 0 })} /></div>
        </div>
        {f.mode === "simulated"
          ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.watchAfterHours} onChange={(e) => setF({ ...f, watchAfterHours: e.target.checked })} />Alert managers when someone is seen here after hours</label>
          : <p className="text-xs text-mute">With a video stream the camera has live video and recordings on the site relay's disk (deleted after the days above), and the relay reports movement, people, vehicles, line crossings and tampering. With only a snapshot address it shows still pictures, takes snapshots and is watched for going offline.</p>}
      </EditSection>
    </EditPanel>
  );
}
function VisionSettings({ d, reload }: { d: VisionOverview; reload: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [f, setF] = useState(d.settings);
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } setF(d.settings); }, [d.settings]);
  const dirty = JSON.stringify(f) !== JSON.stringify(d.settings);
  return (
    <Card className="vision-settings cine-form p-4">
      <EditSection title="After hours" hint="Movement on watched demo cameras between these times raises an alert.">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label>From</Label><Input type="time" value={f.afterFrom} onChange={(e) => setF({ ...f, afterFrom: e.target.value })} /></div>
          <div><Label>Until</Label><Input type="time" value={f.afterTo} onChange={(e) => setF({ ...f, afterTo: e.target.value })} /></div>
        </div>
      </EditSection>
      <EditSection title="Offline cameras and history">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label>Open a ticket when offline for (minutes)</Label><Input inputMode="numeric" value={f.offlineTicketMin} onChange={(e) => setF({ ...f, offlineTicketMin: Number(e.target.value.replace(/\D/g, "")) || 0 })} /></div>
          <div><Label>Keep events (days)</Label><Input inputMode="numeric" value={f.keepEventsDays} onChange={(e) => setF({ ...f, keepEventsDays: Number(e.target.value.replace(/\D/g, "")) || 0 })} /></div>
        </div>
      </EditSection>
      <SaveBar dirty={dirty} label="Save rules" onReset={() => setF(d.settings)} onSave={async () => { try { await post(`/v1/properties/${pid}/vision/settings`, f); toast("Saved"); reload(); } catch (e) { toast(errText(e), true); } }} />
    </Card>
  );
}

// ------------------------------------------------------------------ viewing log
function Views() {
  const { pid } = usePortal();
  const [days, setDays] = useState(7);
  const v = useAsync(() => get<{ views: CameraView[] }>(`/v1/properties/${pid}/vision/views?days=${days}`), [pid, days]);
  return (
    <ChartCard title="Who watched which camera" sub="One line per person and camera for each 10 minutes of watching, live or recorded" className="vision-views"
      actions={<Select aria-label="Period" className="w-36" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[1, 7, 30, 90].map((n) => <option key={n} value={n}>Last {n === 1 ? "day" : `${n} days`}</option>)}</Select>}
      csv={() => download("maiki-cctv-viewing-log", [["Time", "Person", "Role", "Camera", "What", "Moment watched", "Address"], ...(v.data?.views || []).map((x) => [x.at, x.user, x.role, x.camera, x.kind, x.atTime || "", x.ip])])}>
      {!v.data ? <Loading /> : v.data.views.length ? <SimpleTable head={["When", "Who", "Camera", "What", "From"]} rows={v.data.views.map((x) => [when(x.at), `${x.user}${x.role ? ` (${x.role})` : ""}`, x.camera, VIEW_KIND[x.kind || "live"] + (x.atTime ? ` of ${when(x.atTime)}` : ""), x.ip || "–"])} /> : <Nothing>No one watched a camera in this period.</Nothing>}
    </ChartCard>
  );
}

const VIEW_KIND: Record<CameraView["kind"], string> = { live: "Live", playback: "Recording", clip: "Event clip" };

// ------------------------------------------------------------------ recordings: a day's timeline, then play from any moment
const dayOf = (ms: number) => new Date(ms + 3 * 3600000).toISOString().slice(0, 10);
function CameraRecordings({ cam }: { cam: Camera }) {
  const today = dayOf(Date.now());
  const earliest = dayOf(Date.now() - cam.retentionDays * 86400000);
  const [day, setDay] = useState(today);
  const [at, setAt] = useState<number | null>(null);
  const rec = useAsync(() => get<Recordings>(`/v1/vision/cameras/${cam.id}/recordings?day=${day}`), [cam.id, day]);
  const pb = useAsync(() => (at == null ? Promise.resolve(null) : get<PlaybackInfo>(`/v1/vision/cameras/${cam.id}/playback?start=${encodeURIComponent(new Date(at).toISOString())}&secs=120`)), [cam.id, at]);
  const framePath = (iso: string) => `/v1/vision/cameras/${cam.id}/frame?at=${encodeURIComponent(iso)}`;
  return (
    <Card className="vision-recordings space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Rewind className="size-4 text-mute" /><b>Recordings</b>
        <Input type="date" aria-label="Day" className="w-44" value={day} min={earliest} max={today} onChange={(e) => { if (e.target.value) { setDay(e.target.value); setAt(null); } }} />
        <span className="text-xs text-mute">kept {cam.retentionDays} days{rec.data?.simulated ? " · simulated camera" : ""}</span>
      </div>
      {!rec.data ? (rec.error != null ? <LoadError error={rec.error} /> : <Loading />) : !rec.data.recorded ? <Note>This camera is not recorded: give it a stream on the site relay (Cameras › Edit).</Note> : (
        <>
          <Timeline rec={rec.data} at={at} onPick={setAt} />
          <p className="text-xs text-mute">{rec.data.spans.length ? `${Math.round(rec.data.spans.reduce((n, x) => n + x.secs, 0) / 60)} minutes recorded this day. Click the bar to watch from that moment (arrow keys step a minute, with Shift an hour).` : "Nothing recorded this day."}</p>
        </>
      )}
      {at != null && (pb.data ? <Playback info={pb.data} framePath={framePath} name={cam.name} /> : pb.error != null ? <LoadError error={pb.error} /> : <Loading label={`Finding ${clock(at)}…`} />)}
    </Card>
  );
}
/** The clip around an event: 10 seconds before it, 30 seconds in all. */
function EventClip({ id }: { id: string }) {
  const c = useAsync(() => get<ClipInfo>(`/v1/vision/events/${id}/clip`), [id]);
  if (!c.data) return c.error != null ? <LoadError error={c.error} /> : <Loading label="Loading the clip…" />;
  return <div data-clip={id}><Playback info={c.data} framePath={(iso) => `/v1/vision/events/${id}/clip/frame?at=${encodeURIComponent(iso)}`} name={c.data.camera} /><p className="mt-1 text-xs text-mute">{clock(Date.parse(c.data.start))} – {clock(Date.parse(c.data.start) + c.data.secs * 1000)} · {c.data.detail}</p></div>;
}

// ------------------------------------------------------------------ the site relay: the property's video box
const RELAY_STATUS: Record<SiteRelay["status"], { tone: "green" | "red" | "mute"; label: string }> = { online: { tone: "green", label: "Connected" }, offline: { tone: "red", label: "Not reachable" }, unknown: { tone: "mute", label: "Not checked yet" } };
type RelayInfo = { relay: SiteRelay; cameras: { id: string; name: string; streamPath: string; status: Camera["status"] }[]; ports: { hls: number; playback: number; api: number } };
function RelaySettings({ reload }: { reload: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const now = useNow(30000);
  const r = useAsync(() => get<RelayInfo>(`/v1/properties/${pid}/vision/relay`), [pid]);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [test, setTest] = useState<{ ok: boolean; reason?: string; ms?: number; streams?: { name: string; ready: boolean }[] } | null>(null);
  if (!r.data) return r.error != null ? <LoadError error={r.error} /> : null;
  const x = r.data.relay;
  const save = async () => { try { await post(`/v1/properties/${pid}/vision/relay`, { url, ...(token ? { token } : {}) }); toast("Site relay saved"); setToken(""); r.reload(); reload(); } catch (e) { toast(errText(e), true); } };
  const tryIt = async () => { try { setTest(await post(`/v1/properties/${pid}/vision/relay/test`, { url: url || undefined, token: token || undefined })); } catch (e) { setTest({ ok: false, reason: errText(e) }); } };
  return (
    <Card className="vision-relay cine-form p-4">
      <EditSection title="Site relay" hint={<>The small video box on the property's network (MediaMTX). It takes the cameras' streams, records them and serves live video; Maiki reaches it for you, so its address and password never reach a browser. Ports: live {r.data.ports.hls}, recordings {r.data.ports.playback}, status {r.data.ports.api} (or one port for all behind a proxy).</>}>
        <div className="flex flex-wrap items-center gap-2 text-sm" data-relay-status={x.configured ? x.status : "none"}>
          <Server className="size-4 text-mute" />
          {x.configured ? <><b className="font-mono">{x.host}</b><StatusPill tone={RELAY_STATUS[x.status].tone}>{RELAY_STATUS[x.status].label}</StatusPill>
            <span className="text-xs text-mute">{x.lastCheckAt ? `checked ${ago(x.lastCheckAt, now)}` : ""}{x.lastError ? ` · ${x.lastError}` : ""}{x.diskPct != null ? ` · disk ${x.diskPct}% full` : ""}{x.reportedAt ? ` · last report ${ago(x.reportedAt, now)}` : ""}</span></>
            : <span className="text-mute">{x.simulated ? "No relay set: on this machine cameras and live channels are simulated." : "No relay set: cameras show still pictures only and live channels are off."}</span>}
        </div>
        {x.diskPct != null && x.diskPct >= 85 && <Note className="mt-2">The relay's disk is {x.diskPct}% full. Keep fewer days of recordings, or give it a bigger disk.</Note>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label>Relay address</Label><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={x.configured ? `${x.host}: type it again to change` : "http://10.0.0.5 or http://maiki-relay.local"} className="font-mono vision-relay-url" /></div>
          <div><Label>Relay password</Label><Input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="new-password" placeholder={x.hasPassword ? "saved: leave empty to keep" : "at least 16 characters"} className="vision-relay-token" /></div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <AsyncButton variant="ghost" onClick={tryIt} className="vision-relay-test">Test</AsyncButton>
          <AsyncButton onClick={save} disabled={!url.trim()} className="vision-relay-save">Save relay</AsyncButton>
          {x.configured && <TwoStep label="Remove relay" confirm="Tap again: live video and recordings stop" run={async () => { try { await post(`/v1/properties/${pid}/vision/relay`, { remove: true }); reload(); await r.reload(); toast("Site relay removed"); } catch (e) { toast(errText(e), true); } }} />}
          {test && (test.ok ? <span className="text-sm text-green">Connected in {test.ms} ms · {test.streams?.length || 0} streams{test.streams?.length ? `: ${test.streams.slice(0, 6).map((s) => `${s.name}${s.ready ? "" : " (not running)"}`).join(", ")}` : ""}</span> : <span className="text-sm text-red-soft">{test.reason}</span>)}
        </div>
        {r.data.cameras.length > 0 && <p className="text-xs text-mute">On the relay: {r.data.cameras.map((c) => `${c.name} (${c.streamPath})`).join(", ")}.</p>}
      </EditSection>
    </Card>
  );
}
