// The accommodation and turnover report card: occupancy, nights sold, revenue per room and how long rooms take
// to turn around, for the period picked in Reports.
import { useState } from "react";
import { ChartCard, SimpleTable, Stat, download } from "../../components/charts";
import { Button } from "../../components/ui";

type Daily = {
  date: string;
  rooms: number | null;
  occupied: number | null;
  beds: number | null;
  usedBeds: number | null;
  blocked: number | null;
  arrivals: number;
  departures: number;
  charges?: number;
};
export type AccommodationData = {
  daily: Daily[];
  covered: number;
  roomPct: number | null;
  bedPct: number | null;
  avgNights: number | null;
  minutes: number | null;
  turns: number;
  arrivals: number;
  departures: number;
  workers: { name: string; cleans: number; services: number }[];
  terms: { name: string; arrivals: number; departures: number }[];
  money: null | {
    charges: number;
    perBed: number | null;
    perWhole: number | null;
    capacity: number | null;
    outstanding: number;
    repairs: { number: string; jobs: number; amount: number }[];
  };
};
type Cell = string | number | null;
const kes = (v: number | null) => (v === null ? "—" : "KES " + Number(v).toLocaleString("en-KE", { maximumFractionDigits: 2 }));
const pct = (v: number | null) => (v === null ? "—" : v + "%");
const percent = (a: number, b: number) => (b ? Math.round((a / b) * 10000) / 100 : null);
function key(date: string, group: string) {
  if (group === "Weekly") {
    const d = new Date(date);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }
  return date.slice(0, group === "Monthly" ? 7 : group === "Annual" ? 4 : 10);
}

// SpreadsheetML uses explicit string cells, including for labels beginning with '='.
function workbook(name: string, property: string, sheets: Record<string, Cell[][]>) {
  const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?>' +
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' +
    '<Styles><Style ss:ID="Header"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#124C55" ss:Pattern="Solid"/></Style></Styles>' +
    Object.entries(sheets)
      .map(
        ([sheet, rows]) =>
          '<Worksheet ss:Name="' +
          escape(sheet) +
          '"><Table><Column ss:Width="125" ss:Span="12"/>' +
          [["Maiki OS", property], ...rows]
            .map(
              (r, i) =>
                "<Row>" +
                r
                  .map((c) =>
                    c === null
                      ? "<Cell/>"
                      : "<Cell" +
                        (i < 2 ? ' ss:StyleID="Header"' : "") +
                        '><Data ss:Type="' +
                        (typeof c === "number" ? "Number" : "String") +
                        '">' +
                        escape(String(c)) +
                        "</Data></Cell>",
                  )
                  .join("") +
                "</Row>",
            )
            .join("") +
          "</Table></Worksheet>",
      )
      .join("") +
    "</Workbook>";
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([xml], { type: "application/xml" }));
  link.download = name + ".xml";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}

export function AccommodationReport({ data: d, property }: { data: AccommodationData; property: string }) {
  const [group, setGroup] = useState("Daily");
  const m = d.money;
  const groups = new Map<string, Daily[]>();
  for (const day of d.daily) {
    const k = key(day.date, group);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(day);
  }
  const head = [
    group === "Weekly" ? "Week of" : "Period",
    "Days tracked",
    "Room %",
    "Bed %",
    "Blocked units × days",
    "Arrivals",
    "Departures",
    ...(m ? ["Billed KES"] : []),
  ];
  const rows: Cell[][] = [...groups].map(([date, days]) => {
    const sum = (k: keyof Daily) => days.reduce((n, r) => n + Number(r[k] ?? 0), 0);
    const tracked = days.filter((r) => r.rooms !== null).length;
    return [
      date,
      tracked,
      percent(sum("occupied"), sum("rooms")),
      percent(sum("usedBeds"), sum("beds")),
      tracked ? sum("blocked") : null,
      sum("arrivals"),
      sum("departures"),
      ...(m ? [Math.round(sum("charges") * 100) / 100] : []),
    ];
  });
  const teams: Cell[][] = d.workers.map((w) => [w.name, w.cleans, w.services]);
  const terms: Cell[][] = d.terms.map((t) => [t.name, t.arrivals, t.departures]);
  const costs: Cell[][] = m?.repairs.map((r) => [r.number, Number(r.jobs), Number(r.amount)]) ?? [];
  const range = d.daily[0].date + " to " + d.daily[d.daily.length - 1].date;
  const sheets: Record<string, Cell[][]> = {
    Summary: [
      ["Metric", "Value"],
      ["Dates EAT", range],
      ["Tracked days", d.covered],
      ["Physical room %", d.roomPct],
      ["Individual bed %", d.bedPct],
      ["Average completed stay (nights)", d.avgNights],
      ["Turnover minutes", d.minutes],
    ],
    Occupancy: [head, ...rows],
    Housekeeping: [["Employee", "Cleans submitted or completed", "Daily services"], ...teams],
    Semesters: [["Latest linked semester", "Arrivals", "Departures"], ...terms],
  };
  if (m) {
    sheets.Summary.push(
      ["Accommodation billed KES", m.charges],
      ["Per whole-room night KES", m.perWhole],
      ["Per bed night KES", m.perBed],
      ["Outstanding now KES", m.outstanding],
      ["Blocked capacity estimate KES", m.capacity],
    );
    sheets.Maintenance = [["Unit", "Costed jobs", "Recorded KES"], ...costs];
  }
  return (
    <ChartCard
      title="Accommodation and turnover"
      sub={"Maiki OS · " + property + " · " + range}
      csv={() => download("maiki-occupancy-" + range + ".csv", [head, ...rows])}
      actions={
        <Button size="sm" variant="ghost" className="no-print" onClick={() => workbook("maiki-accommodation-" + range, property, sheets)}>
          Excel XML
        </Button>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Physical occupancy" value={pct(d.roomPct)} note="Any bed occupied counts the room" />
          <Stat label="Bed occupancy" value={pct(d.bedPct)} note="Individually bookable beds" />
          <Stat label="Average stay" value={d.avgNights === null ? "—" : d.avgNights + " nights"} note="Completed stays with known dates" />
          <Stat label="Average turnover" value={d.minutes === null ? "—" : d.minutes + " min"} note={d.turns + " rooms or beds released"} />
          {m && (
            <>
              <Stat label="Accommodation billed" value={kes(m.charges)} note="Gross charges posted in period" />
              <Stat label="Billed per available night" value={kes(m.perWhole)} note={"Whole rooms · beds " + kes(m.perBed)} />
              <Stat label="Outstanding now" value={kes(m.outstanding)} note="All linked invoices, including departures" />
              <Stat label="Blocked capacity estimate" value={kes(m.capacity)} note="Maintenance × recorded rates. Actual lost sales unknown." />
            </>
          )}
        </div>
        <p className="text-xs text-mute">
          Occupancy recorded on {d.covered} of {d.daily.length} days. Nairobi day-end snapshots use current status for today and exclude maintenance units.
          Dashes indicate insufficient records. Per-night amounts use charges posted on tracked days.
        </p>
        <div className="no-print flex flex-wrap gap-1">
          {["Daily", "Weekly", "Monthly", "Annual"].map((k) => (
            <Button key={k} size="sm" variant={group === k ? "primary" : "ghost"} onClick={() => setGroup(k)}>
              {k}
            </Button>
          ))}
        </div>
        <div className="max-h-80 overflow-auto print:max-h-none print:overflow-visible">
          <SimpleTable head={head} rows={rows.map((r) => r.map((v) => v ?? "—"))} />
        </div>
        {teams.length > 0 && <SimpleTable head={["Housekeeper", "Cleans submitted or completed", "Daily services"]} rows={teams} />}
        {terms.length > 0 && <SimpleTable head={["Latest linked semester", "Arrivals", "Departures"]} rows={terms} />}
        {m &&
          (costs.length ? (
            <SimpleTable head={["Maintenance unit", "Costed jobs", "Recorded KES"]} rows={costs} />
          ) : (
            <p className="text-sm text-mute">No repair costs recorded in this period.</p>
          ))}
      </div>
    </ChartCard>
  );
}
