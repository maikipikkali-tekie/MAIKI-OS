// A stand-in switch / router for tests: a real SNMP agent (net-snmp) on a local UDP port that answers the standard
// tables the network collector reads (system, IF-MIB, BRIDGE/Q-BRIDGE, IP-MIB ARP, LLDP). Counters can be moved on
// between rounds so traffic rates can be checked.
//   const dev = await standin(16161, { name, descr, community, user?, ifs: [...], bridge, pvid, vlans, fdb, arp, lldpLoc, lldp })
//   dev.addOctets(ifIndex, inBytes, outBytes); dev.close()
const snmp = require("net-snmp");
const T = snmp.ObjectType, RO = snmp.MaxAccess["read-only"], NA = snmp.MaxAccess["not-accessible"];
const col = (number, name, type, access = RO) => ({ number, name, type, maxAccess: access });
const c64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const macBuf = (m) => Buffer.from(m.split(":").map((x) => parseInt(x, 16)));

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
    const table = (name, oid, columns, index, rows) => {
      mib.registerProvider({ name, type: snmp.MibProviderType.Table, oid, maxAccess: NA, tableColumns: columns, tableIndex: index });
      for (const r of rows) mib.addTableRow(name, r);
    };
    const ifs = d.ifs || [];
    table("ifTable", "1.3.6.1.2.1.2.2.1",
      [col(1, "ifIndex", T.Integer, NA), col(2, "ifDescr", T.OctetString), col(3, "ifType", T.Integer), col(8, "ifOperStatus", T.Integer), col(14, "ifInErrors", T.Counter), col(20, "ifOutErrors", T.Counter)],
      [{ columnName: "ifIndex" }], ifs.map((i) => [i.index, i.descr || i.name, i.type || 6, i.up === false ? 2 : 1, i.inErr || 0, i.outErr || 0]));
    table("ifXTable", "1.3.6.1.2.1.31.1.1.1",
      [col(1, "ifName", T.OctetString), col(6, "ifHCInOctets", T.Counter64), col(10, "ifHCOutOctets", T.Counter64), col(15, "ifHighSpeed", T.Gauge), col(18, "ifAlias", T.OctetString)],
      [{ columnName: "ifIndex", foreign: "ifTable" }], ifs.map((i) => [i.index, i.name, c64(i.inOctets || 0), c64(i.outOctets || 0), i.speed || 1000, i.alias || ""]));
    table("dot1dBasePortTable", "1.3.6.1.2.1.17.1.4.1", [col(1, "dot1dBasePort", T.Integer, NA), col(2, "dot1dBasePortIfIndex", T.Integer)], [{ columnName: "dot1dBasePort" }],
      (d.bridge || []).map((b) => [b.bp, b.ifIndex]));
    table("dot1qPortVlanTable", "1.3.6.1.2.1.17.7.1.4.5.1", [col(1, "dot1qPvid", T.Gauge)], [{ columnName: "dot1dBasePort", foreign: "dot1dBasePortTable" }],
      (d.pvid || []).map((p) => [p.bp, p.vlan]));
    table("dot1qVlanStaticTable", "1.3.6.1.2.1.17.7.1.4.3.1", [col(1, "dot1qVlanStaticName", T.OctetString), col(99, "dot1qVlanIndex", T.Gauge, NA)], [{ columnName: "dot1qVlanIndex" }],
      (d.vlans || []).map((v) => [v.name, v.id]));
    table("dot1qTpFdbTable", "1.3.6.1.2.1.17.7.1.2.2.1",
      [col(1, "dot1qTpFdbAddress", T.OctetString, NA), col(2, "dot1qTpFdbPort", T.Integer), col(3, "dot1qTpFdbStatus", T.Integer), col(99, "dot1qFdbId", T.Gauge, NA)],
      [{ columnName: "dot1qFdbId" }, { columnName: "dot1qTpFdbAddress", length: 6 }], (d.fdb || []).map((f) => [macBuf(f.mac), f.bp, f.status || 3, f.fdb]));
    table("ipNetToMediaTable", "1.3.6.1.2.1.4.22.1",
      [col(1, "ipNetToMediaIfIndex", T.Integer, NA), col(2, "ipNetToMediaPhysAddress", T.OctetString), col(3, "ipNetToMediaNetAddress", T.IpAddress, NA)],
      [{ columnName: "ipNetToMediaIfIndex" }, { columnName: "ipNetToMediaNetAddress" }], (d.arp || []).map((a) => [a.ifIndex, macBuf(a.mac), a.ip]));
    table("lldpLocPortTable", "1.0.8802.1.1.2.1.3.7.1",
      [col(1, "lldpLocPortNum", T.Integer, NA), col(3, "lldpLocPortId", T.OctetString), col(4, "lldpLocPortDesc", T.OctetString)], [{ columnName: "lldpLocPortNum" }],
      (d.lldpLoc || []).map((l) => [l.num, l.id || "", l.desc || ""]));
    table("lldpRemTable", "1.0.8802.1.1.2.1.4.1.1",
      [col(1, "lldpRemTimeMark", T.TimeTicks, NA), col(2, "lldpRemLocalPortNum", T.Integer, NA), col(3, "lldpRemIndex", T.Integer, NA), col(9, "lldpRemSysName", T.OctetString)],
      [{ columnName: "lldpRemTimeMark" }, { columnName: "lldpRemLocalPortNum" }, { columnName: "lldpRemIndex" }], (d.lldp || []).map((l) => [0, l.local, l.rem || 1, l.name]));
    const counters = new Map(ifs.map((i) => [i.index, { in: BigInt(i.inOctets || 0), out: BigInt(i.outOctets || 0) }]));
    resolve({
      agent,
      /** Moves a port's byte counters on (as if traffic passed). */
      addOctets(ifIndex, inBytes, outBytes) {
        const c = counters.get(ifIndex); c.in += BigInt(inBytes); c.out += BigInt(outBytes);
        mib.setTableSingleCell("ifXTable", 6, [ifIndex], c64(c.in));
        mib.setTableSingleCell("ifXTable", 10, [ifIndex], c64(c.out));
      },
      setUp(ifIndex, up) { mib.setTableSingleCell("ifTable", 8, [ifIndex], up ? 1 : 2); },
      close: () => new Promise((r) => { try { agent.close(r); } catch { r(); } setTimeout(r, 500); }),
    });
    void reject;
  });
}
module.exports = { standin };
