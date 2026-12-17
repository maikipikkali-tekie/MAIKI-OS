// Constraint, API-flow and persistence tests. Usage: node --no-warnings test_db.js
const http = require("http");
const { spawn, execSync } = require("child_process");
const path = require("path");
const fs = require("fs");
// Run on a throwaway database and port so this suite can never touch real data.
const TD = require("../lib/testdb");
const ROOT = require("path").join(__dirname, ".."); // tests run with the server folder as the working directory
process.chdir(ROOT);
Object.assign(process.env, TD.fresh("test_db"), { MAIKI_DEV_LOGIN: "1" });
process.env.PORT = "4300";
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { cond ? pass++ : fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name} ${extra}`); };
const req = (method, path, body, token) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({ host: "localhost", port: 4300, path, method,
    headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    res => { let b = ""; res.on("data", c => b += c); res.on("end", () => { try { resolve({ s: res.statusCode, j: JSON.parse(b || "{}") }); } catch { resolve({ s: res.statusCode, j: {} }); } }); });
  r.on("error", reject); if (data) r.write(data); r.end();
});
const start = () => { const p = spawn("node", ["--no-warnings", "server.js"], { stdio: "ignore", env: process.env }); return p; };
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  let srv = start(); process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} }); await TD.waitReady(4300);
  const users = execSync(`node --no-warnings -e "const db=require('./db/connection');db.all('select id,role from users').then(r=>console.log(JSON.stringify(r)))"`).toString();
  const U = JSON.parse(users.trim().split("\n").filter(l => l.startsWith("[{")).pop()); console.log("users:", users.trim());
  const idOf = role => (U.find(u => u.role === role) || {}).id;
  const login = async role => (await req("POST", "/v1/auth/login", { userId: idOf(role) })).j.token;
  { const r = await req("GET", "/v1/auth/dev-users"); ok("demo mode lists staff for one-click sign-in (no guests)", r.s === 200 && r.j.users.length >= 7 && !r.j.users.some((u) => u.role === "guest")); }
  const mgr = await login("manager"), tech = await login("technician"), front = await login("frontdesk"), guest = idOf("guest") && await login("guest");

  // --- API flow
  let r = await req("GET", "/v1/properties/prop_kilimani/rooms", null, front);
  ok("front desk lists 40 rooms", r.s === 200 && r.j.rooms.length === 40, `(got ${r.j.rooms && r.j.rooms.length})`);
  r = await req("GET", "/v1/properties/prop_kilimani/rooms");
  ok("unauthenticated rooms -> 401", r.s === 401);
  if (guest) { r = await req("GET", "/v1/properties/prop_kilimani/rooms", null, guest); ok("guest cannot list rooms -> 403", r.s === 403); }
  r = await req("POST", "/v1/properties/prop_kilimani/maintenance", { roomNumber: "104", title: "Leaking tap", priority: "high" }, front);
  ok("front desk creates maintenance", r.s === 201, JSON.stringify(r.j).slice(0, 80));
  const mid = r.j.request && r.j.request.id;
  r = await req("POST", "/v1/properties/prop_kilimani/maintenance", { roomNumber: "999", title: "x" }, front);
  ok("unknown room -> 400", r.s === 400);
  r = await req("POST", "/v1/properties/prop_kilimani/maintenance", { roomNumber: "104", title: "x", priority: "apocalyptic" }, front);
  ok("bad priority -> 400 (validated before DB CHECK)", r.s === 400, `(status ${r.s})`);
  r = await req("POST", `/v1/maintenance/${mid}/assign`, { technicianId: idOf("technician") }, front);
  ok("front desk cannot assign -> 403", r.s === 403);
  r = await req("POST", `/v1/maintenance/${mid}/assign`, { technicianId: idOf("technician") }, mgr);
  ok("manager assigns technician", r.s === 200 && r.j.request.status === "assigned");
  r = await req("POST", `/v1/maintenance/${mid}/resolve`, null, tech);
  ok("technician resolves", r.s === 200 && r.j.request.status === "resolved");
  r = await req("GET", "/v1/properties/prop_kilimani/rooms", null, mgr);
  const r104 = r.j.rooms.find(x => x.number === "104");
  ok("room 104 released to cleaning after resolve", r104 && r104.status === "cleaning", `(status ${r104 && r104.status})`);

  // --- persistence: kill -9, restart, data intact, no re-seed, no re-migrate
  srv.kill("SIGKILL"); await wait(500);
  srv = start(); await TD.waitReady(4300);
  const mg2 = await login("manager");
  r = await req("GET", "/v1/properties/prop_kilimani/maintenance", null, mg2);
  ok("maintenance request survives kill -9", r.s === 200 && r.j.requests.some(x => x.id === mid && x.status === "resolved"));
  r = await req("GET", "/v1/properties/prop_kilimani/rooms", null, mg2);
  ok("still exactly 40 rooms after restart (idempotent seed)", r.j.rooms.length === 40);
  srv.kill("SIGKILL"); await wait(300);

  // --- raw constraint tests (server stopped)
  const raw = `
const db=require('./db/connection');
const t=async(n,sql,p)=>{try{await db.run(sql,p);console.log('ACCEPTED '+n)}catch(e){console.log('REJECTED '+n)}};
(async()=>{
 await t('duplicate room number','INSERT INTO rooms (id,property_id,number,floor,status) VALUES (?,?,?,?,?)',['dup1','prop_kilimani','101',1,'vacant']);
 await t('bad room status','INSERT INTO rooms (id,property_id,number,floor,status) VALUES (?,?,?,?,?)',['bad1','prop_kilimani','901',9,'haunted']);
 await t('room with unknown property (FK)','INSERT INTO rooms (id,property_id,number,floor,status) VALUES (?,?,?,?,?)',['fk1','prop_nope','902',9,'vacant']);
 await t('maintenance with unknown room (FK)',"INSERT INTO maintenance_requests (id,property_id,room_id,title,priority,created_by) VALUES (?,?,?,?,?,?)",['m_fk','prop_kilimani','room_nope','t','low','${idOf("manager")}']);
 process.exit(0)})()`;
  const out = execSync(`node --no-warnings -e "${raw.replace(/"/g, '\\"').replace(/\n/g, " ")}"`).toString();
  console.log(out.trim());
  for (const n of ["duplicate room number", "bad room status", "room with unknown property (FK)", "maintenance with unknown room (FK)"])
    ok(`constraint: ${n} rejected`, out.includes("REJECTED " + n));

  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_db");
  process.exit(fail ? 1 : 0);
})();
