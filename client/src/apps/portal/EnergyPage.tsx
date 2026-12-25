// Maiki Energy: where the property's power comes from right now (a live power-flow picture), what it costs and saves,
// how green it is, what the property uses (loads, rooms), the equipment and its health, and what to do next.
// Managers switch smart loads and room energy savers; admins set up equipment, loads and prices. Live: the page
// refreshes when new readings arrive. Charts follow the data-viz rules (components/charts.tsx); each entity keeps one
// colour everywhere (index.css: --e-solar, --e-batt, --e-gen, --e-mains, --e-use).
import { useEffect, useState, type ReactNode } from "react";
import {
  AlertTriangle, BatteryCharging, BatteryFull, Building2, CarFront, Cpu, Droplets, Factory, Gauge, Info, Leaf, Plug, PlugZap, Plus, Power, Printer, Sun, ThermometerSun, Trash2, TreePine, UtilityPole, Wrench, Zap,
} from "lucide-react";
import { errText, get, post } from "../../api/client";
import type {
  EnergyTelemetry, EnergyAsset, EnergyAssetKind, EnergyEvent, EnergyInsight, EnergyLoad, EnergyMode, EnergyOverview, EnergyPortfolioRow, EnergyReading, EnergySettings, EnergyTotals, LoadKind, RoomEnergy,
} from "../../api/types";
import { ChartCard, LineChart, Nothing, SimpleTable, Stat, StackedBars, download } from "../../components/charts";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Chip, Empty, Freshness, Input, Label, LoadError, Loading, PageHeader, Select, StatusPill } from "../../components/ui";
import { useAsync, useNow } from "../../hooks";
import { cx } from "../../lib/format";
import { usePortal } from "./context";

// ------------------------------------------------------------------ words and numbers
export const nf = (v: number | null | undefined, d = 0) => v == null || !Number.isFinite(v) ? "–" : v.toLocaleString("en-GB", { maximumFractionDigits: d, minimumFractionDigits: d });
export const kw = (v: number) => `${nf(v, Math.abs(v) < 10 ? 1 : 0)} kW`;
export const kwh = (v: number) => (Math.abs(v) >= 10000 ? `${nf(v / 1000, 1)} MWh` : `${nf(v, Math.abs(v) < 10 ? 1 : 0)} kWh`);
export const kes = (v: number) => `KES ${nf(Math.round(v))}`;
export const co2 = (kg: number) => (kg >= 1000 ? `${nf(kg / 1000, 1)} t` : `${nf(kg)} kg`);
export const hours = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 10 ? `${Math.floor(h)} h ${Math.round((h % 1) * 60)} min` : `${Math.round(h)} h`);
export const mins = (m: number) => (m < 60 ? `${m} min` : hours(m / 60));
export const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Nairobi" });
export const dayShort = (ymd: string) => new Date(ymd + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export const dateYear = (ymd: string) => new Date(ymd + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Nairobi" });

export const MODE: Record<EnergyMode, [string, "green" | "aqua" | "amber" | "red" | "gold"]> = {
  solar: ["Running on solar", "green"], solar_grid: ["Solar and mains", "green"], grid: ["On mains power", "aqua"], battery_grid: ["Battery and mains", "aqua"],
  battery: ["Mains off: on battery", "amber"], generator: ["Mains off: on the generator", "amber"], short: ["Not enough power", "red"],
};
export const ASSET: Record<EnergyAssetKind, [string, ReactNode]> = {
  solar_array: ["Solar array", <Sun className="size-5" />], battery: ["Battery", <BatteryFull className="size-5" />], inverter: ["Inverter", <Cpu className="size-5" />],
  generator: ["Generator", <Factory className="size-5" />], grid: ["Mains connection", <UtilityPole className="size-5" />], ev_charger: ["EV charger", <CarFront className="size-5" />],
  solar_water_heater: ["Solar water heater", <Droplets className="size-5" />], meter: ["Smart meter", <Gauge className="size-5" />],
};
const CAP_HINT: Record<EnergyAssetKind, string> = {
  solar_array: "kWp per panel (e.g. 0.55)", battery: "kWh per unit", inverter: "kW per unit", generator: "kVA", grid: "kVA supply", ev_charger: "kW per charger", solar_water_heater: "litres per unit", meter: "0",
};
export const LOAD_KIND: Record<LoadKind, string> = {
  kitchen: "Kitchen", laundry: "Laundry", pool_pump: "Pool pump", water_heating: "Water heating", hvac: "Air conditioning", lighting: "Lighting", lifts: "Lifts",
  ev_charging: "EV charging", water_pumps: "Water pumps", it_security: "IT and security", other: "Other",
};
export const PRIORITY: Record<EnergyLoad["priority"], [string, string]> = {
  essential: ["Essential", "Never switched off"], comfort: ["Comfort", "Switched off only when the battery is very low"], deferrable: ["Can wait", "Switched off first to save the battery"],
};
export const EVENT_ICON: Record<string, ReactNode> = {
  grid_lost: <UtilityPole className="size-4 text-amber" />, grid_back: <UtilityPole className="size-4 text-green" />, gen_started: <Factory className="size-4 text-amber" />,
  gen_stopped: <Factory className="size-4 text-mute" />, shed: <PlugZap className="size-4 text-amber" />, restored: <Plug className="size-4 text-green" />,
  battery_low: <AlertTriangle className="size-4 text-red-soft" />, blackout: <AlertTriangle className="size-4 text-red-soft" />, inverter_hot: <ThermometerSun className="size-4 text-amber" />,
  switched: <Power className="size-4 text-mute" />, saver: <Leaf className="size-4 text-green" />, panels_cleaned: <Sun className="size-4 text-green" />, equipment: <Wrench className="size-4 text-mute" />,
};

type Row = Record<string, unknown>;
const asRows = <T,>(x: T[]) => x as unknown as Row[];

// ------------------------------------------------------------------ page
import { RoomMeters } from "./RoomHardware";
export function EnergyPage() {
  const { pid } = usePortal();
  return <PropertyEnergy key={pid} />;
}

function PropertyEnergy() {
  const { pid, me, can, propertyName } = usePortal();
  const isSuper = !!me.superAdmin;
  const [view, setView] = useState<"this" | "all">("this");
  const o = useAsync(() => get<EnergyOverview>(`/v1/properties/${pid}/energy`), [pid], { refreshOnFocus: true, live: (e) => e.type === "energy" && e.propertyId === pid });
  const d = o.data;
  const { reload } = o;
  const poll = view === "this" && (!d || (d.telemetry && d.telemetry.status !== "unconfigured"));
  useEffect(() => {
    if (!poll) return;
    const timer = window.setInterval(reload, 15000);
    return () => window.clearInterval(timer);
  }, [poll, reload]);
  const mode = d?.now?.mode ? MODE[d.now.mode] : null;
  return (
    <div className="energy">
      <PageHeader eyebrow="Maiki Energy" title="Energy" sub={`${view === "all" ? "All properties" : propertyName || "This property"}${!d?.telemetry && d?.system?.solarKwp ? ` · ${nf(d.system.solarKwp)} kWp solar · ${nf(d.system.batteryKwh)} kWh battery` : ""}`}
        actions={<span className="flex flex-wrap items-center gap-2">
          {mode && view === "this" && <StatusPill tone={mode[1]} pulse={mode[1] !== "green"} className="energy-mode">{mode[0]}</StatusPill>}
          {d?.telemetry ? <Button size="sm" onClick={reload} disabled={o.loading}>Refresh</Button>
            : <Freshness at={o.updatedAt} onRefresh={reload} loading={o.loading} />}
          {d?.configured && view === "this" && <Button size="sm" variant="ghost" className="no-print energy-print" onClick={() => window.print()}><Printer className="size-4" />Save as PDF</Button>}
          {isSuper && (
            <Select aria-label="Which property" className="w-52" value={view} onChange={(e) => setView(e.target.value as "this" | "all")}>
              <option value="this">{propertyName || "This property"}</option>
              <option value="all">All properties, side by side</option>
            </Select>
          )}
        </span>} />
      {view==="this" && can("rooms.view") && <RoomMeters pid={pid}/>}
      {view === "all" ? <Portfolio /> : !d ? (o.error != null ? <LoadError error={o.error} /> : <Loading label="Reading the inverters…" />)
        : d.telemetry ? <MeterReadings data={d.telemetry} failed={o.error != null} />
        : !d.configured ? <NotSetUp canSetup={can("energy.setup")} reload={o.reload} />
          : <><p className="mb-4 text-sm font-semibold">Demo - Simulated energy readings</p><Configured d={d} reload={o.reload} /></>}
    </div>
  );
}

function MeterTrend({ data, now }: { data: EnergyTelemetry; now: number }) {
  const metrics = { loadKw: "Property load", solarKw: "Solar", gridKw: "Grid", batteryKw: "Battery", socPct: "Battery charge", inverterKw: "Inverter", generatorKw: "Generator", heatPumpKw: "Heat pumps" };
  type Metric = keyof typeof metrics;
  const [chosen, choose] = useState<Metric>("loadKw");
  const history = data.history || [];
  const available = (Object.keys(metrics) as Metric[]).filter(k => history.some(s => s.values[k] != null));
  const key = available.includes(chosen) ? chosen : available[0];
  const start = now - 3600000;
  const points = history.flatMap(s => {
    const value = s.values[key];
    const t = Date.parse(s.at);
    return value == null || t < start ? [] : [{ t, value }];
  });
  const min = Math.min(0, ...points.map(p => p.value));
  const max = Math.max(0, ...points.map(p => p.value));
  const unit = key === "socPct" ? "%" : " kW";
  const y = (v: number) => 134 - 124 * (v - min) / (max - min || 1);
  return <Card className="min-w-0 p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Last hour</h3>
      {available.length > 0 && <Select aria-label="Measured channel" value={key} onChange={e => choose(e.target.value as Metric)}>
        {available.map(k => <option key={k} value={k}>{metrics[k]}</option>)}
      </Select>}
    </div>
    {points.length === 0 ? <p className="my-5 text-sm text-mute">No measurements in the last hour.</p> : <>
      <p className="mt-3 text-sm text-mute">{points.length} readings / {unit.trim()} / EAT</p>
      <svg viewBox="0 0 600 164" className="w-full" role="img" aria-label={metrics[key] + " readings over the last hour"}>
        {[...new Set([min, 0, max])].map(v => <g key={v}>
          <text x="56" y={y(v)+4} textAnchor="end" fill="currentColor" fontSize="12">{nf(v, 2)}</text>
          <line x1="64" x2="578" y1={y(v)} y2={y(v)} stroke="currentColor" opacity=".18" />
        </g>)}
        {points.map(p => <circle key={p.t} cx={64 + 514 * (p.t - start) / 3600000} cy={y(p.value)} r="2.5" fill="var(--e-solar)">
          <title>{clock(new Date(p.t).toISOString()) + " / " + p.value + unit}</title>
        </circle>)}
        {[0, 1, 2, 3, 4].map(i => <text key={i} x={64 + i * 128.5} y="158" textAnchor="middle" fontSize="12" fill="currentColor">{clock(new Date(start + i * 900000).toISOString()).slice(0, 5)}</text>)}
      </svg>
      <p className="text-xs text-mute">Each dot is a measurement. Gaps indicate missing readings.
        {key === "gridKw" && " Negative values show export."}
        {key === "batteryKw" && " Negative values show charging."}
        {key === "inverterKw" && " Negative values show AC input."}</p>
    </>}
  </Card>;
}

function AlarmPanel({ data }: { data: EnergyTelemetry }) {
  return <Card className="p-5">
    <h3 className="font-semibold">Alarm history</h3>
    <div className="mt-3 max-h-64 overflow-auto text-sm">
      {!data.events?.length && <p className="text-mute">No alarm changes recorded.</p>}
      {data.events?.map(event => <div key={event.at} className="border-b border-current/10 py-2">
        <div className="text-xs text-mute">{when(event.at)} EAT</div>
        {event.alarms.join(" / ") || "No active alarms reported"}
      </div>)}
    </div>
  </Card>;
}

function MonitoredSites({ sites }: { sites: { id: string; name: string; telemetry: EnergyTelemetry }[] }) {
  const now = useNow();
  return <Card className="mb-5 p-5">
    <h3 className="mb-3 font-semibold">Connected properties</h3>
    <SimpleTable head={["Property", "Status", "Solar", "Load", "Battery", "Alarms", "Measured (EAT)"]} rows={sites.map(({ name, telemetry: d }) => {
      const expired = d.at && now - Date.parse(d.at) >= (d.maxAgeMs ?? 0);
      const status = d.status === "current" && expired ? "stale" : d.status;
      const v = status === "current" ? d.values : undefined;
      return [name, status, v?.solarKw == null ? "-" : kw(v.solarKw), v?.loadKw == null ? "-" : kw(v.loadKw),
        v?.socPct == null ? "-" : nf(v.socPct, 1) + "%", status === "current" ? d.alarms?.join(", ") || "-" : "Unknown", d.at ? when(d.at) : "-"];
    })} />
  </Card>;
}

function MeterReadings({ data, failed }: { data: EnergyTelemetry; failed: boolean }) {
  const now = useNow();
  const expired = data.at && now - Date.parse(data.at) >= (data.maxAgeMs ?? 0);
  const status = failed ? "offline" : data.status === "current" && expired ? "stale" : data.status;
  const v = status === "current" ? data.values : undefined;
  const message = {
    current: "Measured power",
    offline: "Connection lost. Retrying automatically.",
    stale: "Reading expired. Waiting for a new measurement.",
    unconfigured: "No meter connected. Configure this property in MAIKI_NOVA_SITES on the server.",
  };
  const direction = (n: number | undefined, positive: string, negative: string) =>
    n == null || n === 0 ? "" : n > 0 ? positive : negative;
  const rows: [string, number | undefined, string, ReactNode][] = [
    ["Solar", v?.solarKw, "", <Sun />],
    ["Property load", v?.loadKw, "", <Building2 />],
    ["Grid", v?.gridKw, direction(v?.gridKw, "Importing", "Exporting"), <UtilityPole />],
    ["Generator", v?.generatorKw, "", <Factory />],
    ["Battery", v?.batteryKw, direction(v?.batteryKw, "Discharging", "Charging"), <BatteryCharging />],
    ["Battery charge", v?.socPct, "", <BatteryFull />],
    ["Inverter", v?.inverterKw, direction(v?.inverterKw, "AC output", "AC input"), <Cpu />],
    ["Heat pumps", v?.heatPumpKw, "", <ThermometerSun />],
  ];
  return <div className="space-y-4">
    <Card className="p-5">
      <div className="text-sm text-mute">TBB NOVA - Read only</div>
      <h2 className="text-lg font-semibold">{message[status]}</h2>
      {status === "current" && <div className="my-2 flex flex-wrap gap-3 text-sm">
        <StatusPill tone="green" pulse>Monitoring</StatusPill>
        {v?.gridUp != null && <span>Grid {v.gridUp ? "available" : "unavailable"}</span>}
        {v?.inverterFault != null && <span>{v.inverterFault ? "Inverter fault" : "No inverter fault reported"}</span>}
      </div>}
      {status === "current" && data.alarms?.map(a => <div key={a} role="alert" className="my-2 flex items-center gap-2 font-semibold text-amber-600"><AlertTriangle className="size-4" />{a}</div>)}
      {data.checkedAt && <p className="text-sm text-mute">Server last checked {Math.max(0, Math.floor((now - Date.parse(data.checkedAt)) / 1000))} seconds ago</p>}
      {data.at && <p className="text-sm">Last measurement {new Date(data.at).toLocaleString("en-GB", { timeZone: "Africa/Nairobi" })} EAT</p>}
    </Card>
    {v && <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {rows.map(([label, value, detail, icon]) => <Card key={label} className="p-5">
        <div className="flex items-center gap-2 text-mute">{icon}{label}</div>
        <div className="mt-3 text-2xl font-semibold tabular-nums">{value == null ? "Unavailable" :
          Math.abs(value).toLocaleString("en-GB", { maximumFractionDigits: 3 }) + (label === "Battery charge" ? "%" : " kW")}</div>
        <div className="text-sm">{detail}</div>
      </Card>)}
    </div>}
    {data.history && <div className="grid gap-4 lg:grid-cols-[2fr_1fr]"><MeterTrend data={data} now={now} /><AlarmPanel data={data} /></div>}
    <p className="text-sm text-mute">Only metered channels are shown as readings. Heat pumps require a separate measurement. Historical totals and equipment controls are unavailable in this view.</p>
  </div>;
}

function NotSetUp({ canSetup, reload }: { canSetup: boolean; reload: () => void }) {
  return (
    <div className="space-y-5">
      <Empty icon={<Sun className="size-8 opacity-60" />}>
        No solar, battery, inverter, generator or mains connection is set up for this property yet.
        {!canSetup && <div className="mt-1 text-xs">An admin can add them here.</div>}
      </Empty>
      {canSetup && <Equipment onChange={reload} />}
      {canSetup && <Loads onChange={reload} />}
    </div>
  );
}

function Configured({ d, reload }: { d: EnergyOverview; reload: () => void }) {
  const { can } = usePortal();
  const now = d.now!;
  return (
    <div className="space-y-5">
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <PowerFlow d={d} />
        <Kpis d={d} />
      </div>
      <SystemTiles d={d} />
      {(d.insights?.length ?? 0) > 0 && <Insights list={d.insights!} reload={reload} />}
      <div className="grid gap-5 lg:grid-cols-2">
        <PowerChart />
        <BatteryChart reserve={d.settings.battery_reserve_pct} shedAt={d.settings.shed_at_pct} hasBattery={d.system.batteryKwhInstalled > 0} />
      </div>
      <Daily />
      <div className="grid gap-5 lg:grid-cols-2">
        <Loads onChange={reload} shedNow={d.shedNow || []} />
        <Rooms onChange={reload} />
      </div>
      <Equipment onChange={reload} health={d.health} today={d.today} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Events />
        <Settings s={d.settings} canEdit={can("energy.setup")} onSaved={reload} />
      </div>
      <p className="text-xs text-mute">Readings every {d.stepMinutes} min, {now ? `last at ${clock(now.at)}` : ""}. Until the inverters and meters are connected, these are simulated from this property's equipment, loads and rooms.</p>
    </div>
  );
}

// ------------------------------------------------------------------ live power flow (Deye-style layout, Nova-style gauges)
// Solar top left, mains top right, battery bottom left, loads bottom right, generator below the inverter in the middle.
// Wires run at right angles; beads move the way power flows (faster for more power). Values beside each node.
const ringLen = (r: number) => 2 * Math.PI * r;
function FlowNode({ x, y, color, icon, off }: { x: number; y: number; color: string; icon: ReactNode; off?: boolean }) {
  return (
    <g className={cx("flow-node", off && "is-off")}>
      <circle cx={x} cy={y} r="38" fill="var(--viz-surface)" stroke={off ? "var(--viz-axis)" : color} strokeWidth="2" />
      <circle cx={x} cy={y} r="31" fill={off ? "var(--viz-grid)" : color} fillOpacity={off ? 1 : 0.15} />
      <g transform={`translate(${x - 15} ${y - 15})`} style={{ color: off ? "var(--viz-axis)" : color }}>{icon}</g>
    </g>
  );
}
function FlowText({ x, y, anchor, label, value, sub, sub2 }: { x: number; y: number; anchor: "start" | "end" | "middle"; label: string; value: string; sub?: string; sub2?: string }) {
  return (
    <g>
      <text x={x} y={y} textAnchor={anchor} className="fill-mute text-[12.5px] font-medium tracking-wide uppercase">{label}</text>
      <text x={x} y={y + 25} textAnchor={anchor} className="fill-fg text-[22px] font-semibold tabular-nums">{value}</text>
      {sub && <text x={x} y={y + 44} textAnchor={anchor} className="fill-mute text-[12px]">{sub}</text>}
      {sub2 && <text x={x} y={y + 60} textAnchor={anchor} className="fill-mute text-[12px]">{sub2}</text>}
    </g>
  );
}
function PowerFlow({ d }: { d: EnergyOverview }) {
  const n = d.now!, sys = d.system, t = d.today!, b = d.breakdown;
  const has = { solar: sys.solarKwpInstalled > 0, grid: sys.gridKva > 0, batt: sys.batteryKwhInstalled > 0, gen: sys.generatorKva > 0 };
  const wires: { key: string; path: string; kw: number; color: string; show: boolean }[] = [
    { key: "Solar", path: "M120 120 V186 H320", kw: n.solarKw, color: "var(--e-solar)", show: has.solar },
    { key: "Mains", path: "M640 120 V186 H440", kw: n.gridUp ? n.gridKw : 0, color: "var(--e-mains)", show: has.grid },
    { key: "Battery", path: "M320 226 H120 V284", kw: n.batteryKw, color: "var(--e-batt)", show: has.batt },
    { key: "Loads", path: "M440 226 H640 V284", kw: n.loadKw, color: "var(--e-use)", show: true },
    { key: "Generator", path: "M380 318 V254", kw: n.genKw, color: "var(--e-gen)", show: has.gen },
  ];
  const ref = Math.max(20, sys.inverterKw || 50);
  const speed = (v: number) => `${Math.max(0.45, 2.2 - (Math.abs(v) / ref) * 2.4).toFixed(2)}s`;
  const soc = Math.max(0, Math.min(100, n.socPct));
  const battState = n.batteryKw > 0.1 ? `charging ${kw(n.batteryKw)}` : n.batteryKw < -0.1 ? `supplying ${kw(-n.batteryKw)}` : "idle";
  const invLoad = d.health?.inverter?.loadPct ?? 0;
  const genAvail = sys.generatorKw > 0;
  const summary = `Solar ${kw(n.solarKw)}, loads ${kw(n.loadKw)}, mains ${n.gridUp ? (n.gridKw >= 0 ? `supplying ${kw(n.gridKw)}` : `taking ${kw(-n.gridKw)}`) : "off"}, battery ${nf(n.socPct)}% ${battState}${n.genKw > 0 ? `, generator ${kw(n.genKw)}` : ""}.`;
  return (
    <Card className="viz power-flow p-4 sm:p-5">
      <div className="mb-1 flex flex-wrap items-start justify-between gap-2">
        <div><h2 className="text-base font-semibold">System flow</h2><p className="text-xs text-mute">Live, every {d.stepMinutes} min · beads move the way power flows</p></div>
        {n.shedKw > 0 && <Chip className="border-amber/40 text-amber"><PlugZap className="size-3.5" />{kw(n.shedKw)} switched off to save the battery</Chip>}
      </div>
      <svg viewBox="0 0 760 470" className="block h-auto w-full" role="img" aria-label={summary}>
        {wires.filter((w) => w.show).map((w) => {
          const active = Math.abs(w.kw) > 0.1;
          return (
            <g key={w.key} data-edge={w.key} data-active={active ? "1" : "0"}>
              <path d={w.path} fill="none" stroke="var(--viz-grid)" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" />
              {active && <path d={w.path} fill="none" stroke={w.color} strokeOpacity="0.35" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />}
              {active && <path d={w.path} fill="none" stroke={w.color} strokeWidth="7" strokeLinecap="round" className={cx("flow-dots", w.kw < 0 && "rev")} style={{ animationDuration: speed(w.kw) }} />}
            </g>
          );
        })}
        {/* inverter */}
        <g className="flow-inverter" data-node="inverter">
          <rect x="320" y="158" width="120" height="96" rx="18" fill="var(--viz-surface)" stroke="var(--viz-axis)" strokeWidth="1.5" />
          <g transform="translate(338 172)" className="text-mute"><Cpu size={18} /></g>
          <text x="362" y="186" className="fill-mute text-[11px] font-medium tracking-wide uppercase">Inverter</text>
          <text x="380" y="218" textAnchor="middle" className="fill-fg text-[22px] font-semibold tabular-nums">{invLoad}%</text>
          <rect x="340" y="228" width="80" height="5" rx="2.5" fill="var(--viz-grid)" />
          <rect x="340" y="228" width={Math.max(3, Math.min(80, invLoad * 0.8))} height="5" rx="2.5" fill="var(--viz-axis)" />
          <text x="380" y="247" textAnchor="middle" className="fill-mute text-[11px] tabular-nums">{d.health?.inverter?.tempC != null ? `${nf(d.health.inverter.tempC)} °C · ` : ""}{nf(sys.inverterKw)} kW</text>
        </g>
        {has.solar && <g data-node="solar"><FlowNode x={120} y={78} color="var(--e-solar)" icon={<Sun size={30} />} off={n.solarKw < 0.1} />
          <FlowText x={172} y={50} anchor="start" label="Solar" value={kw(n.solarKw)} sub={`${kwh(t.solarKwh)} today`} sub2={`${nf(sys.solarKwp)} kWp`} /></g>}
        {has.grid && <g data-node="grid"><FlowNode x={640} y={78} color="var(--e-mains)" icon={<UtilityPole size={30} />} off={!n.gridUp} />
          {!n.gridUp && <line x1="614" y1="52" x2="666" y2="104" stroke="var(--viz-axis)" strokeWidth="3" strokeLinecap="round" />}
          <FlowText x={588} y={50} anchor="end" label="Mains" value={n.gridUp ? (n.gridKw < -0.1 ? `−${kw(-n.gridKw)}` : kw(Math.max(0, n.gridKw))) : "Off"}
            sub={n.gridUp ? (n.gridKw < -0.1 ? "selling to the grid" : `${kwh(t.gridInKwh)} bought today`) : "power cut"} sub2={t.outageMinutes ? `off ${mins(t.outageMinutes)} today` : `${nf(sys.gridKva)} kVA supply`} /></g>}
        {has.batt && <g data-node="battery">
          <circle cx="120" cy="326" r="45" fill="none" stroke="var(--viz-grid)" strokeWidth="5" />
          <circle cx="120" cy="326" r="45" fill="none" stroke="var(--e-batt)" strokeWidth="5" strokeLinecap="round" strokeDasharray={`${(ringLen(45) * soc) / 100} ${ringLen(45)}`} transform="rotate(-90 120 326)" />
          <FlowNode x={120} y={326} color="var(--e-batt)" icon={n.batteryKw > 0.1 ? <BatteryCharging size={30} /> : <BatteryFull size={30} />} />
          <FlowText x={180} y={300} anchor="start" label="Battery" value={`${nf(n.socPct)}%`} sub={battState} sub2={n.autonomyHours != null && n.batteryKw < -0.1 ? `lasts ~${hours(n.autonomyHours)}` : `${nf(sys.batteryKwh)} kWh`} /></g>}
        <g data-node="loads"><FlowNode x={640} y={326} color="var(--e-use)" icon={<Building2 size={30} />} />
          <FlowText x={588} y={300} anchor="end" label="Loads" value={kw(n.loadKw)} sub={b ? `rooms ${kw(b.rooms)} · essential ${kw(b.essential)}` : `peak ${kw(t.peakKw)} today`} sub2={b ? `${b.loadsOn} of ${b.loadsTotal} loads on` : undefined} /></g>
        {has.gen && <g data-node="generator"><FlowNode x={380} y={360} color="var(--e-gen)" icon={<Factory size={30} />} off={n.genKw <= 0} />
          <FlowText x={380} y={422} anchor="middle" label="Generator" value={n.genKw > 0 ? kw(n.genKw) : genAvail ? "Standby" : "Unavailable"} sub={t.genMinutes ? `ran ${mins(t.genMinutes)} today` : `${nf(sys.generatorKva)} kVA, ready`} /></g>}
      </svg>
    </Card>
  );
}

// TBB Nova-style tiles: one per part of the system, an accent bar in its colour, a gauge where it helps.
function Ring({ pct, color, label }: { pct: number; color: string; label: string }) {
  const r = 26, c = ringLen(r), p = Math.max(0, Math.min(100, pct));
  return (
    <svg width="68" height="68" viewBox="0 0 68 68" role="img" aria-label={label} className="shrink-0">
      <circle cx="34" cy="34" r={r} fill="none" stroke="var(--viz-grid)" strokeWidth="7" />
      {p >= 1 && <circle cx="34" cy="34" r={r} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round" strokeDasharray={`${(c * p) / 100} ${c}`} transform="rotate(-90 34 34)" />}
      <text x="34" y="39" textAnchor="middle" className="fill-fg text-[14px] font-semibold tabular-nums">{Math.round(p)}%</text>
    </svg>
  );
}
function Tile({ color, icon, title, value, badge, gauge, rows, children, kind, wide }: { wide?: boolean; color: string; icon: ReactNode; title: string; value: string; badge?: ReactNode; gauge?: ReactNode; rows: [string, string][]; children?: ReactNode; kind: string }) {
  return (
    <Card className={cx("viz sys-tile relative overflow-hidden p-4 2xl:col-span-1", wide ? "lg:col-span-3" : "lg:col-span-2")} data-tile={kind}>
      <span className="absolute inset-x-0 top-0 h-[3px]" style={{ background: color }} aria-hidden />
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in srgb, ${color} 16%, transparent)`, color }}>{icon}</span>
        <div className="min-w-0 flex-1"><div className="flex items-center justify-between gap-2 text-xs text-mute">{title}{badge}</div><div className="text-xl font-semibold tabular-nums">{value}</div></div>
        {gauge}
      </div>
      <dl className="mt-3 space-y-1 text-xs">
        {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-2"><dt className="text-mute">{k}</dt><dd className="tabular-nums">{v}</dd></div>)}
      </dl>
      {children}
    </Card>
  );
}
function SystemTiles({ d }: { d: EnergyOverview }) {
  const n = d.now!, t = d.today!, sys = d.system, h = d.health, b = d.breakdown, s = d.settings;
  const perf = t.expectedSolarKwh > 1 ? Math.round((t.solarKwh / t.expectedSolarKwh) * 100) : null;
  const genLoad = sys.generatorKw > 0 ? Math.round((n.genKw / sys.generatorKw) * 100) : 0;
  const parts: [string, number][] = b ? [["Essential", b.essential], ["Comfort", b.comfort], ["Can wait", b.deferrable], ["Rooms", b.rooms]] : [];
  const maxPart = Math.max(0.1, ...parts.map((p) => p[1]));
  const pill = (txt: string, tone: "green" | "amber" | "mute" | "red") => <StatusPill tone={tone} className="px-2 py-0 text-[10.5px]">{txt}</StatusPill>;
  return (
    <div className="sys-tiles grid gap-3 sm:grid-cols-2 lg:grid-cols-6 2xl:grid-cols-5">
      {sys.solarKwpInstalled > 0 && <Tile kind="solar" color="var(--e-solar)" icon={<Sun className="size-5" />} title="Solar" value={kw(n.solarKw)}
        gauge={<Ring pct={sys.solarKwp ? (n.solarKw / sys.solarKwp) * 100 : 0} color="var(--e-solar)" label={`Solar at ${sys.solarKwp ? Math.round((n.solarKw / sys.solarKwp) * 100) : 0}% of its size`} />}
        rows={[["Made today", kwh(t.solarKwh)], ["vs clean panels", perf !== null ? `${perf}%` : "–"], ["Unused (battery full)", kwh(t.curtailedKwh)], ["Size", `${nf(sys.solarKwp)} kWp`]]} />}
      {sys.batteryKwhInstalled > 0 && <Tile kind="battery" color="var(--e-batt)" icon={<BatteryFull className="size-5" />} title="Battery" value={n.batteryKw > 0.1 ? `+${kw(n.batteryKw)}` : n.batteryKw < -0.1 ? `−${kw(-n.batteryKw)}` : "Idle"}
        gauge={<Ring pct={n.socPct} color="var(--e-batt)" label={`Battery ${nf(n.socPct)}% charged`} />}
        rows={[["Charged / used today", `${kwh(t.batteryInKwh)} / ${kwh(t.batteryOutKwh)}`], ["Health", h?.battery ? `${h.battery.sohPct}% · ${nf(h.battery.cycles)} cycles` : "–"], ["Temperature", `${nf(n.batteryTempC)} °C`], ["Reserve kept", `${s.battery_reserve_pct}%`]]} />}
      {sys.gridKva > 0 && <Tile kind="grid" color="var(--e-mains)" icon={<UtilityPole className="size-5" />} title="Mains" value={n.gridUp ? kw(Math.max(0, n.gridKw)) : "Off"}
        badge={n.gridUp ? pill("On", "green") : pill("Power cut", "amber")}
        rows={[["Bought today", kwh(t.gridInKwh)], ["Sold today", s.export_allowed ? kwh(t.gridOutKwh) : "not allowed"], ["Off today", t.outageMinutes ? mins(t.outageMinutes) : "no cuts"], ["Cost today", kes(t.costKes)]]} />}
      {sys.generatorKva > 0 && <Tile wide kind="generator" color="var(--e-gen)" icon={<Factory className="size-5" />} title="Generator" value={n.genKw > 0 ? kw(n.genKw) : "Standby"}
        badge={n.genKw > 0 ? pill("Running", "amber") : sys.generatorKw > 0 ? pill("Ready", "green") : pill("Unavailable", "red")}
        gauge={n.genKw > 0 ? <Ring pct={genLoad} color="var(--e-gen)" label={`Generator at ${genLoad}% load`} /> : undefined}
        rows={[["Ran today", t.genMinutes ? mins(t.genMinutes) : "–"], ["Diesel today", t.genLitres ? `${nf(t.genLitres)} L · ${kes(t.dieselKes)}` : "–"], ["Last 30 days", h?.generator ? `${nf(h.generator.runHours30d, 1)} h · ${nf(h.generator.litres30d)} L` : "–"], ["Starts at battery", `${s.gen_start_pct}%`]]} />}
      <Tile wide kind="loads" color="var(--e-use)" icon={<Plug className="size-5" />} title="Loads" value={kw(n.loadKw)}
        badge={b && b.shedKw > 0 ? pill("Saving", "amber") : undefined}
        rows={b ? [["Smart switches on", `${b.smartOn} of ${b.smartTotal}`], ["Peak today", kw(t.peakKw)]] : [["Peak today", kw(t.peakKw)]]}>
        {b && <div className="mt-2 space-y-1.5" role="img" aria-label={parts.map(([k, v]) => `${k} ${kw(v)}`).join(", ")}>
          {parts.map(([k, v]) => (
            <div key={k} className="grid grid-cols-[64px_1fr_52px] items-center gap-2 text-xs">
              <span className="text-mute">{k}</span>
              <span className="h-1.5 rounded-full bg-[var(--viz-grid)]"><span className="block h-full rounded-full" style={{ width: `${Math.max(2, (v / maxPart) * 100)}%`, background: "var(--e-use)" }} /></span>
              <span className="text-right tabular-nums">{kw(v)}</span>
            </div>
          ))}
        </div>}
      </Tile>
    </div>
  );
}

// ------------------------------------------------------------------ headline figures
function Kpis({ d }: { d: EnergyOverview }) {
  const n = d.now!, t = d.today!, m = d.month!;
  const perf = t.expectedSolarKwh > 1 ? Math.round((t.solarKwh / t.expectedSolarKwh) * 100) : null;
  return (
    <div className="energy-kpis grid grid-cols-2 content-start gap-2 sm:gap-3 md:grid-cols-4 xl:grid-cols-2">
      <Stat label="Solar today" value={kwh(t.solarKwh)} note={perf !== null ? `${perf}% of what clean panels would make` : `${kw(n.solarKw)} now`} />
      <Stat label="Battery" value={`${nf(n.socPct)}%`} note={n.batteryKw > 0.1 ? `charging ${kw(n.batteryKw)}` : n.batteryKw < -0.1 ? `supplying ${kw(-n.batteryKw)}` : "idle"}>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-edge/10" aria-hidden><div className="h-full rounded-full" style={{ width: `${Math.max(2, n.socPct)}%`, background: "var(--e-batt)" }} /></div>
      </Stat>
      <Stat label="Used today" value={kwh(t.loadKwh)} note={`peak ${kw(t.peakKw)}`} />
      <Stat label="Mains today" value={kwh(t.gridInKwh)} note={t.outageMinutes ? `off for ${mins(t.outageMinutes)}` : "no outage today"} />
      <Stat label="Green power today" value={`${t.renewablePct}%`} note={`${t.selfSufficiencyPct}% from our own solar`} />
      <Stat label="Saved today" value={kes(t.savingsKes)} note={`vs ${kes(t.withoutSolarKes)} all from mains`} />
      <Stat label="Generator today" value={t.genMinutes ? mins(t.genMinutes) : "Off"} note={t.genLitres ? `${nf(t.genLitres)} L diesel` : "no diesel burnt"} />
      <Stat label="CO₂ avoided, 30 days" value={co2(m.co2KgAvoided)} note={`≈ ${nf(m.treesYear)} trees for a year`} />
    </div>
  );
}

// ------------------------------------------------------------------ what to do
function Insights({ list, reload }: { list: EnergyInsight[]; reload: () => void }) {
  const { pid, can } = usePortal();
  const toast = useToast();
  const icon = (l: EnergyInsight["level"]) => l === "alert" ? <AlertTriangle className="size-4 text-red-soft" /> : l === "warn" ? <AlertTriangle className="size-4 text-amber" /> : <Info className="size-4 text-aqua" />;
  const act = async (i: EnergyInsight, a: NonNullable<EnergyInsight["actions"]>[number]) => {
    try {
      if (a === "panels_cleaned") { await post(`/v1/properties/${pid}/energy/panels-cleaned`); toast("Recorded: panels cleaned today"); }
      if (a === "room_savers") { const r = await post<{ changed: number }>(`/v1/properties/${pid}/energy/rooms/saver`, { numbers: "empty", on: true }); toast(`Energy saver on in ${r.changed} empty room${r.changed === 1 ? "" : "s"}`); }
      if (a === "ticket") {
        const r = await post<{ ticket: { id: string; number: string }; created: boolean }>(`/v1/properties/${pid}/energy/insights/${encodeURIComponent(i.key)}/ticket`);
        toast(r.created ? `Job ${r.ticket.number} raised` : `Job ${r.ticket.number} is already open`, false, { action: { label: "Open", run: () => { location.hash = `#/ticket/${r.ticket.id}`; } } });
      }
      reload();
    } catch (e) { toast(errText(e), true); }
  };
  const label = { panels_cleaned: "Panels cleaned today", ticket: "Raise a job", room_savers: "Turn savers on" } as const;
  const allowed = (a: keyof typeof label) => can("energy.control") && (a !== "ticket" || can("tickets.raise"));
  return (
    <Card className="insights p-4 sm:p-5">
      <h2 className="mb-3 text-base font-semibold">What to do</h2>
      <ul className="divide-y divide-edge/[0.06]">
        {list.map((i) => (
          <li key={i.key} className="insight flex flex-wrap items-start gap-3 py-3 first:pt-0 last:pb-0" data-key={i.key} data-level={i.level}>
            <span className="mt-0.5">{icon(i.level)}</span>
            <div className="min-w-0 flex-1"><div className="font-medium">{i.title}</div><div className="text-sm text-mute">{i.detail}</div></div>
            <span className="flex flex-wrap gap-1.5">
              {(i.actions || []).filter(allowed).map((a) => <AsyncButton key={a} size="sm" variant="ghost" className={`no-print insight-${a}`} onClick={() => act(i, a)}>{label[a]}</AsyncButton>)}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ------------------------------------------------------------------ charts
function PowerChart() {
  const { pid } = usePortal();
  const h = useAsync(() => get<{ points: EnergyReading[] }>(`/v1/properties/${pid}/energy/history?hours=24`), [pid], { live: (e) => e.type === "energy" && e.propertyId === pid });
  const pts = h.data?.points || [];
  const series = [{ key: "solarKw", name: "Solar", color: "var(--e-solar)" }, { key: "loadKw", name: "Property use", color: "var(--e-use)" }, { key: "gridKw", name: "Mains", color: "var(--e-mains)" }];
  const outageMin = pts.filter((p) => !p.gridUp).length;
  return (
    <ChartCard title="Last 24 hours" sub={`Power in kW${outageMin ? " · mains were off for part of this time" : ""}`} className="chart-power"
      csv={() => download("maiki-energy-24h.csv", [["Time", "Solar kW", "Use kW", "Mains kW", "Battery kW", "Battery %", "Generator kW", "Mains on"], ...pts.map((p) => [p.at, p.solarKw, p.loadKw, p.gridKw, p.batteryKw, p.socPct, p.genKw, p.gridUp ? "yes" : "no"])])}
      table={<SimpleTable head={["Time", "Solar", "Use", "Mains", "Battery", "Generator"]} rows={[...pts].reverse().map((p) => [clock(p.at), kw(p.solarKw), kw(p.loadKw), p.gridUp ? kw(p.gridKw) : "off", `${nf(p.socPct)}%`, p.genKw ? kw(p.genKw) : "–"])} />}>
      {!h.data ? (h.error != null ? <LoadError error={h.error} /> : <Loading />) : pts.length < 2 ? <Nothing>Not enough readings yet.</Nothing> : (
        <LineChart data={asRows(pts)} series={series} xLabel={(r) => clock(String(r.at))} fmt={(v) => nf(v)} unit=" kW"
          ariaLabel={`Solar, property use and mains power over the last 24 hours, ${pts.length} readings. Now: solar ${kw(pts[pts.length - 1].solarKw)}, use ${kw(pts[pts.length - 1].loadKw)}.`} />
      )}
    </ChartCard>
  );
}

function BatteryChart({ reserve, shedAt, hasBattery }: { reserve: number; shedAt: number; hasBattery: boolean }) {
  const { pid } = usePortal();
  const h = useAsync(() => get<{ points: EnergyReading[] }>(`/v1/properties/${pid}/energy/history?hours=24`), [pid], { live: (e) => e.type === "energy" && e.propertyId === pid });
  const pts = h.data?.points || [];
  if (!hasBattery) return <ChartCard title="Battery" className="chart-battery"><Nothing>No battery at this property.</Nothing></ChartCard>;
  const lo = pts.length ? Math.min(...pts.map((p) => p.socPct)) : 0;
  return (
    <ChartCard title="Battery charge, last 24 hours" sub={pts.length ? `Lowest ${nf(lo)}% · kept above ${reserve}% while mains are on` : undefined} className="chart-battery"
      table={<SimpleTable head={["Time", "Charge", "Charging (+) / supplying (−)", "Temperature"]} rows={[...pts].reverse().map((p) => [clock(p.at), `${nf(p.socPct)}%`, kw(p.batteryKw), `${nf(p.batteryTempC)} °C`])} />}>
      {!h.data ? (h.error != null ? <LoadError error={h.error} /> : <Loading />) : pts.length < 2 ? <Nothing>Not enough readings yet.</Nothing> : (
        <LineChart data={asRows(pts)} series={[{ key: "socPct", name: "Battery", color: "var(--e-batt)" }]} xLabel={(r) => clock(String(r.at))} yMax={100} fmt={(v) => nf(v)} unit="%"
          refs={[{ value: reserve, label: `Reserve ${reserve}%` }, ...(shedAt !== reserve ? [{ value: shedAt, label: `Saving starts ${shedAt}%` }] : [])]}
          ariaLabel={`Battery charge over the last 24 hours. Now ${nf(pts[pts.length - 1].socPct)}%, lowest ${nf(lo)}%.`} />
      )}
    </ChartCard>
  );
}

const RANGES: [number, string][] = [[7, "7 days"], [30, "30 days"], [90, "90 days"]];
function Daily() {
  const { pid } = usePortal();
  const [n, setN] = useState(30);
  const r = useAsync(() => get<{ days: EnergyTotals[]; total: EnergyTotals }>(`/v1/properties/${pid}/energy/days?days=${n}`), [pid, n]);
  const days = r.data?.days || [];
  const t = r.data?.total;
  const series = [
    { key: "solar", name: "Solar", color: "var(--e-solar)" }, { key: "battery", name: "Battery", color: "var(--e-batt)" },
    { key: "generator", name: "Generator", color: "var(--e-gen)" }, { key: "grid", name: "Mains", color: "var(--e-mains)" },
  ];
  const rows = days.map((x) => ({ day: x.day, ...x.mix }));
  const picker = (
    <span className="no-print inline-flex rounded-full border border-edge/10 bg-abyss/40 p-0.5" role="group" aria-label="Period">
      {RANGES.map(([v, label]) => <button key={v} type="button" data-range={v} aria-pressed={n === v} onClick={() => setN(v)} className={cx("cursor-pointer rounded-full px-2.5 py-1 text-xs", n === v ? "bg-gold font-semibold text-ink" : "text-fg hover:bg-edge/[0.06]")}>{label}</button>)}
    </span>
  );
  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <ChartCard title="Where the power came from, each day" sub="kWh delivered to the property" className="chart-mix" actions={picker}
        csv={() => download(`maiki-energy-${n}-days.csv`, [["Date", "Solar kWh", "Battery kWh", "Generator kWh", "Mains kWh", "Used kWh", "Solar made kWh", "Green %", "Saved KES", "CO2 avoided kg", "Mains off min", "Diesel L"],
          ...days.map((x) => [x.day ?? "", x.mix.solar, x.mix.battery, x.mix.generator, x.mix.grid, x.loadKwh, x.solarKwh, x.renewablePct, x.savingsKes, x.co2KgAvoided, x.outageMinutes, x.genLitres])])}
        table={<SimpleTable head={["Date", "Solar", "Battery", "Generator", "Mains", "Green", "Saved"]} rows={[...days].reverse().map((x) => [dayShort(x.day!), kwh(x.mix.solar), kwh(x.mix.battery), kwh(x.mix.generator), kwh(x.mix.grid), `${x.renewablePct}%`, kes(x.savingsKes)])} />}>
        {!r.data ? (r.error != null ? <LoadError error={r.error} /> : <Loading />) : !days.length ? <Nothing>No days recorded yet.</Nothing> : (
          <StackedBars data={asRows(rows)} series={series} xLabel={(x) => dayShort(String(x.day))} fmt={(v) => nf(v)} unit=" kWh"
            ariaLabel={`Energy delivered per day for ${days.length} days, by source. In total: solar ${kwh(t!.mix.solar)}, battery ${kwh(t!.mix.battery)}, generator ${kwh(t!.mix.generator)}, mains ${kwh(t!.mix.grid)}.`} />
        )}
      </ChartCard>
      {t && <Green t={t} n={n} />}
    </div>
  );
}

/** The period's green and money figures, and its mix as one 100% bar with labels. */
export function Green({ t, n }: { t: EnergyTotals; n: number }) {
  const total = Math.max(0.001, t.mix.solar + t.mix.battery + t.mix.generator + t.mix.grid);
  const parts = [
    { key: "solar", name: "Solar", v: t.mix.solar, color: "var(--e-solar)" }, { key: "battery", name: "Battery", v: t.mix.battery, color: "var(--e-batt)" },
    { key: "generator", name: "Generator", v: t.mix.generator, color: "var(--e-gen)" }, { key: "grid", name: "Mains", v: t.mix.grid, color: "var(--e-mains)" },
  ].filter((p) => p.v > 0);
  const Row = ({ icon, label, value, note }: { icon: ReactNode; label: string; value: string; note?: string }) => (
    <div className="flex items-start gap-3 py-2"><span className="mt-0.5 text-mute">{icon}</span><div className="min-w-0 flex-1 text-sm text-mute">{label}{note && <div className="text-xs">{note}</div>}</div><b className="tabular-nums">{value}</b></div>
  );
  return (
    <Card className="viz green-card p-4 sm:p-5">
      <h2 className="text-base font-semibold">Green and money, last {n} days</h2>
      <div className="mt-3 mb-1 flex h-3 w-full overflow-hidden rounded-[4px]" role="img" aria-label={parts.map((p) => `${p.name} ${Math.round((p.v / total) * 100)}%`).join(", ")}>
        {parts.map((p, i) => <span key={p.key} style={{ width: `${(p.v / total) * 100}%`, background: p.color, marginLeft: i ? 2 : 0 }} />)}
      </div>
      <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-mute">
        {parts.map((p) => <span key={p.key} className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><rect width="10" height="10" rx="2" fill={p.color} /></svg>{p.name} {Math.round((p.v / total) * 100)}%</span>)}
      </div>
      <div className="divide-y divide-edge/[0.06]">
        <Row icon={<Leaf className="size-4" />} label="Green power" note="solar, plus the renewable share of Kenya's mains" value={`${t.renewablePct}%`} />
        <Row icon={<Sun className="size-4" />} label="From our own solar" value={`${t.selfSufficiencyPct}%`} note={`${kwh(t.solarKwh)} made${t.curtailedKwh > 1 ? `, ${kwh(t.curtailedKwh)} unused` : ""}`} />
        <Row icon={<TreePine className="size-4" />} label="CO₂ avoided" note={`≈ ${nf(t.treesYear)} trees growing for a year`} value={co2(t.co2KgAvoided)} />
        <Row icon={<Factory className="size-4" />} label="CO₂ emitted" note="mains and diesel" value={co2(t.co2KgEmitted)} />
        <Row icon={<Zap className="size-4" />} label="Saved" note={`spent ${kes(t.costKes)} instead of ${kes(t.withoutSolarKes)}`} value={kes(t.savingsKes)} />
        <Row icon={<Droplets className="size-4" />} label="Diesel" note={t.genMinutes ? `generator ran ${mins(t.genMinutes)}` : undefined} value={t.genLitres ? `${nf(t.genLitres)} L · ${kes(t.dieselKes)}` : "none"} />
        <Row icon={<UtilityPole className="size-4" />} label="Mains outages" value={t.outageMinutes ? mins(t.outageMinutes) : "none"} note={t.unservedKwh > 0.5 ? `${kwh(t.unservedKwh)} could not be supplied` : "no loss of power"} />
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ loads (smart devices)
function Loads({ onChange, shedNow = [] }: { onChange: () => void; shedNow?: string[] }) {
  const { pid, can } = usePortal();
  const toast = useToast();
  const r = useAsync(() => get<{ loads: EnergyLoad[] }>(`/v1/properties/${pid}/energy/loads`), [pid], { live: (e) => e.type === "energy" && e.propertyId === pid });
  const [adding, setAdding] = useState(false);
  const loads = r.data?.loads || [];
  const done = () => { r.reload(); onChange(); };
  const flip = async (l: EnergyLoad) => {
    try { await post(`/v1/energy/loads/${l.id}/switch`, { on: !l.on }); toast(`${l.name} switched ${l.on ? "off" : "on"}`); done(); } catch (e) { toast(errText(e), true); }
  };
  const remove = async (l: EnergyLoad) => {
    if (!window.confirm(`Remove ${l.name}?`)) return;
    try { await post(`/v1/energy/loads/${l.id}/delete`); done(); } catch (e) { toast(errText(e), true); }
  };
  const nowKw = loads.reduce((n, l) => n + l.kwNow, 0);
  return (
    <Card className="loads p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div><h2 className="text-base font-semibold">What the property runs</h2><p className="text-xs text-mute">{loads.length ? `${kw(nowKw)} now, besides the rooms. Smart loads can be switched from here.` : "Kitchen, laundry, pumps, lifts…"}</p></div>
        {can("energy.setup") && <span className="flex gap-1">
          {!loads.length && r.data && <AsyncButton size="sm" variant="ghost" className="no-print typical-loads" onClick={async () => { try { await post(`/v1/properties/${pid}/energy/loads/typical`); toast("Typical loads added: adjust them to fit"); done(); } catch (e) { toast(errText(e), true); } }}>Use typical loads</AsyncButton>}
          <Button size="sm" variant="ghost" className="no-print add-load" onClick={() => setAdding((v) => !v)}><Plus className="size-4" />Add</Button>
        </span>}
      </div>
      {shedNow.length > 0 && <p className="mb-3 rounded-lg border border-amber/30 bg-amber/10 px-3 py-2 text-sm text-amber"><PlugZap className="mr-1 inline size-4" />Switched off to save the battery: {shedNow.join(", ")}. They come back on by themselves.</p>}
      {adding && <AddLoad onDone={() => { setAdding(false); done(); }} />}
      {!r.data ? (r.error != null ? <LoadError error={r.error} /> : <Loading />) : !loads.length ? <Nothing>No loads yet.</Nothing> : (
        <ul className="divide-y divide-edge/[0.06]">
          {loads.map((l) => (
            <li key={l.id} className="load-row flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5" data-load={l.kind} data-on={l.on && !l.shed ? "1" : "0"}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2"><b className="text-sm">{l.name}</b><Chip className="text-[11px]" >{PRIORITY[l.priority][0]}</Chip>{l.smart && <span className="text-[11px] text-aqua">smart switch</span>}</div>
                <div className="text-xs text-mute">{LOAD_KIND[l.kind]} · rated {kw(l.ratedKw)} · {PRIORITY[l.priority][1].toLowerCase()}</div>
              </div>
              <span className="w-20 text-right text-sm tabular-nums">{l.shed ? <span className="text-amber">saving</span> : l.on ? kw(l.kwNow) : <span className="text-mute">off</span>}</span>
              {can("energy.control") && l.smart && l.priority !== "essential" && <AsyncButton size="sm" variant={l.on ? "ghost" : "primary"} className="no-print load-switch w-24" onClick={() => flip(l)}><Power className="size-4" />{l.on ? "Turn off" : "Turn on"}</AsyncButton>}
              {can("energy.setup") && <Button size="sm" variant="ghost" className="no-print load-delete px-2" aria-label={`Remove ${l.name}`} onClick={() => remove(l)}><Trash2 className="size-4" /></Button>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
function AddLoad({ onDone }: { onDone: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [f, setF] = useState({ name: "", kind: "other" as LoadKind, ratedKw: "", priority: "deferrable" as EnergyLoad["priority"], smart: true });
  return (
    <form className="add-load-form mb-4 grid gap-2 rounded-xl border border-edge/10 p-3 sm:grid-cols-2" onSubmit={(e) => e.preventDefault()}>
      <div><Label htmlFor="ld-name">Name</Label><Input id="ld-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Spa sauna" /></div>
      <div><Label htmlFor="ld-kind">Kind</Label><Select id="ld-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as LoadKind })}>{Object.entries(LOAD_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></div>
      <div><Label htmlFor="ld-kw">Rated power (kW)</Label><Input id="ld-kw" inputMode="decimal" value={f.ratedKw} onChange={(e) => setF({ ...f, ratedKw: e.target.value })} /></div>
      <div><Label htmlFor="ld-prio">When the battery is low</Label><Select id="ld-prio" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value as EnergyLoad["priority"] })}>{Object.entries(PRIORITY).map(([k, [a, b]]) => <option key={k} value={k}>{a}: {b.toLowerCase()}</option>)}</Select></div>
      <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={f.smart} onChange={(e) => setF({ ...f, smart: e.target.checked })} />Has a smart switch (can be switched from Maiki)</label>
      <AsyncButton size="sm" className="load-save sm:col-span-2" onClick={async () => {
        try { await post(`/v1/properties/${pid}/energy/loads`, { ...f, ratedKw: Number(f.ratedKw) }); toast(`${f.name} added`); onDone(); } catch (e) { toast(errText(e), true); }
      }}>Add load</AsyncButton>
    </form>
  );
}

// ------------------------------------------------------------------ rooms
function Rooms({ onChange }: { onChange: () => void }) {
  const { pid, can } = usePortal();
  const toast = useToast();
  const r = useAsync(() => get<{ rooms: RoomEnergy[]; totals: { kwNow: number; kwhToday: number; saverOn: number; emptyUsingPower: number; perOccupiedRoomKwh: number | null } }>(`/v1/properties/${pid}/energy/rooms`), [pid],
    { live: (e) => e.type === "energy" && e.propertyId === pid });
  const [floor, setFloor] = useState<number | "all">("all");
  const rooms = r.data?.rooms || [];
  const tot = r.data?.totals;
  const floors = [...new Set(rooms.map((x) => x.floor))].sort((a, b) => a - b);
  const shown = floor === "all" ? rooms : rooms.filter((x) => x.floor === floor);
  const max = Math.max(0.5, ...rooms.map((x) => x.kwNow));
  const saver = async (numbers: string[] | "empty", on: boolean) => {
    try { const x = await post<{ changed: number }>(`/v1/properties/${pid}/energy/rooms/saver`, { numbers, on }); await r.reload(); toast(x.changed ? `Energy saver ${on ? "on" : "off"} in ${x.changed} room${x.changed === 1 ? "" : "s"}` : "Nothing to change"); onChange(); }
    catch (e) { toast(errText(e), true); }
  };
  const control = can("energy.control");
  return (
    <Card className="room-energy p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div><h2 className="text-base font-semibold">Rooms</h2><p className="text-xs text-mute">Smart meters per room. The energy saver switches the AC and water heater off while a room is empty.</p></div>
        {control && <AsyncButton size="sm" variant="ghost" className="no-print savers-all" onClick={() => saver("empty", true)}><Leaf className="size-4" />Saver on in empty rooms</AsyncButton>}
      </div>
      {!r.data ? (r.error != null ? <LoadError error={r.error} /> : <Loading />) : (
        <>
          <div className="mb-3 flex flex-wrap gap-1.5 text-xs">
            <Chip>{kw(tot!.kwNow)} now</Chip><Chip>{kwh(tot!.kwhToday)} today</Chip>
            {tot!.perOccupiedRoomKwh !== null && <Chip>{kwh(tot!.perOccupiedRoomKwh)} per occupied room</Chip>}
            <Chip className="text-green"><Leaf className="size-3" />{tot!.saverOn} of {rooms.length} with saver</Chip>
            {tot!.emptyUsingPower > 0 && <Chip className="border-amber/40 text-amber">{tot!.emptyUsingPower} empty using power</Chip>}
          </div>
          {floors.length > 1 && (
            <div className="mb-2 flex flex-wrap gap-1" role="group" aria-label="Floor">
              {(["all", ...floors] as (number | "all")[]).map((f) => <button key={String(f)} type="button" aria-pressed={floor === f} onClick={() => setFloor(f)} className={cx("cursor-pointer rounded-full px-2.5 py-0.5 text-xs", floor === f ? "bg-gold font-semibold text-ink" : "text-mute hover:bg-edge/[0.06]")}>{f === "all" ? "All floors" : `Floor ${f}`}</button>)}
            </div>
          )}
          <div className="print-full grid max-h-[340px] grid-cols-[repeat(auto-fill,minmax(76px,1fr))] gap-1.5 overflow-auto pr-1">
            {shown.map((x) => (
              <button key={x.number} type="button" disabled={!control} data-room={x.number} data-saver={x.saver ? "1" : "0"} data-alert={x.emptyUsingPower ? "1" : "0"}
                onClick={() => saver([x.number], !x.saver)} title={`Room ${x.number}: ${x.status}, ${kw(x.kwNow)} now, ${kwh(x.kwhToday)} today. Energy saver ${x.saver ? "on" : "off"}.${control ? " Tap to switch the saver." : ""}`}
                className={cx("room-e relative rounded-lg border px-2 py-1.5 text-left text-xs transition", control ? "cursor-pointer hover:bg-edge/[0.06]" : "cursor-default", x.emptyUsingPower ? "border-amber/50" : "border-edge/10")}>
                <div className="flex items-center justify-between gap-1"><b>{x.number}</b>{x.saver && <Leaf className="size-3 text-green" aria-label="saver on" />}</div>
                <div className="text-[11px] text-mute">{x.status === "vacant" ? "empty" : x.status}</div>
                <div className="tabular-nums">{kw(x.kwNow)}</div>
                <span className="absolute inset-x-1.5 bottom-1 h-[3px] rounded-full" style={{ width: `calc(${(x.kwNow / max) * 100}% - 12px)`, background: "var(--e-use)" }} aria-hidden />
              </button>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------ equipment
function Equipment({ onChange, health, today }: { onChange: () => void; health?: EnergyOverview["health"]; today?: EnergyTotals }) {
  const { pid, can } = usePortal();
  const toast = useToast();
  const r = useAsync(() => get<{ assets: EnergyAsset[] }>(`/v1/properties/${pid}/energy/assets`), [pid]);
  const [adding, setAdding] = useState(false);
  const setup = can("energy.setup");
  const assets = r.data?.assets || [];
  const done = () => { r.reload(); onChange(); };
  const status = async (a: EnergyAsset, s: EnergyAsset["status"]) => {
    try {
      const x = await post<{ ticket: { id: string; number: string } | null }>(`/v1/energy/assets/${a.id}`, { status: s });
      toast(x.ticket ? `${a.name}: ${s}. Job ${x.ticket.number} raised` : `${a.name}: ${s === "ok" ? "working" : s}`, false, x.ticket ? { action: { label: "Open", run: () => { location.hash = `#/ticket/${x.ticket!.id}`; } } } : undefined);
      done();
    } catch (e) { toast(errText(e), true); }
  };
  const remove = async (a: EnergyAsset) => {
    if (!window.confirm(`Remove ${a.name}?`)) return;
    try { await post(`/v1/energy/assets/${a.id}/delete`); done(); } catch (e) { toast(errText(e), true); }
  };
  const healthLine = (a: EnergyAsset): string | null => {
    if (a.kind === "battery" && health?.battery) return `Health ${health.battery.sohPct}% · ${nf(health.battery.cycles)} cycles · ${health.battery.tempC ?? "–"} °C`;
    if (a.kind === "inverter" && health?.inverter) return `${health.inverter.loadPct}% loaded · ${health.inverter.tempC ?? "–"} °C`;
    if (a.kind === "generator" && health?.generator) return `Ran ${nf(health.generator.runHours30d, 1)} h in 30 days · ${nf(health.generator.litres30d)} L`;
    if (a.kind === "solar_array" && today && a.total > 0) return null;
    return null;
  };
  const tone = { ok: "green", warning: "amber", fault: "red", offline: "mute" } as const;
  const daysLeft = (d: string | null) => (d ? Math.round((Date.parse(d) - Date.now()) / 86400000) : null);
  return (
    <Card className="equipment p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div><h2 className="text-base font-semibold">Equipment</h2><p className="text-xs text-mute">Solar, batteries, inverters, generator, mains and smart devices{today && today.solarKwh > 0 ? ` · solar made ${kwh(today.solarKwh)} today` : ""}</p></div>
        {setup && <Button size="sm" variant="ghost" className="no-print add-asset" onClick={() => setAdding((v) => !v)}><Plus className="size-4" />Add equipment</Button>}
      </div>
      {adding && <AddAsset onDone={() => { setAdding(false); done(); }} />}
      {!r.data ? (r.error != null ? <LoadError error={r.error} /> : <Loading />) : !assets.length ? <Nothing>No equipment yet.</Nothing> : (
        <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {assets.map((a) => {
            const left = daysLeft(a.warrantyUntil);
            const hl = healthLine(a);
            return (
              <div key={a.id} className="asset rounded-xl border border-edge/10 p-3" data-kind={a.kind} data-status={a.status}>
                <div className="flex items-start gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-edge/[0.06] text-aqua">{ASSET[a.kind][1]}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2"><b className="text-sm">{a.name}</b><StatusPill tone={tone[a.status]} className="px-2 py-0.5">{a.status === "ok" ? "Working" : a.status === "warning" ? "Warning" : a.status === "fault" ? "Fault" : "Offline"}</StatusPill></div>
                    <div className="text-xs text-mute">{ASSET[a.kind][0]}{a.make || a.model ? ` · ${[a.make, a.model].filter(Boolean).join(" ")}` : ""}</div>
                    <div className="mt-1 text-sm tabular-nums">{a.unit ? <>{nf(a.total, a.total < 10 ? 1 : 0)} {a.unit}{a.quantity > 1 ? <span className="text-mute"> ({a.quantity} × {nf(a.capacity, 2)})</span> : null}</> : <span className="text-mute">{a.quantity} installed</span>}</div>
                    {hl && <div className="text-xs text-mute">{hl}</div>}
                    {a.warrantyUntil && <div className={cx("text-xs", left !== null && left <= 90 && left >= 0 ? "text-amber" : "text-mute")}>Warranty {left !== null && left < 0 ? "ended" : "until"} {dateYear(a.warrantyUntil)}{left !== null && left >= 0 && left <= 90 ? ` (${left} days left)` : ""}</div>}
                    {a.notes && <div className="mt-1 text-xs text-mute">{a.notes}</div>}
                  </div>
                </div>
                {setup && (
                  <div className="no-print mt-2 flex items-center gap-2">
                    <Select aria-label={`Status of ${a.name}`} className="asset-status w-36" value={a.status} onChange={(e) => status(a, e.target.value as EnergyAsset["status"])}>
                      <option value="ok">Working</option><option value="warning">Warning</option><option value="fault">Fault (raise a job)</option><option value="offline">Offline (raise a job)</option>
                    </Select>
                    <Button size="sm" variant="ghost" className="asset-delete px-2" aria-label={`Remove ${a.name}`} onClick={() => remove(a)}><Trash2 className="size-4" /></Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
function AddAsset({ onDone }: { onDone: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [f, setF] = useState({ kind: "solar_array" as EnergyAssetKind, name: "", make: "", model: "", capacity: "", quantity: "1", installedOn: "", warrantyUntil: "", notes: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="add-asset-form mb-4 grid gap-2 rounded-xl border border-edge/10 p-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(e) => e.preventDefault()}>
      <div><Label htmlFor="as-kind">What</Label><Select id="as-kind" value={f.kind} onChange={set("kind")}>{Object.entries(ASSET).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}</Select></div>
      <div><Label htmlFor="as-name">Name</Label><Input id="as-name" value={f.name} onChange={set("name")} placeholder="e.g. Roof array" /></div>
      <div><Label htmlFor="as-make">Make</Label><Input id="as-make" value={f.make} onChange={set("make")} /></div>
      <div><Label htmlFor="as-model">Model</Label><Input id="as-model" value={f.model} onChange={set("model")} /></div>
      <div><Label htmlFor="as-cap">Size ({CAP_HINT[f.kind]})</Label><Input id="as-cap" inputMode="decimal" value={f.capacity} onChange={set("capacity")} /></div>
      <div><Label htmlFor="as-qty">How many</Label><Input id="as-qty" inputMode="numeric" value={f.quantity} onChange={set("quantity")} /></div>
      <div><Label htmlFor="as-inst">Installed</Label><Input id="as-inst" type="date" value={f.installedOn} onChange={set("installedOn")} /></div>
      <div><Label htmlFor="as-war">Warranty until</Label><Input id="as-war" type="date" value={f.warrantyUntil} onChange={set("warrantyUntil")} /></div>
      <div className="sm:col-span-2 lg:col-span-4"><Label htmlFor="as-notes">Notes</Label><Input id="as-notes" value={f.notes} onChange={set("notes")} placeholder="Where it is, service interval…" /></div>
      <AsyncButton size="sm" className="asset-save sm:col-span-2 lg:col-span-4" onClick={async () => {
        try {
          await post(`/v1/properties/${pid}/energy/assets`, { ...f, capacity: Number(f.capacity), quantity: Number(f.quantity), installedOn: f.installedOn || null, warrantyUntil: f.warrantyUntil || null });
          toast(`${f.name} added`); onDone();
        } catch (e) { toast(errText(e), true); }
      }}>Add equipment</AsyncButton>
    </form>
  );
}

// ------------------------------------------------------------------ log and settings
function Events() {
  const { pid } = usePortal();
  const r = useAsync(() => get<{ events: EnergyEvent[] }>(`/v1/properties/${pid}/energy/events?limit=40`), [pid], { live: (e) => e.type === "energy" && e.propertyId === pid });
  const list = r.data?.events || [];
  return (
    <Card className="energy-log p-4 sm:p-5">
      <h2 className="mb-3 text-base font-semibold">Power log</h2>
      {!r.data ? (r.error != null ? <LoadError error={r.error} /> : <Loading />) : !list.length ? <Nothing>Nothing has happened yet.</Nothing> : (
        <ul className="print-full max-h-[380px] space-y-2 overflow-auto pr-1">
          {list.map((e) => (
            <li key={e.id} className="energy-event flex items-start gap-2.5 text-sm" data-kind={e.kind}>
              <span className="mt-0.5">{EVENT_ICON[e.kind] || <Info className="size-4 text-mute" />}</span>
              <div className="min-w-0 flex-1">{e.detail}{e.by && <span className="text-mute"> · {e.by}</span>}</div>
              <time className="shrink-0 text-xs text-mute tabular-nums" dateTime={e.at}>{when(e.at)}</time>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Settings({ s, canEdit, onSaved }: { s: EnergySettings; canEdit: boolean; onSaved: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [f, setF] = useState({
    tariffKesKwh: String(s.tariff_kes_kwh), exportKesKwh: String(s.export_kes_kwh), dieselKesLitre: String(s.diesel_kes_litre), genLitresPerKwh: String(s.gen_litres_per_kwh),
    batteryReservePct: String(s.battery_reserve_pct), shedAtPct: String(s.shed_at_pct), genStartPct: String(s.gen_start_pct), gridCo2KgKwh: String(s.grid_co2_kg_kwh), gridRenewablePct: String(s.grid_renewable_pct),
    exportAllowed: !!s.export_allowed,
  });
  const fields: [keyof typeof f, string, string][] = [
    ["tariffKesKwh", "Mains price (KES per kWh)", "KPLC tariff with levies"], ["dieselKesLitre", "Diesel (KES per litre)", ""], ["genLitresPerKwh", "Generator litres per kWh", "about 0.3 at a good load"],
    ["batteryReservePct", "Battery reserve (%)", "kept for outages while mains are on"], ["shedAtPct", "Start saving at (%)", "flexible loads go off below this in an outage"],
    ["genStartPct", "Generator starts at (%)", "battery level in an outage"], ["exportKesKwh", "Paid for exported power (KES per kWh)", "0 if not on net metering"],
    ["gridCo2KgKwh", "Mains CO₂ (kg per kWh)", "Kenya grid emission factor"], ["gridRenewablePct", "Mains that is renewable (%)", "geothermal, hydro, wind, solar"],
  ];
  const readOnly = (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
      {fields.map(([k, label]) => <div key={k}><dt className="text-xs text-mute">{label}</dt><dd className="tabular-nums">{String(f[k])}</dd></div>)}
      <div><dt className="text-xs text-mute">Sell spare solar</dt><dd>{f.exportAllowed ? "Yes" : "No"}</dd></div>
    </dl>
  );
  if (!canEdit) {
    return (
      <Card className="energy-settings p-4 sm:p-5">
        <h2 className="mb-3 text-base font-semibold">Prices and battery rules</h2>
        {readOnly}
        <p className="mt-3 text-xs text-mute">An admin can change these.</p>
      </Card>
    );
  }
  return (
    <Card className="energy-settings p-4 sm:p-5">
      <h2 className="mb-3 text-base font-semibold">Prices and battery rules</h2>
      <div className="print-only">{readOnly}</div>
      <form className="no-print grid gap-x-3 gap-y-1 sm:grid-cols-2" onSubmit={(e) => e.preventDefault()}>
        {fields.map(([k, label, hint]) => (
          <div key={k}><Label htmlFor={`es-${k}`}>{label}</Label><Input id={`es-${k}`} inputMode="decimal" value={String(f[k])} onChange={(e) => setF({ ...f, [k]: e.target.value })} />{hint && <div className="mt-0.5 text-[11px] text-mute">{hint}</div>}</div>
        ))}
        <label className="mt-2 flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={f.exportAllowed} onChange={(e) => setF({ ...f, exportAllowed: e.target.checked })} />Sell spare solar to the mains (net metering)</label>
        <AsyncButton size="sm" className="energy-settings-save mt-2 sm:col-span-2" onClick={async () => {
          const body: Record<string, number | boolean> = { exportAllowed: f.exportAllowed };
          for (const [k] of fields) body[k] = Number(f[k]);
          try { await post(`/v1/properties/${pid}/energy/settings`, body); toast("Saved"); onSaved(); } catch (e) { toast(errText(e), true); }
        }}>Save</AsyncButton>
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------ all properties
function Portfolio() {
  const r = useAsync(() => get<{ properties: EnergyPortfolioRow[]; monitored: { id: string; name: string; telemetry: EnergyTelemetry }[] }>("/v1/energy/portfolio"), []);
  const { reload } = r;
  useEffect(() => {
    const timer = window.setInterval(reload, 15000);
    return () => window.clearInterval(timer);
  }, [reload]);
  const rows = r.data?.properties || [];
  if (!r.data) return r.error != null ? <LoadError error={r.error} /> : <Loading />;
  const sites = r.data.monitored || [];
  if (sites.length) return r.error != null ? <LoadError error={r.error} /> : <MonitoredSites sites={sites} />;
  if (!rows.length) return <Empty icon={<Sun className="size-8 opacity-60" />}>No simulated history available. Open a property for its meter readings.</Empty>;
  const all = rows.reduce((a, x) => ({ solar: a.solar + x.month.solarKwh, co2: a.co2 + x.month.co2KgAvoided, saved: a.saved + x.month.savingsKes, load: a.load + x.month.loadKwh }), { solar: 0, co2: 0, saved: 0, load: 0 });
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-2 sm:gap-3 md:grid-cols-4">
        <Stat label="Solar, 30 days" value={kwh(all.solar)} note={`${rows.length} propert${rows.length === 1 ? "y" : "ies"}`} />
        <Stat label="Used, 30 days" value={kwh(all.load)} />
        <Stat label="Saved, 30 days" value={kes(all.saved)} />
        <Stat label="CO₂ avoided, 30 days" value={co2(all.co2)} note={`≈ ${nf(all.co2 / 22)} trees for a year`} />
      </div>
      <ChartCard title="Demo properties only - Simulated last 30 days" className="table-energy-compare"
        csv={() => download("maiki-energy-properties.csv", [["Property", "Solar kWp", "Battery kWh", "Solar kWh", "Used kWh", "Green %", "Own solar %", "Saved KES", "CO2 avoided kg", "Diesel L", "Mains off min", "Battery now %"],
          ...rows.map((x) => [x.name, x.system.solarKwp, x.system.batteryKwh, x.month.solarKwh, x.month.loadKwh, x.month.renewablePct, x.month.selfSufficiencyPct, x.month.savingsKes, x.month.co2KgAvoided, x.month.genLitres, x.month.outageMinutes, x.now ? x.now.socPct : null])])}>
        <SimpleTable head={["Property", "Solar", "Battery", "Made", "Green", "Own solar", "Saved", "CO₂ avoided", "Mains off", "Now"]}
          rows={rows.map((x) => [x.name, `${nf(x.system.solarKwp)} kWp`, `${nf(x.system.batteryKwh)} kWh`, kwh(x.month.solarKwh), `${x.month.renewablePct}%`, `${x.month.selfSufficiencyPct}%`, kes(x.month.savingsKes), co2(x.month.co2KgAvoided), mins(x.month.outageMinutes), x.now?.mode ? MODE[x.now.mode][0] : "–"])} />
      </ChartCard>
    </div>
  );
}
