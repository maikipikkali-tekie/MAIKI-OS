// Maiki Connect: the property's network. Switches, router and access points with their ports, every device on the
// network with its VLAN and traffic, the VLANs, and the internet links with failover. The figures come from the
// property's own network collector (an on-site box reading the equipment over SNMP); on a developer's PC a property
// without one shows a simulated network, and nothing is ever made up in production.
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { ArrowDownUp, ArrowRight, Cable, CircleHelp, Copy, Globe, KeyRound, Laptop, Network, Router, Search, Server, ShieldAlert, Wifi } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { FailoverEvent, IspLink, LinkHealth, LinkReadingRow, NetClient, NetCollector, NetDevice, NetGap, NetHealthPoint, NetKind, NetLink, NetNode, NetOverview, NetPoint, NetPort, NetTopology, NetVlan } from "../../api/types";
import { ChartCard, LineChart, SimpleTable, Stat, download, useWidth } from "../../components/charts";
import { Sparkline } from "../../components/Sparkline";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Empty, Freshness, Input, Loading, LoadError, Note, PageHeader, SectionTitle, Select, StatusPill } from "../../components/ui";
import { useAsync } from "../../hooks";
import { cx, dbTime, whenShort } from "../../lib/format";
import { usePortal } from "./context";

type Tab = "overview" | "map" | "equipment" | "devices" | "vlans" | "internet" | "collector";

// ------------------------------------------------------------------ formatting
/** Bits per second in words a person reads at a glance: 940 kbit/s, 12.4 Mbit/s, 1.2 Gbit/s. */
export function rate(bps: number | null | undefined): string {
  if (bps == null) return "–";
  if (bps < 1e3) return `${Math.round(bps)} bit/s`;
  if (bps < 1e6) return `${Math.round(bps / 1e3)} kbit/s`;
  if (bps < 1e9) return `${(bps / 1e6).toFixed(bps < 1e7 ? 1 : 0)} Mbit/s`;
  return `${(bps / 1e9).toFixed(1)} Gbit/s`;
}
const mbps = (bps: number) => +(bps / 1e6).toFixed(2);
const KIND: Record<NetKind, [string, typeof Router]> = { router: ["Router", Router], firewall: ["Firewall", ShieldAlert], switch: ["Switch", Server], ap: ["Access point", Wifi], other: ["Equipment", Cable] };
const GAP: Record<NetGap, string> = { ports: "its ports", counters32: "64-bit traffic counters (busy ports can read low)", macs: "its device list (MAC table)", vlans: "its VLAN list",
  port_vlans: "port VLANs", neighbours: "which ports lead to other equipment (LLDP/CDP)", arp: "IP addresses (ARP table)" };
function uptime(s: number | null) {
  if (s == null) return "–";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}
const ago = (iso: string | null) => {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Nairobi" });
const TRAFFIC = [{ key: "down", name: "Download", color: "var(--viz-1)" }, { key: "up", name: "Upload", color: "var(--viz-2)" }];
const vlanName = (vlans: NetVlan[], id: number | null) => (id == null ? "–" : `${id}${vlans.find((v) => v.id === id)?.name ? " · " + vlans.find((v) => v.id === id)!.name : ""}`);

// ------------------------------------------------------------------ the page
export function NetworkPage() {
  const { pid, can, propertyName } = usePortal();
  const seeAll = can("network.devices");
  const o = useAsync(() => get<NetOverview>(`/v1/properties/${pid}/network/overview`), [pid], { refreshOnFocus: true, live: (e) => e.type === "network" && e.propertyId === pid });
  const [tab, setTab] = useState<Tab>("overview");
  const [vlanFilter, setVlanFilter] = useState<number | null>(null);
  // refresh every 60 s: the collector reports once a minute
  useEffect(() => { const a = window.setInterval(() => void o.reload(), 60000); return () => window.clearInterval(a); }, [o.reload]);
  const tabs: [Tab, string][] = [["overview", "Overview"], ...(seeAll ? [["map", "Map"], ["equipment", "Equipment"], ["devices", "Devices"], ["vlans", "VLANs"]] as [Tab, string][] : []),
    ["internet", "Internet"], ...(can("network.setup") ? [["collector", "Collector"] as [Tab, string]] : [])];
  const d = o.data;
  const sub = d ? (d.equipment.total ? `${propertyName || "This property"} · ${d.equipment.up} of ${d.equipment.total} equipment answering · ${d.activeDevices} devices on the network` : `${propertyName || "This property"} · no equipment reported yet`) : "Reading the network…";
  return (
    <div className="netplat">
      <PageHeader eyebrow="Network" title="Maiki Connect" sub={sub}
        actions={<div className="flex flex-col items-end gap-1.5">{d && <CollectorPill c={d.collector} />}<Freshness at={o.updatedAt} onRefresh={o.reload} loading={o.loading} /></div>} />
      <div className="mb-5 flex max-w-full overflow-x-auto"><div className="inline-flex rounded-lg border border-edge/10 bg-abyss/40 p-1" role="tablist" aria-label="Network">
        {tabs.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} data-tab={k} onClick={() => setTab(k)}
            className={cx("cursor-pointer whitespace-nowrap rounded-md px-3.5 py-1.5 text-[13px] font-semibold transition", tab === k ? "bg-gold text-ink" : "text-mute hover:text-fg")}>{label}</button>
        ))}
      </div></div>
      {tab === "internet" ? <InternetTab /> : !d ? (o.error != null ? <LoadError error={o.error} /> : <Loading label="Reading the network…" />) : (
        <>
          {tab === "overview" && <OverviewTab d={d} seeAll={seeAll} onVlan={(v) => { setVlanFilter(v); setTab("devices"); }} onTab={setTab} />}
          {tab === "map" && <MapTab vlans={d.vlans} />}
          {tab === "equipment" && <EquipmentTab vlans={d.vlans} />}
          {tab === "devices" && <DevicesTab vlans={d.vlans} vlan={vlanFilter} setVlan={setVlanFilter} />}
          {tab === "vlans" && <VlansTab vlans={d.vlans} onDevices={(v) => { setVlanFilter(v); setTab("devices"); }} />}
          {tab === "collector" && <CollectorTab c={d.collector} reload={o.reload} />}
        </>
      )}
    </div>
  );
}

function CollectorPill({ c }: { c: NetCollector }) {
  if (c.simulated) return <StatusPill tone="mute">Simulated network (this PC only)</StatusPill>;
  if (!c.configured) return <StatusPill tone="amber">No network collector yet</StatusPill>;
  if (c.status === "online") return <StatusPill tone="green" pulse>Collector reporting · {ago(c.reportedAt)}</StatusPill>;
  if (c.status === "offline") return <StatusPill tone="red">Collector quiet since {ago(c.reportedAt)}</StatusPill>;
  return <StatusPill tone="amber">Waiting for the collector's first report</StatusPill>;
}

// ------------------------------------------------------------------ overview
function OverviewTab({ d, seeAll, onVlan, onTab }: { d: NetOverview; seeAll: boolean; onVlan: (v: number) => void; onTab: (t: Tab) => void }) {
  const { pid, can } = usePortal();
  if (!d.equipment.total) {
    return (
      <Empty icon={<Network className="size-6 text-aqua" />}>
        {d.collector.configured
          ? "The network collector is set up but has not reported yet. Once the box at the property sends its first reading (it does every minute), the switches, access points and devices show here."
          : can("network.setup") ? "No network collector at this property yet. Open the Collector tab to make its password, then install the collector on the property's box." : "No network collector at this property yet. An admin sets it up; until then this page has no figures (nothing here is ever made up)."}
      </Empty>
    );
  }
  const busiest = [...d.vlans].sort((a, b) => (b.downBps || 0) - (a.downBps || 0));
  return (
    <>
      {d.down.length > 0 && (
        <Card className="mb-5 border-red/30 p-4">
          <p className="flex items-center gap-2 font-semibold text-red"><ShieldAlert className="size-4" />{d.down.length === 1 ? "1 piece of equipment is not answering" : `${d.down.length} pieces of equipment are not answering`}</p>
          <ul className="mt-2 space-y-1 text-[14px]">
            {d.down.map((x) => <li key={x.id} className="net-down flex flex-wrap items-center gap-2"><b>{x.name}</b><span className="text-mute">{KIND[x.kind][0]} · since {x.downSince ? whenShort(new Date(x.downSince)) : "–"}</span>
              {x.ticketId ? <a className="text-aqua underline" href={`#/ticket/${x.ticketId}`}>ticket raised</a> : <span className="text-mute">a ticket follows after 5 minutes</span>}</li>)}
          </ul>
        </Card>
      )}
      <div className="net-kpis mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Equipment answering" value={`${d.equipment.up} / ${d.equipment.total}`} note={[[d.equipment.byKind.router + d.equipment.byKind.firewall, "router"], [d.equipment.byKind.switch, "switch"], [d.equipment.byKind.ap, "access point"]].filter(([n]) => n).map(([n, w]) => `${n} ${w}${n === 1 ? "" : w === "switch" ? "es" : "s"}`).join(" · ") || "none yet"} />
        <Stat label="Devices on the network" value={d.activeDevices} note="seen in the last 10 minutes" />
        <Stat label="Download now" value={rate(d.traffic.downBps)} note="to devices, all VLANs" />
        <Stat label="Upload now" value={rate(d.traffic.upBps)} note="from devices, all VLANs" />
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        {seeAll ? <TrafficChart pid={pid} scope="total" k="all" title="Traffic on the network" /> : <Card className="p-5"><Note>Traffic charts and the list of devices are for managers and technicians.</Note></Card>}
        <Card className="net-vlan-summary p-5">
          <div className="mb-3 flex items-center justify-between gap-2"><h2 className="text-base font-semibold">VLANs now</h2>{seeAll && <Button size="sm" variant="ghost" onClick={() => onTab("vlans")}>All VLANs<ArrowRight className="size-4" /></Button>}</div>
          {busiest.length ? (
            <ul className="divide-y divide-edge/[0.06]">
              {busiest.map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-3 py-2.5">
                  <span className="min-w-0"><b className="font-mono">{v.id}</b> <span className="text-fg/90">{v.name || "Unnamed VLAN"}</span></span>
                  <span className="flex shrink-0 items-center gap-3 text-[13px] text-mute">
                    {seeAll ? <button className="vlan-devices cursor-pointer underline-offset-2 hover:underline" onClick={() => onVlan(v.id)}>{v.clients} devices</button> : <span>{v.clients} devices</span>}
                    <span className="tabular-nums">{rate(v.downBps)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : <p className="py-6 text-center text-sm text-mute">No VLANs reported.</p>}
        </Card>
      </div>
    </>
  );
}

function TrafficChart({ pid, scope, k, title, hoursDefault = 24 }: { pid: string; scope: "total" | "vlan" | "link"; k: string; title: string; hoursDefault?: number }) {
  const [hours, setHours] = useState(hoursDefault);
  const t = useAsync(() => get<{ points: NetPoint[] }>(`/v1/properties/${pid}/network/traffic?scope=${scope}&key=${encodeURIComponent(k)}&hours=${hours}`), [pid, scope, k, hours], { live: (e) => e.type === "network" && e.propertyId === pid });
  const pts = t.data?.points ?? [];
  const rows = pts.map((p) => ({ at: p.at, down: mbps(p.downBps), up: mbps(p.upBps) }));
  const peak = pts.reduce((m, p) => Math.max(m, p.downBps), 0);
  return (
    <ChartCard title={title} sub={pts.length ? `Peak ${rate(peak)} download in the last ${hours} h` : undefined} className={`net-traffic net-traffic-${scope}`}
      actions={<Select aria-label="Period" value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} className="h-8 w-auto py-0 text-[13px]">
        {[[1, "1 hour"], [6, "6 hours"], [24, "24 hours"], [168, "7 days"]].map(([h, l]) => <option key={h} value={h}>{l}</option>)}
      </Select>}
      csv={pts.length ? () => download(`maiki-network-${scope}-${k}-${hours}h.csv`, [["Time", "Download (bit/s)", "Upload (bit/s)"], ...pts.map((p) => [p.at, p.downBps, p.upBps])]) : undefined}
      table={pts.length ? <SimpleTable head={["Time", "Download", "Upload"]} rows={pts.slice(-60).reverse().map((p) => [whenShort(new Date(p.at)), rate(p.downBps), rate(p.upBps)])} /> : undefined}>
      {t.error != null ? <LoadError error={t.error} /> : !t.data ? <div className="h-[220px] animate-pulse rounded-lg bg-edge/[0.04]" />
        : pts.length < 2 ? <p className="py-10 text-center text-sm text-mute">Not enough readings yet: the chart starts after the collector's second report.</p>
        : <LineChart data={rows} series={TRAFFIC} xLabel={(r) => hhmm(String(r.at))} xTip={(r) => whenShort(new Date(String(r.at)))} fmt={(v) => `${v.toLocaleString("en-GB", { maximumFractionDigits: 1 })}`} unit=" Mbit/s" endLabels={false} ariaLabel={`${title}: download and upload in Mbit/s, last ${hours} hours`} />}
    </ChartCard>
  );
}

// ------------------------------------------------------------------ health and per-port graphs
const signalWord = (dbm: number) => (dbm >= -60 ? "strong" : dbm >= -72 ? "fair" : "weak");
function healthText(d: { cpuPct: number | null; memPct: number | null; tempC: number | null }) {
  return [d.cpuPct != null && `CPU ${d.cpuPct}%`, d.memPct != null && `memory ${d.memPct}%`, d.tempC != null && `${d.tempC} °C`].filter(Boolean).join(" · ");
}
const HEALTH = [{ key: "cpu", name: "CPU", color: "var(--viz-1)" }, { key: "mem", name: "Memory", color: "var(--viz-2)" }];
const PERIOD = (opts: number[], hours: number, set: (h: number) => void) => (
  <Select aria-label="Period" value={String(hours)} onChange={(e) => set(Number(e.target.value))} className="h-8 w-auto py-0 text-[13px]">
    {opts.map((h) => <option key={h} value={h}>{h === 168 ? "7 days" : h === 1 ? "1 hour" : `${h} hours`}</option>)}
  </Select>
);
function HealthChart({ device }: { device: NetDevice }) {
  const { pid } = usePortal();
  const [hours, setHours] = useState(24);
  const h = useAsync(() => get<{ points: NetHealthPoint[] }>(`/v1/properties/${pid}/network/devices/${device.id}/health?hours=${hours}`), [pid, device.id, hours], { live: (e) => e.type === "network" && e.propertyId === pid });
  const pts = h.data?.points ?? [];
  const series = HEALTH.filter((s) => pts.some((p) => (s.key === "cpu" ? p.cpuPct : p.memPct) != null));
  const rows = pts.filter((p) => p.cpuPct != null || p.memPct != null).map((p) => ({ at: p.at, cpu: p.cpuPct ?? 0, mem: p.memPct ?? 0 }));
  const temps = pts.filter((p) => p.tempC != null).map((p) => ({ at: p.at, t: p.tempC as number }));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ChartCard title={`${device.name}: CPU and memory`} className="net-health-chart" actions={PERIOD([1, 6, 24, 168], hours, setHours)}
        sub={rows.length ? `Now: ${healthText(device) || "–"}` : undefined}
        csv={pts.length ? () => download(`maiki-network-health-${device.key}-${hours}h.csv`, [["Time", "CPU %", "Memory %", "Temperature °C"], ...pts.map((p) => [p.at, p.cpuPct, p.memPct, p.tempC])]) : undefined}
        table={rows.length ? <SimpleTable head={["Time", "CPU", "Memory", "Temperature"]} rows={pts.slice(-60).reverse().map((p) => [whenShort(new Date(p.at)), p.cpuPct == null ? "–" : `${p.cpuPct}%`, p.memPct == null ? "–" : `${p.memPct}%`, p.tempC == null ? "–" : `${p.tempC} °C`])} /> : undefined}>
        {h.error != null ? <LoadError error={h.error} /> : !h.data ? <div className="h-[200px] animate-pulse rounded-lg bg-edge/[0.04]" />
          : rows.length < 2 || !series.length ? <p className="py-10 text-center text-sm text-mute">{device.cpuPct == null && device.memPct == null ? "This equipment doesn't share its CPU and memory over SNMP (HOST-RESOURCES-MIB)." : "Not enough readings yet: the graph starts after the collector's second report."}</p>
          : <LineChart data={rows} series={series} yMax={100} height={200} unit="%" endLabels={false} xLabel={(r) => hhmm(String(r.at))} xTip={(r) => whenShort(new Date(String(r.at)))} fmt={(v) => `${Math.round(v)}`} ariaLabel={`${device.name}: CPU and memory in use, per cent, last ${hours} hours`} />}
      </ChartCard>
      <ChartCard title={`${device.name}: temperature`} className="net-temp-chart">
        {!h.data ? <div className="h-[200px] animate-pulse rounded-lg bg-edge/[0.04]" />
          : temps.length < 2 ? <p className="py-10 text-center text-sm text-mute">{device.tempC == null ? "No temperature from this equipment (MikroTik shares it; most switches don't)." : "Not enough readings yet."}</p>
          : <LineChart data={temps} series={[{ key: "t", name: "Temperature", color: "var(--viz-1)" }]} height={200} unit=" °C" endLabels={false} xLabel={(r) => hhmm(String(r.at))} xTip={(r) => whenShort(new Date(String(r.at)))} fmt={(v) => v.toFixed(1)} ariaLabel={`${device.name}: temperature in degrees Celsius, last ${hours} hours`} />}
      </ChartCard>
    </div>
  );
}
function PortTrafficChart({ device, port }: { device: { id: string; name: string; key?: string }; port: { ifIndex: number; name: string } }) {
  const { pid } = usePortal();
  const [hours, setHours] = useState(6);
  const t = useAsync(() => get<{ points: NetPoint[] }>(`/v1/properties/${pid}/network/devices/${device.id}/ports/${port.ifIndex}/traffic?hours=${hours}`), [pid, device.id, port.ifIndex, hours],
    { live: (e) => e.type === "network" && e.propertyId === pid });
  const pts = t.data?.points ?? [];
  const rows = pts.map((p) => ({ at: p.at, down: mbps(p.downBps), up: mbps(p.upBps) }));
  return (
    <ChartCard title={`${device.name} · ${port.name}: traffic`} className="net-port-chart" actions={PERIOD([1, 6, 24, 48], hours, setHours)}
      sub={pts.length ? `5-minute averages · peak ${rate(pts.reduce((m, p) => Math.max(m, p.downBps, p.upBps), 0))}` : undefined}
      csv={pts.length ? () => download(`maiki-network-port-${device.key || device.id}-${port.ifIndex}-${hours}h.csv`, [["Time", "Sent by the port (bit/s)", "Received (bit/s)"], ...pts.map((p) => [p.at, p.downBps, p.upBps])]) : undefined}
      table={pts.length ? <SimpleTable head={["Time", "Sent", "Received"]} rows={pts.slice(-60).reverse().map((p) => [whenShort(new Date(p.at)), rate(p.downBps), rate(p.upBps)])} /> : undefined}>
      {t.error != null ? <LoadError error={t.error} /> : !t.data ? <div className="h-[200px] animate-pulse rounded-lg bg-edge/[0.04]" />
        : pts.length < 2 ? <p className="py-10 text-center text-sm text-mute">Not enough readings on this port yet: points are 5-minute averages.</p>
        : <LineChart data={rows} series={[{ key: "down", name: "Sent by the port", color: "var(--viz-1)" }, { key: "up", name: "Received", color: "var(--viz-2)" }]} height={200} unit=" Mbit/s" endLabels={false}
            xLabel={(r) => hhmm(String(r.at))} xTip={(r) => whenShort(new Date(String(r.at)))} fmt={(v) => v.toLocaleString("en-GB", { maximumFractionDigits: 1 })} ariaLabel={`${device.name} port ${port.name}: traffic in Mbit/s, last ${hours} hours`} />}
    </ChartCard>
  );
}
/** One device's graphs: health, and the traffic of the port picked (an uplink first). */
function DeviceGraphs({ device, startPort }: { device: NetDevice; startPort?: number | null }) {
  const first = device.ports.find((p) => p.ifIndex === startPort) || device.ports.find((p) => p.uplink && p.up) || device.ports.find((p) => p.up) || device.ports[0];
  const [ifIndex, setIfIndex] = useState<number | null>(first ? first.ifIndex : null);
  useEffect(() => { if (startPort != null) setIfIndex(startPort); }, [startPort]);
  const port = device.ports.find((p) => p.ifIndex === ifIndex);
  return (
    <div className="net-device-graphs grid gap-4">
      <HealthChart device={device} />
      {device.ports.length > 0 && (
        <div className="grid gap-2">
          <label className="flex flex-wrap items-center gap-2 text-[13px] text-mute">Port
            <Select aria-label="Port to graph" className="net-port-pick h-8 w-auto py-0 text-[13px]" value={ifIndex == null ? "" : String(ifIndex)} onChange={(e) => setIfIndex(Number(e.target.value))}>
              {device.ports.map((p) => <option key={p.ifIndex} value={p.ifIndex}>{p.name}{p.alias ? ` (${p.alias})` : p.neighbor ? ` (to ${p.neighbor})` : ""}{p.up ? "" : " · down"}</option>)}
            </Select>
          </label>
          {port && <PortTrafficChart device={device} port={port} />}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ the live map
const NODE_ICON: Record<NetNode["kind"], typeof Router> = { router: Router, firewall: ShieldAlert, switch: Server, ap: Wifi, other: Cable, internet: Globe, unknown: CircleHelp };
const NODE_KIND: Record<NetNode["kind"], string> = { router: "Router", firewall: "Firewall", switch: "Switch", ap: "Access point", other: "Equipment", internet: "Internet", unknown: "Not read by the collector" };
const linkTone = (l: NetLink) => (!l.up ? "down" : l.util == null ? "idle" : l.util >= 80 ? "full" : l.util >= 50 ? "busy" : "ok");
const speedWord = (m: number | null) => (m == null ? "" : m >= 1000 ? `${m / 1000} Gbit/s` : `${m} Mbit/s`);
interface Placed { n: NetNode; x: number; y: number; w: number; row: number; depth: number; loose: boolean }
/**
 * Lays the map out top-down: the internet (or the routers) at the top, then each step away from it on the next row,
 * ordered under what feeds them so the cables cross as little as possible. Equipment with no known cable goes on the
 * last row. When a row would not fit (a phone, or many access points), it becomes an indented tree instead, one piece of
 * equipment per line under what feeds it, so nothing ever looks as if it hangs from the wrong box.
 */
function layoutMap(nodes: NetNode[], links: NetLink[], width: number, W: number, H: number) {
  const adj = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const l of links) { adj.get(l.a.node)?.push(l.b.node); adj.get(l.b.node)?.push(l.a.node); }
  const roots = nodes.some((n) => n.kind === "internet") ? nodes.filter((n) => n.kind === "internet")
    : nodes.filter((n) => n.kind === "router" || n.kind === "firewall").length ? nodes.filter((n) => n.kind === "router" || n.kind === "firewall")
    : [...nodes].sort((a, b) => (adj.get(b.id)?.length || 0) - (adj.get(a.id)?.length || 0)).slice(0, 1);
  const depth = new Map<string, number>(roots.map((r) => [r.id, 0]));
  const parent = new Map<string, string>();
  const queue = roots.map((r) => r.id);
  while (queue.length) { const id = queue.shift()!; for (const m of adj.get(id) || []) if (!depth.has(m)) { depth.set(m, depth.get(id)! + 1); parent.set(m, id); queue.push(m); } }
  const maxD = Math.max(0, ...depth.values());
  const layers: NetNode[][] = [];
  for (const n of nodes) { const d = depth.has(n.id) ? depth.get(n.id)! : maxD + 1; (layers[d] ||= []).push(n); }
  const gapX = 18, rowGap = 70, pad = 16;
  const perRow = Math.max(1, Math.floor((width - pad * 2 + gapX) / (W + gapX)));
  const placed: Placed[] = [];
  if (layers.some((l) => l && l.length > perRow)) {
    // the tree: depth-first under each piece of equipment's feeder, children by name; then the unlinked ones
    const kids = new Map<string, NetNode[]>();
    for (const n of nodes) { const p = parent.get(n.id); if (p) kids.set(p, [...(kids.get(p) || []), n]); }
    const indent = 22, gap = 12;
    const put = (n: NetNode, d: number, loose: boolean) => {
      const x = pad + d * indent;
      placed.push({ n, x, y: pad + placed.length * (H + gap), w: Math.min(360, width - x - pad), row: placed.length, depth: d, loose });
      for (const c of [...(kids.get(n.id) || [])].sort((a, b) => a.name.localeCompare(b.name))) put(c, d + 1, loose);
    };
    for (const r of roots) put(r, 0, false);
    for (const n of nodes) if (!depth.has(n.id)) put(n, 0, true);
    return { placed, tree: true, height: pad * 2 + placed.length * (H + gap) - gap, looseRow: placed.find((p) => p.loose)?.row ?? null, rowGap: gap };
  }
  const order = new Map<string, number>();
  let row = 0;
  layers.forEach((layer, d) => {
    if (!layer) return;
    const bary = (n: NetNode) => { const ps = (adj.get(n.id) || []).map((m) => order.get(m)).filter((v): v is number => v != null); return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 1e9; };
    const sorted = d === 0 ? layer : [...layer].sort((a, b) => bary(a) - bary(b) || a.name.localeCompare(b.name));
    const total = sorted.length * W + (sorted.length - 1) * gapX, x0 = Math.max(pad, (width - total) / 2);
    sorted.forEach((n, k) => { placed.push({ n, x: x0 + k * (W + gapX), y: pad + row * (H + rowGap), w: W, row, depth: d, loose: !depth.has(n.id) }); order.set(n.id, placed.length); });
    row++;
  });
  return { placed, tree: false, height: pad * 2 + Math.max(1, row) * H + Math.max(0, row - 1) * rowGap, looseRow: placed.find((p) => p.loose)?.row ?? null, rowGap };
}
function MapTab({ vlans }: { vlans: NetVlan[] }) {
  const { pid } = usePortal();
  const t = useAsync(() => get<NetTopology>(`/v1/properties/${pid}/network/topology`), [pid], { live: (e) => e.type === "network" && e.propertyId === pid });
  const e = useAsync(() => get<{ devices: NetDevice[] }>(`/v1/properties/${pid}/network/devices`), [pid], { live: (x) => x.type === "network" && x.propertyId === pid });
  // live: a new report redraws at once (live events); this also re-reads every 15 s, the collector's fastest pace
  useEffect(() => { const a = window.setInterval(() => { void t.reload(); void e.reload(); }, 15000); return () => window.clearInterval(a); }, [t.reload, e.reload]);
  const top = t.data;
  if (!top) return t.error != null ? <LoadError error={t.error} /> : <Loading label="Drawing the network…" />;
  if (!top.nodes.length) return <Empty icon={<Network className="size-6 text-aqua" />}>No equipment reported yet: the map appears with the collector's first report.</Empty>;
  return <MapView top={top} devices={e.data?.devices ?? []} vlans={vlans} />;
}
function MapView({ top, devices, vlans }: { top: NetTopology; devices: NetDevice[]; vlans: NetVlan[] }) {
  const [, tick] = useState(0);
  useEffect(() => { const a = window.setInterval(() => tick((n) => n + 1), 5000); return () => window.clearInterval(a); }, []);
  const [sel, setSel] = useState<{ node?: string; link?: string } | null>(null);
  const [ref, width] = useWidth<HTMLDivElement>();
  const W = !width ? 168 : width < 560 ? 136 : width < 1000 ? 168 : 196, H = 60;
  const lay = useMemo(() => (width ? layoutMap(top.nodes, top.links, width, W, H) : null), [top, width, W]);
  const at = new Map((lay?.placed || []).map((p) => [p.n.id, p]));
  const selNode = sel?.node ? top.nodes.find((n) => n.id === sel.node) : null;
  const selLink = sel?.link ? top.links.find((l) => l.id === sel.link) : null;
  const selDevice = selNode ? devices.find((d) => d.id === selNode.id) : null;
  const age = top.reportedAt ? Math.max(0, Math.round((Date.now() - Date.parse(top.reportedAt)) / 1000)) : null;
  const pick = (v: { node?: string; link?: string }) => setSel((s) => (s && s.node === v.node && s.link === v.link ? null : v));
  const keyPick = (v: { node?: string; link?: string }) => (ev: KeyboardEvent) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pick(v); } };
  const nameOf = (id: string) => top.nodes.find((n) => n.id === id)?.name || id;
  return (
    <div className="grid gap-4">
      <Card className="net-map p-3 sm:p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
          <p className="text-[13px] text-mute"><span className="net-live mr-1.5 inline-block size-2 rounded-full bg-green align-middle" aria-hidden />
            {top.simulated ? "Simulated network · redrawn every minute" : `Live · ${age == null ? "no report yet" : age < 90 ? `last report ${age} s ago` : `last report ${ago(top.reportedAt)}`}`} · {top.nodes.filter((n) => !n.external).length} pieces of equipment, {top.links.length} links</p>
          <ul className="net-map-legend flex flex-wrap gap-3 text-[12px] text-mute" aria-label="Link colours">
            {[["ok", "under 50% full"], ["busy", "50–80%"], ["full", "over 80%"], ["down", "down"], ["idle", "no reading"]].map(([k, l]) => (
              <li key={k} className="flex items-center gap-1.5"><svg width="18" height="6" aria-hidden><line x1="1" y1="3" x2="17" y2="3" className={`net-link net-link--${k}`} strokeWidth="3" /></svg>{l}</li>
            ))}
          </ul>
        </div>
        <div ref={ref} className="viz w-full overflow-x-auto">
          {lay && (
            <svg width={width} height={lay.height} viewBox={`0 0 ${width} ${lay.height}`} role="group" aria-label="Network map: equipment and the cables between them" className="net-map-svg block">
              {lay.looseRow != null && !lay.tree && <text x={16} y={16 + lay.looseRow * (H + lay.rowGap) - 10} className="fill-current text-[11px] text-mute">Not linked yet (no neighbour seen on any cable)</text>}
              {top.links.map((l) => {
                const a = at.get(l.a.node), b = at.get(l.b.node);
                if (!a || !b) return null;
                const [u, v] = a.y <= b.y ? [a, b] : [b, a];
                let d: string, lx: number, ly: number;
                const same = !lay.tree && u.row === v.row;
                if (lay.tree && v.x > u.x + 14) { // tree: down from the feeder's left edge, then across to the box
                  const x = u.x + 14, y = v.y + H / 2;
                  d = `M ${x} ${u.y + H} L ${x} ${y - 8} Q ${x} ${y} ${x + 8} ${y} L ${v.x} ${y}`; lx = v.x - 44; ly = y - 6;
                } else if (lay.tree) { // tree, a cable between two that aren't feeder and fed: an arc on the right
                  const xr = Math.max(u.x + u.w, v.x + v.w);
                  d = `M ${u.x + u.w} ${u.y + H / 2} C ${xr + 30} ${u.y + H / 2}, ${xr + 30} ${v.y + H / 2}, ${v.x + v.w} ${v.y + H / 2}`; lx = xr + 6; ly = (u.y + v.y) / 2 + H / 2;
                } else if (same) {
                  const xa = u.x < v.x ? u.x + u.w : u.x, xb = u.x < v.x ? v.x : v.x + v.w;
                  d = `M ${xa} ${u.y + H / 2} L ${xb} ${v.y + H / 2}`; lx = (xa + xb) / 2 - 10; ly = u.y + H / 2 - 6;
                } else {
                  const xa = u.x + u.w / 2, xb = v.x + v.w / 2, y1 = u.y + H, y2 = v.y;
                  d = `M ${xa} ${y1} C ${xa} ${(y1 + y2) / 2}, ${xb} ${(y1 + y2) / 2}, ${xb} ${y2}`; lx = (xa + xb) / 2 + 6; ly = (y1 + y2) / 2 + 4;
                }
                const tone = linkTone(l), sw = (l.speedMbps || 0) >= 10000 ? 5 : (l.speedMbps || 0) >= 1000 ? 3.5 : (l.speedMbps || 0) >= 100 ? 2.2 : 1.6;
                const m = l.a.inBps != null || l.a.outBps != null ? l.a : l.b;
                const busy = l.up && ((m.inBps || 0) + (m.outBps || 0)) > 0;
                const chosen = sel?.link === l.id;
                const label = `${nameOf(l.a.node)}${l.a.port ? " " + l.a.port : ""} to ${nameOf(l.b.node)}${l.b.port ? " " + l.b.port : ""}: ${l.up ? "up" : "down"}${l.speedMbps ? ", " + speedWord(l.speedMbps) : ""}${l.util != null ? `, ${l.util}% full` : ""}${m.inBps != null ? `, ${rate(m.outBps)} out, ${rate(m.inBps)} in` : ""}`;
                return (
                  <g key={l.id} className="net-map-link" data-link={l.id} data-tone={tone} tabIndex={0} role="button" aria-label={label} aria-pressed={chosen} onClick={() => pick({ link: l.id })} onKeyDown={keyPick({ link: l.id })}>
                    <title>{label}</title>
                    <path d={d} fill="none" stroke="transparent" strokeWidth={16} />
                    <path d={d} fill="none" className={cx("net-link", `net-link--${tone}`, chosen && "net-link--chosen")} strokeWidth={chosen ? sw + 1.5 : sw} strokeLinecap="round" />
                    {busy && <path d={d} fill="none" className="net-flow flow-dots" strokeWidth={sw + 2} strokeLinecap="round" style={{ animationDuration: `${Math.max(0.45, 2.6 - (l.util || 0) / 40).toFixed(2)}s` }} />}
                    {l.util != null && l.up && <text x={lx} y={ly} className="net-link-util fill-current text-[11px] text-mute">{l.util}%</text>}
                  </g>
                );
              })}
              {(lay.placed).map(({ n, x, y, w: W }) => {
                const Icon = NODE_ICON[n.kind];
                const chosen = sel?.node === n.id;
                const line2 = n.kind === "internet" ? n.address || "the internet links" : n.external ? "not read by the collector" : n.status === "down" ? "not answering"
                  : [n.clients ? `${n.clients} device${n.clients === 1 ? "" : "s"}${n.wireless === n.clients ? " on Wi-Fi" : n.wireless ? ` (${n.wireless} Wi-Fi)` : ""}` : "", n.cpuPct != null ? `CPU ${n.cpuPct}%` : ""].filter(Boolean).join(" · ") || `${n.portsUp}/${n.portsTotal} ports up`;
                const max = Math.floor((W - 44) / 6.6);
                const cut = (s: string, k: number) => (s.length > k ? s.slice(0, k - 1) + "…" : s);
                const label = `${n.name}: ${NODE_KIND[n.kind]}${n.vendor ? ", " + n.vendor : ""}${n.address && n.kind !== "internet" ? ", " + n.address : ""}, ${n.status === "up" ? "answering" : n.status === "down" ? "not answering" : n.status}${healthText(n) ? ", " + healthText(n) : ""}${n.clients ? `, ${n.clients} devices` : ""}`;
                return (
                  <g key={n.id} className="net-node" data-node={n.id} data-kind={n.kind} data-status={n.status} transform={`translate(${x} ${y})`} tabIndex={0} role="button" aria-label={label} aria-pressed={chosen}
                    onClick={() => pick({ node: n.id })} onKeyDown={keyPick({ node: n.id })}>
                    <title>{label}</title>
                    <rect width={W} height={H} rx={12} className={cx("net-node-box", `net-node-box--${n.status}`, n.external && "net-node-box--ext", chosen && "net-node-box--chosen")} />
                    <Icon x={10} y={11} width={18} height={18} className={cx(n.status === "up" ? "text-aqua" : n.status === "down" ? "text-red" : n.status === "degraded" ? "text-amber" : "text-mute")} aria-hidden />
                    <text x={36} y={25} className="fill-current text-[12.5px] font-semibold">{cut(n.name, max)}</text>
                    <text x={12} y={47} className="fill-current text-[11px] text-mute">{cut(line2, Math.floor((W - 20) / 6))}</text>
                    {n.status === "down" && <circle cx={W - 12} cy={12} r={5} className="fill-current text-red" />}
                  </g>
                );
              })}
            </svg>
          )}
        </div>
        <p className="mt-2 px-1 text-[12px] text-mute">Pick a piece of equipment or a cable for its graphs. Cables come from what each port says is behind it (LLDP, CDP, MikroTik's neighbour list, or the collector's settings).</p>
      </Card>
      {selNode && (
        <Card className="net-map-detail p-4 sm:p-5" data-node={selNode.id}>
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div><h2 className="text-base font-semibold">{selNode.name}</h2>
              <p className="text-[13px] text-mute">{selNode.vendor && <b className="text-fg">{selNode.vendor} </b>}{NODE_KIND[selNode.kind]}{selNode.address ? ` · ${selNode.address}` : ""}</p></div>
            <Button size="sm" variant="ghost" onClick={() => setSel(null)}>Close</Button>
          </div>
          {selDevice ? (
            <>
              <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="CPU" value={selDevice.cpuPct == null ? "–" : `${selDevice.cpuPct}%`} />
                <Stat label="Memory" value={selDevice.memPct == null ? "–" : `${selDevice.memPct}%`} />
                <Stat label="Temperature" value={selDevice.tempC == null ? "–" : `${selDevice.tempC} °C`} />
                <Stat label="Up for" value={selDevice.status === "up" ? uptime(selDevice.uptimeS) : "not answering"} />
              </div>
              {selDevice.ports.length > 0 && <div className="port-strip mb-4 flex flex-wrap gap-1.5">{selDevice.ports.map((p) => <PortChip key={p.ifIndex} p={p} vlans={vlans} />)}</div>}
              <DeviceGraphs device={selDevice} />
            </>
          ) : <Note>{selNode.kind === "internet" ? "The internet links: their health and failover are on the Internet tab." : "Equipment the collector doesn't read: one of the equipment you list saw it on a cable. Add it to the collector's settings to see its ports and traffic."}</Note>}
        </Card>
      )}
      {selLink && (() => {
        const ends = [selLink.a, selLink.b];
        const withPort = ends.find((x) => x.ifIndex != null && devices.some((d) => d.id === x.node));
        const dev = withPort ? devices.find((d) => d.id === withPort.node) : null;
        return (
          <Card className="net-map-detail p-4 sm:p-5" data-link={selLink.id}>
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div><h2 className="text-base font-semibold">{nameOf(selLink.a.node)}{selLink.a.port && ` · ${selLink.a.port}`} ↔ {nameOf(selLink.b.node)}{selLink.b.port && ` · ${selLink.b.port}`}</h2>
                <p className="text-[13px] text-mute">{selLink.up ? "Up" : "Down"}{selLink.speedMbps ? ` · ${speedWord(selLink.speedMbps)}` : ""}{selLink.util != null ? ` · ${selLink.util}% full at its busiest direction` : ""}</p></div>
              <Button size="sm" variant="ghost" onClick={() => setSel(null)}>Close</Button>
            </div>
            {dev && withPort && withPort.ifIndex != null ? <PortTrafficChart device={dev} port={{ ifIndex: withPort.ifIndex, name: withPort.port }} />
              : <Note>Neither end of this link is a port the collector reads, so it has no traffic graph.</Note>}
          </Card>
        );
      })()}
    </div>
  );
}

// ------------------------------------------------------------------ equipment
function EquipmentTab({ vlans }: { vlans: NetVlan[] }) {
  const { pid } = usePortal();
  const e = useAsync(() => get<{ devices: NetDevice[] }>(`/v1/properties/${pid}/network/devices`), [pid], { live: (x) => x.type === "network" && x.propertyId === pid });
  const [open, setOpen] = useState<string | null>(null);
  const [graphs, setGraphs] = useState<string | null>(null);
  if (!e.data) return e.error != null ? <LoadError error={e.error} /> : <Loading label="Reading the equipment…" />;
  if (!e.data.devices.length) return <Empty icon={<Server className="size-6 text-aqua" />}>No equipment reported yet.</Empty>;
  return (
    <div className="grid gap-4">
      {e.data.devices.map((d) => {
        const [kindName, Icon] = KIND[d.kind];
        const shown = open === d.id;
        return (
          <Card key={d.id} className={cx("net-device p-4 sm:p-5", d.status === "down" && "border-red/30")} data-kind={d.kind} data-status={d.status}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-3">
                <span className={cx("grid size-10 shrink-0 place-items-center rounded-xl border", d.status === "up" ? "border-aqua/30 text-aqua" : "border-red/40 text-red")}><Icon className="size-5" /></span>
                <div className="min-w-0">
                  <h2 className="truncate text-base font-semibold">{d.name}</h2>
                  <p className="text-[13px] text-mute">{d.vendor && <span className="net-vendor font-medium text-fg">{d.vendor} </span>}{kindName}{d.address ? ` · ${d.address}` : ""}{d.description ? ` · ${d.description}` : ""}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {d.status === "up" ? <StatusPill tone="green">Answering · up {uptime(d.uptimeS)}</StatusPill>
                  : <StatusPill tone="red" wrap>Not answering since {d.downSince ? whenShort(new Date(d.downSince)) : "–"}{d.lastError ? ` · ${d.lastError}` : ""}</StatusPill>}
                {d.ticketId && <a className="text-[13px] text-aqua underline" href={`#/ticket/${d.ticketId}`}>Ticket</a>}
              </div>
            </div>
            {d.status === "up" && d.gaps.length > 0 && (
              <p className="net-gaps mt-3 rounded-lg border border-amber/30 bg-amber/5 px-3 py-2 text-[13px] text-amber" data-gaps={d.gaps.join(",")}>
                Not shared by this {kindName.toLowerCase()}: {d.gaps.map((g) => GAP[g]).join(" · ")}. Run <code>node collector.js --check</code> on the property's box to see how to turn it on.
              </p>
            )}
            {d.ports.length > 0 && (
              <>
                <div className="port-strip mt-4 flex flex-wrap gap-1.5" aria-label={`${d.name}: ${d.portsUp} of ${d.portsTotal} ports up`}>
                  {d.ports.map((p) => <PortChip key={p.ifIndex} p={p} vlans={vlans} />)}
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[13px] text-mute">
                  <span>{d.portsUp} of {d.portsTotal} ports up · {d.ports.filter((p) => p.uplink).length} uplinks · {d.ports.reduce((n, p) => n + p.clients, 0)} devices behind it{healthText(d) && <span className="net-health"> · {healthText(d)}</span>}</span>
                  <span className="flex gap-1">
                    <Button size="sm" variant="ghost" className="graphs-toggle" aria-expanded={graphs === d.id} onClick={() => setGraphs(graphs === d.id ? null : d.id)}>{graphs === d.id ? "Hide graphs" : "Graphs"}</Button>
                    <Button size="sm" variant="ghost" className="ports-toggle" aria-expanded={shown} onClick={() => setOpen(shown ? null : d.id)}>{shown ? "Hide ports" : "All ports"}</Button>
                  </span>
                </div>
                {shown && <div className="mt-2 overflow-x-auto"><PortsTable ports={d.ports} vlans={vlans} /></div>}
                {graphs === d.id && <div className="mt-4"><DeviceGraphs device={d} /></div>}
              </>
            )}
          </Card>
        );
      })}
    </div>
  );
}
function PortChip({ p, vlans }: { p: NetPort; vlans: NetVlan[] }) {
  const tip = `${p.name}${p.alias ? " (" + p.alias + ")" : ""} · ${p.up ? "up" : "down"}${p.speedMbps ? ` · ${p.speedMbps >= 1000 ? p.speedMbps / 1000 + " Gbit/s" : p.speedMbps + " Mbit/s"}` : ""} · VLAN ${vlanName(vlans, p.vlan)}${p.uplink ? ` · uplink${p.neighbor ? " to " + p.neighbor : ""}` : ""}${p.up ? ` · ↓ ${rate(p.outBps)} ↑ ${rate(p.inBps)}` : ""}`;
  return (
    <span title={tip} aria-label={tip} data-up={p.up ? "1" : "0"} data-uplink={p.uplink ? "1" : "0"}
      className={cx("port grid h-7 min-w-9 place-items-center rounded-md border px-1 font-mono text-[11px] font-semibold",
        !p.up ? "border-edge/10 text-mute/60" : p.uplink ? "border-gold/50 bg-gold/15 text-gold" : "border-aqua/40 bg-aqua/12 text-aqua")}>
      {p.ifIndex}
    </span>
  );
}
function PortsTable({ ports, vlans }: { ports: NetPort[]; vlans: NetVlan[] }) {
  return (
    <table className="ports-table w-full min-w-[720px] border-collapse text-left text-[13px]">
      <thead><tr className="border-b border-edge/[0.07] text-[11px] tracking-[0.12em] text-mute uppercase">
        {["Port", "Label", "State", "Speed", "VLAN", "Download", "Upload", "Errors", "Devices"].map((h) => <th key={h} className="px-2 py-2 font-semibold">{h}</th>)}
      </tr></thead>
      <tbody>
        {ports.map((p) => (
          <tr key={p.ifIndex} className="border-b border-edge/[0.04] last:border-0">
            <td className="px-2 py-2 font-mono whitespace-nowrap">{p.name}</td>
            <td className="px-2 py-2">{p.alias || (p.uplink && p.neighbor ? `to ${p.neighbor}` : "–")}</td>
            <td className="px-2 py-2">{p.up ? <span className="text-green">up</span> : <span className="text-mute">down</span>}{p.uplink && <span className="ml-1.5 rounded border border-gold/40 px-1 text-[11px] text-gold">uplink</span>}</td>
            <td className="px-2 py-2 whitespace-nowrap">{p.speedMbps ? (p.speedMbps >= 1000 ? `${p.speedMbps / 1000} Gbit/s` : `${p.speedMbps} Mbit/s`) : "–"}</td>
            <td className="px-2 py-2 whitespace-nowrap">{vlanName(vlans, p.vlan)}</td>
            <td className="px-2 py-2 whitespace-nowrap tabular-nums">{p.up ? rate(p.outBps) : "–"}</td>
            <td className="px-2 py-2 whitespace-nowrap tabular-nums">{p.up ? rate(p.inBps) : "–"}</td>
            <td className={cx("px-2 py-2 tabular-nums", (p.inErrors || 0) + (p.outErrors || 0) > 0 && "text-amber")}>{p.inErrors == null ? "–" : (p.inErrors || 0) + (p.outErrors || 0)}</td>
            <td className="px-2 py-2 tabular-nums">{p.clients || "–"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ------------------------------------------------------------------ devices on the network
function DevicesTab({ vlans, vlan, setVlan }: { vlans: NetVlan[]; vlan: number | null; setVlan: (v: number | null) => void }) {
  const { pid } = usePortal();
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const c = useAsync(() => get<{ clients: NetClient[] }>(`/v1/properties/${pid}/network/clients?${vlan != null ? `vlan=${vlan}&` : ""}${all ? "all=1&" : ""}`), [pid, vlan, all],
    { live: (e) => e.type === "network" && e.propertyId === pid });
  const needle = q.trim().toLowerCase();
  const list = useMemo(() => (c.data?.clients ?? []).filter((x) => !needle || [x.hostname, x.ip, x.mac, x.vendor, x.deviceName, x.portName].some((v) => (v || "").toLowerCase().includes(needle))), [c.data, needle]);
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-56"><Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-mute" />
          <Input className="client-search pl-9" placeholder="Name, IP or MAC address" aria-label="Search devices" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <Select aria-label="VLAN" className="client-vlan w-auto" value={vlan == null ? "" : String(vlan)} onChange={(e) => setVlan(e.target.value ? Number(e.target.value) : null)}>
          <option value="">All VLANs</option>
          {vlans.map((v) => <option key={v.id} value={v.id}>{vlanName(vlans, v.id)}</option>)}
        </Select>
        <label className="flex cursor-pointer items-center gap-2 text-[13px] text-mute"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Also devices not seen lately</label>
        {list.length > 0 && <Button size="sm" variant="ghost" onClick={() => download(`maiki-network-devices.csv`, [["Name", "IP", "MAC", "Vendor", "VLAN", "Connected to", "Port", "Download (bit/s)", "Upload (bit/s)", "Last seen"],
          ...list.map((x) => [x.hostname, x.ip, x.mac, x.vendor, x.vlan, x.deviceName, x.portName, x.downBps, x.upBps, x.lastSeenAt])])}>CSV</Button>}
      </div>
      {!c.data ? (c.error != null ? <LoadError error={c.error} /> : <Loading label="Listing the devices…" />) : !list.length ? <p className="py-8 text-center text-mute">{needle ? "No device matches." : "No devices on this VLAN right now."}</p> : (
        <>
          <p className="mb-2 text-[13px] text-mute"><b className="text-fg">{list.length}</b> device{list.length === 1 ? "" : "s"}{vlan != null ? ` on VLAN ${vlanName(vlans, vlan)}` : ""}</p>
          <div className="overflow-x-auto">
            <table className="clients-table w-full min-w-[860px] border-collapse text-left text-[13.5px]">
              <thead><tr className="border-b border-edge/[0.07] text-[11px] tracking-[0.12em] text-mute uppercase">
                {["Device", "IP address", "MAC address", "VLAN", "Connected to", "Download", "Upload", "Last seen"].map((h) => <th key={h} className="px-2 py-2 font-semibold">{h}</th>)}
              </tr></thead>
              <tbody>
                {list.map((x) => (
                  <tr key={x.mac} className="client border-b border-edge/[0.04] last:border-0" data-vlan={x.vlan ?? ""}>
                    <td className="px-2 py-2.5"><span className="flex items-center gap-2"><Laptop className="size-4 shrink-0 text-mute" /><span className="min-w-0">
                      <b className="block truncate">{x.hostname || "Unnamed device"}</b>
                      <span className="block text-[12px] text-mute">{x.vendor || (x.randomised ? "Private address (phone or laptop)" : "")}</span></span></span></td>
                    <td className="px-2 py-2.5 font-mono whitespace-nowrap">{x.ip || "–"}</td>
                    <td className="px-2 py-2.5 font-mono whitespace-nowrap">{x.mac}</td>
                    <td className="px-2 py-2.5 whitespace-nowrap">{vlanName(vlans, x.vlan)}</td>
                    <td className="px-2 py-2.5">{x.deviceName ? <>{x.deviceName}{x.portName && <span className="text-mute"> · {x.portName}</span>}</> : <span className="text-mute">not placed yet</span>}
                      {x.wireless && <span className="client-wifi ml-1.5 inline-flex items-center gap-1 text-[12px] text-mute" data-signal={x.signalDbm ?? ""} title={x.signalDbm != null ? `Wi-Fi signal ${x.signalDbm} dBm (${signalWord(x.signalDbm)})` : "On Wi-Fi"}>
                        <Wifi className={cx("size-3.5", x.signalDbm == null ? "" : x.signalDbm >= -60 ? "text-green" : x.signalDbm >= -72 ? "text-amber" : "text-red")} aria-hidden />{x.signalDbm != null ? `${x.signalDbm} dBm · ${signalWord(x.signalDbm)}` : "Wi-Fi"}</span>}</td>
                    <td className="px-2 py-2.5 whitespace-nowrap tabular-nums">{x.sharedPort ? <span className="text-mute" title="Shares the port with other devices (e.g. on Wi-Fi): only the port's total is measured">shared</span> : rate(x.downBps)}</td>
                    <td className="px-2 py-2.5 whitespace-nowrap tabular-nums">{x.sharedPort ? <span className="text-mute">shared</span> : rate(x.upBps)}</td>
                    <td className="px-2 py-2.5 whitespace-nowrap text-mute">{x.active ? "now" : ago(x.lastSeenAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-[12px] text-mute">A device's own traffic is shown when it has a switch port to itself, or when its access point measures each Wi-Fi device (MikroTik does). Otherwise devices on Wi-Fi share the access point's port, so only the access point's total is measured.</p>
        </>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------ VLANs
function VlansTab({ vlans, onDevices }: { vlans: NetVlan[]; onDevices: (v: number) => void }) {
  const { pid } = usePortal();
  const [sel, setSel] = useState<number | null>(vlans[0]?.id ?? null);
  if (!vlans.length) return <Empty icon={<Network className="size-6 text-aqua" />}>No VLANs reported yet.</Empty>;
  const v = vlans.find((x) => x.id === sel) ?? vlans[0];
  return (
    <div className="grid gap-5">
      <Card className="overflow-x-auto p-4 sm:p-5">
        <table className="vlans-table w-full min-w-[460px] border-collapse text-left text-[13.5px]">
          <thead><tr className="border-b border-edge/[0.07] text-[11px] tracking-[0.12em] text-mute uppercase">{["VLAN", "Name", "Devices", "Ports", "Download", "Upload"].map((h) => <th key={h} className="px-2 py-2 font-semibold">{h}</th>)}</tr></thead>
          <tbody>
            {vlans.map((x) => (
              <tr key={x.id} className={cx("vlan cursor-pointer border-b border-edge/[0.04] last:border-0 hover:bg-edge/[0.03]", x.id === v.id && "bg-aqua/[0.06]")} onClick={() => setSel(x.id)} data-vlan={x.id}>
                <td className="px-2 py-2.5 font-mono font-semibold">{x.id}</td>
                <td className="px-2 py-2.5">{x.name || <span className="text-mute">unnamed</span>}</td>
                <td className="px-2 py-2.5 tabular-nums"><button className="vlan-devices cursor-pointer underline-offset-2 hover:underline" onClick={(e) => { e.stopPropagation(); onDevices(x.id); }}>{x.clients}</button></td>
                <td className="px-2 py-2.5 tabular-nums">{x.ports}</td>
                <td className="px-2 py-2.5 whitespace-nowrap tabular-nums">{rate(x.downBps)}</td>
                <td className="px-2 py-2.5 whitespace-nowrap tabular-nums">{rate(x.upBps)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <TrafficChart key={v.id} pid={pid} scope="vlan" k={String(v.id)} title={`VLAN ${v.id}${v.name ? " · " + v.name : ""}: traffic`} />
    </div>
  );
}

// ------------------------------------------------------------------ the collector (admins)
function CollectorTab({ c, reload }: { c: NetCollector; reload: () => Promise<void> }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [password, setPassword] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const links = useAsync(() => get<{ links: IspLink[] }>(`/v1/properties/${pid}/network/links`), [pid]);
  // the settings to start from, with this property's id and its internet links already filled in
  const config = JSON.stringify({ maikiUrl: window.location.origin, property: pid, passwordFile: "/etc/maiki/network-password", intervalSec: 60,
    devices: [{ key: "router", name: "Main router", kind: "router", address: "192.168.1.1", snmp: { version: "3", user: "maiki", authKey: "…", privKey: "…" } },
      { key: "core-switch", name: "Core switch", kind: "switch", address: "192.168.1.2", snmp: { version: "3", user: "maiki", authKey: "…", privKey: "…" } }],
    links: (links.data?.links ?? []).map((l) => ({ linkId: l.id, "//": l.label, target: "1.1.1.1:443", localAddress: "…", device: "router", port: "…" })) }, null, 2);
  return (
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <Card className="collector-card p-5">
        <SectionTitle className="tracking-[0.16em]">Network collector</SectionTitle>
        <p className="text-[14.5px] leading-relaxed text-fg/85">The collector is a small program on the property's own box. Every minute it reads the switches, router and access points over SNMP (any brand) and times the internet links, then sends what it measured here, signed with this password. The equipment's own passwords stay on the box.</p>
        <div className="mt-4"><CollectorPill c={c} /></div>
        {c.configured && c.lastError && <p className="mt-2 text-[13px] text-amber">Last report problem: {c.lastError}</p>}
        {c.version && <p className="mt-2 text-[13px] text-mute">Collector version {c.version}</p>}
        {password ? (
          <div className="collector-password mt-5 rounded-xl border border-gold/35 bg-gold/[0.06] p-4">
            <p className="flex items-center gap-2 text-[14px] font-semibold text-gold"><KeyRound className="size-4" />The collector password. It is shown only now.</p>
            <code className="mt-2 block break-all rounded-lg bg-abyss/60 p-3 font-mono text-[13px]">{password}</code>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" onClick={async () => { try { await navigator.clipboard.writeText(password); toast("Password copied"); } catch { toast("Copy it by hand: the browser refused", true); } }}><Copy className="size-4" />Copy</Button>
              <Button size="sm" variant="ghost" onClick={() => setPassword(null)}>I have saved it</Button>
            </div>
            <p className="mt-3 text-[13px] text-fg/80">On the box, put it in <code>/etc/maiki/network-password</code> (readable only by the collector), not in the settings file.</p>
          </div>
        ) : (
          <div className="mt-5 flex flex-wrap gap-2">
            <AsyncButton onClick={async () => {
              try { const r = await post<{ password: string }>(`/v1/properties/${pid}/network/collector`, { action: "password" }); await reload(); setPassword(r.password); toast(c.configured ? "New password made: the old one no longer works" : "Collector set up: install it on the box with this password"); }
              catch (x) { toast(errText(x), true); }
            }}>{c.configured ? "Make a new password" : "Set up the collector"}</AsyncButton>
            {c.configured && !confirmRemove && <Button variant="ghost" onClick={() => setConfirmRemove(true)}>Remove the collector</Button>}
          </div>
        )}
        {confirmRemove && (
          <div className="mt-3 rounded-xl border border-amber/35 bg-amber/[0.07] p-3.5">
            <p className="text-[13.5px]">Remove the collector? Its reports stop being accepted at once. The figures already here stay until they age out.</p>
            <div className="mt-3 flex gap-2">
              <AsyncButton onClick={async () => { try { await post(`/v1/properties/${pid}/network/collector`, { action: "remove" }); setConfirmRemove(false); await reload(); toast("Collector removed"); } catch (x) { toast(errText(x), true); } }}>Yes, remove</AsyncButton>
              <Button variant="ghost" onClick={() => setConfirmRemove(false)}>Cancel</Button>
            </div>
          </div>
        )}
      </Card>
      <Card className="p-5">
        <SectionTitle className="tracking-[0.16em]">Installing it on the box</SectionTitle>
        <ol className="list-decimal space-y-2 pl-5 text-[14px] text-fg/85">
          <li>On each switch, router and access point, switch on SNMP read-only (v3 with a password and encryption where it has it) and allow only the box's address.</li>
          <li>Copy <code>deploy/network-collector</code> to the box and run <code>npm install --omit=dev</code> there (Node 18 or newer).</li>
          <li>Write the settings to <code>/etc/maiki/network.json</code>, one entry per piece of equipment. Start from this:</li>
        </ol>
        <pre className="collector-config mt-3 max-h-72 overflow-auto rounded-lg bg-abyss/60 p-3 font-mono text-[12px] leading-relaxed">{config}</pre>
        <p className="mt-3 text-[13px] text-mute">Then <code>node collector.js --once --print</code> shows what it reads without sending anything; the service file in that folder keeps it running. Full steps: DEPLOY.md, "Network collector".</p>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ internet links (as before, now with real readings only)
const LINK_COLORS = [
  { hex: "var(--color-aqua)", text: "text-aqua" },
  { hex: "var(--color-green)", text: "text-green" },
  { hex: "var(--color-gold)", text: "text-gold" },
];
const HEALTH_TONE: Record<LinkHealth, "green" | "amber" | "red"> = { healthy: "green", degraded: "amber", down: "red" };
interface NetData { links: IspLink[]; readings: Record<string, LinkReadingRow[]>; events: FailoverEvent[]; at: number }

function InternetTab() {
  const { pid, me, can } = usePortal();
  const [tick, setTick] = useState(0);
  const data = useAsync<NetData>(async () => {
    const [{ links }, { events }] = await Promise.all([
      get<{ links: IspLink[] }>(`/v1/properties/${pid}/network/links`),
      get<{ events: FailoverEvent[] }>(`/v1/properties/${pid}/network/failover-history`),
    ]);
    const readings = Object.fromEntries(await Promise.all(links.map(async (l) =>
      [l.id, (await get<{ readings: LinkReadingRow[] }>(`/v1/properties/${pid}/network/links/${l.id}/readings?limit=24`)).readings] as const)));
    return { links, readings, events, at: Date.now() };
  }, [pid, tick]);
  useEffect(() => { const a = window.setInterval(() => setTick((t) => t + 1), 30000); return () => window.clearInterval(a); }, []);

  if (!data.data) return data.error != null ? <LoadError error={data.error} /> : <div className="grid gap-5 lg:grid-cols-3">{[0, 1, 2].map((i) => <Card key={i} className="h-72 animate-pulse"><span /></Card>)}</div>;
  const { links, readings, events } = data.data;
  if (!links.length) {
    return <Empty icon={<ArrowDownUp className="size-6 text-aqua" />}>No internet links are set up here yet. They are measured by the property's network collector once it is installed.</Empty>;
  }
  const ordered = [...links].sort((a, b) => Number(!!b.is_primary) - Number(!!a.is_primary));
  const primary = ordered.find((l) => l.is_primary);
  const roleOf = (l: IspLink) => (l.is_primary ? "Primary" : ordered.filter((x) => !x.is_primary).indexOf(l) === 0 ? "Backup" : "Standby");
  const colourOf = (l: IspLink) => LINK_COLORS[ordered.indexOf(l) % LINK_COLORS.length];
  const labelOf = (id: string | null) => links.find((l) => l.id === id)?.label ?? "—";
  const measured = links.filter((l) => l.latestReading);
  const allDown = measured.length > 0 && measured.length === links.length && links.every((l) => l.latestReading!.status === "down");
  const pr = primary?.latestReading;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {allDown ? <StatusPill tone="red" pulse>No internet: every link is down</StatusPill>
          : primary && pr ? <StatusPill tone={HEALTH_TONE[pr.status]} pulse={pr.status === "healthy"}>{pr.status === "healthy" ? "Online" : "Slow"} via {primary.label}</StatusPill>
          : primary ? <StatusPill tone="mute">{primary.label} is the primary link · not measured yet</StatusPill>
          : <StatusPill tone="amber">No primary link set</StatusPill>}
        {measured.length < links.length && <span className="text-[13px] text-mute">{links.length - measured.length} of {links.length} links have no reading: the network collector measures the links listed in its settings.</span>}
      </div>
      <div className="mb-5 grid gap-5 lg:grid-cols-3">
        {ordered.map((l) => {
          const c = colourOf(l);
          const r = l.latestReading;
          const role = roleOf(l);
          const series = [...(readings[l.id] || []).map((x) => x.latency_ms), ...(r ? [r.latencyMs] : [])];
          return (
            <Card key={l.id} className="link-card group p-6 transition duration-300 hover:-translate-y-0.5" data-measured={r ? "1" : "0"}>
              <div className="flex items-start justify-between gap-3">
                <SectionTitle className="mt-1.5 mb-0 tracking-[0.16em]">{l.label}</SectionTitle>
                {r ? <StatusPill tone={HEALTH_TONE[r.status]} caps>{r.status}</StatusPill> : <StatusPill tone="mute">no reading</StatusPill>}
              </div>
              <div className="mt-4 flex items-start justify-between gap-3">
                <div className={cx("text-5xl leading-none font-semibold tracking-tight tabular-nums", r ? c.text : "text-mute")}>{r ? r.latencyMs : "–"}<span className="ml-1 text-3xl">ms</span></div>
                <span className={cx("rounded-full border px-3 py-1 text-[13px] font-semibold", role === "Primary" ? "border-gold/40 text-gold" : "border-edge/12 text-fg/90")}>{role}</span>
              </div>
              {series.length > 1 ? <Sparkline values={series} color={c.hex} height={130} className="mt-5" label={`${l.label} latency, last ${series.length} readings`} />
                : <p className="mt-5 grid h-[130px] place-items-center rounded-lg border border-dashed border-edge/10 text-center text-[13px] text-mute">Not measured yet</p>}
              <div className="mt-3 flex items-center justify-between text-[13px] text-mute">
                <span>Loss {r ? `${r.packetLossPct}%` : "–"}</span>
                <span className="inline-flex items-center gap-1.5 font-mono"><ArrowDownUp className="size-3.5" />{r?.throughputDownMbps ?? "—"} / {r?.throughputUpMbps ?? "—"} Mbps</span>
              </div>
            </Card>
          );
        })}
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <Card className="overflow-x-auto p-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <SectionTitle className="mb-0 tracking-[0.16em]">Failover history</SectionTitle>
            <span className="rounded-full border border-edge/10 px-3 py-1 text-[11px] font-semibold tracking-[0.14em] text-mute uppercase">Every switch is logged with who or what made it</span>
          </div>
          {events.length ? (
            <table className="w-full min-w-[620px] border-collapse text-left">
              <thead>
                <tr className="border-b border-edge/[0.07] text-[11px] tracking-[0.14em] text-mute uppercase">
                  {["Time", "Type", "Switch", "Reason", "By"].map((h) => <th key={h} className="px-2 py-3 font-semibold">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {events.slice(0, 12).map((e) => (
                  <tr key={e.id} className="border-b border-edge/[0.05] last:border-0">
                    <td className="px-2 py-4 font-mono text-[13px] whitespace-nowrap">{whenShort(dbTime(e.timestamp))}</td>
                    <td className="px-2 py-4">
                      <span className={cx("rounded-full border px-3 py-1 text-[13px] font-semibold", e.trigger === "auto" ? "border-aqua/30 text-aqua" : "border-gold/35 text-gold")}>{e.trigger === "auto" ? "Auto" : "Manual"}</span>
                    </td>
                    <td className="px-2 py-4 font-semibold">
                      <span className="inline-flex flex-wrap items-center gap-1.5">{labelOf(e.from_link_id)}<ArrowRight className="size-3.5 text-mute" />{labelOf(e.to_link_id)}</span>
                    </td>
                    <td className="px-2 py-4 text-[14px] text-fg/80">{e.reason || "—"}</td>
                    <td className="px-2 py-4 text-[14px]">{e.triggered_by === "system" ? "system" : e.triggered_by_name || e.triggered_by}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="py-8 text-center text-mute">No switches yet. The primary link has been fine.</p>}
        </Card>
        <FailoverControl links={ordered} primary={primary} canSwitch={can("network.failover")} role={me.role} pid={pid} onSwitched={() => setTick((t) => t + 1)} />
      </div>
      {can("network.view") && links.some((l) => l.latestReading?.throughputDownMbps != null) && primary && (
        <div className="mt-5"><TrafficChart pid={pid} scope="link" k={primary.id} title={`${primary.label}: traffic`} hoursDefault={6} /></div>
      )}
    </>
  );
}

function FailoverControl({ links, primary, canSwitch, role, pid, onSwitched }: {
  links: IspLink[]; primary: IspLink | undefined; canSwitch: boolean; role: string; pid: string; onSwitched: () => void;
}) {
  const toast = useToast();
  const others = links.filter((l) => !l.is_primary);
  // Suggest the healthiest backup: healthy first, then lowest latency (links not measured yet last).
  const score = (l: IspLink) => (!l.latestReading ? 2 : l.latestReading.status !== "healthy" ? 1 : 0);
  const best = [...others].sort((a, b) => score(a) - score(b) || (a.latestReading?.latencyMs ?? 1e9) - (b.latestReading?.latencyMs ?? 1e9))[0];
  const [target, setTarget] = useState(best?.id ?? "");
  const [showReason, setShowReason] = useState(false);
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const chosen = others.find((l) => l.id === target) ?? best;

  return (
    <Card className="p-6">
      <SectionTitle className="tracking-[0.16em]">Failover control</SectionTitle>
      <p className="text-[15px] leading-relaxed text-fg/85">
        Maiki switches automatically only after <b className="text-fg">3 consecutive bad readings</b>, so a single blip never causes a flap. Managers can also switch by hand.
      </p>
      {!canSwitch && <span className="mt-3 inline-block rounded-full border border-amber/40 px-3 py-1 text-[13px] font-semibold text-amber capitalize">{role}: view only</span>}
      <ul className="mt-4 space-y-1.5 border-t border-edge/[0.07] pt-4 text-[14px] text-mute">
        <li>• If all links are down, Maiki says so plainly</li>
        <li>• Every switch records who or what made it</li>
        <li>• Probes run on-site, not in the cloud</li>
      </ul>
      {canSwitch && chosen && (
        <div className="mt-5">
          {others.length > 1 && (
            <Select aria-label="Switch to" value={target} onChange={(e) => { setTarget(e.target.value); setConfirming(false); }} className="mb-2.5">
              {others.map((l) => <option key={l.id} value={l.id}>{l.label} · {l.latestReading ? `${l.latestReading.latencyMs} ms · ${l.latestReading.status}` : "not measured"}</option>)}
            </Select>
          )}
          {showReason && <Input className="mb-2.5" placeholder="Reason, e.g. planned ISP maintenance" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />}
          {!confirming ? (
            <div className="flex gap-2">
              <Button size="lg" className="flex-1" onClick={() => setConfirming(true)}>Switch to {chosen.label}</Button>
              {!showReason && <Button size="lg" variant="ghost" onClick={() => setShowReason(true)}>Reason…</Button>}
            </div>
          ) : (
            <div className="rounded-xl border border-amber/35 bg-amber/[0.07] p-3.5">
              <p className="flex items-start gap-2 text-[13.5px] text-fg/90">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber" />
                Move the whole property's internet{primary ? ` from ${primary.label}` : ""} to {chosen.label}? Connections may drop for a few seconds.
              </p>
              <div className="mt-3 flex gap-2">
                <AsyncButton
                  onClick={async () => {
                    try {
                      await post(`/v1/properties/${pid}/network/failover`, { toLinkId: chosen.id, reason: reason.trim() || undefined });
                      toast(`Now online via ${chosen.label}`);
                      setConfirming(false); setReason(""); setShowReason(false);
                      onSwitched();
                    } catch (x) { toast(errText(x), true); }
                  }}
                >
                  Yes, switch
                </AsyncButton>
                <Button variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
