// The network collector across brands: stand-in SNMP agents (test/snmp_standin.js) that behave the way Cisco IOS,
// older TP-Link switches, Ubiquiti UniFi and Huawei do where they differ from the standard MIBs (no Q-BRIDGE on Cisco,
// per-VLAN MAC tables, CDP, SNMP v1 with 32-bit counters, one MAC table shared by all VLANs, equipment that drops bulk
// requests), the brand each device is, what it did not share, the --check explanations, and the server storing both.
// Usage: node --no-warnings test/test_network3.js
const http = require("http");
const { spawn } = require("child_process");
const path = require("path");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const snmp = require("net-snmp");
const { standin } = require("./snmp_standin");
const C = require("../../deploy/network-collector/collector.js");
const A = 4511, CISCO = 16171, CISCO3 = 16172, CISCO_NOIDX = 16173, TPL = 16174, USW = 16175, UAP = 16176, HW = 16177, NOBULK = 16178, RTR = 16179;
const ENV = {
  ...process.env, ...TD.fresh("test_network3"), MAIKI_DEV_LOGIN: "1", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_PAYMENT_SIMULATOR: "0",
  MAIKI_API_RATE: "5000", MAIKI_LOGIN_RATE: "5000", MAIKI_MASTER_KEY: "network3-master-key-0123456789abcd", MAIKI_DEV_KEY_FILE: "/tmp/maiki-network3-key",
  MAIKI_SESSION_SECRET: "network3-session-secret-0123456789abcdef", MAIKI_NET_SWEEP_MS: "3600000",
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
const sw = (key, port, extra = {}) => ({ key, name: key, kind: "switch", address: "127.0.0.1", ...extra, snmp: { version: "2c", community: "ro", port, timeoutMs: 1500, ...(extra.snmp || {}) } });
const portOf = (rep, key, ifi) => rep.ports.find((p) => p.device === key && p.ifIndex === ifi);
const client = (rep, mac) => rep.clients.find((c) => c.mac === mac);
const bp = (...ifs) => ifs.map((i) => ({ bp: i, ifIndex: i }));

(async () => {
  // ================================================================ 1. which brand
  T("brand from the maker's number: Cisco", C.vendorOf("1.3.6.1.4.1.9.1.2134", "") === "Cisco");
  T("Huawei", C.vendorOf("1.3.6.1.4.1.2011.2.23.501", "") === "Huawei");
  T("TP-Link", C.vendorOf("1.3.6.1.4.1.11863.1.1.3", "") === "TP-Link");
  T("Ubiquiti (UniFi's own number)", C.vendorOf("1.3.6.1.4.1.41112.1.6", "") === "Ubiquiti");
  T("Ubiquiti switches on a Broadcom number are known by their description", C.vendorOf("1.3.6.1.4.1.4413", "USW-24-PoE, 6.6.55.15189, Linux 3.6.5") === "Ubiquiti" &&
    C.vendorOf("1.3.6.1.4.1.4413", "EdgeSwitch 24-Port 250W, 1.9.3") === "Ubiquiti");
  T("MikroTik by its description", C.vendorOf("", "RouterOS RB4011iGS+") === "MikroTik");
  T("an unknown maker is left blank, not guessed", C.vendorOf("1.3.6.1.4.1.8072.3.2.10", "Linux box 5.15") === "");

  // ================================================================ 2. Cisco Catalyst: no Q-BRIDGE; VTP, access/trunk VLANs, CDP, MAC table per VLAN
  const PC = "3c:52:82:00:00:10", CAM = "a4:14:37:00:00:40", PH1 = "02:aa:00:00:00:21", PH2 = "02:aa:00:00:00:22", UPL = "00:1b:54:00:00:01", MCAST = "01:00:5e:00:00:fb";
  const ciscoBase = {
    name: "access-sw1", objectId: "1.3.6.1.4.1.9.1.2134", community: "ro",
    descr: "Cisco IOS Software, C2960X Software (C2960X-UNIVERSALK9-M), Version 15.2(7)E8, RELEASE SOFTWARE (fc1)",
    ifs: [{ index: 10101, name: "Gi1/0/1", alias: "to core" }, { index: 10102, name: "Gi1/0/2", alias: "office PC" }, { index: 10103, name: "Gi1/0/3", alias: "gate camera" },
      { index: 10104, name: "Gi1/0/4", alias: "AP lobby" }, { index: 10105, name: "Gi1/0/5", up: false }, { index: 99, name: "Vlan10", type: 53 }],
    vtp: [{ vlan: 1, name: "default" }, { vlan: 10, name: "Staff" }, { vlan: 20, name: "Guests" }, { vlan: 30, name: "Old", state: 2 }, { vlan: 40, name: "CCTV" },
      { vlan: 99, name: "Mgmt" }, { vlan: 1002, name: "fddi-default" }],
    vmVlan: [{ ifIndex: 10102, vlan: 10 }, { ifIndex: 10103, vlan: 40 }, { ifIndex: 10105, vlan: 10 }],
    trunks: [{ ifIndex: 10101, native: 1 }, { ifIndex: 10104, native: 99 }, { ifIndex: 10102, trunking: false }],
    cdp: [{ ifIndex: 10101, name: "core-sw.hotel.local" }],
    // each VLAN's bridge ports, numbered the way IOS does it (not the ifIndex)
    perVlan: { // VLAN 99 has no view: refused, after others answered, so it is skipped and the rest still count
      1: { bridge: [{ bp: 1, ifIndex: 10101 }], fdb: [] },
      10: { bridge: [{ bp: 1, ifIndex: 10101 }, { bp: 2, ifIndex: 10102 }, { bp: 5, ifIndex: 10105 }], fdb: [{ mac: PC, bp: 2 }, { mac: UPL, bp: 1 }, { mac: MCAST, bp: 2 }] },
      20: { bridge: [{ bp: 1, ifIndex: 10101 }, { bp: 4, ifIndex: 10104 }], fdb: [{ mac: PH1, bp: 4 }, { mac: PH2, bp: 4 }] },
      40: { bridge: [{ bp: 3, ifIndex: 10103 }], fdb: [{ mac: CAM, bp: 3 }] },
    },
  };
  const cisco = await standin(CISCO, ciscoBase);
  const cfgC = { reverseDns: false, devices: [sw("access-sw1", CISCO)] };
  let detail = [];
  const rc = await C.round(cfgC, snmp, new Map(), null, detail);
  const dc = rc.devices[0];
  T("a Cisco switch is read and known as Cisco", dc.up && dc.vendor === "Cisco", D(dc));
  T("its VLANs come from VTP: active ones only, not the old FDDI/Token Ring ones", D(rc.vlans.map((v) => v.id).sort((a, b) => a - b)) === "[1,10,20,40,99]" &&
    rc.vlans.find((v) => v.id === 20)?.name === "Guests", D(rc.vlans));
  T("access ports get their VLAN from the membership table", portOf(rc, "access-sw1", 10102)?.vlan === 10 && portOf(rc, "access-sw1", 10103)?.vlan === 40);
  T("a trunk gets its native VLAN", portOf(rc, "access-sw1", 10104)?.vlan === 99 && portOf(rc, "access-sw1", 10101)?.vlan === 1);
  T("the switch's VLAN interfaces are not ports", !rc.ports.some((p) => p.name === "Vlan10") && rc.ports.length === 5);
  T("the uplink is found through CDP", portOf(rc, "access-sw1", 10101)?.uplink === true && portOf(rc, "access-sw1", 10101)?.neighbor === "core-sw.hotel.local");
  T("the MAC table is read VLAN by VLAN (community@VLAN), with IOS's own bridge-port numbers", client(rc, PC)?.vlan === 10 && client(rc, PC)?.ifIndex === 10102 &&
    client(rc, CAM)?.vlan === 40 && client(rc, CAM)?.ifIndex === 10103, D([client(rc, PC), client(rc, CAM)]));
  T("phones behind the access point's trunk get their own VLAN (20), not the trunk's", client(rc, PH1)?.vlan === 20 && client(rc, PH1)?.ifIndex === 10104 && client(rc, PH2)?.vlan === 20);
  T("multicast addresses are not devices", !client(rc, MCAST));
  T("an address only seen on the uplink gets no port", client(rc, UPL) && client(rc, UPL).device === null);
  T("nothing missing on a fully readable Cisco", D(dc.gaps) === "[]", D(dc.gaps));
  let text = C.explain(detail);
  T("--check says it is Cisco and that the MAC table was read per VLAN", /access-sw1 \(127\.0\.0\.1\): answering\. Cisco\./.test(text) && /read per VLAN: 3/.test(text) && /everything the platform uses is there/.test(text), text);
  T("a VLAN refused after others answered is named, and the others still count", /refused at VLAN 99:/.test(text));

  // the same switch with per-VLAN reading turned off: the gap and the Cisco-specific advice
  detail = [];
  const rcOff = await C.round({ reverseDns: false, devices: [sw("access-sw1", CISCO, { perVlanFdb: false })] }, snmp, new Map(), null, detail);
  T("without the per-VLAN reads, the missing device list is reported", D(rcOff.devices[0].gaps) === '["macs"]', D(rcOff.devices[0].gaps));
  text = C.explain(detail);
  T("and --check gives the Cisco way to turn it on (community@VLAN, or a v3 context)", /<community>@<VLAN>/.test(text) && /context vlan- match prefix/.test(text), text);
  await cisco.close();

  // Cisco on SNMP v3: the per-VLAN tables through the context vlan-N
  const v3 = { name: "maiki", authKey: "cisco-auth-key-123", privKey: "cisco-priv-key-456" };
  const cisco3 = await standin(CISCO3, { ...ciscoBase, user: v3 });
  const rc3 = await C.round({ reverseDns: false, devices: [{ key: "access-sw1", kind: "switch", address: "127.0.0.1",
    snmp: { version: "3", user: v3.name, authKey: v3.authKey, privKey: v3.privKey, port: CISCO3, timeoutMs: 1500 } }] }, snmp, new Map(), null);
  T("on SNMP v3 the per-VLAN MAC tables come through the context vlan-N", client(rc3, PC)?.vlan === 10 && client(rc3, PH1)?.vlan === 20 && client(rc3, CAM)?.ifIndex === 10103,
    D(rc3.clients));
  await cisco3.close();

  // a Cisco where community indexing does not work: one short wait, not one per VLAN, and it says so
  const { perVlan: _drop, ...ciscoNoIdx } = ciscoBase; void _drop;
  const cn = await standin(CISCO_NOIDX, ciscoNoIdx);
  detail = [];
  const t0 = Date.now();
  const rcn = await C.round({ reverseDns: false, devices: [sw("access-sw1", CISCO_NOIDX, { snmp: { timeoutMs: 400 } })] }, snmp, new Map(), null, detail);
  const took = Date.now() - t0;
  T("refused per-VLAN reads stop after the first VLAN (no long wait on every one)", took < 4000 && rcn.devices[0].up && D(rcn.devices[0].gaps) === '["macs"]', `${took} ms ${D(rcn.devices[0].gaps)}`);
  T("--check names where it was refused", /per-VLAN MAC table refused at VLAN 1:/.test(C.explain(detail)), C.explain(detail));
  await cn.close();

  // ================================================================ 3. older TP-Link on SNMP v1: 32-bit counters, one MAC table for all VLANs
  const TA = "50:3e:aa:00:00:0a", TB = "50:3e:aa:00:00:0b", TU = "50:3e:aa:00:00:01";
  const tpl = await standin(TPL, { name: "tl-sg3428", objectId: "1.3.6.1.4.1.11863.1.1.3", community: "ro", hc: false,
    descr: "JetStream 24-Port Gigabit L2 Managed Switch with 4 SFP Slots",
    ifs: [{ index: 49153, name: "1/0/1" }, { index: 49154, name: "1/0/2", inOctets: 2 ** 32 - 1000, outOctets: 500 }, { index: 49155, name: "1/0/3", speed: 100 }],
    bridge: [{ bp: 1, ifIndex: 49153 }, { bp: 2, ifIndex: 49154 }, { bp: 3, ifIndex: 49155 }], pvid: [{ bp: 1, vlan: 1 }, { bp: 2, vlan: 10 }, { bp: 3, vlan: 20 }],
    vlans: [{ id: 1, name: "System-VLAN" }, { id: 10, name: "Staff" }, { id: 20, name: "Guests" }],
    vlanFdb: [{ vlan: 1, fdb: 1 }, { vlan: 10, fdb: 1 }, { vlan: 20, fdb: 1 }], // shared learning: every VLAN in FDB 1
    fdb: [{ fdb: 1, mac: TA, bp: 2 }, { fdb: 1, mac: TB, bp: 3 }, { fdb: 1, mac: TU, bp: 1 }],
    lldpLoc: [{ num: 1, desc: "1/0/1" }], lldp: [{ local: 1, name: "core" }] });
  const cfgT = { reverseDns: false, devices: [{ ...sw("tl-sg3428", TPL), snmp: { version: "1", community: "ro", port: TPL, timeoutMs: 1500 } }] };
  const prevT = new Map();
  detail = [];
  const rt1 = await C.round(cfgT, snmp, prevT, null, detail);
  T("a TP-Link on SNMP v1 is read and known as TP-Link", rt1.devices[0].up && rt1.devices[0].vendor === "TP-Link" && rt1.ports.length === 3, D(rt1.devices[0]));
  T("with one MAC table for all VLANs, each device gets its port's VLAN (not 'VLAN 1')", client(rt1, TA)?.vlan === 10 && client(rt1, TB)?.vlan === 20, D(rt1.clients));
  T("port speed from the older ifSpeed where needed (100 Mbit/s)", portOf(rt1, "tl-sg3428", 49155)?.speedMbps === 100);
  T("only 32-bit counters is reported as a gap", D(rt1.devices[0].gaps) === '["counters32"]', D(rt1.devices[0].gaps));
  tpl.addOctets(49154, 5000, 2000); // port 2's in-counter wraps past 2^32
  const tT = Date.now(); await sleep(1000);
  const rt2 = await C.round(cfgT, snmp, prevT, null);
  const secsT = (Date.now() - tT) / 1000, want = (5000 * 8) / secsT, got = portOf(rt2, "tl-sg3428", 49154)?.inBps;
  T("a 32-bit counter that wraps round still gives the right rate", got > 0 && Math.abs(got - want) / want < 0.3, `${got} vs ~${Math.round(want)}`);
  T("--check explains the 32-bit counters", /32-bit traffic counters/.test(C.explain(detail)));
  await tpl.close();

  // the same shared table on a switch that does not publish which VLAN uses which FDB: still each port's VLAN
  const tShared = { ifOperStatus: new Map([["1", 1], ["2", 1], ["3", 1]]), ifName: new Map([["1", "p1"], ["2", "p2"], ["3", "p3"]]),
    dot1qPvid: new Map([["1", 1], ["2", 10], ["3", 20]]), dot1qTpFdbPort: new Map([["1.80.62.170.0.0.10", 2], ["1.80.62.170.0.0.11", 3]]) };
  const rs = C.readDevice({ key: "s", kind: "switch", uplinks: ["p1"] }, tShared, Date.now(), new Map());
  T("shared learning is recognised without the FDB table too", rs.sightings.find((x) => x.mac === TA)?.vlan === 10 && rs.sightings.find((x) => x.mac === TB)?.vlan === 20, D(rs.sightings));
  const tIvl = { ...tShared, dot1qTpFdbPort: new Map([["10.80.62.170.0.0.10", 2], ["20.80.62.170.0.0.11", 3], ["20.80.62.170.0.0.1", 1]]) };
  const ri = C.readDevice({ key: "s", kind: "switch", uplinks: ["p1"] }, tIvl, Date.now(), new Map());
  T("one FDB per VLAN keeps the FDB's VLAN (also on the uplink)", ri.sightings.find((x) => x.mac === TU)?.vlan === 20 && ri.sightings.find((x) => x.mac === TA)?.vlan === 10);
  // a 64-bit counter that jumps beyond what the port can carry is a reset, not traffic
  const prevJ = new Map([["s#2", { at: Date.now() - 60000, in: 0n, out: 0n, bits: 64 }]]);
  const big = { ...tShared, ifHighSpeed: new Map([["2", 1000]]), ifHCInOctets: new Map([["2", 10n ** 12n]]), ifHCOutOctets: new Map([["2", 1000n]]) };
  const rj = C.readDevice({ key: "s", kind: "switch" }, big, Date.now(), prevJ);
  T("a counter jump faster than the port's speed is not shown as traffic", rj.ports.find((p) => p.ifIndex === 2)?.inBps === null);

  // ================================================================ 4. Ubiquiti UniFi: a switch on standard MIBs, and an access point with only IF-MIB
  const usw = await standin(USW, { name: "USW-24-PoE", objectId: "1.3.6.1.4.1.4413", community: "ro", descr: "USW-24-PoE, 6.6.55.15189, Linux 3.6.5",
    ifs: [{ index: 1, name: "Port 1" }, { index: 2, name: "Port 2", alias: "UAP lobby" }], bridge: bp(1, 2), pvid: [{ bp: 1, vlan: 1 }, { bp: 2, vlan: 1 }],
    vlans: [{ id: 1, name: "default" }, { id: 20, name: "Guests" }], fdb: [{ fdb: 20, mac: PH1, bp: 2 }, { fdb: 1, mac: UPL, bp: 1 }],
    lldpLoc: [{ num: 1, desc: "Port 1" }, { num: 2, desc: "Port 2" }], lldp: [{ local: 1, name: "UDM-Pro" }] });
  const uap = await standin(UAP, { name: "UAP-AC-Pro", objectId: "1.3.6.1.4.1.41112.1.6", community: "ro", descr: "UAP-AC-Pro-Gen2 6.6.77", ifx: false,
    ifs: [{ index: 2, name: "eth0", speed: 1000 }, { index: 5, name: "ath0", type: 71, speed: 300 }] });
  detail = [];
  const ru = await C.round({ reverseDns: false, devices: [sw("usw", USW), { key: "uap", kind: "ap", address: "127.0.0.1", snmp: { version: "2c", community: "ro", port: UAP, timeoutMs: 1500 } }] },
    snmp, new Map(), null, detail);
  T("a UniFi switch is known as Ubiquiti and read on the standard MIBs", ru.devices[0].vendor === "Ubiquiti" && client(ru, PH1)?.vlan === 20 && client(ru, PH1)?.ifIndex === 2, D(ru.devices[0]));
  T("a UniFi access point is known as Ubiquiti", ru.devices[1].vendor === "Ubiquiti" && ru.devices[1].up);
  T("without ifXTable, port names come from ifDescr and speeds from ifSpeed", portOf(ru, "uap", 2)?.name === "eth0" && portOf(ru, "uap", 2)?.speedMbps === 1000 && portOf(ru, "uap", 5)?.speedMbps === 300);
  T("an access point is not expected to share a MAC table or VLANs; without ifXTable its counters are 32-bit", D(ru.devices[1].gaps) === '["counters32"]', D(ru.devices[1].gaps));
  T("the UniFi switch, with LLDP, has nothing missing", D(ru.devices[0].gaps) === "[]", D(ru.devices[0].gaps));
  await usw.close(); await uap.close();

  // ================================================================ 5. Huawei without LLDP; and a switch that drops bulk requests
  const hw = await standin(HW, { name: "S5735", objectId: "1.3.6.1.4.1.2011.2.23.600", community: "ro",
    descr: "Huawei Versatile Routing Platform Software\r\nVRP (R) software, Version 5.170 (S5735 V200R021C10)",
    ifs: [{ index: 6, name: "GigabitEthernet0/0/1" }, { index: 7, name: "GigabitEthernet0/0/2" }], bridge: [{ bp: 1, ifIndex: 6 }, { bp: 2, ifIndex: 7 }],
    pvid: [{ bp: 1, vlan: 1 }, { bp: 2, vlan: 40 }], vlans: [{ id: 40, name: "CCTV" }], fdb: [{ fdb: 40, mac: CAM, bp: 2 }] });
  detail = [];
  const rh = await C.round({ reverseDns: false, devices: [sw("s5735", HW)] }, snmp, new Map(), null, detail);
  T("a Huawei is known as Huawei", rh.devices[0].vendor === "Huawei" && client(rh, CAM)?.vlan === 40);
  T("no LLDP and no uplinks set: reported as a gap", D(rh.devices[0].gaps) === '["neighbours"]', D(rh.devices[0].gaps));
  text = C.explain(detail);
  T("--check shows only the first line of a long description, and how to turn LLDP on", /Huawei\. Huawei Versatile Routing Platform Software\n/.test(text) && /lldp enable/.test(text), text);
  const rh2 = await C.round({ reverseDns: false, devices: [sw("s5735", HW, { uplinks: ["GigabitEthernet0/0/1"] })] }, snmp, new Map(), null);
  T("with its uplink set in the settings, nothing is missing", D(rh2.devices[0].gaps) === "[]" && portOf(rh2, "s5735", 6)?.uplink === true);
  await hw.close();

  const nb = await standin(NOBULK, { name: "old-sw", community: "ro", ifs: [{ index: 1, name: "p1" }, { index: 2, name: "p2" }], bridge: bp(1, 2),
    pvid: [{ bp: 1, vlan: 1 }, { bp: 2, vlan: 10 }], vlans: [{ id: 10, name: "Staff" }], fdb: [{ fdb: 10, mac: PC, bp: 2 }], noBulk: true });
  detail = [];
  const rn = await C.round({ reverseDns: false, devices: [sw("old-sw", NOBULK, { uplinks: ["p1"], snmp: { timeoutMs: 400 } })] }, snmp, new Map(), null, detail);
  T("a switch that drops bulk requests is still read in full, one row at a time", rn.devices[0].up && rn.ports.length === 2 && client(rn, PC)?.vlan === 10 && detail[0].r.bulk === false, D(rn.devices[0]));
  T("--check says it read one row at a time", /one row at a time/.test(C.explain(detail)));
  await nb.close();

  // ================================================================ 6. the router: invalid and multicast ARP entries are left out
  const rtr = await standin(RTR, { name: "edge", objectId: "1.3.6.1.4.1.14988.1", community: "ro", descr: "RouterOS RB5009", ifs: [{ index: 1, name: "ether1" }],
    arp: [{ ifIndex: 1, ip: "10.10.0.5", mac: PC }, { ifIndex: 1, ip: "10.10.0.6", mac: "3c:52:82:00:00:66", type: 2 }, { ifIndex: 1, ip: "224.0.0.251", mac: MCAST }] });
  const rr = await C.round({ reverseDns: false, devices: [{ key: "edge", kind: "router", address: "127.0.0.1", snmp: { version: "2c", community: "ro", port: RTR, timeoutMs: 1500 } }] }, snmp, new Map(), null);
  T("the router's address table gives IPs; invalid and multicast entries are left out", D(rr.clients.map((c) => c.ip)) === '["10.10.0.5"]' && rr.devices[0].vendor === "MikroTik", D(rr.clients));
  await rtr.close();
  T("a device that does not answer is explained in plain words", /NOT ANSWERING/.test(C.explain([{ dev: { name: "x", address: "10.0.0.9" }, r: { up: false, error: "Request timed out" }, d: null }])));

  // ================================================================ 7. the server keeps each device's brand and what it did not share
  server = spawn("node", ["--no-warnings", "server.js"], { env: { ...ENV, PORT: String(A) }, cwd: ROOT, stdio: "ignore" });
  await TD.waitReady(A);
  const admin = await dev("u_admin"), mgr = await dev("u_manager");
  let r = await call("POST", `${P}/network/collector`, { action: "password" }, admin);
  const password = r.j.password;
  T("an admin makes the collector password", r.s === 200 && typeof password === "string", `${r.s}`);
  const report = { version: C.VERSION, at: new Date().toISOString(), devices: [...rc.devices, ...rt1.devices, ...rh.devices], ports: [...rc.ports, ...rt1.ports, ...rh.ports],
    vlans: rc.vlans, clients: [...rc.clients, ...rt1.clients], links: [] };
  report.devices = report.devices.map((d) => (d.key === "s5735" ? { ...d, gaps: [...d.gaps, "made-up", "macs"] } : d));
  r = await C.send({ maikiUrl: `http://127.0.0.1:${A}`, property: "prop_kilimani" }, password, report).then(() => ({ ok: true }), (e) => ({ ok: false, e: e.message }));
  T("the report from three brands is accepted", r.ok, r.e || "");
  r = await call("GET", `${P}/network/devices`, null, mgr);
  const by = (k) => (r.j.devices || []).find((d) => d.key === k);
  T("each device keeps its brand", by("access-sw1")?.vendor === "Cisco" && by("tl-sg3428")?.vendor === "TP-Link" && by("s5735")?.vendor === "Huawei", D((r.j.devices || []).map((d) => [d.key, d.vendor])));
  T("and what it did not share; unknown codes are dropped", D(by("access-sw1")?.gaps) === "[]" && D(by("tl-sg3428")?.gaps) === '["counters32"]' && D(by("s5735")?.gaps) === '["macs","neighbours"]',
    D((r.j.devices || []).map((d) => [d.key, d.gaps])));
  T("the Cisco's devices are on their ports with their VLANs", (await call("GET", `${P}/network/clients?q=${encodeURIComponent(PH1)}`, null, mgr)).j.clients?.[0]?.vlan === 20);
  await new Promise((res) => { server.once("exit", res); server.kill(); setTimeout(res, 3000); });
  server = null;

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
