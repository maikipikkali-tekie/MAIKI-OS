// A stand-in for a TBB NOVA site feed (docs/tbb-nova.md), with the faults a real installation shows, so Energy can be
// checked before the real feed is connected, and an installer can rehearse what each fault looks like in Maiki.
//
//   node scripts/nova-sim.js [--port 9080] [--site A] [--token secret] [--fault none]
//
// Then, on the same machine:
//   MAIKI_NOVA_SITES={"prop_x":{"url":"http://127.0.0.1:9080/snapshot","siteId":"A","token":"secret","paths":{"solarKw":"pv.watts"},"scale":{"solarKw":0.001}}}
//
// Change the fault while it runs (from this machine only):
//   curl -X POST http://127.0.0.1:9080/control -d '{"fault":"grid-down"}'
// or ask for one fault on its own address: /snapshot/<fault>. GET /control lists them.
//
// The readings follow a Nairobi day: solar from about 06:30 to 18:30 peaking near 1 pm, a battery that charges by day
// and discharges at night, the grid filling the gap, and a heat pump that runs in the morning and evening.
const http = require("http");

const FAULTS = {
  none: "a normal reading",
  offline: "the feed answers 503 (logger or gateway down)",
  down: "the connection is cut with no answer",
  slow: "the answer takes 9 s (Maiki gives up after 7 s)",
  auth: "the token is refused (401)",
  stale: "the reading is 5 minutes old (logger stopped uploading)",
  frozen: "the same reading and time every time (a stuck cache)",
  "clock-back": "each reading is older than the one before (wrong logger clock)",
  future: "the reading is an hour in the future (logger clock ahead)",
  "wrong-site": "another station's reading (wrong site ID mapped)",
  malformed: "half a JSON document",
  watts: "battery and grid in W instead of kW (a 1000x error the feed itself cannot show)",
  "negative-solar": "negative solar power (sensor or sign error)",
  "soc-over": "battery at 140 % (scaling error)",
  "grid-down": "mains failed: gridUp false, the battery carries the load",
  generator: "mains failed and the generator is running",
  "inverter-fault": "the inverter reports a fault",
  "low-battery": "battery at 12 %",
  partial: "only the battery state of charge, every other channel missing",
  flap: "good and offline in turn, each request",
};

function reading(site, at, fault) {
  const t = new Date(at + 3 * 3600000); // Nairobi
  const h = t.getUTCHours() + t.getUTCMinutes() / 60;
  const sun = h > 6.5 && h < 18.5 ? Math.sin(((h - 6.5) / 12) * Math.PI) : 0;
  const solarKw = +(sun * 6.2 * (0.9 + 0.1 * Math.sin(at / 600000))).toFixed(2);
  const heatPumpKw = (h > 5.5 && h < 8) || (h > 18 && h < 21.5) ? 1.6 : 0.2;
  const loadKw = +(1.8 + heatPumpKw + 0.6 * Math.sin(at / 900000)).toFixed(2);
  let socPct = +(55 + 30 * Math.sin(((h - 10) / 24) * 2 * Math.PI)).toFixed(1);
  let batteryKw = +(sun > 0.3 ? -Math.min(3, solarKw - loadKw) : Math.min(2.5, loadKw - solarKw)).toFixed(2);
  let gridKw = +Math.max(0, loadKw - solarKw - Math.max(0, batteryKw)).toFixed(2);
  let gridUp = true, generatorKw = 0, inverterFault = false;
  if (fault === "grid-down" || fault === "generator") { gridUp = false; gridKw = 0; batteryKw = +(loadKw - solarKw).toFixed(2); }
  if (fault === "generator") { generatorKw = +(loadKw * 0.9).toFixed(2); batteryKw = +(loadKw - solarKw - generatorKw).toFixed(2); }
  if (fault === "inverter-fault") inverterFault = true;
  if (fault === "low-battery") socPct = 12;
  if (fault === "soc-over") socPct = 140;
  // Negating a night-time reading produces zero, which is a valid measurement.
  const watts = Math.round(solarKw * 1000);
  const r = { siteId: fault === "wrong-site" ? `${site}-OTHER` : site, at: new Date(at).toISOString(), pv: { watts: fault === "negative-solar" ? -Math.max(1, watts) : watts },
    batteryKw, socPct, gridKw, generatorKw, inverterKw: +(loadKw - gridKw - generatorKw).toFixed(2), loadKw, heatPumpKw, gridUp, inverterFault };
  if (fault === "watts") { r.batteryKw = Math.round(r.batteryKw * 1000); r.gridKw = Math.round(r.gridKw * 1000); }
  if (fault === "partial") return { siteId: r.siteId, at: r.at, socPct };
  return r;
}

/** The feed as a server, for this script and for the tests. */
function createSim({ site = "A", token = "", fault = "none" } = {}) {
  const state = { fault, served: 0, first: null, last: null };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
    if (url.pathname === "/control") {
      if (!local) return res.writeHead(403).end();
      if (req.method === "GET") return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ fault: state.fault, faults: FAULTS }));
      let body = ""; req.on("data", (d) => { body += d; if (body.length > 1000) req.destroy(); });
      return req.on("end", () => {
        let f; try { f = JSON.parse(body).fault; } catch { /* below */ }
        if (!Object.hasOwn(FAULTS, f)) return res.writeHead(400).end(JSON.stringify({ error: "unknown fault", faults: Object.keys(FAULTS) }));
        state.fault = f; state.first = null; state.last = null;
        console.log(`[nova-sim] fault: ${f} (${FAULTS[f]})`);
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ fault: f }));
      });
    }
    const m = /^\/snapshot(?:\/([a-z-]+))?$/.exec(url.pathname);
    if (!m || req.method !== "GET") return res.writeHead(404).end();
    const f = m[1] || state.fault;
    if (!Object.hasOwn(FAULTS, f)) return res.writeHead(404).end();
    state.served++;
    if (f === "auth" || (token && req.headers.authorization !== "Bearer " + token)) return res.writeHead(401).end();
    if (f === "offline" || (f === "flap" && state.served % 2 === 0)) return res.writeHead(503).end();
    if (f === "down") return req.socket.destroy();
    const send = (obj) => res.writeHead(200, { "Content-Type": "application/json" }).end(typeof obj === "string" ? obj : JSON.stringify(obj));
    const now = Date.now();
    let at = now;
    if (f === "stale") at = now - 5 * 60000;
    if (f === "future") at = now + 3600000;
    if (f === "frozen") at = state.first = state.first || now;
    if (f === "clock-back") at = state.last = (state.last || now) - 30000;
    if (f === "malformed") return send(JSON.stringify(reading(site, at, f)).slice(0, 40));
    if (f === "slow") return setTimeout(() => send(reading(site, Date.now(), f)), 9000);
    send(reading(site, at, f));
  });
  return { server, state, listen: (port, host = "127.0.0.1") => new Promise((ok) => server.listen(port, host, () => ok(server.address().port))), close: () => new Promise((ok) => server.close(ok)) };
}

if (require.main === module) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
  const fault = arg("fault", "none");
  if (!Object.hasOwn(FAULTS, fault)) { console.error(`nova-sim: unknown fault "${fault}". One of: ${Object.keys(FAULTS).join(", ")}`); process.exit(2); }
  const sim = createSim({ site: arg("site", "A"), token: arg("token", ""), fault });
  sim.listen(Number(arg("port", 9080))).then((port) => {
    console.log(`[nova-sim] NOVA stand-in for site ${arg("site", "A")} on http://127.0.0.1:${port}/snapshot (fault: ${fault})`);
    console.log("[nova-sim] faults:\n" + Object.entries(FAULTS).map(([k, v]) => `  ${k.padEnd(15)} ${v}`).join("\n"));
  });
}

module.exports = { createSim, reading, FAULTS };
