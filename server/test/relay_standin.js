// A stand-in for the property's site relay (MediaMTX) for the tests: all its services on one port, as when they sit
// behind one proxy. It needs the Basic sign-in maiki:<token>, and serves:
//   GET /v3/paths/list                      the streams and whether each is running (state.paths)
//   GET /<path>/index.m3u8                  a live stream's main playlist, pointing at stream.m3u8
//   GET /<path>/stream.m3u8                 the media playlist: init.mp4 and segments, plus lines a hostile box might
//                                           send (another host, a parent folder) that Maiki must never pass on
//   GET /<path>/<file>.mp4                  a segment ("SEG:<path>:<file>")
//   GET /list?path=&start=&end=             recorded spans (state.recordings[path]: [{ start, duration }])
//   GET /get?path=&start=&duration=&format  a stretch of the recording as MP4 ("MP4:<path>:<start>:<duration>")
// Every request is kept in log, so tests can check what Maiki asked for (and that it sent the password).
const http = require("http");

function relayServer({ token }) {
  const state = { paths: new Map(), recordings: new Map(), token };
  const log = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://relay");
    log.push({ method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), auth: req.headers.authorization || "" });
    if (req.headers.authorization !== "Basic " + Buffer.from(`maiki:${state.token}`).toString("base64")) { res.writeHead(401, { "www-authenticate": 'Basic realm="relay"' }); return res.end(); }
    const send = (code, type, body) => { res.writeHead(code, { "content-type": type }); res.end(body); };
    if (u.pathname === "/v3/paths/list") return send(200, "application/json", JSON.stringify({ itemCount: state.paths.size, items: [...state.paths].map(([name, v]) => ({ name, ready: !!v.ready, bytesReceived: v.bytes || 0 })) }));
    if (u.pathname === "/list") {
      const spans = state.recordings.get(u.searchParams.get("path"));
      if (!spans) return send(404, "application/json", JSON.stringify({ error: "no recordings" }));
      const a = Date.parse(u.searchParams.get("start") || ""), b = Date.parse(u.searchParams.get("end") || "");
      return send(200, "application/json", JSON.stringify(spans.filter((s) => Date.parse(s.start) + s.duration * 1000 > a && Date.parse(s.start) < b)));
    }
    if (u.pathname === "/get") {
      const p = u.searchParams.get("path");
      if (!state.recordings.has(p)) return send(404, "text/plain", "none");
      return send(200, "video/mp4", `MP4:${p}:${u.searchParams.get("start")}:${u.searchParams.get("duration")}:${u.searchParams.get("format")}`);
    }
    const m = u.pathname.match(/^\/(.+)\/([^/]+)$/);
    if (m && state.paths.get(m[1]) && state.paths.get(m[1]).ready) {
      const [, p, f] = m;
      if (f === "index.m3u8") return send(200, "application/vnd.apple.mpegurl", "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,CODECS=\"avc1.64001f\"\nstream.m3u8\n");
      if (f === "stream.m3u8") return send(200, "application/vnd.apple.mpegurl", [
        "#EXTM3U", "#EXT-X-VERSION:9", "#EXT-X-TARGETDURATION:2", "#EXT-X-MEDIA-SEQUENCE:7", '#EXT-X-MAP:URI="init.mp4"',
        "#EXTINF:2.000,", "seg7.mp4", "#EXTINF:2.000,", "seg8.mp4?x=1",
        "#EXTINF:2.000,", "http://203.0.113.9/steal.mp4", "#EXTINF:2.000,", "../other/seg1.mp4", "#EXTINF:2.000,", "/abs/seg2.mp4", "",
      ].join("\n"));
      if (/^(init|seg\d+)\.mp4$/.test(f)) return send(200, "video/mp4", `SEG:${p}:${f}`);
    }
    send(404, "text/plain", "not found");
  });
  return { server, log, state };
}

module.exports = { relayServer };
