// Asking a camera about its stream (RTSP DESCRIBE), without taking any video: does the address exist, does the camera
// accept the sign-in, and which video codec does it send. This is how "Test connection" can say exactly what is
// wrong (wrong password, wrong channel, RTSP switched off) instead of "no picture".
//
//   safety   the camera must be on the property's own network (lib/vision.js isPrivate, the same rule as snapshots);
//            the address is a literal IP or a name resolved once, connected to directly; answers are capped at
//            64 KB and 5 seconds; nothing but DESCRIBE is ever sent. Basic and Digest sign-in.
//   lockout  many cameras lock an account after a few wrong passwords: a refused sign-in stops the search at once,
//            so trying the other paths of a make never costs more than one wrong attempt.
const net = require("net");
const dns = require("dns");
const crypto = require("crypto");

const MAX = 64 * 1024;

/** Check a camera's address for RTSP and pick the IP to connect to. Throws Error(reason). */
async function resolveHost(host) {
  const h = String(host || "").trim().replace(/^\[|\]$/g, "");
  if (!h || h.length > 253 || !/^[A-Za-z0-9.:-]+$/.test(h)) throw new Error("type the camera's IP address, such as 192.168.1.64");
  let addrs;
  if (net.isIP(h)) addrs = [h];
  else { try { addrs = (await dns.promises.lookup(h, { all: true })).map((a) => a.address); } catch { throw new Error("that camera name cannot be found on the network"); } }
  const { isPrivate } = require("./vision");
  const any = process.env.MAIKI_CAMERA_ALLOW_ANY_ADDRESS === "1";
  if (!addrs.length || (!any && !addrs.every(isPrivate))) throw new Error("cameras must be on the property's own network (a private address such as 192.168.x.x or 10.x.x.x)");
  return addrs[0];
}

function digest(www, { user, pass, uri }) {
  const f = {};
  String(www).replace(/(\w+)=("([^"]*)"|([^,\s]*))/g, (_, k, _v, q, b) => { f[k.toLowerCase()] = q ?? b; return ""; });
  const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");
  const ha1 = md5(`${user}:${f.realm}:${pass}`), ha2 = md5(`DESCRIBE:${uri}`);
  const qop = f.qop ? f.qop.split(",").map((s) => s.trim()).find((q) => q === "auth") : null;
  const cnonce = crypto.randomBytes(8).toString("hex"), nc = "00000001";
  const response = qop ? md5(`${ha1}:${f.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${f.nonce}:${ha2}`);
  return `Digest username="${user}", realm="${f.realm}", nonce="${f.nonce}", uri="${uri}", response="${response}"` + (qop ? `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"` : "") + (f.opaque ? `, opaque="${f.opaque}"` : "");
}

/** One RTSP request and its answer on a connection: { status, headers, body }. */
function exchange(sock, text) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const onData = (c) => {
      buf = Buffer.concat([buf, c]);
      if (buf.length > MAX) return done(new Error("the camera's answer is too large"));
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const head = buf.slice(0, end).toString("latin1").split("\r\n");
      const m = /^RTSP\/1\.\d (\d{3})/.exec(head[0] || "");
      if (!m) return done(new Error("that port does not speak RTSP (check the RTSP port, usually 554)"));
      const headers = {};
      for (const l of head.slice(1)) { const i = l.indexOf(":"); if (i > 0) { const k = l.slice(0, i).trim().toLowerCase(); headers[k] = headers[k] ? `${headers[k]}\n${l.slice(i + 1).trim()}` : l.slice(i + 1).trim(); } }
      const len = Math.min(Number(headers["content-length"] || 0), MAX);
      if (buf.length - end - 4 < len) return;
      done(null, { status: Number(m[1]), headers, body: buf.slice(end + 4, end + 4 + len).toString("utf8") });
    };
    const onErr = (e) => done(e);
    const onEnd = () => done(new Error("the camera closed the connection"));
    function done(err, val) { sock.off("data", onData); sock.off("error", onErr); sock.off("end", onEnd); err ? reject(err) : resolve(val); }
    sock.on("data", onData); sock.on("error", onErr); sock.on("end", onEnd);
    sock.write(text);
  });
}

/** The video codec in an SDP description: "H264", "H265", "MJPEG"… or "". */
function codecOf(sdp) {
  const lines = String(sdp).split(/\r?\n/);
  let inVideo = false;
  const pts = [];
  for (const l of lines) {
    if (l.startsWith("m=")) { inVideo = l.startsWith("m=video"); if (inVideo) pts.push(...l.split(" ").slice(3)); continue; }
    if (!inVideo) continue;
    const m = /^a=rtpmap:(\d+) ([A-Za-z0-9-]+)\//.exec(l);
    if (m && pts.includes(m[1])) { const c = m[2].toUpperCase(); return c === "HEVC" ? "H265" : c === "JPEG" ? "MJPEG" : c; }
  }
  if (pts.includes("26")) return "MJPEG"; // static payload type for JPEG
  return pts.length ? "unknown" : "";
}

/**
 * Ask one address. Returns { ok: true, codec } or { ok: false, code, reason } with code one of
 * unreachable | refused | auth | not_found | not_rtsp | error.
 */
async function describe({ ip, port = 554, path, user = "", pass = "", timeout = 5000 }) {
  let address;
  try { address = await resolveHost(ip); } catch (e) { return { ok: false, code: "address", reason: e.message }; }
  const hostPart = address.includes(":") ? `[${address}]` : address;
  const uri = `rtsp://${hostPart}:${Number(port) || 554}${path}`;
  const sock = net.connect({ host: address, port: Number(port) || 554 });
  sock.setTimeout(timeout);
  let cseq = 0;
  const send = (auth) => exchange(sock, `DESCRIBE ${uri} RTSP/1.0\r\nCSeq: ${++cseq}\r\nUser-Agent: Maiki-Vision/1\r\nAccept: application/sdp\r\n${auth ? `Authorization: ${auth}\r\n` : ""}\r\n`);
  try {
    await new Promise((ok, no) => {
      sock.once("connect", ok);
      sock.once("error", no);
      sock.once("timeout", () => no(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    });
    sock.on("timeout", () => sock.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    let r = await send(null);
    if (r.status === 401 && user) {
      // a camera may offer Digest and Basic (one header each, often with different realms): answer the Digest one
      const offers = String(r.headers["www-authenticate"] || "").split("\n");
      const dig = offers.find((o) => /^\s*digest\b/i.test(o));
      const auth = dig ? digest(dig, { user, pass, uri }) : "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
      r = await send(auth);
    }
    if (r.status === 401 || r.status === 403) return { ok: false, code: "auth", reason: user ? "the camera refused the user name or password" : "the camera needs a user name and password" };
    if (r.status === 404 || r.status === 400) return { ok: false, code: "not_found", reason: "the camera has no stream at that address (check the make, channel and stream)" };
    if (r.status === 454 || r.status === 461 || r.status === 503) return { ok: false, code: "error", reason: `the camera is busy or cannot send that stream (RTSP ${r.status})` };
    if (r.status !== 200) return { ok: false, code: "error", reason: `the camera answered RTSP ${r.status}` };
    const codec = codecOf(r.body);
    if (!codec) return { ok: false, code: "not_found", reason: "the camera answered, but that address has no video" };
    return { ok: true, codec };
  } catch (e) {
    const c = e.code;
    if (c === "ECONNREFUSED") return { ok: false, code: "refused", reason: "the camera refused the connection: RTSP may be switched off, or the RTSP port is not 554" };
    if (c === "ETIMEDOUT" || c === "EHOSTUNREACH" || c === "ENETUNREACH" || c === "EHOSTDOWN") return { ok: false, code: "unreachable", reason: "the camera cannot be reached from the Maiki server" };
    if (/RTSP/.test(e.message)) return { ok: false, code: "not_rtsp", reason: e.message };
    return { ok: false, code: "error", reason: e.message };
  } finally { sock.destroy(); }
}

/**
 * Try a make's addresses in order and keep the first that works. Stops at once on a refused sign-in (lockouts) or
 * when the camera cannot be reached at all. Returns { ok, path?, codec?, code?, reason?, tried }.
 */
async function find({ ip, port, paths, user, pass, timeout }) {
  let last = { ok: false, code: "not_found", reason: "no stream address to try (type the stream path)" };
  let tried = 0;
  for (const path of paths) {
    tried++;
    const r = await describe({ ip, port, path, user, pass, timeout });
    if (r.ok) return { ...r, path, tried };
    last = r;
    if (r.code !== "not_found" && r.code !== "error") break;
  }
  return { ...last, tried };
}

module.exports = { describe, find, codecOf, resolveHost };
