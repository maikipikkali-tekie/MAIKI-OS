// Overview: the property at a glance. Each panel loads on its own and is simply left out if this role
// may not see that data (for example the support queue is for support staff only).
import { useEffect, type ReactNode } from "react";
import { AlarmClock, ArrowRight, BedDouble, CalendarClock, Cctv, Globe, LifeBuoy, Plus, TriangleAlert, Tv, Wifi, Zap } from "lucide-react";
import { get } from "../../api/client";
import type { Camera, EnergyOverview, Facility, IspLink, MediaOverview, Queue, RoomBoard, Ticket, VisionOverview } from "../../api/types";
import { progressOf, tint, useFrame } from "../../components/cinema";
import { Card, Freshness, LinkButton, OpenBadge, SectionTitle, StatusPill } from "../../components/ui";
import { useAsync } from "../../hooks";
import { arrivalText, cx, greeting } from "../../lib/format";
import { dateText, timeText, useNow } from "../../components/clock";
import { usePortal } from "./context";
import { SetupChecklist } from "./SetupChecklist";
import { ROOM_STATE, ROOM_STATE_ORDER } from "./roomStates";

const quiet = <T,>(p: Promise<T>) => p.catch(() => null); // a panel this role can't see is just left out

export function OverviewPage() {
  const { me, pid, isSupport, can, propertyName } = usePortal();
  type Summary = {
    board: { readiness:{urgent:number;unassigned:number}; total:number; summary:RoomBoard["summary"]; arrivals:Pick<RoomBoard["rooms"][number],"id"|"number"|"typeName"|"state"|"arrivalAt">[]; arrivalCount:number; deviceRooms:Pick<RoomBoard["rooms"][number],"id"|"number"|"state"|"deviceIssues">[] } | null;
    tickets: {list: Pick<Ticket,"id"|"title"|"sla"|"number"|"roomNumber">[]; stats:Queue["stats"]} | null;
  };
  const rooms = useAsync(() => pid && (!isSupport || can("rooms.view")) ? get<Summary>("/v1/properties/"+pid+"/overview"+(isSupport?"?skipTickets":"")) : Promise.resolve(null), [pid,isSupport], {refreshOnFocus:true,live:e=>e.propertyId===pid && (e.type==="room" || (!isSupport && e.type==="ticket"))});
  const tickets = useAsync(() => isSupport ? get<Queue>("/v1/support/queue") : Promise.resolve(null), [isSupport], {refreshOnFocus:true, live:e=>isSupport && e.type==="ticket"});
  const stats = isSupport ? tickets.data?.stats : rooms.data?.tickets?.stats;
  const net = useAsync(() => (can("network.view") ? quiet(get<{ links: IspLink[] }>(`/v1/properties/${pid}/network/links`)) : Promise.resolve(null)), [pid], { refreshOnFocus: true });
  const fac = useAsync(() => (can("facilities.view") ? quiet(get<{ facilities: Facility[] }>(`/v1/properties/${pid}/facilities`)) : Promise.resolve(null)), [pid], { live: (e) => e.type === "facility" && e.propertyId === pid });

  const media = useAsync(() => (can("media.view") ? quiet(get<MediaOverview>(`/v1/properties/${pid}/media`)) : Promise.resolve(null)), [pid], { live: (e) => e.type === "media" && e.propertyId === pid });
  const vision = useAsync(() => (can("vision.view") ? quiet(get<VisionOverview>(`/v1/properties/${pid}/vision`)) : Promise.resolve(null)), [pid], { live: (e) => e.type === "vision" && e.propertyId === pid });
  const energy = useAsync(() => (can("energy.view") ? quiet(get<EnergyOverview>(`/v1/properties/${pid}/energy`)) : Promise.resolve(null)), [pid], { live: (e) => e.type === "energy" && e.propertyId === pid });

  const board = rooms.data?.board;
  const urgent=board?.readiness.urgent??0;
  const unassigned=board?.readiness.unassigned??0;
  useEffect(()=>{
    if(!board)return;
    const timer=window.setInterval(()=>{if(!document.hidden)rooms.reload();},60000);
    return ()=>window.clearInterval(timer);
  },[!!board,rooms.reload]);
  const total = board?.total || 0;
  const count = (s: (typeof ROOM_STATE_ORDER)[number]) => board?.summary.find((x) => x.status === s)?.count ?? 0;
  const arrivals = board?.arrivals ?? [];
  const open = (isSupport ? tickets.data?.tickets : rooms.data?.tickets?.list) ?? [];
  const risky = open.filter((t) => t.sla === "breached" || t.sla === "at_risk");
  const primary = net.data?.links.find((l) => l.is_primary);
  // a link with no reading yet (no network collector at the property) is unknown, not bad
  const badLinks = (net.data?.links ?? []).filter((l) => l.latestReading && l.latestReading.status !== "healthy");
  const deviceRooms = board?.deviceRooms ?? [];
  const firstName = me.name.split(/[ (]/)[0];
  const nowMs = useNow(); // the server's clock, ticking: the header always shows the real time

  return (
    <>
      <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="overview-now mb-1.5 flex flex-wrap items-baseline gap-x-2 text-[11px] font-semibold tracking-[0.16em] text-aqua uppercase">
            <span>{dateText(nowMs)}</span>
            <time dateTime={new Date(nowMs).toISOString()} className="font-mono text-[13px] tracking-normal text-fg tabular-nums">{timeText(nowMs)}</time>
            <span className="tracking-normal normal-case text-mute">EAT</span>
          </div>
          <h1 className="text-3xl font-semibold tracking-tight md:text-[2.5rem] md:leading-[1.1]">{greeting(new Date(nowMs))}, {firstName}</h1>
          <p className="mt-2 text-[15px] text-mute">Here is how {propertyName || "the property"} is doing right now.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Freshness at={rooms.updatedAt ?? tickets.updatedAt} loading={rooms.loading || tickets.loading || net.loading || fac.loading}
            onRefresh={() => { rooms.reload(); tickets.reload(); net.reload(); fac.reload(); energy.reload(); media.reload(); vision.reload(); }} />
          {can("tickets.raise") && <LinkButton href="#/raise" variant="gold"><Plus className="size-4" />Raise a ticket</LinkButton>}
        </div>
      </div>

      <SetupChecklist />

      {/* ---------- headline numbers */}
      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {board && (
          <Metric href="#/rooms" icon={<BedDouble />} label="Occupancy" value={`${Math.round((count("occupied") / (total || 1)) * 100)}%`} tone="text-aqua"
            foot={
              <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-edge/[0.06]">
                {ROOM_STATE_ORDER.map((s) => count(s) > 0 && <div key={s} className={ROOM_STATE[s].solid} style={{ width: (count(s) / (total || 1)) * 100 + "%" }} title={`${ROOM_STATE[s].label}: ${count(s)}`} />)}
              </div>
            }
          />
        )}
        {stats && (
          <Metric href="#/support" icon={<LifeBuoy />} label="Open tickets" value={String(stats.open)} tone="text-fg"
            foot={<span className="text-[13px]"><b className={stats.atRisk ? "text-amber" : "text-mute"}>{stats.atRisk}</b> <span className="text-mute">at risk ·</span> <b className={stats.breached ? "text-red" : "text-mute"}>{stats.breached}</b> <span className="text-mute">late</span></span>}
          />
        )}
        {net.data && (
          <Metric href="#/network" icon={<Globe />} label="Internet" value={primary?.latestReading ? `${primary.latestReading.latencyMs} ms` : "—"} tone={!primary?.latestReading ? "text-mute" : primary.latestReading.status === "healthy" ? "text-green" : "text-amber"}
            foot={<span className="truncate text-[13px] text-mute">{primary ? (primary.latestReading ? <>via <b className="text-fg/90">{primary.label}</b></> : <>{primary.label}: not measured yet</>) : "No primary link"}</span>}
          />
        )}
        {board && (
          <Metric href="#/rooms" icon={<CalendarClock />} label="Arriving today" value={String(board.arrivalCount)} tone="text-violet"
            foot={<span className="text-[13px] text-mute"><b className="text-green">{count("vacant")}</b> ready · <b className="text-gold">{count("cleaning")}</b> to clean</span>}
          />
        )}
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        {/* ---------- needs attention */}
        <Card className="p-6">
          <PanelHead title="Needs attention" icon={<TriangleAlert className="size-4 text-amber" />} />
          {urgent + unassigned + risky.length + badLinks.length + deviceRooms.length === 0 ? (
            <p className="py-6 text-center text-mute">{rooms.loading || tickets.loading || net.loading ? "Checking status…" : rooms.error || tickets.error || (can("network.view") && !net.data) ? "Some checks are unavailable. Refresh to retry." : stats && (stats.atRisk || stats.breached) ? <a href="#/support">Review urgent tickets</a> : "No current alerts."}</p>
          ) : (
            <ul className="divide-y divide-edge/[0.06]">
              {urgent>0 && <Row href="#/rooms" icon={<AlarmClock className="size-4 text-red"/>} title={urgent+" units still unavailable for arrivals"} sub="Overdue or due within two hours. Check departures and cleaning before check-in." right={<ArrowRight className="size-4"/>}/>}
              {unassigned>0 && <Row href={can("maintenance.assign")?"#/cleaning":"#/rooms"} icon={<BedDouble className="size-4 text-amber"/>} title={unassigned+" cleaning jobs without an assignee"} sub="Review the housekeeping roster." right={<ArrowRight className="size-4"/>}/>}
              {risky.slice(0, 5).map((t) => (
                <Row key={t.id} href={"#/ticket/" + t.id} icon={<AlarmClock className={cx("size-4", t.sla === "breached" ? "text-red" : "text-amber")} />}
                  title={t.title} sub={`${t.number} · ${t.roomNumber ? "Room " + t.roomNumber : "Property"}`}
                  right={<StatusPill tone={t.sla === "breached" ? "red" : "amber"}>{t.sla === "breached" ? "Late" : "At risk"}</StatusPill>} />
              ))}
              {badLinks.map((l) => (
                <Row key={l.id} href="#/network" icon={<Wifi className="size-4 text-amber" />} title={`${l.label} is ${l.latestReading!.status}`}
                  sub={`${l.latestReading!.latencyMs} ms · loss ${l.latestReading!.packetLossPct}%`} right={<StatusPill tone={l.latestReading!.status === "down" ? "red" : "amber"} caps>{l.latestReading!.status}</StatusPill>} />
              ))}
              {deviceRooms.slice(0, 5).map((r) => (
                <Row key={r.id} href={"#/rooms/" + r.number} icon={<TriangleAlert className="size-4 text-amber" />} title={`Room ${r.number}: ${r.deviceIssues} device problem${r.deviceIssues > 1 ? "s" : ""}`}
                  sub={ROOM_STATE[r.state].label} right={<ArrowRight className="size-4 text-mute" />} />
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-5">
          {/* ---------- arrivals */}
          {board && (
            <Card className="p-6">
              <PanelHead title="Arriving today" icon={<CalendarClock className="size-4 text-violet" />} href="#/rooms" />
              {arrivals.length ? (
                <ul className="divide-y divide-edge/[0.06]">
                  {arrivals.slice(0, 6).map((r) => (
                    <Row key={r.id} href={"#/rooms/" + r.number} icon={<BedDouble className={cx("size-4", ROOM_STATE[r.state].text)} />} title={`Room ${r.number}`}
                      sub={`${r.typeName ?? ""}${r.state === "cleaning" ? " · still being cleaned" : ""}`} right={<span className="font-mono text-sm text-violet">{arrivalText(r.arrivalAt!)}</span>} />
                  ))}
                </ul>
              ) : <p className="py-4 text-sm text-mute">No arrivals booked for today. Book rooms from the Rooms page.</p>}
            </Card>
          )}
          {/* ---------- energy */}
          {energy.data?.configured && energy.data.now && <EnergyGlance e={energy.data} />}
          {/* ---------- CCTV and TV */}
          {vision.data && vision.data.cameras.length > 0 && <VisionGlance v={vision.data} />}
          {media.data && media.data.channels.length > 0 && <MediaGlance m={media.data} reload={media.reload} />}
          {/* ---------- facilities */}
          {fac.data && (
            <Card className="p-6">
              <PanelHead title="Facilities now" icon={<Globe className="size-4 text-aqua" />} href="#/facilities" />
              <div className="flex flex-wrap gap-2">
                {fac.data.facilities.filter((f) => f.guestFacing !== false).map((f) => (
                  <a key={f.id} href="#/facilities" className="inline-flex items-center gap-2 rounded-full border border-edge/10 bg-edge/[0.03] py-1 pr-1 pl-3 text-[13px] text-fg no-underline hover:bg-edge/[0.06]">
                    {f.name}<OpenBadge open={f.openNow} />
                  </a>
                ))}
              </div>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function EnergyGlance({ e }: { e: EnergyOverview }) {
  const n = e.now!, t = e.today!;
  const fig = (label: string, value: string, color: string) => (
    <div className="min-w-0"><div className="flex items-center gap-1.5 text-xs text-mute"><svg width="8" height="8" aria-hidden><rect width="8" height="8" rx="2" fill={color} /></svg>{label}</div><div className="text-lg font-semibold tabular-nums">{value}</div></div>
  );
  const kw = (v: number) => `${v.toLocaleString("en-GB", { maximumFractionDigits: v < 10 ? 1 : 0 })} kW`;
  return (
    <Card className="viz energy-glance p-6">
      <PanelHead title="Power now" icon={<Zap className="size-4 text-gold" />} href="#/energy" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {fig("Solar", kw(n.solarKw), "var(--e-solar)")}
        {fig("Battery", `${Math.round(n.socPct)}%`, "var(--e-batt)")}
        {fig("Mains", n.gridUp ? kw(Math.max(0, n.gridKw)) : "Off", "var(--e-mains)")}
        {fig("Green today", `${t.renewablePct}%`, "var(--e-solar)")}
      </div>
      {!n.gridUp && <p className="mt-3 text-sm text-amber">Mains are off: running on {n.genKw > 0 ? "the generator" : "the battery"}.</p>}
    </Card>
  );
}

// TV: what each channel is showing, with its progress, in the cinema style of the TV & media page.
function MediaGlance({ m, reload }: { m: MediaOverview; reload: () => void }) {
  const now = useNow();
  const live = m.channels.filter((c) => c.now);
  const soonest = Math.min(...live.map((c) => Date.parse(c.now!.end)));
  useEffect(() => { // fetch what comes next when a programme ends
    if (!Number.isFinite(soonest)) return;
    const id = window.setTimeout(reload, Math.min(10 * 60000, Math.max(5000, soonest - Date.now() + 800)));
    return () => clearTimeout(id);
  }, [soonest, reload]);
  const clockOf = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Nairobi" });
  return (
    <div className="glance-cinema media-glance">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-semibold tracking-wide"><Tv className="size-4 text-gold" />ON TV NOW</div>
        <a href="#/media" className="inline-flex items-center gap-1 text-[13px] no-underline">Open <ArrowRight className="size-3.5" /></a>
      </div>
      <ul className="space-y-2.5">
        {m.channels.slice(0, 4).map((c) => {
          const p = c.now ? progressOf(c.now, now) : 0;
          return (
            <li key={c.id} className="flex items-center gap-3" data-channel={c.id}>
              <div className="glance-thumb" style={tint(c.now?.title || c.name)}><span className="cine-badge">{c.now && <span className="cine-dot" />}{c.number}</span></div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">{c.now ? c.now.title : "Off air"}</div>
                <div className="truncate text-xs text-mute">{c.name}{c.now ? ` · until ${clockOf(c.now.end)}` : ""}</div>
                {c.now && <div className="cine-bar mt-1.5"><span style={{ width: `${p * 100}%` }} /></div>}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 text-xs text-mute">{m.screensOnline} of {m.screens.length} screens on{m.roomTvsTotal ? ` · ${m.roomTvsConnected} of ${m.roomTvsTotal} room TVs connected` : ""} · {m.campaignsRunning} advert campaign{m.campaignsRunning === 1 ? "" : "s"} · {m.adPlaysToday} plays today</div>
    </div>
  );
}

// CCTV: four cameras live (a slow refresh, and only while the page is open), and what needs checking.
function VisionGlance({ v }: { v: VisionOverview }) {
  const four = [...v.cameras.filter((c) => c.status !== "offline"), ...v.cameras.filter((c) => c.status === "offline")].slice(0, 4);
  return (
    <div className="glance-cinema vision-glance">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold tracking-wide"><Cctv className="size-4 text-gold" />CAMERAS</div>
        <div className="flex items-center gap-2">
          {v.needsAttention ? <StatusPill tone="red" pulse>{v.needsAttention} to check</StatusPill> : null}
          <a href="#/vision" className="inline-flex items-center gap-1 text-[13px] no-underline">Open <ArrowRight className="size-3.5" /></a>
        </div>
      </div>
      <div className="glance-cams">{four.map((c) => <GlanceCam key={c.id} cam={c} />)}</div>
      <div className="mt-3 text-xs text-mute">{v.online} of {v.cameras.length} live{v.offline ? ` · ${v.offline} offline` : ""}{v.last24h ? ` · ${v.last24h.person + v.last24h.motion} people or movement and ${v.last24h.vehicle} vehicle sightings in 24 h` : ""}</div>
    </div>
  );
}
function GlanceCam({ cam }: { cam: Camera }) {
  const f = useFrame(`/v1/vision/cameras/${cam.id}/frame`, 6000);
  return (
    <a href="#/vision" className="cam-tile block" data-camera={cam.id} aria-label={`${cam.name}, open CCTV`}>
      {f.src && !f.err ? <img src={f.src} alt={`${cam.name} live`} /> : <div className="cam-off">{f.err ? "Offline" : "…"}</div>}
      <div className="cam-label"><span className="truncate">{cam.name}</span></div>
    </a>
  );
}

function Metric({ href, icon, label, value, tone, foot }: { href: string; icon: ReactNode; label: string; value: string; tone: string; foot: ReactNode }) {
  return (
    <a href={href} className="group block text-fg no-underline">
      <Card className="h-full p-5 transition duration-300 group-hover:-translate-y-0.5 group-hover:border-edge/15">
        <div className="flex items-center justify-between">
          <SectionTitle className="mb-0">{label}</SectionTitle>
          <span className="text-mute transition group-hover:text-fg [&>svg]:size-[18px]">{icon}</span>
        </div>
        <div className={cx("mt-3 text-4xl font-semibold tracking-tight tabular-nums", tone)}>{value}</div>
        <div className="mt-3 flex min-h-5 items-center">{foot}</div>
      </Card>
    </a>
  );
}

function PanelHead({ title, icon, href }: { title: string; icon: ReactNode; href?: string }) {
  return (
    <div className="mb-3 flex items-center justify-between">
      <SectionTitle className="mb-0 flex items-center gap-2">{icon}{title}</SectionTitle>
      {href && <a href={href} className="inline-flex items-center gap-1 text-[13px] no-underline">Open <ArrowRight className="size-3.5" /></a>}
    </div>
  );
}

function Row({ href, icon, title, sub, right }: { href: string; icon: ReactNode; title: string; sub: string; right: ReactNode }) {
  return (
    <li>
      <a href={href} className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-3 text-fg no-underline transition hover:bg-edge/[0.04]">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-edge/[0.05]">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{title}</span>
          <span className="block truncate text-[13px] text-mute">{sub}</span>
        </span>
        {right}
      </a>
    </li>
  );
}
