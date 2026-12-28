// A stand-in switch / router for tests: a real SNMP agent (net-snmp) on a local UDP port that answers the standard
// tables the network collector reads (system, IF-MIB, BRIDGE/Q-BRIDGE, IP-MIB ARP, LLDP). Counters can be moved on
// between rounds so traffic rates can be checked. It can also behave the way some brands do:
//   objectId      sysObjectID (the maker's number: 1.3.6.1.4.1.9... is Cisco)
//   hc: false     no 64-bit counters (old switches, SNMP v1); ifx: false  no ifXTable at all (no names, no ifHighSpeed)
//   fdb1          the plain BRIDGE-MIB MAC table; vlanFdb [{ vlan, fdb }]  Q-BRIDGE's VLAN -> FDB table (shared learning)
//   vtp, vmVlan, trunks, cdp   Cisco's VLAN list, access VLANs, trunks and CDP neighbours
//   perVlan { [vlan]: { bridge, fdb } }   Cisco's per-VLAN MAC tables, read as community@VLAN or v3 context vlan-N
//   noBulk        drops GETBULK requests (answers GET and GETNEXT only)
//   hr { cpu: [load %...], storage: [{ index, type, size, used }] }   HOST-RESOURCES-MIB (CPU load, memory)
//   mt { neighbors, wl, cm, gauges, temp10 }   MikroTik: neighbour table, Wi-Fi clients (local radio, CAPsMAN), gauges, old temperature
//   const dev = await standin(16161, { name, descr, community, user?, ifs: [...], bridge, pvid, vlans, fdb, arp, lldpLoc, lldp })
//   dev.addOctets(ifIndex, inBytes, outBytes); dev.close()
const snmp = require("net-snmp");
const T = snmp.ObjectType, RO = snmp.MaxAccess["read-only"], NA = snmp.MaxAccess["not-accessible"];
const col = (number, name, type, access = RO) => ({ number, name, type, maxAccess: access });
const c64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const macBuf = (m) => Buffer.from(m.split(":").map((x) => parseInt(x, 16)));
const u32 = (n) => Number(BigInt(n) % 2n ** 32n);

function standin(port, d) {
  return new Promise((resolve, reject) => {
    const agent = snmp.createAgent({ port, address: "127.0.0.1", accessControlModelType: snmp.AccessControlModelType.Simple }, (e) => { if (e && process.env.DEBUG_SNMP) console.error("[snmp-standin]", e.message); } /* a wrong password is one of the tests */);
    const auth = agent.getAuthorizer();
    auth.addCommunity(d.community || "public");
    if (d.user) auth.addUser({ name: d.user.name, level: snmp.SecurityLevel.authPriv, authProtocol: snmp.AuthProtocols.sha, authKey: d.user.authKey, privProtocol: snmp.PrivProtocols.aes, privKey: d.user.privKey });
    const acm = auth.getAccessControlModel();
    acm.setCommunityAccess(d.community || "public", snmp.AccessLevel.ReadOnly);
    if (d.user) acm.setUserAccess(d.user.name, snmp.AccessLevel.ReadOnly);
    const mib = agent.getMib();
    const scalar = (name, oid, type, value) => { mib.registerProvider({ name, type: snmp.MibProviderType.Scalar, oid, scalarType: type, maxAccess: RO }); mib.setScalarValue(name, value); };
    scalar("sysDescr", "1.3.6.1.2.1.1.1", T.OctetString, d.descr || "Stand-in switch");
    scalar("sysUpTime", "1.3.6.1.2.1.1.3", T.TimeTicks, d.uptimeTicks || 360000);
    scalar("sysName", "1.3.6.1.2.1.1.5", T.OctetString, d.name || "standin");
    scalar("sysObjectID", "1.3.6.1.2.1.1.2", T.OID, d.objectId || "1.3.6.1.4.1.8072.3.2.10");
    const tableIn = (m, name, oid, columns, index, rows) => {
      m.registerProvider({ name, type: snmp.MibProviderType.Table, oid, maxAccess: NA, tableColumns: columns, tableIndex: index });
      for (const r of rows) m.addTableRow(name, r);
    };
    const table = (...a) => tableIn(mib, ...a);
    // a last value after everything: the stand-in agent (net-snmp's) hangs when a walk runs off the end of its tree through
    // an empty or missing table; a real device answers "end of MIB" there
    const endMark = (m) => { m.registerProvider({ name: "standinEnd", type: snmp.MibProviderType.Scalar, oid: "1.3.6.1.4.1.99999.1", scalarType: T.Integer, maxAccess: RO }); m.setScalarValue("standinEnd", 0); };
    endMark(mib);
    const bridgeTables = (m, bridge, fdb) => {
      tableIn(m, "dot1dBasePortTable", "1.3.6.1.2.1.17.1.4.1", [col(1, "dot1dBasePort", T.Integer, NA), col(2, "dot1dBasePortIfIndex", T.Integer)], [{ columnName: "dot1dBasePort" }],
        (bridge || []).map((b) => [b.bp, b.ifIndex]));
      tableIn(m, "dot1dTpFdbTable", "1.3.6.1.2.1.17.4.3.1", [col(1, "dot1dTpFdbAddress", T.OctetString, NA), col(2, "dot1dTpFdbPort", T.Integer), col(3, "dot1dTpFdbStatus", T.Integer)],
        [{ columnName: "dot1dTpFdbAddress", length: 6 }], (fdb || []).map((f) => [macBuf(f.mac), f.bp, f.status || 3]));
    };
    const ifs = d.ifs || [];
    table("ifTable", "1.3.6.1.2.1.2.2.1",
      [col(1, "ifIndex", T.Integer, NA), col(2, "ifDescr", T.OctetString), col(3, "ifType", T.Integer), col(5, "ifSpeed", T.Gauge), col(8, "ifOperStatus", T.Integer),
        col(10, "ifInOctets", T.Counter), col(14, "ifInErrors", T.Counter), col(16, "ifOutOctets", T.Counter), col(20, "ifOutErrors", T.Counter)],
      [{ columnName: "ifIndex" }], ifs.map((i) => [i.index, i.descr || i.name, i.type || 6, Math.min(4294967295, (i.speed || 1000) * 1e6), i.up === false ? 2 : 1,
        u32(i.inOctets || 0), i.inErr || 0, u32(i.outOctets || 0), i.outErr || 0]));
    if (d.ifx !== false) {
      const hc = d.hc !== false;
      table("ifXTable", "1.3.6.1.2.1.31.1.1.1",
        [col(1, "ifName", T.OctetString), ...(hc ? [col(6, "ifHCInOctets", T.Counter64), col(10, "ifHCOutOctets", T.Counter64)] : []), col(15, "ifHighSpeed", T.Gauge), col(18, "ifAlias", T.OctetString)],
        [{ columnName: "ifIndex", foreign: "ifTable" }], ifs.map((i) => [i.index, i.name, ...(hc ? [c64(i.inOctets || 0), c64(i.outOctets || 0)] : []), i.speed || 1000, i.alias || ""]));
    }
    bridgeTables(mib, d.bridge, d.fdb1);
    table("dot1qPortVlanTable", "1.3.6.1.2.1.17.7.1.4.5.1", [col(1, "dot1qPvid", T.Gauge)], [{ columnName: "dot1dBasePort", foreign: "dot1dBasePortTable" }],
      (d.pvid || []).map((p) => [p.bp, p.vlan]));
    table("dot1qVlanStaticTable", "1.3.6.1.2.1.17.7.1.4.3.1", [col(1, "dot1qVlanStaticName", T.OctetString), col(99, "dot1qVlanIndex", T.Gauge, NA)], [{ columnName: "dot1qVlanIndex" }],
      (d.vlans || []).map((v) => [v.name, v.id]));
    table("dot1qTpFdbTable", "1.3.6.1.2.1.17.7.1.2.2.1",
      [col(1, "dot1qTpFdbAddress", T.OctetString, NA), col(2, "dot1qTpFdbPort", T.Integer), col(3, "dot1qTpFdbStatus", T.Integer), col(99, "dot1qFdbId", T.Gauge, NA)],
      [{ columnName: "dot1qFdbId" }, { columnName: "dot1qTpFdbAddress", length: 6 }], (d.fdb || []).map((f) => [macBuf(f.mac), f.bp, f.status || 3, f.fdb]));
    table("dot1qVlanCurrentTable", "1.3.6.1.2.1.17.7.1.4.2.1",
      [col(1, "dot1qVlanTimeMark", T.TimeTicks, NA), col(2, "dot1qVlanIndex", T.Gauge, NA), col(3, "dot1qVlanFdbId", T.Gauge)],
      [{ columnName: "dot1qVlanTimeMark" }, { columnName: "dot1qVlanIndex" }], (d.vlanFdb || []).map((v) => [0, v.vlan, v.fdb]));
    table("ipNetToMediaTable", "1.3.6.1.2.1.4.22.1",
      [col(1, "ipNetToMediaIfIndex", T.Integer, NA), col(2, "ipNetToMediaPhysAddress", T.OctetString), col(3, "ipNetToMediaNetAddress", T.IpAddress, NA), col(4, "ipNetToMediaType", T.Integer)],
      [{ columnName: "ipNetToMediaIfIndex" }, { columnName: "ipNetToMediaNetAddress" }], (d.arp || []).map((a) => [a.ifIndex, macBuf(a.mac), a.ip, a.type || 3]));
    // Cisco IOS
    table("vtpVlanTable", "1.3.6.1.4.1.9.9.46.1.3.1.1",
      [col(1, "vtpVlanIndex", T.Integer, NA), col(2, "vtpVlanState", T.Integer), col(4, "vtpVlanName", T.OctetString), col(99, "managementDomainIndex", T.Integer, NA)],
      [{ columnName: "managementDomainIndex" }, { columnName: "vtpVlanIndex" }], (d.vtp || []).map((v) => [v.vlan, v.state || 1, v.name || "", 1]));
    table("vmMembershipTable", "1.3.6.1.4.1.9.9.68.1.2.2.1", [col(2, "vmVlan", T.Integer)], [{ columnName: "ifIndex", foreign: "ifTable" }],
      (d.vmVlan || []).map((v) => [v.ifIndex, v.vlan]));
    table("vlanTrunkPortTable", "1.3.6.1.4.1.9.9.46.1.6.1.1",
      [col(1, "vlanTrunkPortIfIndex", T.Integer, NA), col(5, "vlanTrunkPortNativeVlan", T.Integer), col(14, "vlanTrunkPortDynamicStatus", T.Integer)],
      [{ columnName: "vlanTrunkPortIfIndex" }], (d.trunks || []).map((v) => [v.ifIndex, v.native || 1, v.trunking === false ? 2 : 1]));
    table("cdpCacheTable", "1.3.6.1.4.1.9.9.23.1.2.1.1",
      [col(1, "cdpCacheIfIndex", T.Integer, NA), col(2, "cdpCacheDeviceIndex", T.Integer, NA), col(6, "cdpCacheDeviceId", T.OctetString)],
      [{ columnName: "cdpCacheIfIndex" }, { columnName: "cdpCacheDeviceIndex" }], (d.cdp || []).map((c) => [c.ifIndex, c.index || 1, c.name]));
    table("lldpLocPortTable", "1.0.8802.1.1.2.1.3.7.1",
      [col(1, "lldpLocPortNum", T.Integer, NA), col(3, "lldpLocPortId", T.OctetString), col(4, "lldpLocPortDesc", T.OctetString)], [{ columnName: "lldpLocPortNum" }],
      (d.lldpLoc || []).map((l) => [l.num, l.id || "", l.desc || ""]));
    table("lldpRemTable", "1.0.8802.1.1.2.1.4.1.1",
      [col(1, "lldpRemTimeMark", T.TimeTicks, NA), col(2, "lldpRemLocalPortNum", T.Integer, NA), col(3, "lldpRemIndex", T.Integer, NA), col(9, "lldpRemSysName", T.OctetString)],
      [{ columnName: "lldpRemTimeMark" }, { columnName: "lldpRemLocalPortNum" }, { columnName: "lldpRemIndex" }], (d.lldp || []).map((l) => [0, l.local, l.rem || 1, l.name]));
    // HOST-RESOURCES-MIB
    if (d.hr) {
      table("hrProcessorTable", "1.3.6.1.2.1.25.3.3.1", [col(2, "hrProcessorLoad", T.Integer), col(99, "hrDeviceIndex", T.Integer, NA)], [{ columnName: "hrDeviceIndex" }],
        (d.hr.cpu || []).map((l, i) => [l, 196608 + i]));
      table("hrStorageTable", "1.3.6.1.2.1.25.2.3.1", [col(1, "hrStorageIndex", T.Integer, NA), col(2, "hrStorageType", T.OID), col(4, "hrStorageAllocationUnits", T.Integer),
        col(5, "hrStorageSize", T.Integer), col(6, "hrStorageUsed", T.Integer)], [{ columnName: "hrStorageIndex" }],
        (d.hr.storage || []).map((x) => [x.index, x.type, x.units || 1024, x.size, x.used]));
    }
    // MikroTik RouterOS (MIKROTIK-MIB)
    const mt = d.mt || null;
    if (mt) {
      table("mtxrWlRtabTable", "1.3.6.1.4.1.14988.1.1.1.2.1", [col(1, "mtxrWlRtabAddr", T.OctetString, NA), col(2, "mtxrWlRtabIface", T.Integer, NA), col(3, "mtxrWlRtabStrength", T.Integer),
        col(4, "mtxrWlRtabTxBytes", T.Counter), col(5, "mtxrWlRtabRxBytes", T.Counter)], [{ columnName: "mtxrWlRtabAddr", length: 6 }, { columnName: "mtxrWlRtabIface" }],
        (mt.wl || []).map((w) => [macBuf(w.mac), w.ifIndex, w.signal, u32(w.tx || 0), u32(w.rx || 0)]));
      table("mtxrWlCMRtabTable", "1.3.6.1.4.1.14988.1.1.1.5.1", [col(1, "mtxrWlCMRtabAddr", T.OctetString, NA), col(2, "mtxrWlCMRtabIface", T.Integer, NA),
        col(4, "mtxrWlCMRtabTxBytes", T.Counter64), col(5, "mtxrWlCMRtabRxBytes", T.Counter64), col(11, "mtxrWlCMRtabRxStrength", T.Integer)],
        [{ columnName: "mtxrWlCMRtabAddr", length: 6 }, { columnName: "mtxrWlCMRtabIface" }], (mt.cm || []).map((w) => [macBuf(w.mac), w.ifIndex, c64(w.tx || 0), c64(w.rx || 0), w.signal]));
      if (mt.temp10 != null) scalar("mtxrHlTemperature", "1.3.6.1.4.1.14988.1.1.3.10", T.Integer, mt.temp10);
      table("mtxrGaugeTable", "1.3.6.1.4.1.14988.1.1.3.100.1", [col(1, "mtxrGaugeIndex", T.Integer, NA), col(2, "mtxrGaugeName", T.OctetString), col(3, "mtxrGaugeValue", T.Integer),
        col(4, "mtxrGaugeUnit", T.Integer)], [{ columnName: "mtxrGaugeIndex" }], (mt.gauges || []).map((g, i) => [i + 1, g.name, g.value, g.unit ?? 1]));
      table("mtxrNeighborTable", "1.3.6.1.4.1.14988.1.1.11.1.1", [col(1, "mtxrNeighborIndex", T.Integer, NA), col(2, "mtxrNeighborIpAddress", T.IpAddress), col(3, "mtxrNeighborMacAddress", T.OctetString),
        col(6, "mtxrNeighborIdentity", T.OctetString), col(8, "mtxrNeighborInterfaceID", T.Integer)], [{ columnName: "mtxrNeighborIndex" }],
        (mt.neighbors || []).map((n, i) => [i + 1, n.ip || "0.0.0.0", macBuf(n.mac || "00:00:00:00:00:00"), n.identity, n.ifIndex]));
    }
    // Cisco's per-VLAN MAC tables: each its own MIB, picked by the community (name@VLAN) or the v3 context (vlan-N)
    const views = new Map();
    for (const [vlan, v] of Object.entries(d.perVlan || {})) {
      const m = snmp.createMib();
      bridgeTables(m, v.bridge, v.fdb); endMark(m);
      const c = `${d.community || "public"}@${vlan}`;
      auth.addCommunity(c); acm.setCommunityAccess(c, snmp.AccessLevel.ReadOnly);
      views.set(c, m); views.set(`ctx:vlan-${vlan}`, m);
    }
    for (const fn of ["getRequest", "getNextRequest", "getBulkRequest"]) {
      const orig = agent[fn].bind(agent);
      agent[fn] = (sock, msg, rinfo) => {
        if (fn === "getBulkRequest" && d.noBulk) return; // dropped: the collector has to notice and read one row at a time
        agent.mib = views.get(msg.community) || views.get("ctx:" + (msg.pdu.contextName || "")) || mib;
        return orig(sock, msg, rinfo);
      };
    }
    agent.onProxyRequest = (sock, msg, rinfo) => { // a v3 request with a context
      if (!views.has("ctx:" + msg.pdu.contextName)) return; // an unknown context: no answer
      const ty = msg.pdu.type, PT = snmp.PduType;
      if (ty === PT.GetRequest) agent.getRequest(sock, msg, rinfo); else if (ty === PT.GetNextRequest) agent.getNextRequest(sock, msg, rinfo); else if (ty === PT.GetBulkRequest) agent.getBulkRequest(sock, msg, rinfo);
    };
    const counters = new Map(ifs.map((i) => [i.index, { in: BigInt(i.inOctets || 0), out: BigInt(i.outOctets || 0) }]));
    resolve({
      agent,
      /** Moves a port's byte counters on (as if traffic passed). */
      addOctets(ifIndex, inBytes, outBytes) {
        const c = counters.get(ifIndex); c.in += BigInt(inBytes); c.out += BigInt(outBytes);
        if (d.ifx !== false && d.hc !== false) { mib.setTableSingleCell("ifXTable", 6, [ifIndex], c64(c.in)); mib.setTableSingleCell("ifXTable", 10, [ifIndex], c64(c.out)); }
        mib.setTableSingleCell("ifTable", 10, [ifIndex], u32(c.in)); mib.setTableSingleCell("ifTable", 16, [ifIndex], u32(c.out));
      },
      setUp(ifIndex, up) { mib.setTableSingleCell("ifTable", 8, [ifIndex], up ? 1 : 2); },
      /** Moves a MikroTik Wi-Fi client's byte counters on (local radio table, or CAPsMAN with cm = true). */
      addWifi(mac, ifIndex, txBytes, rxBytes, cm = false) {
        const list = cm ? mt.cm : mt.wl, w = list.find((x) => x.mac === mac && x.ifIndex === ifIndex);
        w.tx = (w.tx || 0) + txBytes; w.rx = (w.rx || 0) + rxBytes;
        const idx = [macBuf(mac), ifIndex];
        if (cm) { mib.setTableSingleCell("mtxrWlCMRtabTable", 4, idx, c64(w.tx)); mib.setTableSingleCell("mtxrWlCMRtabTable", 5, idx, c64(w.rx)); }
        else { mib.setTableSingleCell("mtxrWlRtabTable", 4, idx, u32(w.tx)); mib.setTableSingleCell("mtxrWlRtabTable", 5, idx, u32(w.rx)); }
      },
      close: () => new Promise((r) => { try { agent.close(r); } catch { r(); } setTimeout(r, 500); }),
    });
    void reject;
  });
}
module.exports = { standin };
