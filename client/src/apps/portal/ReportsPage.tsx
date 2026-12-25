// Reports: how the property is doing over a date range. KPI tiles, tickets raised vs fixed per day (line chart),
// time to fix by kind of problem and guest ratings (ranked bars), repeat rooms and technicians (tables).
// Every chart has a table view and a CSV download; "Print / Save as PDF" uses the print stylesheet (index.css).
// Charts follow the data-viz rules: thin marks, one axis, legend + selective direct labels, hover and keyboard
// tooltips that never gate a value, text in text colours, series colours validated per surface (.viz in index.css).
import { useState } from "react";
import { Printer } from "lucide-react";
import { get } from "../../api/client";
import type { Category, EnergyReport } from "../../api/types";
import { EnergyReportSection } from "./ReportEnergy";
import {AccommodationReport,type AccommodationData} from "./AccommodationReport";
import { Button, LoadError, Loading, PageHeader, Select } from "../../components/ui";
import { BarList, ChartCard, LineChart, Nothing, SimpleTable, Stat, download } from "../../components/charts";
import { useAsync } from "../../hooks";
import { cx } from "../../lib/format";
import { CAT } from "../../lib/labels";
import { usePortal } from "./context";

// ------------------------------------------------------------------ data
interface Totals { raised: number; resolved: number; onTimePct: number | null; medianFixMinutes: number | null; openNow: number; fromGuests: number }
interface Report {
  accommodation?:AccommodationData|null;
  period: { from: string; to: string; days: number };
  property: { id: string; name: string };
  totals: Totals;
  daily: { date: string; raised: number; resolved: number }[];
  byCategory: { category: Category; resolved: number; medianFixMinutes: number | null }[];
  repeatRooms: { roomNumber: string; tickets: number; categories: Category[] }[];
  technicians: { name: string; role: string | null; jobs: number; medianFixMinutes: number | null }[];
  guestRating: { count: number; average: number | null; distribution: { stars: number; count: number }[] };
  wifi: { uptimePct: number | null; links: { provider: string; label: string; readings: number; uptimePct: number | null }[] };
  energy?: EnergyReport | null;
}
interface CompareRow extends Totals { propertyId: string; name: string; averageRating: number | null; ratings: number; wifiUptimePct: number | null;
  readiness:{units:number;occupied:number;blocked:number;unassigned:number;urgent:number};
  energy?: { solarKwh: number; loadKwh: number; renewablePct: number; savingsKes: number; co2KgAvoided: number; outageMinutes: number } | null }
interface Compare { period: Report["period"]; compare: CompareRow[] }

const DAY = 86400000;
const nairobiToday = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const minusDays = (ymd: string, n: number) => new Date(Date.parse(ymd + "T00:00:00Z") - n * DAY).toISOString().slice(0, 10);
const PRESETS: [number, string][] = [[7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 90 days"],[365,"Last year"]];

export function fixTime(min: number | null): string {
  if (min === null) return "–";
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) { const h = Math.floor(min / 60), m = min % 60; return m ? `${h} h ${m} min` : `${h} h`; }
  const d = Math.floor(min / 1440), h = Math.round((min % 1440) / 60); return h ? `${d} d ${h} h` : `${d} d`;
}
const pctText = (v: number | null) => (v === null ? "–" : `${v}%`);
const shortDate = (ymd: string) => new Date(ymd + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

// ------------------------------------------------------------------ page
export function ReportsPage() {
  const { pid, me, propertyName } = usePortal();
  const isSuper = !!me.superAdmin;
  const [days, setDays] = useState<number | "custom">(30);
  const [to, setTo] = useState(nairobiToday());
  const [from, setFrom] = useState(minusDays(nairobiToday(), 29));
  const [which, setWhich] = useState<"this" | "all">("this");
  const range = days === "custom" ? { from, to } : { from: minusDays(nairobiToday(), days - 1), to: nairobiToday() };
  const target = which === "all" ? "all" : pid;
  const r = useAsync(() => get<Report | Compare>(`/v1/reports?propertyId=${encodeURIComponent(target)}&from=${range.from}&to=${range.to}`), [target, range.from, range.to]);
  const data = r.data;
  const title = which === "all" ? "All properties" : propertyName || "This property";

  return (
    <div className="reports">
      <PageHeader eyebrow="Insight" title="Reports" sub={`${title} · ${shortDate(range.from)} – ${shortDate(range.to)}`}
        actions={<Button size="sm" variant="ghost" className="no-print report-print" onClick={() => window.print()}><Printer className="size-4" />Print / Save as PDF</Button>} />

      {/* filters: one row, above everything they scope */}
      <div className="no-print mb-5 flex flex-wrap items-end gap-2">
        <div className="inline-flex flex-wrap rounded-2xl border border-edge/10 bg-abyss/40 p-1" role="group" aria-label="Date range">
          {PRESETS.map(([n, label]) => (
            <button key={n} type="button" aria-pressed={days === n} data-days={n} onClick={() => setDays(n)}
              className={cx("cursor-pointer rounded-full px-3 py-1.5 text-[13px]", days === n ? "bg-gold font-semibold text-ink" : "text-fg hover:bg-edge/[0.06]")}>{label}</button>
          ))}
          <button type="button" aria-pressed={days === "custom"} onClick={() => { setFrom(range.from); setTo(range.to); setDays("custom"); }}
            className={cx("cursor-pointer rounded-full px-3 py-1.5 text-[13px]", days === "custom" ? "bg-gold font-semibold text-ink" : "text-fg hover:bg-edge/[0.06]")}>Custom</button>
        </div>
        {days === "custom" && (
          <span className="flex items-center gap-1.5 text-sm">
            <input type="date" aria-label="From" className="rounded-lg border border-edge/10 bg-abyss/40 px-2 py-1.5" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
            <span className="text-mute">to</span>
            <input type="date" aria-label="To" className="rounded-lg border border-edge/10 bg-abyss/40 px-2 py-1.5" value={to} min={from} max={nairobiToday()} onChange={(e) => e.target.value && setTo(e.target.value)} />
          </span>
        )}
        {isSuper && (
          <Select aria-label="Which property" className="w-56" value={which} onChange={(e) => setWhich(e.target.value as "this" | "all")}>
            <option value="this">{propertyName || "This property"}</option>
            <option value="all">All properties, side by side</option>
          </Select>
        )}
      </div>

      {!data && (r.error != null ? <LoadError error={r.error} /> : <Loading />)}
      {data && r.error != null && <LoadError error={r.error} />}
      {data && (
        <div className={cx("transition-opacity", r.loading && "opacity-60")}>
          {"compare" in data ? <CompareView d={data} /> : <PropertyView d={data} />}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ one property
function PropertyView({ d }: { d: Report }) {
  const t = d.totals;
  const file = (what: string) => `maiki-${what}-${d.property.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${d.period.from}-to-${d.period.to}.csv`;
  return (
    <div className="space-y-5">
      {d.accommodation && <AccommodationReport data={d.accommodation} property={d.property.name}/>}
      <div className="kpis grid grid-cols-2 gap-2 sm:gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Tickets raised" value={String(t.raised)} note={t.fromGuests ? `${t.fromGuests} from guests` : undefined} />
        <Stat label="Fixed" value={String(t.resolved)} note={`${t.openNow} open now`} />
        <Stat label="Fixed on time" value={pctText(t.onTimePct)} note="within the fix deadline" />
        <Stat label="Typical time to fix" value={fixTime(t.medianFixMinutes)} note="median, raised to fixed" />
        <Stat label="Guest rating" value={d.guestRating.average === null ? "–" : `${d.guestRating.average} / 5`} note={`${d.guestRating.count} rating${d.guestRating.count === 1 ? "" : "s"}`} />
        <Stat label="Internet uptime" value={pctText(d.wifi.uptimePct)} note={d.wifi.links.length ? `${d.wifi.links.length} link${d.wifi.links.length === 1 ? "" : "s"}` : "no links"} />
      </div>

      <ChartCard title="Tickets raised and fixed, per day" className="chart-daily"
        csv={() => download(file("tickets-per-day"), [["Date", "Raised", "Fixed"], ...d.daily.map((x) => [x.date, x.raised, x.resolved])])}
        table={<SimpleTable head={["Date", "Raised", "Fixed"]} rows={d.daily.map((x) => [shortDate(x.date), x.raised, x.resolved])} />}>
        <LineChart data={d.daily as unknown as Record<string, unknown>[]} series={SERIES} xLabel={(r) => shortDate(String(r.date))}
          ariaLabel={`Tickets raised and fixed per day, ${d.daily.length} days. Total raised ${d.daily.reduce((n, x) => n + x.raised, 0)}, fixed ${d.daily.reduce((n, x) => n + x.resolved, 0)}.`} />
      </ChartCard>

      <div className="grid gap-5 lg:grid-cols-2">
        <ChartCard title="Typical time to fix, by kind of problem" sub="Median, slowest first" className="chart-fix"
          csv={() => download(file("time-to-fix"), [["Kind of problem", "Fixed", "Median minutes to fix"], ...d.byCategory.map((x) => [CAT[x.category], x.resolved, x.medianFixMinutes])])}
          table={<SimpleTable head={["Kind of problem", "Fixed", "Typical time"]} rows={d.byCategory.map((x) => [CAT[x.category], x.resolved, fixTime(x.medianFixMinutes)])} />}>
          {d.byCategory.length ? (
            <BarList rows={d.byCategory.map((x) => ({ key: x.category, label: CAT[x.category], value: x.medianFixMinutes ?? 0, text: fixTime(x.medianFixMinutes), tip: `${x.resolved} fixed` }))} />
          ) : <Nothing>Nothing was fixed in this period.</Nothing>}
        </ChartCard>
        <ChartCard title="Guest ratings of fixes" sub={d.guestRating.count ? `${d.guestRating.count} rating${d.guestRating.count === 1 ? "" : "s"}, average ${d.guestRating.average} / 5` : undefined} className="chart-rating"
          csv={() => download(file("guest-ratings"), [["Stars", "Ratings"], ...d.guestRating.distribution.map((x) => [x.stars, x.count])])}
          table={<SimpleTable head={["Stars", "Ratings"]} rows={[...d.guestRating.distribution].reverse().map((x) => [`${x.stars} star${x.stars === 1 ? "" : "s"}`, x.count])} />}>
          {d.guestRating.count ? (
            <BarList keepOrder rows={[...d.guestRating.distribution].reverse().map((x) => ({ key: String(x.stars), label: `${x.stars} star${x.stars === 1 ? "" : "s"}`, value: x.count, text: String(x.count), tip: `${Math.round((x.count / d.guestRating.count) * 100)}% of ratings` }))} />
          ) : <Nothing>No guest has rated a fix in this period.</Nothing>}
        </ChartCard>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <ChartCard title="Rooms with repeat problems" sub="Two or more tickets in the period" className="table-repeat"
          csv={() => download(file("repeat-rooms"), [["Room", "Tickets", "Kinds of problem"], ...d.repeatRooms.map((x) => [x.roomNumber, x.tickets, x.categories.map((c) => CAT[c]).join("; ")])])}>
          {d.repeatRooms.length ? <SimpleTable head={["Room", "Tickets", "Kinds of problem"]} rows={d.repeatRooms.map((x) => [`Room ${x.roomNumber}`, x.tickets, x.categories.map((c) => CAT[c]).join(", ")])} />
            : <Nothing>No room had more than one problem.</Nothing>}
        </ChartCard>
        <ChartCard title="Who fixed what" sub="Tickets fixed and typical time, per person" className="table-techs"
          csv={() => download(file("technicians"), [["Name", "Fixed", "Median minutes to fix"], ...d.technicians.map((x) => [x.name, x.jobs, x.medianFixMinutes])])}>
          {d.technicians.length ? <SimpleTable head={["Name", "Fixed", "Typical time"]} rows={d.technicians.map((x) => [x.name, x.jobs, fixTime(x.medianFixMinutes)])} />
            : <Nothing>Nothing was fixed in this period.</Nothing>}
        </ChartCard>
      </div>

      {d.wifi.links.length > 0 && (
        <ChartCard title="Internet uptime by link" sub="Share of checks that found the link up" className="table-wifi"
          csv={() => download(file("internet-uptime"), [["Link", "Provider", "Checks", "Uptime %"], ...d.wifi.links.map((x) => [x.label, x.provider, x.readings, x.uptimePct])])}>
          <SimpleTable head={["Link", "Checks", "Uptime"]} rows={d.wifi.links.map((x) => [x.label, x.readings, pctText(x.uptimePct)])} />
        </ChartCard>
      )}
      {d.energy && <EnergyReportSection e={d.energy} file={file} />}
    </div>
  );
}

// ------------------------------------------------------------------ all properties
function CompareView({ d }: { d: Compare }) {
  const head = ["Property", "Raised", "Fixed", "Open now", "On time", "Typical time to fix", "Guest rating", "Internet uptime", "Solar", "Green power", "Saved"];
  const en = (x: CompareRow) => x.energy ? [`${Math.round(x.energy.solarKwh).toLocaleString("en-GB")} kWh`, `${x.energy.renewablePct}%`, `KES ${Math.round(x.energy.savingsKes).toLocaleString("en-GB")}`] : ["–", "–", "–"];
  return (
    <>
    <ChartCard title="Rooms and beds now" sub="Each shared bed counts as one unit. Urgent units have an overdue arrival or one due within two hours and are still occupied, being cleaned or under maintenance.">
      <SimpleTable head={["Property","Units","Occupied","Maintenance","Unassigned cleans","Urgent units"]} rows={[...d.compare].sort((a,b)=>b.readiness.urgent-a.readiness.urgent).map(({name,readiness:r})=>[name,r.units,r.occupied,r.blocked,r.unassigned,r.urgent])}/>
    </ChartCard>
    <ChartCard title="Properties side by side" className="table-compare"
      csv={() => download(`maiki-properties-${d.period.from}-to-${d.period.to}.csv`, [
        ["Property", "Raised", "Fixed", "Open now", "On time %", "Median minutes to fix", "Average rating", "Ratings", "Uptime %", "Solar kWh", "Used kWh", "Green %", "Saved KES", "CO2 avoided kg", "Mains off min"],
        ...d.compare.map((x) => [x.name, x.raised, x.resolved, x.openNow, x.onTimePct, x.medianFixMinutes, x.averageRating, x.ratings, x.wifiUptimePct,
          x.energy?.solarKwh ?? null, x.energy?.loadKwh ?? null, x.energy?.renewablePct ?? null, x.energy?.savingsKes ?? null, x.energy?.co2KgAvoided ?? null, x.energy?.outageMinutes ?? null]),
      ])}>
      <SimpleTable head={head} rows={d.compare.map((x) => [x.name, x.raised, x.resolved, x.openNow, pctText(x.onTimePct), fixTime(x.medianFixMinutes), x.averageRating === null ? "–" : `${x.averageRating} / 5`, pctText(x.wifiUptimePct), ...en(x)])} />
    </ChartCard>
    </>
  );
}

const SERIES = [
  { key: "raised", name: "Raised", color: "var(--viz-1)" },
  { key: "resolved", name: "Fixed", color: "var(--viz-2)" },
];
