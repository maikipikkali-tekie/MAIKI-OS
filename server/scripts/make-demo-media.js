// Makes the demo films, shows, welcome videos, adverts and lobby pictures for Maiki Media (no ffmpeg needed).
// A headless browser draws each one on a canvas and records it (WebM, VP8); pictures are screenshots (PNG).
// Browser recordings carry no length, so this script writes the Duration into each file's header.
//
//   node scripts/make-demo-media.js [folder]     default: server/media/prop_kilimani
//
// Everything here is made from scratch: no third-party footage. Replace with the property's own files any time.
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const OUT = path.resolve(process.argv[2] || path.join(__dirname, "..", "media", "prop_kilimani"));

// [folder, file, seconds, title, subtitle, hue, scene]
const VIDEOS = [
  ["Welcome", "Welcome to Maiki Kilimani.webm", 24, "Karibu Maiki Kilimani", "Your home in Nairobi", 168, "waves"],
  ["Welcome", "Pool and Spa.webm", 18, "Pool & Spa", "Open 07:00 – 20:00 · Level 1", 190, "bubbles"],
  ["Welcome", "Nairobi Day Trips.webm", 20, "Nairobi day trips", "Ask reception: park, museum, Karen", 32, "sun"],
  ["Films", "Savannah Sunrise (2024).webm", 60, "Savannah Sunrise", "A Maiki demo film", 28, "sun"],
  ["Films", "City Lights (2023).webm", 45, "City Lights", "A Maiki demo film", 260, "city"],
  ["Shows/Kitchen Stories", "Kitchen Stories S01E01 Pilau.webm", 30, "Kitchen Stories", "Episode 1 · Pilau", 12, "steam"],
  ["Shows/Kitchen Stories", "Kitchen Stories S01E02 Chapati.webm", 30, "Kitchen Stories", "Episode 2 · Chapati", 40, "steam"],
  ["Adverts", "Happy Hour Pool Bar.webm", 10, "Happy hour 17:00 – 19:00", "Pool bar · 2 for 1 cocktails", 330, "bubbles"],
];
const PICTURES = [
  ["Adverts", "Spa Weekend Offer.png", "Spa weekend", "20% off massages Sat & Sun", 300],
  ["Adverts", "Airport Transfer.png", "Airport transfer", "KES 3,500 · book at reception", 210],
  ["Lobby", "Breakfast 6-10.png", "Breakfast", "Every day 06:00 – 10:00 · Restaurant", 45],
  ["Lobby", "Gym open 24h.png", "Gym open 24 hours", "Level 2 · towels at the door", 150],
];

const PAGE = `<!doctype html><html><body style="margin:0;background:#000"><canvas id="c" width="1280" height="720"></canvas><script>
window.draw = (t, o) => {
  const c = document.getElementById("c"), x = c.getContext("2d"), W = 1280, H = 720;
  const g = x.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, "hsl(" + o.hue + ",55%," + (18 + 6 * Math.sin(t / 3)) + "%)"); g.addColorStop(1, "hsl(" + (o.hue + 40) + ",60%,8%)");
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.save();
  if (o.scene === "waves") for (let i = 0; i < 6; i++) { x.beginPath(); for (let px = 0; px <= W; px += 16) x.lineTo(px, 460 + i * 40 + Math.sin(px / 120 + t * 1.4 + i) * 18); x.lineTo(W, H); x.lineTo(0, H); x.fillStyle = "hsla(" + (o.hue + i * 6) + ",70%,55%,.12)"; x.fill(); }
  if (o.scene === "bubbles") for (let i = 0; i < 40; i++) { const bx = (i * 97) % W, by = H - ((t * 60 + i * 53) % (H + 60)); x.beginPath(); x.arc(bx, by, 6 + (i % 7) * 3, 0, 7); x.fillStyle = "hsla(" + o.hue + ",80%,75%,.18)"; x.fill(); }
  if (o.scene === "sun") { const sy = 520 - Math.min(t, 20) * 9; x.beginPath(); x.arc(W / 2, sy, 110, 0, 7); x.fillStyle = "hsla(40,95%,60%,.9)"; x.fill(); x.fillStyle = "#1b1209"; x.fillRect(0, 560, W, 160); for (let i = 0; i < 7; i++) { const ax = 120 + i * 170; x.fillRect(ax, 470, 8, 90); x.beginPath(); x.ellipse(ax + 4, 470, 70, 14, 0, 0, 7); x.fill(); } }
  if (o.scene === "city") for (let i = 0; i < 26; i++) { const bw = 40 + (i * 37) % 50, bh = 140 + (i * 71) % 320, bx = i * 50; x.fillStyle = "#0b0f1a"; x.fillRect(bx, H - bh, bw, bh); for (let w = 0; w < 14; w++) if ((i * 13 + w * 7 + Math.floor(t * 2)) % 5 === 0) { x.fillStyle = "rgba(255,214,120,.8)"; x.fillRect(bx + 6 + (w % 3) * 12, H - bh + 14 + Math.floor(w / 3) * 26, 6, 10); } }
  if (o.scene === "steam") for (let i = 0; i < 18; i++) { const sx = 520 + (i % 6) * 40, sy = 520 - ((t * 50 + i * 40) % 300); x.beginPath(); x.arc(sx + Math.sin(t + i) * 20, sy, 22, 0, 7); x.fillStyle = "rgba(255,255,255,.07)"; x.fill(); }
  x.restore();
  const a = Math.min(1, t / 1.2);
  x.globalAlpha = a; x.fillStyle = "#fff"; x.textAlign = "center";
  x.font = "700 76px system-ui, sans-serif"; x.fillText(o.title, W / 2, 300);
  x.font = "400 38px system-ui, sans-serif"; x.fillStyle = "rgba(255,255,255,.85)"; x.fillText(o.sub, W / 2, 370);
  x.globalAlpha = 1; x.font = "600 22px system-ui, sans-serif"; x.textAlign = "left"; x.fillStyle = "rgba(255,255,255,.7)"; x.fillText("MAIKI", 40, 60);
  if (o.secs) { x.fillStyle = "rgba(255,255,255,.25)"; x.fillRect(0, H - 6, W * Math.min(1, t / o.secs), 6); }
};
window.record = (o) => new Promise((resolve) => {
  const c = document.getElementById("c"), stream = c.captureStream(30);
  const rec = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8", videoBitsPerSecond: 1500000 });
  const parts = []; rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  rec.onstop = async () => { const b = new Blob(parts, { type: "video/webm" }); const buf = new Uint8Array(await b.arrayBuffer()); let s = ""; for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode.apply(null, buf.subarray(i, i + 32768)); resolve(btoa(s)); };
  const t0 = performance.now(); rec.start(1000);
  const step = () => { const t = (performance.now() - t0) / 1000; window.draw(t, o); if (t < o.secs) requestAnimationFrame(step); else rec.stop(); };
  step();
});
</script></body></html>`;

// ---- write Duration (ms, float64) into the WebM Segment Info, as browser recordings leave it out
function readVint(b, p) { const first = b[p]; let len = 1, mask = 0x80; while (len <= 8 && !(first & mask)) { len++; mask >>= 1; } let v = first & (mask - 1); for (let i = 1; i < len; i++) v = v * 256 + b[p + i]; return { len, v }; }
function withDuration(buf, ms) {
  const SEG = Buffer.from([0x18, 0x53, 0x80, 0x67]), INFO = Buffer.from([0x15, 0x49, 0xa9, 0x66]);
  const seg = buf.indexOf(SEG); if (seg < 0) return buf;
  const segSize = readVint(buf, seg + 4);
  const info = buf.indexOf(INFO, seg); if (info < 0) return buf;
  const sz = readVint(buf, info + 4);
  const bodyStart = info + 4 + sz.len, body = buf.subarray(bodyStart, bodyStart + sz.v);
  if (body.includes(Buffer.from([0x44, 0x89]))) return buf;
  const dur = Buffer.alloc(11); dur[0] = 0x44; dur[1] = 0x89; dur[2] = 0x88; dur.writeDoubleBE(ms, 3);
  const newSize = sz.v + dur.length;
  const vint = Buffer.alloc(8); vint[0] = 0x01; let n = newSize; for (let i = 7; i >= 1; i--) { vint[i] = n & 0xff; n = Math.floor(n / 256); }
  const out = Buffer.concat([buf.subarray(0, info + 4), vint, body, dur, buf.subarray(bodyStart + sz.v)]);
  // a known Segment size grows by what was added (browsers write "unknown", which needs no change)
  const unknown = segSize.v === Math.pow(2, 7 * segSize.len) - 1;
  if (!unknown) { const grown = segSize.v + (out.length - buf.length); for (let i = segSize.len - 1, m = grown; i >= 1; i--, m = Math.floor(m / 256)) out[seg + 4 + i] = m & 0xff; }
  return out;
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.setContent(PAGE);
  for (const [folder, file, secs, title, sub, hue, scene] of VIDEOS) {
    const dest = path.join(OUT, folder, file);
    if (fs.existsSync(dest)) { console.log("exists", path.relative(OUT, dest)); continue; }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const b64 = await page.evaluate((o) => window.record(o), { secs, title, sub, hue, scene });
    fs.writeFileSync(dest, withDuration(Buffer.from(b64, "base64"), secs * 1000));
    console.log("made  ", path.relative(OUT, dest), `${secs}s`);
  }
  for (const [folder, file, title, sub, hue] of PICTURES) {
    const dest = path.join(OUT, folder, file);
    if (fs.existsSync(dest)) { console.log("exists", path.relative(OUT, dest)); continue; }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    await page.evaluate((o) => window.draw(4, o), { title, sub, hue, scene: "bubbles" });
    await page.locator("#c").screenshot({ path: dest });
    console.log("made  ", path.relative(OUT, dest));
  }
  await browser.close();
  console.log("Demo media in", OUT);
})().catch((e) => { console.error(e); process.exit(1); });
