// Phase 36: the signed link with Maiki POS. A stand-in Maiki POS (below) checks every signature Maiki OS sends and signs
// its replies, exactly like api/oslink.ts in Maiki POS. Usage: node --no-warnings test/test_poslink.js
// Rooms used: 109 and 209 (seeded vacant).
const http = require("http");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4536, POS_PORT = 4537;
const ENV = { ...process.env, ...TD.fresh("test_poslink"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000",
  MAIKI_PAYMENT_SIMULATOR: "0", MAIKI_MODULES_OFF: "media,vision,energy", MAIKI_ROOM_SITES: "{}", MAIKI_CHECKOUT_INTERVAL_MS: "3600000",
  MAIKI_SESSION_SECRET: "test-poslink-session-secret-0123456789abcdef" };
if (!TD.PG) ENV.SQLITE_PATH = ":memory:";
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token, headers = {}) => new Promise((resolve, reject) => {
  const raw = body === undefined || body === null ? "" : typeof body === "string" ? body : JSON.stringify(body);
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { ...(raw ? { "content-type": "application/json" } : {}), ...headers, ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const parts = []; res.on("data", (c) => parts.push(c)); res.on("end", () => { const buf = Buffer.concat(parts); let j = {}; try { j = JSON.parse(buf.toString() || "{}"); } catch {} resolve({ s: res.statusCode, j, buf, h: res.headers }); }); });
  r.on("error", reject); if (raw) r.write(raw); r.end();
});
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const sign = (secret, method, target, time, nonce, raw) => crypto.createHmac("sha256", secret).update([method, target, time, nonce, sha(raw || "")].join("\n")).digest("hex");
const replySig = (secret, nonce, raw) => crypto.createHmac("sha256", secret).update("reply\n" + nonce + "\n" + sha(raw)).digest("hex");

// ---- the stand-in Maiki POS
const pos = { secret: null, keyId: null, owed: 0, down: false, seen: [], pings: 0, orders: new Map() };
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
const posServer = http.createServer((req, res) => {
  const parts = []; req.on("data", (c) => parts.push(c)); req.on("end", () => {
    const raw = Buffer.concat(parts).toString();
    const h = (n) => String(req.headers[n] || "");
    const ok = pos.secret && h("x-maiki-key") === pos.keyId && h("x-maiki-signature") === sign(pos.secret, req.method, req.url, h("x-maiki-time"), h("x-maiki-nonce"), raw);
    pos.seen.push({ path: req.url, ok });
    const answer = (status, obj, type = "application/json") => {
      const buf = Buffer.isBuffer(obj) ? obj : Buffer.from(JSON.stringify(obj));
      res.writeHead(status, { "content-type": type, "x-maiki-reply": replySig(pos.secret || "x", h("x-maiki-nonce"), buf) }); res.end(buf);
    };
    if (pos.down) { res.writeHead(500); return res.end("down"); }
    if (!ok) { res.writeHead(401); return res.end("{}"); }
    const u = new URL(req.url, "http://pos");
    if (u.pathname === "/api/v1/link/hello") return answer(200, { ok: true, property: "Test Hotel", app: "Maiki POS", rooms: 40, guestMenu: true });
    if (u.pathname === "/api/v1/link/ping") { pos.pings++; return answer(200, { ok: true }); }
    if (u.pathname === "/api/v1/link/balance") return answer(200, { found: true, open: true, owed: pos.owed, currency: "KES" });
    if (u.pathname === "/api/v1/link/menu") return answer(200, { open: !pos.paused, paused: !!pos.paused, opens: "06:00", closes: "23:00", currency: "KES", pay: ["mpesa"],
      items: [{ id: 7, name: "Chicken stew", price: 650, category: "Food", placeName: "Kitchen", image: "/x.png", inStock: true, choices: [] },
              { id: 9, name: "Soda", price: 100, category: "Drinks", placeName: "Bar", image: null, inStock: true, choices: [] }] });
    if (u.pathname === "/api/v1/link/image") return u.searchParams.get("id") === "7" ? answer(200, PNG, "image/png") : answer(404, { error: "not_found" });
    if (u.pathname === "/api/v1/link/orders") return answer(200, { orders: [...pos.orders.values()].filter((o) => o.stay === u.searchParams.get("stay")).map((o) => o.out) });
    if (u.pathname === "/api/v1/link/order") {
      const b = JSON.parse(raw);
      if (pos.orders.has(b.key)) return answer(200, { order: pos.orders.get(b.key).out, repeat: true });
      if (b.lines.some((l) => l.id === 7 && l.price !== 650)) return answer(409, { error: "Prices changed, please check your basket" });
      const out = { id: pos.orders.size + 1, at: new Date().toISOString(), pay: b.pay, total: b.lines.reduce((a, l) => a + l.price * l.qty, 0), status: "waiting_payment",
        parts: [{ place: "Kitchen", total: 650, status: "received", lines: [{ name: "Chicken stew", qty: 1 }] }] };
      pos.orders.set(b.key, { stay: b.stay, body: b, out });
      return answer(201, { order: out });
    }
    answer(404, { error: "not_found" });
  });
});

(async () => {
  await new Promise((r) => posServer.listen(POS_PORT, "127.0.0.1", r));
  const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT, 90000);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const admin = await tok("u_admin"), mgr = await tok("u_manager"), front = await tok("u_frontdesk");
  const P = "/v1/properties/prop_kilimani";
  const signed = (method, target, secret = pos.secret, keyId = pos.keyId, { time = String(Date.now()), nonce = crypto.randomBytes(12).toString("hex"), body = "" } = {}) =>
    call(method, target, body || null, null, { "x-maiki-key": keyId, "x-maiki-time": time, "x-maiki-nonce": nonce, "x-maiki-signature": sign(secret, method, target, time, nonce, body) })
      .then((r) => ({ ...r, nonce, replyOk: r.h["x-maiki-reply"] === replySig(secret, nonce, r.buf) }));

  // ---- not linked yet: nothing answers
  T("before a link, /v1/link/* answers 404", (await call("GET", "/v1/link/hello")).s === 404);
  { const off = (await call("GET", "/v1/me", null, front)).j.modulesOff;
    T("/v1/me lists the modules paused here (and only those), so the portal does not ask for them", Array.isArray(off) && [...off].sort().join() === "energy,media,vision", JSON.stringify(off)); }
  let r = await call("GET", P + "/pos-link", null, admin);
  T("an admin sees there is no link yet", r.s === 200 && r.j.link.configured === false);
  T("a manager cannot see the link settings (404)", (await call("GET", P + "/pos-link", null, mgr)).s === 404);
  T("front desk cannot save a link (404)", (await call("POST", P + "/pos-link", { posUrl: `http://127.0.0.1:${POS_PORT}` }, front)).s === 404);
  T("a bad POS address is refused", (await call("POST", P + "/pos-link", { posUrl: "javascript:alert(1)" }, admin)).s === 400);

  // ---- make the link: the secret is shown once
  r = await call("POST", P + "/pos-link", { posUrl: `http://127.0.0.1:${POS_PORT}` }, admin);
  T("an admin makes the link; the secret is shown once", r.s === 200 && /^[a-f0-9]{64}$/.test(r.j.secret || "") && /^lnk_[a-f0-9]{12}$/.test(r.j.link.keyId), JSON.stringify(r.j).slice(0, 100));
  pos.secret = r.j.secret; pos.keyId = r.j.link.keyId;
  r = await call("GET", P + "/pos-link", null, admin);
  T("the settings never show the secret again", r.s === 200 && r.j.link.configured && !JSON.stringify(r.j).includes(pos.secret) && !("secret_sealed" in r.j.link));
  r = await call("POST", P + "/pos-link", { posUrl: `http://127.0.0.1:${POS_PORT}/` }, admin);
  T("saving again keeps the same secret unless a new one is asked for", r.s === 200 && !r.j.secret && r.j.link.keyId === pos.keyId);

  // ---- Maiki POS asks, signed
  r = await signed("GET", "/v1/link/hello");
  T("a signed hello is answered, and the answer is signed", r.s === 200 && r.j.app === "Maiki OS" && r.j.rooms === 40 && r.replyOk);
  T("a wrong signature gets a plain 404", (await signed("GET", "/v1/link/hello", "0".repeat(64))).s === 404);
  T("an unknown link ID gets a plain 404", (await signed("GET", "/v1/link/hello", pos.secret, "lnk_000000000000")).s === 404);
  T("a request from 10 minutes ago is refused", (await signed("GET", "/v1/link/hello", pos.secret, pos.keyId, { time: String(Date.now() - 600000) })).s === 404);
  const nonce = crypto.randomBytes(12).toString("hex");
  const first = await signed("GET", "/v1/link/rooms", pos.secret, pos.keyId, { nonce });
  T("rooms come with type, rate and status", first.s === 200 && first.j.rooms.length === 40 && first.j.rooms.every((x) => x.id && x.number && x.status) && first.j.rooms.some((x) => x.rate > 0 && x.type));
  T("the same request sent twice (replay) is refused", (await signed("GET", "/v1/link/rooms", pos.secret, pos.keyId, { nonce })).s === 404);
  const time = String(Date.now()), n2 = crypto.randomBytes(12).toString("hex");
  r = await call("GET", "/v1/link/rooms?x=1", null, null, { "x-maiki-key": pos.keyId, "x-maiki-time": time, "x-maiki-nonce": n2, "x-maiki-signature": sign(pos.secret, "GET", "/v1/link/rooms", time, n2, "") });
  T("changing the address after signing is refused", r.s === 404);
  r = await signed("GET", "/v1/link/staff");
  const staffText = JSON.stringify(r.j);
  T("staff: housekeeping, front desk and manager, with nothing about sign-in", r.s === 200 && ["u_housekeeping", "u_frontdesk", "u_manager"].every((id) => r.j.staff.some((s) => s.id === id)) &&
    !/password|token|totp|mfa/i.test(staffText) && !r.j.staff.some((s) => s.role === "admin" || s.role === "guest"));

  // ---- check in on Maiki OS: POS is told at once
  pos.pings = 0;
  r = await call("POST", P + "/rooms/109/action", { action: "check_in", walkIn: true, resident: "Wanjiru Kamau", departureAt: new Date(Date.now() + 2 * 86400000).toISOString() }, front);
  T("front desk checks a guest into 109", r.s === 200, JSON.stringify(r.j).slice(0, 120));
  await new Promise((x) => setTimeout(x, 400));
  T("Maiki POS is pinged after the check-in", pos.pings >= 1);
  r = await signed("GET", "/v1/link/stays");
  const stay = (r.j.stays || []).find((s) => s.roomId === "room_prop_kilimani_109" && s.status === "in_house");
  T("the in-house stay is sent to Maiki POS", r.s === 200 && !!stay && !!stay.checkedInAt);

  // ---- check-out asks Maiki POS what is owed
  pos.owed = 4500;
  r = await call("POST", P + "/rooms/109/action", { action: "check_out" }, front);
  T("check-out is refused while KES 4,500 is owed on the POS room bill", r.s === 409 && /4,500 is owed on the Maiki POS room bill/.test(r.j.detail || ""), r.j.detail);
  r = await call("POST", P + "/rooms/109/action", { action: "check_out" }, mgr);
  T("a manager is asked for a reason", r.s === 409 && /giving a reason/.test(r.j.detail || ""));
  pos.down = true;
  r = await call("POST", P + "/rooms/109/action", { action: "check_out" }, front);
  T("when Maiki POS does not answer, front desk cannot check out", r.s === 409 && /did not answer/.test(r.j.detail || ""));
  pos.down = false; pos.owed = 0;

  // ---- the guest Order tab
  const code = (await call("POST", P + "/rooms/109/access-code", { hours: 24 }, front)).j.code;
  const g = (await call("POST", "/v1/guest/session", { propertyId: "prop_kilimani", roomNumber: "109", code })).j.token;
  r = await call("GET", "/v1/guest/menu", null, g);
  T("the guest sees the POS menu, with pictures through Maiki OS", r.s === 200 && r.j.available && r.j.items.length === 2 && r.j.items[0].image === "/v1/guest/menu/image/7" && r.j.items[1].image === null);
  T("staff cannot use the guest menu (403)", (await call("GET", "/v1/guest/menu", null, front)).s === 403);
  r = await call("GET", "/v1/guest/menu/image/7", null, g);
  T("the item picture comes through", r.s === 200 && r.h["content-type"] === "image/png" && r.buf.equals(PNG));
  T("a picture that isn't there is 404", (await call("GET", "/v1/guest/menu/image/9", null, g)).s === 404);
  const M = { pay: "mpesa", phone: "0712345678" };
  T("an order without a proper key is refused", (await call("POST", "/v1/guest/orders", { key: "abc", lines: [{ id: 7, qty: 1, price: 650 }], ...M }, g)).s === 400);
  T("an empty order is refused", (await call("POST", "/v1/guest/orders", { key: "a".repeat(32), lines: [], ...M }, g)).s === 400);
  T("a pay method that doesn't exist is refused", (await call("POST", "/v1/guest/orders", { key: "a".repeat(32), lines: [{ id: 7, qty: 1, price: 650 }], pay: "cash", phone: "0712345678" }, g)).s === 400);
  T("food and drinks can't go on the room bill", (await call("POST", "/v1/guest/orders", { key: "b".repeat(32), lines: [{ id: 7, qty: 1, price: 650 }], pay: "room", phone: "0712345678" }, g)).s === 400 && !pos.orders.has("b".repeat(32)));
  T("M-PESA needs a phone number", (await call("POST", "/v1/guest/orders", { key: crypto.randomBytes(16).toString("hex"), lines: [{ id: 9, qty: 2, price: 100 }], pay: "mpesa" }, g)).s === 400);
  const key = crypto.randomBytes(16).toString("hex");
  r = await call("POST", "/v1/guest/orders", { key, lines: [{ id: 7, qty: 1, price: 650 }], ...M, note: "No onions", stay: "someone_else" }, g);
  const sent = pos.orders.get(key);
  T("the guest pays by M-PESA (sent to POS for the prompt)", r.s === 201 && r.j.order.total === 650 && r.j.order.status === "waiting_payment" && sent && sent.body.pay === "mpesa" && sent.body.phone === "0712345678");
  T("the order goes to the guest's own stay, whatever the page sends", !!sent && sent.stay === stay.id && sent.body.note === "No onions");
  r = await call("POST", "/v1/guest/orders", { key, lines: [{ id: 7, qty: 1, price: 650 }], ...M }, g);
  T("sending the same order again gives the same order, once", r.s === 200 && r.j.repeat && pos.orders.size === 1);
  r = await call("POST", "/v1/guest/orders", { key: crypto.randomBytes(16).toString("hex"), lines: [{ id: 7, qty: 1, price: 500 }], ...M }, g);
  T("a changed price is refused with Maiki POS's words", r.s === 409 && /Prices changed/.test(r.j.detail || ""));
  r = await call("POST", "/v1/guest/orders", { key: crypto.randomBytes(16).toString("hex"), lines: [{ id: 9, qty: 2, price: 100 }], phone: "0712345678" }, g);
  T("an order without a pay method is an M-PESA order", r.s === 201 && pos.orders.size === 2);
  r = await call("GET", "/v1/guest/orders", null, g);
  T("the guest sees their orders and where each is", r.s === 200 && r.j.orders.length === 2 && r.j.orders[0].parts[0].status === "received");

  // ---- ordering paused, link off
  await call("POST", P + "/pos-link", { posUrl: `http://127.0.0.1:${POS_PORT}`, guestOrdering: false }, admin);
  r = await call("GET", "/v1/guest/menu", null, g);
  T("with guest ordering off, the tab says it isn't available", r.s === 200 && r.j.available === false);
  T("and orders are refused", (await call("POST", "/v1/guest/orders", { key: crypto.randomBytes(16).toString("hex"), lines: [{ id: 9, qty: 1, price: 100 }], pay: "mpesa", phone: "0712345678" }, g)).s === 409);
  await call("POST", P + "/pos-link", { posUrl: `http://127.0.0.1:${POS_PORT}`, guestOrdering: true }, admin);
  pos.down = true;
  // the menu is kept for a minute; a fresh one is needed to see the pause, so wait it out only in the cache-free path
  r = await call("GET", "/v1/guest/orders", null, g).catch(() => ({ s: 0 }));
  T("when Maiki POS is down, the guest's order list fails softly", r.s === 502 || r.s === 200);
  pos.down = false;

  // ---- test button, then check out once nothing is owed
  r = await call("POST", P + "/pos-link/test", null, admin);
  T("the admin's Test button reaches Maiki POS", r.s === 200 && r.j.ok && r.j.hotel === "Test Hotel");
  r = await call("POST", P + "/rooms/109/action", { action: "check_out" }, front);
  T("check-out goes through once the room bill is paid", r.s === 200 && r.j.room.state === "cleaning", JSON.stringify(r.j).slice(0, 120));
  T("the guest's session ends with the stay", (await call("GET", "/v1/guest/menu", null, g)).s === 401);
  r = await signed("GET", "/v1/link/stays");
  T("the departed stay is still sent, so POS can close it", r.s === 200 && r.j.stays.some((s) => s.id === stay.id && s.status === "departed"));

  // ---- manager override with a reason
  await call("POST", P + "/rooms/209/action", { action: "check_in", walkIn: true, resident: "Otieno" }, front);
  pos.owed = 1200;
  r = await call("POST", P + "/rooms/209/action", { action: "check_out", reason: "Company pays the bill on invoice" }, mgr);
  T("a manager can check out with a reason while money is owed", r.s === 200);
  pos.owed = 0;

  // ---- admins switch the link off (a property not using Maiki POS yet) and on again
  // a real (password) sign-in from an hour ago: not fresh, so switching asks to confirm it's you
  const stale = JSON.parse(spawnSync(process.execPath, ["-e", "const a=require('./lib/auth');console.log('@@'+JSON.stringify(a.issueToken({sub:'u_admin',role:'admin',propertyId:'prop_kilimani',amr:['pwd'],sat:Date.now()-3600000})))"],
    { cwd: ROOT, env: ENV, encoding: "utf8" }).stdout.split("\n").find((l) => l.startsWith("@@")).slice(2));
  T("a manager cannot switch the link (404)", (await call("POST", P + "/pos-link/switch", { enabled: false }, mgr)).s === 404);
  T("nor can front desk (404)", (await call("POST", P + "/pos-link/switch", { enabled: false }, front)).s === 404);
  r = await call("POST", P + "/pos-link/switch", { enabled: false }, stale);
  T("switching needs a fresh sign-in (428 confirm it's you)", r.s === 428 && r.j.error === "step_up_required");
  T("a switch without true or false is refused", (await call("POST", P + "/pos-link/switch", { enabled: "no" }, admin)).s === 400);
  r = await call("POST", P + "/pos-link/switch", { enabled: false }, admin);
  T("the admin switches the link off, nothing else changes", r.s === 200 && r.j.link.enabled === false && r.j.link.keyId === pos.keyId && /127\.0\.0\.1/.test(r.j.link.posUrl));
  const spare = (await call("GET", P + "/rooms", null, front)).j.rooms.find((x) => x.state === "vacant").number;
  await call("POST", P + `/rooms/${spare}/action`, { action: "check_in", walkIn: true, resident: "Achieng" }, front);
  pos.down = true; pos.owed = 900;
  const asked = pos.seen.length;
  r = await call("POST", P + `/rooms/${spare}/action`, { action: "check_out" }, front);
  T("with the link off, front desk checks the guest out without Maiki POS", r.s === 200 && pos.seen.length === asked, JSON.stringify(r.j).slice(0, 160));
  r = await signed("GET", "/v1/link/rooms");
  T("...and Maiki POS's requests are refused", r.s === 404);
  await call("POST", P + "/pos-link", { posUrl: `http://127.0.0.1:${POS_PORT}` }, admin);
  T("saving the address again does not switch the link back on", (await call("GET", P + "/pos-link", null, admin)).j.link.enabled === false);
  pos.down = false; pos.owed = 0;
  r = await call("POST", P + "/pos-link/switch", { enabled: true }, admin);
  T("the admin switches it back on", r.s === 200 && r.j.link.enabled === true && (await signed("GET", "/v1/link/rooms")).s === 200);

  // ---- cleaning, audit
  r = await call("GET", "/v1/audit-log?limit=200", null, admin);
  const acts = (r.j.entries || []).map((e) => e.action);
  T("the audit trail has the link saves, the guest orders and the override", acts.includes("pos_link.save") && acts.includes("guest.order") && acts.includes("pos_link.test") && acts.includes("room.check_out") && acts.includes("pos_link.off") && acts.includes("pos_link.on"));
  const ov = (r.j.entries || []).find((e) => e.action === "room.check_out" && JSON.stringify(e).includes("posOwed"));
  T("the override records what POS said was owed", !!ov && JSON.stringify(ov).includes("1200"));
  r = await signed("GET", "/v1/link/cleaning?since=" + encodeURIComponent(new Date(Date.now() - 86400000).toISOString()));
  T("cleaning comes with an end time for the next ask", r.s === 200 && Array.isArray(r.j.cleaning) && !!r.j.until);
  T("every call Maiki OS made to POS was signed correctly", pos.seen.length > 5 && pos.seen.every((x) => x.ok || !pos.secret));

  // ---- switched off
  const off = spawnSync(process.execPath, ["-e", "const m=require('./lib/modules');console.log(m.on('pos'),m.ofPath('/v1/link/hello'),m.ofPath('/v1/properties/:propertyId/pos-link'),m.ofPath('/v1/guest/menu'),m.ofPath('/v1/guest/tickets'))"],
    { cwd: ROOT, env: { ...process.env, MAIKI_MODULES_OFF: "pos" }, encoding: "utf8" });
  T("MAIKI_MODULES_OFF=pos removes the link routes and leaves the rest", off.stdout.trim() === "false pos pos pos null", off.stdout.trim());

  console.log(`\n${pass} passed, ${fail} failed`);
  posServer.close(); srv.kill("SIGKILL");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
