// The "submerged" look: a moving water surface across the top of the screen and, behind every page,
// light and particles that make the content feel like it sits underwater. All motion is CSS (index.css),
// transform/opacity only, and stops for "reduce motion".
import { cx } from "../lib/format";

const VIEW_W = 2880; // two copies of a 1440-wide pattern: sliding by half loops seamlessly

/** A wavy edge filled downwards, periodic every `wl` (which divides 1440). */
function wavePath(height: number, base: number, amp: number, wl: number, phase: number): string {
  const x0 = -wl + phase;
  let d = `M${x0},${base} Q${x0 + wl / 4},${base - amp} ${x0 + wl / 2},${base}`;
  for (let x = x0 + wl; x <= VIEW_W + wl; x += wl / 2) d += ` T${x},${base}`;
  return `${d} L${VIEW_W + wl},${height} L${x0},${height} Z`;
}

const H = 100; // viewBox height; the SVG stretches to the band's height
const LAYERS = [
  { cls: "l1", opacity: 0.35, base: 58, amp: 9, wl: 720, phase: 120 },
  { cls: "l2", opacity: 0.6, base: 68, amp: 8, wl: 480, phase: 300 },
  { cls: "l3", opacity: 1, base: 78, amp: 7, wl: 360, phase: 0 },
];

/** The moving water surface. Fixed to the top; content scrolls underneath it. */
export function SurfaceWaves({ className, height = 56 }: { className?: string; height?: number }) {
  return (
    <div className={cx("surface left-0", className)} style={{ ["--surface-h" as string]: height + "px" }} aria-hidden>
      <div className="surface-clip">
        <div className="surface-band" />
        <div className="surface-shine" />
        {LAYERS.map((l) => (
          <div key={l.cls} className={cx("surface-layer", l.cls)}>
            <svg viewBox={`0 0 ${VIEW_W} ${H}`} preserveAspectRatio="none">
              <path d={wavePath(H + 2, l.base, l.amp, l.wl, l.phase)} fillOpacity={l.opacity} />
            </svg>
          </div>
        ))}
      </div>
      <div className="surface-glow" />
    </div>
  );
}

// Fixed values (not random per render) so the scene is stable.
const BUBBLES = [
  [6, 4, 19, -2], [14, 3, 26, -11], [22, 6, 31, -5], [31, 3, 22, -17], [38, 5, 28, -9], [47, 4, 35, -21], [55, 3, 24, -3],
  [63, 7, 33, -14], [71, 4, 27, -7], [78, 3, 21, -19], [84, 5, 30, -12], [90, 4, 25, -1], [95, 6, 36, -24], [3, 5, 29, -16],
] as const;
const RAYS = [[9, 0], [31, -4], [56, -9], [79, -2]] as const;

// The water stops while nobody can see it (a hidden tab, a locked tablet): html.page-hidden pauses every animation.
if (typeof document !== "undefined") {
  const mark = () => document.documentElement.classList.toggle("page-hidden", document.hidden);
  document.addEventListener("visibilitychange", mark);
  mark();
}

/** The water behind every page: depth and slow caustic light (Modern Maiki keeps it calm). Light rays and
 *  drifting bubbles are for the guest's leisure screens only: pass `rays` and a number of `bubbles`. */
export function Underwater({ bubbles = 0, rays = false }: { bubbles?: number; rays?: boolean }) {
  return (
    <div className="uw" aria-hidden>
      <div className="uw-depth" />
      <div className="uw-caustics" />
      {rays && RAYS.map(([left, delay]) => <div key={left} className="uw-ray" style={{ left: left + "%", animationDelay: delay + "s" }} />)}
      {BUBBLES.slice(0, bubbles).map(([left, size, dur, delay], i) => (
        <span
          key={i}
          className={cx("uw-bubble", i >= 8 && "max-sm:hidden")}
          style={{ left: left + "%", width: size + "px", height: size + "px", animationDuration: dur + "s", animationDelay: delay + "s" }}
        />
      ))}
    </div>
  );
}

// ---- "Reduce motion" preference (per browser), in addition to the operating-system setting
const MOTION_KEY = "maiki.motion";
export function isMotionOff(): boolean {
  try { return localStorage.getItem(MOTION_KEY) === "off"; } catch { return false; }
}
export function applyMotionPref(): void {
  if (isMotionOff()) document.documentElement.dataset.motion = "off";
  else delete document.documentElement.dataset.motion;
}
export function setMotionOff(off: boolean): void {
  try { if (off) localStorage.setItem(MOTION_KEY, "off"); else localStorage.removeItem(MOTION_KEY); } catch { /* storage blocked */ }
  applyMotionPref();
}
