// MikroTik, equipment health and the live map. Stand-in SNMP agents (test/snmp_standin.js) that answer the way RouterOS
// does: its neighbour table (MNDP/LLDP/CDP in one), Wi-Fi clients of a local radio and of CAPsMAN with signal and byte
// counters, temperature gauges (and the older single temperature), plus HOST-RESOURCES-MIB CPU and memory on any brand.
// Then migration day (finding MikroTiks by their announcements, the RouterOS commands, saving the device), and the server:
// health and Wi-Fi stored, glitches dropped, per-port and health history, and the map joining equipment up.
// Usage: node --no-warnings test/test_network4.js
const http = require("http");
const fs = require("fs");
const os = require("os");
const dgram = require("dgram");
const { spawn, spawnSync } = require("child_process");
const path = require("path");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const snmp = require("net-snmp");
const { standin } = require("./snmp_standin");
const COLLECTOR = path.join(ROOT, "..", "deploy", "network-collector", "collector.js");
const C = require(COLLECTOR);
const A = 4512, MT = 16181, CAP = 16182, GEN = 16183;
const ENV = {
  ...process.env, ...TD.fresh("test_network4"), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_PAYMENT_SIMULATOR: "0",
  MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000", MAIKI_MASTER_KEY: "network4-master-key-0123456789abcd", MAIKI_DEV_KEY_FILE: "/tmp/maiki-network4-key",
  MAIKI_SESSION_SECRET: "network4-session-secret-0123456789abcdef", MAIKI_NET_SWEEP_MS: "3600000",
};
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const agent = new http.Agent({ keepAlive: false });
const req = (port, method, p, { body, token } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port, path: p, method, agent, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j, text: b }); }); });
  r.on("error", reject); if (body != null) r.write(JSON.stringify(body)); r.end();
});
const call = (method, p, body, token) => req(A, method, p, { body, token });
const dev = async (u) => (await req(A, "POST", "/v1/auth/login", { body: { userId: u } })).j.token;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const D = (x) => (x == null ? "" : typeof x === "string" ? x : JSON.stringify(x));
let server = null;
process.on("exit", () => { try { server && server.kill("SIGKILL"); } catch {} });
const P = "/v1/properties/prop_kilimani";
const portOf = (rep, key, ifi) => rep.ports.find((p) => p.device === key && p.ifIndex === ifi);
const client = (rep, mac) => rep.clients.find((c) => c.mac === mac);
const RAM = "1.3.6.1.2.1.25.2.1.2", DISK = "1.3.6.1.2.1.25.2.1.4";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maiki-net4-"));

(async () => {
  // ================================================================ 1. a MikroTik router over SNMP v3: neighbours, Wi-Fi, health
  const PH1 = "02:aa:00:00:00:01", PH2 = "3c:52:82:00:00:02", LAP = "a4:14:37:00:00:03", SWMAC = "48:8f:5a:00:00:10";
  const user = { name: "maiki", authKey: "authkey12345678", privKey: "privkey12345678" };
  const mt = await standin(MT, {
    name: "core-rtr", objectId: "1.3.6.1.4.1.14988.1", descr: "RouterOS RB5009UG+S+", user, community: "unused-community",
    ifs: [{ index: 1, name: "ether1", alias: "WAN" }, { index: 2, name: "ether2" }, { index: 3, name: "wlan1", type: 71, speed: 300 }, { index: 4, name: "ether4" }],
    arp: [{ ifIndex: 2, ip: "10.10.0.21", mac: PH1 }, { ifIndex: 2, ip: "10.10.0.22", mac: PH2 }],
    hr: { cpu: [12, 30], storage: [{ index: 1, type: DISK, size: 1000, used: 900 }, { index: 2, type: RAM, size: 1048576, used: 262144 }] },
    mt: {
      gauges: [{ name: "board-temperature1", value: 38 }, { name: "cpu-temperature", value: 52 }, { name: "fan1-speed", value: 3000, unit: 2 }],
      neighbors: [{ identity: "core-switch", ip: "10.99.0.2", mac: SWMAC, ifIndex: 2 }, { identity: "Unknown-AP", ip: "10.99.0.77", ifIndex: 4 }],
      wl: [{ mac: PH1, ifIndex: 3, signal: -58, tx: 1000, rx: 500 }, { mac: PH2, ifIndex: 3, signal: -77, tx: 10, rx: 10 }],
    },
  });
  const rtrCfg = { key: "core-rtr", kind: "router", address: "127.0.0.1", snmp: { version: "3", user: user.name, authKey: user.authKey, privKey: user.privKey, port: MT, timeoutMs: 2000 } };
  const prev = new Map();
  let detail = [];
  const r1 = await C.round({ reverseDns: false, devices: [rtrCfg] }, snmp, prev, null, detail);
  const d1 = r1.devices[0];
  T("a MikroTik router is read over SNMP v3 and known as MikroTik", d1.up && d1.vendor === "MikroTik" && d1.sysName === "core-rtr", D(d1));
  T("CPU is the average over its processors; memory is the RAM row, not the disk", d1.cpuPct === 21 && d1.memPct === 25, D(d1));
  T("temperature from its CPU gauge (celsius gauges only, not the fan)", d1.tempC === 52, D(d1));
  T("its neighbour table marks the cable to the switch, with the switch's name and address", portOf(r1, "core-rtr", 2)?.neighbor === "core-switch" &&
    portOf(r1, "core-rtr", 2)?.neighborAddr === "10.99.0.2" && portOf(r1, "core-rtr", 2)?.uplink === true, D(portOf(r1, "core-rtr", 2)));
  T("a neighbour the collector doesn't read is still named on its port", portOf(r1, "core-rtr", 4)?.neighbor === "Unknown-AP" && portOf(r1, "core-rtr", 4)?.neighborAddr === "10.99.0.77");
  T("Wi-Fi clients come from its radio, on the radio's port, with their signal and IP", client(r1, PH1)?.wireless === true && client(r1, PH1)?.signalDbm === -58 &&
    client(r1, PH1)?.device === "core-rtr" && client(r1, PH1)?.ifIndex === 3 && client(r1, PH1)?.ip === "10.10.0.21" && client(r1, PH2)?.signalDbm === -77, D(r1.clients));
  T("the first round has no per-device traffic yet (it needs two readings)", client(r1, PH1)?.downBps == null);
  T("nothing is missing on this router", D(d1.gaps) === "[]", D(d1.gaps));
  let text = C.explain(detail);
  T("--check shows its health and its Wi-Fi clients", /health CPU 21%, memory 25%, 52 °C, Wi-Fi clients 2/.test(text), text);
  await sleep(1100);
  mt.addWifi(PH1, 3, 1250000, 125000);
  detail = [];
  const r2 = await C.round({ reverseDns: false, devices: [rtrCfg] }, snmp, prev, null, detail);
  const c1 = client(r2, PH1), c2 = client(r2, PH2);
  T("the second round gives each Wi-Fi device its own traffic: the radio's tx is the device's download", c1 && c1.downBps > 0 && c1.upBps > 0 && Math.abs(c1.downBps / c1.upBps - 10) < 0.5 &&
    c1.downBps < 1250000 * 8, D(c1));
  T("a device that sent nothing reads 0, not missing", c2 && c2.downBps === 0 && c2.upBps === 0, D(c2));
  await mt.close();

  // ================================================================ 2. a CAPsMAN controller and an older RouterOS (one temperature value)
  const cap = await standin(CAP, { name: "capsman", objectId: "1.3.6.1.4.1.14988.1", descr: "RouterOS CCR2004-1G-12S+2XS", community: "ro",
    ifs: [{ index: 1, name: "ether1" }, { index: 7, name: "cap-lobby", type: 71 }], mt: { cm: [{ mac: LAP, ifIndex: 7, signal: -63, tx: 5000, rx: 5000 }], temp10: 415 } });
  const capCfg = { key: "capsman", kind: "ap", address: "127.0.0.1", snmp: { version: "2c", community: "ro", port: CAP, timeoutMs: 1500 } };
  const pc = new Map();
  const k1 = await C.round({ reverseDns: false, devices: [capCfg] }, snmp, pc, null);
  T("CAPsMAN's client table gives the laptop with its signal", client(k1, LAP)?.wireless === true && client(k1, LAP)?.signalDbm === -63 && client(k1, LAP)?.device === "capsman", D(k1.clients));
  T("the older RouterOS temperature is read in tenths of a degree", k1.devices[0].tempC === 41.5, D(k1.devices[0]));
  T("no HOST-RESOURCES-MIB: CPU and memory left empty, not guessed", k1.devices[0].cpuPct == null && k1.devices[0].memPct == null);
  await sleep(1100);
  cap.addWifi(LAP, 7, 4e6, 2e6, true);
  const k2 = await C.round({ reverseDns: false, devices: [capCfg] }, snmp, pc, null);
  T("CAPsMAN's 64-bit counters give the laptop's traffic", client(k2, LAP)?.downBps > 0 && Math.abs(client(k2, LAP).downBps / client(k2, LAP).upBps - 2) < 0.2, D(client(k2, LAP)));
  await cap.close();

  // ================================================================ 3. another brand: health from HOST-RESOURCES; MikroTik's tables only on a MikroTik
  const gen = await standin(GEN, { name: "tl-sg3428", objectId: "1.3.6.1.4.1.11863.1.1.3", community: "ro", ifs: [{ index: 1, name: "p1" }],
    hr: { cpu: [7] }, mt: { neighbors: [{ identity: "should-not-be-read", ifIndex: 1 }], gauges: [{ name: "cpu-temperature", value: 60 }] } });
  const g = await C.round({ reverseDns: false, devices: [{ key: "tl", kind: "switch", address: "127.0.0.1", uplinks: ["p1"], snmp: { version: "2c", community: "ro", port: GEN, timeoutMs: 1500 } }] }, snmp, new Map(), null);
  T("a TP-Link switch's CPU is read from the standard table", g.devices[0].vendor === "TP-Link" && g.devices[0].cpuPct === 7 && g.devices[0].memPct == null, D(g.devices[0]));
  T("MikroTik's own tables are read only on a MikroTik", portOf(g, "tl", 1)?.neighbor === "" && g.devices[0].tempC == null, D(portOf(g, "tl", 1)));
  await gen.close();

  // ================================================================ 4. the reading rules on their own
  const t = {
    ifOperStatus: new Map([["2", 1], ["3", 1]]), ifType: new Map([["2", 6], ["3", 71]]), ifName: new Map([["2", "p2"], ["3", "wlan1"]]),
    mtxrWlRtabTxBytes: new Map([["2.170.0.0.0.9.3", 100]]), mtxrWlRtabRxBytes: new Map([["2.170.0.0.0.9.3", 100]]), mtxrWlRtabStrength: new Map([["2.170.0.0.0.9.3", 4294967238]]),
    mtxrGaugeName: new Map([["1", Buffer.from("cpu-temperature")]]), mtxrGaugeValue: new Map([["1", 200]]), mtxrGaugeUnit: new Map([["1", 1]]),
  };
  const pv = new Map();
  let rd = C.readDevice({ key: "x", kind: "ap", neighbours: { p2: "Core switch" } }, t, Date.now(), pv);
  T("a negative signal read as an unsigned number is turned back into dBm", rd.wifi.get("02:aa:00:00:00:09")?.signalDbm === -58, D([...rd.wifi]));
  T("a temperature no equipment can have is dropped", rd.health.tempC == null);
  T("the settings can say what a port leads to (no LLDP needed)", rd.ports.find((p) => p.ifIndex === 2)?.neighbor === "Core switch" && rd.ports.find((p) => p.ifIndex === 2)?.uplink === true);
  t.mtxrWlRtabTxBytes = new Map([["2.170.0.0.0.9.3", 50]]);
  rd = C.readDevice({ key: "x", kind: "ap" }, t, Date.now() + 60000, pv);
  T("a Wi-Fi counter that went down (the device reconnected) gives no traffic that round, not a huge number", rd.wifi.get("02:aa:00:00:00:09")?.downBps == null);
  const placed = C.placeClients([{ device: "sw", ifIndex: 5, uplink: false }, { device: "ap", ifIndex: 3, uplink: false }],
    [{ mac: PH1, vlan: 20, device: "sw", ifIndex: 5 }, { mac: PH1, vlan: 20, device: "ap", ifIndex: 3, wireless: true }], [], new Map(), null, new Map([[PH1, { signalDbm: -50, downBps: 1, upBps: 2 }]]));
  T("a phone seen by its access point is placed on the access point, not the switch port it hangs from", placed[0].device === "ap" && placed[0].wireless === true && placed[0].signalDbm === -50, D(placed));

  // ================================================================ 5. migration day: finding MikroTiks, and the commands to set one up
  const tlv = (ty, v) => { const b = Buffer.alloc(4); b.writeUInt16BE(ty, 0); b.writeUInt16BE(v.length, 2); return Buffer.concat([b, v]); };
  const mndp = Buffer.concat([Buffer.alloc(4), tlv(1, Buffer.from([0x48, 0x8f, 0x5a, 1, 2, 3])), tlv(5, Buffer.from("core-rtr")), tlv(7, Buffer.from("7.15.3 (stable)")),
    tlv(12, Buffer.from("RB5009UG+S+")), tlv(16, Buffer.from("bridge")), tlv(17, Buffer.from([192, 168, 88, 1]))]);
  const m = C.parseMndp(mndp);
  T("a MikroTik announcement gives its name, board, version, address and MAC", m && m.identity === "core-rtr" && m.board === "RB5009UG+S+" && m.version.startsWith("7.15") && m.ipv4 === "192.168.88.1" &&
    m.mac === "48:8f:5a:01:02:03" && m.interface === "bridge", D(m));
  T("a cut-off or empty announcement is ignored without crashing", C.parseMndp(mndp.subarray(0, 20)) !== undefined && C.parseMndp(Buffer.alloc(4)) === null);
  const found = C.discover(3);
  await sleep(600);
  await new Promise((res) => { const s = dgram.createSocket("udp4"); s.send(mndp, 5678, "127.0.0.1", () => { s.close(); res(); }); });
  const heard = await found;
  T("--discover hears a MikroTik announce itself", heard.some((x) => x.identity === "core-rtr" && x.ipv4 === "192.168.88.1"), D(heard));
  T("the box finds its own address towards a device", (await C.localAddressFor("127.0.0.1")) === "127.0.0.1");
  const script = C.mikrotikScript({ collectorIp: "192.168.88.5", authKey: "abcdefghijklmnop", privKey: "qrstuvwxyz123456", location: 'Kilimani "Main" $x' });
  T("the RouterOS commands make a read-only SNMP v3 user, allowed from the box only, with encryption",
    /add name=maiki addresses=192\.168\.88\.5\/32 read-access=yes write-access=no security=private authentication-protocol=SHA1 authentication-password=abcdefghijklmnop encryption-protocol=AES encryption-password=qrstuvwxyz123456/.test(script) &&
    !/write-access=yes/.test(script), script);
  T("they turn SNMP and neighbour discovery on for the inside ports only, and let the box's SNMP through the firewall",
    /\/snmp\nset enabled=yes/.test(script) && /discover-interface-list=LAN protocol=cdp,lldp,mndp/.test(script) && /dst-port=161 src-address=192\.168\.88\.5 action=accept/.test(script) && /place-before=\[:pick/.test(script));
  T("quotes and $ in the site name can't break out of the command", /location="Kilimani Main x"/.test(script), script.split("\n")[4]);
  const v6 = C.mikrotikScript({ collectorIp: "10.0.0.5", authKey: "abcdefghijklmnop", privKey: "qrstuvwxyz123456", routeros: 6 });
  T("RouterOS 6 gets the discovery command it understands (no protocol= there)", /\nset discover-interface-list=LAN\n/.test(v6) && !/discover-interface-list=LAN protocol=/.test(v6));
  let threw = 0;
  for (const bad of [{ collectorIp: "not-an-ip", authKey: "abcdefghijklmnop", privKey: "qrstuvwxyz123456" }, { collectorIp: "10.0.0.5", authKey: "short", privKey: "qrstuvwxyz123456" },
    { collectorIp: "10.0.0.5", authKey: "abc def ghi jkl m", privKey: "qrstuvwxyz123456" }]) { try { C.mikrotikScript(bad); } catch { threw++; } }
  T("no box address, or keys that are short or not plain letters and digits: refused", threw === 3);
  const cfgFile = path.join(tmp, "network.json");
  fs.writeFileSync(cfgFile, JSON.stringify({ maikiUrl: "http://127.0.0.1:1", property: "prop_kilimani", siteName: "Kilimani", devices: [{ key: "sw1", address: "10.0.0.2", kind: "switch" }] }));
  const run = (...a) => spawnSync("node", [COLLECTOR, ...a], { env: { ...process.env, MAIKI_NETWORK_CONFIG: cfgFile }, encoding: "utf8", timeout: 20000 });
  let out = run("--mikrotik-setup", "192.168.88.1", "--collector", "192.168.88.5");
  T("--mikrotik-setup prints the commands and saves nothing without --save", out.status === 0 && /security=private/.test(out.stdout) && /Not saved/.test(out.stdout) &&
    JSON.parse(fs.readFileSync(cfgFile, "utf8")).devices.length === 1, out.stderr);
  out = run("--mikrotik-setup", "192.168.88.1", "--name", "Core router", "--kind", "router", "--collector", "192.168.88.5", "--save");
  let saved = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
  const mk = saved.devices.find((x) => x.address === "192.168.88.1");
  T("with --save the MikroTik is added to the settings with its own v3 keys, and the switch already there is kept", out.status === 0 && saved.devices.length === 2 && mk && mk.name === "Core router" &&
    mk.kind === "router" && mk.vendor === "MikroTik" && String(mk.snmp.version) === "3" && /^[A-Za-z0-9]{24}$/.test(mk.snmp.authKey) && /^[A-Za-z0-9]{24}$/.test(mk.snmp.privKey) &&
    mk.snmp.authKey !== mk.snmp.privKey && saved.devices.some((x) => x.key === "sw1"), out.stderr + D(saved));
  T("the printed commands carry the same keys as the settings file", out.stdout.includes(`authentication-password=${mk.snmp.authKey}`) && out.stdout.includes(`encryption-password=${mk.snmp.privKey}`));
  out = run("--mikrotik-setup", "192.168.88.1", "--collector", "192.168.88.5", "--save");
  saved = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
  T("running it again keeps the same keys and name (the MikroTik already has them)", saved.devices.length === 2 && saved.devices.find((x) => x.address === "192.168.88.1").snmp.authKey === mk.snmp.authKey &&
    saved.devices.find((x) => x.address === "192.168.88.1").name === "Core router");
  out = run("--mikrotik-setup", "not-an-address");
  T("a wrong address is refused with how to use it", out.status !== 0 && /usage: node collector\.js --mikrotik-setup/.test(out.stderr));

  // ================================================================ 6. the server: the simulated map first, then a real report
  server = spawn("node", ["--no-warnings", "server.js"], { env: { ...ENV, PORT: String(A) }, cwd: ROOT, stdio: "ignore" });
  await TD.waitReady(A);
  const admin = await dev("u_admin"), mgr = await dev("u_manager"), fd = await dev("u_frontdesk");
  let r = await call("GET", `${P}/network/topology`, null, mgr);
  const sim = r.j;
  const simKinds = (sim.nodes || []).map((n) => n.kind);
  T("the simulated network draws as a map: internet, router, switch and access points", r.s === 200 && sim.simulated === true && simKinds.includes("internet") && simKinds.includes("router") &&
    simKinds.includes("switch") && simKinds.filter((k) => k === "ap").length >= 1, D(simKinds));
  const linked = new Set((sim.links || []).flatMap((l) => [l.a.node, l.b.node]));
  T("every piece of simulated equipment is on a cable", (sim.nodes || []).every((n) => linked.has(n.id)), D((sim.nodes || []).filter((n) => !linked.has(n.id)).map((n) => n.name)));
  T("the simulated equipment has health, and its access points count their Wi-Fi devices", (sim.nodes || []).filter((n) => !n.external).every((n) => n.status === "down" || n.cpuPct != null) &&
    (sim.nodes || []).some((n) => n.kind === "ap" && n.wireless > 0), D((sim.nodes || []).map((n) => [n.name, n.cpuPct, n.wireless])));
  r = await call("GET", `${P}/network/clients`, null, mgr);
  T("simulated Wi-Fi devices have a signal and their own traffic", (r.j.clients || []).some((c) => c.wireless && c.signalDbm < 0 && c.downBps != null && !c.sharedPort));
  T("the front desk can't see the map", (await call("GET", `${P}/network/topology`, null, fd)).s === 403);

  r = await call("POST", `${P}/network/collector`, { action: "password" }, admin);
  const password = r.j.password;
  T("an admin makes the collector password", r.s === 200 && typeof password === "string");
  const swDev = { key: "core-switch", name: "Core switch", kind: "switch", address: "10.99.0.2", vendor: "TP-Link", sysName: "core-switch.hotel.local", up: true, uptimeS: 100, gaps: [] };
  const rtrPorts = r2.ports.map((p) => (p.ifIndex === 2 ? { ...p, speedMbps: 1000, inBps: 1e8, outBps: 5e8 } : p));
  const swPort = (inBps) => ({ device: "core-switch", ifIndex: 1, name: "ge1", up: true, speedMbps: 1000, uplink: true, neighbor: "core-rtr", inBps, outBps: 1e8 });
  const report = (inBps, extra = {}) => ({ version: C.VERSION, at: new Date().toISOString(), devices: [{ ...r2.devices[0], ...(extra.rtr || {}) }, swDev], ports: [...rtrPorts, swPort(inBps)],
    vlans: [], clients: r2.clients.map((c) => ({ ...c, ...(extra.client || {}) })), links: [] });
  const send = (b) => C.send({ maikiUrl: `http://127.0.0.1:${A}`, property: "prop_kilimani" }, password, b).then(() => true, (e) => e.message);
  // (the simulated network used the key "core-switch" too: none of its history may be left under the real one)
  T("a report from the MikroTik and the switch is accepted", (await send(report(5e8))) === true);
  T("a second one in the same five minutes is accepted", (await send(report(3e8))) === true);
  r = await call("GET", `${P}/network/devices`, null, mgr);
  const rtr = (r.j.devices || []).find((x) => x.key === "core-rtr");
  T("the router keeps its health and the name it gives itself", rtr && rtr.cpuPct === 21 && rtr.memPct === 25 && rtr.tempC === 52 && rtr.sysName === "core-rtr", D(rtr));
  T("its port keeps the neighbour's address", rtr && rtr.ports.find((p) => p.ifIndex === 2)?.neighborAddr === "10.99.0.2");
  r = await call("GET", `${P}/network/clients?q=${encodeURIComponent(PH1)}`, null, mgr);
  const ph = r.j.clients?.[0];
  T("a Wi-Fi device keeps its signal and its own traffic (not 'shared')", ph && ph.wireless === true && ph.signalDbm === -58 && ph.downBps === c1.downBps && ph.upBps === c1.upBps && !ph.sharedPort &&
    ph.deviceName && ph.ifIndex === 3, D(ph));
  r = await call("GET", `${P}/network/topology`, null, mgr);
  const top = r.j;
  const node = (name) => (top.nodes || []).find((n) => n.name === name);
  const link = (a, b) => (top.links || []).find((l) => [l.a.node, l.b.node].sort().join("|") === [a, b].sort().join("|"));
  T("the map is no longer simulated and has the router and the switch", r.s === 200 && top.simulated === false && node("core-rtr") && node("Core switch"), D((top.nodes || []).map((n) => n.name)));
  const rs = node("core-rtr") && node("Core switch") ? link(node("core-rtr").id, node("Core switch").id) : null;
  T("the router and switch are joined by one cable, matched by address from one end and by name from the other", rs && rs.a.port && rs.b.port && (top.links || []).filter((l) => l === rs).length === 1 &&
    [rs.a.port, rs.b.port].sort().join(",") === "ether2,ge1", D(rs));
  T("the cable says how full it is (500 Mbit/s on 1 Gbit/s: 50%)", rs && rs.speedMbps === 1000 && rs.util === 50 && rs.up === true, D(rs));
  T("a neighbour the collector doesn't read shows as an unknown node on its cable", node("Unknown-AP")?.kind === "unknown" && node("Unknown-AP")?.external === true && link(node("core-rtr").id, node("Unknown-AP").id));
  T("the internet links hang off the router", node("Internet")?.kind === "internet" && link(node("core-rtr").id, "internet"));
  T("the router node counts its Wi-Fi devices", node("core-rtr")?.wireless === 2 && node("core-rtr")?.clients >= 2, D(node("core-rtr")));
  r = await call("GET", `${P}/network/devices/${rtr.id}/health?hours=1`, null, mgr);
  T("the router's health history has its readings", r.s === 200 && r.j.points.length >= 1 && r.j.points.at(-1).cpuPct === 21 && r.j.points.at(-1).tempC === 52, D(r.j));
  const swId = node("Core switch").id;
  r = await call("GET", `${P}/network/devices/${swId}/ports/1/traffic?hours=1`, null, mgr);
  const pts = r.j.points || [];
  T("a port's history is a 5-minute average: two reports of 500 and 300 Mbit/s read 400", r.s === 200 && (pts.length === 1 ? pts[0].upBps === 4e8 : D(pts.map((p) => p.upBps)) === "[500000000,300000000]") &&
    pts.every((p) => p.downBps === 1e8), D(pts));
  T("asking for more port history than is kept is cut to what's kept", (await call("GET", `${P}/network/devices/${swId}/ports/1/traffic?hours=168`, null, mgr)).j.hours === 48);
  T("an unknown device: 404", (await call("GET", `${P}/network/devices/netdev_0123456789abcdef/health`, null, mgr)).s === 404 &&
    (await call("GET", `${P}/network/devices/not-a-device/health`, null, mgr)).s === 404 && (await call("GET", `${P}/network/devices/${swId}/ports/x/traffic`, null, mgr)).s === 404);
  T("the front desk can't see equipment history", (await call("GET", `${P}/network/devices/${rtr.id}/health`, null, fd)).s === 403);
  T("readings no equipment can give are dropped, not clamped", (await send(report(5e8, { rtr: { cpuPct: 150, memPct: -3, tempC: 500 }, client: { signalDbm: -300, downBps: -5 } }))) === true);
  r = await call("GET", `${P}/network/devices`, null, mgr);
  const rtr2 = (r.j.devices || []).find((x) => x.key === "core-rtr");
  const ph2 = (await call("GET", `${P}/network/clients?q=${encodeURIComponent(PH1)}`, null, mgr)).j.clients?.[0];
  T("so CPU, memory, temperature and signal read empty", rtr2.cpuPct == null && rtr2.memPct == null && rtr2.tempC == null && ph2.signalDbm == null && ph2.downBps == null, D([rtr2.cpuPct, rtr2.memPct, rtr2.tempC, ph2.signalDbm, ph2.downBps]));
  T("a good reading after that is stored again", (await send(report(5e8))) === true && (await call("GET", `${P}/network/devices`, null, mgr)).j.devices.find((x) => x.key === "core-rtr").cpuPct === 21);
  T("equipment that stops answering loses its live health (no stale numbers)", (await send(report(5e8, { rtr: { up: false, error: "timeout" } }))) === true &&
    (await call("GET", `${P}/network/devices`, null, mgr)).j.devices.find((x) => x.key === "core-rtr").cpuPct == null);
  await new Promise((res) => { server.once("exit", res); server.kill(); setTimeout(res, 3000); });
  server = null;
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
