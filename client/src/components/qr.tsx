// A QR code drawn in the browser as SVG. The text (an authenticator key) never leaves the page.
import { useMemo } from "react";
import qrcode from "qrcode-generator";

export function QrCode({ text, label, className }: { text: string; label: string; className?: string }) {
  const { path, size } = useMemo(() => {
    const qr = qrcode(0, "M"); // 0 = the smallest size that fits
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount(), quiet = 4; // the blank border scanners need
    let d = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    return { path: d, size: n + quiet * 2 };
  }, [text]);
  // Always dark on white, in both themes: many scanners cannot read it inverted.
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className={className}>
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
