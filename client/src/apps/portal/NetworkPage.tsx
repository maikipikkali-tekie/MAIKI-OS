// Maiki Connect: the property's internet links, measured on-site, with failover history and control.
import { useEffect, useState } from "react";
import { ArrowDownUp, ArrowRight, ShieldAlert } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { FailoverEvent, IspLink, LinkHealth, LinkReadingRow } from "../../api/types";
import { Sparkline } from "../../components/Sparkline";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Empty, Input, LoadError, PageHeader, SectionTitle, Select, StatusPill } from "../../components/ui";
import { useAsync } from "../../hooks";
import { cx, dbTime, whenShort } from "../../lib/format";
import { usePortal } from "./context";

// Each link gets its own colour, in order: aqua, green, gold (as in the concept).
const LINK_COLORS = [
  { hex: "var(--color-aqua)", text: "text-aqua" },
  { hex: "var(--color-green)", text: "text-green" },
  { hex: "var(--color-gold)", text: "text-gold" },
];
const HEALTH_TONE: Record<LinkHealth, "green" | "amber" | "red"> = { healthy: "green", degraded: "amber", down: "red" };

interface NetData {
  links: IspLink[];
  readings: Record<string, LinkReadingRow[]>;
  events: FailoverEvent[];
  at: number;
}

export function NetworkPage() {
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

  // Refresh every 30 s; re-render every 5 s so "updated … ago" stays true.
  const [, setNow] = useState(0);
  useEffect(() => {
    const a = window.setInterval(() => setTick((t) => t + 1), 30000);
    const b = window.setInterval(() => setNow((n) => n + 1), 5000);
    return () => { window.clearInterval(a); window.clearInterval(b); };
  }, []);

  if (!data.data) {
    return (
      <>
        <PageHeader eyebrow="Network" title="Maiki Connect" sub="Measuring the internet links…" />
        {data.error != null ? <LoadError error={data.error} /> : <div className="grid gap-5 lg:grid-cols-3">{[0, 1, 2].map((i) => <Card key={i} className="h-72 animate-pulse"><span /></Card>)}</div>}
      </>
    );
  }

  const { links, readings, events } = data.data;
  if (!links.length) {
    return (
      <>
        <PageHeader eyebrow="Network" title="Maiki Connect" sub="Internet links monitored from inside the property" />
        <Empty icon={<ArrowDownUp className="size-6 text-aqua" />}>
          No internet links are monitored here yet. Maiki adds them when the Connect box is installed at the property; until then this page stays empty.
        </Empty>
      </>
    );
  }
  // Primary first, then the others in their stored order: backup, standby.
  const ordered = [...links].sort((a, b) => Number(!!b.is_primary) - Number(!!a.is_primary));
  const primary = ordered.find((l) => l.is_primary);
  const roleOf = (l: IspLink) => (l.is_primary ? "Primary" : ordered.filter((x) => !x.is_primary).indexOf(l) === 0 ? "Backup" : "Standby");
  const colourOf = (l: IspLink) => LINK_COLORS[ordered.indexOf(l) % LINK_COLORS.length];
  const labelOf = (id: string | null) => links.find((l) => l.id === id)?.label ?? "—";
  const allDown = links.length > 0 && links.every((l) => l.latestReading.status === "down");
  const secondsAgo = Math.max(0, Math.round((Date.now() - data.data.at) / 1000));

  const headerPill = allDown ? <StatusPill tone="red" pulse>No internet: every link is down</StatusPill>
    : primary ? <StatusPill tone={HEALTH_TONE[primary.latestReading.status]} pulse={primary.latestReading.status === "healthy"}>
        {primary.latestReading.status === "healthy" ? "Online" : "Slow"} via {primary.label}
      </StatusPill>
    : <StatusPill tone="amber">No primary link set</StatusPill>;

  return (
    <>
      <PageHeader
        eyebrow="Network"
        title="Maiki Connect"
        sub={<>{links.length} internet link{links.length === 1 ? "" : "s"} monitored from inside the property · works without the cloud</>}
        actions={<div className="flex flex-col items-end gap-1.5">{headerPill}<span className="text-xs text-mute">Updated {secondsAgo < 5 ? "just now" : `${secondsAgo} s ago`}{data.loading ? " · refreshing…" : ""}</span></div>}
      />

      <div className="mb-5 grid gap-5 lg:grid-cols-3">
        {ordered.map((l) => {
          const c = colourOf(l);
          const r = l.latestReading;
          const role = roleOf(l);
          const series = [...(readings[l.id] || []).map((x) => x.latency_ms), r.latencyMs];
          return (
            <Card key={l.id} className="link-card group p-6 transition duration-300 hover:-translate-y-0.5">
              <div className="flex items-start justify-between gap-3">
                <SectionTitle className="mt-1.5 mb-0 tracking-[0.16em]">{l.label}</SectionTitle>
                <StatusPill tone={HEALTH_TONE[r.status]} caps>{r.status}</StatusPill>
              </div>
              <div className="mt-4 flex items-start justify-between gap-3">
                <div className={cx("text-5xl leading-none font-semibold tracking-tight tabular-nums", c.text)}>{r.latencyMs}<span className="ml-1 text-3xl">ms</span></div>
                <span className={cx("rounded-full border px-3 py-1 text-[13px] font-semibold", role === "Primary" ? "border-gold/40 text-gold" : "border-edge/12 text-fg/90")}>{role}</span>
              </div>
              <Sparkline values={series} color={c.hex} height={130} className="mt-5" label={`${l.label} latency, last ${series.length} readings`} />
              <div className="mt-3 flex items-center justify-between text-[13px] text-mute">
                <span>Loss {r.packetLossPct}%</span>
                <span className="inline-flex items-center gap-1.5 font-mono"><ArrowDownUp className="size-3.5" />{r.throughputDownMbps ?? "—"} / {r.throughputUpMbps ?? "—"} Mbps</span>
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
    </>
  );
}

function FailoverControl({ links, primary, canSwitch, role, pid, onSwitched }: {
  links: IspLink[]; primary: IspLink | undefined; canSwitch: boolean; role: string; pid: string; onSwitched: () => void;
}) {
  const toast = useToast();
  const others = links.filter((l) => !l.is_primary);
  // Suggest the healthiest backup: healthy first, then lowest latency.
  const best = [...others].sort((a, b) => Number(a.latestReading.status !== "healthy") - Number(b.latestReading.status !== "healthy") || a.latestReading.latencyMs - b.latestReading.latencyMs)[0];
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
              {others.map((l) => <option key={l.id} value={l.id}>{l.label} · {l.latestReading.latencyMs} ms · {l.latestReading.status}</option>)}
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
