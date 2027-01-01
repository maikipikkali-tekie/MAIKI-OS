// Shared charts (Reports, Energy). They follow the data-viz rules: the form fits the data; one y-axis; thin marks
// (2px lines, bars at most 24px wide with a 4px rounded data-end and a 2px surface gap between stacked segments);
// a legend for two or more series plus direct labels only where they don't collide; hover and keyboard tooltips
// that never gate a value (every chart also has a table view); text in text colours, never in a series colour.
// Series colours come from CSS variables on .viz (index.css), validated for both the dark and the light surface.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { ChartColumn, Download, Table2 } from "lucide-react";
import { Button, Card } from "./ui";
import { cx } from "../lib/format";

// ------------------------------------------------------------------ CSV
/** CSV: quoted, and a cell that starts like a formula is defused so a spreadsheet never runs it. */
export function toCsv(rows: (string | number | null)[][]): string {
  return rows.map((r) => r.map((v) => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  }).join(",")).join("\r\n");
}
export function download(name: string, rows: (string | number | null)[][]) {
  const url = URL.createObjectURL(new Blob(["﻿" + toCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ------------------------------------------------------------------ frames
export function Stat({ label, value, note, className, children }: { label: string; value: ReactNode; note?: ReactNode; className?: string; children?: ReactNode }) {
  return (
    <Card className={cx("stat p-4", className)}>
      <div className="text-xs text-mute">{label}</div>
      <div className="mt-1 font-display text-[1.625rem] leading-tight font-bold tabular-nums">{value}</div>
      {note && <div className="mt-0.5 text-xs text-mute">{note}</div>}
      {children}
    </Card>
  );
}
export function Nothing({ children }: { children: ReactNode }) { return <p className="py-6 text-center text-sm text-mute">{children}</p>; }

export function ChartCard({ title, sub, csv, table, className, actions, children }: { title: string; sub?: ReactNode; csv?: () => void; table?: ReactNode; className?: string; actions?: ReactNode; children: ReactNode }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <Card className={cx("viz chart-card p-4 sm:p-5", className)}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div><h2 className="text-[15px] font-semibold">{title}</h2>{sub && <p className="text-xs text-mute">{sub}</p>}</div>
        <span className="no-print flex flex-wrap gap-1">
          {actions}
          {table && <Button size="sm" variant="ghost" aria-pressed={asTable} className="as-table" onClick={() => setAsTable((v) => !v)}>{asTable ? <><ChartColumn className="size-4" />Chart</> : <><Table2 className="size-4" />Table</>}</Button>}
          {csv && <Button size="sm" variant="ghost" className="csv" onClick={csv}><Download className="size-4" />CSV</Button>}
        </span>
      </div>
      {asTable && table ? table : children}
    </Card>
  );
}

export function SimpleTable({ head, rows, className }: { head: string[]; rows: ReactNode[][]; className?: string }) {
  return (
    <div className={cx("sim-table max-h-[420px] overflow-auto", className)}>
      <table className="w-full text-sm">
        <thead className="sticky top-0"><tr className="text-left text-xs text-mute">{head.map((h, i) => <th key={h + i} className={cx("border-b border-edge/10 bg-[var(--viz-surface,transparent)] py-1.5 pr-3 font-medium", i > 0 && "text-right")}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-edge/[0.05] last:border-0">
              {r.map((c, j) => <td key={j} className={cx("py-1.5 pr-3", j > 0 && "text-right tabular-nums")}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Width of an element, kept current (charts draw at real pixel size so text is never stretched). */
export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el); setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}
export function niceMax(v: number): number {
  if (v <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(v)), n = v / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * pow;
}

export interface Series { key: string; name: string; color: string }
const Swatch = ({ color, bar }: { color: string; bar?: boolean }) => bar
  ? <svg width="10" height="10" aria-hidden><rect width="10" height="10" rx="2" fill={color} /></svg>
  : <svg width="16" height="4" aria-hidden><line x1="1" y1="2" x2="15" y2="2" stroke={color} strokeWidth="2" strokeLinecap="round" /></svg>;
export function Legend({ series, bar }: { series: Series[]; bar?: boolean }) {
  if (series.length < 2) return null;
  return (
    <div className="legend mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-mute" aria-hidden>
      {series.map((s) => <span key={s.key} className="inline-flex items-center gap-1.5"><Swatch color={s.color} bar={bar} />{s.name}</span>)}
    </div>
  );
}

type Row = Record<string, unknown>;
const val = (r: Row, k: string) => { const v = Number(r[k]); return Number.isFinite(v) ? v : 0; };

/**
 * Lines on one axis. Crosshair + tooltip on hover; arrow keys when focused. End labels only where they don't collide.
 * `refs` draws dashed reference lines (a battery reserve, a limit) labelled in text colour.
 */
export function LineChart({ data, series, xLabel, xTip, fmt = (v) => v.toLocaleString("en-GB"), yMax, height = 220, ariaLabel, refs = [], endLabels = true, unit = "" }: {
  data: Row[]; series: Series[]; xLabel: (r: Row, i: number) => string; xTip?: (r: Row, i: number) => string; fmt?: (v: number) => string;
  yMax?: number; height?: number; ariaLabel: string; refs?: { value: number; label: string }[]; endLabels?: boolean; unit?: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const H = height, M = { t: 12, r: endLabels ? 92 : 16, b: 26, l: 44 };
  const W = Math.max(280, width);
  const iw = W - M.l - M.r, ih = H - M.t - M.b;
  const lo = Math.min(0, ...data.flatMap((d) => series.map((s) => val(d, s.key))));
  const min = lo < 0 ? -niceMax(-lo) : 0;
  const max = yMax ?? niceMax(Math.max(1, ...data.flatMap((d) => series.map((s) => val(d, s.key))), ...refs.map((r) => r.value)));
  const span = max - min || 1;
  const x = (i: number) => M.l + (data.length <= 1 ? iw / 2 : (i / (data.length - 1)) * iw);
  const y = (v: number) => M.t + ih - ((v - min) / span) * ih;
  const ticks = useMemo(() => {
    const out: number[] = [];
    for (let k = 0; k <= 4; k++) out.push(+(min + (span * k) / 4).toFixed(2));
    if (min < 0 && !out.includes(0)) out.push(0);
    return [...new Set(out)];
  }, [min, span]);
  const last = data.length - 1;
  const step = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(iw / 70))));
  const ends = series.map((s) => ({ ...s, v: last >= 0 ? val(data[last], s.key) : 0 }));
  const labelled = endLabels ? ends.filter((s, i) => ends.every((o, j) => j === i || Math.abs(y(o.v) - y(s.v)) >= 14)) : [];

  const pick = (e: PointerEvent<SVGRectElement>) => {
    const box = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
    setAt(Math.max(0, Math.min(last, Math.round(((e.clientX - box.left - M.l) / iw) * last))));
  };
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); setAt((a) => Math.max(0, (a ?? last) - 1)); }
    if (e.key === "ArrowRight") { e.preventDefault(); setAt((a) => Math.min(last, (a ?? -1) + 1)); }
    if (e.key === "Escape") setAt(null);
  };
  const tipW = 170;
  const tipLeft = at === null ? 0 : x(at) + 10 + tipW > W ? x(at) - 10 - tipW : x(at) + 10;

  return (
    <div>
      <Legend series={series} />
      <div ref={ref} className="relative">
        {width > 0 && data.length > 0 && (
          <svg width={W} height={H} className="block touch-pan-y" tabIndex={0} role="img" onKeyDown={key} onBlur={() => setAt(null)} aria-label={`${ariaLabel} Use the arrow keys to read each point.`}>
            {ticks.map((v) => (
              <g key={v}>
                <line x1={M.l} x2={M.l + iw} y1={y(v)} y2={y(v)} stroke={v === 0 ? "var(--viz-axis)" : "var(--viz-grid)"} strokeWidth="1" />
                <text x={M.l - 8} y={y(v)} dy="0.32em" textAnchor="end" className="fill-mute text-[11px] tabular-nums">{fmt(v)}</text>
              </g>
            ))}
            {refs.map((r) => (
              <g key={r.label}>
                <line x1={M.l} x2={M.l + iw} y1={y(r.value)} y2={y(r.value)} stroke="var(--viz-axis)" strokeWidth="1" strokeDasharray="4 4" />
                <text x={M.l + 6} y={y(r.value) - 5} className="fill-mute text-[11px]">{r.label}</text>
              </g>
            ))}
            {data.map((d, i) => (i % step === 0 || i === last) && (i === last || last - i >= step * 0.6) ? (
              <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === last ? "end" : "middle"} className="fill-mute text-[11px]">{xLabel(d, i)}</text>
            ) : null)}
            {series.map((s) => (
              <polyline key={s.key} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" points={data.map((d, i) => `${x(i)},${y(val(d, s.key))}`).join(" ")} />
            ))}
            {at !== null && <line x1={x(at)} x2={x(at)} y1={M.t} y2={M.t + ih} stroke="var(--viz-axis)" strokeWidth="1" />}
            {endLabels && ends.map((s) => <circle key={s.key} cx={x(last)} cy={y(s.v)} r="4" fill={s.color} stroke="var(--viz-surface)" strokeWidth="2" />)}
            {at !== null && series.map((s) => <circle key={s.key} cx={x(at)} cy={y(val(data[at], s.key))} r="4" fill={s.color} stroke="var(--viz-surface)" strokeWidth="2" />)}
            {labelled.map((s) => <text key={s.key} x={x(last) + 9} y={y(s.v)} dy="0.32em" className="fill-fg text-[12px]">{series.length > 1 ? `${s.name} ` : ""}{fmt(s.v)}{unit}</text>)}
            <rect x={M.l - 6} y={M.t} width={iw + 12} height={ih} fill="transparent" onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setAt(null)} />
          </svg>
        )}
        {at !== null && data[at] && (
          <div className="viz-tip glass-strong absolute top-1 z-10 rounded-lg border px-3 py-2 text-xs shadow-lg" style={{ left: Math.max(0, tipLeft), width: tipW }} role="status">
            <div className="mb-1 text-mute">{(xTip || xLabel)(data[at], at)}</div>
            {series.map((s) => (
              <div key={s.key} className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-mute"><Swatch color={s.color} />{s.name}</span>
                <b className="tabular-nums">{fmt(val(data[at], s.key))}{unit}</b>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Stacked bars (parts of a whole per period). Bottom-to-top in the order given; a 2px surface gap between segments;
 * only the top of each bar is rounded (4px). Hover / focus a bar for every part and the total.
 */
export function StackedBars({ data, series, xLabel, xTip, fmt = (v) => v.toLocaleString("en-GB"), unit = "", height = 230, ariaLabel }: {
  data: Row[]; series: Series[]; xLabel: (r: Row, i: number) => string; xTip?: (r: Row, i: number) => string; fmt?: (v: number) => string; unit?: string; height?: number; ariaLabel: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const H = height, M = { t: 10, r: 8, b: 26, l: 48 };
  const W = Math.max(280, width);
  const iw = W - M.l - M.r, ih = H - M.t - M.b;
  const totals = data.map((d) => series.reduce((n, s) => n + Math.max(0, val(d, s.key)), 0));
  const max = niceMax(Math.max(1, ...totals));
  const slot = iw / Math.max(1, data.length);
  const bw = Math.max(2, Math.min(24, slot * 0.7));
  const y = (v: number) => M.t + ih - (v / max) * ih;
  const step = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(iw / 64))));
  const last = data.length - 1;
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); setAt((a) => Math.max(0, (a ?? last + 1) - 1)); }
    if (e.key === "ArrowRight") { e.preventDefault(); setAt((a) => Math.min(last, (a ?? -1) + 1)); }
    if (e.key === "Escape") setAt(null);
  };
  const tipW = 180;
  const cx0 = at === null ? 0 : M.l + slot * at + slot / 2;
  const tipLeft = cx0 + 12 + tipW > W ? cx0 - 12 - tipW : cx0 + 12;
  const topRounded = (x: number, yTop: number, w: number, h: number) => {
    const r = Math.min(4, w / 2, h);
    return `M${x},${yTop + h}V${yTop + r}Q${x},${yTop} ${x + r},${yTop}H${x + w - r}Q${x + w},${yTop} ${x + w},${yTop + r}V${yTop + h}Z`;
  };
  return (
    <div>
      <Legend series={series} bar />
      <div ref={ref} className="relative">
        {width > 0 && (
          <svg width={W} height={H} className="block touch-pan-y" tabIndex={0} role="img" onKeyDown={key} onBlur={() => setAt(null)} aria-label={`${ariaLabel} Use the arrow keys to read each bar.`}>
            {[0, 0.25, 0.5, 0.75, 1].map((f) => (
              <g key={f}>
                <line x1={M.l} x2={M.l + iw} y1={y(max * f)} y2={y(max * f)} stroke={f === 0 ? "var(--viz-axis)" : "var(--viz-grid)"} strokeWidth="1" />
                <text x={M.l - 8} y={y(max * f)} dy="0.32em" textAnchor="end" className="fill-mute text-[11px] tabular-nums">{fmt(max * f)}</text>
              </g>
            ))}
            {data.map((d, i) => {
              const x0 = M.l + slot * i + (slot - bw) / 2;
              let acc = 0;
              const parts = series.map((s) => ({ s, v: Math.max(0, val(d, s.key)) })).filter((p) => p.v > 0);
              return (
                <g key={i} className="bar" opacity={at === null || at === i ? 1 : 0.55}>
                  {parts.map((p, j) => {
                    const yTop = y(acc + p.v), h = Math.max(0, y(acc) - yTop);
                    acc += p.v;
                    const isTop = j === parts.length - 1;
                    // 2px surface gap above each segment except the top one.
                    const gap = isTop ? 0 : Math.min(2, h / 2);
                    return isTop
                      ? <path key={p.s.key} d={topRounded(x0, yTop, bw, h)} fill={p.s.color} />
                      : <rect key={p.s.key} x={x0} y={yTop + gap} width={bw} height={Math.max(0, h - gap)} fill={p.s.color} />;
                  })}
                  <rect x={M.l + slot * i} y={M.t} width={slot} height={ih} fill="transparent" onPointerEnter={() => setAt(i)} onPointerDown={() => setAt(i)} onPointerLeave={() => setAt(null)} />
                </g>
              );
            })}
            {data.map((d, i) => (i % step === 0 || i === last) && (i === last || last - i >= step * 0.6) ? (
              <text key={i} x={M.l + slot * i + slot / 2} y={H - 6} textAnchor="middle" className="fill-mute text-[11px]">{xLabel(d, i)}</text>
            ) : null)}
          </svg>
        )}
        {at !== null && data[at] && (
          <div className="viz-tip glass-strong absolute top-1 z-10 rounded-lg border px-3 py-2 text-xs shadow-lg" style={{ left: Math.max(0, tipLeft), width: tipW }} role="status">
            <div className="mb-1 text-mute">{(xTip || xLabel)(data[at], at)}</div>
            {[...series].reverse().map((s) => (
              <div key={s.key} className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-mute"><Swatch color={s.color} bar />{s.name}</span>
                <b className="tabular-nums">{fmt(val(data[at], s.key))}{unit}</b>
              </div>
            ))}
            <div className="mt-1 flex justify-between border-t border-edge/10 pt-1"><span className="text-mute">Total</span><b className="tabular-nums">{fmt(totals[at])}{unit}</b></div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Ranked horizontal bars in one hue: value at the tip, details on hover / focus. */
export function BarList({ rows, keepOrder, color = "var(--viz-1)" }: { rows: { key: string; label: string; value: number; text: string; tip: string }[]; keepOrder?: boolean; color?: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const list = keepOrder ? rows : [...rows].sort((a, b) => b.value - a.value);
  const max = Math.max(1, ...list.map((r) => r.value));
  return (
    <ul className="space-y-2.5">
      {list.map((r) => (
        <li key={r.key} className="bar-row grid grid-cols-[minmax(84px,34%)_1fr] items-center gap-3 text-sm" data-key={r.key}>
          <span className="truncate text-mute" title={r.label}>{r.label}</span>
          <span className="relative flex items-center gap-2">
            <button type="button" className="hit absolute -inset-y-1.5 inset-x-0 cursor-default rounded-md" aria-label={`${r.label}: ${r.text}, ${r.tip}`}
              onPointerEnter={() => setHover(r.key)} onPointerLeave={() => setHover(null)} onFocus={() => setHover(r.key)} onBlur={() => setHover(null)} />
            <span className="bar block h-3 rounded-r-[4px] transition-[filter]" style={{ width: `${Math.max(r.value > 0 ? 2 : 0, (r.value / max) * 82)}%`, background: color }} />
            <span className="shrink-0 tabular-nums">{r.text}</span>
            {hover === r.key && <span className="viz-tip glass-strong absolute -top-8 left-0 z-10 rounded-md border px-2 py-1 text-xs whitespace-nowrap shadow-lg" role="status"><b>{r.text}</b> <span className="text-mute">· {r.tip}</span></span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
