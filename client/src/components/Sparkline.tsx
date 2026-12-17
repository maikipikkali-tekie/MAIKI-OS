// Small area chart (inline SVG, no library): a line with a soft gradient fill under it.
import { useId } from "react";

export function Sparkline({ values, color, height = 150, className, label }: {
  values: number[]; color: string; height?: number; className?: string; label?: string;
}) {
  const id = useId().replace(/:/g, "");
  const W = 300; // viewBox width; the SVG stretches to its container
  if (values.length < 2) return <div className={className} style={{ height }} />;
  const max = Math.max(...values), min = Math.min(...values);
  const span = max - min || 1;
  const pad = 6;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * W, pad + (1 - (v - min) / span) * (height - pad * 2)] as const);
  // Smooth curve through every reading (Catmull-Rom as cubic Béziers), kept inside the chart area.
  const f = (n: number) => n.toFixed(1);
  const clampY = (y: number) => Math.min(height - 1, Math.max(1, y));
  let line = `M${f(pts[0][0])},${f(pts[0][1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] ?? p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = clampY(p1[1] + (p2[1] - p0[1]) / 6);
    const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = clampY(p2[1] - (p3[1] - p1[1]) / 6);
    line += ` C${f(c1x)},${f(c1y)} ${f(c2x)},${f(c2y)} ${f(p2[0])},${f(p2[1])}`;
  }
  const area = `${line} L${W},${height} L0,${height} Z`;
  return (
    <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" className={className} style={{ height, width: "100%" }} role="img" aria-label={label}>
      <defs>
        <linearGradient id={`sg${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: color, stopOpacity: 0.32 }} />
          <stop offset="100%" style={{ stopColor: color, stopOpacity: 0.02 }} />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#sg${id})`} />
      <path d={line} fill="none" style={{ stroke: color }} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
