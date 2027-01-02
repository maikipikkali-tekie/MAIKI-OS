// The media server: a second box that keeps a property's films and uploads (media-store.js, lib/mediastore.js).
//   The store: every call signed (wrong password, replays, stale times and tampered bodies refused), play links signed
//   and expiring, paths kept inside their folders, its disk reserve kept free.
//   The app: the address must be private and the password is sealed; uploads pass straight to the store (nothing on
//   the app's disk), play with seeking through the app, the scan reads the store, deletes reach it; a store that is
//   down gives 503 and one inbox notice while the rest of the app works; the move script checks SHA-256 and stops at
//   a damaged copy; a property without a store works as before.
// The store runs on 127.0.0.1:4530 (a second, "full" one on 4531); the app on 4529 with loopback allowed as private.
// Usage: node --no-warnings test/test_mediastore.js
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");
const TD = require("../lib/testdb");
const sign = require("../lib/storesign");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4529, STORE = 4530, FULL = 4531;
const PASSWORD = "store-password-" + crypto.randomBytes(12).toString("hex");
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "maiki-store-"));
const FULL_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "maiki-store-full-"));
const MEDIA = fs.mkdtempSync(path.join(os.tmpdir(), "maiki-media-"));
const DB = TD.fresh("test_mediastore");
const ENV = { ...process.env, ...DB, PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_MFA_ROLES: "nobody", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  MAIKI_MEDIA_DIR: MEDIA, MAIKI_MEDIA_MAX_MB: "20", MAIKI_MEDIA_PIECE_WAIT_MS: "3000", MAIKI_MEDIA_UPLOAD_RATE: "200", MAIKI_VISION_DEMO: "0", MAIKI_MEDIA_DEMO: "0", MAIKI_PUSH: "off", MAIKI_PAYMENT_SIMULATOR: "0",
  MAIKI_CAMERA_ALLOW_LOOPBACK: "1" };
const storeEnv = (port, dir, reserveMb) => ({ ...process.env, MAIKI_STORE_PORT: String(port), MAIKI_STORE_HOST: "127.0.0.1", MAIKI_STORE_DIR: dir, MAIKI_STORE_PASSWORD: PASSWORD, MAIKI_DISK_RESERVE_MB: String(reserveMb) });
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const req = (port, method, p, body, headers = {}) => new Promise((resolve, reject) => {
  const raw = Buffer.isBuffer(body);
  const data = body == null ? null : raw ? body : Buffer.from(JSON.stringify(body));
  const r = http.request({ host: "127.0.0.1", port, path: p, method, headers: { "content-type": raw ? "application/octet-stream" : "application/json", ...(data ? { "content-length": data.length } : {}), ...headers } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { const b = Buffer.concat(ch); let j = {}; try { j = JSON.parse(b.toString() || "{}"); } catch {} resolve({ s: res.statusCode, j, b, h: res.headers }); }); });
  r.on("error", reject); if (data) r.write(data); r.end();
});
const call = (method, p, body, token, headers = {}) => req(PORT, method, p, body, { ...(token ? { authorization: "Bearer " + token } : {}), ...headers });
const signedReq = (method, p, body, secret = PASSWORD, port = STORE) => { const data = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)); return req(port, method, p, data, sign.headers(secret, method, p, data)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a link whose signature really changed (the first character swapped for another, never itself)
const tamper = (u) => u.replace(/s=(.)/, (m, c) => `s=${c === "A" ? "B" : "A"}`);
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

// small made-up media files (only their headers matter)
const box = (type, payload) => { const b = Buffer.alloc(8 + payload.length); b.writeUInt32BE(8 + payload.length, 0); b.write(type, 4, "latin1"); payload.copy(b, 8); return b; };
function mp4(seconds, pad = 4000) {
  const ftyp = box("ftyp", Buffer.from("isom\0\0\x02\0isommp41", "latin1"));
  const mvhd = Buffer.alloc(100); mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(seconds * 1000, 16);
  return Buffer.concat([ftyp, box("moov", box("mvhd", mvhd)), box("mdat", crypto.randomBytes(pad))]);
}
const startStore = (port, dir, reserveMb) => { const p = spawn("node", ["--no-warnings", "media-store.js"], { env: storeEnv(port, dir, reserveMb), cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" }); process.on("exit", () => { try { p.kill("SIGKILL"); } catch {} }); return p; };
async function waitStore(port) { for (let i = 0; i < 100; i++) { try { if ((await req(port, "GET", "/health")).s === 200) return; } catch {} await sleep(100); } throw new Error("the store did not start"); }
async function upload(token, name, buf, { chunk = 8 * 1024 * 1024 } = {}) {
  const st = await call("POST", "/v1/properties/prop_kilimani/media/uploads", { name, size: buf.length }, token);
  if (st.s !== 201) return { start: st };
  let r;
  for (let off = 0; off < buf.length; off += chunk) {
    r = await call("POST", `/v1/media/uploads/${st.j.uploadId}/chunk?pid=prop_kilimani&offset=${off}`, buf.subarray(off, off + chunk), token);
    if (r.s !== 200) return { start: st, chunk: r };
  }
  const fin = await call("POST", `/v1/media/uploads/${st.j.uploadId}/finish`, { propertyId: "prop_kilimani" }, token);
  return { start: st, fin, id: st.j.uploadId, item: fin.j.item };
}
const filesUnder = (dir) => { const out = []; const walk = (d) => { let e = []; try { e = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const x of e) { const f = path.join(d, x.name); if (x.isDirectory()) walk(f); else out.push(f); } }; walk(dir); return out; };

(async () => {
  let store = startStore(STORE, STORE_DIR, 0);
  const full = startStore(FULL, FULL_DIR, 1e9);
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await Promise.all([waitStore(STORE), waitStore(FULL), TD.waitReady(PORT)]);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const admin = await tok("u_admin"), mgr = await tok("u_manager");
  const K = "/v1/properties/prop_kilimani";
  const audit = async (a) => (await call("GET", `/v1/audit-log?action=${a}&limit=100`, null, admin)).j.entries || [];

  // ================= finishing a file across Docker mounts (the box mounts tmp/ and uploads/ separately: EXDEV)
  {
    const { moveFile } = require("../lib/movefile");
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "maiki-move-"));
    const put = (n, s) => { fs.writeFileSync(path.join(d, n), s); return path.join(d, n); };
    const exdev = () => Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
    const crossMount = { ...fs.promises, rename: async () => { throw exdev(); } };
    let a = put("a.part", "film-a");
    T("a file in the same mount is renamed into place", (await moveFile(a, path.join(d, "a.mp4"))) === "renamed" && fs.readFileSync(path.join(d, "a.mp4"), "utf8") === "film-a" && !fs.existsSync(a));
    a = put("b.part", "film-b");
    T("across mounts (EXDEV) it is copied whole and the part file removed", (await moveFile(a, path.join(d, "b.mp4"), crossMount)) === "copied" && fs.readFileSync(path.join(d, "b.mp4"), "utf8") === "film-b" && !fs.existsSync(a));
    a = put("c.part", "film-c-new"); put("c.mp4", "film-c-old");
    let err = null; try { await moveFile(a, path.join(d, "c.mp4"), crossMount); } catch (e) { err = e; }
    T("...never over a file already there (both kept)", err && err.code === "EEXIST" && fs.readFileSync(path.join(d, "c.mp4"), "utf8") === "film-c-old" && fs.existsSync(a));
    a = put("e.part", "film-e");
    const halfway = { ...crossMount, copyFile: async (s, t) => { fs.writeFileSync(t, "fil"); throw Object.assign(new Error("no space left"), { code: "ENOSPC" }); } };
    err = null; try { await moveFile(a, path.join(d, "e.mp4"), halfway); } catch (e) { err = e; }
    T("...and a copy that fails half way leaves no half file (the part file is kept)", err && err.code === "ENOSPC" && !fs.existsSync(path.join(d, "e.mp4")) && fs.existsSync(a));
    fs.rmSync(d, { recursive: true, force: true });
  }

  // ================= the store on its own: who it trusts
  let r = await req(STORE, "GET", "/health");
  T("store /health says only ok", r.s === 200 && JSON.stringify(r.j) === '{"ok":true}');
  T("an unsigned call is refused (401)", (await req(STORE, "GET", "/v1/info")).s === 401);
  T("a call signed with another password is refused", (await signedReq("GET", "/v1/info", null, "not-the-password-at-all-xxxxxxxx")).s === 401);
  r = await signedReq("GET", "/v1/info");
  T("a signed call works and says the free space", r.s === 200 && r.j.ok === true && Number(r.j.freeBytes) > 0, JSON.stringify(r.j).slice(0, 120));
  const h = sign.headers(PASSWORD, "GET", "/v1/info", null);
  await req(STORE, "GET", "/v1/info", null, h);
  T("the same signed call sent twice is refused (no replays)", (await req(STORE, "GET", "/v1/info", null, h)).s === 401);
  {
    const ts = String(Date.now() - 10 * 60000), nonce = crypto.randomBytes(12).toString("hex"), bh = sha(Buffer.alloc(0));
    const sig = crypto.createHmac("sha256", PASSWORD).update(`GET\n/v1/info\n${ts}\n${nonce}\n${bh}`).digest("hex");
    T("a call signed 10 minutes ago is refused", (await req(STORE, "GET", "/v1/info", null, { "X-Maiki-Time": ts, "X-Maiki-Nonce": nonce, "X-Maiki-Body-SHA256": bh, "X-Maiki-Signature": sig })).s === 401);
  }
  {
    const body = Buffer.from(JSON.stringify({ pid: "prop_kilimani", id: "med_000000000001", size: 10 }));
    const hh = sign.headers(PASSWORD, "POST", "/v1/uploads", body);
    T("a body changed after signing is refused", (await req(STORE, "POST", "/v1/uploads", Buffer.from(JSON.stringify({ pid: "prop_kilimani", id: "med_000000000002", size: 10 })), hh)).s === 401);
  }
  // play links
  fs.mkdirSync(path.join(STORE_DIR, "library", "Films"), { recursive: true });
  const FILM = mp4(600, 20000);
  fs.writeFileSync(path.join(STORE_DIR, "library", "Films", "Lake Film (2020).mp4"), FILM);
  fs.writeFileSync(path.join(STORE_DIR, "secret.txt"), "not for anyone");
  const link = sign.playLink(PASSWORD, "library/Films/Lake Film (2020).mp4", 60000);
  r = await req(STORE, "GET", link, null, { Range: "bytes=100-199" });
  T("a signed play link streams with seeking (206, the right bytes)", r.s === 206 && r.b.equals(FILM.subarray(100, 200)) && r.h["content-range"] === `bytes 100-199/${FILM.length}`);
  T("a changed signature is refused (403)", (await req(STORE, "GET", tamper(link))).s === 403);
  T("a link for another file does not work", (await req(STORE, "GET", link.replace("Lake%20Film", "Other%20Film"))).s === 403);
  T("an expired link is refused", (await req(STORE, "GET", sign.playLink(PASSWORD, "library/Films/Lake Film (2020).mp4", -120000))).s === 403);
  r = await req(STORE, "GET", sign.playLink(PASSWORD, "library/Films/../../secret.txt", 60000));
  T("even a signed link cannot leave its folder", r.s >= 400 && !r.b.toString().includes("not for anyone"), String(r.s));
  r = await signedReq("GET", "/v1/files/stat?area=library&owner=Films&file=..%2F..%2Fsecret.txt");
  T("file checks cannot leave their folder either", r.s === 400);
  // thumbnails (made by the converter): library/.thumbs/<folder>/<file>.jpg, their own signed links
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(800, 7), Buffer.from([0xff, 0xd9])]);
  const thumbLink = sign.thumbLink(PASSWORD, "library/Films/Lake Film (2020).mp4", 60000);
  T("a film with no thumbnail yet: 404", (await req(STORE, "GET", thumbLink)).s === 404);
  fs.mkdirSync(path.join(STORE_DIR, "library", ".thumbs", "Films"), { recursive: true });
  fs.writeFileSync(path.join(STORE_DIR, "library", ".thumbs", "Films", "Lake Film (2020).mp4.jpg"), JPEG);
  r = await req(STORE, "GET", thumbLink);
  T("a signed thumbnail link sends the picture (a JPEG, cached, nosniff)", r.s === 200 && r.b.equals(JPEG) && r.h["content-type"] === "image/jpeg" && /max-age/.test(r.h["cache-control"]) && r.h["x-content-type-options"] === "nosniff");
  T("a film's play link does not open its thumbnail", (await req(STORE, "GET", link.replace("/play/", "/thumb/"))).s === 403);
  T("a thumbnail link does not play the film", (await req(STORE, "GET", thumbLink.replace("/thumb/", "/play/"))).s === 403);
  T("a changed or expired thumbnail link is refused", (await req(STORE, "GET", tamper(thumbLink))).s === 403 && (await req(STORE, "GET", sign.thumbLink(PASSWORD, "library/Films/Lake Film (2020).mp4", -120000))).s === 403);
  r = await req(STORE, "GET", sign.thumbLink(PASSWORD, "library/Films/../../secret.txt", 60000));
  T("even a signed thumbnail link cannot leave its folder", r.s >= 400 && !r.b.toString().includes("not for anyone"), String(r.s));
  fs.writeFileSync(path.join(STORE_DIR, "library", ".thumbs", "Films", "Odd.mp4.jpg"), "<html>not a picture</html>");
  T("a thumbnail file that is not a JPEG is never sent", (await req(STORE, "GET", sign.thumbLink(PASSWORD, "library/Films/Odd.mp4", 60000))).s === 404);
  T("the thumbnails folder never shows in the library list", !JSON.stringify((await signedReq("GET", "/v1/list?folder=Films")).j).includes(".thumbs"));
  r = await signedReq("POST", "/v1/files/delete", { pid: "..", file: "secret.txt" });
  T("deletes cannot name a file outside the uploads", r.s >= 400 && fs.existsSync(path.join(STORE_DIR, "secret.txt")));
  r = await signedReq("POST", "/v1/uploads", { pid: "prop_kilimani", id: "med_00000000000f", size: 1000 }, PASSWORD, FULL);
  T("a store whose disk is at its reserve refuses uploads (507)", r.s === 507 && r.j.error === "disk_full", JSON.stringify(r.j));

  // ================= a property without a media server works as before
  r = await upload(mgr, "Local Clip.mp4", mp4(30));
  T("without a media server, an upload is stored on the app server", r.fin && r.fin.s === 201 && r.item.storedOn === "local", JSON.stringify(r.fin && r.fin.j).slice(0, 160));
  const localA = r.item;
  r = await upload(mgr, "Second Local.mp4", mp4(40));
  const localB = r.item;
  T("...and plays from there", (await call("GET", localA.url)).s === 200);

  // ================= pieces sent together (the portal sends 3 at once): written in order, whatever order they arrive in
  const MB8 = 8 * 1024 * 1024;
  const chunkUrl = (id, off) => `/v1/media/uploads/${id}/chunk?pid=prop_kilimani&offset=${off}`;
  const piecesOf = (buf) => { const out = []; for (let off = 0; off < buf.length; off += MB8) out.push([off, buf.subarray(off, off + MB8)]); return out; };
  const startUp = async (name, size) => (await call("POST", `${K}/media/uploads`, { name, size }, mgr)).j.uploadId;
  async function together(name, buf, order) {
    const id = await startUp(name, buf.length), ps = piecesOf(buf), got = [];
    for (const i of order) { got[i] = call("POST", chunkUrl(id, ps[i][0]), ps[i][1], mgr); await sleep(150); }
    const res = await Promise.all(got);
    const fin = await call("POST", `/v1/media/uploads/${id}/finish`, { propertyId: "prop_kilimani" }, mgr);
    return { res, fin, item: fin.j.item };
  }
  const THREE = mp4(900, 18 * 1024 * 1024); // three pieces
  r = await together("Backwards Local.mp4", THREE, [2, 1, 0]);
  T("three pieces sent at once, last first: each is answered once it is written", r.res.every((x) => x.s === 200) && r.res[0].j.received === MB8 && r.res[1].j.received === 2 * MB8 && r.res[2].j.received === THREE.length, r.res.map((x) => `${x.s}:${x.j && x.j.received}`).join(" "));
  T("...and the file on the app server is whole and in order", r.fin.s === 201 && r.item.storedOn === "local" && sha((await call("GET", r.item.url)).b) === sha(THREE), JSON.stringify(r.fin.j).slice(0, 160));
  T("(removed again)", (await call("POST", `/v1/media/items/${r.item.id}/delete`, {}, mgr)).s === 200);

  // ================= setting the media server
  T("a manager cannot see the media server settings", (await call("GET", `${K}/media/store`, null, mgr)).s === 403);
  r = await call("GET", `${K}/media/store`, null, admin);
  T("none set at first; two uploads still on the app server", r.s === 200 && r.j.store.configured === false && r.j.localUploads.count === 2, JSON.stringify(r.j));
  r = await call("POST", `${K}/media/store`, { url: "http://8.8.8.8:8890", password: PASSWORD }, admin);
  T("a public address is refused", r.s === 400 && /property's own network/.test(r.j.message || r.j.error && r.j.error.message || r.text || JSON.stringify(r.j)));
  T("an address without the password is refused", (await call("POST", `${K}/media/store`, { url: `http://127.0.0.1:${STORE}` }, admin)).s === 400);
  T("a short password is refused", (await call("POST", `${K}/media/store`, { url: `http://127.0.0.1:${STORE}`, password: "short" }, admin)).s === 400);
  r = await call("POST", `${K}/media/store/test`, { url: `http://127.0.0.1:${STORE}`, password: "wrong-password-wrong-password-1" }, admin);
  T("Test with the wrong password says so", r.s === 200 && r.j.ok === false, JSON.stringify(r.j));
  r = await call("POST", `${K}/media/store/test`, { url: `http://127.0.0.1:${STORE}`, password: PASSWORD }, admin);
  T("Test with the right password shows the free space", r.s === 200 && r.j.ok === true && r.j.freeBytes > 0);
  r = await call("POST", `${K}/media/store`, { url: `http://127.0.0.1:${STORE}`, password: PASSWORD }, admin);
  T("saved and checked at once", r.s === 200 && r.j.store.configured && r.j.store.status === "online" && r.j.check.freeBytes > 0, JSON.stringify(r.j).slice(0, 200));
  T("the password is never sent back", !JSON.stringify(r.j).includes(PASSWORD) && !(await call("GET", `${K}/media/store`, null, admin)).b.toString().includes(PASSWORD));
  T("saving is audited (the password is not)", (await audit("media.store_saved")).some((e) => e.details && e.details.host === `127.0.0.1:${STORE}`) && !JSON.stringify(await audit("media.store_saved")).includes(PASSWORD));

  // ================= uploads go to the media server
  const appUploads = DB.MAIKI_UPLOADS_DIR;
  const beforeApp = filesUnder(appUploads).length;
  const BIG = mp4(1200, 9 * 1024 * 1024); // two pieces
  r = await upload(mgr, "Big Film.mp4", BIG);
  T("an upload with a media server is stored there", r.fin && r.fin.s === 201 && r.item.storedOn === "store" && r.start.j.storedOn === "store", JSON.stringify(r.fin && r.fin.j).slice(0, 200));
  const big = r.item;
  const onStore = path.join(STORE_DIR, "uploads", "prop_kilimani", `${big.id}.mp4`);
  T("the file is on the media server, whole and unchanged", fs.existsSync(onStore) && sha(fs.readFileSync(onStore)) === sha(BIG));
  T("nothing of it was written to the app server's disk", filesUnder(appUploads).length === beforeApp, `${beforeApp} -> ${filesUnder(appUploads).length}`);
  T("its length was read by the media server", big.durationSec === 1200);
  r = await call("GET", big.url, null, null, { Range: "bytes=5000000-5000999" });
  T("it plays through the app with seeking (206, the right bytes)", r.s === 206 && r.b.equals(BIG.subarray(5000000, 5001000)) && r.h["content-range"] === `bytes 5000000-5000999/${BIG.length}`);
  r = await call("GET", big.url);
  T("...and whole", r.s === 200 && sha(r.b) === sha(BIG) && r.h["content-type"] === "video/mp4");
  T("a changed link still does not play", (await call("GET", tamper(big.url))).s === 403);
  T("a video on the media server comes with a thumbnail link", typeof big.thumbUrl === "string" && big.thumbUrl.startsWith(`/v1/media/thumb/${big.id}?`), String(big.thumbUrl));
  T("...which is 404 until the converter has made the picture", (await call("GET", big.thumbUrl)).s === 404);
  fs.mkdirSync(path.join(STORE_DIR, "uploads", ".thumbs", "prop_kilimani"), { recursive: true });
  fs.writeFileSync(path.join(STORE_DIR, "uploads", ".thumbs", "prop_kilimani", `${big.id}.mp4.jpg`), JPEG);
  r = await call("GET", big.thumbUrl);
  T("...then the app passes the picture on (a JPEG, cached)", r.s === 200 && r.b.equals(JPEG) && r.h["content-type"] === "image/jpeg" && /max-age=86400/.test(r.h["cache-control"]), `${r.s} ${r.h["content-type"]}`);
  T("a thumbnail link does not play the film through the app", (await call("GET", big.thumbUrl.replace("/thumb/", "/file/"))).s === 403);
  T("a play link does not open the thumbnail", (await call("GET", big.url.replace("/file/", "/thumb/"))).s === 403);
  T("a changed thumbnail link is refused", (await call("GET", tamper(big.thumbUrl))).s === 403);
  T("a video kept on the app server has no thumbnail link (the browser makes its own)", !localA.thumbUrl);
  r = await upload(mgr, "Notes.mp4", Buffer.from("<html>not a video</html>".padEnd(400, " ")));
  await sleep(200); // the store is told to drop it without waiting
  T("a file that is not a video or picture is refused before the store keeps it", r.chunk && r.chunk.s === 415 && filesUnder(path.join(STORE_DIR, "tmp")).length === 0, `${r.chunk && r.chunk.s} ${filesUnder(path.join(STORE_DIR, "tmp")).length}`);

  // ================= pieces sent together, to the media server
  r = await together("Backwards Film.mp4", THREE, [1, 2, 0]);
  T("three pieces at once, out of order, go to the media server in order", r.res.every((x) => x.s === 200) && r.fin.s === 201 && r.item.storedOn === "store" && sha(fs.readFileSync(path.join(STORE_DIR, "uploads", "prop_kilimani", `${r.item.id}.mp4`))) === sha(THREE), r.res.map((x) => x.s).join(" ") + " " + JSON.stringify(r.fin.j).slice(0, 160));
  {
    const buf = mp4(600, 17 * 1024 * 1024), ps = piecesOf(buf), id = await startUp("Rules.mp4", buf.length);
    T("a piece ahead at an offset that is not a whole number of pieces: 409", (await call("POST", chunkUrl(id, 1000), buf.subarray(1000, 2000), mgr)).s === 409);
    T("a piece past the end of the file: 409", (await call("POST", chunkUrl(id, 4 * MB8), buf.subarray(0, 10), mgr)).s === 409);
    const waiting = call("POST", chunkUrl(id, ps[1][0]), ps[1][1], mgr);
    await sleep(400);
    T("the same piece again while it waits for the one before: 409", (await call("POST", chunkUrl(id, ps[1][0]), ps[1][1], mgr)).s === 409);
    T("finishing while a piece waits: 429", (await call("POST", `/v1/media/uploads/${id}/finish`, { propertyId: "prop_kilimani" }, mgr)).s === 429);
    r = await call("POST", chunkUrl(id, 0), ps[0][1], mgr);
    const w = await waiting;
    T("when the gap is filled both are written, in order", r.s === 200 && r.j.received === MB8 && w.s === 200 && w.j.received === 2 * MB8, `${r.s} ${w.s} ${w.j && w.j.received}`);
    const again = [];
    for (let i = 0; i < 5; i++) again.push(await call("POST", chunkUrl(id, 0), ps[0][1], mgr).catch((e) => ({ s: 0, j: { detail: e.code } })));
    T("a piece sent again after its answer was lost: 409 saying how far the server is (the portal then moves on)", again.every((x) => x.s === 409 && /has 16777216 bytes/.test(x.j.detail || "")), again.map((x) => `${x.s}:${x.j.detail}`).join(" | "));
    r = await call("POST", chunkUrl(id, ps[2][0]), ps[2][1], mgr);
    const fin = await call("POST", `/v1/media/uploads/${id}/finish`, { propertyId: "prop_kilimani" }, mgr);
    T("...and the upload finishes whole", r.s === 200 && fin.s === 201 && sha(fs.readFileSync(path.join(STORE_DIR, "uploads", "prop_kilimani", `${fin.j.item.id}.mp4`))) === sha(buf));
  }
  {
    const buf = mp4(300, 9 * 1024 * 1024), ps = piecesOf(buf), id = await startUp("Gap.mp4", buf.length);
    const t0 = Date.now();
    r = await call("POST", chunkUrl(id, ps[1][0]), ps[1][1], mgr);
    T("a piece whose gap is never filled is let go after a while: 400, send it again", r.s === 400 && Date.now() - t0 >= 2500, `${r.s} after ${Date.now() - t0} ms`);
    const left = call("POST", chunkUrl(id, ps[1][0]), ps[1][1], mgr);
    await sleep(400);
    T("cancelling", (await call("POST", `/v1/media/uploads/${id}/cancel`, { propertyId: "prop_kilimani" }, mgr)).s === 200);
    T("...turns away the piece still waiting (404)", (await left).s === 404);
  }

  // ================= the library folder on the media server
  await call("POST", `${K}/media/settings`, { folder: "Films" }, admin);
  r = await call("POST", `${K}/media/scan`, null, mgr);
  T("TV settings show the folder on the media server", ((await call("GET", `${K}/media`, null, admin)).j.settings || {}).folderPath === "media server: /srv/maiki/library/Films");
  T("the scan reads the media server's library folder", r.s === 200 && r.j.added === 1 && /media server/.test(r.j.folder), JSON.stringify(r.j));
  const lib = (await call("GET", `${K}/media/library`, null, mgr)).j.items;
  const film = lib.find((i) => i.title === "Lake Film");
  T("its film is listed with its length, kept on the media server", film && film.durationSec === 600 && film.storedOn === "store" && film.kind === "film", JSON.stringify(film));
  r = await call("GET", film.url, null, null, { Range: "bytes=0-99" });
  T("...and plays through the app", r.s === 206 && r.b.equals(FILM.subarray(0, 100)));
  r = await call("GET", film.thumbUrl || "/none");
  T("...and its thumbnail comes from the library's thumbnails folder", r.s === 200 && r.b.equals(JPEG), `${r.s} ${film.thumbUrl}`);
  // a downloaded name with two dots before the extension ("Storm.Front.2026..mp4") is a plain file name, not a way out
  const DOTS = path.join(STORE_DIR, "library", "Films", "Storm.Front.2026..mp4");
  fs.writeFileSync(DOTS, mp4(120));
  r = await call("POST", `${K}/media/scan`, null, mgr);
  const storm = (await call("GET", `${K}/media/library`, null, mgr)).j.items.find((i) => /Storm Front/.test(i.title));
  T("a film named with two dots in a row is listed too", r.s === 200 && r.j.added === 1 && !!storm && storm.kind === "film", JSON.stringify([r.j, storm && storm.title]));
  fs.unlinkSync(DOTS);
  await call("POST", `${K}/media/scan`, null, mgr);

  // ================= the film converter: only files it has checked are listed; its progress, per property
  {
    const CV = path.join(STORE_DIR, "library", ".convert");
    r = await call("GET", `${K}/media/convert`, null, mgr);
    T("no converter on the box: the portal is told so", r.s === 200 && r.j.store === true && r.j.converter === false, JSON.stringify(r.j));
    const NEW = mp4(300);
    fs.writeFileSync(path.join(STORE_DIR, "library", "Films", "New Film (2024).mp4"), NEW);
    fs.mkdirSync(CV, { recursive: true });
    fs.writeFileSync(path.join(CV, "checked"), `${FILM.length}\tFilms/Lake Film (2020).mp4\n`);
    r = await call("POST", `${K}/media/scan`, null, mgr);
    T("with a converter, a file it has not checked yet is not listed (the scan says it waits)", r.s === 200 && r.j.added === 0 && r.j.waitingForCheck === 1 && /1 waiting for their safety check/.test(r.j.note), JSON.stringify(r.j));
    T("...so it is in no list, channel or programme", !(await call("GET", `${K}/media/library`, null, mgr)).j.items.some((i) => i.title === "New Film"));
    fs.appendFileSync(path.join(CV, "checked"), `${NEW.length}\tFilms/New Film (2024).mp4\n`);
    r = await call("POST", `${K}/media/scan`, null, mgr);
    T("once checked it is listed", r.j.added === 1 && r.j.waitingForCheck === 0, JSON.stringify(r.j));
    fs.appendFileSync(path.join(STORE_DIR, "library", "Films", "New Film (2024).mp4"), Buffer.alloc(10));
    r = await call("POST", `${K}/media/scan`, null, mgr);
    T("a file changed after its check is held back again", r.j.waitingForCheck === 1, JSON.stringify(r.j));
    const at = new Date().toISOString();
    const status = (current) => fs.writeFileSync(path.join(CV, "status.json"), JSON.stringify({ version: 1, updatedAt: at, state: "converting", everyMin: 10, keepOriginals: false, current,
      files: [{ file: "Films/Lake Film (2020).mp4", state: "ready" }, { file: "Films/Big (2019).mkv", state: "converting" }, { file: "Films/Next (2018).mkv", state: "waiting" }, { file: "Other/Secret (2020).mp4", state: "waiting" }],
      recent: [{ at, tookS: 95, lengthS: 600, how: "picture copied, sound copied", file: "Films/Lake Film (2020).mp4" }, { at, tookS: 5, lengthS: 60, how: "picture copied, sound copied", file: "Other/Secret Two (2021).mp4" }],
      flagged: [{ at, reason: "named .mp4 but it is really a Windows program", file: "Films/Free Film (2023).mp4" }, { at, reason: "a program, script, shortcut or archive, not a film", file: "Other/setup.exe" }] }));
    status({ file: "Films/Big (2019).mkv", how: "picture copied, sound ac3 to AAC", startedAt: at, elapsedS: 120, lengthS: 6000, doneS: 2220, pct: 37, etaS: 204, speed: "18.5x" });
    r = await call("GET", `${K}/media/convert`, null, mgr);
    T("the converter's progress: films ready of all, the film being converted with its percentage and time left", r.s === 200 && r.j.converter === true && r.j.films.total === 3 && r.j.films.ready === 1 && r.j.films.waiting === 1 && r.j.current && r.j.current.file === "Big (2019).mkv" && r.j.current.pct === 37 && r.j.current.etaS === 204, JSON.stringify(r.j).slice(0, 300));
    T("...and the time each film took", r.j.recent.length === 1 && r.j.recent[0].tookS === 95 && r.j.recent[0].file === "Lake Film (2020).mp4");
    T("files flagged as unsafe are shown with the reason", r.j.flagged.length === 1 && r.j.flagged[0].file === "Free Film (2023).mp4" && /Windows program/.test(r.j.flagged[0].reason));
    T("another property's films on the same box are never shown", !/Other|Secret|setup\.exe/.test(JSON.stringify(r.j)));
    T("each file comes with a readable title for staff", r.j.current.title === "Big (2019)" && r.j.recent[0].title === "Lake Film (2020)" && r.j.flagged[0].title === "Free Film (2023)", JSON.stringify([r.j.current.title, r.j.recent[0].title, r.j.flagged[0].title]));
    status({ file: "Films/Sinners.2025.1080p.WEBRip.x265.10bit.AAC5.1-[YTS.MX].mkv", how: "picture hevc to H.264", startedAt: at, elapsedS: 60, lengthS: 8000, doneS: 800, pct: 10, etaS: 900, speed: "0.7x" });
    r = await call("GET", `${K}/media/convert`, null, mgr);
    T("...a downloaded release name reads as the film's name and year", r.j.current && r.j.current.title === "Sinners (2025)" && /WEBRip/.test(r.j.current.file), JSON.stringify(r.j.current).slice(0, 160));
    status({ file: "Other/Secret (2020).mp4", how: "picture copied, sound copied", startedAt: at, elapsedS: 10, lengthS: 60, doneS: 30, pct: 50, etaS: 10, speed: "3x" });
    r = await call("GET", `${K}/media/convert`, null, mgr);
    T("while it converts another property's film: \"busy\", without its name", r.j.state === "busy_elsewhere" && r.j.current === null && !/Secret/.test(JSON.stringify(r.j)), JSON.stringify(r.j).slice(0, 200));
    const front = await tok("u_frontdesk");
    T("front desk cannot see the converter", (await call("GET", `${K}/media/convert`, null, front)).s === 403);
    fs.rmSync(CV, { recursive: true, force: true });
    fs.rmSync(path.join(STORE_DIR, "library", "Films", "New Film (2024).mp4"), { force: true });
    await call("POST", `${K}/media/scan`, null, mgr);
  }

  // ================= removing an upload removes it from the media server
  r = await upload(mgr, "Short Ad.mp4", mp4(15));
  const ad = r.item;
  const adFile = path.join(STORE_DIR, "uploads", "prop_kilimani", `${ad.id}.mp4`);
  T("(another upload on the media server)", fs.existsSync(adFile));
  T("removing it", (await call("POST", `/v1/media/items/${ad.id}/delete`, {}, mgr)).s === 200);
  T("...deletes the file on the media server", !fs.existsSync(adFile));

  // ================= moving old uploads (SHA-256 checked)
  const run = (...args) => spawnSync("node", ["--no-warnings", "scripts/move-media-to-store.js", ...args], { env: ENV, cwd: ROOT, encoding: "utf8", timeout: 120000 });
  let out = run("prop_kilimani", "--dry-run");
  T("--dry-run lists the two old uploads and moves nothing", out.status === 0 && /2 upload\(s\)/.test(out.stdout) && !fs.existsSync(path.join(STORE_DIR, "uploads", "prop_kilimani", `${localA.id}.mp4`)), out.stdout + out.stderr);
  // damage the second one's copy on the app server
  const fileB = filesUnder(appUploads).find((f) => f.includes(localB.id));
  const bufB = fs.readFileSync(fileB); bufB[bufB.length - 1] ^= 0xff; fs.writeFileSync(fileB, bufB);
  out = run("prop_kilimani");
  T("the move stops at a copy that does not match its recorded SHA-256", out.status === 1 && /does not match/.test(out.stderr), (out.stdout + out.stderr).slice(-300));
  T("...after moving the good one (checked) first", /moved\s+med_/.test(out.stdout) && fs.existsSync(path.join(STORE_DIR, "uploads", "prop_kilimani", `${localA.id}.mp4`)));
  lib.length = 0;
  const items = (await call("GET", `${K}/media/library`, null, mgr)).j.items;
  const a2 = items.find((i) => i.id === localA.id), b2 = items.find((i) => i.id === localB.id);
  T("the moved one plays from the media server, the damaged one stays here", a2.storedOn === "store" && b2.storedOn === "local");
  r = await call("GET", a2.url);
  T("...and the moved one still plays", r.s === 200 && r.b.length === a2.sizeBytes);
  T("each move is audited", (await audit("media.moved_to_store")).some((e) => e.details && e.details.mediaId === localA.id));
  const fileA = filesUnder(appUploads).find((f) => f.includes(localA.id));
  out = run("prop_kilimani", "--delete-local");
  T("--delete-local frees the app server's copy only where the media server's copy checks out", out.status === 0 && !fs.existsSync(fileA) && fs.existsSync(fileB), out.stdout + out.stderr);
  T("...and the moved one still plays", (await call("GET", a2.url)).s === 200);

  // ================= every server at a glance (Admin page, next to Backups)
  const other = (await call("POST", "/v1/properties", { name: "Boxless Lodge", kind: "hotel", city: "Nairobi" }, admin)).j.property;
  r = await call("GET", "/v1/admin/servers", null, admin);
  const kil = (j) => (j.properties || []).find((p) => p.id === "prop_kilimani") || {};
  T("the super admin sees every server: this one, the database and the media server", r.s === 200 && r.j.app.state && r.j.database.state === "ok" && kil(r.j).media && kil(r.j).media.state === "ok" && kil(r.j).media.host === `127.0.0.1:${STORE}`, JSON.stringify(r.j).slice(0, 300));
  T("...with its free space", Number(kil(r.j).media.freeBytes) > 0 && Number(kil(r.j).media.totalBytes) > 0);
  T("...and a property without a box says so", (r.j.properties || []).some((p) => p.id === (other && other.id) && p.media === null && p.relay === null && p.collector === null), JSON.stringify(other));
  T("no secret is in the answer", !r.b.toString().includes(PASSWORD) && !/sealed/.test(r.b.toString()));
  T("a property manager may not see every server (403)", (await call("GET", "/v1/admin/servers", null, mgr)).s === 403 && (await call("POST", "/v1/admin/servers/check", {}, mgr)).s === 403);
  T("nobody signed in: 401", (await call("GET", "/v1/admin/servers")).s === 401);

  // ================= the media server goes down
  store.kill("SIGKILL");
  await sleep(300);
  r = await call("POST", `${K}/media/uploads`, { name: "While Down.mp4", size: 1000 }, mgr);
  T("uploads answer 503 media_server_unreachable in plain words", r.s === 503 && JSON.stringify(r.j).includes("media_server_unreachable"), JSON.stringify(r.j));
  r = await call("GET", big.url);
  T("a film kept there answers 503, quickly", r.s === 503);
  await call("GET", big.url);
  const inbox = (await call("GET", "/v1/me/inbox", null, admin)).j.items || [];
  T("the super admins get one notice", inbox.filter((i) => i.kind === "media_server_down").length === 1, JSON.stringify(inbox.map((i) => i.kind)));
  const minbox = (await call("GET", "/v1/me/inbox", null, mgr)).j.items || [];
  T("...and the property's manager too", minbox.some((i) => i.kind === "media_server_down"));
  T("it is shown as offline", (await call("GET", `${K}/media/store`, null, admin)).j.store.status === "offline");
  T("the rest of the app works: health, sign-in and the TV channels", (await call("GET", "/v1/health")).s === 200 && !!(await tok("u_frontdesk")) && (await call("GET", `${K}/media`, null, mgr)).s === 200);
  T("a film still on the app server still plays", (await call("GET", b2.url)).s === 200);
  T("the outage is audited once, not for every failed call", (await audit("media.store_unreachable")).length === 1, String((await audit("media.store_unreachable")).length));
  r = await call("POST", "/v1/admin/servers/check", {}, admin);
  T("Check now shows the media server down, and the whole answer as not OK", r.s === 200 && kil(r.j).media.state === "bad" && kil(r.j).state === "bad" && r.j.state === "bad" && r.j.summary.bad >= 1, JSON.stringify(r.j).slice(0, 300));
  T("...in plain words", /cannot be reached/i.test(kil(r.j).media.message), kil(r.j).media.message);
  T("...audited, and still one outage entry", (await audit("servers.checked")).length === 1 && (await audit("media.store_unreachable")).length === 1);
  T("the media server cannot be removed while items are kept on it", (await call("POST", `${K}/media/store`, { remove: true }, admin)).s === 409);

  // back up: everything plays again
  store = startStore(STORE, STORE_DIR, 0);
  await waitStore(STORE);
  T("back again: the film plays", (await call("GET", big.url)).s === 200);
  r = await call("POST", "/v1/admin/servers/check", {}, admin);
  T("Check now shows it OK again", r.s === 200 && kil(r.j).media.state === "ok", JSON.stringify(kil(r.j)));
  T("coming back is audited", (await audit("media.store_back_online")).length === 1);

  // a full media server: a new address needs its password typed again
  T("a new address without its password is refused", (await call("POST", `${K}/media/store`, { url: `http://127.0.0.1:${FULL}` }, admin)).s === 400);
  T("(pointed at the full one)", (await call("POST", `${K}/media/store`, { url: `http://127.0.0.1:${FULL}`, password: PASSWORD }, admin)).s === 200);
  r = await call("POST", `${K}/media/uploads`, { name: "No Room.mp4", size: 1000 }, mgr);
  T("a full media server refuses the upload in plain words (507)", r.s === 507 && /media server is full/.test(JSON.stringify(r.j)), JSON.stringify(r.j));
  T("...audited", (await audit("media.store_full")).length === 1);
  T("tests are audited", (await audit("media.store_tested")).length >= 2);

  // ---- kept-open connections to the box (lib/mediastore.js): many calls share one, and one the box has just closed
  // is sent again on a new connection. In a child process, against a small server that counts its connections.
  { const code = `const http=require("http"),ms=require("./lib/mediastore");let conns=0,cut=false;
      const s=http.createServer((q,r)=>{ if(q.socket.served&&!cut&&process.env.CUT==="1"){cut=true;q.socket.destroy();return;} q.socket.served=true; r.setHeader("content-type","application/json"); r.end('{"ok":true}'); });
      s.keepAliveTimeout=5000; s.on("connection",()=>conns++);
      s.listen(0,"127.0.0.1",async()=>{ const port=s.address().port, t={url:new URL("http://127.0.0.1:"+port),address:"127.0.0.1",port,secret:"x"}; let ok=0;
        for(let i=0;i<20;i++){ const r=await ms.call(t,"GET","/health",{signed:false}); if(r.status===200&&r.body.ok) ok++; }
        console.log("@@"+JSON.stringify({ok,conns,cut})); process.exit(0); });`;
    const run = (cut) => { const o = spawnSync(process.execPath, ["--no-warnings", "-e", code], { cwd: ROOT, env: { ...ENV, CUT: cut }, encoding: "utf8", timeout: 20000 });
      const l = (o.stdout || "").split("\n").find((x) => x.startsWith("@@")); return l ? JSON.parse(l.slice(2)) : { error: (o.stderr || "").slice(0, 200) }; };
    let k = run("0");
    T("20 calls to the media server share one kept-open connection", k.ok === 20 && k.conns === 1, JSON.stringify(k));
    k = run("1");
    T("a kept-open connection the box had just closed is retried once on a new one, and nothing fails", k.ok === 20 && k.cut === true && k.conns === 2, JSON.stringify(k)); }

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill(); store.kill(); full.kill();
  await sleep(300);
  for (const d of [STORE_DIR, FULL_DIR, MEDIA]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  TD.cleanup("test_mediastore");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
