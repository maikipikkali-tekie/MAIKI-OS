// The network platform: equipment, ports, VLANs, devices on the network and traffic, read by the on-site collector
// (deploy/network-collector) from real SNMP agents (test/snmp_standin.js) and sent signed to the server; the
// simulated network on a developer's PC; tickets for equipment that stops answering; and no made-up figures where
// the simulator is off (as in production).
// Usage: node --no-warnings test/test_network2.js
const http = require("http");
const crypto = require("crypto");
const { spawn, execFileSync } = require("child_process");
const path = require("path");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const snmp = require("net-snmp");
const { standin } = require("./snmp_standin");
const C = require("../../deploy/network-collector/collector.js");
const A = 4509, B = 4510, SW = 16161, RT = 16162, DEAD = 16163;
const ENV = {
  ...process.env, ...TD.fresh("test_network2"), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_PAYMENT_SIMULATOR: "0",
  MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000", MAIKI_MASTER_KEY: "network2-master-key-0123456789abcd", MAIKI_DEV_KEY_FILE: "/tmp/maiki-network2-key",
  MAIKI_SESSION_SECRET: "network2-session-secret-0123456789abcdef", MAIKI_NET_SWEEP_MS: "800",
};
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const agent = new http.Agent({ keepAlive: false });
const req = (port, method, p, { body, raw, token, headers = {} } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port, path: p, method, agent, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j, text: b }); }); });
  r.on("error", reject); if (raw != null) r.write(raw); else if (body != null) r.write(JSON.stringify(body)); r.end();
});
const call = (method, p, body, token, port = A) => req(port, method, p, { body, token });
const dev = async (u, port = A) => (await req(port, "POST", "/v1/auth/login", { body: { userId: u } })).j.token;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const D = (x) => (x == null ? "" : typeof x === "string" ? x : JSON.stringify(x));
function sql(q, params = []) {
  const out = execFileSync("node", ["--no-warnings", "-e", `const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
    const rows=await require('./lib/tenant').system(async()=>/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]));console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  const line = out.split("\n").find((l) => l.startsWith("@@"));
  return line ? JSON.parse(line.slice(2)) : { error: "no answer: " + out.slice(0, 300) };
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
// signs a report the way the collector does
const signed = (pid, body, password, { ts = Math.floor(Date.now() / 1000), sig = null, port = A } = {}) => {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const s = sig ?? crypto.createHmac("sha256", password).update(`${ts}.${raw}`).digest("hex");
  return req(port, "POST", `/v1/network/collector/${pid}/report`, { raw, headers: { "x-maiki-timestamp": String(ts), "x-maiki-signature": s } });
};

(async () => {
  await start(A);
  const admin = await dev("u_admin"), mgr = await dev("u_manager"), front = await dev("u_frontdesk"), hk = await dev("u_housekeeping");
  let r;

  // ================================================================ 1. who may see what
  r = await call("GET", `${P}/network/overview`, null, front);
  T("front desk sees the network summary", r.s === 200 && r.j.equipment != null, `${r.s}`);
  r = await call("GET", `${P}/network/clients`, null, front);
  T("but not the devices on the network (device names can carry guests' names)", r.s === 403);
  r = await call("GET", `${P}/network/devices`, null, front);
  T("nor the equipment list", r.s === 403);
  r = await call("GET", `${P}/network/overview`, null, hk);
  T("housekeeping sees no network figures", r.s === 403);
  r = await call("GET", `${P}/network/devices`, null, mgr);
  T("a manager sees the equipment", r.s === 200);
  r = await call("GET", "/v1/properties/prop_nowhere/network/overview", null, mgr);
  T("another property's network is not there for a manager", r.s === 404);

  // ================================================================ 2. the simulated network (a developer's PC)
  r = await call("GET", `${P}/network/overview`, null, mgr);
  const ov = r.j;
  T("with no collector here, the network is simulated", ov.collector?.simulated === true && ov.collector?.configured === false);
  T("the simulation has a router, a switch and access points", ov.equipment?.byKind?.router === 1 && ov.equipment?.byKind?.switch === 1 && ov.equipment?.byKind?.ap >= 1, JSON.stringify(ov.equipment));
  T("devices are on the network", ov.activeDevices > 5, `${ov.activeDevices}`);
  T("five VLANs with names", (ov.vlans || []).length === 5 && ov.vlans.find((v) => v.id === 20)?.name === "Guest Wi-Fi");
  r = await call("GET", `${P}/network/devices`, null, mgr);
  const sw = (r.j.devices || []).find((d) => d.kind === "switch");
  T("the switch lists its 24 ports with VLAN and traffic", sw && sw.ports.length === 24 && sw.ports.some((p) => p.vlan === 40 && p.outBps > 0));
  r = await call("GET", `${P}/network/clients?vlan=40`, null, mgr);
  T("cameras on the CCTV VLAN, each on its own switch port with its own traffic",
    r.s === 200 && r.j.clients.length >= 3 && r.j.clients.every((c) => c.vlan === 40 && c.portName && !c.sharedPort && c.downBps != null), JSON.stringify(r.j.clients?.[0] || {}).slice(0, 200));
  r = await call("GET", `${P}/network/traffic?hours=24`, null, mgr);
  T("a day of traffic history to chart", r.s === 200 && r.j.points.length >= 100 && r.j.points.every((p) => p.downBps >= 0), `${r.j.points?.length}`);
  r = await call("GET", `${P}/network/traffic?scope=vlan&key=20&hours=6`, null, mgr);
  T("and per VLAN", r.s === 200 && r.j.points.length > 10);
  r = await call("GET", `${P}/network/traffic?scope=bogus`, null, mgr);
  T("an unknown traffic scope is refused", r.s === 400);
  r = await call("GET", `${P}/network/clients?vlan=5000`, null, mgr);
  T("a VLAN outside 1 to 4094 is refused", r.s === 400);

  // ================================================================ 3. the collector password
  r = await call("POST", `${P}/network/collector`, { action: "password" }, mgr);
  T("a manager cannot set up the collector (admins only)", r.s === 403);
  r = await call("POST", `${P}/network/collector`, { action: "password" }, admin);
  const password = r.j.password;
  T("an admin makes the collector password; it is shown once", r.s === 200 && typeof password === "string" && password.length >= 30 && r.j.collector.configured === true, `${r.s} ${D(r.j).slice(0, 100)}`);
  const stored = (sql("SELECT token_sealed FROM net_collectors WHERE property_id = 'prop_kilimani'").rows || [])[0];
  T("it is stored sealed, never in plain", stored && /^v1\./.test(stored.token_sealed) && !stored.token_sealed.includes(password));
  r = await call("GET", `${P}/network/collector`, null, front);
  T("the collector's state is visible, never its password", r.s === 200 && r.j.collector.configured && r.j.collector.status === "unknown" && !r.text.includes(password));
  const audit = sql("SELECT action FROM audit_log WHERE action LIKE 'network.collector%'").rows || [];
  T("making it is in the audit trail", audit.some((a) => a.action === "network.collector_created"));
  r = await call("GET", `${P}/network/overview`, null, mgr);
  T("with a collector, nothing is simulated any more", r.j.collector.simulated === false);

  // ================================================================ 4. only signed, fresh, new reports
  const tiny = { version: "test", devices: [{ key: "x", name: "X", kind: "switch", address: "10.0.0.9" }] };
  r = await req(A, "POST", "/v1/network/collector/prop_kilimani/report", { body: tiny });
  T("an unsigned report is refused", r.s === 401);
  r = await signed("prop_kilimani", tiny, "not-the-password-at-all-000000");
  T("a report signed with another password is refused", r.s === 401);
  r = await signed("prop_kilimani", tiny, password, { ts: Math.floor(Date.now() / 1000) - 600 });
  T("a report older than 5 minutes is refused", r.s === 401);
  const ts = Math.floor(Date.now() / 1000);
  r = await signed("prop_kilimani", tiny, password, { ts });
  T("a good report is accepted", r.s === 200 && r.j.devices === 1, D(r.j));
  r = await signed("prop_kilimani", tiny, password, { ts });
  T("the same report again is refused (no replays)", r.s === 401);
  const refused = sql("SELECT details FROM audit_log WHERE action = 'network.report_refused'").rows || [];
  T("refused reports are in the audit trail with the reason", refused.length >= 4 && refused.some((x) => /bad signature/.test(D(x.details))) && refused.some((x) => /already received/.test(D(x.details))));
  r = await signed("prop_other", tiny, password);
  T("this property's password does not work for another property", r.s === 401);
  r = await signed("prop_kilimani", { devices: "lots" }, password);
  T("a malformed report is refused with the reason", r.s === 400 && /devices must be a list/.test(r.j.detail || ""), D(r.j));
  r = await signed("prop_kilimani", { devices: [{ key: "a" }, { key: "a" }] }, password);
  T("two devices with the same key are refused", r.s === 400);
  r = await signed("prop_kilimani", { devices: [{ key: "sw-odd", name: "Odd\u0007switch", kind: "toaster" }],
    ports: [{ device: "sw-odd", ifIndex: 1, name: "p1", up: true, vlan: 5000, inBps: 9e15, outBps: -5 }, { device: "nobody", ifIndex: 2, name: "p2" }],
    clients: [{ mac: "not-a-mac" }, { mac: "00:00:00:00:00:00" }, { mac: "AA-BB-CC-DD-EE-FF", ip: "999.1.1.1", vlan: 10, device: "nobody" }] }, password);
  T("odd values are cleaned, not stored as given", r.s === 200 && r.j.ports === 1 && r.j.clients === 1, D(r.j));
  r = await call("GET", `${P}/network/devices`, null, mgr);
  const odd = (r.j.devices || []).find((d) => d.key === "sw-odd");
  T("unknown kinds become 'other', control characters go, impossible traffic and VLANs are dropped",
    odd && odd.kind === "other" && !/\u0007/.test(odd.name) && odd.ports[0].vlan === null && odd.ports[0].inBps === null && odd.ports[0].outBps === null, D(odd).slice(0, 200));
  r = await call("GET", `${P}/network/clients?q=aa:bb:cc:dd:ee:ff`, null, mgr);
  T("a device's address is stored in one form; a made-up IP is dropped", r.j.clients?.length === 1 && r.j.clients[0].ip === "" && r.j.clients[0].deviceId === null);

  // ================================================================ 5. the real collector, reading real SNMP agents
  // a switch (SNMP v2c): port 1 uplink to the router (LLDP), 2 a camera, 3 an access point with two phones, 4 down
  const swDev = await standin(SW, { name: "floor1-sw", descr: "Stand-in 8-port switch", community: "hotel-ro",
    ifs: [{ index: 1, name: "GE0/0/1", alias: "to router" }, { index: 2, name: "GE0/0/2", alias: "gate camera" }, { index: 3, name: "GE0/0/3", alias: "AP floor 1" }, { index: 4, name: "GE0/0/4", up: false },
      { index: 50, name: "Vlanif20", type: 136 }],
    bridge: [1, 2, 3, 4].map((i) => ({ bp: i, ifIndex: i })), pvid: [{ bp: 1, vlan: 1 }, { bp: 2, vlan: 40 }, { bp: 3, vlan: 20 }, { bp: 4, vlan: 10 }],
    vlans: [{ id: 10, name: "Staff" }, { id: 20, name: "Guests" }, { id: 40, name: "CCTV" }],
    fdb: [{ fdb: 40, mac: "a4:14:37:00:00:01", bp: 2 }, { fdb: 20, mac: "02:11:22:33:44:01", bp: 3 }, { fdb: 20, mac: "02:11:22:33:44:02", bp: 3 }, { fdb: 1, mac: "4c:5e:0c:00:00:fe", bp: 1 }],
    lldpLoc: [{ num: 1, desc: "GE0/0/1" }], lldp: [{ local: 1, name: "core-router" }] });
  // the router (SNMP v3, authPriv): WAN port and LAN port; its ARP table gives the IPs
  const v3 = { name: "maiki", authKey: "router-auth-key-123", privKey: "router-priv-key-456" };
  const rtDev = await standin(RT, { name: "core-router", descr: "Stand-in router", user: v3,
    ifs: [{ index: 1, name: "ether1", alias: "WAN Safaricom" }, { index: 2, name: "ether2", alias: "LAN" }],
    arp: [{ ifIndex: 2, ip: "10.40.0.11", mac: "a4:14:37:00:00:01" }, { ifIndex: 2, ip: "10.20.0.31", mac: "02:11:22:33:44:01" }, { ifIndex: 2, ip: "10.20.0.32", mac: "02:11:22:33:44:02" }] });
  const cfg = {
    maikiUrl: `http://127.0.0.1:${A}`, property: "prop_kilimani", reverseDns: false, names: { "10.40.0.11": "gate-camera" },
    devices: [
      { key: "floor1-sw", name: "Floor 1 switch", kind: "switch", address: "127.0.0.1", snmp: { version: "2c", community: "hotel-ro", port: SW, timeoutMs: 1500 } },
      { key: "core-router", name: "Core router", kind: "router", address: "127.0.0.1", snmp: { version: "3", user: "maiki", authKey: v3.authKey, privKey: v3.privKey, port: RT, timeoutMs: 1500 } },
      { key: "ap-roof", name: "Roof access point", kind: "ap", address: "127.0.0.1", snmp: { version: "2c", community: "x", port: DEAD, timeoutMs: 400 } },
    ],
    links: [{ linkId: "isp_safaricom", target: `127.0.0.1:${A}`, device: "core-router", port: "ether1" }],
  };
  const prev = new Map();
  const first = await C.round(cfg, snmp, prev, null);
  T("the collector reads the switch over SNMP v2c", first.devices.find((d) => d.key === "floor1-sw")?.up === true && first.ports.filter((p) => p.device === "floor1-sw").length === 4,
    D(first.devices).slice(0, 200));
  T("and the router over SNMP v3 with a password and encryption", first.devices.find((d) => d.key === "core-router")?.up === true);
  T("equipment that does not answer is reported as down, with the reason", first.devices.find((d) => d.key === "ap-roof")?.up === false && /timed? ?out|request/i.test(first.devices.find((d) => d.key === "ap-roof").error),
    first.devices.find((d) => d.key === "ap-roof")?.error);
  T("the switch's own VLAN interfaces are not listed as ports", !first.ports.some((p) => p.name === "Vlanif20"));
  T("the first round has no traffic rates yet (they need two readings)", first.ports.every((p) => p.inBps === null));
  // a minute's worth of traffic, squeezed into about a second: camera 2.5 MB up, 0.1 MB down; AP 6 MB down; WAN 8 MB down
  swDev.addOctets(2, 2500000, 100000); swDev.addOctets(3, 1000000, 6000000); rtDev.addOctets(1, 8000000, 1500000);
  const t0 = Date.now(); await sleep(1000);
  const second = await C.round(cfg, snmp, prev, null);
  const secs = (Date.now() - t0) / 1000;
  const cam = second.ports.find((p) => p.device === "floor1-sw" && p.ifIndex === 2);
  T("traffic per second is worked out from the 64-bit counters", cam && cam.inBps > 0 && Math.abs(cam.inBps - (2500000 * 8) / secs) / ((2500000 * 8) / secs) < 0.25, `${cam?.inBps} vs ~${Math.round((2500000 * 8) / secs)}`);
  T("the uplink is found through LLDP", second.ports.find((p) => p.device === "floor1-sw" && p.ifIndex === 1)?.uplink === true && second.ports.find((p) => p.ifIndex === 1 && p.device === "floor1-sw").neighbor === "core-router");
  const camClient = second.clients.find((c) => c.mac === "a4:14:37:00:00:01");
  T("each device gets its IP from the router, its VLAN and its port from the switch", camClient && camClient.ip === "10.40.0.11" && camClient.vlan === 40 && camClient.device === "floor1-sw" && camClient.ifIndex === 2 && camClient.hostname === "gate-camera",
    D(camClient));
  T("a device only seen on an uplink gets no port (it is not plugged in there)", second.clients.find((c) => c.mac === "4c:5e:0c:00:00:fe")?.device === null);
  const link = second.links[0];
  T("the internet link is timed for real", link && link.linkId === "isp_safaricom" && link.latencyMs != null && link.latencyMs < 1000 && link.lossPct === 0, D(link));
  T("and its traffic comes from the router's WAN port", link && link.downMbps > 0 && Math.abs(link.downMbps - (8000000 * 8) / secs / 1e6) / ((8000000 * 8) / secs / 1e6) < 0.25, `${link?.downMbps}`);
  r = await C.send(cfg, password, second).then((b) => ({ ok: true, b }), (e) => ({ ok: false, e: e.message }));
  T("the collector's report is accepted by the server", r.ok, r.e || "");

  r = await call("GET", `${P}/network/overview`, null, mgr);
  T("the summary shows the real equipment: two answering, one not", r.j.equipment.up >= 2 && r.j.down.some((d) => d.name === "Roof access point") && r.j.collector.status === "online", D(r.j.equipment));
  r = await call("GET", `${P}/network/devices`, null, mgr);
  const swRow = (r.j.devices || []).find((d) => d.key === "floor1-sw");
  T("the switch's ports, VLANs and rates are on the equipment page", swRow && swRow.portsTotal === 4 && swRow.portsUp === 3 && swRow.ports.find((p) => p.ifIndex === 2).vlan === 40 && swRow.ports.find((p) => p.ifIndex === 2).inBps > 0);
  T("its description and uptime too", swRow && swRow.description === "Stand-in 8-port switch" && swRow.uptimeS === 3600);
  r = await call("GET", `${P}/network/clients?q=gate`, null, mgr);
  const c1 = (r.j.clients || [])[0];
  T("the camera is listed with its name, IP, VLAN and port", c1 && c1.ip === "10.40.0.11" && c1.vlan === 40 && c1.deviceName === "Floor 1 switch" && c1.portName === "GE0/0/2", D(c1));
  T("on a port of its own, the device's traffic is the port's (its download is what the port sent it)", c1 && c1.downBps === cam.outBps && c1.upBps === cam.inBps && !c1.sharedPort);
  r = await call("GET", `${P}/network/clients?vlan=20`, null, mgr);
  const phones = (r.j.clients || []).filter((c) => c.mac.startsWith("02:11:22"));
  T("two phones behind one access point share its port: no made-up per-phone traffic", phones.length === 2 && phones.every((c) => c.sharedPort && c.downBps === null && c.portName === "GE0/0/3"));
  T("phones' private (randomised) addresses are marked as such", phones.every((c) => c.randomised) && !c1.randomised);
  r = await call("GET", `${P}/network/vlans`, null, mgr);
  const g = (r.j.vlans || []).find((v) => v.id === 20), cctv = (r.j.vlans || []).find((v) => v.id === 40);
  T("VLANs carry the names the switch gave them, with device counts", g?.name === "Guests" && g.clients === 2 && cctv?.name === "CCTV" && cctv.clients === 1, D(r.j.vlans).slice(0, 300));
  T("a VLAN's traffic is its device ports' traffic (not the uplink, which would count it twice)", cctv && cctv.downBps === cam.outBps && cctv.upBps === cam.inBps);
  r = await call("GET", `${P}/network/links`, null, front);
  const saf = (r.j.links || []).find((l) => l.id === "isp_safaricom");
  T("the internet link shows the collector's real reading", saf?.latestReading && saf.latestReading.status === "healthy" && Number(saf.latestReading.throughputDownMbps) === link.downMbps, D(saf?.latestReading));
  const star = (r.j.links || []).find((l) => l.id === "isp_starlink");
  T("a link the collector does not measure has no reading (nothing is made up)", star && star.latestReading === null, D(star?.latestReading));
  r = await call("GET", `${P}/network/traffic?scope=link&key=isp_safaricom&hours=1`, null, front);
  T("link traffic goes into the history", r.s === 200 && r.j.points.length >= 1);
  r = await call("GET", `${P}/network/traffic?scope=vlan&key=40&hours=1`, null, mgr);
  T("and VLAN traffic", r.j.points.length >= 1 && r.j.points.at(-1).downBps === cam.outBps);

  // wrong v3 password: that device reads as not answering (and the report still goes)
  const badCfg = { ...cfg, devices: [{ ...cfg.devices[1], snmp: { ...cfg.devices[1].snmp, authKey: "wrong-auth-key-000" } }], links: [] };
  const bad = await C.round(badCfg, snmp, new Map(), null);
  T("a wrong SNMP v3 password reads as not answering, with the reason", bad.devices[0].up === false && bad.devices[0].error.length > 0, bad.devices[0].error);

  // ================================================================ 6. tickets
  sql("UPDATE net_devices SET down_since = ? WHERE property_id = 'prop_kilimani' AND dkey = 'ap-roof'", [new Date(Date.now() - 10 * 60000).toISOString()]);
  await sleep(2500);
  let ap = (sql("SELECT ticket_id FROM net_devices WHERE dkey = 'ap-roof'").rows || [])[0];
  const tk = ap?.ticket_id ? (sql("SELECT title, category, channel, priority FROM tickets WHERE id = ?", [ap.ticket_id]).rows || [])[0] : null;
  T("equipment silent for 5 minutes raises a network ticket", tk && tk.category === "network" && tk.channel === "monitoring" && /Roof access point not answering/.test(tk.title), D(tk));
  // it answers again: the ticket link is cleared (the ticket itself stays for staff to close)
  swDev.addOctets(2, 1000, 1000);
  const back = await C.round({ ...cfg, devices: [cfg.devices[0], cfg.devices[1]] }, snmp, prev, null);
  back.devices.push({ key: "ap-roof", name: "Roof access point", kind: "ap", address: "127.0.0.1", up: true });
  await C.send(cfg, password, back);
  ap = (sql("SELECT status, ticket_id, down_since FROM net_devices WHERE dkey = 'ap-roof'").rows || [])[0];
  T("when it answers again it is up, and a later outage gets a new ticket", ap && ap.status === "up" && ap.ticket_id === null && ap.down_since === null, D(ap));
  // the box goes quiet
  sql("UPDATE net_collectors SET reported_at = ? WHERE property_id = 'prop_kilimani'", [new Date(Date.now() - 20 * 60000).toISOString()]);
  await sleep(2500);
  const col = (sql("SELECT status, ticket_id FROM net_collectors WHERE property_id = 'prop_kilimani'").rows || [])[0];
  T("a collector quiet for 15 minutes raises a ticket and shows as offline", col && col.ticket_id && col.status === "offline", D(col));
  r = await call("GET", `${P}/network/overview`, null, mgr);
  T("the summary says the collector is offline", r.j.collector.status === "offline");

  // ================================================================ 7. removing the collector
  r = await call("POST", `${P}/network/collector`, { action: "remove" }, admin);
  T("an admin can remove the collector", r.s === 200 && r.j.collector.configured === false);
  r = await signed("prop_kilimani", tiny, password);
  T("after that its reports are refused", r.s === 401);
  await stop(A);

  // ================================================================ 8. simulator off (as in production): nothing made up
  await start(B, { MAIKI_NET_SIMULATOR: "0", MAIKI_FAILOVER_SWEEP_MS: "400" });
  const mgrB = await dev("u_manager", B), frontB = await dev("u_frontdesk", B);
  sql("DELETE FROM isp_readings");
  r = await call("GET", `${P}/network/overview`, null, mgrB, B);
  T("without a collector and without the simulator, the summary says so", r.s === 200 && r.j.collector.configured === false && r.j.collector.simulated === false && r.j.collector.status === "unknown");
  r = await call("GET", `${P}/network/links`, null, frontB, B);
  T("internet links show no reading instead of made-up ones", r.s === 200 && r.j.links.length === 3 && r.j.links.every((l) => l.latestReading === null), D(r.j.links.map((l) => l.latestReading)));
  r = await call("GET", `${P}/network/links/isp_safaricom/readings?limit=12`, null, frontB, B);
  T("and their history stays empty", r.s === 200 && r.j.readings.length === 0);
  await sleep(1500);
  const made = (sql("SELECT COUNT(*) AS n FROM isp_readings").rows || [])[0];
  T("the automatic failover check makes no readings up either", Number(made?.n) === 0, D(made));
  await stop(B);
  await swDev.close(); await rtDev.close();

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
