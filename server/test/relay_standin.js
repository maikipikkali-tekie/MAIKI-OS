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
// state.v123 = true acts like MediaMTX 1.23: status says "online"/"inboundBytes"; a new viewer's index.m3u8 is first
// redirected to "?cookieCheck=1", then every playlist and file is named "<file>?session=<id>" and refused without it.
// state.redirect = "<location>" answers index.m3u8 with that redirect instead (a box trying to send Maiki elsewhere).
// Streams set up through the API, as MediaMTX 1.23 does them (checked against the real one):
//   GET /v3/config/paths/list, POST add|replace/<name>, PATCH patch/<name>, DELETE delete/<name>   (state.config)
//   GET /v3/paths/get/<name>                 status with tracks2 [{ codec, codecProps: { width, height } }]
// The relay hides sign-ins when it shows its settings (rtsp://<redacted>:<redacted>@…), refuses unknown fields and a
// second add of the same name. A configured stream is running when its source (sign-in included) is one of
// state.cameraFeeds (Map source -> { codec, width, height }): the stand-in for a camera the relay can open.
const http = require("http");
const CONF_KEYS = new Set(["source", "rtspTransport", "sourceOnDemand", "record", "recordDeleteAfter"]);
// MediaMTX writes durations back in whole days where it can ("336h" -> "14d"), as the real one does
const tidy = (c) => { const m = /^(\d+)h$/.exec(String(c.recordDeleteAfter || "")); return m && Number(m[1]) % 24 === 0 ? { ...c, recordDeleteAfter: `${Number(m[1]) / 24}d` } : c; };
const redact = (s) => String(s || "").replace(/^(rtsps?:\/\/)([^@/]*)@/i, (all, p, cred) => `${p}${cred.includes(":") ? "<redacted>:<redacted>" : "<redacted>"}@`);

function relayServer({ token }) {
  const state = { paths: new Map(), recordings: new Map(), token, v123: false, redirect: "", sessions: new Set(), config: new Map(), cameraFeeds: new Map() };
  const log = [];
  const feedOf = (name) => { const c = state.config.get(name); return c ? state.cameraFeeds.get(c.source) || null : null; };
  // every stream: hand-made ones (state.paths) and those set up through the API (running when the relay can open them)
  const allPaths = () => new Map([...state.paths, ...[...state.config.keys()].map((n) => [n, { ready: !!feedOf(n), bytes: feedOf(n) ? 5000 : 0 }])]);
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://relay");
    const raw = await new Promise((ok) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => ok(Buffer.concat(c).toString())); });
    log.push({ method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), auth: req.headers.authorization || "", body: raw });
    if (req.headers.authorization !== "Basic " + Buffer.from(`maiki:${state.token}`).toString("base64")) { res.writeHead(401, { "www-authenticate": 'Basic realm="relay"' }); return res.end(); }
    const send = (code, type, body) => { res.writeHead(code, { "content-type": type }); res.end(body); };
    const js = (code, o) => send(code, "application/json", JSON.stringify(o));
    const cm = u.pathname.match(/^\/v3\/config\/paths\/(list|get|add|replace|patch|delete)(?:\/(.+))?$/);
    if (cm) {
      const [, op, name] = cm;
      if (op === "list") return js(200, { itemCount: state.config.size, items: [...state.config].map(([n, c]) => ({ name: n, ...c, source: redact(c.source) })) });
      if (!name) return js(404, { status: "error", error: "path not found" });
      if (op === "get") return state.config.has(name) ? js(200, { name, ...state.config.get(name), source: redact(state.config.get(name).source) }) : js(404, { status: "error", error: "path not found" });
      if (op === "delete") { if (!state.config.delete(name)) return js(404, { status: "error", error: "path not found" }); return js(200, { status: "ok" }); }
      let body; try { body = JSON.parse(raw || "{}"); } catch { return js(400, { status: "error", error: "invalid JSON" }); }
      const bad = Object.keys(body).find((k) => !CONF_KEYS.has(k));
      if (bad) return js(400, { status: "error", error: `json: unknown field "${bad}"` });
      if (op === "add") { if (state.config.has(name)) return js(400, { status: "error", error: "path already exists" }); state.config.set(name, tidy({ sourceOnDemand: false, record: false, rtspTransport: "automatic", recordDeleteAfter: "30d", ...body })); return js(200, { status: "ok" }); }
      // the real relay's replace also creates a stream that is not there yet
      if (!state.config.has(name) && op !== "replace") return js(404, { status: "error", error: "path not found" });
      state.config.set(name, tidy(op === "replace" ? { sourceOnDemand: false, record: false, rtspTransport: "automatic", recordDeleteAfter: "30d", ...body } : { ...state.config.get(name), ...body }));
      return js(200, { status: "ok" });
    }
    const gm = u.pathname.match(/^\/v3\/paths\/get\/(.+)$/);
    if (gm) {
      const p = allPaths().get(gm[1]);
      if (!p) return js(404, { status: "error", error: "path not found" });
      const f = feedOf(gm[1]) || (p.ready ? { codec: "H264", width: 1280, height: 720 } : null);
      return js(200, { name: gm[1], ready: !!p.ready, online: !!p.ready, inboundBytes: p.bytes || 0, tracks: f ? [f.codec] : [], tracks2: f ? [{ codec: f.codec, codecProps: { width: f.width, height: f.height } }] : [] });
    }
    if (u.pathname === "/v3/paths/list") { const all = allPaths(); return send(200, "application/json", JSON.stringify({ itemCount: all.size, items: [...all].map(([name, v]) => (state.v123 ? { name, online: !!v.ready, available: !!v.ready, inboundBytes: v.bytes || 0 } : { name, ready: !!v.ready, bytesReceived: v.bytes || 0 })) })); }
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
      if (f === "index.m3u8" && state.redirect) { res.writeHead(302, { location: state.redirect }); return res.end(); }
      if (state.v123) {
        if (f === "index.m3u8" && !u.searchParams.get("session")) {
          if (u.searchParams.get("cookieCheck") !== "1") { res.writeHead(302, { location: `/${p}/index.m3u8?cookieCheck=1` }); return res.end(); }
          const id = `5e55${state.sessions.size}-0000-4000-8000-000000000000`;
          state.sessions.add(id);
          return send(200, "application/vnd.apple.mpegurl", `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,CODECS="avc1.64001f"\nstream.m3u8?session=${id}\n`);
        }
        const id = u.searchParams.get("session");
        if (!state.sessions.has(id)) return send(401, "application/json", JSON.stringify({ status: "error", error: "session not found" }));
        if (f === "stream.m3u8") return send(200, "application/vnd.apple.mpegurl", [
          "#EXTM3U", "#EXT-X-VERSION:10", "#EXT-X-TARGETDURATION:1", "#EXT-X-MEDIA-SEQUENCE:7", `#EXT-X-MAP:URI="init.mp4?session=${id}"`,
          "#EXTINF:1.000,", `seg7.mp4?session=${id}`, `#EXT-X-PART:DURATION=0.2,URI="part35.mp4?session=${id}",INDEPENDENT=YES`, "",
        ].join("\n"));
        if (/^(init|seg\d+|part\d+)\.mp4$/.test(f)) return send(200, "video/mp4", `SEG:${p}:${f}:${id}`);
      }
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
