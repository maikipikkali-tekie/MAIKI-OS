// Maiki Media: the media folder is scanned (kinds and lengths read from the files), channels build a running order
// with programmes and advert breaks, TVs pair with a 6-digit code and get a key that only works for their property,
// files play through signed links with seeking, uploads come in checked chunks, and every role sees only what it may.
// A throwaway media folder with small made-up files stands in for the property's films and adverts.
// Usage: node --no-warnings test/test_media.js
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4440;
const MEDIA = path.join(ROOT, "test_media-folder");
const ENV = { ...process.env, ...TD.fresh("test_media"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  MAIKI_MEDIA_DIR: MEDIA, MAIKI_MEDIA_MAX_MB: "1", MAIKI_MEDIA_UPLOAD_RATE: "200", MAIKI_VISION_DEMO: "0", MAIKI_PUSH: "off", MAIKI_PAYMENT_SIMULATOR: "0" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token, headers = {}) => new Promise((resolve, reject) => {
  const raw = Buffer.isBuffer(body);
  const data = body == null ? null : raw ? body : JSON.stringify(body);
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": raw ? "application/octet-stream" : "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { const b = Buffer.concat(ch); let j = {}; try { j = JSON.parse(b.toString() || "{}"); } catch {} resolve({ s: res.statusCode, j, b, h: res.headers }); }); });
  r.on("error", reject); if (data) r.write(data); r.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const K = "/v1/properties/prop_kilimani";

// ---- small made-up media files (only their headers matter to Maiki)
const box = (type, payload) => { const b = Buffer.alloc(8 + payload.length); b.writeUInt32BE(8 + payload.length, 0); b.write(type, 4, "latin1"); payload.copy(b, 8); return b; };
function mp4(seconds) {
  const ftyp = box("ftyp", Buffer.from("isom\0\0\x02\0isommp41", "latin1"));
  const mvhd = Buffer.alloc(100); mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(seconds * 1000, 16);
  return Buffer.concat([ftyp, box("moov", box("mvhd", mvhd)), box("mdat", Buffer.alloc(4000, 7))]);
}
function webm(seconds) {
  const dur = Buffer.alloc(8); dur.writeDoubleBE(seconds * 1000);
  return Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x88, 0x42, 0x82, 0x84]), Buffer.from("webm"), Buffer.from([0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40, 0x44, 0x89, 0x88]), dur, Buffer.alloc(3000, 3)]);
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(600, 1)]);
function makeFolder() {
  fs.rmSync(MEDIA, { recursive: true, force: true });
  const put = (rel, b) => { const p = path.join(MEDIA, "prop_kilimani", rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, b); };
  put("Welcome/Karibu Kilimani.mp4", mp4(30));
  put("Films/Nairobi Nights (2021).mp4", mp4(5400));
  put("Shows/Kitchen Stories S01E02 Ugali.webm", webm(1500));
  put("Adverts/Spa Offer.mp4", mp4(20));
  put("Lobby/Breakfast.png", PNG);
  put("Old/Archive Tape.mkv", Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from("matroska"), Buffer.alloc(100)]));
  put(".hidden/Secret.mp4", mp4(10));
}
let srv;

(async () => {
  makeFolder();
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk"), hk = await tok("u_housekeeping"), joel = await tok("u_technician");

  // ================= the library from the folder
  let r = await call("GET", `${K}/media/library`, null, mgr);
  const items = r.j.items || [];
  const by = (t) => items.find((i) => i.title === t);
  T("the folder was scanned at start: 6 files (hidden folders skipped)", r.s === 200 && items.length === 6, items.map((i) => i.title).join(", "));
  T("a file in Welcome/ is a video, 30 s long (read from the MP4 header)", by("Karibu Kilimani") && by("Karibu Kilimani").kind === "video" && by("Karibu Kilimani").durationSec === 30);
  T("'Title (Year)' is a film, with its year and 90 minutes", by("Nairobi Nights") && by("Nairobi Nights").kind === "film" && by("Nairobi Nights").year === 2021 && by("Nairobi Nights").durationSec === 5400);
  const ep = items.find((i) => i.kind === "episode");
  T("'S01E02' is an episode of its series; WebM length read too", ep && ep.series === "Kitchen Stories" && ep.season === 1 && ep.episode === 2 && ep.durationSec === 1500, JSON.stringify(ep));
  T("files in Adverts/ are adverts", by("Spa Offer") && by("Spa Offer").kind === "advert");
  T("a picture is an image", by("Breakfast") && by("Breakfast").kind === "image" && by("Breakfast").mime === "image/png");
  T("an MKV is listed but marked 'needs converting', with no link", by("Archive Tape") && by("Archive Tape").needs === "convert" && !by("Archive Tape").url);
  T("playable items come with a signed link", by("Spa Offer").url && /^\/v1\/media\/file\/med_[0-9a-f]{12}\?e=\d+&s=/.test(by("Spa Offer").url));
  T("search by title works", (await call("GET", `${K}/media/library?q=nairobi`, null, mgr)).j.items.length === 1);

  r = await call("GET", `${K}/media`, null, mgr);
  const ov = r.j;
  T("three demo channels were set up from the folder", r.s === 200 && ov.channels.length === 3 && ov.channels.map((c) => c.number).join() === "1,2,3");
  const [ch1, ch2, ch3] = ov.channels;
  T("each channel has something on now", ov.channels.every((c) => c.now && c.now.title));
  T("the library counts by kind", ov.library.film.count === 1 && ov.library.video.count === 2 && ov.library.video.needsAttention === 1);
  T("a manager can change things, but not pair screens", ov.can.manage === true && ov.can.setup === false);

  // ================= who may see and do what
  T("front desk can see the channels", (await call("GET", `${K}/media`, null, front)).s === 200);
  T("...but not change them", (await call("POST", `${K}/media/channels`, { number: 9, name: "Desk TV" }, front)).s === 403);
  T("housekeeping cannot see TV & media", (await call("GET", `${K}/media`, null, hk)).s === 403);
  T("a technician cannot either", [403, 404].includes((await call("GET", `${K}/media`, null, joel)).s));
  T("no sign-in: 401", (await call("GET", `${K}/media`)).s === 401);
  T("a manager cannot change the media folder (setup)", (await call("POST", `${K}/media/settings`, { folder: "Other" }, mgr)).s === 403);

  // ================= channels and the running order
  r = await call("POST", `${K}/media/channels`, { number: 4, name: "Bar screens", kind: "signage", ads: false }, mgr);
  const ch4 = r.j.channel;
  T("the manager adds channel 4", r.s === 201 && ch4 && ch4.number === 4 && ch4.ads === false);
  T("channel numbers are unique", (await call("POST", `${K}/media/channels`, { number: 4, name: "Again" }, mgr)).s === 409);
  T("a bad channel number is refused", (await call("POST", `${K}/media/channels`, { number: 0, name: "Zero" }, mgr)).s === 400);
  r = await call("POST", `/v1/media/channels/${ch4.id}/playlist`, { items: [{ mediaId: by("Breakfast").id, secs: 8 }, { mediaId: by("Karibu Kilimani").id }] }, mgr);
  T("its playlist: a picture for 8 s, then the welcome film (38 s a loop)", r.s === 200 && r.j.channel.playableCount === 2 && r.j.channel.playlist[0].secs === 8);
  T("a playlist item from no library is refused", (await call("POST", `/v1/media/channels/${ch4.id}/playlist`, { items: [{ mediaId: "med_000000000000" }] }, mgr)).s === 400);
  r = await call("POST", `/v1/media/channels/${ch4.id}`, { number: 7, name: "Bar & pool screens", description: "Drinks and the pool", imageSecs: 12 }, mgr);
  T("the manager renames and renumbers a channel, with its description and picture time", r.s === 200 && r.j.channel.number === 7 && r.j.channel.name === "Bar & pool screens" && r.j.channel.description === "Drinks and the pool" && r.j.channel.imageSecs === 12);
  T("...not onto a number already in use", (await call("POST", `/v1/media/channels/${ch4.id}`, { number: 1 }, mgr)).s === 409);
  T("front desk cannot change a channel", (await call("POST", `/v1/media/channels/${ch4.id}`, { name: "Front" }, front)).s === 403);
  await call("POST", `/v1/media/channels/${ch4.id}`, { number: 4, name: "Bar screens", description: "", imageSecs: 10 }, mgr);
  r = await call("GET", `/v1/media/channels/${ch4.id}/guide`, null, front);
  const g4 = r.j.entries || [];
  T("the guide runs all day without gaps or overlaps", r.s === 200 && g4.length > 1000 && g4.every((e, i) => i === 0 || e.start === g4[i - 1].end));
  T("a channel without adverts never shows any", g4.every((e) => e.kind !== "ad"));
  T("a picture shows for its own time", g4.filter((e) => e.image).every((e) => Date.parse(e.end) - Date.parse(e.start) === 8000));
  // a whole day of the shortest pictures (3 s: 28 800 entries) still reaches midnight, so screens never go blank late in the evening
  const dayEnd = (g) => Date.parse(g.day + "T00:00:00+03:00") + 86400000;
  const lastEnd = (g) => Math.max(...g.entries.map((e) => Date.parse(e.end)));
  for (const c of [ch1, ch2, ch3]) { const g = (await call("GET", `/v1/media/channels/${c.id}/guide`, null, mgr)).j; T(`channel ${c.number}'s running order fills the day to midnight`, lastEnd(g) >= dayEnd(g), `${new Date(lastEnd(g)).toISOString()} vs ${new Date(dayEnd(g)).toISOString()}`); }
  await call("POST", `/v1/media/channels/${ch4.id}/playlist`, { items: [{ mediaId: by("Breakfast").id, secs: 3 }] }, mgr);
  const g3s = (await call("GET", `/v1/media/channels/${ch4.id}/guide`, null, mgr)).j;
  T("a channel of 3-second pictures runs right up to midnight", g3s.entries.length >= 28000 && lastEnd(g3s) >= dayEnd(g3s), `${g3s.entries.length} entries, last ends ${new Date(lastEnd(g3s)).toISOString()}`);
  await call("POST", `/v1/media/channels/${ch4.id}/playlist`, { items: [{ mediaId: by("Breakfast").id, secs: 8 }, { mediaId: by("Karibu Kilimani").id }] }, mgr);

  r = await call("GET", `/v1/media/channels/${ch2.id}/guide`, null, mgr);
  const g2 = r.j.entries || [];
  const film = g2.find((e) => e.fixed);
  T("Movies & Shows: the film is a fixed programme at 20:00 (East Africa Time)", film && new Date(Date.parse(film.start) + 3 * 3600000).toISOString().slice(11, 16) === "20:00" && /Nairobi Nights/.test(film.title), film && film.start);
  T("...that runs its full 90 minutes", film && Date.parse(film.end) - Date.parse(film.start) === 5400000);
  T("nothing overlaps the programme", g2.every((e, i) => i === 0 || Date.parse(e.start) >= Date.parse(g2[i - 1].end)));
  const ads = g2.filter((e) => e.kind === "ad");
  T("advert breaks run between items, with the campaign that paid for them", ads.length > 5 && ads.every((e) => e.campaignId && /Spa Offer/.test(e.title)));
  T("the same day always gives the same running order", JSON.stringify((await call("GET", `/v1/media/channels/${ch2.id}/guide`, null, mgr)).j.entries.slice(0, 50)) === JSON.stringify(g2.slice(0, 50)));
  T("a programme time must be HH:MM", (await call("POST", `/v1/media/channels/${ch2.id}/slots`, { mediaId: ep.id, time: "25:00" }, mgr)).s === 400);
  T("a file that needs converting cannot be scheduled", (await call("POST", `/v1/media/channels/${ch2.id}/slots`, { mediaId: by("Archive Tape").id, time: "18:00" }, mgr)).s === 400);
  r = await call("POST", `/v1/media/channels/${ch2.id}/slots`, { mediaId: ep.id, time: "18:30", days: "67" }, mgr);
  T("the manager adds a weekend programme", r.s === 201 && r.j.id);
  T("...and removes it", (await call("POST", `/v1/media/slots/${r.j.id}/delete`, {}, mgr)).s === 200);

  // ================= signed links: play, seek, and nothing else
  const spa = by("Spa Offer"), size = mp4(20).length;
  r = await call("GET", spa.url);
  T("the signed link plays the whole file", r.s === 200 && r.b.length === size && r.h["content-type"] === "video/mp4" && r.h["accept-ranges"] === "bytes");
  T("...locked down (no scripts, no framing)", /default-src 'none'/.test(r.h["content-security-policy"] || ""));
  r = await call("GET", spa.url, null, null, { range: "bytes=100-199" });
  T("seeking: a range gives 206 and just those bytes", r.s === 206 && r.b.length === 100 && r.h["content-range"] === `bytes 100-199/${size}`);
  r = await call("GET", spa.url, null, null, { range: "bytes=-50" });
  T("the last 50 bytes", r.s === 206 && r.b.length === 50);
  T("a range past the end: 416", (await call("GET", spa.url, null, null, { range: `bytes=${size + 10}-` })).s === 416);
  r = await call("HEAD", spa.url);
  T("HEAD gives the size without the bytes", r.s === 200 && r.h["content-length"] === String(size) && r.b.length === 0);
  T("a changed signature: 403", (await call("GET", spa.url.replace(/s=(.)/, (m, c) => `s=${c === "A" ? "B" : "A"}`))).s === 403);
  T("a link moved to another file: 403", (await call("GET", spa.url.replace(spa.id, by("Karibu Kilimani").id))).s === 403);
  T("an expired link: 403", (await call("GET", spa.url.replace(/e=\d+/, `e=${Date.now() - 1000}`))).s === 403);
  T("a path instead of an id: 403", (await call("GET", "/v1/media/file/..%2F..%2Fserver.js?e=1&s=x")).s === 403);

  // ================= uploads in chunks
  r = await call("POST", `${K}/media/uploads`, { name: "Rooftop Promo.png", size: PNG.length, kind: "advert" }, mgr);
  const up = r.j;
  T("the manager starts an upload", r.s === 201 && up.uploadId && up.chunkBytes === 8 * 1024 * 1024);
  T("front desk cannot upload", (await call("POST", `${K}/media/uploads`, { name: "x.png", size: 10 }, front)).s === 403);
  T("bigger than the limit (1 MB in this test): 413", (await call("POST", `${K}/media/uploads`, { name: "Big.mp4", size: 2 * 1024 * 1024 }, mgr)).s === 413);
  T("an empty file is refused", (await call("POST", `${K}/media/uploads`, { name: "Empty.mp4", size: 0 }, mgr)).s === 400);
  r = await call("POST", `/v1/media/uploads/${up.uploadId}/chunk?pid=prop_kilimani&offset=0`, PNG.subarray(0, 300), mgr);
  T("first chunk in", r.s === 200 && r.j.received === 300);
  T("a chunk at the wrong place: 409 with where to continue", (await call("POST", `/v1/media/uploads/${up.uploadId}/chunk?pid=prop_kilimani&offset=0`, PNG.subarray(0, 300), mgr)).s === 409);
  T("finishing early: 409", (await call("POST", `/v1/media/uploads/${up.uploadId}/finish`, { propertyId: "prop_kilimani" }, mgr)).s === 409);
  T("someone else cannot add to this upload", (await call("POST", `/v1/media/uploads/${up.uploadId}/chunk?pid=prop_kilimani&offset=300`, PNG.subarray(300), sup)).s === 404);
  T("more bytes than announced: 413", (await call("POST", `/v1/media/uploads/${up.uploadId}/chunk?pid=prop_kilimani&offset=300`, Buffer.concat([PNG.subarray(300), Buffer.alloc(50)]), mgr)).s === 413);
  r = await call("POST", `/v1/media/uploads/${up.uploadId}/chunk?pid=prop_kilimani&offset=300`, PNG.subarray(300), mgr);
  T("second chunk in", r.s === 200 && r.j.received === PNG.length);
  r = await call("POST", `/v1/media/uploads/${up.uploadId}/finish`, { propertyId: "prop_kilimani" }, mgr);
  const promo = r.j.item;
  T("finished: an advert picture in the library", r.s === 201 && promo && promo.kind === "advert" && promo.mime === "image/png" && promo.sizeBytes === PNG.length && promo.source === "upload");
  r = await call("GET", promo.url);
  T("it plays back byte for byte", r.s === 200 && r.b.equals(PNG));
  const HTML = Buffer.from("<html><script>alert(1)</script></html>");
  r = await call("POST", `${K}/media/uploads`, { name: "Notes.mp4", size: HTML.length }, mgr);
  const bad = await call("POST", `/v1/media/uploads/${r.j.uploadId}/chunk?pid=prop_kilimani&offset=0`, HTML, mgr);
  T("a file that is not really a video or picture: 415 (the name does not matter)", bad.s === 415);
  T("...and that upload is gone", (await call("POST", `/v1/media/uploads/${r.j.uploadId}/finish`, { propertyId: "prop_kilimani" }, mgr)).s === 404);
  r = await call("POST", `${K}/media/uploads`, { name: "Later.mp4", size: 100 }, mgr);
  T("an upload can be cancelled", (await call("POST", `/v1/media/uploads/${r.j.uploadId}/cancel`, { propertyId: "prop_kilimani" }, mgr)).s === 200);
  T("...and the cancel is in the audit trail", ((await call("GET", "/v1/audit-log?action=media.upload_cancelled", null, sup)).j.entries || []).some((e) => JSON.stringify(e).includes(r.j.uploadId)));
  r = await call("POST", `/v1/media/items/${promo.id}`, { title: "Rooftop bar: happy hour", rating: "18" }, mgr);
  T("the manager renames it and sets its rating", r.s === 200 && r.j.item.title === "Rooftop bar: happy hour" && r.j.item.rating === "18");
  T("a picture cannot become a film", (await call("POST", `/v1/media/items/${promo.id}`, { kind: "film" }, mgr)).s === 400);

  // ================= advert campaigns
  r = await call("POST", `${K}/media/campaigns`, { name: "Rooftop happy hour", mediaId: promo.id, channelIds: [ch1.id], weight: 3 }, mgr);
  const camp = r.j.id;
  T("the manager runs the new advert on channel 1, three times as often", r.s === 201 && camp);
  T("an advert from no library is refused", (await call("POST", `${K}/media/campaigns`, { name: "X", mediaId: "med_000000000000" }, mgr)).s === 400);
  T("an end before the start is refused", (await call("POST", `${K}/media/campaigns`, { name: "X", mediaId: promo.id, startsOn: "2026-12-10", endsOn: "2026-12-01" }, mgr)).s === 400);
  r = await call("GET", `/v1/media/channels/${ch1.id}/guide`, null, mgr);
  const ch1Ads = (r.j.entries || []).filter((e) => e.kind === "ad");
  T("channel 1's breaks now carry it", ch1Ads.some((e) => e.campaignId === camp));
  T("...but channel 2's do not", !(await call("GET", `/v1/media/channels/${ch2.id}/guide`, null, mgr)).j.entries.some((e) => e.campaignId === camp));

  // ================= room TVs: every room's TV is listed, paired or not
  r = await call("GET", `${K}/media`, null, front);
  const kRooms = (await call("GET", `${K}/rooms`, null, mgr)).j.rooms;
  T("TV & media lists the TV in every room (front desk sees it too)", r.s === 200 && Array.isArray(r.j.roomTvs) && r.j.roomTvs.length === kRooms.length && r.j.roomTvsTotal === kRooms.length, `${(r.j.roomTvs || []).length} of ${kRooms.length}`);
  T("...floor by floor, none connected to Maiki TV yet", r.j.roomTvsConnected === 0 && r.j.roomTvs.every((x, i, a) => i === 0 || a[i - 1].floor <= x.floor) && r.j.roomTvs.every((x) => x.screens.length === 0));
  T("...with what the room says about its TV (room 203's is off)", r.j.roomTvs.find((x) => x.number === "203").device === "offline" && r.j.roomTvs.find((x) => x.number === "101").device === "online");

  const campBefore = (await call("GET", `${K}/media/campaigns`, null, mgr)).j.campaigns.find((c) => c.id === camp);
  r = await call("POST", `/v1/media/campaigns/${camp}`, { name: "Rooftop happy hour (Fri)", channelIds: [ch1.id, ch2.id], startsOn: "2026-12-01", endsOn: "2027-01-31", weight: 5, active: false }, mgr);
  let cx = (await call("GET", `${K}/media/campaigns`, null, mgr)).j.campaigns.find((c) => c.id === camp);
  T("the manager changes every part of a campaign", r.s === 200 && cx.name === "Rooftop happy hour (Fri)" && cx.channelIds.length === 2 && cx.startsOn === "2026-12-01" && cx.endsOn === "2027-01-31" && cx.weight === 5 && cx.active === false && cx.state === "paused", JSON.stringify(cx && { n: cx.name, w: cx.weight, s: cx.state }));
  T("...but not with an end before its start", (await call("POST", `/v1/media/campaigns/${camp}`, { endsOn: "2026-11-01" }, mgr)).s === 400);
  T("front desk cannot change a campaign", (await call("POST", `/v1/media/campaigns/${camp}`, { weight: 1 }, front)).s === 403);
  await call("POST", `/v1/media/campaigns/${camp}`, { name: "Rooftop happy hour", channelIds: [ch1.id], startsOn: campBefore.startsOn, endsOn: campBefore.endsOn, weight: 3, active: true }, mgr);
  cx = (await call("GET", `${K}/media/campaigns`, null, mgr)).j.campaigns.find((c) => c.id === camp);
  T("...and back: running on channel 1 again", cx.state === "running" && cx.channelIds.join() === ch1.id);

  // ================= pairing screens
  const p1 = (await call("POST", "/v1/tv/pair", {})).j;
  T("a TV asks for a 6-digit code (no sign-in)", /^\d{6}$/.test(p1.code) && p1.pairId && p1.secret);
  T("it waits until someone types the code", (await call("POST", "/v1/tv/pair/poll", { pairId: p1.pairId, secret: p1.secret })).j.status === "waiting");
  T("a wrong secret learns nothing", (await call("POST", "/v1/tv/pair/poll", { pairId: p1.pairId, secret: "guess" })).j.status === "expired");
  T("a manager cannot pair screens", (await call("POST", `${K}/media/screens`, { code: p1.code, name: "Lobby TV", place: "lobby" }, mgr)).s === 403);
  T("a code with no TV: 404", (await call("POST", `${K}/media/screens`, { code: p1.code === "000000" ? "000001" : "000000", name: "Lobby TV", place: "lobby" }, sup)).s === 404);
  T("a code must be 6 digits", (await call("POST", `${K}/media/screens`, { code: "12", name: "Lobby TV", place: "lobby" }, sup)).s === 400);
  r = await call("POST", `${K}/media/screens`, { code: p1.code, name: "Lobby TV", place: "lobby", channelId: ch3.id }, sup);
  const lobby = r.j.screen;
  T("the admin pairs the lobby TV on channel 3", r.s === 201 && lobby && lobby.channelId === ch3.id);
  r = await call("POST", "/v1/tv/pair/poll", { pairId: p1.pairId, secret: p1.secret });
  const lobbyKey = r.j.token;
  T("the TV collects its key", r.j.status === "paired" && /^scr_/.test(lobbyKey || ""));
  T("...once only", (await call("POST", "/v1/tv/pair/poll", { pairId: p1.pairId, secret: p1.secret })).j.status === "expired");
  T("a code already used cannot pair a second screen", (await call("POST", `${K}/media/screens`, { code: p1.code, name: "Copy", place: "lobby" }, sup)).s === 404);

  const room101 = { id: "room_prop_kilimani_101" };
  const p2 = (await call("POST", "/v1/tv/pair", {})).j;
  T("a room TV needs its room", (await call("POST", `${K}/media/screens`, { code: p2.code, name: "Room 101 TV", place: "room" }, sup)).s === 400);
  r = await call("POST", `${K}/media/screens`, { code: p2.code, name: "Room 101 TV", place: "room", roomId: room101.id, channelId: ch1.id }, sup);
  const roomTv = r.j.screen;
  T("the admin pairs the TV in room 101", r.s === 201 && roomTv.roomNumber === "101");
  const roomKey = (await call("POST", "/v1/tv/pair/poll", { pairId: p2.pairId, secret: p2.secret })).j.token;
  r = await call("GET", `${K}/media`, null, mgr);
  const rt101 = r.j.roomTvs.find((x) => x.number === "101");
  T("pairing room 101's TV connects it in the room list", r.j.roomTvsConnected === 1 && rt101.screens.length === 1 && rt101.screens[0].id === roomTv.id && rt101.screens[0].channelId === ch1.id);
  T("...and it is not counted again among the other screens' rooms", r.j.roomTvs.filter((x) => x.screens.length).length === 1);
  const tv = (key, p, method = "GET", body) => call(method, p, body, null, { "x-maiki-screen": key });

  r = await tv(lobbyKey, "/v1/tv/state?playing=Breakfast");
  T("the lobby TV gets what to show", r.s === 200 && r.j.channelId === ch3.id && r.j.screen.place === "lobby" && r.j.welcome === null && r.j.version);
  T("...and only its own channel", r.j.channels.length === 1 && r.j.canSwitch === false);
  r = await tv(roomKey, "/v1/tv/state");
  T("the room TV gets a welcome page", r.s === 200 && r.j.welcome && r.j.welcome.title === "Karibu!" && r.j.screen.roomNumber === "101");
  T("...and the guest can switch between the TV channels (not the signage ones)", r.j.canSwitch === true && r.j.channels.map((c) => c.number).join() === "1,2");
  T("a screen with no key: 401", (await call("GET", "/v1/tv/state")).s === 401);
  T("a made-up key: 401", (await tv("scr_" + "A".repeat(43), "/v1/tv/state")).s === 401);
  T("a staff sign-in is not a screen key", (await call("GET", "/v1/tv/state", null, mgr)).s === 401);
  T("the paired TV shows as on", (await call("GET", `${K}/media/screens`, null, mgr)).j.screens.find((s) => s.id === lobby.id).online === true);
  T("...and what it is playing", (await call("GET", `${K}/media/screens`, null, mgr)).j.screens.find((s) => s.id === lobby.id).nowPlaying === "Breakfast");
  T("the room's TV shows as online on the Rooms board", (((x) => x.devices || (x.room && x.room.devices) || [])((await call("GET", `${K}/rooms/101`, null, mgr)).j)).some((d) => d.kind === "tv" && d.status === "online"));

  r = await tv(roomKey, `/v1/tv/channels/${ch1.id}/schedule`);
  const sch = r.j;
  T("a TV gets its running order with playable links", r.s === 200 && sch.entries.length > 10 && sch.entries.length <= 400 && Object.values(sch.media).every((m) => /^\/v1\/media\/file\//.test(m.url)));
  T("...starting from what is on now (finished items are not sent)", Date.parse(sch.entries[0].end) > Date.now() - 120000 && Date.parse(sch.entries[0].start) <= Date.now());
  T("...and the links play", (await call("GET", Object.values(sch.media)[0].url, null, null, { range: "bytes=0-9" })).s === 206);
  T("the lobby TV cannot read a channel it is not on", (await tv(lobbyKey, `/v1/tv/channels/${ch1.id}/schedule`)).s === 404);

  // ================= proof of play
  const adNow = new Date(Date.now() - 5000).toISOString();
  r = await tv(roomKey, "/v1/tv/plays", "POST", { plays: [{ campaignId: camp, at: adNow }, { campaignId: camp, at: adNow }, { campaignId: "cmp_nope", at: adNow }, { campaignId: camp, at: new Date(Date.now() + 3600000).toISOString() }] });
  T("a TV reports advert plays: duplicates, unknown campaigns and future times are dropped", r.s === 200 && r.j.recorded === 1, JSON.stringify(r.j));
  T("plays need a screen key", (await call("POST", "/v1/tv/plays", { plays: [] }, mgr)).s === 401);
  r = await call("GET", `${K}/media/campaigns`, null, mgr);
  const c1 = (r.j.campaigns || []).find((c) => c.id === camp);
  T("the campaign shows 1 play on 1 screen, today", c1 && c1.plays === 1 && c1.screens === 1 && c1.perDay[c1.perDay.length - 1] === 1 && c1.state === "running");
  T("a front desk can see the campaign numbers", (await call("GET", `${K}/media/campaigns`, null, front)).s === 200);

  // ================= announcements and the ticker
  r = await call("POST", `${K}/media/messages`, { kind: "announcement", text: "Fire drill at 10:00", places: ["lobby"], minutes: 10 }, mgr);
  const ann = r.j.id;
  T("the manager pushes an announcement to the lobby screens", r.s === 201 && ann);
  await call("POST", `${K}/media/messages`, { kind: "ticker", text: "Happy hour 17:00 to 19:00 on the roof" }, mgr);
  r = await tv(lobbyKey, "/v1/tv/state");
  T("the lobby TV shows it, with the ticker", r.j.announcement && r.j.announcement.text === "Fire drill at 10:00" && r.j.ticker.includes("Happy hour 17:00 to 19:00 on the roof"));
  r = await tv(roomKey, "/v1/tv/state");
  T("the room TV gets the ticker but not the lobby announcement", r.j.announcement === null && r.j.ticker.length === 1);
  T("a place that does not exist is refused", (await call("POST", `${K}/media/messages`, { kind: "announcement", text: "Hello", places: ["moon"] }, mgr)).s === 400);
  T("front desk cannot push announcements", (await call("POST", `${K}/media/messages`, { kind: "announcement", text: "Hello there" }, front)).s === 403);
  await call("POST", `/v1/media/messages/${ann}/delete`, {}, mgr);
  T("ended: it leaves the screens", (await tv(lobbyKey, "/v1/tv/state")).j.announcement === null);

  // ================= changing screens
  r = await call("POST", `/v1/media/screens/${lobby.id}`, { channelId: ch4.id }, mgr);
  T("a manager may change a screen's channel", r.s === 200 && r.j.screen.channelId === ch4.id);
  T("...but not rename it or move it (setup)", (await call("POST", `/v1/media/screens/${lobby.id}`, { name: "Renamed" }, mgr)).s === 403);
  r = await call("POST", `/v1/media/screens/${lobby.id}`, { name: "Bar TV", place: "bar" }, sup);
  T("the admin renames a screen and moves it to the bar", r.s === 200 && r.j.screen.name === "Bar TV" && r.j.screen.place === "bar");
  T("a manager cannot move a screen into a room (setup)", (await call("POST", `/v1/media/screens/${lobby.id}`, { place: "room", roomId: "room_prop_kilimani_102" }, mgr)).s === 403);
  r = await call("POST", `/v1/media/screens/${roomTv.id}`, { guestCanSwitch: false }, sup);
  T("the admin locks a room TV's channel", r.s === 200 && r.j.screen.guestCanSwitch === false);
  await call("POST", `/v1/media/screens/${roomTv.id}`, { guestCanSwitch: true }, sup);
  await call("POST", `/v1/media/screens/${lobby.id}`, { name: "Lobby TV", place: "lobby" }, sup);
  r = await call("POST", `${K}/media/screens/tune`, { channelId: ch1.id }, mgr);
  T("put channel 1 on every screen at once", r.s === 200 && r.j.tuned === 2);
  T("a channel from nowhere is refused", (await call("POST", `${K}/media/screens/tune`, { channelId: "chn_nope" }, mgr)).s === 400);

  // ================= settings and the folder
  T("the folder must stay inside the media root", (await call("POST", `${K}/media/settings`, { folder: "../../etc" }, sup)).s === 400);
  T("...and cannot be an absolute path", (await call("POST", `${K}/media/settings`, { folder: "C:\\Windows" }, sup)).s === 400);
  r = await call("POST", `${K}/media/settings`, { folder: "Elsewhere", adEveryMin: 30 }, sup);
  T("the admin points Kilimani at another folder", r.s === 200 && r.j.folderPath.endsWith("Elsewhere"));
  r = await call("POST", `${K}/media/scan`, {}, mgr);
  T("scanning a folder that does not exist says so and keeps the items (marked missing)", r.s === 200 && r.j.exists === false && r.j.missing === 6);
  T("missing files drop out of the running order", !(await call("GET", `/v1/media/channels/${ch2.id}/guide`, null, mgr)).j.entries.some((e) => e.mediaId === ep.id));
  await call("POST", `${K}/media/settings`, { folder: "" }, sup);
  r = await call("POST", `${K}/media/scan`, {}, mgr);
  T("back to its own folder: the files are found again", r.j.exists === true && r.j.changed === 6 && r.j.added === 0);
  fs.writeFileSync(path.join(MEDIA, "prop_kilimani", "Films", "Mombasa Road (2019).mp4"), mp4(6000));
  r = await call("POST", `${K}/media/scan`, {}, mgr);
  T("a new film copied into the folder appears on the next scan", r.j.added === 1 && (await call("GET", `${K}/media/library?kind=film`, null, mgr)).j.items.length === 2);

  // ================= another property: nothing crosses
  r = await call("POST", "/v1/properties", { name: "Lakeside Media Test", kind: "hotel", city: "Naivasha", links: ["starlink"], starter: { floors: 1, roomsPerFloor: 2, roomType: "Lake Room", nightlyRateKes: 8000 } }, sup);
  const B_ID = r.j.property && r.j.property.id, B = `/v1/properties/${B_ID}`;
  T("a second property is set up", r.s === 201 && !!B_ID);
  const bMgr = await tok((await call("POST", "/v1/admin/users", { name: "Lake Manager", role: "manager", propertyId: B_ID }, sup)).j.user.id);
  r = await call("POST", `${B}/media/channels`, { number: 1, name: "Lake TV" }, bMgr);
  const bCh = r.j.channel;
  T("its manager makes its own channel 1", r.s === 201 && bCh);
  T("Kilimani's manager cannot see it", (await call("GET", `${B}/media`, null, mgr)).s === 404);
  T("...nor change it", (await call("POST", `/v1/media/channels/${bCh.id}`, { name: "Mine now" }, mgr)).s === 404);
  T("...nor read its guide", (await call("GET", `/v1/media/channels/${bCh.id}/guide`, null, mgr)).s === 404);
  T("its manager cannot see Kilimani's channels", (await call("GET", `${K}/media`, null, bMgr)).s === 404);
  T("...nor put Kilimani's items on its channel", (await call("POST", `/v1/media/channels/${bCh.id}/playlist`, { items: [{ mediaId: spa.id }] }, bMgr)).s === 400);
  T("...nor tune Kilimani's screens", (await call("POST", `/v1/media/screens/${lobby.id}`, { channelId: bCh.id }, bMgr)).s === 404);
  T("...nor pick Kilimani's channel for its own screens", (await call("POST", `${B}/media/screens/tune`, { channelId: ch1.id }, bMgr)).s === 400);
  T("Kilimani's TV cannot read the other property's channel", (await tv(roomKey, `/v1/tv/channels/${bCh.id}/schedule`)).s === 404);
  r = await call("GET", `${B}/media`, null, bMgr);
  T("its room TV list has none of Kilimani's rooms", r.s === 200 && r.j.roomTvs.every((x) => !x.roomId.includes("kilimani")) && r.j.roomTvsConnected === 0);
  T("its library is empty (Kilimani's files are not there)", (await call("GET", `${B}/media/library`, null, bMgr)).j.items.length === 0);

  // ================= removing
  r = await call("POST", `/v1/media/items/${promo.id}/delete`, {}, mgr);
  T("removing the uploaded advert deletes its file", r.s === 200 && (await call("GET", promo.url)).s === 404);
  T("...and pauses its campaign", (await call("GET", `${K}/media/campaigns`, null, mgr)).j.campaigns.find((c) => c.id === camp).state === "paused");
  T("a manager cannot remove a screen", (await call("POST", `/v1/media/screens/${lobby.id}/delete`, {}, mgr)).s === 403);
  T("the admin removes the lobby TV", (await call("POST", `/v1/media/screens/${lobby.id}/delete`, {}, sup)).s === 200);
  T("its key stops working at once", (await tv(lobbyKey, "/v1/tv/state")).s === 401);
  T("removing a channel moves its screens off it", (await call("POST", `/v1/media/channels/${ch1.id}/delete`, {}, mgr)).s === 200
    && (await call("GET", `${K}/media/screens`, null, mgr)).j.screens.find((s) => s.id === roomTv.id).channelId === null);

  // ================= audit
  r = await call("GET", "/v1/audit-log?action=media.&limit=200", null, sup);
  const acts = new Set((r.j.entries || []).map((e) => e.action));
  T("pairing, uploads, announcements and removals are audited", ["media.screen_paired", "media.uploaded", "media.announcement_pushed", "media.screen_removed", "media.campaign_created"].every((a) => acts.has(a)), [...acts].join(","));

  // ================= titles from downloaded file names (read in a child process: this one never opens the database)
  const names = ["Arcane.S01E03.720p.NF.WEBRip.x264-GalaxyTV.mp4", "Avatar.The.Way.Of.Water.2022.1080p.WEBRip.x264.AAC5.1-[YTS.MX].mp4", "Films/Lake Film.1080p.BluRay.x264.mp4", "Shows/Kitchen Stories S01E02 Ugali.webm"];
  const g = JSON.parse(require("child_process").execFileSync(process.execPath, ["--no-warnings", "-e", `const { guess } = require("./lib/media"); console.log(JSON.stringify(${JSON.stringify(names)}.map((n) => guess(n, "video/mp4"))))`], { cwd: ROOT, env: ENV }).toString().trim().split("\n").pop());
  T("release tags are left out of an episode's title", g[0].kind === "episode" && g[0].series === "Arcane" && g[0].episode === 3 && g[0].title === "Arcane S01E03", JSON.stringify(g[0]));
  T("...and out of a film's (title and year kept)", g[1].kind === "film" && g[1].title === "Avatar The Way Of Water" && g[1].year === 2022 && g[2].title === "Lake Film", JSON.stringify([g[1], g[2]]));
  T("...while a plain episode title stays as it is", g[3].title === "Ugali", JSON.stringify(g[3]));

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  await sleep(400);
  try { TD.cleanup("test_media"); } catch { /* Windows may hold the file briefly */ }
  fs.rmSync(MEDIA, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
