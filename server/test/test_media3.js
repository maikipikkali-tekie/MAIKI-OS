// Maiki Media, the lineup and the room-TV experience:
//   - programmes at set times may not clash: an exact repeat or one that runs into another is refused with the reason
//     (also across midnight), other days and other date ranges are fine, and an end date before the start is refused;
//     a lineup that comes to clash later (a title made longer) is marked in the guide, with what wins;
//   - the TV guide on the TV: every channel with now, next and later, and the details of each programme;
//   - films on demand on room TVs: off until the property switches it on, within the age limit, a title can be kept
//     off, lobby screens never get it; the guest's phone starts, pauses, resumes and stops a film on the room TV;
//   - the server's disk: an upload that would leave too little free space is refused and audited, the super admins
//     are told, and half-finished upload files left by a restart are cleaned away.
// Usage: node --no-warnings test/test_media3.js
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4523, FULL_PORT = 4524, OFF_PORT = 4525;
const BASE = { MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000", MAIKI_VISION_DEMO: "0", MAIKI_PUSH: "off", MAIKI_PAYMENT_SIMULATOR: "0" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
let port = PORT;
const call = (method, p, body, token, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { const b = Buffer.concat(ch); let j = {}; try { j = JSON.parse(b.toString() || "{}"); } catch {} resolve({ s: res.statusCode, j, b, h: res.headers }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(250); } return null; };
const K = "/v1/properties/prop_kilimani", R = `${K}/rooms`;
const inHours = (h) => new Date(Date.now() + h * 3600000).toISOString();
const kids = [];
const start = (p, env) => { const s = spawn("node", ["--no-warnings", "server.js"], { env: { ...process.env, ...env, PORT: String(p) }, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" }); kids.push(s); return s; };
process.on("exit", () => { for (const k of kids) try { k.kill("SIGKILL"); } catch {} });

(async () => {
  start(PORT, { ...TD.fresh("test_media3"), ...BASE });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk");
  const tv = (key, p) => call("GET", p, null, null, { "x-maiki-screen": key });
  const pair = async (name, place, extra = {}) => {
    const p = (await call("POST", "/v1/tv/pair", {})).j;
    const r = await call("POST", `${K}/media/screens`, { code: p.code, name, place, ...extra }, sup);
    return { screen: r.j.screen, key: (await call("POST", "/v1/tv/pair/poll", { pairId: p.pairId, secret: p.secret })).j.token };
  };
  const ov = (await call("GET", `${K}/media`, null, mgr)).j;
  const movies = ov.channels.find((c) => c.number === 2), welcome = ov.channels.find((c) => c.number === 1);
  const items = (await call("GET", `${K}/media/library`, null, mgr)).j.items;
  const city = items.find((i) => i.title === "City Lights"), sav = items.find((i) => i.title === "Savannah Sunrise");
  const ep1 = items.find((i) => i.kind === "episode" && i.episode === 1);
  T("the demo library has two films and an episode", !!city && !!sav && !!ep1 && city.kind === "film", items.map((i) => i.title).join(", "));
  // lengths a real lineup has: City Lights 90 min, Savannah Sunrise 100 min
  let r = await call("POST", `/v1/media/items/${city.id}`, { durationSec: 90 * 60, genre: "Drama", description: "A night in the city.", year: 2023, rating: "16" }, mgr);
  T("City Lights is given its real length and details", r.s === 200, JSON.stringify(r.j).slice(0, 200));
  await call("POST", `/v1/media/items/${sav.id}`, { durationSec: 100 * 60, rating: "pg" }, mgr);
  const slots = `/v1/media/channels/${movies.id}/slots`;
  let g = (await call("GET", `/v1/media/channels/${movies.id}/guide`, null, mgr)).j;
  const seeded = g.slots.find((s) => s.mediaId === city.id);
  T("the demo shows City Lights at 20:00 every day, ending 21:30", !!seeded && seeded.time === "20:00" && seeded.endTime === "21:30" && seeded.clash === null && seeded.problem === null, JSON.stringify(g.slots));

  // ================= no duplicates, no overlaps
  r = await call("POST", slots, { mediaId: city.id, time: "20:00", days: "1234567" }, mgr);
  T("the same programme at the same time again is refused", r.s === 409 && r.j.error === "programme_clash" && /City Lights.*already on at 20:00/.test(r.j.detail), JSON.stringify(r.j));
  r = await call("POST", slots, { mediaId: sav.id, time: "21:00", days: "6" }, mgr);
  T("one that runs into it is refused, saying with what and when", r.s === 409 && /runs into City Lights, 20:00.21:30/.test(r.j.detail) && /pick another time/.test(r.j.detail), r.j.detail);
  r = await call("POST", slots, { mediaId: sav.id, time: "18:30", days: "6" }, mgr);
  T("one that would still be running at 20:00 is refused too", r.s === 409 && /City Lights/.test(r.j.detail), r.j.detail);
  r = await call("POST", slots, { mediaId: sav.id, time: "21:30", days: "67" }, mgr);
  T("straight after it is fine", r.s === 201, JSON.stringify(r.j));
  r = await call("POST", slots, { mediaId: sav.id, time: "21:30", days: "67" }, mgr);
  T("...and adding that twice is refused", r.s === 409 && /already on at 21:30 \(weekends\)/.test(r.j.detail), r.j.detail);
  // across midnight: Sunday 23:30 runs to 01:10 on Monday
  r = await call("POST", slots, { mediaId: sav.id, time: "23:30", days: "7" }, mgr);
  T("a late Sunday film is added", r.s === 201, JSON.stringify(r.j));
  r = await call("POST", slots, { mediaId: ep1.id, time: "00:30", days: "1" }, mgr);
  T("a Monday 00:30 programme runs into Sunday's late film and is refused", r.s === 409 && /Savannah Sunrise, 23:30.01:10 \(Sun\)/.test(r.j.detail), r.j.detail);
  r = await call("POST", slots, { mediaId: ep1.id, time: "00:30", days: "2" }, mgr);
  T("...on Tuesday it is fine", r.s === 201);
  r = await call("POST", slots, { mediaId: ep1.id, time: "01:30", days: "1" }, mgr);
  T("...and on Monday after the film ends too", r.s === 201);
  // date ranges
  r = await call("POST", slots, { mediaId: sav.id, time: "20:00", days: "1234567", fromDate: "2030-01-01", toDate: "2030-01-31" }, mgr);
  T("the same time in a range that meets the every-day showing is refused", r.s === 409);
  r = await call("POST", slots, { mediaId: sav.id, time: "15:00", days: "1", fromDate: "2030-01-01", toDate: "2030-01-31" }, mgr);
  T("a January special is added", r.s === 201);
  r = await call("POST", slots, { mediaId: city.id, time: "15:00", days: "1", fromDate: "2030-02-01", toDate: "2030-02-28" }, mgr);
  T("the same slot in February does not meet January's and is fine", r.s === 201, JSON.stringify(r.j));
  r = await call("POST", slots, { mediaId: city.id, time: "15:00", days: "1", fromDate: "2030-01-20" }, mgr);
  T("an open-ended run that starts inside January is refused", r.s === 409);
  r = await call("POST", slots, { mediaId: city.id, time: "10:00", days: "3", fromDate: "2030-03-10", toDate: "2030-03-01" }, mgr);
  T("an end date before the start date is refused", r.s === 400 && /end date is before the start date/.test(r.j.detail), r.j.detail);
  r = await call("POST", `/v1/media/channels/${welcome.id}/slots`, { mediaId: sav.id, time: "20:00", days: "1234567" }, mgr);
  T("another channel may show something at the same time", r.s === 201);

  // ================= a lineup that comes to clash later is marked
  r = await call("POST", slots, { mediaId: ep1.id, time: "22:00", days: "6" }, mgr);
  T("Saturday 22:00 is still inside Savannah Sunrise (21:30-23:10) and is refused", r.s === 409, r.j.detail);
  r = await call("POST", slots, { mediaId: ep1.id, time: "23:15", days: "6" }, mgr);
  T("Saturday 23:15: an episode after Savannah Sunrise ends at 23:10", r.s === 201, JSON.stringify(r.j));
  await call("POST", `/v1/media/items/${sav.id}`, { durationSec: 120 * 60 }, mgr); // now 21:30-23:30 on Saturdays
  g = (await call("GET", `/v1/media/channels/${movies.id}/guide`, null, mgr)).j;
  const ep2315 = g.slots.find((s) => s.mediaId === ep1.id && s.time === "23:15");
  T("the guide marks the episode that now clashes, with what wins", !!ep2315 && ep2315.clash && ep2315.clash.title === "Savannah Sunrise" && ep2315.clash.span === "21:30–23:30", JSON.stringify(ep2315));
  T("...and not the film that started first", g.slots.filter((s) => s.mediaId === sav.id && s.time === "21:30").every((s) => s.clash === null));
  T("each programme in the guide shows when it ends", g.slots.every((s) => s.endTime === null || /^\d\d:\d\d$/.test(s.endTime)));
  await call("POST", `/v1/media/items/${sav.id}`, { durationSec: 100 * 60 }, mgr);
  r = await call("GET", "/v1/audit-log?action=media.programme_added&limit=50", null, sup);
  T("each programme added is audited", (r.j.entries || []).length >= 8);

  // ================= the TV guide on the TV
  const room = await pair("Room 109 TV", "room", { roomId: "room_prop_kilimani_109", channelId: welcome.id });
  const lobby = await pair("Lobby TV", "lobby", { channelId: welcome.id });
  r = await tv(room.key, "/v1/tv/guide");
  T("the room TV gets the guide for its channels", r.s === 200 && r.j.channels.length >= 2 && r.j.channels.every((c) => typeof c.number === "number" && "now" in c && "next" in c && Array.isArray(c.later)), JSON.stringify(r.j).slice(0, 300));
  const mc = r.j.channels.find((c) => c.id === movies.id);
  T("...with now and next on the movie channel", !!mc && !!mc.now && !!mc.next && Date.parse(mc.now.end) > Date.now() && Date.parse(mc.next.start) >= Date.parse(mc.now.end) - 1000, JSON.stringify(mc).slice(0, 300));
  const entries = r.j.channels.flatMap((c) => [c.now, c.next, ...c.later]).filter(Boolean);
  T("no advert breaks are listed in the guide", entries.every((e) => e.kind !== "ad"));
  const cityEntry = entries.find((e) => e.mediaId === city.id);
  T("a film in the guide carries its details", !cityEntry || (cityEntry.genre === "Drama" && cityEntry.year === 2023 && cityEntry.rating === "16" && /night in the city/.test(cityEntry.description)), JSON.stringify(cityEntry));
  T("the guide needs a paired TV", (await call("GET", "/v1/tv/guide")).s === 401 || (await call("GET", "/v1/tv/guide")).s === 403);
  r = await tv(room.key, `/v1/tv/channels/${movies.id}/schedule`);
  T("the TV's schedule carries the details for its info banner", r.s === 200 && Object.values(r.j.media || {}).some((m) => m.genre === "Drama" && m.durationSec === 5400), JSON.stringify(Object.values(r.j.media || {})[0] || {}));

  // ================= films on demand
  let st = (await tv(room.key, "/v1/tv/state")).j;
  T("films on demand are off until the property switches them on", st.onDemand === false && ov.settings.onDemand === false && ov.settings.onDemandRating === "16");
  T("...so the room TV gets no film list", (await tv(room.key, "/v1/tv/films")).s === 404);
  r = await call("POST", `${K}/media/settings`, { onDemand: true, onDemandRating: "16" }, sup);
  T("the manager switches films on demand on, up to 16+", r.s === 200, JSON.stringify(r.j).slice(0, 200));
  T("...which is audited", ((await call("GET", "/v1/audit-log?action=media.settings_changed&limit=5", null, sup)).j.entries || []).length >= 1);
  T("a rating that does not exist is refused", (await call("POST", `${K}/media/settings`, { onDemandRating: "21" }, sup)).s === 400);
  st = (await tv(room.key, "/v1/tv/state")).j;
  T("the room TV now offers films", st.onDemand === true);
  r = await tv(room.key, "/v1/tv/films");
  const ids = (r.j.films || []).map((f) => f.id);
  T("the list has the films and episodes, films first, with links to play", r.s === 200 && ids.includes(city.id) && ids.includes(sav.id) && ids.includes(ep1.id) && r.j.films[0].kind === "film" && r.j.films.every((f) => /^\/v1\/media\/file\//.test(f.url || "") || /sig=/.test(f.url || "")), JSON.stringify(r.j.films?.[0]));
  T("...and never adverts or channel fillers", (r.j.films || []).every((f) => f.kind === "film" || f.kind === "episode"));
  const play = await call("GET", r.j.films.find((f) => f.id === city.id).url);
  T("a film's link plays", play.s === 200 || play.s === 206, String(play.s));
  await call("POST", `/v1/media/items/${city.id}`, { rating: "18" }, mgr);
  T("an 18+ film is held back under a 16+ limit", !((await tv(room.key, "/v1/tv/films")).j.films || []).some((f) => f.id === city.id));
  await call("POST", `${K}/media/settings`, { onDemandRating: "18" }, sup);
  T("...and offered when the limit is 18+", ((await tv(room.key, "/v1/tv/films")).j.films || []).some((f) => f.id === city.id));
  r = await call("POST", `/v1/media/items/${sav.id}`, { onDemand: false }, mgr);
  T("staff keep one title off the list", r.s === 200 && r.j.item?.onDemand === false, JSON.stringify(r.j).slice(0, 200));
  T("...and it is not offered", !((await tv(room.key, "/v1/tv/films")).j.films || []).some((f) => f.id === sav.id));
  T("a lobby TV never gets films on demand", (await tv(lobby.key, "/v1/tv/films")).s === 404 && (await tv(lobby.key, "/v1/tv/state")).j.onDemand === false);

  // ================= the guest's phone starts a film
  await call("POST", `${R}/109/action`, { action: "book", arrivalAt: inHours(1), departureAt: inHours(30), resident: "Amani Otieno" }, front);
  await call("POST", `${R}/109/action`, { action: "check_in" }, front);
  const code = (await call("POST", `${R}/109/access-code`, { hours: 24 }, front)).j.code;
  const G = (await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "109", code })).j.token;
  r = await call("GET", "/v1/guest/media/tv", null, G);
  T("the guest's phone lists the films, without links", r.s === 200 && (r.j.films || []).some((f) => f.id === city.id) && (r.j.films || []).every((f) => !f.url), JSON.stringify(r.j.films?.[0]));
  const seq0 = (await tv(room.key, "/v1/tv/commands")).j.seq;
  r = await call("POST", "/v1/guest/media/tv", { kind: "film", mediaId: city.id }, G);
  T("the guest starts City Lights from the phone", r.s === 200 && r.j.sent === 1, JSON.stringify(r.j));
  for (const kind of ["pause", "resume", "stop"]) await call("POST", "/v1/guest/media/tv", { kind }, G);
  r = await tv(room.key, `/v1/tv/commands?after=${seq0}`);
  const kinds = (r.j.commands || []).map((c) => c.kind);
  T("the room TV gets the film, pause, play and stop in order", JSON.stringify(kinds) === JSON.stringify(["film", "pause", "resume", "stop"]) && r.j.commands[0].mediaId === city.id, JSON.stringify(r.j.commands));
  r = await call("POST", "/v1/guest/media/tv", { kind: "film", mediaId: sav.id }, G);
  T("a title kept off the list cannot be started", r.s === 400 && /not available on your TV/.test(r.j.detail));
  T("nor can an advert or a made-up id", (await call("POST", "/v1/guest/media/tv", { kind: "film", mediaId: "med_nope" }, G)).s === 400);
  r = await call("GET", "/v1/audit-log?action=guest.tv_command&limit=20", null, sup);
  T("the guest's film choice is audited with the title's id", (r.j.entries || []).some((e) => e.details?.kind === "film" && e.details?.mediaId === city.id), JSON.stringify((r.j.entries || [])[0]?.details));
  await call("POST", `${K}/media/settings`, { onDemand: false }, sup);
  T("switching it off again stops the phone starting films", (await call("POST", "/v1/guest/media/tv", { kind: "film", mediaId: city.id }, G)).s === 400 && !((await call("GET", "/v1/guest/media/tv", null, G)).j.films || []).length);

  // ================= Movies & series: watch on a phone or laptop
  const ov2 = (await call("GET", `${K}/media`, null, mgr)).j;
  T("Movies & series is off for guests and staff until switched on", ov2.settings.guestWatch === false && ov2.settings.staffWatch === false);
  T("...so the guest's list and the staff list are 404", (await call("GET", "/v1/guest/media/watch", null, G)).s === 404 && (await call("GET", `${K}/media/watch`, null, front)).s === 404);
  T("the front desk cannot switch it (TV settings need media setup)", (await call("POST", `${K}/media/settings`, { guestWatch: true }, front)).s === 403);
  r = await call("POST", `${K}/media/settings`, { guestWatch: true }, sup);
  T("switched on for guests", r.s === 200 && (await call("GET", `${K}/media`, null, mgr)).j.settings.guestWatch === true);
  r = await call("GET", "/v1/guest/media/watch", null, G);
  const wids = (r.j.titles || []).map((f) => f.id);
  T("the guest lists the on-demand films and episodes, each with a play link", r.s === 200 && wids.includes(city.id) && wids.includes(ep1.id) && r.j.titles.every((f) => /^\/v1\/media\/file\//.test(f.url)), JSON.stringify(r.j).slice(0, 200));
  T("...not titles kept off on-demand, nor adverts", !wids.includes(sav.id) && r.j.titles.every((f) => f.kind === "film" || f.kind === "episode"));
  T("...and the episode carries its series, season and number", r.j.titles.some((f) => f.id === ep1.id && f.series && f.season != null && f.episode != null));
  const gp = await call("GET", r.j.titles.find((f) => f.id === city.id).url, null, null, { Range: "bytes=0-99" });
  T("...and the film plays on the guest's phone", gp.s === 206 || gp.s === 200, String(gp.s));
  T("the room TVs' own switch does not decide it (films on demand on TVs is off)", r.s === 200);
  T("staff still get 404 while only guests are switched on", (await call("GET", `${K}/media/watch`, null, front)).s === 404);
  r = await call("GET", `${K}/media/watch?check=1`, null, front);
  T("...the portal's menu check says off, without a 404", r.s === 200 && r.j.on === false && !r.j.titles);
  await call("POST", `${K}/media/settings`, { staffWatch: true }, sup);
  r = await call("GET", `${K}/media/watch`, null, front);
  T("switched on for staff: the front desk lists the same titles", r.s === 200 && (r.j.titles || []).some((f) => f.id === city.id));
  T("...and the menu check says on", (await call("GET", `${K}/media/watch?check=1`, null, front)).j.on === true);
  T("the menu check is refused to guests and other properties' staff", (await call("GET", `${K}/media/watch?check=1`, null, G)).s === 404 && (await call("GET", "/v1/properties/prop_other/media/watch?check=1", null, front)).s === 404);
  T("a guest cannot use the staff list", (await call("GET", `${K}/media/watch`, null, G)).s === 404);
  T("staff cannot list another property's titles", (await call("GET", "/v1/properties/prop_other/media/watch", null, front)).s === 404);
  T("signed out, no list", (await call("GET", "/v1/guest/media/watch")).s === 401 && (await call("GET", `${K}/media/watch`)).s === 401);
  await call("POST", `${K}/media/settings`, { onDemandRating: "16" }, sup);
  T("the age limit applies here too (the 18+ film is held back)", !((await call("GET", "/v1/guest/media/watch", null, G)).j.titles || []).some((f) => f.id === city.id));
  await call("POST", `${K}/media/settings`, { guestWatch: false, staffWatch: false }, sup);
  T("switched off again: both 404", (await call("GET", "/v1/guest/media/watch", null, G)).s === 404 && (await call("GET", `${K}/media/watch`, null, front)).s === 404);
  r = await call("GET", "/v1/audit-log?action=media.settings_changed&limit=10", null, sup);
  T("the switches are audited", (r.j.entries || []).some((e) => (e.details?.changed || []).includes("guestWatch")));

  // ================= "Guests can see films and series": hidden from guests everywhere, nothing removed
  const filmKinds = (list) => list.filter((e) => e.itemKind === "film" || e.itemKind === "episode");
  const onTv = async (key, ch) => (await tv(key, `/v1/tv/channels/${ch}/schedule`)).j.entries || [];
  const guideFilms = async (key) => filmKinds(((await tv(key, "/v1/tv/guide")).j.channels || []).flatMap((c) => [c.now, c.next, ...(c.later || [])]).filter(Boolean));
  T("guests see films and series until a manager turns it off", (await call("GET", `${K}/media`, null, mgr)).j.settings.guestFilms === true);
  await call("POST", `${K}/media/settings`, { onDemand: true, onDemandRating: "18", guestWatch: true, staffWatch: true }, sup);
  T("...so today the movie channel, the guide, On demand and the Watch tab all have films",
    filmKinds(await onTv(room.key, movies.id)).length > 0 && (await guideFilms(room.key)).length > 0 && ((await tv(room.key, "/v1/tv/films")).j.films || []).length > 0 && ((await call("GET", "/v1/guest/media/watch", null, G)).j.titles || []).length > 0);
  const libBefore = (await call("GET", `${K}/media/library`, null, mgr)).j.items.length, slotsBefore = (await call("GET", `/v1/media/channels/${movies.id}/guide`, null, mgr)).j.slots.length;
  T("the front desk cannot turn it off (TV settings need media setup)", (await call("POST", `${K}/media/settings`, { guestFilms: false }, front)).s === 403);
  const lobbyVersion = (await tv(lobby.key, "/v1/tv/state")).j.version;
  r = await call("POST", `${K}/media/settings`, { guestFilms: false }, sup);
  T("the lobby TV's state changes at once, so it reloads its channel within seconds", !!lobbyVersion && (await tv(lobby.key, "/v1/tv/state")).j.version !== lobbyVersion);
  T("the manager turns films off for guests", r.s === 200 && (await call("GET", `${K}/media`, null, mgr)).j.settings.guestFilms === false);
  T("the room TV's movie channel plays no film or episode", filmKinds(await onTv(room.key, movies.id)).length === 0);
  T("...nor does the lobby TV's channel", filmKinds(await onTv(lobby.key, welcome.id)).length === 0);
  T("...the TV guide lists none", (await guideFilms(room.key)).length === 0 && (await guideFilms(lobby.key)).length === 0);
  st = (await tv(room.key, "/v1/tv/state")).j;
  T("...the room TV has no On demand list", st.onDemand === false && (await tv(room.key, "/v1/tv/films")).s === 404);
  r = await call("GET", "/v1/guest/media/tv", null, G);
  T("...the guest's phone lists no films and cannot start one", r.s === 200 && !(r.j.films || []).length && (await call("POST", "/v1/guest/media/tv", { kind: "film", mediaId: ep1.id }, G)).s === 400);
  r = await call("GET", "/v1/guest/media/watch", null, G);
  T("...and the guest app's Watch tab is empty", r.s === 200 && (r.j.titles || []).length === 0);
  r = await call("GET", `${K}/media/watch`, null, front);
  T("staff still watch every title in the portal", r.s === 200 && (r.j.titles || []).some((f) => f.id === city.id) && (r.j.titles || []).some((f) => f.id === ep1.id));
  T("nothing is removed: the library and the channel's timetable are the same",
    (await call("GET", `${K}/media/library`, null, mgr)).j.items.length === libBefore && (await call("GET", `/v1/media/channels/${movies.id}/guide`, null, mgr)).j.slots.length === slotsBefore);
  T("...and the portal's own look at the channel still shows the films", filmKinds((await call("GET", `/v1/media/channels/${movies.id}/guide`, null, mgr)).j.entries || []).length > 0);
  r = await call("GET", "/v1/audit-log?action=media.settings_changed&limit=5", null, sup);
  T("turning it off is audited, saying which way", (r.j.entries || []).some((e) => e.details?.guestFilms === false));
  await call("POST", `${K}/media/settings`, { guestFilms: true }, sup);
  T("turned back on, the films come back on the channel and On demand",
    filmKinds(await onTv(room.key, movies.id)).length > 0 && ((await tv(room.key, "/v1/tv/films")).j.films || []).some((f) => f.id === city.id) && ((await call("GET", "/v1/guest/media/watch", null, G)).j.titles || []).length > 0);
  await call("POST", `${K}/media/settings`, { onDemand: false, onDemandRating: "16", guestWatch: false, staffWatch: false }, sup);

  // ================= the server's disk
  port = FULL_PORT;
  const fullEnv = TD.fresh("test_media3-full");
  const tmpDir = path.join(fullEnv.MAIKI_UPLOADS_DIR, "media", "tmp");
  fs.mkdirSync(tmpDir, { recursive: true });
  const orphan = path.join(tmpDir, "med_000000000000.deadbeef.part"), young = path.join(tmpDir, "med_111111111111.cafebabe.part");
  fs.writeFileSync(orphan, Buffer.alloc(1024)); fs.writeFileSync(young, Buffer.alloc(1024));
  const old = new Date(Date.now() - 3600000); fs.utimesSync(orphan, old, old);
  // a reserve bigger than any disk: every upload would eat into it
  start(FULL_PORT, { ...fullEnv, ...BASE, MAIKI_DISK_RESERVE_MB: "999999999", MAIKI_DISK_ALERTS: "1", MAIKI_DISK_SWEEP_MS: "1000", MAIKI_MEDIA_INTERVAL_MS: "1000" });
  await TD.waitReady(FULL_PORT);
  const sup2 = await tok("u_admin"), mgr2 = await tok("u_manager");
  r = await call("POST", `${K}/media/uploads`, { name: "Big film.mp4", size: 50 * 1024 * 1024, kind: "film" }, mgr2);
  T("an upload that would fill the disk is refused before a byte is sent", r.s === 507 && r.j.error === "insufficient_storage" && /disk is nearly full/.test(r.j.detail) && /must stay free for the database/.test(r.j.detail), JSON.stringify(r.j));
  r = await call("GET", "/v1/audit-log?action=media.disk_full&limit=5", null, sup2);
  T("...and audited with the free space at the time", (r.j.entries || []).length === 1 && Number.isFinite(r.j.entries[0].details.freeBytes), JSON.stringify((r.j.entries || [])[0]?.details));
  const inbox = await until(async () => { const x = (await call("GET", "/v1/me/inbox", null, sup2)).j; return JSON.stringify(x).includes("Server disk full") ? x : null; }, 8000);
  T("the super admin is told in the inbox that the disk is full", !!inbox);
  const gone = await until(async () => !fs.existsSync(orphan), 8000);
  T("a half-finished upload file left by a restart is cleaned away", !!gone);
  T("...but a fresh one is left alone for a while", fs.existsSync(young));

  // ================= the media module switched off
  port = OFF_PORT;
  start(OFF_PORT, { ...TD.fresh("test_media3-off"), ...BASE, MAIKI_MODULES_OFF: "media" });
  await TD.waitReady(OFF_PORT);
  T("with media off, the TV guide and films are gone (404)", (await call("GET", "/v1/tv/guide")).s === 404 && (await call("GET", "/v1/tv/films")).s === 404);

  console.log(`\n${pass} passed, ${fail} failed`);
  for (const k of kids) try { k.kill("SIGKILL"); } catch {}
  await sleep(300);
  for (const n of ["test_media3", "test_media3-full", "test_media3-off"]) TD.cleanup(n);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); for (const k of kids) try { k.kill("SIGKILL"); } catch {} process.exit(1); });
