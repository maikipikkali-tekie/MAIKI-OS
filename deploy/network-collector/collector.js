#!/usr/bin/env node
// Maiki OS network collector: runs on the property's own box, inside its network. Every minute it reads the
// switches, router and access points over SNMP (any brand: Huawei, MikroTik, TP-Link, Cisco, Ubiquiti, ...) and
// times the internet links, then sends what it measured to the Maiki server, signed with the collector password.
// Equipment passwords (SNMP communities and v3 keys) stay in this box's settings file; they never go to Maiki.
//
// What it reads (standard MIBs only, so it works across brands):
//   SNMPv2-MIB   system name, description, uptime
//   IF-MIB       every port: name, description, up/down, speed, 64-bit traffic counters, errors
//   BRIDGE-MIB / Q-BRIDGE-MIB   VLAN names, each port's VLAN, and which device address (MAC) sits behind which port
//   IP-MIB       the router's address table: which IP address each MAC has
//   LLDP-MIB     neighbouring equipment, so ports that lead to other switches and access points count as uplinks
// Traffic per second is worked out here from two readings of the counters a minute apart.
//
// Settings: a JSON file (default /etc/maiki/network.json, or MAIKI_NETWORK_CONFIG). See network.example.json.
// The collector password goes in its own file (passwordFile), readable only by the service user.
//
// Run: npm install --omit=dev && node collector.js           (Node 18 or newer)
//      node collector.js --once --print                       one round, print the report instead of sending it
"use strict";
const fs = require("fs");
const net = require("net");
const dns = require("dns").promises;
const crypto = require("crypto");
const http = require("http");
const https = require("https");

const VERSION = "1.0.0";
const O = {
  sysDescr: "1.3.6.1.2.1.1.1.0", sysUpTime: "1.3.6.1.2.1.1.3.0", sysName: "1.3.6.1.2.1.1.5.0",
  ifDescr: "1.3.6.1.2.1.2.2.1.2", ifType: "1.3.6.1.2.1.2.2.1.3", ifOperStatus: "1.3.6.1.2.1.2.2.1.8",
  ifInErrors: "1.3.6.1.2.1.2.2.1.14", ifOutErrors: "1.3.6.1.2.1.2.2.1.20",
  ifName: "1.3.6.1.2.1.31.1.1.1.1", ifHCInOctets: "1.3.6.1.2.1.31.1.1.1.6", ifHCOutOctets: "1.3.6.1.2.1.31.1.1.1.10",
  ifHighSpeed: "1.3.6.1.2.1.31.1.1.1.15", ifAlias: "1.3.6.1.2.1.31.1.1.1.18",
  dot1dBasePortIfIndex: "1.3.6.1.2.1.17.1.4.1.2", dot1dTpFdbPort: "1.3.6.1.2.1.17.4.3.1.2", dot1dTpFdbStatus: "1.3.6.1.2.1.17.4.3.1.3",
  dot1qTpFdbPort: "1.3.6.1.2.1.17.7.1.2.2.1.2", dot1qTpFdbStatus: "1.3.6.1.2.1.17.7.1.2.2.1.3",
  dot1qVlanStaticName: "1.3.6.1.2.1.17.7.1.4.3.1.1", dot1qPvid: "1.3.6.1.2.1.17.7.1.4.5.1.1",
  ipNetToMediaPhysAddress: "1.3.6.1.2.1.4.22.1.2", ipNetToPhysicalPhysAddress: "1.3.6.1.2.1.4.35.1.4",
  lldpLocPortId: "1.0.8802.1.1.2.1.3.7.1.3", lldpLocPortDesc: "1.0.8802.1.1.2.1.3.7.1.4", lldpRemSysName: "1.0.8802.1.1.2.1.4.1.1.9",
};
// Ports worth showing: Ethernet and Wi-Fi radios, not loopbacks, tunnels or the switch's own VLAN interfaces.
const PORT_TYPES = new Set([6, 7, 26, 62, 69, 71, 117, 161]); // ethernet kinds, 802.11, LAG (161)
const FDB_LEARNED = 3;

// ------------------------------------------------------------------ reading values
const oidTail = (oid, base) => (oid.startsWith(base + ".") ? oid.slice(base.length + 1) : null);
const asText = (v) => (Buffer.isBuffer(v) ? v.toString("utf8").replace(/\u0000+$/, "") : v == null ? "" : String(v));
const asNum = (v) => (Buffer.isBuffer(v) ? (v.length <= 6 ? v.readUIntBE(0, v.length || 1) : Number(v.readBigUInt64BE(Math.max(0, v.length - 8)))) : typeof v === "bigint" ? Number(v) : Number(v));
const macOf = (v) => {
  if (Buffer.isBuffer(v)) return v.length === 6 ? [...v].map((b) => b.toString(16).padStart(2, "0")).join(":") : null;
  const h = String(v || "").toLowerCase().replace(/[^0-9a-f]/g, "");
  return h.length === 12 ? h.match(/../g).join(":") : null;
};
const macFromOidParts = (parts) => (parts.length === 6 && parts.every((x) => x >= 0 && x <= 255) ? parts.map((b) => b.toString(16).padStart(2, "0")).join(":") : null);
/** 64-bit counters as BigInt, so a busy 10 Gbit/s port never loses precision. */
const big = (v) => {
  if (v == null) return null;
  if (typeof v === "bigint") return v;
  if (Buffer.isBuffer(v)) { let x = 0n; for (const b of v) x = (x << 8n) | BigInt(b); return x; }
  const n = Number(v); return Number.isFinite(n) ? BigInt(Math.trunc(n)) : null;
};

// ------------------------------------------------------------------ turning tables into a report (no SNMP here: tested on its own)
/**
 * One device's tables (each a Map of index -> value) into ports, VLANs and address sightings.
 * prev: the counters from the previous round (Map key -> { at, in, out }), updated in place.
 */
function readDevice(dev, t, at, prev) {
  const ports = [];
  const types = t.ifType || new Map();
  const bridge = new Map(); // bridge port -> ifIndex
  for (const [bp, ifi] of t.dot1dBasePortIfIndex || []) bridge.set(Number(bp), Number(asNum(ifi)));
  const pvidByIf = new Map();
  for (const [bp, v] of t.dot1qPvid || []) { const ifi = bridge.get(Number(bp)) ?? Number(bp); pvidByIf.set(ifi, Number(asNum(v))); }
  // LLDP: which local ports have a neighbour (local port number -> its description/id -> our port)
  const neighbours = new Map();
  const locDesc = new Map([...(t.lldpLocPortDesc || [])].map(([k, v]) => [Number(k), asText(v)]));
  const locId = new Map([...(t.lldpLocPortId || [])].map(([k, v]) => [Number(k), asText(v)]));
  for (const [idx, v] of t.lldpRemSysName || []) {
    const local = Number(String(idx).split(".")[1]);
    if (Number.isFinite(local)) neighbours.set(local, asText(v) || "neighbour");
  }
  const names = new Map([...(t.ifName || [])].map(([k, v]) => [Number(k), asText(v)]));
  const descrs = new Map([...(t.ifDescr || [])].map(([k, v]) => [Number(k), asText(v)]));
  const lldpIf = new Map(); // ifIndex -> neighbour
  for (const [local, who] of neighbours) {
    const label = locDesc.get(local) || locId.get(local) || "";
    let ifi = null;
    for (const [k, n] of names) if (label && (n === label || descrs.get(k) === label)) { ifi = k; break; }
    if (ifi == null) for (const [k, d] of descrs) if (label && d === label) { ifi = k; break; }
    if (ifi == null && (names.has(local) || descrs.has(local))) ifi = local;
    if (ifi == null && bridge.has(local)) ifi = bridge.get(local);
    if (ifi != null) lldpIf.set(ifi, who);
  }
  const indexes = new Set([...(t.ifOperStatus || new Map()).keys()].map(Number));
  for (const ifi of indexes) {
    const type = Number(asNum(types.get(String(ifi)) ?? types.get(ifi) ?? 6));
    if (!PORT_TYPES.has(type)) continue;
    const get = (k) => (t[k] ? t[k].get(String(ifi)) ?? t[k].get(ifi) : undefined);
    const inC = big(get("ifHCInOctets")), outC = big(get("ifHCOutOctets"));
    const key = dev.key + "#" + ifi, p = prev.get(key);
    let inBps = null, outBps = null;
    if (p && inC != null && outC != null && at > p.at) {
      const secs = (at - p.at) / 1000;
      // counters only go up; a smaller value means the device restarted (or the counter wrapped): skip one round
      if (inC >= p.in && outC >= p.out) { inBps = Math.round(Number((inC - p.in) * 8n) / secs); outBps = Math.round(Number((outC - p.out) * 8n) / secs); }
    }
    if (inC != null && outC != null) prev.set(key, { at, in: inC, out: outC });
    const speed = get("ifHighSpeed");
    ports.push({ device: dev.key, ifIndex: ifi, name: asText(get("ifName")) || asText(get("ifDescr")) || `port ${ifi}`, alias: asText(get("ifAlias")),
      up: Number(asNum(get("ifOperStatus"))) === 1, speedMbps: speed == null ? null : Number(asNum(speed)) || null, vlan: pvidByIf.get(ifi) || null,
      uplink: lldpIf.has(ifi) || (dev.uplinks || []).includes(asText(get("ifName"))), neighbor: lldpIf.get(ifi) || "",
      inBps, outBps, inErrors: get("ifInErrors") == null ? null : Number(asNum(get("ifInErrors"))), outErrors: get("ifOutErrors") == null ? null : Number(asNum(get("ifOutErrors"))) });
  }
  // VLAN names
  const vlans = [];
  for (const [id, name] of t.dot1qVlanStaticName || []) vlans.push({ id: Number(id), name: asText(name) });
  // MAC sightings: (mac, vlan, ifIndex). Q-BRIDGE first (it knows the VLAN), plain BRIDGE as a fallback.
  const sightings = [];
  const learned = (status, idx) => status == null || Number(asNum(status.get(idx))) === FDB_LEARNED || status.get(idx) == null;
  for (const [idx, bp] of t.dot1qTpFdbPort || []) {
    const parts = String(idx).split(".").map(Number);
    const mac = macFromOidParts(parts.slice(1));
    if (!mac || !learned(t.dot1qTpFdbStatus, idx)) continue;
    const ifi = bridge.get(Number(asNum(bp))) ?? Number(asNum(bp));
    sightings.push({ mac, vlan: parts[0] >= 1 && parts[0] <= 4094 ? parts[0] : pvidByIf.get(ifi) || null, device: dev.key, ifIndex: ifi });
  }
  if (!sightings.length) for (const [idx, bp] of t.dot1dTpFdbPort || []) {
    const mac = macFromOidParts(String(idx).split(".").map(Number));
    if (!mac || !learned(t.dot1dTpFdbStatus, idx)) continue;
    const ifi = bridge.get(Number(asNum(bp))) ?? Number(asNum(bp));
    sightings.push({ mac, vlan: pvidByIf.get(ifi) || null, device: dev.key, ifIndex: ifi });
  }
  // ARP: MAC -> IP (IPv4 table; the newer table as well where the router has it)
  const arp = [];
  for (const [idx, v] of t.ipNetToMediaPhysAddress || []) {
    const parts = String(idx).split(".");
    const ip = parts.slice(1).join("."), mac = macOf(v);
    if (mac && net.isIPv4(ip)) arp.push({ mac, ip });
  }
  for (const [idx, v] of t.ipNetToPhysicalPhysAddress || []) {
    const parts = String(idx).split(".").map(Number); // ifIndex.addrType.len.addr...
    if (parts[1] !== 1 || parts[2] !== 4) continue; // IPv4 only here
    const ip = parts.slice(3, 7).join("."), mac = macOf(v);
    if (mac && net.isIPv4(ip)) arp.push({ mac, ip });
  }
  return { ports, vlans, sightings, arp };
}

/**
 * Places every device on one port: of all the ports a MAC was seen behind, the one that is not an uplink and has the
 * fewest other devices (the edge of the network). A MAC only seen on uplinks is still listed, without a port.
 */
function placeClients(ports, sightings, arp, names = new Map(), oui = null) {
  const portKey = (d, i) => d + "#" + i;
  const portBy = new Map(ports.map((p) => [portKey(p.device, p.ifIndex), p]));
  const perPort = new Map();
  for (const s of sightings) perPort.set(portKey(s.device, s.ifIndex), (perPort.get(portKey(s.device, s.ifIndex)) || 0) + 1);
  const byMac = new Map();
  for (const s of sightings) {
    const p = portBy.get(portKey(s.device, s.ifIndex));
    const score = (p && p.uplink ? 1e6 : 0) + (perPort.get(portKey(s.device, s.ifIndex)) || 0);
    const best = byMac.get(s.mac);
    if (!best || score < best.score) byMac.set(s.mac, { ...s, score, edge: !!p && !p.uplink });
  }
  const ipOf = new Map(arp.map((a) => [a.mac, a.ip]));
  for (const a of arp) if (!byMac.has(a.mac)) byMac.set(a.mac, { mac: a.mac, vlan: null, device: null, ifIndex: null, edge: false });
  return [...byMac.values()].map((c) => ({
    mac: c.mac, ip: ipOf.get(c.mac) || "", hostname: names.get(ipOf.get(c.mac)) || "", vendor: oui ? oui.get(c.mac.replace(/:/g, "").slice(0, 6).toUpperCase()) || "" : "",
    vlan: c.vlan, device: c.edge ? c.device : null, ifIndex: c.edge ? c.ifIndex : null }));
}

/** The IEEE vendor list, if the box has it (Debian/Ubuntu: apt install ieee-data). MAC prefix -> company. */
function loadOui(file) {
  try {
    const m = new Map();
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const x = /^([0-9A-F]{2})-([0-9A-F]{2})-([0-9A-F]{2})\s+\(hex\)\s+(.+)$/.exec(line.trim());
      if (x) m.set(x[1] + x[2] + x[3], x[4].trim().slice(0, 80));
    }
    return m.size ? m : null;
  } catch { return null; }
}

// ------------------------------------------------------------------ SNMP
function session(snmp, dev) {
  const s = dev.snmp || {};
  const opts = { port: s.port || 161, retries: 1, timeout: s.timeoutMs || 3000, version: s.version === "1" ? snmp.Version1 : snmp.Version2c, idBitsSize: 32 };
  if (String(s.version) === "3") {
    const level = s.privKey ? snmp.SecurityLevel.authPriv : s.authKey ? snmp.SecurityLevel.authNoPriv : snmp.SecurityLevel.noAuthNoPriv;
    const user = { name: s.user, level, authProtocol: snmp.AuthProtocols[String(s.authProtocol || "sha").toLowerCase()] || snmp.AuthProtocols.sha,
      authKey: s.authKey, privProtocol: snmp.PrivProtocols[String(s.privProtocol || "aes").toLowerCase()] || snmp.PrivProtocols.aes, privKey: s.privKey };
    return snmp.createV3Session(dev.address, user, { ...opts, version: snmp.Version3 });
  }
  return snmp.createSession(dev.address, s.community || "public", opts);
}
const getScalars = (sess, oids) => new Promise((res, rej) => sess.get(oids, (e, vbs) => (e ? rej(e) : res(vbs))));
function walk(snmp, sess, base, max = 20000) {
  return new Promise((res) => {
    const out = new Map();
    const feed = (vbs) => { for (const vb of vbs) { if (snmp.isVarbindError(vb)) continue; const k = oidTail(vb.oid, base); if (k != null && out.size < max) out.set(k, vb.value); } };
    // GETBULK where the device speaks v2c/v3, plain walk on v1
    const fn = sess.version === snmp.Version1 ? sess.walk.bind(sess) : sess.subtree.bind(sess);
    fn(base, 20, feed, () => res(out)); // a table the device does not have is just empty
  });
}
async function pollDevice(snmp, dev) {
  const sess = session(snmp, dev);
  try {
    const vbs = await getScalars(sess, [O.sysName, O.sysDescr, O.sysUpTime]);
    const val = (i) => (snmp.isVarbindError(vbs[i]) ? null : vbs[i].value);
    const t = {};
    for (const k of ["ifDescr", "ifType", "ifOperStatus", "ifInErrors", "ifOutErrors", "ifName", "ifHCInOctets", "ifHCOutOctets", "ifHighSpeed", "ifAlias",
      "dot1dBasePortIfIndex", "dot1qPvid", "dot1qVlanStaticName", "dot1qTpFdbPort", "dot1qTpFdbStatus", "lldpLocPortId", "lldpLocPortDesc", "lldpRemSysName"]) t[k] = await walk(snmp, sess, O[k]);
    if (!t.dot1qTpFdbPort.size) { t.dot1dTpFdbPort = await walk(snmp, sess, O.dot1dTpFdbPort); t.dot1dTpFdbStatus = await walk(snmp, sess, O.dot1dTpFdbStatus); }
    if (dev.kind === "router" || dev.kind === "firewall" || dev.arp) { t.ipNetToMediaPhysAddress = await walk(snmp, sess, O.ipNetToMediaPhysAddress); t.ipNetToPhysicalPhysAddress = await walk(snmp, sess, O.ipNetToPhysicalPhysAddress); }
    return { up: true, name: asText(val(0)), description: asText(val(1)).slice(0, 200), uptimeS: val(2) == null ? null : Math.floor(Number(val(2)) / 100), tables: t };
  } catch (e) {
    return { up: false, error: String((e && e.message) || e).slice(0, 200) };
  } finally {
    try { sess.close(); } catch { /* already closed */ }
  }
}

// ------------------------------------------------------------------ internet links: timed connections out
function tcpTime(host, port, timeoutMs, localAddress) {
  return new Promise((res) => {
    const t0 = process.hrtime.bigint();
    // localAddress sends the connection out of that link's own interface, so each line is timed on its own
    const s = net.connect({ host, port, timeout: timeoutMs, ...(localAddress ? { localAddress } : {}) });
    const done = (ok) => { s.destroy(); res(ok ? Number(process.hrtime.bigint() - t0) / 1e6 : null); };
    s.once("connect", () => done(true)); s.once("timeout", () => done(false)); s.once("error", () => done(false));
  });
}
/** Five timed connections through the link (bind to its local address when given). Latency in ms, loss in %. */
async function probeLink(l) {
  const [host, port] = String(l.target || "1.1.1.1:443").split(":");
  const times = [];
  for (let i = 0; i < 5; i++) times.push(await tcpTime(host, Number(port) || 443, 2000, l.localAddress));
  const ok = times.filter((x) => x != null);
  return { latencyMs: ok.length ? Math.round(ok.reduce((a, b) => a + b, 0) / ok.length) : null, lossPct: Math.round(((times.length - ok.length) / times.length) * 1000) / 10 };
}

// ------------------------------------------------------------------ one round
async function round(cfg, snmp, prev, oui) {
  const at = Date.now();
  const devices = [], ports = [], vlans = new Map(), sightings = [], arp = [];
  for (const dev of cfg.devices || []) {
    const r = await pollDevice(snmp, dev);
    devices.push({ key: dev.key || dev.address, name: dev.name || r.name || dev.address, kind: dev.kind || "other", address: dev.address,
      description: r.description || "", uptimeS: r.uptimeS ?? null, up: r.up, error: r.error || "" });
    if (!r.up) continue;
    const d = readDevice({ ...dev, key: dev.key || dev.address }, r.tables, at, prev);
    ports.push(...d.ports); sightings.push(...d.sightings); arp.push(...d.arp);
    for (const v of d.vlans) if (!vlans.has(v.id) || (!vlans.get(v.id) && v.name)) vlans.set(v.id, v.name);
  }
  // names: from the settings first, then reverse DNS (the router's or the property's DNS) when allowed
  const names = new Map(Object.entries(cfg.names || {}));
  if (cfg.reverseDns !== false) {
    const ips = [...new Set(arp.map((a) => a.ip))].filter((ip) => !names.has(ip)).slice(0, 500);
    await Promise.all(ips.map(async (ip) => { try { const n = await Promise.race([dns.reverse(ip), new Promise((_, no) => setTimeout(() => no(new Error("slow")), 1500))]); if (n && n[0]) names.set(ip, n[0]); } catch { /* no name */ } }));
  }
  const clients = placeClients(ports, sightings, arp, names, oui);
  // links: timed connections, and the traffic on the router port that leads to each link
  const links = [];
  for (const l of cfg.links || []) {
    const p = await probeLink(l);
    const port = ports.find((x) => x.device === l.device && (x.name === l.port || String(x.ifIndex) === String(l.port)));
    links.push({ linkId: l.linkId, ...p, downMbps: port && port.inBps != null ? Math.round(port.inBps / 1e5) / 10 : null, upMbps: port && port.outBps != null ? Math.round(port.outBps / 1e5) / 10 : null });
  }
  return { version: VERSION, at: new Date(at).toISOString(), devices, ports, vlans: [...vlans].map(([id, name]) => ({ id, name })), clients, links };
}

// ------------------------------------------------------------------ sending
function send(cfg, password, body) {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac("sha256", password).update(`${ts}.${raw}`).digest("hex");
  const u = new URL(`/v1/network/collector/${encodeURIComponent(cfg.property)}/report`, cfg.maikiUrl);
  const lib = u.protocol === "https:" ? https : http;
  return new Promise((res, rej) => {
    const r = lib.request(u, { method: "POST", timeout: 20000, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(raw), "x-maiki-timestamp": ts, "x-maiki-signature": sig } },
      (x) => { let b = ""; x.on("data", (c) => (b += c)); x.on("end", () => (x.statusCode === 200 ? res(b) : rej(new Error(`Maiki answered ${x.statusCode}: ${b.slice(0, 200)}`)))); });
    r.on("timeout", () => r.destroy(new Error("Maiki did not answer in 20 s")));
    r.on("error", rej); r.end(raw);
  });
}

function loadConfig(file) {
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!/^https?:\/\//.test(cfg.maikiUrl || "") || !/^[A-Za-z0-9_-]+$/.test(cfg.property || "")) throw new Error("set maikiUrl and property in " + file);
  if (!Array.isArray(cfg.devices) || !cfg.devices.length) throw new Error("list the switches, router and access points under devices in " + file);
  return cfg;
}

async function main() {
  const args = process.argv.slice(2);
  const file = process.env.MAIKI_NETWORK_CONFIG || "/etc/maiki/network.json";
  const cfg = loadConfig(file);
  const password = args.includes("--print") ? "" : fs.readFileSync(cfg.passwordFile || "/etc/maiki/network-password", "utf8").trim();
  if (!args.includes("--print") && password.length < 16) throw new Error("the collector password file is empty or too short");
  const snmp = require("net-snmp");
  const oui = loadOui(cfg.ouiFile || "/usr/share/ieee-data/oui.txt");
  const prev = new Map();
  const every = Math.max(30, Number(cfg.intervalSec) || 60) * 1000;
  // the first round only takes the counters (traffic needs two readings), the next one a minute later sends rates too
  const once = async () => {
    const report = await round(cfg, snmp, prev, oui);
    if (args.includes("--print")) { console.log(JSON.stringify(report, null, 2)); return; }
    try { await send(cfg, password, report); console.log(`${report.at} sent: ${report.devices.length} devices (${report.devices.filter((d) => !d.up).length} not answering), ${report.ports.length} ports, ${report.clients.length} on the network`); }
    catch (e) { console.error(`${report.at} not sent: ${e.message}`); }
  };
  await once();
  if (args.includes("--once")) return;
  setInterval(() => once().catch((e) => console.error("round failed:", e.message)), every);
}

module.exports = { readDevice, placeClients, loadOui, round, send, probeLink, O, VERSION };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
