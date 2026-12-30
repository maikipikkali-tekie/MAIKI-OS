// Maiki Vision, next parts: the site relay (the property's video box), live video, recordings and playback, events
// reported by the box with their clips, and camera health that raises tickets.
//   - the relay's address must be on the property's own network, and its address and password never come back out;
//   - live video and recordings reach a browser only as short-lived signed links, checked on every playlist refresh,
//     and a playlist from the box is rewritten so it can only ever name files of that one stream;
//   - every live view, playback and clip is logged (who, which camera, which moment);
//   - the box's reports must be signed with its password, fresh, and are never accepted twice;
//   - a clip put on a ticket can be watched by whoever may see that ticket (a dispatched technician), never the cameras;
//   - a stream that stops, a camera that stops recording, a full disk or a covered camera become events and a ticket.
// A stand-in relay on this machine plays the box (test/relay_standin.js; loopback is allowed for this test only).
// Usage: node --no-warnings test/test_vision2.js
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const { relayServer } = require("./relay_standin");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4500, RELAY_PORT = 4501;
const DBENV = TD.fresh("test_vision2");
const ENV = { ...process.env, ...DBENV, PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  MAIKI_MEDIA_DEMO: "0", MAIKI_VISION_SIM_OUTAGES: "0", MAIKI_VISION_BACKFILL_HOURS: "2", MAIKI_VISION_INTERVAL_MS: "1000", MAIKI_CAMERA_ALLOW_LOOPBACK: "1", MAIKI_PUSH: "off", MAIKI_PAYMENT_SIMULATOR: "0",
  MAIKI_RECORDING_STALE_MIN: "10" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token, headers = {}) => new Promise((resolve, reject) => {
  const data = body == null ? null : typeof body === "string" ? body : JSON.stringify(body);
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { const b = Buffer.concat(ch); let j = {}; try { j = JSON.parse(b.toString() || "{}"); } catch {} resolve({ s: res.statusCode, j, b, h: res.headers }); }); });
  r.on("error", reject); if (data) r.write(data); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(250); } return null; };
const K = "/v1/properties/prop_kilimani";
const TOKEN = "relay-password-0123456789";
const RELAY_URL = `http://127.0.0.1:${RELAY_PORT}`;
const box = relayServer({ token: TOKEN });
let srv;

(async () => {
  await new Promise((r) => box.server.listen(RELAY_PORT, "127.0.0.1", r));
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  await sleep(1200);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), joel = await tok("u_technician");

  // ================= the site relay: set up, checked, never shown
  let r = await call("GET", `${K}/vision/relay`, null, sup);
  T("no relay yet: on a development machine the cameras are simulated", r.s === 200 && r.j.relay.configured === false && r.j.relay.simulated === true, JSON.stringify(r.j).slice(0, 200));
  T("a manager cannot see or change the relay (setup only)", (await call("GET", `${K}/vision/relay`, null, mgr)).s === 403 && (await call("POST", `${K}/vision/relay`, { url: RELAY_URL, token: TOKEN }, mgr)).s === 403);
  r = await call("POST", `${K}/vision/relay`, { url: "http://8.8.8.8", token: TOKEN }, sup);
  T("a relay on the public internet is refused", r.s === 400 && /own network/.test(r.j.detail || ""), JSON.stringify(r.j));
  T("...so is cloud metadata (169.254.x)", (await call("POST", `${K}/vision/relay`, { url: "http://169.254.169.254", token: TOKEN }, sup)).s === 400);
  T("...an address with a path, or with a password in it", (await call("POST", `${K}/vision/relay`, { url: `${RELAY_URL}/v3/`, token: TOKEN }, sup)).s === 400 && (await call("POST", `${K}/vision/relay`, { url: `http://maiki:x@127.0.0.1:${RELAY_PORT}`, token: TOKEN }, sup)).s === 400);
  T("...and a short password", (await call("POST", `${K}/vision/relay`, { url: RELAY_URL, token: "short" }, sup)).s === 400);
  r = await call("POST", `${K}/vision/relay/test`, { url: RELAY_URL, token: "wrong-password-0123456789" }, sup);
  T("testing with the wrong password says so", r.s === 200 && r.j.ok === false && /password/.test(r.j.reason || ""), JSON.stringify(r.j));
  box.state.paths.set("gate", { ready: true, bytes: 1000 });
  box.state.paths.set("lobby", { ready: true, bytes: 1000 });
  r = await call("POST", `${K}/vision/relay/test`, { url: RELAY_URL, token: TOKEN }, sup);
  T("testing with the right one lists the box's streams", r.s === 200 && r.j.ok === true && r.j.streams.map((s) => s.name).sort().join() === "gate,lobby", JSON.stringify(r.j));
  r = await call("POST", `${K}/vision/relay`, { url: RELAY_URL, token: TOKEN }, sup);
  T("the admin saves the relay", r.s === 200 && r.j.relay.configured === true && r.j.relay.hasPassword === true && r.j.relay.host === `127.0.0.1:${RELAY_PORT}`, JSON.stringify(r.j));
  r = await call("GET", `${K}/vision/relay`, null, sup);
  T("its password never comes back out", !JSON.stringify(r.j).includes(TOKEN) && !/sealed/.test(JSON.stringify(r.j)));
  r = await call("POST", `${K}/vision/relay`, { url: "http://127.0.0.2:4501" }, sup);
  T("a new address without retyping the password is refused (the password is never sent to another box)", r.s === 400 && /password again/.test(r.j.detail || ""), JSON.stringify(r.j));
  const before = box.log.length;
  r = await call("POST", `${K}/vision/relay/test`, { url: `http://localhost:${RELAY_PORT}` }, sup);
  T("testing another address does not send the saved password to it", r.j.ok === false && box.log.slice(before).every((l) => l.auth === ""), JSON.stringify(r.j));
  const tested = box.log.filter((l) => l.path === "/v3/paths/list");
  T("Maiki signs in to the relay with its password", tested.length >= 2 && tested[tested.length - 1].auth === "Basic " + Buffer.from(`maiki:${TOKEN}`).toString("base64"));

  // ================= cameras on the relay
  r = await call("POST", `${K}/vision/cameras`, { name: "Main gate", zone: "gate", streamPath: "gate", recording: "motion", retentionDays: 14 }, sup);
  const gate = r.j.camera;
  T("a camera on the relay needs only its stream name", r.s === 201 && gate && gate.streamPath === "gate" && gate.live === true, JSON.stringify(r.j));
  T("a stream name with odd characters is refused", (await call("POST", `${K}/vision/cameras`, { name: "X", zone: "gate", streamPath: "../etc" }, sup)).s === 400);
  T("two cameras cannot share one stream", (await call("POST", `${K}/vision/cameras`, { name: "Gate 2", zone: "gate", streamPath: "gate" }, sup)).s === 409);
  T("a camera needs a snapshot address or a stream", (await call("POST", `${K}/vision/cameras`, { name: "Nothing", zone: "gate" }, sup)).s === 400);
  r = await call("POST", `${K}/vision/cameras`, { name: "Lobby", zone: "lobby", streamPath: "lobby", recording: "motion", retentionDays: 30 }, sup);
  const lobby = r.j.camera;
  const ov = (await call("GET", `${K}/vision`, null, mgr)).j;
  const sim = ov.cameras.find((c) => c.source === "simulated");
  T("the cameras list shows which cameras have live video", ov.cameras.find((c) => c.id === gate.id).live === true && sim.live === true);
  r = await until(async () => { const o = (await call("GET", `${K}/vision`, null, mgr)).j; const g = o.cameras.find((c) => c.id === gate.id); return g && g.status === "online" ? g : null; });
  T("the relay says the gate stream is running: the camera is online", !!r);

  // ================= live video
  r = await call("GET", `/v1/vision/cameras/${sim.id}/live`, null, mgr);
  T("a simulated camera plays as drawn pictures (2 a second)", r.s === 200 && r.j.kind === "sim" && r.j.fps === 2);
  r = await call("GET", `/v1/vision/cameras/${gate.id}/live`, null, mgr);
  const liveUrl = r.j.url;
  T("a relay camera plays as live video through a signed link", r.s === 200 && r.j.kind === "hls" && /^\/v1\/vision\/stream\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(liveUrl || ""), JSON.stringify(r.j));
  T("front desk cannot watch live", (await call("GET", `/v1/vision/cameras/${gate.id}/live`, null, front)).s === 403);
  T("a technician cannot", [403, 404].includes((await call("GET", `/v1/vision/cameras/${gate.id}/live`, null, joel)).s));
  r = await call("GET", liveUrl);
  const master = r.b.toString();
  T("the link plays without a sign-in (a <video> sends none)", r.s === 200 && /mpegurl/.test(r.h["content-type"] || "") && master.startsWith("#EXTM3U"), `${r.s} ${master.slice(0, 80)}`);
  T("...served sandboxed and never cached", /sandbox/.test(r.h["content-security-policy"] || "") && r.h["cache-control"] === "no-store");
  const mediaUrl = master.split("\n").find((l) => l.startsWith("/v1/vision/stream/"));
  T("the box's playlist is rewritten: each file it names becomes another signed link", !!mediaUrl && !master.includes("stream.m3u8"));
  r = await call("GET", mediaUrl);
  const pl = r.b.toString();
  const links = pl.split("\n").filter((l) => l.startsWith("/v1/vision/stream/"));
  T("the media playlist: init file and its segments, all as signed links", r.s === 200 && /#EXT-X-MAP:URI="\/v1\/vision\/stream\//.test(pl) && links.length === 2, pl.slice(0, 400));
  T("...and what the box should not name (another host, a parent folder, an absolute path) is dropped", !/203\.0\.113|\.\.\/|\/abs\//.test(pl) && (pl.match(/#removed/g) || []).length === 3);
  await call("GET", `${mediaUrl}?_HLS_msn=9&_HLS_part=1&path=../x&evil=1`);
  const asked = box.log.filter((l) => l.path === "/gate/stream.m3u8").pop();
  T("a low-latency player's 'wait for part' request reaches the box, and nothing else of its query", asked && asked.query._HLS_msn === "9" && asked.query._HLS_part === "1" && !("evil" in asked.query) && !("path" in asked.query), JSON.stringify(asked && asked.query));
  r = await call("GET", links[0]);
  T("a segment comes through from the box", r.s === 200 && r.b.toString() === "SEG:gate:seg7.mp4" && r.h["content-type"] === "video/mp4", r.b.toString().slice(0, 80));
  const [body, sig] = liveUrl.split("/").pop().split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), s: "lobby" })).toString("base64url");
  T("a link changed to another stream is refused", (await call("GET", `/v1/vision/stream/${forged}.${sig}`)).s === 403);
  T("a made-up link is refused", (await call("GET", "/v1/vision/stream/abc.def")).s === 403);
  const segPayload = JSON.parse(Buffer.from(links[0].split("/").pop().split(".")[0], "base64url").toString());
  T("segment links are short-lived (minutes), playlist links last the viewing", segPayload.e - Date.now() <= 3 * 60000 + 2000 && JSON.parse(Buffer.from(body, "base64url").toString()).e - Date.now() > 20 * 60000);
  T("links carry no relay address or password", !/127\.0\.0\.1|relay-password/.test(Buffer.from(body, "base64url").toString()));
  r = await call("GET", `${K}/vision/views`, null, sup);
  T("live watching is in the viewing log", (r.j.views || []).some((v) => v.cameraId === gate.id && v.userId === "u_manager" && v.kind === "live"));

  // ================= MediaMTX 1.23: a cookie check first, then a viewer session on every file
  box.state.v123 = true;
  const payOf = (l) => JSON.parse(Buffer.from(l.split("/").pop().split("?")[0].split(".")[0], "base64url").toString());
  r = await call("POST", `${K}/vision/relay/test`, { url: RELAY_URL, token: TOKEN }, sup);
  T("MediaMTX 1.23: its status ('online', 'inboundBytes') still shows the streams running", r.j.ok === true && r.j.streams.length === 2 && r.j.streams.every((s) => s.ready === true), JSON.stringify(r.j.streams));
  r = await call("GET", liveUrl);
  const master2 = r.b.toString();
  const media2 = master2.split("\n").find((l) => l.startsWith("/v1/vision/stream/"));
  T("...its redirect to the same playlist ('cookieCheck=1') is followed once", r.s === 200 && !!media2 && box.log.some((l) => l.path === "/gate/index.m3u8" && l.query.cookieCheck === "1"), `${r.s} ${master2.slice(0, 120)}`);
  const sess = media2 && payOf(media2).q;
  T("...its viewer session travels inside the signed link, not in the address", /^5e55/.test(sess || "") && !media2.includes("session"), media2);
  r = await call("GET", `${media2}?session=someone-elses-session&_HLS_msn=3`);
  const pl2 = r.b.toString();
  const asked2 = box.log.filter((l) => l.path === "/gate/stream.m3u8").pop();
  T("...the box gets the session from the link; one in the browser's query is ignored", r.s === 200 && asked2.query.session === sess && asked2.query._HLS_msn === "3", `${r.s} ${JSON.stringify(asked2 && asked2.query)}`);
  const init2 = (pl2.match(/#EXT-X-MAP:URI="([^"]+)"/) || [])[1], part2 = (pl2.match(/#EXT-X-PART:[^\n]*URI="([^"]+)"/) || [])[1];
  const seg2 = pl2.split("\n").find((l) => l.startsWith("/v1/vision/stream/"));
  T("...init, segment and part are all signed links that keep the session", [init2, seg2, part2].every((l) => l && l.startsWith("/v1/vision/stream/") && payOf(l).q === sess), pl2);
  r = await call("GET", seg2);
  T("...and the segment comes through", r.s === 200 && r.b.toString() === `SEG:gate:seg7.mp4:${sess}`, r.b.toString().slice(0, 80));
  box.state.v123 = false;
  for (const [what, loc] of [["another host", "http://203.0.113.9/gate/index.m3u8?cookieCheck=1"], ["another stream", "/lobby/index.m3u8?cookieCheck=1"], ["the same playlist with another query", "/gate/index.m3u8?go=elsewhere"]]) {
    box.state.redirect = loc;
    const n = box.log.length;
    r = await call("GET", liveUrl);
    T(`a redirect to ${what} is refused and not followed`, r.s === 502 && box.log.slice(n).length === 1, `${r.s} ${box.log.slice(n).map((l) => l.path).join()}`);
  }
  box.state.redirect = "";

  // ================= recordings and playback
  const now = Date.now();
  box.state.recordings.set("gate", [{ start: new Date(now - 3 * 3600000).toISOString(), duration: 1800 }, { start: new Date(now - 3600000).toISOString(), duration: 600 }]);
  // the local (Nairobi, UTC+3) day the first recording was made on: just after midnight that is still yesterday
  const firstRec = now - 3 * 3600000, TZ = 3 * 3600000;
  const day = new Date(firstRec + TZ).toISOString().slice(0, 10);
  r = await call("GET", `/v1/vision/cameras/${gate.id}/recordings?day=${day}`, null, mgr);
  T("today's recordings from the box", r.s === 200 && r.j.spans.length >= 1 && r.j.retentionDays === 14 && r.j.recorded === true, JSON.stringify(r.j).slice(0, 300));
  r = await call("GET", `/v1/vision/cameras/${sim.id}/recordings?day=${day}`, null, mgr);
  T("a simulated camera has recorded all day so far", r.s === 200 && r.j.simulated === true && r.j.spans.length >= 1 && r.j.spans.reduce((s, x) => s + x.secs, 0) > 0);
  T("a day in the future is refused", (await call("GET", `/v1/vision/cameras/${gate.id}/recordings?day=2999-01-01`, null, mgr)).s === 400);
  T("a day older than the camera keeps is not found", (await call("GET", `/v1/vision/cameras/${gate.id}/recordings?day=${new Date(now - 20 * 86400000).toISOString().slice(0, 10)}`, null, mgr)).s === 404);
  T("a bad day is refused", (await call("GET", `/v1/vision/cameras/${gate.id}/recordings?day=yesterday`, null, mgr)).s === 400);
  const at = new Date(now - 3 * 3600000 + 60000).toISOString();
  r = await call("GET", `/v1/vision/cameras/${gate.id}/playback?start=${encodeURIComponent(at)}&secs=60`, null, mgr);
  T("playing back a recording gives a signed video link", r.s === 200 && r.j.kind === "mp4" && /^\/v1\/vision\/clip\//.test(r.j.url || ""), JSON.stringify(r.j));
  const clipRes = await call("GET", r.j.url);
  T("...which plays the stretch asked for, as MP4 from the box", clipRes.s === 200 && clipRes.h["content-type"] === "video/mp4" && clipRes.b.toString() === `MP4:gate:${at}:60:mp4`, clipRes.b.toString());
  T("more than 15 minutes at once is refused", (await call("GET", `/v1/vision/cameras/${gate.id}/playback?start=${encodeURIComponent(at)}&secs=901`, null, mgr)).s === 400);
  T("the future cannot be played back", (await call("GET", `/v1/vision/cameras/${gate.id}/playback?start=${encodeURIComponent(new Date(now + 3600000).toISOString())}`, null, mgr)).s === 400);
  T("nor beyond what the camera keeps", (await call("GET", `/v1/vision/cameras/${gate.id}/playback?start=${encodeURIComponent(new Date(now - 15 * 86400000).toISOString())}`, null, mgr)).s === 404);
  T("front desk cannot play back", (await call("GET", `/v1/vision/cameras/${gate.id}/playback?start=${encodeURIComponent(at)}`, null, front)).s === 403);
  r = await call("GET", `/v1/vision/cameras/${sim.id}/playback?start=${encodeURIComponent(at)}&secs=30`, null, mgr);
  T("a simulated camera plays back as drawn pictures", r.s === 200 && r.j.kind === "sim");
  r = await call("GET", `/v1/vision/cameras/${sim.id}/frame?at=${encodeURIComponent(at)}`, null, mgr);
  T("...any past moment can be drawn", r.s === 200 && /<svg/.test(r.b.toString()) && /sandbox/.test(r.h["content-security-policy"] || ""));
  T("...but not the future", (await call("GET", `/v1/vision/cameras/${sim.id}/frame?at=${encodeURIComponent(new Date(now + 3600000).toISOString())}`, null, mgr)).s === 400);
  T("a relay camera's past is played as video, not pictures", (await call("GET", `/v1/vision/cameras/${gate.id}/frame?at=${encodeURIComponent(at)}`, null, mgr)).s === 404);
  r = await call("GET", `${K}/vision/views`, null, sup);
  const pb = (r.j.views || []).find((v) => v.cameraId === gate.id && v.kind === "playback");
  T("playback is logged with the moment watched", !!pb && Math.abs(Date.parse(pb.atTime) - Date.parse(at)) < 1000, JSON.stringify(pb));
  r = await call("GET", "/v1/audit-log?action=vision.playback_viewed", null, sup);
  T("...and audited", (r.j.entries || []).length > 0);

  // ================= reports from the box
  const report = async (obj, { ts = Math.floor(Date.now() / 1000), key = TOKEN, raw } = {}) => {
    const b = raw || JSON.stringify(obj);
    const s = crypto.createHmac("sha256", key).update(`${ts}.${b}`).digest("hex");
    return { r: await call("POST", "/v1/vision/relay/prop_kilimani/report", b, null, { "x-maiki-timestamp": String(ts), "x-maiki-signature": s }), b, ts, s };
  };
  const evAt = new Date(Date.now() - 120000).toISOString();
  let rep = await report({ events: [{ id: "box-1", camera: "gate", kind: "person", at: evAt, detail: "Person at the gate" }, { id: "box-2", camera: "nope", kind: "motion", at: evAt }, { id: "box-3", camera: "gate", kind: "explode", at: evAt }] });
  T("a signed report from the box is taken in", rep.r.s === 200 && rep.r.j.accepted === 1 && rep.r.j.ignored === 2, JSON.stringify(rep.r.j));
  const again = await call("POST", "/v1/vision/relay/prop_kilimani/report", rep.b, null, { "x-maiki-timestamp": String(rep.ts), "x-maiki-signature": rep.s });
  T("the same report sent again is refused (replay)", again.s === 401, `${again.s} ${again.b}`);
  rep = await report({ events: [] }, { key: "not-the-password-000000" });
  T("a report signed with the wrong password is refused", rep.r.s === 401, `${rep.r.s} ${rep.r.b}`);
  T("an old report is refused (more than 5 minutes)", (await report({ events: [] }, { ts: Math.floor(Date.now() / 1000) - 600 })).r.s === 401);
  T("an unsigned report is refused", (await call("POST", "/v1/vision/relay/prop_kilimani/report", { events: [] })).s === 401);
  T("a report for a property with no relay is refused", (await call("POST", "/v1/vision/relay/prop_other/report", "{}", null, { "x-maiki-timestamp": String(Math.floor(Date.now() / 1000)), "x-maiki-signature": "00" })).s === 401);
  rep = await report({ events: [{ id: "box-1", camera: "gate", kind: "person", at: evAt }] });
  T("an event the box already sent (same id) is kept once", rep.r.s === 200 && rep.r.j.duplicate === 1 && rep.r.j.accepted === 0, JSON.stringify(rep.r.j));
  rep = await report({ events: [{ id: "box-old", camera: "gate", kind: "motion", at: new Date(Date.now() - 3 * 86400000).toISOString() }] });
  T("an event dated days away is ignored", rep.r.j.ignored === 1);
  r = await call("GET", `${K}/vision/events?camera=${gate.id}&kind=person`, null, mgr);
  const personEv = (r.j.events || [])[0];
  T("the box's event is in the list with its detail and a clip", !!personEv && personEv.detail === "Person at the gate" && personEv.hasClip === true, JSON.stringify(r.j.events).slice(0, 300));
  r = await call("GET", "/v1/audit-log?action=vision.relay_report_refused", null, sup);
  T("refused reports are audited", (r.j.entries || []).length >= 3);
  rep = await report({ events: [{ id: "box-t1", camera: "lobby", kind: "tamper", at: new Date().toISOString() }] });
  r = await call("GET", `${K}/vision/events?kind=tamper`, null, mgr);
  const tamper = (r.j.events || [])[0];
  T("a covered camera is a critical event", rep.r.j.accepted === 1 && tamper && tamper.severity === "critical" && tamper.detail === "Camera covered, moved or blinded");
  r = await call("GET", `${K}/tickets?limit=100`, null, sup);
  const auto = (r.j.tickets || []).find((t) => /tampered/.test(t.title));
  T("...and raises a CCTV ticket straight away", !!auto, JSON.stringify((r.j.tickets || []).map((t) => t.title)));
  rep = await report({ diskPct: 87 });
  r = await call("GET", `${K}/vision/events?kind=storage`, null, mgr);
  T("the box's disk at 87% is a warning", rep.r.s === 200 && (r.j.events || []).length === 1 && r.j.events[0].severity === "warning" && /87%/.test(r.j.events[0].detail));
  await report({ diskPct: 88 });
  T("...said once, not on every report", (await call("GET", `${K}/vision/events?kind=storage`, null, mgr)).j.events.length === 1);
  await report({ diskPct: 96 });
  r = await call("GET", `${K}/vision/events?kind=storage`, null, mgr);
  T("at 96% it is critical", r.j.events.length === 2 && r.j.events[0].severity === "critical");
  r = await call("GET", `${K}/vision/relay`, null, sup);
  T("the relay shows its disk use and last report", r.j.relay.diskPct === 96 && !!r.j.relay.reportedAt);

  // ================= the real reporter (deploy/relay-reporter.js), password read from a file
  const fs = require("fs");
  const os = require("os");
  const pwFile = path.join(os.tmpdir(), `maiki-relay-pw-${process.pid}`);
  fs.writeFileSync(pwFile, TOKEN + "\n");
  const REPORTER = path.join(ROOT, "..", "deploy", "relay-reporter.js");
  const repEnv = { ...process.env, MAIKI_URL: `http://127.0.0.1:${PORT}`, MAIKI_PROPERTY: "prop_kilimani", RELAY_PASSWORD: "", RECORDINGS_DIR: ROOT, EVENTS_PORT: "4514" };
  const lastReport = (await call("GET", `${K}/vision/relay`, null, sup)).j.relay.reportedAt;
  const reporter = spawn("node", [REPORTER], { env: { ...repEnv, RELAY_PASSWORD_FILE: pwFile }, stdio: process.env.SHOW ? "inherit" : "ignore" });
  const fresh = await until(async () => { const x = (await call("GET", `${K}/vision/relay`, null, sup)).j.relay; return x.reportedAt !== lastReport && x.diskPct !== 96 ? x : null; });
  T("the reporter reads its password from a file and sends the disk use at start", !!fresh && Number.isFinite(fresh.diskPct), JSON.stringify(fresh));
  const posted = await until(async () => { try { return await new Promise((ok, no) => { const q = http.request({ host: "127.0.0.1", port: 4514, path: "/event", method: "POST", headers: { "content-type": "application/json" } }, (s) => { s.resume(); ok(s.statusCode === 202); }); q.on("error", no); q.end(JSON.stringify({ camera: "gate", kind: "line", id: "rep-line-1", detail: "Crossed the gate line" })); }); } catch { return false; } }, 5000);
  const lineEv = posted && await until(async () => ((await call("GET", `${K}/vision/events?camera=${gate.id}&kind=line`, null, mgr)).j.events || []).find((e) => e.detail === "Crossed the gate line"), 12000);
  T("...and passes on a camera event posted to it on this machine", !!posted && !!lineEv);
  const getLocal = (port, p) => new Promise((ok) => { http.get({ host: "127.0.0.1", port, path: p }, (s) => { let t = ""; s.on("data", (c) => (t += c)); s.on("end", () => ok({ s: s.statusCode, t })); }).on("error", () => ok({ s: 0, t: "" })); });
  T("...and its health check is good once a report got through", (await getLocal(4514, "/health")).s === 200);
  reporter.kill("SIGKILL");
  // A reporter whose server refuses it: it addresses the server by MAIKI_HOST and its health check says so.
  const seen = [];
  const refuser = http.createServer((q, s) => { seen.push(q.headers.host); q.resume(); s.writeHead(503); s.end(); }).listen(4540);
  const sad = spawn("node", [REPORTER], { env: { ...repEnv, MAIKI_URL: "http://127.0.0.1:4540", MAIKI_HOST: "localhost", EVENTS_PORT: "4541", RELAY_PASSWORD_FILE: pwFile }, stdio: "ignore" });
  const sadHealth = await until(async () => { const h = await getLocal(4541, "/health"); return h.s ? h : null; }, 8000);
  T("a reporter whose reports are refused is unhealthy", !!sadHealth && sadHealth.s === 503 && /no report/.test(sadHealth.t), JSON.stringify(sadHealth));
  T("...and it addresses the server by MAIKI_HOST", seen.length > 0 && seen.every((h) => h === "localhost"), JSON.stringify(seen));
  sad.kill("SIGKILL"); refuser.close();
  const bad = spawn("node", [REPORTER], { env: { ...repEnv, RELAY_PASSWORD_FILE: pwFile + "-missing" }, stdio: "ignore" });
  const code = await new Promise((ok) => bad.on("exit", ok));
  T("...and stops with a clear error when the password file cannot be read", code === 1);
  fs.unlinkSync(pwFile);

  // ================= clips: by event, and by ticket for a dispatched technician
  r = await call("GET", `/v1/vision/events/${personEv.id}/clip`, null, mgr);
  T("the manager opens the clip around the event (10 s before, 30 s long)", r.s === 200 && r.j.kind === "mp4" && r.j.secs === 30 && Date.parse(r.j.start) === Date.parse(evAt) - 10000, JSON.stringify(r.j));
  const evClip = await call("GET", r.j.url);
  T("...and it plays from the box", evClip.s === 200 && evClip.b.toString().startsWith("MP4:gate:"));
  T("front desk cannot open it", (await call("GET", `/v1/vision/events/${personEv.id}/clip`, null, front)).s === 404);
  T("a technician cannot either (no ticket yet)", (await call("GET", `/v1/vision/events/${personEv.id}/clip`, null, joel)).s === 404);
  r = await call("POST", `/v1/vision/events/${personEv.id}/ticket`, {}, mgr);
  const tk = r.j.ticketId;
  T("the manager puts the event on a ticket", r.s === 201 && !!tk);
  r = await call("POST", `/v1/tickets/${tk}/dispatch`, { technicianId: "u_technician" }, sup);
  T("the ticket is dispatched to the technician", r.s === 200, JSON.stringify(r.j));
  r = await until(async () => { const x = await call("GET", `/v1/vision/events/${personEv.id}/clip`, null, joel); return x.s === 200 ? x : null; });
  T("now the technician can watch that one clip", !!r && r.j.kind === "mp4" && r.j.camera === "Main gate");
  T("...but still not the camera itself", [403, 404].includes((await call("GET", `/v1/vision/cameras/${gate.id}/live`, null, joel)).s) && [403, 404].includes((await call("GET", `${K}/vision/events`, null, joel)).s));
  r = await call("GET", `${K}/vision/views`, null, sup);
  T("watching the clip is logged", (r.j.views || []).some((v) => v.userId === "u_technician" && v.kind === "clip"));
  const simEv = (await call("GET", `${K}/vision/events?camera=${sim.id}&kind=motion,person,vehicle&limit=1`, null, mgr)).j.events[0];
  if (simEv) {
    r = await call("GET", `/v1/vision/events/${simEv.id}/clip`, null, mgr);
    T("a simulated camera's clip plays as drawn pictures", r.s === 200 && r.j.kind === "sim");
    const inClip = new Date(Date.parse(r.j.start) + 5000).toISOString();
    T("...pictures from inside the clip", (await call("GET", `/v1/vision/events/${simEv.id}/clip/frame?at=${encodeURIComponent(inClip)}`, null, mgr)).s === 200);
    T("...and never from outside it", (await call("GET", `/v1/vision/events/${simEv.id}/clip/frame?at=${encodeURIComponent(new Date(Date.parse(r.j.start) - 60000).toISOString())}`, null, mgr)).s === 400);
  } else T("a simulated event exists for the clip checks", false);

  // ================= health: a stream that stops, a camera that stops recording, a box that is down
  box.state.paths.set("gate", { ready: false });
  r = await until(async () => { const o = (await call("GET", `${K}/vision`, null, mgr)).j; return o.cameras.find((c) => c.id === gate.id).status === "offline" ? o : null; });
  T("the gate stream stops: the camera goes offline", !!r);
  r = await call("GET", `${K}/vision/events?camera=${gate.id}&kind=offline`, null, mgr);
  T("...with an offline event", (r.j.events || []).length === 1);
  box.state.paths.set("gate", { ready: true });
  r = await until(async () => { const o = (await call("GET", `${K}/vision`, null, mgr)).j; return o.cameras.find((c) => c.id === gate.id).status === "online" ? o : null; });
  T("it comes back: online again", !!r);
  box.state.recordings.set("lobby", [{ start: new Date(Date.now() - 50 * 60000).toISOString(), duration: 600 }]);
  T("the lobby camera is switched to record all the time", (await call("POST", `/v1/vision/cameras/${lobby.id}`, { recording: "continuous" }, sup)).s === 200);
  r = await until(async () => { const x = await call("GET", `${K}/vision/events?camera=${lobby.id}&kind=recording_stopped`, null, mgr); return (x.j.events || []).length ? x : null; });
  T("a camera set to record all the time with nothing new for 10+ minutes: 'not recording'", !!r && r.j.events[0].severity === "critical" && /Not recording since/.test(r.j.events[0].detail));
  await sleep(2500);
  T("...said once per stop", (await call("GET", `${K}/vision/events?camera=${lobby.id}&kind=recording_stopped`, null, mgr)).j.events.length === 1);
  T("the gate camera (records on movement) is not flagged", (await call("GET", `${K}/vision/events?camera=${gate.id}&kind=recording_stopped`, null, mgr)).j.events.length === 0);
  box.state.token = "the-box-changed-its-password";
  r = await until(async () => { const x = (await call("GET", `${K}/vision/relay`, null, sup)).j; return x.relay.status === "offline" ? x : null; });
  T("a relay that refuses Maiki shows as offline with the reason", !!r && /password/.test(r.relay.lastError), JSON.stringify(r && r.relay));
  const lobbyLive = (await call("GET", `/v1/vision/cameras/${lobby.id}/live`, null, mgr)).j.url;
  T("while the box refuses, live video fails cleanly (502, no details of the box)", await (async () => { const x = await call("GET", lobbyLive); return x.s === 502 && !/127\.0\.0\.1/.test(x.b.toString()); })());
  box.state.token = TOKEN;

  // ================= removal
  r = await call("POST", `/v1/vision/cameras/${gate.id}/delete`, {}, sup);
  T("the gate camera is removed", r.s === 200);
  T("its live link stops working at the next playlist refresh", (await call("GET", liveUrl)).s === 404);
  r = await call("POST", `${K}/vision/relay`, { remove: true }, sup);
  T("the admin removes the relay", r.s === 200 && r.j.relay.configured === false);
  r = await call("GET", "/v1/audit-log?action=vision.relay&limit=50", null, sup);
  const acts = new Set((r.j.entries || []).map((e) => e.action));
  T("saving, testing and removing the relay are audited", ["vision.relay_saved", "vision.relay_tested", "vision.relay_removed"].every((a) => acts.has(a)), [...acts].join(","));

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  box.server.close();
  await sleep(400);
  try { TD.cleanup("test_vision2"); } catch { /* Windows may hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} try { box.server.close(); } catch {} process.exit(1); });
