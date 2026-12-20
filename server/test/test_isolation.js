// Row-level security between properties: staff of one property can never read, change or even learn about
// another property's data, through any endpoint, and the database layer itself refuses it.
// Usage: node --no-warnings test/test_isolation.js
const http = require("http");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4340;
const DBENV = TD.fresh("test_isolation");
const ENV = { ...process.env, ...DBENV, PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_API_RATE: "50000", MAIKI_LOGIN_RATE: "5000" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { const ch = []; res.on("data", (c) => ch.push(c)); res.on("end", () => { const raw = Buffer.concat(ch).toString(); let j = {}; try { j = JSON.parse(raw || "{}"); } catch {} resolve({ s: res.statusCode, j, raw }); }); });
  r.on("error", reject); if (body) r.write(JSON.stringify(body)); r.end();
});
/** Run code against the database layer directly, as a request with the given scope ("system" = no request). */
function dbAs(scopeList, code) {
  const out = execFileSync("node", ["--no-warnings", "-e", `
    const db = require('./db/connection'); const tenant = require('./lib/tenant');
    const S = JSON.parse(process.env.S);
    const go = async () => { ${code} };
    const run = S === "system" ? go : () => tenant.run(async () => { tenant.set(S); return go(); });
    run().then((r) => console.log('@@' + JSON.stringify({ ok: r })), (e) => console.log('@@' + JSON.stringify({ err: e.status || e.message })));`],
  { env: { ...ENV, S: JSON.stringify(scopeList) }, cwd: ROOT }).toString();
  return JSON.parse(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
}
/** A write to another property's rows was stopped. SQLite triggers refuse it (404); Postgres policies hide the rows, so it must change exactly none. */
const untouched = (r) => (TD.PG && r.err === undefined ? !!r.ok && r.ok.changes === 0 : r.err === 404);
const A = "prop_kilimani", B_ID = "prop_watervibe_test", B = `/v1/properties/${B_ID}`, K = `/v1/properties/${A}`;
let srv;

(async () => {
  srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: process.env.SHOW ? "inherit" : "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
  const sup = await tok("u_admin");

  // ================= property B with its own data
  let r = await call("POST", "/v1/properties", { name: "WaterVibe Test", kind: "hotel", city: "Nairobi", links: ["starlink", "safaricom"], starter: { floors: 2, roomsPerFloor: 3, roomType: "Lake Room", nightlyRateKes: 9000 } }, sup);
  T("a second property is set up", r.s === 201 && r.j.property.id === B_ID);
  const mk = async (name, role) => (await call("POST", "/v1/admin/users", { name, role, propertyId: B_ID }, sup)).j.user.id;
  const bMgr = await tok(await mk("Wv Manager", "manager")), bFront = await tok(await mk("Wv Desk", "frontdesk"));
  const bAdmin = await tok(await mk("Wv Admin", "admin"));
  r = await call("POST", `${B}/facilities`, { name: "Lake Pool", kind: "pool", location: "Roof", opens: "07:00", closes: "21:00", priceKes: 500, priceUnit: "per_person" }, sup);
  const bFac = r.j.facility && r.j.facility.id;
  T("B has a facility", r.s === 201 && !!bFac, String(r.s));
  r = await call("POST", `${B}/tickets`, { title: "Lake Room 102 aircon dead", description: "Secret-ish B detail", category: "power", roomNumber: "102" }, bFront);
  const bt = r.j.ticket;
  T("B has a ticket", r.s === 201 && !!bt);
  r = await call("POST", `${B}/invoices`, { roomId: `room_${B_ID}_101`, category: "room_charge", amount: 9000, description: "B stay" }, bMgr);
  const bInv = r.j.invoice && r.j.invoice.id;
  T("B has an invoice", r.s === 201 && !!bInv, String(r.s) + JSON.stringify(r.j).slice(0, 120));
  const bLinks = (await call("GET", `${B}/network/links`, null, bMgr)).j.links || [];
  const bType = ((await call("GET", `${B}/setup`, null, sup)).j.roomTypes || [])[0];
  T("B has links and a room type", bLinks.length === 2 && !!bType);
  // B's TV channel, announcement and camera (Maiki Media and Vision)
  const bCh = (await call("POST", `${B}/media/channels`, { number: 1, name: "Lake Secret TV" }, sup)).j.channel;
  await call("POST", `${B}/media/messages`, { kind: "ticker", text: "B-only ticker line" }, sup);
  const bCam = (await call("POST", `${B}/vision/cameras`, { name: "Lake Secret Cam", zone: "gate", source: "simulated" }, sup)).j.camera;
  T("B has a TV channel and a camera", !!(bCh && bCam));
  { const bm = (await call("GET", `${B}/media`, null, bMgr)).j, km = (await call("GET", `${K}/media`, null, await tok("u_manager"))).j;
    T("B's room TV list holds only B's rooms, and Kilimani's only Kilimani's", Array.isArray(bm.roomTvs) && bm.roomTvs.every((x) => !x.roomId.includes("kilimani")) && km.roomTvs.length > 0 && km.roomTvs.every((x) => !x.roomId.includes(B_ID)), `${(bm.roomTvs || []).length} / ${(km.roomTvs || []).length}`); }
  const SECRETS = [B_ID, bt.number, bt.id, "Lake Room", "WaterVibe Test", "Secret-ish", bInv, bFac, "Lake Secret TV", "B-only ticker", "Lake Secret Cam", bCh && bCh.id, bCam && bCam.id].filter(Boolean);

  // ================= every Kilimani role against B
  const roles = { manager: await tok("u_manager"), frontdesk: await tok("u_frontdesk"), housekeeping: await tok("u_housekeeping"), technician: await tok("u_technician") };
  const aAdminId = (await call("POST", "/v1/admin/users", { name: "Kili Admin", role: "admin", propertyId: A }, sup)).j.user.id;
  roles.property_admin = await tok(aAdminId);
  const reads = [
    `${B}/rooms`, `${B}/rooms/101`, `${B}/facilities`, `${B}/setup`, `${B}/network/links`, `${B}/network/links/${bLinks[0] && bLinks[0].id}/readings`,
    `${B}/network/failover-history`, `${B}/transactions`, `${B}/maintenance`, `/v1/tickets/${bt.id}`, `/v1/invoices/${bInv}`, `${B}/tickets`,
    `/v1/admin/tickets?propertyId=${B_ID}`, `/v1/properties`, "/v1/admin/users", "/v1/support/queue", "/v1/me",
    `${B}/media`, `${B}/media/library`, `${B}/media/screens`, `${B}/media/campaigns`, `/v1/media/channels/${bCh.id}/guide`, `${K}/media`,
    `${B}/vision`, `${B}/vision/events`, `${B}/vision/views`, `/v1/vision/cameras/${bCam.id}/frame`, `${K}/vision`, `${K}/vision/events`,
  ];
  const writes = [
    ["POST", `${B}/rooms/101/action`, { action: "check_in" }], ["POST", `/v1/tickets/${bt.id}/comments`, { body: "hello from A" }],
    ["POST", `/v1/tickets/${bt.id}/status`, { status: "in_progress" }], ["POST", `/v1/facilities/${bFac}/status`, { status: "closed" }],
    ["POST", `${B}/tickets`, { title: "Planted by A", category: "other" }], ["POST", `/v1/room-types/${bType.id}`, { nightlyRateKes: 1 }],
    ["POST", `${B}/network/failover`, { toLinkId: bLinks[1] && bLinks[1].id }], ["POST", `/v1/invoices/${bInv}/pay`, { provider: "mpesa", phone: "0712345678" }],
    ["POST", `${B}/facilities`, { name: "Planted Spa", kind: "spa", opens: "09:00", closes: "17:00" }], ["POST", `/v1/tickets/${bt.id}/dispatch`, { technicianId: "u_technician" }],
    ["POST", `${B}`, { name: "Renamed by A" }], ["POST", `${B}/rooms`, { number: "999", roomTypeId: bType.id }],
    ["POST", `/v1/media/channels/${bCh.id}`, { name: "Renamed by A" }], ["POST", `${B}/media/channels`, { number: 7, name: "Planted TV" }],
    ["POST", `${B}/media/messages`, { kind: "announcement", text: "Planted announcement" }], ["POST", `${B}/media/screens/tune`, { channelId: bCh.id }],
    ["POST", `/v1/vision/cameras/${bCam.id}/delete`, {}], ["POST", `/v1/vision/cameras/${bCam.id}/snapshot`, {}], ["POST", `${B}/vision/events/ack-all`, {}],
    ["POST", `${B}/vision/cameras`, { name: "Planted cam", zone: "lobby", source: "simulated" }],
  ];
  for (const [role, token] of Object.entries(roles)) {
    const leaks = [], opened = [];
    for (const p of reads) {
      const x = await call("GET", p, null, token);
      const hit = SECRETS.find((sec) => x.raw.includes(sec));
      if (hit) leaks.push(`${p} -> ${hit}`);
      if (x.s === 200 && p.startsWith(B) && !/\/tickets$/.test(p)) opened.push(p);
    }
    T(`${role}: no read reveals anything of the other property`, !leaks.length && !opened.length, [...leaks, ...opened].slice(0, 3).join(" | "));
    const changed = [];
    for (const [m, p, body] of writes) { const x = await call(m, p, body, token); if (x.s < 300) changed.push(`${p} ${x.s}`); }
    T(`${role}: no write reaches the other property`, !changed.length, changed.slice(0, 3).join(" | "));
  }
  // B is untouched
  r = await call("GET", `/v1/tickets/${bt.id}`, null, bMgr);
  T("B's ticket is untouched (no comments, status unchanged)", r.s === 200 && r.j.ticket.status === "new" && !r.j.timeline.some((e) => /hello from A/.test(e.body || "")));
  T("B's room, price and name are untouched", (await call("GET", `${B}/rooms/101`, null, bMgr)).j.room.state === "vacant"
    && ((await call("GET", `${B}/setup`, null, sup)).j.roomTypes[0].nightlyRateKes === 9000)
    && (await call("GET", "/v1/properties", null, bMgr)).j.properties[0].name === "WaterVibe Test");
  T("nothing was planted in B", !(await call("GET", `${B}/tickets`, null, bMgr)).j.tickets.some((t) => /Planted/.test(t.title)) && !(await call("GET", `${B}/facilities`, null, bMgr)).j.facilities.some((f) => /Planted/.test(f.name)));
  // and the other way round
  const kTicket = (await call("POST", `${K}/tickets`, { title: "Kilimani only issue", category: "network", roomNumber: "204" }, roles.frontdesk)).j.ticket;
  T("B's staff cannot open Kilimani's ticket or rooms", (await call("GET", `/v1/tickets/${kTicket.id}`, null, bMgr)).s === 404 && [403, 404].includes((await call("GET", `${K}/rooms`, null, bFront)).s));
  T("B's property admin sees only B in their tickets view", (await call("GET", "/v1/admin/tickets?propertyId=prop_kilimani", null, bAdmin)).j.tickets.every((t) => t.propertyId === B_ID));
  T("the super admin still sees both", (await call("GET", "/v1/admin/tickets", null, sup)).j.counts.byProperty.length === 2);

  // ================= the reach is noticed
  r = await call("GET", "/v1/audit-log?action=ticket.access_denied", null, sup);
  T("opening another property's ticket is recorded", r.j.entries.some((e) => e.details.ticketId === bt.id && e.details.otherProperty));

  // ================= the database layer itself (no route checks involved)
  const ROOMS_OF_B = `(await db.all("SELECT id FROM rooms WHERE property_id = ?", ["${B_ID}"])).length`;
  T("system jobs see every property", dbAs("system", `return ${ROOMS_OF_B};`).ok === 6);
  T("a Kilimani request reads no B rows, even asking for them by id", dbAs([A], `return [${ROOMS_OF_B}, (await db.all("SELECT * FROM rooms")).every((r) => r.property_id === "${A}"), await db.get("SELECT * FROM tickets WHERE id = ?", ["${bt.id}"]) || null];`).ok.join() === "0,true,");
  T("...cannot update B rows", untouched(dbAs([A], `return db.run("UPDATE rooms SET status = 'maintenance' WHERE property_id = ?", ["${B_ID}"]);`)));
  T("...cannot delete B rows", untouched(dbAs([A], `return db.run("DELETE FROM room_amenities WHERE room_id = ?", ["room_${B_ID}_101"]);`)));
  T("...cannot insert into B", dbAs([A], `return db.run("INSERT INTO tickets (id, number, property_id, category, title, priority, status, channel, team_id, tier, response_due, resolve_due, created_at, updated_at) VALUES ('tk_x','T-X','${B_ID}','other','x','P4','new','app','team_l1',1,'2030-01-01','2030-01-01','2030-01-01','2030-01-01')");`).err === 404);
  T("...cannot add a device to a B room (child table)", dbAs([A], `return db.run("INSERT INTO room_devices (id, room_id, kind, label, status, updated_at) VALUES ('dev_x','room_${B_ID}_102','tv','x','online','2030-01-01')");`).err === 404);
  T("...cannot move a Kilimani row into B", dbAs([A], `return db.run("UPDATE facilities SET property_id = ? WHERE property_id = ?", ["${B_ID}", "${A}"]);`).err === 404);
  T("before sign-in a request touches nothing", dbAs([], `return [(await db.all("SELECT id FROM rooms")).length, (await db.run("UPDATE rooms SET status = status").then((x) => x.changes, (e) => e.status))];`).ok.join() === (TD.PG ? "0,0" : "0,404"));
  // guest housekeeping requests (migration 021) obey the same walls
  dbAs("system", `return db.run("INSERT INTO guest_requests (id, property_id, room_id, kind, created_at) VALUES ('greq_iso','${B_ID}','room_${B_ID}_101','towels','2030-01-01')");`);
  T("a Kilimani request cannot read B's guest requests", dbAs([A], `return (await db.all("SELECT id FROM guest_requests")).length;`).ok === 0 && dbAs([B_ID], `return (await db.all("SELECT id FROM guest_requests")).length;`).ok === 1);
  T("...nor add one to a B room", dbAs([A], `return db.run("INSERT INTO guest_requests (id, property_id, room_id, kind, created_at) VALUES ('greq_x','${B_ID}','room_${B_ID}_102','water','2030-01-01')");`).err === 404);
  T("...nor mark B's done", untouched(dbAs([A], `return db.run("UPDATE guest_requests SET done_at = '2030-01-01' WHERE id = 'greq_iso'");`)));
  dbAs("system", `return db.run("INSERT INTO maintenance_schedules (id, property_id, title, category, priority, every_days, next_due, created_at) VALUES ('sch_iso','${B_ID}','Pump','other','P3',7,'2030-01-01','2030-01-01')");`);
  T("a Kilimani request cannot read B's routine jobs", dbAs([A], `return (await db.all("SELECT id FROM maintenance_schedules")).length;`).ok === 0);
  T("...nor pause one", untouched(dbAs([A], `return db.run("UPDATE maintenance_schedules SET active = 0 WHERE id = 'sch_iso'");`)));
  // energy (migration 025): equipment, loads, readings and room savers obey the same walls
  dbAs("system", `return db.run("INSERT INTO energy_assets (id, property_id, kind, name, capacity, quantity, status, created_at) VALUES ('ena_iso','${B_ID}','battery','B battery',10,1,'ok','2030-01-01')");`);
  dbAs("system", `return db.run("INSERT INTO energy_loads (id, property_id, name, kind, rated_kw, priority, smart, is_on, shed, updated_at) VALUES ('enl_iso','${B_ID}','B pump','pool_pump',3,'deferrable',1,1,0,'2030-01-01')");`);
  T("a Kilimani request cannot read B's energy equipment or loads", dbAs([A], `return (await db.all("SELECT id FROM energy_assets WHERE property_id = '${B_ID}'")).length + (await db.all("SELECT id FROM energy_loads WHERE property_id = '${B_ID}'")).length;`).ok === 0
    && dbAs([B_ID], `return (await db.all("SELECT id FROM energy_assets")).length;`).ok === 1);
  T("...nor switch B's loads off", untouched(dbAs([A], `return db.run("UPDATE energy_loads SET is_on = 0 WHERE id = 'enl_iso'");`)));
  T("...nor mark B's battery faulty", untouched(dbAs([A], `return db.run("UPDATE energy_assets SET status = 'fault' WHERE id = 'ena_iso'");`)));
  T("...nor write B's readings or settings", dbAs([A], `return db.run("INSERT INTO energy_readings (id, property_id, at, solar_kw, load_kw, battery_kw, soc_pct, grid_kw, gen_kw, grid_up) VALUES ('enr_x','${B_ID}','2030-01-01',0,0,0,50,0,0,1)");`).err === 404
    && dbAs([A], `return db.run("INSERT INTO energy_settings (property_id, updated_at) VALUES ('${B_ID}','2030-01-01')");`).err === 404);
  T("...nor turn on the saver in a B room", dbAs([A], `return db.run("INSERT INTO room_energy (room_id, property_id, saver_on, updated_at) VALUES ('room_${B_ID}_101','${B_ID}',1,'2030-01-01')");`).err === 404);
  // media and vision (migrations 026-028): channels, library, screens, messages, adverts, cameras, events, viewing log
  dbAs("system", `await db.run("INSERT INTO media_items (id, property_id, source, kind, title, file_ref, mime, size_bytes, playable, added_at) VALUES ('med_0000000000aa','${B_ID}','upload','advert','B ad','media/aa/x.mp4','video/mp4',1,1,'2030-01-01')");
    await db.run("INSERT INTO tv_screens (id, property_id, name, place, token_hash, paired_at) VALUES ('scr_iso','${B_ID}','B lobby','lobby','hash_iso','2030-01-01')");
    return db.run("INSERT INTO camera_events (id, property_id, camera_id, kind, severity, at) VALUES ('cev_0000000000aa','${B_ID}','${bCam.id}','motion','info','2030-01-01')");`);
  T("a Kilimani request cannot read B's channels, library, screens, cameras or camera events",
    dbAs([A], `let n = 0; for (const t of ["tv_channels", "media_items", "tv_screens", "tv_messages", "cameras", "camera_events", "media_settings", "vision_settings", "tv_channel_items", "tv_slots", "ad_campaigns", "ad_plays", "camera_views"]) n += (await db.all("SELECT * FROM " + t + " WHERE property_id = '${B_ID}'")).length; return n;`).ok === 0
    && dbAs([B_ID], `return (await db.all("SELECT id FROM cameras")).length + (await db.all("SELECT id FROM tv_channels")).length;`).ok === 2);
  T("...nor rename B's channel or switch B's screen", untouched(dbAs([A], `return db.run("UPDATE tv_channels SET name = 'x' WHERE id = '${bCh.id}'");`)) && untouched(dbAs([A], `return db.run("UPDATE tv_screens SET channel_id = NULL WHERE id = 'scr_iso'");`)));
  T("...nor plant a camera, an event, a screen or a play in B", dbAs([A], `return db.run("INSERT INTO cameras (id, property_id, name, zone, kind, source, status, position, created_at) VALUES ('cam_x','${B_ID}','x','lobby','dome','simulated','online',0,'2030-01-01')");`).err === 404
    && dbAs([A], `return db.run("INSERT INTO camera_events (id, property_id, camera_id, kind, severity, at) VALUES ('cev_x','${B_ID}','${bCam.id}','motion','info','2030-01-01')");`).err === 404
    && dbAs([A], `return db.run("INSERT INTO tv_screens (id, property_id, name, place, token_hash, paired_at) VALUES ('scr_x','${B_ID}','x','lobby','h_x','2030-01-01')");`).err === 404
    && dbAs([A], `return db.run("INSERT INTO ad_plays (id, property_id, campaign_id, screen_id, at) VALUES ('ply_x','${B_ID}','cmp_x','scr_iso','2030-01-01')");`).err === 404);
  T("...nor wipe B's camera evidence or viewing log", dbAs([A], `return db.run("DELETE FROM camera_events WHERE id = 'cev_0000000000aa'");`).err === 404 || dbAs([B_ID], `return (await db.all("SELECT id FROM camera_events WHERE id = 'cev_0000000000aa'")).length;`).ok === 1);
  T("B's own scope works normally", dbAs([B_ID], `return (await db.run("UPDATE rooms SET status = 'vacant' WHERE property_id = ?", ["${B_ID}"])).changes;`).ok === 6);

  console.log(`\n${pass} passed, ${fail} failed`);
  srv.kill("SIGKILL");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { srv.kill("SIGKILL"); } catch {} process.exit(1); });
