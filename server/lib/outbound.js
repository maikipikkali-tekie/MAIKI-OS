// Calling other apps on the internet (integrations fetching weather, exchange rates, booking calendars, any app's
// JSON; webhooks telling team chat and accounting apps what happened). The opposite of the camera rule in
// lib/vision.js: here only PUBLIC addresses are allowed, so a connection set up in the portal can never be used to
// reach the server itself, the property's own network, or a cloud metadata address (169.254.169.254).
//
//   - the name is looked up once and the connection goes to that exact address (no second lookup to swap it)
//   - redirects are not followed (a public address could redirect to a private one)
//   - answers are capped (2 MB by default) and time out (15 s)
//   - no user name or password inside the address; https only on a real server
// MAIKI_INTEGRATIONS_ALLOW_PRIVATE=1 lifts the address rule for tests and local development only.
const dns = require("dns");
const net = require("net");
const http = require("http");
const https = require("https");

const allowPrivate = () => process.env.MAIKI_INTEGRATIONS_ALLOW_PRIVATE === "1";
const V4 = (a) => a.split(".").map(Number);

/** Is this an address on the public internet? */
function isPublic(addr) {
  if (net.isIPv4(addr)) {
    const [a, b, c] = V4(addr);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;                // this network, private, loopback, multicast, reserved
    if (a === 100 && b >= 64 && b <= 127) return false;                             // carrier-grade NAT (and Tailscale)
    if (a === 169 && b === 254) return false;                                       // link-local: cloud metadata lives here
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;                 // protocol assignments, documentation
    if (a === 198 && (b === 18 || b === 19)) return false;                          // benchmarking
    if ((a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return false; // documentation
    return true;
  }
  if (!net.isIPv6(addr)) return false;
  const v = addr.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return isPublic(mapped[1]);
  if (v === "::" || v === "::1") return false;
  if (/^f[cd]/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v)) return false;     // unique local, link-local, multicast
  if (v.startsWith("2001:db8") || v.startsWith("64:ff9b:") || v.startsWith("100::")) return false;
  return /^[23]/.test(v);                                                          // global unicast is 2000::/3
}

/** Check an address and pick the IP to connect to. Throws Error(reason) in plain words for the portal to show. */
async function resolve(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl)); } catch { throw new Error("that is not a valid web address"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("only https:// addresses");
  if (u.protocol === "http:" && !allowPrivate() && process.env.NODE_ENV === "production") throw new Error("only https:// addresses (the connection must be encrypted)");
  if (u.username || u.password) throw new Error("put passwords and tokens in their own box, not inside the address");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let addrs;
  if (net.isIP(host)) addrs = [host];
  else { try { addrs = (await dns.promises.lookup(host, { all: true })).map((a) => a.address); } catch { throw new Error(`${host} cannot be found`); } }
  if (!addrs.length) throw new Error(`${host} cannot be found`);
  if (!allowPrivate() && !addrs.every(isPublic)) throw new Error("that address is not on the public internet (local, private and cloud-internal addresses are refused)");
  return { url: u, address: addrs[0], family: net.isIPv6(addrs[0]) ? 6 : 4 };
}

const MAX = 2 * 1024 * 1024;
/**
 * One request to another app. Resolves { status, headers, body (Buffer) } for any answer, including 4xx/5xx;
 * rejects with Error(reason) when it cannot be made, is redirected, is too big or too slow.
 */
async function request(rawUrl, { method = "GET", headers = {}, body = null, maxBytes = MAX, timeoutMs = 15000 } = {}) {
  const { url, address, family } = await resolve(rawUrl);
  const lib = url.protocol === "https:" ? https : http;
  const payload = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  return new Promise((resolveP, reject) => {
    let done = false;
    const finish = (fn, v) => { if (!done) { done = true; clearTimeout(timer); fn(v); } };
    const req = lib.request({
      protocol: url.protocol, hostname: url.hostname.replace(/^\[|\]$/g, ""), port: url.port || undefined,
      path: url.pathname + url.search, method,
      // the connection goes to the address checked above, whatever the name says a moment later
      lookup: (_h, opts, cb) => (opts && opts.all ? cb(null, [{ address, family }]) : cb(null, address, family)),
      headers: { "user-agent": "MaikiOS-Integrations/1", accept: "*/*", ...headers, ...(payload ? { "content-length": payload.length } : {}) },
      agent: false,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); req.destroy(); return finish(reject, new Error(`the app answered with a redirect (${res.statusCode}): use the final address`)); }
      const chunks = []; let size = 0;
      res.on("data", (c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); return finish(reject, new Error(`the answer is larger than ${Math.round(maxBytes / 1024)} KB`)); }
        chunks.push(c);
      });
      res.on("end", () => finish(resolveP, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", (e) => finish(reject, new Error(e.code || e.message)));
    });
    const timer = setTimeout(() => { req.destroy(); finish(reject, new Error(`no answer within ${Math.round(timeoutMs / 1000)} seconds`)); }, timeoutMs);
    req.on("error", (e) => finish(reject, new Error(e.code === "ECONNREFUSED" ? "the app refused the connection" : e.code === "CERT_HAS_EXPIRED" || /certificate/i.test(e.message) ? "the app's security certificate is not valid" : e.code || e.message)));
    if (payload) req.write(payload);
    req.end();
  });
}

/** GET and read JSON; a non-2xx answer becomes an Error with the status. */
async function getJson(rawUrl, opts = {}) {
  const r = await request(rawUrl, { ...opts, headers: { accept: "application/json", ...(opts.headers || {}) } });
  if (r.status < 200 || r.status > 299) throw new Error(`the app answered ${r.status}`);
  try { return JSON.parse(r.body.toString("utf8")); } catch { throw new Error("the app's answer is not JSON"); }
}
async function getText(rawUrl, opts = {}) {
  const r = await request(rawUrl, opts);
  if (r.status < 200 || r.status > 299) throw new Error(`the app answered ${r.status}`);
  return r.body.toString("utf8");
}

module.exports = { isPublic, resolve, request, getJson, getText };
