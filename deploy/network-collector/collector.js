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
// Where a brand does it differently, it falls back by itself:
//   Cisco IOS    VLANs from CISCO-VTP-MIB, port VLANs from CISCO-VLAN-MEMBERSHIP-MIB (access) and the trunk's native VLAN,
//                the MAC table per VLAN (community@VLAN on v2c, context vlan-N on v3), neighbours from CDP
//   no 64-bit counters (SNMP v1, older TP-Link and others): the 32-bit ones, with wrap-around counted
//   one MAC table shared by all VLANs: each device gets its port's VLAN, not the table's number
//   equipment that drops bulk requests: reads one row at a time
//   MikroTik     neighbours from MIKROTIK-MIB (MNDP, LLDP and CDP all in one table), Wi-Fi clients of its access points
//                (local radios and CAPsMAN) with signal strength and their own traffic, temperature from its gauges
// Health on any brand that shares HOST-RESOURCES-MIB: CPU load and memory in use.
// node collector.js --discover          lists the MikroTik devices on this network (they announce themselves, MNDP)
// node collector.js --mikrotik-setup <address>   prints the RouterOS commands that let this box read a MikroTik
// node collector.js --check  lists, per device, what it shares and how to turn on what it doesn't.
// Traffic per second is worked out here from two readings of the counters a minute apart.
//
// Settings: a JSON file (default /etc/maiki/network.json, or MAIKI_NETWORK_CONFIG). See network.example.json.
// The collector password goes in its own file (passwordFile), readable only by the service user.
//
// Run: npm install --omit=dev && node collector.js           (Node 18 or newer)
//      node collector.js --once --print                       one round, print the report instead of sending it
//      node collector.js --check                              read every device once and explain what each one shares
"use strict";
const fs = require("fs");
const net = require("net");
const dns = require("dns").promises;
const crypto = require("crypto");
const http = require("http");
const https = require("https");
const os = require("os");

const VERSION = "1.3.0";
// This machine's id, sent with every report: Maiki refuses a second machine reporting with the same password while
// this one still does (a copied password). From the system's machine id, else the host name and network card.
function boxId() {
  let seed = "";
  for (const f of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) { try { seed = fs.readFileSync(f, "utf8").trim(); } catch { /* not Linux */ } if (seed) break; }
  if (!seed) seed = os.hostname() + "|" + (Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal && i.mac && !/^(00:){5}00$/.test(i.mac)).map((i) => i.mac).sort()[0] || "");
  return crypto.createHash("sha256").update("maiki-box|" + seed).digest("hex").slice(0, 32);
}
const O = {
  sysDescr: "1.3.6.1.2.1.1.1.0", sysObjectID: "1.3.6.1.2.1.1.2.0", sysUpTime: "1.3.6.1.2.1.1.3.0", sysName: "1.3.6.1.2.1.1.5.0",
  ifDescr: "1.3.6.1.2.1.2.2.1.2", ifType: "1.3.6.1.2.1.2.2.1.3", ifOperStatus: "1.3.6.1.2.1.2.2.1.8",
  ifSpeed: "1.3.6.1.2.1.2.2.1.5", ifInOctets: "1.3.6.1.2.1.2.2.1.10", ifOutOctets: "1.3.6.1.2.1.2.2.1.16",
  ifInErrors: "1.3.6.1.2.1.2.2.1.14", ifOutErrors: "1.3.6.1.2.1.2.2.1.20",
  ifName: "1.3.6.1.2.1.31.1.1.1.1", ifHCInOctets: "1.3.6.1.2.1.31.1.1.1.6", ifHCOutOctets: "1.3.6.1.2.1.31.1.1.1.10",
  ifHighSpeed: "1.3.6.1.2.1.31.1.1.1.15", ifAlias: "1.3.6.1.2.1.31.1.1.1.18",
  dot1dBasePortIfIndex: "1.3.6.1.2.1.17.1.4.1.2", dot1dTpFdbPort: "1.3.6.1.2.1.17.4.3.1.2", dot1dTpFdbStatus: "1.3.6.1.2.1.17.4.3.1.3",
  dot1qTpFdbPort: "1.3.6.1.2.1.17.7.1.2.2.1.2", dot1qTpFdbStatus: "1.3.6.1.2.1.17.7.1.2.2.1.3",
  dot1qVlanStaticName: "1.3.6.1.2.1.17.7.1.4.3.1.1", dot1qPvid: "1.3.6.1.2.1.17.7.1.4.5.1.1", dot1qVlanFdbId: "1.3.6.1.2.1.17.7.1.4.2.1.3",
  ipNetToMediaPhysAddress: "1.3.6.1.2.1.4.22.1.2", ipNetToMediaType: "1.3.6.1.2.1.4.22.1.4", ipNetToPhysicalPhysAddress: "1.3.6.1.2.1.4.35.1.4",
  lldpLocPortId: "1.0.8802.1.1.2.1.3.7.1.3", lldpLocPortDesc: "1.0.8802.1.1.2.1.3.7.1.4", lldpRemSysName: "1.0.8802.1.1.2.1.4.1.1.9",
  // Cisco IOS / IOS-XE, which mostly do not publish Q-BRIDGE-MIB
  vtpVlanState: "1.3.6.1.4.1.9.9.46.1.3.1.1.2", vtpVlanName: "1.3.6.1.4.1.9.9.46.1.3.1.1.4", vmVlan: "1.3.6.1.4.1.9.9.68.1.2.2.1.2",
  vlanTrunkPortNativeVlan: "1.3.6.1.4.1.9.9.46.1.6.1.1.5", vlanTrunkPortDynamicStatus: "1.3.6.1.4.1.9.9.46.1.6.1.1.14", cdpCacheDeviceId: "1.3.6.1.4.1.9.9.23.1.2.1.1.6",
  cdpCacheAddressType: "1.3.6.1.4.1.9.9.23.1.2.1.1.3", cdpCacheAddress: "1.3.6.1.4.1.9.9.23.1.2.1.1.4",
  // HOST-RESOURCES-MIB: CPU load per processor, and memory (the storage row whose type is hrStorageRam)
  hrProcessorLoad: "1.3.6.1.2.1.25.3.3.1.2", hrStorageType: "1.3.6.1.2.1.25.2.3.1.2", hrStorageAllocationUnits: "1.3.6.1.2.1.25.2.3.1.4",
  hrStorageSize: "1.3.6.1.2.1.25.2.3.1.5", hrStorageUsed: "1.3.6.1.2.1.25.2.3.1.6",
  // MikroTik RouterOS (MIKROTIK-MIB)
  mtxrNeighborIpAddress: "1.3.6.1.4.1.14988.1.1.11.1.1.2", mtxrNeighborIdentity: "1.3.6.1.4.1.14988.1.1.11.1.1.6", mtxrNeighborInterfaceID: "1.3.6.1.4.1.14988.1.1.11.1.1.8",
  mtxrWlRtabStrength: "1.3.6.1.4.1.14988.1.1.1.2.1.3", mtxrWlRtabTxBytes: "1.3.6.1.4.1.14988.1.1.1.2.1.4", mtxrWlRtabRxBytes: "1.3.6.1.4.1.14988.1.1.1.2.1.5",
  mtxrWlCMRtabTxBytes: "1.3.6.1.4.1.14988.1.1.1.5.1.4", mtxrWlCMRtabRxBytes: "1.3.6.1.4.1.14988.1.1.1.5.1.5", mtxrWlCMRtabRxStrength: "1.3.6.1.4.1.14988.1.1.1.5.1.11",
  mtxrGaugeName: "1.3.6.1.4.1.14988.1.1.3.100.1.2", mtxrGaugeValue: "1.3.6.1.4.1.14988.1.1.3.100.1.3", mtxrGaugeUnit: "1.3.6.1.4.1.14988.1.1.3.100.1.4",
  mtxrHlTemperature: "1.3.6.1.4.1.14988.1.1.3.10.0",
};
const HR_STORAGE_RAM = "1.3.6.1.2.1.25.2.1.2";
const CISCO_RESERVED = (v) => v >= 1002 && v <= 1005; // the old FDDI / Token Ring VLANs every Cisco lists

// ------------------------------------------------------------------ which brand: the description first, then the maker's number in sysObjectID
const ENTERPRISES = { 9: "Cisco", 11: "HPE", 171: "D-Link", 890: "Zyxel", 1916: "Extreme", 2011: "Huawei", 2636: "Juniper", 4526: "Netgear",
  6486: "Alcatel-Lucent", 11863: "TP-Link", 12356: "Fortinet", 14823: "Aruba", 14988: "MikroTik", 25506: "H3C", 41112: "Ubiquiti" };
const DESCR_BRANDS = [[/ubiquiti|unifi|edgeswitch|edgeos|edgerouter|\bus[wgx]-|\buap\b|\budm\b/i, "Ubiquiti"], [/tp-?link|jetstream|omada/i, "TP-Link"],
  [/cisco|catalyst|ios-xe|nx-os/i, "Cisco"], [/huawei|\bvrp\b/i, "Huawei"], [/mikrotik|routeros/i, "MikroTik"], [/aruba/i, "Aruba"], [/juniper|junos/i, "Juniper"],
  [/fortigate|fortios/i, "Fortinet"], [/netgear/i, "Netgear"], [/d-link/i, "D-Link"], [/zyxel/i, "Zyxel"], [/ruijie/i, "Ruijie"], [/h3c|comware/i, "H3C"]];
function vendorOf(objectId, descr) {
  for (const [re, name] of DESCR_BRANDS) if (re.test(descr || "")) return name;
  const m = /^\.?1\.3\.6\.1\.4\.1\.(\d+)(\.|$)/.exec(String(objectId || ""));
  return m ? ENTERPRISES[m[1]] || "" : "";
}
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
const ipOf = (v) => (Buffer.isBuffer(v) && v.length === 4 ? [...v].join(".") : net.isIPv4(String(v || "")) ? String(v) : "");
const macFromOidParts = (parts) => (parts.length === 6 && parts.every((x) => x >= 0 && x <= 255) ? parts.map((b) => b.toString(16).padStart(2, "0")).join(":") : null);
/** A real device's address: not empty, not multicast or broadcast (the lowest bit of the first byte). */
const unicast = (mac) => !!mac && mac !== "00:00:00:00:00:00" && (parseInt(mac.slice(0, 2), 16) & 1) === 0;
/** 64-bit counters as BigInt, so a busy 10 Gbit/s port never loses precision. */
const big = (v) => {
  if (v == null) return null;
  if (typeof v === "bigint") return v;
  if (Buffer.isBuffer(v)) { let x = 0n; for (const b of v) x = (x << 8n) | BigInt(b); return x; }
  const n = Number(v); return Number.isFinite(n) ? BigInt(Math.trunc(n)) : null;
};

// ------------------------------------------------------------------ turning tables into a report (no SNMP here: tested on its own)
/**
 * One device's tables (each a Map of index -> value) into ports, VLANs, address sightings and what it did not share.
 * prev: the counters from the previous round (Map key -> { at, in, out, bits }), updated in place.
 */
function readDevice(dev, t, at, prev) {
  const ports = [];
  const types = t.ifType || new Map();
  const get = (k, i) => (t[k] ? t[k].get(String(i)) ?? t[k].get(i) : undefined);
  const bridge = new Map(); // bridge port -> ifIndex
  for (const [bp, ifi] of t.dot1dBasePortIfIndex || []) bridge.set(Number(bp), Number(asNum(ifi)));
  const ifOfBp = (bp) => bridge.get(Number(bp)) ?? Number(bp); // a few switches number bridge ports as their ifIndex and leave the table out
  // each port's VLAN: Q-BRIDGE (by bridge port); on Cisco the access VLAN, or a trunk's native VLAN
  const pvidByIf = new Map();
  for (const [bp, v] of t.dot1qPvid || []) pvidByIf.set(ifOfBp(bp), Number(asNum(v)));
  if (!pvidByIf.size) {
    for (const [ifi, v] of t.vmVlan || []) { const n = Number(asNum(v)); if (n >= 1 && n <= 4094) pvidByIf.set(Number(ifi), n); }
    for (const [ifi, st] of t.vlanTrunkPortDynamicStatus || []) {
      if (Number(asNum(st)) !== 1) continue; // 1 = trunking
      const n = Number(asNum(get("vlanTrunkPortNativeVlan", ifi)));
      if (n >= 1 && n <= 4094) pvidByIf.set(Number(ifi), n);
    }
  }
  // neighbours (LLDP, and CDP on Cisco): the ports that lead to other equipment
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
  const neighbourAddr = new Map(); // ifIndex -> the neighbour's IP address, where the device gives it
  for (const [idx, v] of t.cdpCacheDeviceId || []) { // index: ifIndex.deviceIndex
    const ifi = Number(String(idx).split(".")[0]);
    if (!Number.isFinite(ifi) || lldpIf.has(ifi)) continue;
    lldpIf.set(ifi, asText(v) || "neighbour");
    const a = get("cdpCacheAddress", idx);
    if (Buffer.isBuffer(a) && a.length === 4 && Number(asNum(get("cdpCacheAddressType", idx) ?? 1)) === 1) neighbourAddr.set(ifi, [...a].join("."));
  }
  // MikroTik: one table for everything its discovery heard (MNDP, LLDP, CDP), with the neighbour's own name and address
  for (const [idx, v] of t.mtxrNeighborIdentity || []) {
    const ifi = Number(asNum(get("mtxrNeighborInterfaceID", idx)));
    if (!Number.isFinite(ifi) || lldpIf.has(ifi)) continue;
    lldpIf.set(ifi, asText(v) || "neighbour");
    const ip = ipOf(get("mtxrNeighborIpAddress", idx));
    if (ip && ip !== "0.0.0.0") neighbourAddr.set(ifi, ip);
  }
  // the settings can name what a port leads to, for equipment that has no LLDP or CDP
  for (const [portName, who] of Object.entries(dev.neighbours || {})) {
    for (const [k, n] of names) if (n === portName || descrs.get(k) === portName) { lldpIf.set(k, String(who)); break; }
  }
  let counters32 = false;
  const indexes = new Set([...(t.ifOperStatus || new Map()).keys()].map(Number));
  for (const ifi of indexes) {
    const type = Number(asNum(types.get(String(ifi)) ?? types.get(ifi) ?? 6));
    if (!PORT_TYPES.has(type)) continue;
    let inC = big(get("ifHCInOctets", ifi)), outC = big(get("ifHCOutOctets", ifi)), bits = 64;
    const in32 = big(get("ifInOctets", ifi)), out32 = big(get("ifOutOctets", ifi));
    // no 64-bit counters (SNMP v1, older switches), or ones that always read zero: the 32-bit counters instead
    if ((inC == null || outC == null || (inC === 0n && outC === 0n && (in32 || out32))) && in32 != null && out32 != null) { inC = in32; outC = out32; bits = 32; counters32 = true; }
    const hi = get("ifHighSpeed", ifi), lo = get("ifSpeed", ifi);
    const speedMbps = hi != null && Number(asNum(hi)) > 0 ? Number(asNum(hi)) : lo != null && Number(asNum(lo)) > 0 && Number(asNum(lo)) < 4294967295 ? Math.round(Number(asNum(lo)) / 1e6) || null : null;
    const key = dev.key + "#" + ifi, p = prev.get(key);
    let inBps = null, outBps = null;
    if (p && inC != null && outC != null && at > p.at && p.bits === bits) {
      const secs = (at - p.at) / 1000;
      // counters only go up; a 32-bit one wraps at 2^32, a 64-bit one going down means the device restarted: skip one round
      const delta = (cur, old) => (cur >= old ? cur - old : bits === 32 ? cur + 2n ** 32n - old : null);
      const di = delta(inC, p.in), dout = delta(outC, p.out);
      if (di != null && dout != null) {
        const ri = Math.round(Number(di * 8n) / secs), ro = Math.round(Number(dout * 8n) / secs);
        // faster than the port can go is a counter that was reset, not traffic
        const cap = speedMbps ? speedMbps * 1e6 * 1.05 : Infinity;
        if (ri <= cap && ro <= cap) { inBps = ri; outBps = ro; }
      }
    }
    if (inC != null && outC != null) prev.set(key, { at, in: inC, out: outC, bits });
    ports.push({ device: dev.key, ifIndex: ifi, name: asText(get("ifName", ifi)) || asText(get("ifDescr", ifi)) || `port ${ifi}`, alias: asText(get("ifAlias", ifi)),
      up: Number(asNum(get("ifOperStatus", ifi))) === 1, speedMbps, vlan: pvidByIf.get(ifi) || null,
      uplink: lldpIf.has(ifi) || (dev.uplinks || []).includes(asText(get("ifName", ifi))), neighbor: lldpIf.get(ifi) || "", neighborAddr: neighbourAddr.get(ifi) || "",
      inBps, outBps, inErrors: get("ifInErrors", ifi) == null ? null : Number(asNum(get("ifInErrors", ifi))), outErrors: get("ifOutErrors", ifi) == null ? null : Number(asNum(get("ifOutErrors", ifi))) });
  }
  const portByIf = new Map(ports.map((p) => [p.ifIndex, p]));
  // VLANs: their names (Q-BRIDGE), the VLANs in use (Q-BRIDGE current table), and on Cisco the VTP list
  const vlanNames = new Map();
  for (const [id, name] of t.dot1qVlanStaticName || []) vlanNames.set(Number(id), asText(name));
  const fdbVlans = new Map(); // FDB number -> the VLANs that learn into it
  for (const [idx, f] of t.dot1qVlanFdbId || []) { // index: timeMark.vlan
    const vlan = Number(String(idx).split(".").pop());
    if (!(vlan >= 1 && vlan <= 4094)) continue;
    if (!vlanNames.has(vlan)) vlanNames.set(vlan, "");
    const fid = Number(asNum(f));
    fdbVlans.set(fid, [...(fdbVlans.get(fid) || []), vlan]);
  }
  for (const [idx, st] of t.vtpVlanState || []) { // index: domain.vlan; 1 = operational
    const vlan = Number(String(idx).split(".").pop());
    if (Number(asNum(st)) !== 1 || !(vlan >= 1 && vlan <= 4094) || CISCO_RESERVED(vlan)) continue;
    if (!vlanNames.get(vlan)) vlanNames.set(vlan, asText(get("vtpVlanName", idx)));
  }
  const vlans = [...vlanNames].map(([id, name]) => ({ id, name }));
  // MAC sightings: (mac, vlan, ifIndex). Q-BRIDGE first (it knows the VLAN), Cisco's per-VLAN tables, plain BRIDGE as a fallback.
  const sightings = [];
  const learned = (status, idx) => status == null || Number(asNum(status.get(idx))) === FDB_LEARNED || status.get(idx) == null;
  const qRows = [];
  for (const [idx, bp] of t.dot1qTpFdbPort || []) {
    const parts = String(idx).split(".").map(Number);
    const mac = macFromOidParts(parts.slice(1));
    if (!unicast(mac) || !learned(t.dot1qTpFdbStatus, idx)) continue;
    qRows.push({ fid: parts[0], mac, ifi: ifOfBp(asNum(bp)) });
  }
  // Q-BRIDGE numbers its tables by FDB, not by VLAN. Most switches keep one FDB per VLAN with the same number; some share one
  // FDB across all VLANs, and then the number says nothing about the VLAN: an address on an access port in VLAN 20 learnt in
  // "FDB 1" shows it. Then each device gets its port's VLAN.
  const fids = new Set(qRows.map((r) => r.fid));
  const shared = !fdbVlans.size && fids.size === 1 && qRows.some((r) => { const p = portByIf.get(r.ifi); return p && !p.uplink && p.vlan && p.vlan !== r.fid; });
  const vlanOf = (fid, ifi) => {
    const v = fdbVlans.get(fid);
    if (v) return v.length === 1 ? v[0] : pvidByIf.get(ifi) || null;
    if (shared) return pvidByIf.get(ifi) || null;
    return fid >= 1 && fid <= 4094 ? fid : pvidByIf.get(ifi) || null;
  };
  for (const r of qRows) sightings.push({ mac: r.mac, vlan: vlanOf(r.fid, r.ifi), device: dev.key, ifIndex: r.ifi });
  for (const pv of t.perVlanFdb || []) { // Cisco: one BRIDGE-MIB table per VLAN
    const base = new Map();
    for (const [bp, ifi] of pv.base || []) base.set(Number(bp), Number(asNum(ifi)));
    for (const [idx, bp] of pv.port || []) {
      const mac = macFromOidParts(String(idx).split(".").map(Number));
      if (!unicast(mac) || !learned(pv.status, idx)) continue;
      sightings.push({ mac, vlan: pv.vlan, device: dev.key, ifIndex: base.get(Number(asNum(bp))) ?? ifOfBp(asNum(bp)) });
    }
  }
  if (!sightings.length) for (const [idx, bp] of t.dot1dTpFdbPort || []) {
    const mac = macFromOidParts(String(idx).split(".").map(Number));
    if (!unicast(mac) || !learned(t.dot1dTpFdbStatus, idx)) continue;
    const ifi = ifOfBp(asNum(bp));
    sightings.push({ mac, vlan: pvidByIf.get(ifi) || null, device: dev.key, ifIndex: ifi });
  }
  // ARP: MAC -> IP (IPv4 table; the newer table as well where the router has it). Entries marked invalid are left out.
  const arp = [];
  for (const [idx, v] of t.ipNetToMediaPhysAddress || []) {
    if (t.ipNetToMediaType && Number(asNum(t.ipNetToMediaType.get(idx))) === 2) continue;
    const parts = String(idx).split(".");
    const ip = parts.slice(1).join("."), mac = macOf(v);
    if (unicast(mac) && net.isIPv4(ip)) arp.push({ mac, ip });
  }
  for (const [idx, v] of t.ipNetToPhysicalPhysAddress || []) {
    const parts = String(idx).split(".").map(Number); // ifIndex.addrType.len.addr...
    if (parts[1] !== 1 || parts[2] !== 4) continue; // IPv4 only here
    const ip = parts.slice(3, 7).join("."), mac = macOf(v);
    if (unicast(mac) && net.isIPv4(ip)) arp.push({ mac, ip });
  }
  // MikroTik access points: each Wi-Fi client (index mac.ifIndex), its signal, and its own traffic from its byte counters
  const wifi = new Map(); // mac -> { signalDbm, downBps, upBps }
  const radio = (txT, rxT, sigT) => {
    for (const [idx, tx] of t[txT] || []) {
      const parts = String(idx).split(".").map(Number);
      const mac = macFromOidParts(parts.slice(0, 6)), ifi = parts[6];
      if (!unicast(mac) || !Number.isFinite(ifi)) continue;
      const sig = get(sigT, idx), rx = get(rxT, idx);
      const txC = big(tx), rxC = big(rx), key = `wl#${dev.key}#${mac}`, p = prev.get(key);
      let downBps = null, upBps = null;
      // the radio's "tx" is what it sent to the device: the device's download
      if (p && txC != null && rxC != null && at > p.at && txC >= p.tx && rxC >= p.rx) {
        const secs = (at - p.at) / 1000;
        downBps = Math.round(Number((txC - p.tx) * 8n) / secs); upBps = Math.round(Number((rxC - p.rx) * 8n) / secs);
      }
      if (txC != null && rxC != null) prev.set(key, { at, tx: txC, rx: rxC });
      const s = sig == null ? null : Number(asNum(sig)) > 2 ** 31 ? Number(asNum(sig)) - 2 ** 32 : Number(asNum(sig)); // a negative Integer32 read unsigned
      wifi.set(mac, { signalDbm: s != null && s < 0 && s > -120 ? s : null, downBps, upBps });
      sightings.push({ mac, vlan: pvidByIf.get(ifi) || null, device: dev.key, ifIndex: ifi, wireless: true });
    }
  };
  radio("mtxrWlRtabTxBytes", "mtxrWlRtabRxBytes", "mtxrWlRtabStrength");
  radio("mtxrWlCMRtabTxBytes", "mtxrWlCMRtabRxBytes", "mtxrWlCMRtabRxStrength");
  // health: CPU load (the average over processors), memory in use, temperature
  const health = { cpuPct: null, memPct: null, tempC: null };
  const loads = [...(t.hrProcessorLoad || new Map()).values()].map((v) => Number(asNum(v))).filter((n) => n >= 0 && n <= 100);
  if (loads.length) health.cpuPct = Math.round(loads.reduce((a, b) => a + b, 0) / loads.length);
  for (const [idx, ty] of t.hrStorageType || []) {
    if (String(ty).replace(/^\./, "") !== HR_STORAGE_RAM) continue;
    const size = Number(asNum(get("hrStorageSize", idx))), used = Number(asNum(get("hrStorageUsed", idx)));
    if (size > 0 && used >= 0) { health.memPct = Math.min(100, Math.round((used / size) * 100)); break; }
  }
  const gauges = [...(t.mtxrGaugeName || [])].map(([idx, n]) => ({ name: asText(n), value: Number(asNum(get("mtxrGaugeValue", idx))), unit: Number(asNum(get("mtxrGaugeUnit", idx))) }))
    .filter((g) => g.unit === 1 && Number.isFinite(g.value) && /temp/i.test(g.name)); // unit 1: celsius
  const g = gauges.find((x) => /cpu/i.test(x.name)) || gauges[0];
  if (g) health.tempC = g.value;
  else if (t.mtxrHlTemperature != null && Number(asNum(t.mtxrHlTemperature)) > 0) health.tempC = Number(asNum(t.mtxrHlTemperature)) / 10; // tenths of a degree
  if (health.tempC != null && !(health.tempC > -40 && health.tempC < 150)) health.tempC = null;
  // what this device did not share, so the portal can say where the picture is incomplete
  const kind = dev.kind || "other", gaps = [];
  if (!ports.length) gaps.push("ports");
  else if (counters32) gaps.push("counters32");
  if (kind === "switch") {
    if (!sightings.length) gaps.push("macs");
    if (!vlans.length) gaps.push("vlans");
    if (ports.length && !ports.some((p) => p.vlan)) gaps.push("port_vlans");
    if (ports.length && !lldpIf.size && !(dev.uplinks || []).length) gaps.push("neighbours");
  }
  if ((kind === "router" || kind === "firewall" || dev.arp) && !arp.length) gaps.push("arp");
  return { ports, vlans, sightings, arp, gaps, wifi, health };
}

/**
 * Places every device on one port: of all the ports a MAC was seen behind, the one that is not an uplink and has the
 * fewest other devices (the edge of the network). A MAC only seen on uplinks is still listed, without a port.
 */
function placeClients(ports, sightings, arp, names = new Map(), oui = null, wifi = new Map()) {
  const portKey = (d, i) => d + "#" + i;
  const portBy = new Map(ports.map((p) => [portKey(p.device, p.ifIndex), p]));
  const perPort = new Map();
  for (const s of sightings) perPort.set(portKey(s.device, s.ifIndex), (perPort.get(portKey(s.device, s.ifIndex)) || 0) + 1);
  const byMac = new Map();
  for (const s of sightings) {
    const p = portBy.get(portKey(s.device, s.ifIndex));
    // an access point's own client list beats the switch port the access point hangs from
    const score = (p && p.uplink ? 1e6 : 0) + (perPort.get(portKey(s.device, s.ifIndex)) || 0) - (s.wireless ? 0.5 : 0);
    const best = byMac.get(s.mac);
    if (!best || score < best.score) byMac.set(s.mac, { ...s, score, edge: s.wireless ? !p || !p.uplink : !!p && !p.uplink });
  }
  const ipOf = new Map(arp.map((a) => [a.mac, a.ip]));
  for (const a of arp) if (!byMac.has(a.mac)) byMac.set(a.mac, { mac: a.mac, vlan: null, device: null, ifIndex: null, edge: false });
  return [...byMac.values()].map((c) => ({
    mac: c.mac, ip: ipOf.get(c.mac) || "", hostname: names.get(ipOf.get(c.mac)) || "", vendor: oui ? oui.get(c.mac.replace(/:/g, "").slice(0, 6).toUpperCase()) || "" : "",
    vlan: c.vlan, device: c.edge ? c.device : null, ifIndex: c.edge ? c.ifIndex : null,
    ...(wifi.has(c.mac) ? { wireless: true, ...wifi.get(c.mac) } : {}) }));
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
/** A session to the device. vlan: Cisco's per-VLAN view of the MAC table (community@VLAN on v1/v2c, context vlan-N on v3). */
function session(snmp, dev, vlan = null) {
  const s = dev.snmp || {};
  const opts = { port: s.port || 161, retries: 1, timeout: s.timeoutMs || 3000, version: String(s.version) === "1" ? snmp.Version1 : snmp.Version2c, idBitsSize: 32 };
  if (String(s.version) === "3") {
    const level = s.privKey ? snmp.SecurityLevel.authPriv : s.authKey ? snmp.SecurityLevel.authNoPriv : snmp.SecurityLevel.noAuthNoPriv;
    const user = { name: s.user, level, authProtocol: snmp.AuthProtocols[String(s.authProtocol || "sha").toLowerCase()] || snmp.AuthProtocols.sha,
      authKey: s.authKey, privProtocol: snmp.PrivProtocols[String(s.privProtocol || "aes").toLowerCase()] || snmp.PrivProtocols.aes, privKey: s.privKey };
    return snmp.createV3Session(dev.address, user, { ...opts, version: snmp.Version3, ...(vlan ? { context: `vlan-${vlan}` } : {}) });
  }
  return snmp.createSession(dev.address, (s.community || "public") + (vlan ? `@${vlan}` : ""), opts);
}
const getScalars = (sess, oids) => new Promise((res, rej) => sess.get(oids, (e, vbs) => (e ? rej(e) : res(vbs))));
/**
 * Every row under base, as a Map of index -> value. GETBULK on v2c/v3; one row at a time (GETNEXT) on v1, or when the device
 * drops bulk requests (ctx.bulk = false). A table the device does not have is just empty; out.error says why it stopped early.
 */
function walk(snmp, sess, base, ctx = {}, max = 20000) {
  return new Promise((res) => {
    const out = new Map();
    const take = (vb) => { if (snmp.isVarbindError(vb)) return false; const k = oidTail(vb.oid, base); if (k == null) return true; if (out.size < max) out.set(k, vb.value); return out.size >= max; };
    if (sess.version !== snmp.Version1 && ctx.bulk !== false) {
      sess.subtree(base, 20, (vbs) => { for (const vb of vbs) take(vb); }, (e) => { if (e) out.error = String(e.message || e); res(out); });
      return;
    }
    const next = (oid) => sess.getNext([oid], (e, vbs) => {
      if (e) { if (!/NoSuchName/i.test(String(e.message || e))) out.error = String(e.message || e); return res(out); }
      const vb = vbs && vbs[0];
      if (!vb || snmp.isVarbindError(vb) || vb.oid === oid || take(vb)) return res(out); // the end of the table (or the MIB)
      next(vb.oid);
    });
    next(base);
  });
}
const STANDARD = ["ifDescr", "ifType", "ifInErrors", "ifOutErrors", "ifName", "ifHCInOctets", "ifHCOutOctets", "ifHighSpeed", "ifAlias",
  "dot1dBasePortIfIndex", "dot1qPvid", "dot1qVlanStaticName", "dot1qVlanFdbId", "dot1qTpFdbPort", "dot1qTpFdbStatus", "lldpLocPortId", "lldpLocPortDesc", "lldpRemSysName"];
async function pollDevice(snmp, dev) {
  const sess = session(snmp, dev);
  const ctx = { bulk: (dev.snmp || {}).bulk !== false };
  try {
    const vbs = await getScalars(sess, [O.sysName, O.sysDescr, O.sysUpTime, O.sysObjectID]);
    const val = (i) => (snmp.isVarbindError(vbs[i]) ? null : vbs[i].value);
    const description = asText(val(1)).slice(0, 200);
    const vendor = String(dev.vendor || vendorOf(asText(val(3)), description)).slice(0, 40);
    const W = (k, s = sess) => walk(snmp, s, O[k], ctx);
    const t = {};
    t.ifOperStatus = await W("ifOperStatus");
    // it answered the scalars but the bulk read of the port table timed out: some switches drop GETBULK. One row at a time instead.
    if (!t.ifOperStatus.size && t.ifOperStatus.error && ctx.bulk && sess.version !== snmp.Version1) { ctx.bulk = false; t.ifOperStatus = await W("ifOperStatus"); }
    for (const k of STANDARD) t[k] = await W(k);
    // the extra tables only where the standard ones came back empty, so a round stays short
    if (t.ifHCInOctets.size < t.ifOperStatus.size || [...t.ifHCInOctets.values()].every((v) => big(v) === 0n)) { t.ifInOctets = await W("ifInOctets"); t.ifOutOctets = await W("ifOutOctets"); }
    if (!t.ifHighSpeed.size) t.ifSpeed = await W("ifSpeed");
    if (!t.dot1qPvid.size) { t.vmVlan = await W("vmVlan"); t.vlanTrunkPortDynamicStatus = await W("vlanTrunkPortDynamicStatus"); if (t.vlanTrunkPortDynamicStatus.size) t.vlanTrunkPortNativeVlan = await W("vlanTrunkPortNativeVlan"); }
    if (!t.dot1qVlanStaticName.size) { t.vtpVlanState = await W("vtpVlanState"); if (t.vtpVlanState.size) t.vtpVlanName = await W("vtpVlanName"); }
    if (!t.lldpRemSysName.size) { t.cdpCacheDeviceId = await W("cdpCacheDeviceId"); if (t.cdpCacheDeviceId.size) { t.cdpCacheAddressType = await W("cdpCacheAddressType"); t.cdpCacheAddress = await W("cdpCacheAddress"); } }
    // health, on any brand that has HOST-RESOURCES-MIB
    t.hrProcessorLoad = await W("hrProcessorLoad");
    t.hrStorageType = await W("hrStorageType");
    if (t.hrStorageType.size) { t.hrStorageSize = await W("hrStorageSize"); t.hrStorageUsed = await W("hrStorageUsed"); }
    if (vendor === "MikroTik") {
      t.mtxrNeighborIdentity = await W("mtxrNeighborIdentity");
      if (t.mtxrNeighborIdentity.size) { t.mtxrNeighborInterfaceID = await W("mtxrNeighborInterfaceID"); t.mtxrNeighborIpAddress = await W("mtxrNeighborIpAddress"); }
      t.mtxrWlRtabTxBytes = await W("mtxrWlRtabTxBytes");
      if (t.mtxrWlRtabTxBytes.size) { t.mtxrWlRtabRxBytes = await W("mtxrWlRtabRxBytes"); t.mtxrWlRtabStrength = await W("mtxrWlRtabStrength"); }
      t.mtxrWlCMRtabTxBytes = await W("mtxrWlCMRtabTxBytes");
      if (t.mtxrWlCMRtabTxBytes.size) { t.mtxrWlCMRtabRxBytes = await W("mtxrWlCMRtabRxBytes"); t.mtxrWlCMRtabRxStrength = await W("mtxrWlCMRtabRxStrength"); }
      t.mtxrGaugeName = await W("mtxrGaugeName");
      if (t.mtxrGaugeName.size) { t.mtxrGaugeValue = await W("mtxrGaugeValue"); t.mtxrGaugeUnit = await W("mtxrGaugeUnit"); }
      else { try { const [vb] = await getScalars(sess, [O.mtxrHlTemperature]); if (vb && !snmp.isVarbindError(vb)) t.mtxrHlTemperature = vb.value; } catch { /* not there */ } }
    }
    if (!t.dot1qTpFdbPort.size) {
      t.dot1dTpFdbPort = await W("dot1dTpFdbPort"); t.dot1dTpFdbStatus = await W("dot1dTpFdbStatus");
      // Cisco IOS: the plain table only covers VLAN 1 (or nothing); each VLAN's MAC table is read on its own
      const vtp = [...(t.vtpVlanState || [])].filter(([, st]) => Number(asNum(st)) === 1).map(([idx]) => Number(String(idx).split(".").pop()))
        .filter((v) => v >= 1 && v <= 4094 && !CISCO_RESERVED(v));
      if (vtp.length && dev.perVlanFdb !== false && (vendor === "Cisco" || dev.perVlanFdb === true)) {
        t.perVlanFdb = [];
        let worked = 0, refusedInRow = 0;
        for (const vlan of vtp.slice(0, 64)) {
          const vs = session(snmp, dev, vlan);
          try {
            const port = await walk(snmp, vs, O.dot1dTpFdbPort, ctx);
            if (port.error && !port.size) {
              // refused: if no VLAN has answered yet the device doesn't do per-VLAN reads at all, so stop at once rather than
              // wait on every VLAN; after some did, skip this one, and stop after two refusals in a row
              t.perVlanError = `VLAN ${vlan}: ${port.error}`;
              if (!worked || ++refusedInRow >= 2) break;
              continue;
            }
            worked++; refusedInRow = 0;
            if (!port.size) continue;
            t.perVlanFdb.push({ vlan, port, status: await walk(snmp, vs, O.dot1dTpFdbStatus, ctx), base: await walk(snmp, vs, O.dot1dBasePortIfIndex, ctx) });
          } finally { try { vs.close(); } catch { /* closed */ } }
        }
      }
    }
    if (dev.kind === "router" || dev.kind === "firewall" || dev.arp) {
      t.ipNetToMediaPhysAddress = await W("ipNetToMediaPhysAddress"); if (t.ipNetToMediaPhysAddress.size) t.ipNetToMediaType = await W("ipNetToMediaType");
      t.ipNetToPhysicalPhysAddress = await W("ipNetToPhysicalPhysAddress");
    }
    return { up: true, name: asText(val(0)), description, vendor, uptimeS: val(2) == null ? null : Math.floor(Number(val(2)) / 100), bulk: ctx.bulk, tables: t };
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
/** detail (optional array): gets each device's poll and reading, for --check. */
async function round(cfg, snmp, prev, oui, detail = null) {
  const at = Date.now();
  const devices = [], ports = [], vlans = new Map(), sightings = [], arp = [], wifi = new Map();
  for (const dev of cfg.devices || []) {
    const r = await pollDevice(snmp, dev);
    const d = r.up ? readDevice({ ...dev, key: dev.key || dev.address }, r.tables, at, prev) : null;
    if (detail) detail.push({ dev, r, d });
    devices.push({ key: dev.key || dev.address, name: dev.name || r.name || dev.address, kind: dev.kind || "other", address: dev.address,
      description: r.description || "", vendor: r.vendor || "", sysName: r.name || "", uptimeS: r.uptimeS ?? null, up: r.up, error: r.error || "", gaps: d ? d.gaps : [],
      ...(d ? d.health : {}) });
    if (!d) continue;
    ports.push(...d.ports); sightings.push(...d.sightings); arp.push(...d.arp);
    for (const [m, w] of d.wifi) wifi.set(m, w);
    for (const v of d.vlans) if (!vlans.has(v.id) || (!vlans.get(v.id) && v.name)) vlans.set(v.id, v.name);
  }
  // names: from the settings first, then reverse DNS (the router's or the property's DNS) when allowed
  const names = new Map(Object.entries(cfg.names || {}));
  if (cfg.reverseDns !== false) {
    const ips = [...new Set(arp.map((a) => a.ip))].filter((ip) => !names.has(ip)).slice(0, 500);
    await Promise.all(ips.map(async (ip) => { try { const n = await Promise.race([dns.reverse(ip), new Promise((_, no) => setTimeout(() => no(new Error("slow")), 1500))]); if (n && n[0]) names.set(ip, n[0]); } catch { /* no name */ } }));
  }
  const clients = placeClients(ports, sightings, arp, names, oui, wifi);
  // links: timed connections, and the traffic on the router port that leads to each link
  const links = [];
  for (const l of cfg.links || []) {
    const p = await probeLink(l);
    const port = ports.find((x) => x.device === l.device && (x.name === l.port || String(x.ifIndex) === String(l.port)));
    links.push({ linkId: l.linkId, ...p, downMbps: port && port.inBps != null ? Math.round(port.inBps / 1e5) / 10 : null, upMbps: port && port.outBps != null ? Math.round(port.outBps / 1e5) / 10 : null });
  }
  return { version: VERSION, box: /^[0-9a-f]{32}$/.test(cfg.boxId || "") ? cfg.boxId : boxId(), at: new Date(at).toISOString(), devices, ports, vlans: [...vlans].map(([id, name]) => ({ id, name })), clients, links };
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

// ------------------------------------------------------------------ --check: what each device shares, and how to turn on the rest
const ADVICE = {
  ports: { "": "It answered but listed no ports. Let this community or user read IF-MIB (1.3.6.1.2.1.2 and 1.3.6.1.2.1.31).",
    Huawei: "Huawei: give the community the whole tree: snmp-agent mib-view included iso-view iso, then snmp-agent community read <name> mib-view iso-view." },
  counters32: { "": "Only 32-bit traffic counters (SNMP v1, or no 64-bit support). On ports busier than about 500 Mbit/s a minute's traffic can wrap the counter and be missed: use SNMP v2c or v3 if the device has it." },
  macs: { "": "No MAC address table (BRIDGE-MIB / Q-BRIDGE-MIB), so the devices behind this switch can't be placed on a port. Let the community read 1.3.6.1.2.1.17.",
    Cisco: "Cisco IOS keeps one MAC table per VLAN. On v2c the collector reads them as <community>@<VLAN> by itself. On v3 add: snmp-server group <group> v3 priv context vlan- match prefix.",
    "TP-Link": "TP-Link: Easy Smart switches (TL-SG1xxE and similar) have no SNMP at all. On JetStream / Omada switches turn SNMP on and give the community the default view of the whole tree.",
    Ubiquiti: "Ubiquiti: turn SNMP on in the UniFi Network app's settings (or the EdgeSwitch's SNMP page). UniFi access points do not share their wireless clients over SNMP: those show behind the switch port the access point is plugged into.",
    Huawei: "Huawei: give the community the whole tree: snmp-agent mib-view included iso-view iso, then snmp-agent community read <name> mib-view iso-view.",
    MikroTik: "MikroTik RouterOS shares little or none of its bridge's MAC table over SNMP. Keep the MikroTik in as the router (for addresses, neighbours and its Wi-Fi clients) and read the MAC table from the switches behind it." },
  vlans: { "": "No VLAN list (Q-BRIDGE-MIB 1.3.6.1.2.1.17.7). Devices still show, with the VLAN of their port where the switch shares that.",
    Cisco: "Cisco: the VLAN list comes from CISCO-VTP-MIB (1.3.6.1.4.1.9.9.46). Let the community read it, or use a view that includes iso." },
  port_vlans: { "": "No port VLANs (dot1qPvid). Ports show without a VLAN.",
    Cisco: "Cisco: port VLANs come from CISCO-VLAN-MEMBERSHIP-MIB (1.3.6.1.4.1.9.9.68) and the trunk table in CISCO-VTP-MIB. Let the community read them." },
  neighbours: { "": "No LLDP or CDP neighbours, so the collector can't tell which ports lead to other switches. Turn LLDP on (Cisco: lldp run; Huawei: lldp enable; most TP-Link and UniFi switches have it on), or name what each such port leads to under \"neighbours\" for this device in the settings (\"ether2\": \"Core switch\").",
    MikroTik: "MikroTik: turn neighbour discovery on for the inside ports: /ip neighbor discovery-settings set discover-interface-list=LAN (RouterOS 7: add protocol=cdp,lldp,mndp)." },
  arp: { "": "No address table (ARP), so devices show without IP addresses. Let the community read IP-MIB (1.3.6.1.2.1.4) on the router that serves the property's networks." },
};
const advice = (gap, vendor) => (ADVICE[gap] && (ADVICE[gap][vendor] || ADVICE[gap][""])) || "";
/** Plain text, one block per device: what answered, what it shares, and what to change on the device where something is missing. */
function explain(detail) {
  const lines = [];
  for (const { dev, r, d } of detail) {
    const name = dev.name || dev.key || dev.address;
    if (!r.up) { lines.push(`${name} (${dev.address}): NOT ANSWERING: ${r.error}`, "  Check the address, that SNMP is on, the community or v3 user, and that UDP 161 is open from this box.", ""); continue; }
    const t = r.tables;
    lines.push(`${name} (${dev.address}): answering. ${r.vendor || "brand not recognised"}. ${r.description.split(/\r?\n/)[0].slice(0, 90)}`);
    const n = (m) => (m && m.size) || 0;
    const macRows = d.sightings.length, perVlan = (t.perVlanFdb || []).length;
    lines.push(`  ports ${d.ports.length} (${d.ports.filter((p) => p.up).length} up), counters ${d.gaps.includes("counters32") ? "32-bit" : "64-bit"}, VLANs ${d.vlans.length}, ` +
      `ports with a VLAN ${d.ports.filter((p) => p.vlan).length}, MAC table ${macRows}${perVlan ? ` (read per VLAN: ${perVlan})` : ""}, neighbours ${d.ports.filter((p) => p.neighbor).length}` +
      `${dev.kind === "router" || dev.kind === "firewall" || dev.arp ? `, addresses (ARP) ${d.arp.length}` : ""}${r.bulk === false ? ", read one row at a time (bulk requests dropped)" : ""}`);
    const h = d.health || {};
    const hp = [h.cpuPct != null && `CPU ${h.cpuPct}%`, h.memPct != null && `memory ${h.memPct}%`, h.tempC != null && `${h.tempC} °C`].filter(Boolean);
    lines.push(`  health ${hp.length ? hp.join(", ") : "not shared (no HOST-RESOURCES-MIB)"}${d.wifi && d.wifi.size ? `, Wi-Fi clients ${d.wifi.size}` : ""}`);
    if (t.perVlanError) lines.push(`  per-VLAN MAC table refused at ${t.perVlanError}`);
    if (!n(t.dot1qTpFdbPort) && !perVlan && n(t.dot1dTpFdbPort) && t.vtpVlanState && t.vtpVlanState.size > 1 && dev.perVlanFdb === false) lines.push("  perVlanFdb is off: only VLAN 1's MAC table is read");
    for (const g of d.gaps) lines.push(`  ! ${advice(g, r.vendor)}`);
    if (!d.gaps.length) lines.push("  everything the platform uses is there");
    lines.push("");
  }
  return lines.join("\n");
}

// ------------------------------------------------------------------ migration day: finding MikroTiks, and the commands to set one up
/** One MNDP announcement (UDP 5678): type-length-value fields after a 4-byte header. */
function parseMndp(buf) {
  const o = {}; let i = 4;
  while (i + 4 <= buf.length) {
    const ty = buf.readUInt16BE(i), len = buf.readUInt16BE(i + 2), v = buf.subarray(i + 4, i + 4 + len); i += 4 + len;
    if (v.length < len) break;
    if (ty === 1 && len === 6) o.mac = [...v].map((b) => b.toString(16).padStart(2, "0")).join(":");
    else if (ty === 5) o.identity = v.toString("utf8");
    else if (ty === 7) o.version = v.toString("utf8");
    else if (ty === 8) o.platform = v.toString("utf8");
    else if (ty === 12) o.board = v.toString("utf8");
    else if (ty === 16) o.interface = v.toString("utf8");
    else if (ty === 17 && len === 4) o.ipv4 = [...v].join(".");
  }
  return o.mac || o.identity ? o : null;
}
/** Listens for MikroTik announcements (each device sends one about every 30-60 s) and returns what was heard. */
function discover(seconds = 65) {
  return new Promise((res, rej) => {
    const sock = require("dgram").createSocket({ type: "udp4", reuseAddr: true });
    const found = new Map();
    sock.on("message", (b, from) => { const o = parseMndp(b); if (o) found.set(o.mac || o.identity, { ...o, ipv4: o.ipv4 || from.address }); });
    sock.on("error", rej);
    // an empty announcement asks every MikroTik that hears it to answer at once
    sock.bind(5678, () => { try { sock.setBroadcast(true); sock.send(Buffer.alloc(4), 5678, "255.255.255.255"); } catch { /* listening is enough */ } });
    setTimeout(() => { sock.close(); res([...found.values()]); }, seconds * 1000);
  });
}
/** The address this box uses to reach a device (a UDP "connect" sends nothing; it only picks the route). */
function localAddressFor(address) {
  return new Promise((res) => {
    const sock = require("dgram").createSocket("udp4");
    sock.on("error", () => { sock.close(); res(""); });
    sock.connect(161, address, () => { const a = sock.address().address; sock.close(); res(a); });
  });
}
const secret = (n = 24) => crypto.randomBytes(n * 2).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, n);
/**
 * The RouterOS commands that let this box read a MikroTik: a read-only SNMP v3 user (authentication and encryption),
 * allowed from this box's address only, SNMP on, neighbour discovery on the inside ports, and a firewall rule letting
 * the box's SNMP in. Nothing in it can change the MikroTik's configuration from this box (no write access).
 */
function mikrotikScript({ collectorIp, user = "maiki", authKey, privKey, location = "", routeros = 7 }) {
  if (!net.isIPv4(collectorIp)) throw new Error("the collector box's own IPv4 address is needed (--collector <ip>)");
  if (!/^[A-Za-z0-9]{12,}$/.test(authKey || "") || !/^[A-Za-z0-9]{12,}$/.test(privKey || "")) throw new Error("the SNMP keys must be 12 or more letters and digits");
  const q = (x) => String(x).replace(/["\\$]/g, "");
  return [
    `# Maiki OS network collector: read-only SNMP for the box at ${collectorIp}. Paste into the MikroTik's terminal (Winbox: New Terminal).`,
    "/snmp community",
    `add name=${user} addresses=${collectorIp}/32 read-access=yes write-access=no security=private authentication-protocol=SHA1 authentication-password=${authKey} encryption-protocol=AES encryption-password=${privKey}`,
    "/snmp",
    `set enabled=yes contact="Maiki OS" location="${q(location)}" trap-version=2`,
    "/ip neighbor discovery-settings",
    routeros >= 7 ? "set discover-interface-list=LAN protocol=cdp,lldp,mndp" : "set discover-interface-list=LAN",
    "# let the box's SNMP in, above any rule that drops it (or as the first rule when there are none)",
    `:if ([:len [/ip firewall filter find]] > 0) do={ /ip firewall filter add chain=input protocol=udp dst-port=161 src-address=${collectorIp} action=accept comment="Maiki collector SNMP" place-before=[:pick [/ip firewall filter find] 0] } else={ /ip firewall filter add chain=input protocol=udp dst-port=161 src-address=${collectorIp} action=accept comment="Maiki collector SNMP" }`,
    "# Then check: /snmp community print. If the default community (public) is enabled, limit it or turn it off so only the user above can read.",
    "",
  ].join("\n");
}

function readConfigFile(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { if (e.code === "ENOENT") return {}; throw e; } }
function loadConfig(file) {
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!/^https?:\/\//.test(cfg.maikiUrl || "") || !/^[A-Za-z0-9_-]+$/.test(cfg.property || "")) throw new Error("set maikiUrl and property in " + file);
  if (!Array.isArray(cfg.devices) || !cfg.devices.length) throw new Error("list the switches, router and access points under devices in " + file);
  return cfg;
}

async function main() {
  const args = process.argv.slice(2);
  const file = process.env.MAIKI_NETWORK_CONFIG || "/etc/maiki/network.json";
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : null; };
  if (args.includes("--discover")) {
    const secs = Math.min(600, Math.max(5, Number(opt("--discover")) || 65));
    console.log(`Listening ${secs} s for MikroTik devices on this network...`);
    const found = await discover(secs);
    if (!found.length) console.log("None heard. Neighbour discovery may be off on the MikroTik, or it is on another network (VLAN) than this box.");
    for (const f of found) console.log(`${(f.ipv4 || "?").padEnd(15)}  ${f.identity || "(no name)"}  ${f.board || f.platform || ""}  RouterOS ${f.version || "?"}  ${f.mac || ""}  heard on its ${f.interface || "?"}`);
    if (found.length) console.log("\nTo let this box read one: node collector.js --mikrotik-setup <address> --name \"<name>\" --kind router|switch|ap --save");
    return;
  }
  if (args.includes("--mikrotik-setup")) {
    const address = opt("--mikrotik-setup");
    if (!address || !net.isIP(address)) throw new Error("usage: node collector.js --mikrotik-setup <MikroTik address> [--name <name>] [--kind router|switch|ap] [--collector <this box's address>] [--routeros 6] [--save]");
    const raw = readConfigFile(file);
    const old = (raw.devices || []).find((d) => d.address === address);
    const keep = old && old.snmp && String(old.snmp.version) === "3" && old.snmp.authKey && old.snmp.privKey;
    const s = keep ? old.snmp : { version: 3, user: "maiki", authProtocol: "sha", authKey: secret(), privProtocol: "aes", privKey: secret() };
    const collectorIp = opt("--collector") || (await localAddressFor(address));
    console.log(mikrotikScript({ collectorIp, user: s.user, authKey: s.authKey, privKey: s.privKey, location: raw.siteName || "", routeros: Number(opt("--routeros")) || 7 }));
    if (!args.includes("--save")) { console.log("(Not saved. Run again with --save to add this MikroTik to " + file + " with these keys.)"); return; }
    const kind = ["router", "switch", "ap", "firewall"].includes(opt("--kind")) ? opt("--kind") : (old && old.kind) || "router";
    const dev = { ...(old || {}), key: (old && old.key) || `mikrotik-${address.replace(/[^0-9a-f]/gi, "-")}`, name: opt("--name") || (old && old.name) || `MikroTik ${address}`,
      kind, address, vendor: "MikroTik", snmp: s };
    raw.devices = [...(raw.devices || []).filter((d) => d.address !== address), dev];
    fs.writeFileSync(file, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600 });
    console.log(`Saved ${dev.name} (${address}) to ${file}. After pasting the commands into the MikroTik, run: node collector.js --check`);
    return;
  }
  const cfg = loadConfig(file);
  const snmp = require("net-snmp");
  if (args.includes("--check")) { const detail = []; await round({ ...cfg, links: [], reverseDns: false }, snmp, new Map(), null, detail); console.log(explain(detail)); return; }
  const local = args.includes("--print");
  const password = local ? "" : fs.readFileSync(cfg.passwordFile || "/etc/maiki/network-password", "utf8").trim();
  if (!local && password.length < 16) throw new Error("the collector password file is empty or too short");
  const oui = loadOui(cfg.ouiFile || "/usr/share/ieee-data/oui.txt");
  const prev = new Map();
  const every = Math.max(15, Number(cfg.intervalSec) || 60) * 1000; // 15 s at the fastest: the live map's pace
  // the first round only takes the counters (traffic needs two readings), the next one a minute later sends rates too
  const once = async () => {
    const report = await round(cfg, snmp, prev, oui);
    if (local) { console.log(JSON.stringify(report, null, 2)); return; }
    try { await send(cfg, password, report); console.log(`${report.at} sent: ${report.devices.length} devices (${report.devices.filter((d) => !d.up).length} not answering), ${report.ports.length} ports, ${report.clients.length} on the network`); }
    catch (e) { console.error(`${report.at} not sent: ${e.message}`); }
  };
  // the next round starts once this one is done, so a slow switch can't make rounds pile up
  const loop = async () => {
    const t0 = Date.now();
    try { await once(); } catch (e) { console.error("round failed:", e.message); }
    if (!args.includes("--once")) setTimeout(loop, Math.max(1000, every - (Date.now() - t0)));
  };
  await loop();
}

module.exports = { boxId, readDevice, placeClients, loadOui, round, send, probeLink, pollDevice, vendorOf, explain, advice, ADVICE, O, VERSION, parseMndp, discover, mikrotikScript, localAddressFor };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
