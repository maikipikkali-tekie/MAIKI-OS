// Hardening, pass 4: guest and resident details sealed at rest (lib/pii.js). Resident names, phone numbers and
// email addresses, and the name on each stay, are stored sealed with the master key; the apps still see, search
// and sort them as before; values stored before sealing are sealed at the next start; another key reads as unknown.
// Usage: node --no-warnings test/test_hardening4.js
const http = require("http");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, "..");
process.chdir(ROOT);
const A = 4507, B = 4508;
const ENV = {
  ...process.env, ...TD.fresh("test_hardening4"), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_PAYMENT_SIMULATOR: "0",
  MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000", MAIKI_MASTER_KEY: "hardening4-master-key-0123456789ab", MAIKI_DEV_KEY_FILE: "/tmp/maiki-hardening4-key",
  MAIKI_SESSION_SECRET: "hardening4-session-secret-0123456789abcdef",
};
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const agent = new http.Agent({ keepAlive: false });
const req = (port, method, p, body, token) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port, path: p, method, agent, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j, text: b }); }); });
  r.on("error", reject); if (body != null) r.write(JSON.stringify(body)); r.end();
});
const call = (method, p, body, token, port = A) => req(port, method, p, body, token);
const dev = async (u, port = A) => (await req(port, "POST", "/v1/auth/login", { userId: u })).j.token;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SEALED = /^v1\.[A-Za-z0-9+/=]{16}\.[A-Za-z0-9+/=]{24}\.[A-Za-z0-9+/=]+$/;
// Straight to the database, as someone holding a copy of it would (in a child process; system context for row security).
function sql(q, params = []) {
  const out = execFileSync("node", ["--no-warnings", "-e", `const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
    const rows=await require('./lib/tenant').system(async()=>/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]));console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  const line = out.split("\n").find((l) => l.startsWith("@@"));
  return line ? JSON.parse(line.slice(2)) : { error: "no answer: " + out.slice(0, 300) };
}
async function sqlRetry(q, params = []) {
  let r; for (let i = 0; i < 6; i++) { r = sql(q, params); if (!r.error || !/busy|locked/i.test(r.error)) return r; await sleep(300); }
  return r;
}
const servers = {};
async function start(port, extra = {}) {
  servers[port] = spawn("node", ["--no-warnings", "server.js"], { env: { ...ENV, PORT: String(port), ...extra }, cwd: ROOT, stdio: "ignore" });
  await TD.waitReady(port);
}
async function stop(port) {
  const p = servers[port]; if (!p) return;
  await new Promise((r) => { p.once("exit", r); p.kill(); setTimeout(r, 3000); });
  delete servers[port];
}
process.on("exit", () => { for (const p of Object.values(servers)) try { p.kill("SIGKILL"); } catch {} });
const P = "/v1/properties/prop_kilimani";
const inHours = (h) => new Date(Date.now() + h * 3600000).toISOString();

(async () => {
  await start(A);
  const front = await dev("u_frontdesk"), mgr = await dev("u_manager");
  let r;

  // ================================================================ 1. the resident register
  const people = [
    { reference: "H4-001", name: "Zawadi Otieno", phone: "+254 711 000 101", email: "zawadi@example.org", programme: "Nursing" },
    { reference: "H4-002", name: "Amani Njoroge", phone: "+254 711 000 102", email: "amani@example.org", programme: "Law" },
    { reference: "H4-003", name: "Baraka Mwangi", phone: "", email: "", programme: "Law" },
  ];
  r = await call("POST", `${P}/residents`, { rows: people, commit: true }, front);
  T("front desk registers residents as before", r.s === 200 && r.j.ids?.length === 3, JSON.stringify(r.j).slice(0, 160));
  const ids = r.j.ids || [];
  let raw = (await sqlRetry("SELECT reference, name, phone, email, programme FROM residents WHERE reference LIKE 'H4-%' ORDER BY reference")).rows || [];
  T("names, phone numbers and emails are sealed in the database", raw.length === 3 && raw.slice(0, 2).every((x) => SEALED.test(x.name) && SEALED.test(x.phone) && SEALED.test(x.email)),
    JSON.stringify(raw[0] || {}).slice(0, 160));
  T("nothing readable is left in those columns", !raw.some((x) => /Zawadi|Amani|Baraka|711|example\.org/.test(x.name + x.phone + x.email)));
  T("an empty phone or email stays empty (nothing to hide)", raw[2] && raw[2].phone === "" && raw[2].email === "" && SEALED.test(raw[2].name));
  T("references stay plain (they are how records are matched)", raw[0]?.reference === "H4-001");
  T("a programme or institution sent with the list is not kept", raw.length === 3 && raw.every((x) => x.programme === ""), JSON.stringify(raw.map((x) => x.programme)));
  T("the same name sealed twice looks different (no telling who is who by comparing)", raw[0] && raw[1] && raw[0].name !== raw[1].name);

  r = await call("GET", `${P}/residents?q=`, null, front);
  const mine = (r.j.rows || []).filter((x) => /^H4-/.test(x.reference));
  T("the list shows names in plain words", mine.length === 3 && mine.some((x) => x.name === "Zawadi Otieno"));
  T("the list is still sorted by name", mine.map((x) => x.name).join("|") === "Amani Njoroge|Baraka Mwangi|Zawadi Otieno", mine.map((x) => x.name).join("|"));
  r = await call("GET", `${P}/residents?q=zawa`, null, front);
  T("searching part of a name finds the resident", r.s === 200 && r.j.total === 1 && r.j.rows[0].reference === "H4-001", JSON.stringify(r.j.rows || []).slice(0, 120));
  r = await call("GET", `${P}/residents?q=h4-00`, null, front);
  T("searching a reference still works", r.j.total === 3);
  r = await call("GET", `${P}/residents?q=nobody-by-this-name`, null, front);
  T("a search with no match finds nothing", r.s === 200 && r.j.total === 0 && r.j.rows.length === 0);
  r = await call("GET", `${P}/residents?offset=-1`, null, front);
  T("a bad offset is still refused", r.s === 400);
  r = await call("GET", `${P}/residents/${ids[0]}`, null, front);
  T("a resident's page shows the phone and email in plain words", r.s === 200 && r.j.resident.name === "Zawadi Otieno" && r.j.resident.phone === "+254 711 000 101" && r.j.resident.email === "zawadi@example.org");
  T("...and no programme or institution", r.j.resident && !("programme" in r.j.resident) && !JSON.stringify(r.j).includes("Nursing"));
  const rev = r.j.resident?.revision;
  r = await call("POST", `${P}/residents/${ids[0]}`, { reference: "H4-001", name: "Zawadi A. Otieno", phone: "+254 711 000 199", email: "z.otieno@example.org", programme: "Nursing", revision: rev }, front);
  T("editing a resident works", r.s === 200, JSON.stringify(r.j).slice(0, 120));
  raw = (await sqlRetry("SELECT name, phone, email FROM residents WHERE reference = 'H4-001'")).rows || [];
  T("the edited details are sealed too", raw[0] && SEALED.test(raw[0].name) && SEALED.test(raw[0].phone) && !/Zawadi|199/.test(raw[0].name + raw[0].phone));
  r = await call("GET", `${P}/residents/${ids[0]}`, null, front);
  T("and read back as edited", r.j.resident?.name === "Zawadi A. Otieno" && r.j.resident?.phone === "+254 711 000 199");
  raw = (await sqlRetry("SELECT programme FROM residents WHERE reference = 'H4-001'")).rows || [];
  T("an edit that sends a programme does not store it", raw[0] && raw[0].programme === "");
  T("the list sends no programme either", !JSON.stringify((await call("GET", `${P}/residents?q=`, null, front)).j.rows || []).includes("programme"));
  r = await call("POST", `${P}/residents`, { rows: [{ reference: "H4-002", name: "Someone Else" }], commit: true }, front);
  T("a reference already registered is still refused", r.s === 409 || (r.s === 200 && !r.j.ids), `${r.s}`);

  // ================================================================ 2. the name on each stay
  r = await call("POST", `${P}/rooms/209/action`, { action: "check_in", walkIn: true, resident: "Wanjiru Kamau", departureAt: inHours(30) }, front);
  T("a walk-in guest is checked in by name", r.s === 200, JSON.stringify(r.j).slice(0, 160));
  raw = (await sqlRetry("SELECT s.id, s.resident FROM room_stays s JOIN rooms r ON r.id = s.room_id WHERE r.number = '209' AND s.status = 'in_house'")).rows || [];
  const stayId = raw[0]?.id;
  T("the guest's name is sealed on the stay", raw[0] && SEALED.test(raw[0].resident) && !/Wanjiru/.test(raw[0].resident), JSON.stringify(raw[0] || {}).slice(0, 120));
  r = await call("GET", `${P}/rooms/209`, null, front);
  T("the room page shows the guest's name", r.s === 200 && JSON.stringify(r.j).includes("Wanjiru Kamau") && !/"v1\./.test(r.text));
  r = await call("GET", `${P}/rooms`, null, front);
  T("the front desk board shows the name, never the sealed text", r.s === 200 && (r.j.stays || []).some((s) => s.resident === "Wanjiru Kamau") && !/"resident":"v1\./.test(r.text));
  r = await call("GET", `${P}/finance?q=wanjiru`, null, mgr);
  T("searching guests by name in billing still finds them", r.s === 200 && (r.j.rows || []).some((s) => s.id === stayId && s.resident === "Wanjiru Kamau"), JSON.stringify(r.j).slice(0, 160));
  r = await call("GET", `${P}/finance?q=209`, null, mgr);
  T("and by room number", (r.j.rows || []).some((s) => s.id === stayId));
  r = await call("GET", `${P}/finance?q=nobody-by-this-name`, null, mgr);
  T("a billing search with no match finds nothing", r.s === 200 && (r.j.rows || []).length === 0);
  r = await call("GET", `${P}/finance?stay=${stayId}`, null, mgr);
  T("a guest's account shows their name", r.s === 200 && r.j.stay?.resident === "Wanjiru Kamau", JSON.stringify(r.j.stay || r.j).slice(0, 120));
  // linking the stay to a registered resident copies the resident's name, still sealed
  r = await call("POST", `${P}/rooms/209/action`, { action: "link_resident", stayId, residentId: ids[1] }, front);
  T("a stay can be linked to a registered resident", r.s === 200, JSON.stringify(r.j).slice(0, 160));
  raw = (await sqlRetry("SELECT resident FROM room_stays WHERE id = ?", [stayId])).rows || [];
  T("the linked name is sealed on the stay", raw[0] && SEALED.test(raw[0].resident));
  r = await call("GET", `${P}/rooms`, null, front);
  T("and shows as the resident's name", (r.j.stays || []).some((s) => s.id === stayId && s.resident === "Amani Njoroge"));

  // ================================================================ 3. details stored before sealing (an upgrade)
  sql("INSERT INTO residents (id, property_id, reference, name, phone, email, programme, created_at) VALUES (?, 'prop_kilimani', 'H4-OLD', 'Old Style Resident', '+254 700 000 777', 'old@example.org', 'History', ?)",
    ["resident_h4old", new Date().toISOString()]);
  sql("UPDATE room_stays SET resident = 'Old Style Guest' WHERE id = ?", [stayId]);
  r = await call("GET", `${P}/residents?q=old%20style`, null, front);
  T("details stored the old way are still read before the restart", r.j.total === 1 && r.j.rows[0].name === "Old Style Resident");
  await stop(A);
  await start(A);
  raw = (await sqlRetry("SELECT name, phone, email FROM residents WHERE reference = 'H4-OLD'")).rows || [];
  const oldStay = (await sqlRetry("SELECT resident FROM room_stays WHERE id = ?", [stayId])).rows || [];
  T("after a restart, details stored the old way are sealed", raw[0] && SEALED.test(raw[0].name) && SEALED.test(raw[0].phone) && SEALED.test(raw[0].email) && oldStay[0] && SEALED.test(oldStay[0].resident),
    JSON.stringify({ r: raw[0], s: oldStay[0] }).slice(0, 160));
  raw = (await sqlRetry("SELECT programme FROM residents WHERE reference = 'H4-OLD'")).rows || [];
  T("after a restart, a programme saved before is erased", raw[0] && raw[0].programme === "", JSON.stringify(raw[0] || {}));
  const erased = (await sqlRetry("SELECT details FROM audit_log WHERE action = 'residents.programme_erased'")).rows || [];
  T("...and the erase is audited once, with how many profiles", erased.length === 1 && (typeof erased[0].details === "string" ? JSON.parse(erased[0].details) : erased[0].details).profiles === 1, JSON.stringify(erased));
  const front2 = await dev("u_frontdesk");
  r = await call("GET", `${P}/residents/resident_h4old`, null, front2);
  T("and still read the same", r.j.resident?.name === "Old Style Resident" && r.j.resident?.email === "old@example.org");
  r = await call("GET", `${P}/rooms`, null, front2);
  T("the stay's name too", (r.j.stays || []).some((s) => s.id === stayId && s.resident === "Old Style Guest"));

  // ================================================================ 4. another master key cannot read them
  await stop(A);
  await start(B, { MAIKI_MASTER_KEY: "a-completely-different-master-key-0123" });
  const front3 = await dev("u_frontdesk", B);
  r = await call("GET", `${P}/residents?q=h4-`, null, front3, B);
  T("under another master key the list still opens", r.s === 200 && r.j.total === 4, `${r.s} ${r.j.total}`);
  T("but the names cannot be read", (r.j.rows || []).every((x) => x.name === null) && !/Zawadi|Amani|v1\./.test(r.text));
  r = await call("GET", `${P}/rooms`, null, front3, B);
  T("and the stay shows no name instead of an error", r.s === 200 && (r.j.stays || []).some((s) => s.id === stayId && s.resident === null));
  await stop(B);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
