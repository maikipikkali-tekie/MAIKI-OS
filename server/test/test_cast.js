// Guests cast their own apps to the room TV, on a Wi-Fi key per room that follows the stay (lib/roomwifi.js).
//   The controller: a stand-in UniFi console on 127.0.0.1:4543 (the real one is on the property's network, so only
//   private addresses are accepted; MAIKI_ROOMWIFI_ALLOW_LOOPBACK=1 lets the test use loopback).
//   Keys: made at check-in, removed at check-out, renewed by reception; sealed; never in the audit trail or the
//   integration history; a guest sees only their own room's key; a failed push shows no key and tells reception once.
//   Casting: only when the property switched it on, the room TV has its Cast name and the room key is on the controller.
// The real UniFi controller is not verified by this suite: it checks Maiki against the documented API shape only.
// Usage: node --no-warnings test/test_cast.js
const http = require("http");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4542, UNIFI = 4543;
const ENV = { ...process.env, ...TD.fresh("test_cast"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_MFA_ROLES: "nobody",
  MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000", MAIKI_PAYMENT_SIMULATOR: "0", MAIKI_VISION_DEMO: "0", MAIKI_PUSH: "off",
  MAIKI_INTEGRATIONS_INTERVAL_MS: "3600000", MAIKI_ROOMWIFI_ALLOW_LOOPBACK: "1", MAIKI_SESSION_SECRET: "test-cast-session-secret-0123456789abcdef" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j, text: b }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function node(code, extra = {}) {
  const out = execFileSync("node", ["--no-warnings", "-e", code], { env: { ...ENV, ...extra }, cwd: ROOT }).toString();
  return JSON.parse(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
}
const sql = (q, p = []) => node(`const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
  const rows=/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]);console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`, { Q: q, P: JSON.stringify(p) });
async function sqlRetry(q, p) { for (let i = 0; i < 8; i++) { const r = sql(q, p); if (!r.error) return r; await sleep(300); } return sql(q, p); }
/** A real (password) sign-in from long ago: not fresh, so guarded actions ask to confirm it's you. */
const staleToken = (userId, role) => node(`const a=require('./lib/auth');console.log('@@'+JSON.stringify(a.issueToken({sub:${JSON.stringify(userId)},role:${JSON.stringify(role)},propertyId:'prop_kilimani',amr:['pwd'],sat:Date.now()-3600000})))`);

// ------------------------------------------------------------------ the stand-in UniFi console
const W = "64f0c2a1b2c3d4e5f6a7b8c9", API_KEY = "unifi-KEY-123";
const NET = { "204": "64f0c2a1b2c3d4e5f6a70204", "205": "64f0c2a1b2c3d4e5f6a70205", V: "64f0c2a1b2c3d4e5f6a7000f" };
const IT_KEY = { password: "itperson-own-key", networkconf_id: "64f0c2a1b2c3d4e5f6a7ffff" };
const wlan = { _id: W, name: "Maiki Guests", private_preshared_keys_enabled: false, private_preshared_keys: [{ ...IT_KEY }] };
let down = false, puts = 0, lastKey = "", slowPut = 0;
const unifi = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    lastKey = String(req.headers["x-api-key"] || "");
    res.setHeader("content-type", "application/json");
    if (down) { res.statusCode = 503; return res.end("{}"); }
    if (lastKey !== API_KEY) { res.statusCode = 401; return res.end(JSON.stringify({ meta: { rc: "error", msg: "api.err.Invalid" } })); }
    if (req.url !== `/proxy/network/api/s/default/rest/wlanconf/${W}`) { res.statusCode = 404; return res.end("{}"); }
    const answer = () => res.end(JSON.stringify({ meta: { rc: "ok" }, data: [wlan] }));
    if (req.method === "PUT") {
      puts++;
      const j = JSON.parse(b || "{}");
      if (Array.isArray(j.private_preshared_keys)) wlan.private_preshared_keys = j.private_preshared_keys;
      if (j.private_preshared_keys_enabled !== undefined) wlan.private_preshared_keys_enabled = j.private_preshared_keys_enabled;
      if (slowPut) return setTimeout(answer, slowPut);
    }
    answer();
  });
});
const keyFor = (net) => (wlan.private_preshared_keys.find((k) => k.networkconf_id === net) || {}).password || null;
async function until(fn, ms = 6000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(150); } return fn(); }

(async () => {
  await new Promise((r) => unifi.listen(UNIFI, "127.0.0.1", r));
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const admin = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), hk = await tok("u_housekeeping");
  const P = "prop_kilimani", K = `/v1/properties/${P}`;
  const guestOf = async (room) => {
    const c = await call("POST", `${K}/rooms/${room}/access-code`, {}, front);
    return (await call("POST", "/v1/guest/session", { propertyId: P, roomNumber: room, code: c.j.code })).j.token;
  };
  const inHouse = (await sqlRetry("SELECT r.number FROM room_stays s JOIN rooms r ON r.id = s.room_id WHERE s.property_id = ? AND s.status = 'in_house' AND r.number IN ('204','205')", [P])).rows.map((r) => r.number).sort();
  T("rooms 204 and 205 have guests in the seed data", inHouse.join() === "204,205", inHouse.join());
  const vacant = (await sqlRetry("SELECT number FROM rooms WHERE property_id = ? AND status = 'vacant' AND number NOT IN ('204','205') ORDER BY number LIMIT 1", [P])).rows[0].number;
  const G204 = await guestOf("204"), G205 = await guestOf("205");

  // ================= before room keys are set up: nothing changes
  let r = await call("GET", "/v1/guest/stay", null, G204);
  T("without room keys the guest gets the property's own Wi-Fi, as before", r.s === 200 && (!r.j.wifi || !r.j.wifi.perRoom));
  r = await call("GET", "/v1/guest/media/tv", null, G204);
  T("...and no casting", r.s === 200 && !r.j.cast);
  r = await call("GET", `${K}/rooms/204`, null, front);
  T("reception's room page shows no Wi-Fi key section", r.s === 200 && r.j.wifiKey === null);

  // ================= connecting the controller
  const rooms = `204 = ${NET["204"]}\n205 = ${NET["205"]}\n${vacant} = ${NET.V}`;
  const body = (over = {}) => ({ kind: "unifi_ppsk", name: "Guest Wi-Fi keys", url: `http://127.0.0.1:${UNIFI}`, token: API_KEY, config: { site: "default", wlanId: W, rooms }, ...over });
  r = await call("GET", `${K}/integrations`, null, admin);
  T("the catalogue offers UniFi room Wi-Fi keys", (r.j.catalogue || []).some((c) => c.kind === "unifi_ppsk" && c.category === "Wi-Fi and TV"));
  T("front desk cannot connect the controller (403)", (await call("POST", `${K}/integrations`, body(), front)).s === 403);
  r = await call("POST", `${K}/integrations`, body({ url: "https://8.8.8.8" }), admin);
  T("a public address is refused: the controller must be on the property's network", r.s === 400 && /own network/.test(r.j.detail || ""), r.j.detail);
  r = await call("POST", `${K}/integrations`, body({ url: "http://169.254.169.254" }), admin);
  T("...a cloud metadata address too", r.s === 400);
  r = await call("POST", `${K}/integrations`, body({ url: `http://127.0.0.1:${UNIFI}/some/path` }), admin);
  T("...and an address with a path", r.s === 400 && /without a path/.test(r.j.detail || ""));
  r = await call("POST", `${K}/integrations`, body({ token: "" }), admin);
  T("the API key is required", r.s === 400 && /API key/.test(r.j.detail || ""));
  r = await call("POST", `${K}/integrations`, body({ config: { site: "default", wlanId: "nope", rooms } }), admin);
  T("the guest Wi-Fi's network ID is checked", r.s === 400 && /network ID/.test(r.j.detail || ""));
  r = await call("POST", `${K}/integrations`, body({ config: { site: "default", wlanId: W, rooms: `999 = ${NET["204"]}` } }), admin);
  T("a room that is not at the property is refused", r.s === 400 && /no room 999/.test(r.j.detail || ""));
  r = await call("POST", `${K}/integrations`, body({ config: { site: "default", wlanId: W, rooms: "204 = not-an-id" } }), admin);
  T("a room without its network's ID is refused", r.s === 400 && /room 204/.test(r.j.detail || ""));
  r = await call("POST", `${K}/integrations`, body({ config: { site: "default", wlanId: W, rooms, certSha256: "abc" } }), admin);
  T("a bad certificate fingerprint is refused", r.s === 400 && /fingerprint/.test(r.j.detail || ""));
  r = await call("POST", `${K}/integrations`, body(), admin);
  const integ = r.j.integration;
  T("the admin connects the controller and the first run sends the keys", r.s === 201 && r.j.firstRun && r.j.firstRun.ok, JSON.stringify(r.j.firstRun || r.j).slice(0, 200));
  T("...the guest Wi-Fi now uses private keys", wlan.private_preshared_keys_enabled === true && puts >= 1);
  const k204 = keyFor(NET["204"]), k205 = keyFor(NET["205"]);
  T("...one key for each room with a guest, on that room's own network", !!k204 && !!k205 && k204 !== k205 && !keyFor(NET.V));
  T("...12 characters without look-alike letters", [k204, k205].every((k) => /^[a-hjkmnp-z2-9]{12}$/.test(k || "")));
  T("...and the key the IT person added by hand is left alone", wlan.private_preshared_keys.some((k) => k.password === IT_KEY.password && k.networkconf_id === IT_KEY.networkconf_id));
  T("the portal never gets the address or the API key back", !r.text.includes(API_KEY) && !r.text.includes(`127.0.0.1:${UNIFI}`) && integ.hasSecret === true);
  T("the run's note counts keys, never shows them", !r.text.includes(k204) && /2 room keys on Maiki Guests/.test(r.j.firstRun.note), r.j.firstRun.note);
  r = await call("POST", `${K}/integrations`, body({ name: "Second" }), admin);
  T("a property has one room-key controller at most (409)", r.s === 409);
  const rows = (await sqlRetry("SELECT room_id, state, key_sealed FROM room_wifi_keys WHERE property_id = ? ORDER BY room_id", [P])).rows;
  T("the keys are stored sealed, never in clear", rows.length === 2 && rows.every((x) => x.state === "active" && /^v1\./.test(x.key_sealed) && !x.key_sealed.includes(k204) && !x.key_sealed.includes(k205)), JSON.stringify(rows.map((x) => x.state)));

  // ================= what guests see
  r = await call("GET", "/v1/guest/stay", null, G204);
  T("the guest in 204 gets their room's Wi-Fi and key", r.s === 200 && r.j.wifi && r.j.wifi.perRoom === true && r.j.wifi.name === "Maiki Guests" && r.j.wifi.password === k204);
  T("...and never room 205's", !r.text.includes(k205));
  r = await call("GET", "/v1/guest/stay", null, G205);
  T("the guest in 205 gets their own, different key", r.j.wifi && r.j.wifi.password === k205 && !r.text.includes(k204));

  // casting: switched off until a manager turns it on, and only with the TV's Cast name
  const pair = (await call("POST", "/v1/tv/pair", {})).j;
  r = await call("POST", `${K}/media/screens`, { code: pair.code, name: "Room 204 TV", place: "room", roomId: "room_prop_kilimani_204", castName: "Room 204 TV" }, admin);
  T("the admin pairs room 204's TV with its Cast name", r.s === 201 && r.j.screen.castName === "Room 204 TV", JSON.stringify(r.j).slice(0, 160));
  const screenId = r.j.screen.id;
  const tvKey = (await call("POST", "/v1/tv/pair/poll", { pairId: pair.pairId, secret: pair.secret })).j.token;
  const tv = (p) => call("GET", p, null, null, { "x-maiki-screen": tvKey });
  r = await call("GET", "/v1/guest/media/tv", null, G204);
  T("casting is off by default: the guest sees no casting", r.s === 200 && !r.j.cast);
  r = await tv("/v1/tv/state");
  T("...nor does the TV", r.s === 200 && !r.j.cast);
  T("the TV welcome shows the room's own Wi-Fi key", r.j.welcome && r.j.welcome.wifi && r.j.welcome.wifi.perRoom === true && r.j.welcome.wifi.password === k204);
  T("front desk cannot switch casting on (403)", (await call("POST", `${K}/media/settings`, { guestCast: true }, front)).s === 403);
  r = await call("POST", `${K}/media/settings`, { guestCast: true }, admin);
  T("the admin switches casting on", r.s === 200);
  r = await call("GET", `${K}/media`, null, mgr);
  T("TV settings show casting on and how many rooms have a key", r.j.settings.guestCast === true && r.j.settings.roomWifi.on === true && r.j.settings.roomWifi.activeKeys === 2 && !r.text.includes(k204));
  r = await call("GET", "/v1/guest/media/tv", null, G204);
  T("the guest in 204 gets 'Watch your own apps' with the TV's Cast name and their key", r.j.cast && r.j.cast.name === "Room 204 TV" && r.j.cast.wifi.name === "Maiki Guests" && r.j.cast.wifi.password === k204, JSON.stringify(r.j.cast));
  r = await tv("/v1/tv/state");
  T("the TV shows the same, for its own room only", r.j.cast && r.j.cast.name === "Room 204 TV" && r.j.cast.wifi.password === k204 && !r.text.includes(k205));
  const tvVersion = r.j.version;
  r = await call("GET", "/v1/guest/media/tv", null, G205);
  T("room 205 has no TV with a Cast name, so no casting there", r.s === 200 && !r.j.cast);
  r = await call("POST", `/v1/media/screens/${screenId}`, { castName: "" }, admin);
  T("without a Cast name casting stops showing", r.s === 200 && !(await call("GET", "/v1/guest/media/tv", null, G204)).j.cast);
  await call("POST", `/v1/media/screens/${screenId}`, { castName: "Room 204 TV" }, admin);
  T("housekeeping cannot set a TV's Cast name (403)", (await call("POST", `/v1/media/screens/${screenId}`, { castName: "Hacked" }, hk)).s === 403);

  // ================= reception: the key's state, showing it, a new key
  r = await call("GET", `${K}/rooms/204`, null, front);
  T("reception sees room 204's key is ready, not the key", r.s === 200 && r.j.wifiKey && r.j.wifiKey.state === "active" && !r.text.includes(k204));
  T("housekeeping cannot see a room's key (403)", (await call("GET", `${K}/rooms/204/wifi-key`, null, hk)).s === 403);
  const stale = staleToken("u_frontdesk", "frontdesk");
  r = await call("GET", `${K}/rooms/204/wifi-key`, null, stale);
  T("showing a key needs a fresh sign-in (428 confirm it's you)", r.s === 428 && r.j.error === "step_up_required");
  T("...so does making a new one", (await call("POST", `${K}/rooms/204/wifi-key/renew`, {}, stale)).s === 428);
  r = await call("GET", `${K}/rooms/204/wifi-key`, null, front);
  T("after confirming, reception sees the key", r.s === 200 && r.j.key === k204);
  T("a room without a guest has no key (404)", (await call("GET", `${K}/rooms/${vacant}/wifi-key`, null, front)).s === 404);
  r = await call("POST", `${K}/rooms/204/wifi-key/renew`, {}, front);
  T("reception makes a new key for room 204", r.s === 200);
  const n204 = await until(() => { const k = keyFor(NET["204"]); return k && k !== k204 ? k : null; });
  T("...the controller gets the new key and the old one is gone", !!n204 && !wlan.private_preshared_keys.some((k) => k.password === k204));
  r = await until(async () => { const x = await call("GET", "/v1/guest/stay", null, G204); return x.j.wifi && x.j.wifi.password === n204 ? x : null; });
  T("...and the guest's app shows the new key", !!r);
  r = await tv("/v1/tv/state");
  T("...and so does the room's TV, under a new version so it redraws at once", r.j.cast && r.j.cast.wifi.password === n204 && r.j.welcome.wifi.password === n204 && r.j.version !== tvVersion && !r.text.includes(k204));
  T("making a key for an empty room is refused (409)", (await call("POST", `${K}/rooms/${vacant}/wifi-key/renew`, {}, front)).s === 409);
  // a new key made while a run is busy sending: that run must not mark it sent, nor forget the key it replaced
  wlan.private_preshared_keys = wlan.private_preshared_keys.filter((k) => k.networkconf_id !== NET["205"]); // something for the run to send
  slowPut = 1500;
  const putsAt = puts;
  const busyRun = call("POST", `/v1/integrations/${integ.id}/run`, {}, admin);
  await until(() => puts > putsAt, 3000); // the run's PUT has arrived; its answer comes 1.5 s later
  r = await call("POST", `${K}/rooms/204/wifi-key/renew`, {}, front);
  await busyRun; slowPut = 0;
  r = await sqlRetry("SELECT state FROM room_wifi_keys WHERE room_id = ? ORDER BY created_at", ["room_prop_kilimani_204"]);
  const mid = r.rows.map((x) => x.state).join();
  T("a key made during a busy run is not marked sent by it, and the old one is kept until it is off the controller", mid === "retiring,pending", mid);
  const m204 = await until(() => { const k = keyFor(NET["204"]); return k && k !== n204 ? k : null; }, 8000);
  T("...the next run sends it, and the key it replaced comes off the controller", !!m204 && !wlan.private_preshared_keys.some((k) => k.password === n204) && wlan.private_preshared_keys.filter((k) => k.networkconf_id === NET["204"]).length === 1,
    JSON.stringify(wlan.private_preshared_keys.map((k) => k.networkconf_id.slice(-4))));

  // ================= check-in and check-out
  r = await call("POST", `${K}/rooms/${vacant}/action`, { action: "check_in", walkIn: true, resident: "Cast Guest", departureAt: new Date(Date.now() + 2 * 86400000).toISOString() }, front);
  T(`a walk-in guest is checked in to room ${vacant}`, r.s === 200, JSON.stringify(r.j).slice(0, 160));
  const kv = await until(() => keyFor(NET.V));
  T("...and their room's key reaches the controller straight away", !!kv && ![k204, n204, k205].includes(kv));
  r = await call("POST", `${K}/rooms/${vacant}/action`, { action: "check_out" }, front);
  T("the guest checks out", r.s === 200, JSON.stringify(r.j).slice(0, 160));
  T("...and their key comes off the controller at once", !!(await until(() => !keyFor(NET.V))));
  r = await until(async () => { const x = await sqlRetry("SELECT COUNT(*) AS n FROM room_wifi_keys WHERE property_id = ? AND room_id = ?", [P, `room_${P}_${vacant}`]); return Number(x.rows[0].n) === 0 ? x : null; });
  T("...and Maiki forgets it", !!r);

  // ================= a room that is not on the list keeps the property's own Wi-Fi
  const other = (await sqlRetry("SELECT number FROM rooms WHERE property_id = ? AND status = 'vacant' AND number NOT IN ('204','205',?) ORDER BY number LIMIT 1", [P, vacant])).rows[0].number;
  await call("POST", `${K}/rooms/${other}/action`, { action: "check_in", walkIn: true, resident: "Other Guest", departureAt: new Date(Date.now() + 86400000).toISOString() }, front);
  const Gother = await guestOf(other);
  r = await call("GET", "/v1/guest/stay", null, Gother);
  T(`room ${other} has no network of its own: its guest gets the property's Wi-Fi, not "ask reception"`, r.s === 200 && (!r.j.wifi || !r.j.wifi.perRoom), JSON.stringify(r.j.wifi));
  T("...and reception's room page shows no key for it", (await call("GET", `${K}/rooms/${other}`, null, front)).j.wifiKey === null);
  await call("POST", `${K}/rooms/${other}/action`, { action: "check_out" }, front);

  // ================= the controller cannot be reached
  down = true;
  r = await call("POST", `${K}/rooms/205/wifi-key/renew`, {}, front);
  T("a new key while the controller is down is accepted", r.s === 200);
  r = await until(async () => { const x = await call("GET", `${K}/rooms/205`, null, front); return x.j.wifiKey && x.j.wifiKey.state === "failed" ? x : null; });
  T("...reception sees it could not be sent, and why", !!r && /503/.test(r.j.wifiKey.problem), r ? r.j.wifiKey.problem : "");
  r = await call("GET", "/v1/guest/stay", null, G205);
  T("...the guest sees no key, never an unsent one ('Ask reception')", r.j.wifi && r.j.wifi.perRoom === true && r.j.wifi.password === null);
  r = await call("GET", "/v1/me/inbox", null, front);
  const notes = (r.j.items || r.j.inbox || []).filter((n) => n.kind === "room_wifi_failed");
  T("...reception hears about it once in the inbox", notes.length === 1 && /Room 205/.test(notes[0].title), JSON.stringify(r.j).slice(0, 200));
  await call("POST", `/v1/integrations/${integ.id}/run`, {}, admin);
  r = await call("GET", "/v1/me/inbox", null, front);
  T("...not again on the next failed try", (r.j.items || r.j.inbox || []).filter((n) => n.kind === "room_wifi_failed").length === 1);
  down = false;
  r = await call("POST", `/v1/integrations/${integ.id}/run`, {}, admin);
  const n205 = keyFor(NET["205"]);
  T("when the controller is back the key is sent", r.s === 200 && r.j.run.ok && !!n205 && n205 !== k205);
  r = await call("GET", "/v1/guest/stay", null, G205);
  T("...and the guest sees it", r.j.wifi && r.j.wifi.password === n205);
  T("the IT person's own key is still there after all of it", wlan.private_preshared_keys.some((k) => k.password === IT_KEY.password));
  const putsBefore = puts;
  await call("POST", `/v1/integrations/${integ.id}/run`, {}, admin);
  T("a run with nothing to change sends nothing", puts === putsBefore);

  // ================= nothing leaks
  const allKeys = [k204, n204, m204, k205, n205, kv].filter(Boolean);
  r = await call("GET", "/v1/audit-log?limit=500", null, admin);
  T("the audit trail records key changes without the keys", (r.j.entries || []).some((e) => e.action === "roomwifi.key_renewed") && (r.j.entries || []).some((e) => e.action === "roomwifi.key_viewed") && allKeys.every((k) => !r.text.includes(k)));
  T("...and the failed push", (r.j.entries || []).some((e) => e.action === "roomwifi.push_failed"));
  r = await call("GET", `/v1/integrations/${integ.id}/runs`, null, admin);
  T("the integration history has no keys either", r.s === 200 && allKeys.every((k) => !r.text.includes(k)));
  r = await call("GET", `${K}/integrations`, null, admin);
  T("nor the integrations page", allKeys.every((k) => !r.text.includes(k)) && !r.text.includes(API_KEY));

  // ================= a wrong API key
  r = await call("POST", `/v1/integrations/${integ.id}`, { url: `http://127.0.0.1:${UNIFI}`, token: "wrong-key" }, admin);
  T("the admin can change the API key", r.s === 200);
  r = await call("POST", `/v1/integrations/${integ.id}/run`, {}, admin);
  T("a wrong API key shows plainly", r.s === 200 && !r.j.run.ok && /refused the API key/.test(r.j.run.note), r.j.run.note);
  r = await call("POST", `/v1/integrations/${integ.id}`, { url: `http://127.0.0.1:${UNIFI}` }, admin);
  T("changing the address without the API key is refused", r.s === 400 && /API key/.test(r.j.detail || ""));
  await call("POST", `/v1/integrations/${integ.id}`, { url: `http://127.0.0.1:${UNIFI}`, token: API_KEY }, admin);

  // ================= removing the controller
  r = await call("POST", `/v1/integrations/${integ.id}/remove`, {}, admin);
  T("removing the controller takes Maiki's keys off it first", r.s === 200 && !r.j.keysLeft && wlan.private_preshared_keys.length === 1 && wlan.private_preshared_keys[0].password === IT_KEY.password);
  r = await sqlRetry("SELECT COUNT(*) AS n FROM room_wifi_keys WHERE property_id = ?", [P]);
  T("...and forgets them", Number(r.rows[0].n) === 0);
  r = await call("GET", "/v1/guest/stay", null, G205);
  T("guests get the property's own Wi-Fi again", !r.j.wifi || !r.j.wifi.perRoom);
  T("...and no casting without room keys", !(await call("GET", "/v1/guest/media/tv", null, G204)).j.cast);

  console.log(`\n${pass} passed, ${fail} failed`);
  unifi.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
