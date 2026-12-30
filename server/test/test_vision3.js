// Maiki Vision: connecting real IP cameras. Staff pick the make, type the IP address, channel and a viewer account,
// and Maiki builds the camera's exact stream address, tests it (the camera itself, then the site relay) and sets the
// camera up on the relay, keeping the two in step.
//   - each make's address is the maker's own (Hikvision 101, Dahua realmonitor, Reolink's model variants…);
//   - a test says exactly what is wrong: wrong password, no such channel, RTSP off, cannot be reached, codec;
//   - a refused password stops the search at once (cameras lock accounts), and a saved password is only ever tried
//     on that camera's own address;
//   - saving puts the camera on the relay (recording and keep-days included), a relay restart is repaired, streams of
//     removed cameras are taken off, and streams written by hand in the relay's own settings are never touched;
//   - passwords and UniFi share codes never come back out; cameras must be on the property's own network.
// Stand-ins: test/relay_standin.js (the relay) and test/rtsp_standin.js (cameras); loopback allowed for this test.
// Usage: node --no-warnings test/test_vision3.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const { relayServer } = require("./relay_standin");
const { cameraServer } = require("./rtsp_standin");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4515, RELAY_PORT = 4516, HIK = 4517, DAH = 4518, REO = 4519, UNI = 4520, OFF_PORT = 4521, DEAD = 4522;
const DBENV = TD.fresh("test_vision3");
const BASE = { MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000", MAIKI_MEDIA_DEMO: "0", MAIKI_VISION_SIM_OUTAGES: "0",
  MAIKI_VISION_BACKFILL_HOURS: "1", MAIKI_CAMERA_ALLOW_LOOPBACK: "1", MAIKI_PUSH: "off", MAIKI_PAYMENT_SIMULATOR: "0", MAIKI_RELAY_PROBE_MS: "1500" };
const ENV = { ...process.env, ...DBENV, ...BASE, PORT: String(PORT), MAIKI_VISION_INTERVAL_MS: "1000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token, port = PORT) => new Promise((resolve, reject) => {
  const data = body == null ? null : JSON.stringify(body);
  const r = http.request({ host: "localhost", port, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { const b = Buffer.concat(ch); let j = {}; try { j = JSON.parse(b.toString() || "{}"); } catch {} resolve({ s: res.statusCode, j, b }); }); });
  r.on("error", reject); if (data) r.write(data); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(250); } return null; };
const K = "/v1/properties/prop_kilimani";
const TOKEN = "relay-password-0123456789";
const box = relayServer({ token: TOKEN });
// a Hikvision with two channels (an NVR), a Dahua that sends H.265 on its main stream and MJPEG on its sub stream,
// a Reolink on older firmware (only the second of its make's addresses), and a UniFi console (no sign-in)
const hik = cameraServer({ user: "viewer", pass: "s3cret@1", streams: { "/Streaming/Channels/101": "H264", "/Streaming/Channels/102": "H264", "/Streaming/Channels/201": "H264" } });
const dah = cameraServer({ user: "viewer", pass: "dahua-pass", streams: { "/cam/realmonitor?channel=1&subtype=0": "H265", "/cam/realmonitor?channel=1&subtype=1": "MJPEG" } });
const reo = cameraServer({ user: "viewer", pass: "reo-pass", streams: { "/Preview_01_main": "H264" } });
const uni = cameraServer({ auth: "none", streams: { "/AbCdEfGh12345678": "H264" } });
const HIK_SRC = (p = "/Streaming/Channels/101") => `rtsp://viewer:s3cret%401@127.0.0.1:${HIK}${p}`;
let srv, off;
const hikConn = (x = {}) => ({ brand: "hikvision", ip: "127.0.0.1", rtspPort: HIK, httpPort: DEAD, channel: 1, stream: "main", ...x });

(async () => {
  await new Promise((r) => box.server.listen(RELAY_PORT, "127.0.0.1", r));
  for (const [c, p] of [[hik, HIK], [dah, DAH], [reo, REO], [uni, UNI]]) await new Promise((r) => c.server.listen(p, "127.0.0.1", r));
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { for (const p of [srv, off]) try { p && p.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  await sleep(800);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager");

  // ================= the makes Maiki knows
  let r = await call("GET", `${K}/vision/brands`, null, sup);
  const B = Object.fromEntries((r.j.brands || []).map((b) => [b.id, b]));
  T("the camera form lists the makes Maiki can connect", r.s === 200 && ["hikvision", "dahua", "uniview", "axis", "hanwha", "reolink", "tplink", "ezviz", "unifi", "other"].every((k) => B[k]), Object.keys(B).join());
  T("...with each maker's own stream address", B.hikvision?.sample === "/Streaming/Channels/101" && B.dahua?.sample === "/cam/realmonitor?channel=1&subtype=0" && B.uniview?.sample === "/media/video1" && B.tplink?.sample === "/stream1" && B.hanwha?.sample === "/profile2/media.smp" && B.axis?.sample === "/axis-media/media.amp", JSON.stringify([B.hikvision?.sample, B.dahua?.sample, B.uniview?.sample]));
  T("...and which ones are recorders (NVR channels) or pasted (UniFi)", B.hikvision.nvr && B.dahua.nvr && !B.axis.nvr && B.unifi.pasted && B.other.custom);
  T("a manager cannot see the camera setup", (await call("GET", `${K}/vision/brands`, null, mgr)).s === 403);

  // ================= testing a connection (no relay yet: the camera itself)
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn(), username: "viewer", password: "s3cret@1" }, sup);
  T("a Hikvision with the right account answers: H.264 on its first address", r.s === 200 && r.j.ok === true && r.j.camera.ok && r.j.codec === "H264" && r.j.path === "/Streaming/Channels/101" && r.j.relay === null, JSON.stringify(r.j));
  T("...the address shown hides the sign-in", r.j.shown === `rtsp://<redacted>:<redacted>@127.0.0.1:${HIK}/Streaming/Channels/101` && !JSON.stringify(r.j).includes("s3cret"), r.j.shown);
  const digestUsed = hik.log.filter((l) => /^Digest /.test(l.auth));
  T("...using Digest sign-in, as Hikvision asks", digestUsed.length >= 1 && !hik.log.some((l) => l.auth.startsWith("Basic")));
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn({ channel: 2, device: "nvr" }), username: "viewer", password: "s3cret@1" }, sup);
  T("an NVR's channel 2 is /Streaming/Channels/201", r.j.ok === true && r.j.path === "/Streaming/Channels/201", JSON.stringify(r.j));
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn({ stream: "sub" }), username: "viewer", password: "s3cret@1" }, sup);
  T("...and the sub stream is 102", r.j.ok === true && r.j.path === "/Streaming/Channels/102", r.j.path);
  hik.state.failedLogins = 0;
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn(), username: "viewer", password: "wrong" }, sup);
  T("a wrong password is named as the problem", r.j.ok === false && r.j.camera.code === "auth" && /refused the user name or password/.test(r.j.reason), JSON.stringify(r.j));
  T("...after one wrong attempt only (cameras lock accounts)", hik.state.failedLogins === 1, String(hik.state.failedLogins));
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn({ channel: 5 }), username: "viewer", password: "s3cret@1" }, sup);
  T("a channel the camera does not have is named", r.j.ok === false && r.j.camera.code === "not_found" && /no stream at that address/.test(r.j.reason), JSON.stringify(r.j));
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn({ rtspPort: DEAD }), username: "viewer", password: "s3cret@1" }, sup);
  T("RTSP switched off (nothing on the port) is named", r.j.ok === false && r.j.camera.code === "refused" && /RTSP may be switched off/.test(r.j.reason), JSON.stringify(r.j));
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn({ rtspPort: PORT }), username: "viewer", password: "s3cret@1" }, sup);
  T("a port that is not RTSP (a web server) is named", r.j.ok === false && /does not speak RTSP|closed the connection/.test(r.j.reason), JSON.stringify(r.j));
  for (const ip of ["8.8.8.8", "169.254.169.254", "0.0.0.0"]) {
    r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn({ ip }), username: "viewer", password: "x" }, sup);
    T(`a camera at ${ip} is refused (the property's own network only)`, r.s === 400 && /own network/.test(r.j.detail || ""), JSON.stringify(r.j));
  }
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: { brand: "reolink", ip: "127.0.0.1", rtspPort: REO }, username: "viewer", password: "reo-pass" }, sup);
  T("a Reolink on older firmware: the second of its addresses is found", r.j.ok === true && r.j.path === "/Preview_01_main" && r.j.camera.tried === 2, JSON.stringify(r.j));
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: { brand: "dahua", ip: "127.0.0.1", rtspPort: DAH }, username: "viewer", password: "dahua-pass" }, sup);
  T("a Dahua sending H.265 works, with a warning to switch to H.264", r.j.ok === true && r.j.codec === "H265" && r.j.warnings.some((w) => /H\.265/.test(w)), JSON.stringify(r.j));
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: { brand: "dahua", ip: "127.0.0.1", rtspPort: DAH, stream: "sub" }, username: "viewer", password: "dahua-pass" }, sup);
  T("...its MJPEG sub stream is refused with the fix", r.j.ok === false && r.j.codec === "MJPEG" && /Motion JPEG/.test(r.j.reason) && r.j.warnings.some((w) => /Motion JPEG/.test(w)), JSON.stringify(r.j));
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: { brand: "other", ip: "127.0.0.1", rtspPort: HIK } }, sup);
  T("“Other” needs the stream path from the manual", r.s === 400 && /stream path/.test(r.j.detail || ""), JSON.stringify(r.j));
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: { brand: "other", ip: "127.0.0.1", rtspPort: HIK, path: "/x y" } }, sup);
  T("...and a path with spaces is refused", r.s === 400);

  // ================= with the site relay
  T("the relay is saved", (await call("POST", `${K}/vision/relay`, { url: `http://127.0.0.1:${RELAY_PORT}`, token: TOKEN }, sup)).s === 200);
  box.state.cameraFeeds.set(HIK_SRC(), { codec: "H264", width: 2560, height: 1440 });
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn(), username: "viewer", password: "s3cret@1" }, sup);
  T("the relay opens the camera too: codec and picture size", r.j.ok === true && r.j.relay?.ok === true && r.j.relay.width === 2560 && r.j.relay.height === 1440, JSON.stringify(r.j));
  const testAdds = box.log.filter((l) => /\/v3\/config\/paths\/(add|replace)\/maiki-test\//.test(l.path));
  T("...on a temporary stream, given the camera's full address (password encoded)", testAdds.length >= 1 && JSON.parse(testAdds.at(-1).body).source === HIK_SRC() && JSON.parse(testAdds.at(-1).body).rtspTransport === "tcp", testAdds.at(-1)?.body);
  T("...which is removed afterwards", ![...box.state.config.keys()].some((k) => k.startsWith("maiki-test/")), [...box.state.config.keys()].join());
  let mark = box.log.length;
  await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn(), username: "viewer", password: "wrong" }, sup);
  T("a wrong password is not passed on to the relay (one wrong attempt, not two)", !box.log.slice(mark).some((l) => /config\/paths\/(add|replace)/.test(l.path)));
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn(), username: "viewer", password: "wrong" }, sup);
  T("...and the answer says a relay is set (not tried), so the form does not say there is none", r.j.relaySet === true && r.j.relay === null, JSON.stringify(r.j));
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn({ stream: "sub" }), username: "viewer", password: "s3cret@1" }, sup);
  T("a camera Maiki reaches but the relay cannot says where to look", r.j.ok === false && r.j.camera.ok === true && /relay could not open/.test(r.j.reason), JSON.stringify(r.j));

  // ================= saving: the camera goes onto the relay
  r = await call("POST", `${K}/vision/cameras`, { name: "Front gate", zone: "gate", recording: "continuous", retentionDays: 14, connection: hikConn(), username: "viewer", password: "s3cret@1" }, sup);
  const cam = r.j.camera;
  T("a Hikvision is added by make, address and account", r.s === 201 && cam && cam.streamPath === `maiki/${cam.id}` && cam.live === true && cam.connection?.brand === "hikvision" && cam.connection.path === "/Streaming/Channels/101", JSON.stringify(r.j).slice(0, 400));
  T("...and is on the relay at once", cam.connection.relayState === "synced", cam.connection.relayError);
  let conf = box.state.config.get(`maiki/${cam?.id}`);
  T("...pulled over TCP, recorded, recordings deleted after its 14 days", conf && conf.source === HIK_SRC() && conf.rtspTransport === "tcp" && conf.record === true && conf.recordDeleteAfter === "14d" && conf.sourceOnDemand === false, JSON.stringify(conf));
  T("...with still pictures from Hikvision's picture address", cam.connection.stills === true && cam.host === `127.0.0.1:${DEAD}`, cam.host);
  T("its password never comes back out", !JSON.stringify(r.j).includes("s3cret") && !JSON.stringify((await call("GET", `${K}/vision`, null, sup)).j).includes("s3cret"));
  const live = await until(async () => { const o = (await call("GET", `${K}/vision`, null, sup)).j.cameras.find((c) => c.id === cam.id); return o && o.status === "online" && o.connection.codec ? o : null; });
  T("the health check sees it live and keeps its codec and size", !!live && live.connection.codec === "H264" && live.connection.videoSize === "2560x1440", JSON.stringify(live?.connection));
  r = await call("GET", `/v1/vision/cameras/${cam.id}/live`, null, sup);
  T("live video plays through the relay stream", r.s === 200 && r.j.kind === "hls", JSON.stringify(r.j));

  mark = box.log.length;
  await sleep(3500); // three or more health checks
  T("a stream that is right is never sent again (that would restart it and cut the recording)", !box.log.slice(mark).some((l) => /config\/paths\/(add|replace|patch|delete)/.test(l.path)), box.log.slice(mark).filter((l) => /config\/paths\/(add|replace)/.test(l.path)).map((l) => l.path).join());
  box.state.config.clear();
  T("a relay restart (streams lost) is repaired by the next check", !!(await until(() => box.state.config.get(`maiki/${cam.id}`)?.source === HIK_SRC())));
  box.state.config.set(`maiki/${cam.id}`, { ...box.state.config.get(`maiki/${cam.id}`), rtspTransport: "udp" });
  T("a stream changed on the relay is put back", !!(await until(() => box.state.config.get(`maiki/${cam.id}`)?.rtspTransport === "tcp")));
  box.state.config.set("maiki/cam_gone", { source: "rtsp://10.0.0.9:554/x", rtspTransport: "tcp", record: false, recordDeleteAfter: "1h", sourceOnDemand: false });
  box.state.config.set("cam-by-hand", { source: "rtsp://10.0.0.8:554/x", rtspTransport: "tcp", record: true, recordDeleteAfter: "720h", sourceOnDemand: false });
  box.state.config.set("maiki-test/leftover", { source: "rtsp://10.0.0.7:554/x", rtspTransport: "tcp", record: false, recordDeleteAfter: "1h", sourceOnDemand: false });
  T("a stream of a removed camera, and a test left behind, are taken off", !!(await until(() => !box.state.config.has("maiki/cam_gone") && !box.state.config.has("maiki-test/leftover"))));
  T("...but a stream written by hand in the relay's settings is never touched", box.state.config.has("cam-by-hand"));

  r = await call("POST", `/v1/vision/cameras/${cam.id}`, { retentionDays: 7, recording: "off" }, sup);
  conf = box.state.config.get(`maiki/${cam.id}`);
  T("changing recording and keep-days changes the relay", r.s === 200 && conf.record === false && conf.recordDeleteAfter === "7d", JSON.stringify(conf));
  r = await call("POST", `/v1/vision/cameras/${cam.id}`, { connection: hikConn({ ip: "127.0.0.2" }) }, sup);
  T("a new address without retyping the password is refused", r.s === 400 && /password again/.test(r.j.detail || ""), JSON.stringify(r.j));
  hik.log.length = 0;
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn(), cameraId: cam.id }, sup);
  T("testing a saved camera uses its saved account", r.j.ok === true, JSON.stringify(r.j));
  hik.log.length = 0;
  await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn({ ip: "127.0.0.3" }), cameraId: cam.id }, sup);
  T("...but never sends it to another address", !hik.log.some((l) => /^Digest /.test(l.auth)));
  r = await call("POST", `/v1/vision/cameras/${cam.id}`, { connection: hikConn({ stream: "sub" }) }, sup);
  T("switching to the sub stream moves the relay to 102", r.s === 200 && box.state.config.get(`maiki/${cam.id}`)?.source === HIK_SRC("/Streaming/Channels/102"), box.state.config.get(`maiki/${cam.id}`)?.source);
  T("...and forgets the old codec until the relay reports again", r.j.camera.connection.codec === "", r.j.camera.connection.codec);

  // ================= UniFi, Other, and names kept for Maiki
  r = await call("POST", `${K}/vision/cameras`, { name: "Car park", zone: "parking", recording: "continuous", connection: { brand: "unifi", address: `rtsp://127.0.0.1:${UNI}/AbCdEfGh12345678` } }, sup);
  const uc = r.j.camera;
  T("a UniFi camera is added from the address Protect gives", r.s === 201 && box.state.config.get(`maiki/${uc?.id}`)?.source === `rtsp://127.0.0.1:${UNI}/AbCdEfGh12345678`, JSON.stringify(r.j).slice(0, 300));
  T("...its share code (a secret) is never shown", !JSON.stringify((await call("GET", `${K}/vision`, null, sup)).j).includes("AbCdEfGh12345678") && uc.connection.path === "");
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: { brand: "unifi", address: "rtsps://10.0.0.1:7441/AbCdEfGh12345678?enableSrtp" } }, sup);
  T("...Protect's rtsps://…:7441 share address becomes rtsp://…:7447", r.s === 200 && /^rtsp:\/\/10\.0\.0\.1:7447\/AbCd…$/.test(r.j.shown), r.j.shown);
  T("...and something that is not a Protect address is refused", (await call("POST", `${K}/vision/cameras/probe`, { connection: { brand: "unifi", address: "http://10.0.0.1/" } }, sup)).s === 400);
  r = await call("POST", `${K}/vision/cameras`, { name: "Bar", zone: "bar", connection: { brand: "other", ip: "127.0.0.1", rtspPort: HIK, path: "stream1" }, username: "u", password: "p" }, sup);
  T("“Other” keeps the typed path", r.s === 201 && r.j.camera.connection.path === "/stream1" && r.j.camera.connection.stills === false, JSON.stringify(r.j.camera?.connection));
  r = await call("POST", `${K}/vision/cameras`, { name: "Sneaky", zone: "lobby", streamPath: "maiki/cam_other" }, sup);
  T("a stream name under maiki/ cannot be typed by hand", r.s === 400 && /kept for cameras connected here/.test(r.j.detail || ""), JSON.stringify(r.j));

  // ================= removing and switching off
  r = await call("POST", `/v1/vision/cameras/${uc.id}`, { source: "simulated" }, sup);
  T("a camera switched to demo leaves the relay", r.s === 200 && !box.state.config.has(`maiki/${uc.id}`) && r.j.camera.connection === null && r.j.camera.streamPath === "", JSON.stringify(r.j.camera).slice(0, 200));
  r = await call("POST", `/v1/vision/cameras/${cam.id}/delete`, {}, sup);
  T("a removed camera leaves the relay", r.s === 200 && !box.state.config.has(`maiki/${cam.id}`));

  // without a relay: saved and waiting; on the relay the moment one is saved
  await call("POST", `${K}/vision/relay`, { remove: true }, sup);
  box.state.config.clear();
  r = await call("POST", `${K}/vision/cameras`, { name: "Reception", zone: "reception", connection: hikConn(), username: "viewer", password: "s3cret@1" }, sup);
  const wait = r.j.camera;
  T("with no relay a camera is saved and waits for one", r.s === 201 && wait.connection.relayState === "pending", JSON.stringify(wait?.connection));
  await call("POST", `${K}/vision/relay`, { url: `http://127.0.0.1:${RELAY_PORT}`, token: TOKEN }, sup);
  T("...and is on the relay as soon as the relay is saved", box.state.config.get(`maiki/${wait.id}`)?.source === HIK_SRC(), [...box.state.config.keys()].join());
  r = await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn(), username: "viewer", password: "s3cret@1" }, mgr);
  T("a manager cannot test camera connections", r.s === 403);

  // ================= switched off: none of this exists
  const OFFENV = { ...process.env, ...TD.fresh("test_vision3_off"), ...BASE, PORT: String(OFF_PORT), MAIKI_MODULES_OFF: "vision" };
  off = spawn("node", ["--no-warnings", "server.js"], { env: OFFENV, cwd: ROOT, stdio: "ignore" });
  await TD.waitReady(OFF_PORT);
  const st = (await call("POST", "/v1/auth/login", { userId: "u_admin" }, null, OFF_PORT)).j.token;
  T("with CCTV switched off the camera setup is not there", (await call("GET", `${K}/vision/brands`, null, st, OFF_PORT)).s === 404 && (await call("POST", `${K}/vision/cameras/probe`, { connection: hikConn() }, st, OFF_PORT)).s === 404);

  console.log(`\n${pass} passed, ${fail} failed`);
  for (const p of [srv, off]) try { p.kill("SIGKILL"); } catch {}
  for (const s of [box.server, hik.server, dah.server, reo.server, uni.server]) s.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); off && off.kill("SIGKILL"); } catch {} process.exit(1); });
