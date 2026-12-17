// Reports › Energy: everything the property's power system did in the period. Totals, where the power came from each day,
// green and money, what happened (power cuts, generator runs, load shedding, alerts, who switched what), equipment and its
// health, and the loads. Prints as its own section of the report ("Print / Save as PDF").
import type { ReactNode } from "react";
import { AlertTriangle, Factory, Leaf, PlugZap, Power, Sun, UtilityPole } from "lucide-react";
import type { EnergyReport } from "../../api/types";
import { ChartCard, SimpleTable, Stat, StackedBars, download } from "../../components/charts";
import { Card } from "../../components/ui";
import { ASSET, EVENT_ICON, Green, LOAD_KIND, PRIORITY, co2, dateYear, dayShort, kes, kw, kwh, mins, nf, when } from "./EnergyPage";

const KIND_NAME: Record<string, string> = {
  grid_lost: "Power cuts", grid_back: "Mains back", gen_started: "Generator starts", gen_stopped: "Generator stops", shed: "Loads switched off to save the battery",
  restored: "Loads back on", battery_low: "Battery low alerts", blackout: "Not enough power", inverter_hot: "Inverter hot", switched: "Loads switched by staff",
  saver: "Room energy saver changes", panels_cleaned: "Panels cleaned", equipment: "Equipment changes",
};
const STATUS = { ok: "Working", warning: "Warning", fault: "Fault", offline: "Offline" } as const;

export function EnergyReportSection({ e, file }: { e: EnergyReport; file: (what: string) => string }) {
  const t = e.total, c = e.events.counts;
  const series = [
    { key: "solar", name: "Solar", color: "var(--e-solar)" }, { key: "battery", name: "Battery", color: "var(--e-batt)" },
    { key: "generator", name: "Generator", color: "var(--e-gen)" }, { key: "grid", name: "Mains", color: "var(--e-mains)" },
  ];
  const rows = e.days.map((x) => ({ day: x.day, ...x.mix }));
  const happened: [ReactNode, string, string][] = [
    [<UtilityPole className="size-4 text-amber" />, "Power cuts", `${e.events.outageCount}${t.outageMinutes ? ` · ${mins(t.outageMinutes)} in all` : ""}`],
    [<Factory className="size-4 text-amber" />, "Generator", c.gen_started ? `started ${c.gen_started}× · ran ${mins(t.genMinutes)} · ${nf(t.genLitres)} L` : "did not run"],
    [<PlugZap className="size-4 text-amber" />, "Automatic load saving", c.shed ? `${c.shed}×, loads came back ${c.restored || 0}×` : "not needed"],
    [<AlertTriangle className="size-4 text-red-soft" />, "Battery low / not enough power", `${c.battery_low || 0} / ${c.blackout || 0}${t.unservedKwh > 0.5 ? ` · ${kwh(t.unservedKwh)} not supplied` : ""}`],
    [<Power className="size-4 text-mute" />, "Switched by staff", `${c.switched || 0} load${c.switched === 1 ? "" : "s"} · ${c.saver || 0} saver change${c.saver === 1 ? "" : "s"}`],
    [<Sun className="size-4 text-green" />, "Best solar day", e.bestSolarDay ? `${dayShort(e.bestSolarDay.day)} · ${kwh(e.bestSolarDay.solarKwh)}` : "–"],
  ];
  return (
    <section className="report-energy print-break space-y-5 pt-4" aria-labelledby="rep-energy">
      <div className="flex items-center gap-2"><Leaf className="size-5 text-green" /><h2 id="rep-energy" className="text-lg font-semibold">Energy</h2>
        <span className="text-sm text-mute">· {nf(e.system.solarKwp)} kWp solar · {nf(e.system.batteryKwh)} kWh battery · {nf(e.system.generatorKva)} kVA generator</span></div>

      <div className="energy-rep-kpis grid grid-cols-2 gap-2 sm:gap-3 md:grid-cols-4">
        <Stat label="Solar made" value={kwh(t.solarKwh)} note={t.expectedSolarKwh > 1 ? `${Math.round((t.solarKwh / t.expectedSolarKwh) * 100)}% of what clean panels would make` : undefined} />
        <Stat label="Used" value={kwh(t.loadKwh)} note={`peak ${kw(t.peakKw)}`} />
        <Stat label="Green power" value={`${t.renewablePct}%`} note={`${t.selfSufficiencyPct}% from our own solar`} />
        <Stat label="Saved" value={kes(t.savingsKes)} note={`spent ${kes(t.costKes)}`} />
        <Stat label="Mains bought" value={kwh(t.gridInKwh)} note={t.gridOutKwh ? `${kwh(t.gridOutKwh)} sold` : undefined} />
        <Stat label="Power cuts" value={String(e.events.outageCount)} note={t.outageMinutes ? `${mins(t.outageMinutes)} in all` : "none"} />
        <Stat label="Diesel" value={t.genLitres ? `${nf(t.genLitres)} L` : "None"} note={t.genLitres ? kes(t.dieselKes) : undefined} />
        <Stat label="CO₂ avoided" value={co2(t.co2KgAvoided)} note={`≈ ${nf(t.treesYear)} trees for a year`} />
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <ChartCard title="Where the power came from, each day" sub="kWh delivered to the property" className="rep-chart-mix"
          csv={() => download(file("energy-per-day"), [["Date", "Solar kWh", "Battery kWh", "Generator kWh", "Mains kWh", "Used kWh", "Solar made kWh", "Green %", "Own solar %", "Cost KES", "Saved KES", "CO2 avoided kg", "Mains off min", "Generator min", "Diesel L"],
            ...e.days.map((x) => [x.day ?? "", x.mix.solar, x.mix.battery, x.mix.generator, x.mix.grid, x.loadKwh, x.solarKwh, x.renewablePct, x.selfSufficiencyPct, x.costKes, x.savingsKes, x.co2KgAvoided, x.outageMinutes, x.genMinutes, x.genLitres])])}
          table={<SimpleTable head={["Date", "Solar", "Battery", "Generator", "Mains", "Green", "Saved", "Mains off"]} rows={[...e.days].reverse().map((x) => [dayShort(x.day!), kwh(x.mix.solar), kwh(x.mix.battery), kwh(x.mix.generator), kwh(x.mix.grid), `${x.renewablePct}%`, kes(x.savingsKes), x.outageMinutes ? mins(x.outageMinutes) : "–"])} />}>
          {e.days.length ? <StackedBars data={rows as unknown as Record<string, unknown>[]} series={series} xLabel={(x) => dayShort(String(x.day))} fmt={(v) => nf(v)} unit=" kWh"
            ariaLabel={`Energy delivered per day for ${e.days.length} days, by source: solar ${kwh(t.mix.solar)}, battery ${kwh(t.mix.battery)}, generator ${kwh(t.mix.generator)}, mains ${kwh(t.mix.grid)}.`} />
            : <p className="py-6 text-center text-sm text-mute">No energy recorded in this period.</p>}
        </ChartCard>
        <Green t={t} n={e.days.length} />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="rep-happened p-4 sm:p-5">
          <h3 className="mb-3 text-base font-semibold">What happened</h3>
          <ul className="divide-y divide-edge/[0.06]">
            {happened.map(([icon, label, value]) => (
              <li key={label} className="flex items-start gap-3 py-2 text-sm"><span className="mt-0.5">{icon}</span><span className="flex-1 text-mute">{label}</span><b className="text-right tabular-nums">{value}</b></li>
            ))}
          </ul>
          {Object.keys(c).length > 0 && <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
            {Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, v]) => <span key={k} className="rounded-full border border-edge/10 px-2 py-0.5">{KIND_NAME[k] || k}: <b>{v}</b></span>)}
          </div>}
        </Card>
        <ChartCard title="Longest power cuts" sub={e.events.outageCount ? `${e.events.outageCount} in the period` : undefined} className="rep-outages">
          {e.events.outages.length ? <SimpleTable head={["Started", "Ended", "Lasted"]} rows={e.events.outages.map((o) => [when(o.from), o.to ? when(o.to) : "still off", mins(o.minutes)])} />
            : <p className="py-6 text-center text-sm text-mute">No power cuts recorded.</p>}
        </ChartCard>
      </div>

      <ChartCard title="Power log" sub={`Everything the system and staff did${e.events.more ? ` (latest 120 of ${120 + e.events.more})` : ""}`} className="rep-log"
        csv={() => download(file("energy-log"), [["Time", "Kind", "What happened", "By"], ...e.events.list.map((x) => [x.at, x.kind, x.detail, x.by || "system"])])}>
        {e.events.list.length ? <SimpleTable head={["When", "What happened", "By"]} rows={e.events.list.map((x) => [
          <span className="inline-flex items-center gap-2 whitespace-nowrap">{EVENT_ICON[x.kind]}{when(x.at)}</span>, <span className="block text-left">{x.detail}</span>, x.by || "System"])} />
          : <p className="py-6 text-center text-sm text-mute">Nothing happened in this period.</p>}
      </ChartCard>

      <div className="grid gap-5 lg:grid-cols-2">
        <ChartCard title="Equipment" className="rep-equipment"
          csv={() => download(file("energy-equipment"), [["Name", "Kind", "Make", "Model", "Size", "Unit", "Quantity", "Status", "Installed", "Warranty until"], ...e.assets.map((a) => [a.name, a.kind, a.make, a.model, a.total, a.unit, a.quantity, a.status, a.installedOn || "", a.warrantyUntil || ""])])}>
          <SimpleTable head={["Equipment", "Make / model", "Size", "Status", "Warranty"]} rows={e.assets.map((a) => [
            <span><b>{a.name}</b><span className="block text-xs text-mute">{ASSET[a.kind][0]}</span></span>, [a.make, a.model].filter(Boolean).join(" ") || "–",
            a.unit ? `${nf(a.total, a.total < 10 ? 1 : 0)} ${a.unit}` : `${a.quantity}`, STATUS[a.status], a.warrantyUntil ? dateYear(a.warrantyUntil) : "–"])} />
          <p className="mt-3 text-xs text-mute">
            {e.health.battery && <>Battery health {e.health.battery.sohPct}%, {nf(e.health.battery.cycles)} cycles. </>}
            {e.health.generator && <>Generator ran {nf(e.health.generator.runHoursYear, 1)} h in the last year. </>}
            {e.health.inverter?.tempC != null && <>Inverter at {nf(e.health.inverter.tempC)} °C now.</>}
          </p>
        </ChartCard>
        <ChartCard title="Loads" sub="What the property runs, and what happens in a power cut" className="rep-loads">
          <SimpleTable head={["Load", "Rated", "In a power cut", "Switch", "Now"]} rows={e.loads.map((l) => [
            <span><b>{l.name}</b><span className="block text-xs text-mute">{LOAD_KIND[l.kind]}</span></span>, kw(l.ratedKw), PRIORITY[l.priority][0], l.smart ? "Smart" : "Manual",
            l.shed ? "Saving" : l.on ? kw(l.kwNow) : "Off"])} />
        </ChartCard>
      </div>
      <p className="text-xs text-mute">Energy readings are simulated from this property's equipment, loads and rooms until the inverters and meters are connected. Prices: mains KES {e.settings.tariff_kes_kwh}/kWh, diesel KES {e.settings.diesel_kes_litre}/L; mains CO₂ {e.settings.grid_co2_kg_kwh} kg/kWh, {e.settings.grid_renewable_pct}% renewable.</p>
    </section>
  );
}
