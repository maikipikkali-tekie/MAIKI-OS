// A stand-in IP camera for the tests: answers RTSP DESCRIBE like a Hikvision or Dahua does. It asks for Digest
// sign-in (realm, nonce, qop=auth), checks the answer properly, says 404 for a path it has no stream on, and sends
// an SDP description naming the stream's codec. Every request is kept in log, and failed sign-ins are counted (a
// real camera locks the account after a few).
//   streams: { "/Streaming/Channels/101": "H264", … }   auth: "digest" | "basic" | "none"
const net = require("net");
const crypto = require("crypto");

const SDP = (codec) => {
  const map = { H264: "96 H264/90000", H265: "96 H265/90000", MJPEG: null };
  const v = codec === "MJPEG" ? "m=video 0 RTP/AVP 26" : `m=video 0 RTP/AVP 96\r\na=rtpmap:${map[codec] || "96 H264/90000"}`;
  return `v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\ns=Media Presentation\r\nt=0 0\r\n${v}\r\na=control:trackID=1\r\nm=audio 0 RTP/AVP 0\r\na=rtpmap:0 PCMU/8000\r\n`;
};
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");

function cameraServer({ user = "viewer", pass = "secret", streams = {}, auth = "digest" } = {}) {
  const state = { user, pass, streams, auth, failedLogins: 0, nonce: crypto.randomBytes(8).toString("hex") };
  const log = [];
  const server = net.createServer((sock) => {
    let buf = "";
    sock.on("data", (c) => {
      buf += c.toString("latin1");
      let end;
      while ((end = buf.indexOf("\r\n\r\n")) >= 0) {
        const head = buf.slice(0, end).split("\r\n"); buf = buf.slice(end + 4);
        const [method, uri] = head[0].split(" ");
        const h = {}; for (const l of head.slice(1)) { const i = l.indexOf(":"); if (i > 0) h[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); }
        const cseq = h.cseq || "0";
        const reply = (code, text, extra = "", body = "") => sock.write(`RTSP/1.0 ${code} ${text}\r\nCSeq: ${cseq}\r\n${extra}${body ? `Content-Type: application/sdp\r\nContent-Length: ${Buffer.byteLength(body)}\r\n` : ""}\r\n${body}`);
        let path = ""; try { const u = new URL(uri); path = u.pathname + u.search; } catch { /* bad */ }
        log.push({ method, path, auth: h.authorization || "" });
        if (method !== "DESCRIBE") { reply(405, "Method Not Allowed"); continue; }
        // sign-in first (real cameras ask before saying whether the path exists)
        if (state.auth !== "none") {
          const a = h.authorization || "";
          let ok = false;
          if (state.auth === "basic") ok = a === "Basic " + Buffer.from(`${state.user}:${state.pass}`).toString("base64");
          else if (/^Digest /.test(a)) {
            const f = {}; a.replace(/(\w+)="?([^",]*)"?/g, (_, k, v) => { f[k] = v; return ""; });
            const ha1 = md5(`${state.user}:cam:${state.pass}`), ha2 = md5(`DESCRIBE:${f.uri}`);
            const want = md5(`${ha1}:${f.nonce}:${f.nc}:${f.cnonce}:${f.qop}:${ha2}`);
            ok = f.username === state.user && f.nonce === state.nonce && f.response === want && f.uri === uri;
          }
          if (!ok) {
            if (a) state.failedLogins++;
            reply(401, "Unauthorized", state.auth === "basic" ? 'WWW-Authenticate: Basic realm="cam"\r\n' : `WWW-Authenticate: Digest realm="cam", nonce="${state.nonce}", qop="auth"\r\nWWW-Authenticate: Basic realm="cam"\r\n`);
            continue;
          }
        }
        const codec = state.streams[path];
        if (!codec) { reply(404, "Not Found"); continue; }
        reply(200, "OK", `Content-Base: ${uri}/\r\n`, SDP(codec));
      }
    });
    sock.on("error", () => {});
  });
  return { server, log, state };
}

module.exports = { cameraServer };
