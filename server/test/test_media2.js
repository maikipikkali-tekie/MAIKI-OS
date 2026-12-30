// Maiki Media, next parts: room TVs that greet the guest, the guest's phone as the TV remote, and live TV channels
// (IPTV) through the property's site relay.
//   - a room TV shows the in-house guest's first name (only if the property allows it), the check-out time and what is
//     open now; on check-out the name goes and the TV goes back to its own channel;
//   - the guest's phone reaches only the TVs in the guest's own room, only channels that TV may show, rate-limited;
//     the TV waits for commands (long poll) and an old command is never replayed;
//   - a live channel plays the relay's stream through signed links; on a development machine with no relay it is
//     simulated, and a production server with no relay says it is unavailable.
// Usage: node --no-warnings test/test_media2.js
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const { relayServer } = require("./relay_standin");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4502, RELAY_PORT = 4503;
const MEDIA = path.join(ROOT, "test_media2-folder");
const ENV = { ...process.env, ...TD.fresh("test_media2"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  MAIKI_MEDIA_DIR: MEDIA, MAIKI_VISION_DEMO: "0", MAIKI_PUSH: "off", MAIKI_PAYMENT_SIMULATOR: "0", MAIKI_CAMERA_ALLOW_LOOPBACK: "1" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { const b = Buffer.concat(ch); let j = {}; try { j = JSON.parse(b.toString() || "{}"); } catch {} resolve({ s: res.statusCode, j, b, h: res.headers }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const K = "/v1/properties/prop_kilimani", R = `${K}/rooms`;
const inHours = (h) => new Date(Date.now() + h * 3600000).toISOString();
const TOKEN = "tv-relay-password-0123456789";
const box = relayServer({ token: TOKEN });
let srv;

(async () => {
  fs.mkdirSync(MEDIA, { recursive: true });
  await new Promise((r) => box.server.listen(RELAY_PORT, "127.0.0.1", r));
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk");
  const tv = (key, p) => call("GET", p, null, null, { "x-maiki-screen": key });
  const pair = async (name, place, extra = {}) => {
    const p = (await call("POST", "/v1/tv/pair", {})).j;
    const r = await call("POST", `${K}/media/screens`, { code: p.code, name, place, ...extra }, sup);
    return { screen: r.j.screen, key: (await call("POST", "/v1/tv/pair/poll", { pairId: p.pairId, secret: p.secret })).j.token };
  };

  let ov = (await call("GET", `${K}/media`, null, mgr)).j;
  const [ch1, ch2, ch3] = ov.channels;
  T("the demo channels are there", ov.channels.length === 3 && ch1.number === 1);
  T("guests are greeted by name unless the property turns it off", ov.settings.greetByName === true);

  // ================= a room TV follows the stay
  const room = await pair("Room 109 TV", "room", { roomId: "room_prop_kilimani_109", channelId: ch1.id });
  T("a TV is paired in room 109", !!room.key && room.screen.roomNumber === "109" && room.screen.guestCanSwitch === true, JSON.stringify(room.screen));
  let st = (await tv(room.key, "/v1/tv/state")).j;
  T("no guest yet: a welcome without a name, no check-out time", st.welcome && st.welcome.guestName === null && st.welcome.checkoutAt === null && st.stay === null);
  T("the welcome lists what is open now", Array.isArray(st.welcome.openNow));
  let r = await call("POST", `${R}/109/action`, { action: "book", arrivalAt: inHours(2), departureAt: inHours(50), resident: "Wanjiru Kamau" }, front);
  T("front desk books Wanjiru Kamau into 109", r.s === 200, JSON.stringify(r.j).slice(0, 200));
  r = await call("POST", `${R}/109/action`, { action: "check_in" }, front);
  T("...and checks her in", r.s === 200, JSON.stringify(r.j).slice(0, 200));
  st = (await tv(room.key, "/v1/tv/state")).j;
  T("the room TV greets her by first name only", st.welcome.guestName === "Wanjiru", JSON.stringify(st.welcome));
  T("...shows her check-out time", !!st.welcome.checkoutAt && Math.abs(Date.parse(st.welcome.checkoutAt) - Date.parse(inHours(50))) < 120000, st.welcome.checkoutAt);
  T("...and marks a new stay (so the TV starts fresh)", /^[0-9a-f]{12}$/.test(st.stay || ""));
  T("the stay mark gives nothing away (not the stay's id)", !JSON.stringify(st).includes("stay_") && !/Kamau/.test(JSON.stringify(st)));
  const lobby = await pair("Lobby TV", "lobby", { channelId: ch3.id });
  st = (await tv(lobby.key, "/v1/tv/state")).j;
  T("a lobby TV greets nobody", st.welcome === null && st.stay === null);
  T("a manager turns greeting by name off", (await call("POST", `${K}/media/settings`, { greetByName: false }, sup)).s === 200);
  st = (await tv(room.key, "/v1/tv/state")).j;
  T("...now the room TV says welcome without her name", st.welcome.guestName === null && !!st.stay);
  await call("POST", `${K}/media/settings`, { greetByName: true }, sup);
  ov = (await call("GET", `${K}/media`, null, mgr)).j;
  T("the portal's room TV list shows a guest is in 109", ov.roomTvs.find((x) => x.number === "109")?.guestIn === true, JSON.stringify(ov.roomTvs.find((x) => x.number === "109")));

  // ================= the guest's phone as the remote
  const code = (await call("POST", `${R}/109/access-code`, { hours: 24 }, front)).j.code;
  const G = (await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "109", code })).j.token;
  const code2 = (await call("POST", `${R}/204/access-code`, { hours: 24 }, front)).j.code;
  const G204 = (await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "204", code: code2 })).j.token;
  r = await call("GET", "/v1/guest/media/tv", null, G);
  T("the guest sees her room's TV and its channels", r.s === 200 && r.j.screens.length === 1 && r.j.screens[0].id === room.screen.id && r.j.channels.length >= 2, JSON.stringify(r.j));
  T("...TV channels only, not the lobby signage", !r.j.channels.some((c) => c.id === ch3.id));
  r = await call("GET", "/v1/guest/media/tv", null, G204);
  T("a guest in another room sees no TV of 109", r.s === 200 && r.j.screens.length === 0);
  T("staff cannot use the guest remote", (await call("GET", "/v1/guest/media/tv", null, front)).s === 403);
  r = await tv(room.key, "/v1/tv/commands");
  const seq0 = r.j.seq;
  T("the TV learns where its command queue is", r.s === 200 && Number.isInteger(seq0) && r.j.commands.length === 0);
  const waiting = tv(room.key, `/v1/tv/commands?after=${seq0}&wait=10`);
  await sleep(300);
  const sentAt = Date.now();
  r = await call("POST", "/v1/guest/media/tv", { kind: "channel", channelId: ch2.id }, G);
  T("the guest's phone sends 'channel 2'", r.s === 200 && r.j.sent === 1, JSON.stringify(r.j));
  r = await waiting;
  T("the waiting TV gets it at once", r.s === 200 && r.j.commands.length === 1 && r.j.commands[0].kind === "channel" && r.j.commands[0].channelId === ch2.id && Date.now() - sentAt < 3000, JSON.stringify(r.j));
  const seq1 = r.j.seq;
  await call("POST", "/v1/guest/media/tv", { kind: "volume", volume: 30 }, G);
  await call("POST", "/v1/guest/media/tv", { kind: "mute" }, G);
  r = await tv(room.key, `/v1/tv/commands?after=${seq1}`);
  T("commands queue up in order (volume, then mute)", r.j.commands.map((c) => c.kind).join() === "volume,mute" && r.j.commands[0].volume === 30);
  await call("POST", "/v1/guest/media/tv", { kind: "mute" }, G);
  const tvAudit = (await call("GET", "/v1/audit-log?action=guest.tv_command&limit=50", null, sup)).j.entries || [];
  T("the audit trail notes the guest used the remote: once per kind, not every press", tvAudit.length === 3 && ["channel", "volume", "mute"].every((k) => tvAudit.filter((e) => JSON.stringify(e).includes(`"kind":"${k}"`) || JSON.stringify(e).includes(`\\"kind\\":\\"${k}\\"`)).length === 1), JSON.stringify(tvAudit).slice(0, 300));
  r = await tv(room.key, "/v1/tv/commands");
  T("a TV that just started gets no old commands", r.j.commands.length === 0);
  T("the lobby TV got none of them", (await tv(lobby.key, "/v1/tv/commands")).j.commands.length === 0);
  T("a channel the TV may not show is refused", (await call("POST", "/v1/guest/media/tv", { kind: "channel", channelId: ch3.id }, G)).s === 400);
  T("a made-up command is refused", (await call("POST", "/v1/guest/media/tv", { kind: "reboot" }, G)).s === 400);
  T("volume must be 0 to 100", (await call("POST", "/v1/guest/media/tv", { kind: "volume", volume: 400 }, G)).s === 400);
  T("another room's guest cannot reach 109's TV", (await call("POST", "/v1/guest/media/tv", { kind: "next", screenId: room.screen.id }, G204)).s === 404);
  T("the lobby TV cannot be reached from a phone", (await call("POST", "/v1/guest/media/tv", { kind: "next", screenId: lobby.screen.id }, G)).s === 404);
  await call("POST", `/v1/media/screens/${room.screen.id}`, { guestCanSwitch: false }, sup);
  T("a room TV locked by staff takes no commands", (await call("POST", "/v1/guest/media/tv", { kind: "next" }, G)).s === 404);
  await call("POST", `/v1/media/screens/${room.screen.id}`, { guestCanSwitch: true }, sup);
  let limited = 0;
  for (let i = 0; i < 70; i++) if ((await call("POST", "/v1/guest/media/tv", { kind: "next" }, G)).s === 429) limited++;
  T("button mashing is rate-limited", limited > 0, `${limited} refused`);
  T("a TV without its key gets nothing", (await call("GET", "/v1/tv/commands")).s === 401);

  // ================= check-out: the welcome goes back to no one
  r = await call("POST", `${R}/109/action`, { action: "check_out" }, front);
  T("front desk checks her out", r.s === 200, JSON.stringify(r.j).slice(0, 200));
  st = (await tv(room.key, "/v1/tv/state")).j;
  T("the room TV forgets her name and the stay", st.welcome.guestName === null && st.welcome.checkoutAt === null && st.stay === null);
  T("...and her phone no longer works as the remote", [401, 403].includes((await call("POST", "/v1/guest/media/tv", { kind: "next" }, G)).s));

  // ================= live channels (IPTV)
  T("a live channel needs a proper stream name", (await call("POST", `/v1/media/channels/${ch2.id}`, { livePath: "../x" }, mgr)).s === 400);
  r = await call("POST", `/v1/media/channels/${ch2.id}`, { livePath: "tv/news" }, mgr);
  T("a manager makes channel 2 a live channel", r.s === 200 && r.j.channel.livePath === "tv/news", JSON.stringify(r.j).slice(0, 200));
  st = (await tv(room.key, "/v1/tv/state")).j;
  T("the TV's channel list marks it live", st.channels.find((c) => c.id === ch2.id)?.live === true && st.channels.find((c) => c.id === ch1.id)?.live === false);
  r = await tv(room.key, `/v1/tv/channels/${ch2.id}/live`);
  T("no relay on a development machine: the live channel is simulated", r.s === 200 && r.j.kind === "sim", JSON.stringify(r.j));
  T("a channel that is not live has no live stream", (await tv(room.key, `/v1/tv/channels/${ch1.id}/live`)).s === 404);
  T("the lobby TV cannot open a channel it does not carry", (await tv(lobby.key, `/v1/tv/channels/${ch2.id}/live`)).s === 404);
  r = await call("POST", `${K}/vision/relay`, { url: `http://127.0.0.1:${RELAY_PORT}`, token: TOKEN }, sup);
  T("the admin sets the property's relay", r.s === 200, JSON.stringify(r.j));
  box.state.paths.set("tv/news", { ready: true });
  r = await tv(room.key, `/v1/tv/channels/${ch2.id}/live`);
  T("with the relay, the live channel plays through a signed link", r.s === 200 && r.j.kind === "hls" && /^\/v1\/tv\/live\//.test(r.j.url || ""), JSON.stringify(r.j));
  const liveUrl = r.j.url;
  r = await call("GET", liveUrl);
  const media = r.b.toString().split("\n").find((l) => l.startsWith("/v1/tv/live/"));
  T("the playlist comes through, rewritten to signed links", r.s === 200 && r.b.toString().startsWith("#EXTM3U") && !!media);
  r = await call("GET", media);
  const seg = r.b.toString().split("\n").find((l) => l.startsWith("/v1/tv/live/"));
  r = await call("GET", seg);
  T("a segment of the live channel plays", r.s === 200 && /^SEG:tv\/news:/.test(r.b.toString()), r.b.toString().slice(0, 60));
  T("a TV link cannot be used as a camera link", (await call("GET", liveUrl.replace("/v1/tv/live/", "/v1/vision/stream/"))).s === 403);
  await call("POST", `/v1/media/channels/${ch2.id}`, { livePath: "" }, mgr);
  T("channel 2 back to a playlist: its live link stops", (await call("GET", liveUrl)).s === 404);
  r = await call("GET", "/v1/audit-log?action=media.channel_updated&limit=20", null, sup);
  T("making a channel live is audited", (r.j.entries || []).some((e) => /tv\/news/.test(JSON.stringify(e.details || e))));

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  box.server.close();
  await sleep(400);
  try { fs.rmSync(MEDIA, { recursive: true, force: true }); } catch { /* busy */ }
  try { TD.cleanup("test_media2"); } catch { /* Windows may hold the file briefly */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} try { box.server.close(); } catch {} process.exit(1); });
