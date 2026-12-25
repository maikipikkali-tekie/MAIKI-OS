// Check a running Maiki OS from outside, as a visitor's browser sees it: HTTPS and its certificate, old TLS refused,
// plain http sent on to https, and the security headers on pages and API answers.
// Usage: node scripts/check-live.js https://maiki.example.co.ke      (from any machine that can reach it)
//        node scripts/check-live.js http://localhost:4000 --http     (headers only, for a local server)
// Prints one line per check; exit 0 when all pass, 1 otherwise. Sends only ordinary GET requests, no sign-in.
const tls = require("tls");
const http = require("http");
const https = require("https");

const base = new URL(process.argv[2] || "");
const httpOnly = process.argv.includes("--http");
const minDays = Number((process.argv.find((a) => a.startsWith("--min-days=")) || "--min-days=14").split("=")[1]);
let failed = 0;
const check = (name, ok, why = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && why ? "  (" + why + ")" : ""}`); };

function get(url, opts = {}) {
  const u = new URL(url), lib = u.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const r = lib.request(u, { method: opts.method || "GET", rejectUnauthorized: true, timeout: 10000, headers: { "user-agent": "maiki-check-live" }, ...(opts.ca ? { ca: opts.ca } : {}) }, (res) => {
      let b = ""; res.setEncoding("utf8"); res.on("data", (c) => { if (b.length < 20000) b += c; }); res.on("end", () => resolve({ s: res.statusCode, h: res.headers, b }));
    });
    r.on("timeout", () => r.destroy(new Error("timed out"))); r.on("error", reject); r.end();
  });
}
function handshake(host, port, opts) {
  return new Promise((resolve) => {
    const s = tls.connect({ host, port, servername: host, timeout: 10000, ...opts }, () => { const out = { ok: true, protocol: s.getProtocol(), cert: s.getPeerCertificate(), authorized: s.authorized, error: s.authorizationError }; s.end(); resolve(out); });
    s.on("error", (e) => resolve({ ok: false, error: e.code || e.message }));
    s.on("timeout", () => { s.destroy(); resolve({ ok: false, error: "timeout" }); });
  });
}

async function main() {
  if (!/^https?:$/.test(base.protocol)) { console.error("usage: node scripts/check-live.js <https://address> [--http] [--min-days=14]"); process.exit(64); }
  const ca = process.env.MAIKI_CHECK_CA ? require("fs").readFileSync(process.env.MAIKI_CHECK_CA) : undefined; // tests: a private test CA
  if (!httpOnly) {
    check("the address uses https", base.protocol === "https:");
    const port = Number(base.port || 443), host = base.hostname;
    const now = await handshake(host, port, { ca, rejectUnauthorized: false });
    check("HTTPS answers", now.ok, now.error);
    if (now.ok) {
      check("the certificate is valid for this name and trusted", now.authorized, now.error);
      const days = Math.floor((new Date(now.cert.valid_to).getTime() - Date.now()) / 86400000);
      check(`the certificate has ${minDays}+ days left`, days >= minDays, `${days} days left (renewal may be failing)`);
      check("TLS 1.2 or newer is used", ["TLSv1.2", "TLSv1.3"].includes(now.protocol), now.protocol);
    }
    const old = await handshake(host, port, { ca, rejectUnauthorized: false, minVersion: "TLSv1", maxVersion: "TLSv1.1", ciphers: "DEFAULT@SECLEVEL=0" });
    check("TLS 1.0 and 1.1 are refused", !old.ok, old.ok ? old.protocol + " accepted" : "");
    if (!base.port) {
      const plain = await get(`http://${host}/`).catch((e) => ({ s: 0, h: {}, e: e.message }));
      check("plain http is sent on to https", [301, 302, 307, 308].includes(plain.s) && /^https:/.test(plain.h.location || ""), plain.e || `${plain.s} ${plain.h.location || ""}`);
    }
  }
  const at = (p) => new URL(p, base).href;
  const pages = {}, apis = {};
  for (const p of ["/", "/tech", "/guest"]) pages[p] = await get(at(p), { ca }).catch((e) => ({ s: 0, h: {}, e: e.message }));
  for (const p of ["/v1/health", "/v1/me"]) apis[p] = await get(at(p), { ca }).catch((e) => ({ s: 0, h: {}, e: e.message }));
  for (const [p, r] of Object.entries(pages)) {
    const csp = r.h["content-security-policy"] || "";
    check(`${p} loads`, r.s === 200, r.e || String(r.s));
    check(`${p}: content-security policy allows scripts from this site only and no framing`, /script-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && !/unsafe-(inline|eval)/.test(csp), csp || "missing");
  }
  for (const [p, r] of [...Object.entries(pages), ...Object.entries(apis)]) {
    const h = r.h;
    check(`${p}: nosniff, no framing, no referrer`, h["x-content-type-options"] === "nosniff" && h["x-frame-options"] === "DENY" && h["referrer-policy"] === "no-referrer");
    if (!httpOnly) check(`${p}: HSTS for a year or more`, Number((/max-age=(\d+)/.exec(h["strict-transport-security"] || "") || [0, 0])[1]) >= 31536000, h["strict-transport-security"] || "missing");
    check(`${p}: no software version given away`, !h["x-powered-by"] && !/\d/.test(h.server || ""), h["x-powered-by"] || h.server || "");
  }
  check("/v1/health answers ok", apis["/v1/health"].s === 200 && /"ok"/.test(apis["/v1/health"].b || ""));
  check("API answers are never cached", apis["/v1/health"].h["cache-control"] === "no-store" && apis["/v1/me"].h["cache-control"] === "no-store");
  check("an API request without a sign-in is refused and says nothing about the server", apis["/v1/me"].s === 401 && !/ at |\.js:\d|stack/i.test(apis["/v1/me"].b || ""));
  console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
