// The network platform: switches, router and access points with their ports, VLANs and traffic, and every device
// seen on the property's network. The figures come from the property's own box (deploy/network-collector), which
// reads the equipment over SNMP and sends what it measured here, signed with the collector password (HMAC-SHA256
// over "<timestamp>.<body>", 5-minute window, never the same report twice). Equipment passwords stay on the box.
//
// Directions, so nobody has to guess:
//   ports        in_bps / out_bps are the switch's own counters: "in" is what the port received FROM the device.
//   clients, VLANs, total   in_bps = what the devices received (download), out_bps = what they sent (upload).
//   links        in_bps = download from the internet, out_bps = upload.
//
// With no collector, a property shows "no collector" (never made-up figures) in production. On a developer's PC
// (NODE_ENV not production) a property without a collector gets a simulated network instead, built from its rooms
// and the clock, so every screen works with nothing installed.
const crypto = require("crypto");
const net = require("net");
const db = require("../db/connection");
const tenant = require("./tenant");
const { seal, open } = require("./secrets");

const MIN = 60000;
const ACTIVE_MS = () => Math.max(2, Number(process.env.MAIKI_NET_ACTIVE_MIN) || 10) * MIN;           // a device counts as on the network
const DOWN_TICKET_MS = () => Math.max(1, Number(process.env.MAIKI_NET_DOWN_TICKET_MIN) || 5) * MIN;  // equipment silent this long: ticket
const SILENT_MS = () => Math.max(2, Number(process.env.MAIKI_NET_SILENT_MIN) || 15) * MIN;           // collector silent this long: ticket
const TRAFFIC_DAYS = () => Math.max(1, Number(process.env.MAIKI_NET_TRAFFIC_DAYS) || 7);
const PORT_DAYS = () => Math.max(1, Number(process.env.MAIKI_NET_PORT_DAYS) || 2);                     // per-port traffic history
const ISP_DAYS = () => Math.max(31, Number(process.env.MAIKI_ISP_READING_DAYS) || 400);                // internet readings (a year of reports)
// another box reporting within this long of the last one = two boxes with one password
const BOX_WINDOW = () => Math.max(5, Number(process.env.MAIKI_NET_BOX_WINDOW_S) || 900) * 1000;
const PORT_BUCKET = 5 * 60000;                                                                       // per-port history: 5-minute averages
const CLIENT_DAYS = 30;                                                                             // devices not seen for this long are forgotten
const iso = (v) => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const nowIso = () => new Date().toISOString();

// ------------------------------------------------------------------ the collector (one per property)
async function row(pid) { return db.get("SELECT * FROM net_collectors WHERE property_id = ?", [pid]); }
// MAIKI_NET_SIMULATOR=0 switches the simulated network off on a developer's PC too (to see what production shows).
const simulated = async (pid) => process.env.NODE_ENV !== "production" && process.env.MAIKI_NET_SIMULATOR !== "0" && !(await row(pid));
/** Makes (or replaces) the collector password. Returns it: shown once, stored only sealed. */
async function createPassword(pid, by) {
  const token = crypto.randomBytes(24).toString("base64url");
  const t = nowIso();
  // a new password: whichever box gets it next is the property's box
  if (await row(pid)) await db.run("UPDATE net_collectors SET token_sealed = ?, updated_at = ?, updated_by = ?, box_id = '', box_ip = '', box_seen_at = NULL WHERE property_id = ?", [seal(token), t, by, pid]);
  else {
    // the collector row first (the simulator stops for this property), then let a simulator run already under way finish
    await db.run("INSERT INTO net_collectors (property_id, token_sealed, status, updated_at, updated_by) VALUES (?, ?, 'unknown', ?, ?)", [pid, seal(token), t, by]);
    if (simBusy.has(pid)) await simBusy.get(pid).catch(() => {});
    // a property's first collector starts clean: no simulated (or earlier) equipment mixed in with the real network
    for (const table of ["net_clients", "net_ports", "net_devices", "net_vlans", "net_traffic", "net_health", "net_port_traffic"]) await db.run(`DELETE FROM ${table} WHERE property_id = ?`, [pid]);
  }
  return token;
}
async function remove(pid) {
  await db.run("DELETE FROM net_collectors WHERE property_id = ?", [pid]);
}
function shape(r, sim) {
  if (!r) return { configured: false, simulated: !!sim, status: sim ? "online" : "unknown", reportedAt: null, version: "", lastError: "" };
  const at = r.reported_at ? Date.parse(iso(r.reported_at)) : 0;
  const status = !at ? "unknown" : Date.now() - at > 3 * MIN ? "offline" : "online";
  return { configured: true, simulated: false, status, reportedAt: iso(r.reported_at), version: r.version || "", lastError: r.last_error || "", updatedAt: iso(r.updated_at) };
}

const seen = new Map(); // signature -> time: a report is never accepted twice within its window
/** Is this report really from the property's collector, fresh, and new? Null when it is, else the reason. */
async function checkReport(pid, ts, signature, rawBody) {
  const r = await row(pid);
  let token = "";
  try { token = r ? open(r.token_sealed) : ""; } catch { token = ""; }
  if (!token) return "no collector password is set for this property";
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(Date.now() - t * 1000) > 5 * MIN) return "stale or missing timestamp";
  const want = crypto.createHmac("sha256", token).update(`${ts}.${rawBody}`).digest("hex");
  const got = String(signature || "").toLowerCase();
  if (got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) return "bad signature";
  for (const [s, at] of seen) if (Date.now() - at > 10 * MIN) seen.delete(s);
  if (seen.has(want)) return "already received";
  seen.set(want, Date.now());
  return null;
}

// Which box sent it. Each collector sends an id worked out from its own machine (older ones send none and are not
// tracked). A different box reporting while the known one still is means the password was copied to a second
// machine: that report is refused (Clash) and the caller raises the alert. A box quiet for BOX_WINDOW may be replaced.
class Clash extends Error { constructor(firstIp) { super("another box is already reporting with this password"); this.firstIp = firstIp; } }
async function checkBox(pid, box, ip) {
  if (!/^[0-9a-f]{32}$/.test(String(box || ""))) return null;
  const c = await row(pid);
  if (!c) return null;
  const fresh = c.box_seen_at && Date.now() - Date.parse(iso(c.box_seen_at)) < BOX_WINDOW();
  if (c.box_id && c.box_id !== box && fresh) throw new Clash(c.box_ip || "");
  const changed = !!c.box_id && c.box_id !== box;
  await db.run("UPDATE net_collectors SET box_id = ?, box_ip = ?, box_seen_at = ? WHERE property_id = ?", [box, str(ip, 64), nowIso(), pid]);
  return changed ? { from: c.box_ip || "" } : null;
}

// ------------------------------------------------------------------ checking what the box sent
// The box is trusted to be the box (the signature), not to be bug-free: every field is checked and bounded.
class Bad extends Error {}
const bad = (m) => { throw new Bad(m); };
const str = (v, max, def = "") => (v == null ? def : String(v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max));
const int = (v, lo, hi) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : null);
const BPS_MAX = 400e9; // 400 Gbit/s: anything above is a counter glitch, not traffic
const bps = (v) => { if (v == null || v === "" || !(Number(v) >= 0)) return null; const n = int(v, 0, Number.MAX_SAFE_INTEGER); return n == null || n > BPS_MAX ? null : n; };
const KINDS = ["router", "switch", "ap", "firewall", "other"];
function mac(v) {
  const h = String(v || "").toLowerCase().replace(/[^0-9a-f]/g, "");
  if (h.length !== 12 || /^0+$/.test(h) || /^f+$/.test(h)) return null;
  return h.match(/../g).join(":");
}
// A locally administered address (second-lowest bit of the first byte): phones and laptops make these up per network.
const randomised = (m) => (parseInt(m.slice(0, 2), 16) & 2) === 2;
// a reading outside what the thing can be is a glitch: dropped, not clamped to a believable number
const within = (v, lo, hi) => (v == null || v === "" || !Number.isFinite(Number(v)) || Number(v) < lo || Number(v) > hi ? null : Math.round(Number(v)));
const temp = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) || Number(v) <= -40 || Number(v) >= 150 ? null : Math.round(Number(v) * 10) / 10);
const vlanId = (v) => { const n = int(v, 0, 5000); return n && n >= 1 && n <= 4094 ? n : null; };
// what a device did not share over SNMP (deploy/network-collector: readDevice)
const GAPS = ["ports", "counters32", "macs", "vlans", "port_vlans", "neighbours", "arp"];

function parse(b) {
  if (!b || typeof b !== "object") bad("expected a JSON report");
  const arr = (k, max) => { const a = b[k] == null ? [] : b[k]; if (!Array.isArray(a)) bad(`${k} must be a list`); if (a.length > max) bad(`too many ${k} (at most ${max})`); return a; };
  const devices = [], keys = new Set();
  for (const d of arr("devices", 300)) {
    const key = str(d && d.key, 80);
    if (!key || keys.has(key)) bad("every device needs its own key");
    keys.add(key);
    devices.push({ key, name: str(d.name, 80) || key, kind: KINDS.includes(d.kind) ? d.kind : "other", address: str(d.address, 80),
      description: str(d.description, 200), vendor: str(d.vendor, 40), gaps: Array.isArray(d.gaps) ? GAPS.filter((g) => d.gaps.includes(g)) : [],
      uptimeS: int(d.uptimeS, 0, 1e11), up: d.up !== false, error: str(d.error, 200), sysName: str(d.sysName, 120),
      cpuPct: within(d.cpuPct, 0, 100), memPct: within(d.memPct, 0, 100), tempC: temp(d.tempC) });
  }
  const ports = [];
  for (const p of arr("ports", 20000)) {
    if (!p || !keys.has(str(p.device, 80))) continue; // a port of a device not in this report
    const ifIndex = int(p.ifIndex, 0, 2 ** 31 - 1);
    if (ifIndex == null) continue;
    ports.push({ device: str(p.device, 80), ifIndex, name: str(p.name, 64) || `port ${ifIndex}`, alias: str(p.alias, 120), up: !!p.up,
      speedMbps: int(p.speedMbps, 0, 4e6), vlan: vlanId(p.vlan), uplink: !!p.uplink, neighbor: str(p.neighbor, 120),
      neighborAddr: net.isIP(str(p.neighborAddr, 45)) ? str(p.neighborAddr, 45) : "",
      inBps: bps(p.inBps), outBps: bps(p.outBps), inErrors: int(p.inErrors, 0, Number.MAX_SAFE_INTEGER), outErrors: int(p.outErrors, 0, Number.MAX_SAFE_INTEGER) });
  }
  const vlans = new Map();
  for (const v of arr("vlans", 4094)) { const id = vlanId(v && v.id); if (id) vlans.set(id, str(v.name, 64)); }
  const clients = new Map();
  for (const c of arr("clients", 20000)) {
    const m = mac(c && c.mac);
    if (!m) continue;
    const ip = str(c.ip, 45);
    clients.set(m, { mac: m, ip: net.isIP(ip) ? ip : "", hostname: str(c.hostname, 120), vendor: str(c.vendor, 80), vlan: vlanId(c.vlan),
      device: keys.has(str(c.device, 80)) ? str(c.device, 80) : null, ifIndex: int(c.ifIndex, 0, 2 ** 31 - 1), randomised: randomised(m),
      wireless: !!c.wireless, signalDbm: within(c.signalDbm, -120, 0), downBps: bps(c.downBps), upBps: bps(c.upBps) });
  }
  const links = [];
  for (const l of arr("links", 20)) {
    const id = str(l && l.linkId, 64);
    if (!id) continue;
    const latency = int(l.latencyMs, 0, 60000), loss = l.lossPct == null ? null : Math.min(100, Math.max(0, Number(l.lossPct) || 0));
    links.push({ id, latencyMs: latency, lossPct: loss, downMbps: l.downMbps == null ? null : Math.min(99999, Math.max(0, Number(l.downMbps) || 0)),
      upMbps: l.upMbps == null ? null : Math.min(99999, Math.max(0, Number(l.upMbps) || 0)) });
  }
  return { devices, ports, vlans, clients, links, version: str(b.version, 40) };
}

// ------------------------------------------------------------------ storing a report
const devId = (pid, key) => "netdev_" + crypto.createHash("sha256").update(pid + "\u0000" + key).digest("hex").slice(0, 16);
const linkStatus = (latency, loss) => (latency == null || loss == null ? "down" : latency > 400 || loss > 5 ? "down" : latency > 150 || loss > 1.5 ? "degraded" : "healthy");

/** Stores one report. `at` is when it was measured (now for a live report; earlier for the simulator's history). */
async function ingest(pid, body, at = Date.now(), { traffic = true } = {}) {
  const r = parse(body);
  const t = new Date(at).toISOString();
  const byKey = new Map();
  return db.atomic(async () => {
    // equipment
    for (const d of r.devices) {
      const id = devId(pid, d.key);
      byKey.set(d.key, id);
      const old = await db.get("SELECT * FROM net_devices WHERE id = ?", [id]);
      const myPorts = r.ports.filter((p) => p.device === d.key);
      const up = myPorts.filter((p) => p.up).length;
      if (!old) {
        await db.run(`INSERT INTO net_devices (id, property_id, dkey, name, kind, address, description, vendor, gaps, sys_name, cpu_pct, mem_pct, temp_c, uptime_s, status, last_error, ports_up, ports_total, first_seen_at, last_seen_at, down_since, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, pid, d.key, d.name, d.kind, d.address, d.description, d.vendor, d.gaps.join(","), d.sysName, d.up ? d.cpuPct : null, d.up ? d.memPct : null, d.up ? d.tempC : null,
            d.uptimeS, d.up ? "up" : "down", d.error, up, myPorts.length, t, d.up ? t : null, d.up ? null : t, t]);
      } else if (d.up) {
        await db.run(`UPDATE net_devices SET name = ?, kind = ?, address = ?, description = ?, vendor = ?, gaps = ?, sys_name = ?, cpu_pct = ?, mem_pct = ?, temp_c = ?, uptime_s = ?, status = 'up', last_error = '',
          ports_up = ?, ports_total = ?, last_seen_at = ?, down_since = NULL, ticket_id = NULL, updated_at = ? WHERE id = ?`,
          [d.name, d.kind, d.address, d.description, d.vendor, d.gaps.join(","), d.sysName, d.cpuPct, d.memPct, d.tempC, d.uptimeS, up, myPorts.length, t, t, id]);
      } else {
        await db.run("UPDATE net_devices SET name = ?, kind = ?, address = ?, status = 'down', last_error = ?, cpu_pct = NULL, mem_pct = NULL, temp_c = NULL, down_since = COALESCE(down_since, ?), updated_at = ? WHERE id = ?",
          [d.name, d.kind, d.address, d.error || "not answering", t, t, id]);
      }
      // a device that did not answer keeps its last known ports; one that answered gets exactly what it reported
      if (d.up) {
        await db.run("DELETE FROM net_ports WHERE device_id = ?", [id]);
        for (const p of myPorts) {
          await db.run(`INSERT INTO net_ports (property_id, device_id, if_index, name, alias, up, speed_mbps, vlan_id, uplink, neighbor, neighbor_addr, in_bps, out_bps, in_errors, out_errors, clients, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?) ON CONFLICT (device_id, if_index) DO NOTHING`,
            [pid, id, p.ifIndex, p.name, p.alias, p.up ? 1 : 0, p.speedMbps, p.vlan, p.uplink ? 1 : 0, p.neighbor, p.neighborAddr, p.inBps, p.outBps, p.inErrors, p.outErrors, t]);
        }
      }
    }
    // VLAN names the equipment gave
    for (const [id, name] of r.vlans) {
      await db.run(`INSERT INTO net_vlans (property_id, vlan_id, name, clients, updated_at) VALUES (?, ?, ?, 0, ?)
        ON CONFLICT (property_id, vlan_id) DO UPDATE SET name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE net_vlans.name END, updated_at = excluded.updated_at`, [pid, id, name, t]);
    }
    // devices on the network: where each one is, and its own traffic when it has a switch port to itself
    const portRows = await db.all("SELECT device_id, if_index, name, uplink, in_bps, out_bps, vlan_id FROM net_ports WHERE property_id = ?", [pid]);
    const portOf = new Map(portRows.map((p) => [p.device_id + "#" + p.if_index, p]));
    const onPort = new Map();
    for (const c of r.clients.values()) {
      const dId = c.device ? byKey.get(c.device) : null;
      if (dId && c.ifIndex != null) onPort.set(dId + "#" + c.ifIndex, (onPort.get(dId + "#" + c.ifIndex) || 0) + 1);
    }
    for (const [k, n] of onPort) {
      const [d, i] = k.split("#");
      await db.run("UPDATE net_ports SET clients = ? WHERE device_id = ? AND if_index = ?", [n, d, Number(i)]);
    }
    for (const c of r.clients.values()) {
      const dId = c.device ? byKey.get(c.device) : null;
      const p = dId && c.ifIndex != null ? portOf.get(dId + "#" + c.ifIndex) : null;
      const alone = p && !Number(p.uplink) && onPort.get(dId + "#" + c.ifIndex) === 1;
      const own = c.downBps != null || c.upBps != null; // an access point that measures each of its Wi-Fi devices
      const vlan = c.vlan || (p ? p.vlan_id : null);
      // a port's "out" is what it sent to the device: the device's download
      await db.run(`INSERT INTO net_clients (property_id, mac, ip, hostname, vendor, randomised, vlan_id, device_id, if_index, port_name, shared_port, in_bps, out_bps, wireless, signal_dbm, first_seen_at, last_seen_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (property_id, mac) DO UPDATE SET ip = CASE WHEN excluded.ip <> '' THEN excluded.ip ELSE net_clients.ip END,
          hostname = CASE WHEN excluded.hostname <> '' THEN excluded.hostname ELSE net_clients.hostname END,
          vendor = CASE WHEN excluded.vendor <> '' THEN excluded.vendor ELSE net_clients.vendor END, randomised = excluded.randomised,
          vlan_id = excluded.vlan_id, device_id = excluded.device_id, if_index = excluded.if_index, port_name = excluded.port_name,
          shared_port = excluded.shared_port, in_bps = excluded.in_bps, out_bps = excluded.out_bps, wireless = excluded.wireless, signal_dbm = excluded.signal_dbm,
          last_seen_at = excluded.last_seen_at`,
        [pid, c.mac, c.ip, c.hostname, c.vendor, c.randomised ? 1 : 0, vlan, dId, (p || (c.wireless && dId)) ? c.ifIndex : null, p ? p.name : "", alone || own ? 0 : 1,
          own ? c.downBps : alone ? p.out_bps : null, own ? c.upBps : alone ? p.in_bps : null, c.wireless ? 1 : 0, c.signalDbm, t, t]);
    }
    // per VLAN: devices on it now, and the traffic of the device ports (not uplinks, which carry everyone twice)
    const since = new Date(at - ACTIVE_MS()).toISOString();
    const counts = await db.all("SELECT vlan_id, COUNT(*) AS n FROM net_clients WHERE property_id = ? AND last_seen_at >= ? AND vlan_id IS NOT NULL GROUP BY vlan_id", [pid, since]);
    const sums = await db.all(`SELECT vlan_id, SUM(out_bps) AS dn, SUM(in_bps) AS upl FROM net_ports
      WHERE property_id = ? AND uplink = 0 AND up = 1 AND vlan_id IS NOT NULL GROUP BY vlan_id`, [pid]);
    const ids = new Set([...counts.map((x) => Number(x.vlan_id)), ...sums.map((x) => Number(x.vlan_id))]);
    for (const id of ids) {
      const n = Number((counts.find((x) => Number(x.vlan_id) === id) || {}).n || 0);
      const s = sums.find((x) => Number(x.vlan_id) === id) || {};
      await db.run(`INSERT INTO net_vlans (property_id, vlan_id, name, clients, in_bps, out_bps, updated_at) VALUES (?, ?, '', ?, ?, ?, ?)
        ON CONFLICT (property_id, vlan_id) DO UPDATE SET clients = excluded.clients, in_bps = excluded.in_bps, out_bps = excluded.out_bps, updated_at = excluded.updated_at`,
        [pid, id, n, s.dn == null ? null : Number(s.dn), s.upl == null ? null : Number(s.upl), t]);
    }
    await db.run("UPDATE net_vlans SET clients = 0, in_bps = NULL, out_bps = NULL WHERE property_id = ? AND updated_at < ?", [pid, t]);
    // internet links: real readings for the links the box measures
    const links = await db.all("SELECT id FROM isp_links WHERE property_id = ?", [pid]);
    const known = new Set(links.map((l) => l.id));
    // One reading a minute per link, unless its state changed: a box polling every 15 s would otherwise write two
    // million rows a year per link. (Stored times are the database's "now"; "a minute" is measured the same way.)
    const lastMinute = new Date(Date.now() - 55000).toISOString().replace("T", " ").slice(0, 19);
    for (const l of r.links) {
      if (!known.has(l.id)) continue;
      const status = linkStatus(l.latencyMs, l.lossPct);
      const recent = await db.get("SELECT status FROM isp_readings WHERE isp_link_id = ? AND timestamp > ? ORDER BY timestamp DESC LIMIT 1", [l.id, lastMinute]);
      if (recent && recent.status === status) continue;
      await db.run("INSERT INTO isp_readings (isp_link_id, latency_ms, packet_loss_pct, throughput_down_mbps, throughput_up_mbps, status) VALUES (?, ?, ?, ?, ?, ?)",
        [l.id, l.latencyMs ?? 0, l.lossPct ?? 100, l.downMbps ?? 0, l.upMbps ?? 0, status]);
    }
    // history: total, each VLAN, each link (one point a minute at most)
    if (traffic) {
      const minute = new Date(Math.floor(at / MIN) * MIN).toISOString();
      const vl = await db.all("SELECT vlan_id, in_bps, out_bps FROM net_vlans WHERE property_id = ? AND in_bps IS NOT NULL", [pid]);
      const point = (scope, key, i, o) => db.run(`INSERT INTO net_traffic (property_id, at, scope, skey, in_bps, out_bps) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (property_id, scope, skey, at) DO UPDATE SET in_bps = excluded.in_bps, out_bps = excluded.out_bps`, [pid, minute, scope, key, Math.round(i), Math.round(o)]);
      if (vl.length) await point("total", "all", vl.reduce((n, v) => n + Number(v.in_bps || 0), 0), vl.reduce((n, v) => n + Number(v.out_bps || 0), 0));
      for (const v of vl) await point("vlan", String(v.vlan_id), Number(v.in_bps || 0), Number(v.out_bps || 0));
      for (const l of r.links) if (known.has(l.id) && l.downMbps != null) await point("link", l.id, l.downMbps * 1e6, (l.upMbps || 0) * 1e6);
      await equipmentHistory(pid, r, at);
    }
    return { devices: r.devices.length, ports: r.ports.length, clients: r.clients.size, vlans: r.vlans.size, links: r.links.filter((l) => known.has(l.id)).length };
  });
}

/** Health (one point a minute per device) and per-port traffic (a running 5-minute average) for the graphs. */
async function equipmentHistory(pid, r, at) {
  const minute = new Date(Math.floor(at / MIN) * MIN).toISOString(), bucket = new Date(Math.floor(at / PORT_BUCKET) * PORT_BUCKET).toISOString();
  for (const d of r.devices) {
    if (!d.up || (d.cpuPct == null && d.memPct == null && d.tempC == null)) continue;
    await db.run(`INSERT INTO net_health (property_id, device_id, at, cpu_pct, mem_pct, temp_c) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (property_id, device_id, at) DO UPDATE SET cpu_pct = excluded.cpu_pct, mem_pct = excluded.mem_pct, temp_c = excluded.temp_c`, [pid, devId(pid, d.key), minute, d.cpuPct, d.memPct, d.tempC]);
  }
  for (const p of r.ports) {
    if (p.inBps == null && p.outBps == null) continue;
    await db.run(`INSERT INTO net_port_traffic (property_id, device_id, if_index, at, in_bps, out_bps, n) VALUES (?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT (property_id, device_id, if_index, at) DO UPDATE SET in_bps = (net_port_traffic.in_bps * net_port_traffic.n + excluded.in_bps) / (net_port_traffic.n + 1),
        out_bps = (net_port_traffic.out_bps * net_port_traffic.n + excluded.out_bps) / (net_port_traffic.n + 1), n = net_port_traffic.n + 1`,
      [pid, devId(pid, p.device), p.ifIndex, bucket, Math.round(p.inBps || 0), Math.round(p.outBps || 0)]);
  }
}

/** A signed report from the box: stored, and the collector marked as heard from. */
async function report(pid, body, version) {
  const out = await ingest(pid, body);
  await db.run("UPDATE net_collectors SET reported_at = ?, status = 'online', version = ?, last_error = '', ticket_id = NULL WHERE property_id = ?", [nowIso(), str(version, 40), pid]);
  return out;
}

// ------------------------------------------------------------------ tickets, and tidying up (every minute)
async function managersOf(pid) {
  return (await db.all("SELECT id FROM users WHERE property_id = ? AND role IN ('manager','admin') AND disabled_at IS NULL", [pid])).map((u) => u.id);
}
async function raise(pid, title, description) {
  const sup = require("../db/support");
  const { ticket } = await sup.raiseMonitoringTicket({ propertyId: pid, category: "network", priority: "P2", title, description });
  try { await require("./inbox").add(await managersOf(pid), { propertyId: pid, kind: "network_down", title, link: "#/ticket/" + ticket.id, dedupeKey: "net:" + ticket.id }); } catch { /* the ticket is what matters */ }
  return ticket;
}
async function sweepProperty(pid, now = Date.now()) {
  // equipment that stopped answering
  const late = (await db.all("SELECT * FROM net_devices WHERE property_id = ? AND status = 'down' AND ticket_id IS NULL AND down_since IS NOT NULL", [pid]))
    .filter((d) => now - Date.parse(iso(d.down_since)) >= DOWN_TICKET_MS());
  if (late.length) {
    const names = late.map((d) => `${d.name}${d.address ? ` (${d.address})` : ""}`);
    const ticket = await raise(pid, late.length === 1 ? `Network: ${late[0].name} not answering` : `Network: ${late.length} devices not answering`,
      `Not answering since ${iso(late[0].down_since).slice(11, 16)} UTC: ${names.join(", ")}.\nLast error: ${late[0].last_error || "none"}\n\n` +
      "Check its power, the cable to it and the switch port it hangs from.\n\nRaised automatically by Maiki network monitoring.");
    for (const d of late) await db.run("UPDATE net_devices SET ticket_id = ? WHERE id = ?", [ticket.id, d.id]);
  }
  // the box itself went quiet
  const c = await row(pid);
  if (c && c.reported_at && !c.ticket_id && now - Date.parse(iso(c.reported_at)) >= SILENT_MS()) {
    const ticket = await raise(pid, "Network: the monitoring box stopped reporting",
      `Nothing from the network collector since ${iso(c.reported_at)}. Until it reports again the network figures are out of date.\n\n` +
      "Check that the box is on and has internet, then its log (journalctl -u maiki-network).\n\nRaised automatically by Maiki network monitoring.");
    await db.run("UPDATE net_collectors SET ticket_id = ?, status = 'offline' WHERE property_id = ?", [ticket.id, pid]);
  }
}
async function prune(now = Date.now()) {
  await db.run("DELETE FROM net_traffic WHERE at < ?", [new Date(now - TRAFFIC_DAYS() * 86400000).toISOString()]);
  await db.run("DELETE FROM net_health WHERE at < ?", [new Date(now - TRAFFIC_DAYS() * 86400000).toISOString()]);
  await db.run("DELETE FROM net_port_traffic WHERE at < ?", [new Date(now - PORT_DAYS() * 86400000).toISOString()]);
  await db.run("DELETE FROM net_clients WHERE last_seen_at < ?", [new Date(now - CLIENT_DAYS * 86400000).toISOString()]);
  // internet readings: kept long enough for a year's report (they were never pruned before)
  await db.run("DELETE FROM isp_readings WHERE timestamp < ?", [new Date(now - ISP_DAYS() * 86400000).toISOString().replace("T", " ").slice(0, 19)]);
}
let lastPrune = 0;
async function sweepAll() {
  return tenant.system(async () => {
    const pids = (await db.all("SELECT property_id FROM net_collectors")).map((r) => r.property_id);
    const withDevices = (await db.all("SELECT DISTINCT property_id FROM net_devices WHERE status = 'down'")).map((r) => r.property_id);
    for (const pid of new Set([...pids, ...withDevices])) {
      try { if (!(await simulated(pid))) await sweepProperty(pid); } catch (e) { console.error("[network-sweep]", pid, e.message); }
    }
    if (Date.now() - lastPrune > 3600000) { lastPrune = Date.now(); await prune(); }
  });
}

// ------------------------------------------------------------------ the simulated network (developer PCs only)
function rnd(...parts) { // a stable number in [0, 1) for these parts
  let h = 0x811c9dc5; const s = parts.join("|");
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
const SIM_VLANS = [[10, "Staff"], [20, "Guest Wi-Fi"], [30, "Room TVs and smart devices"], [40, "CCTV"], [99, "Management"]];
const hourEat = (t) => ((t / 3600000 + 3) % 24 + 24) % 24;
/** How busy the guest network is at this hour: quiet at night, a peak in the evening. */
const busy = (t) => { const h = hourEat(t); return 0.15 + 0.85 * Math.max(0, Math.sin(((h - 6) / 18) * Math.PI)) ** 1.5 * (h >= 18 && h < 23 ? 1.25 : 1); };
// fixed equipment (cameras, PCs, TVs) has its maker's address; only guests' phones and laptops may use a private (random) one
const simMac = (pid, ...k) => { const h = crypto.createHash("sha256").update([pid, ...k].join("|")).digest("hex"); const pre = k[0] === "guest" ? ["02", "0a", "3c", "f4", "a4", "b8"] : ["3c", "f4", "a4", "b8"]; return pre[parseInt(h[0], 16) % pre.length] + h.slice(1, 11); };
async function simReport(pid, t) {
  const rooms = (await db.all("SELECT number, floor, status FROM rooms WHERE property_id = ? ORDER BY number", [pid])).slice(0, 80);
  const floors = [...new Set(rooms.map((r) => Number(r.floor) || 1))].sort((a, b) => a - b).slice(0, 4);
  if (!floors.length) floors.push(1);
  const b = busy(t), slot = Math.floor(t / MIN);
  const jitter = (k) => 0.7 + 0.6 * rnd(pid, k, slot);
  const devices = [{ key: "core-router", name: "Core router", kind: "router", address: "10.99.0.1", description: "Simulated router", vendor: "Huawei", uptimeS: 86400 * 41 + Math.floor(t / 1000) % 86400 }];
  const ports = [], clients = [];
  // router: WAN and the trunk to the core switch
  ports.push({ device: "core-router", ifIndex: 1, name: "ether1", alias: "Internet", up: true, speedMbps: 1000, uplink: true, neighbor: "ISP", inBps: 0, outBps: 0 });
  ports.push({ device: "core-router", ifIndex: 2, name: "ether2", alias: "To core switch", up: true, speedMbps: 1000, uplink: true, neighbor: "Core switch", inBps: 0, outBps: 0 });
  devices.push({ key: "core-switch", name: "Core switch", kind: "switch", address: "10.99.0.2", description: "Simulated 24-port switch", vendor: "TP-Link", uptimeS: 86400 * 41 });
  ports.push({ device: "core-switch", ifIndex: 1, name: "GE0/0/1", alias: "To router", up: true, speedMbps: 1000, uplink: true, neighbor: "Core router" });
  let cport = 2;
  // one access point per floor, each on its own core switch port (guests and TVs reach it wirelessly)
  floors.forEach((f, i) => {
    const key = `ap-floor-${f}`;
    const down = rnd(pid, key, Math.floor(t / (6 * 3600000))) < 0.04; // now and then an access point drops off for a while
    devices.push({ key, name: `Floor ${f} access point`, kind: "ap", address: `10.99.0.${20 + i}`, description: "Simulated Wi-Fi 6 access point", vendor: "Ubiquiti", uptimeS: 86400 * 9, up: !down, error: down ? "No reply (timeout)" : "" });
    if (!down) ports.push({ device: key, ifIndex: 1, name: "eth0", alias: "Uplink", up: true, speedMbps: 1000, uplink: true, neighbor: "Core switch" });
    ports.push({ device: "core-switch", ifIndex: cport, name: `GE0/0/${cport}`, alias: `AP floor ${f}`, up: !down, speedMbps: 1000, vlan: 20, uplink: false, neighbor: `Floor ${f} access point`, _ap: key, _floor: f });
    cport++;
  });
  // cameras and the front desk PC on their own ports
  const cams = Math.min(6, 2 + floors.length);
  for (let i = 0; i < cams; i++) {
    const p = cport++;
    ports.push({ device: "core-switch", ifIndex: p, name: `GE0/0/${p}`, alias: `Camera ${i + 1}`, up: true, speedMbps: 100, vlan: 40, uplink: false });
    clients.push({ mac: simMac(pid, "cam", i), ip: `10.40.0.${11 + i}`, hostname: `camera-${i + 1}`, vendor: "IP camera", vlan: 40, device: "core-switch", ifIndex: p, _rate: [6e3, 2.4e6] });
  }
  for (const [i, who] of [["desk-pc", "front-desk-pc"], ["office-pc", "office-pc"], ["printer", "printer"]].entries()) {
    const p = cport++;
    ports.push({ device: "core-switch", ifIndex: p, name: `GE0/0/${p}`, alias: who[1], up: true, speedMbps: 1000, vlan: 10, uplink: false });
    clients.push({ mac: simMac(pid, "staff", who[0]), ip: `10.10.0.${21 + i}`, hostname: who[1], vlan: 10, device: "core-switch", ifIndex: p, _rate: who[0] === "printer" ? [2e3, 1e3] : [1.8e6 * b, 3e5 * b] });
  }
  while (cport <= 24) { ports.push({ device: "core-switch", ifIndex: cport, name: `GE0/0/${cport}`, alias: "", up: false, speedMbps: null, vlan: 10, uplink: false }); cport++; }
  // guests' phones and laptops, and the room TVs, on each floor's access point
  for (const r of rooms) {
    const f = Number(r.floor) || 1, ap = `ap-floor-${floors.includes(f) ? f : floors[0]}`;
    const apUp = devices.find((d) => d.key === ap).up !== false;
    clients.push({ mac: simMac(pid, "tv", r.number), ip: `10.30.${f}.${(Number(String(r.number).replace(/\D/g, "")) % 200) + 10}`, hostname: `tv-room-${r.number}`, vlan: 30, device: apUp ? ap : null, ifIndex: apUp ? 1 : null, _rate: [2.5e6 * b * (r.status === "occupied" ? 1 : 0.05), 4e4], _skip: !apUp, wireless: true });
    if (r.status !== "occupied" || !apUp) continue;
    const n = 1 + Math.floor(rnd(pid, r.number, "devices") * 3);
    for (let k = 0; k < n; k++) {
      if (rnd(pid, r.number, k, Math.floor(t / (20 * MIN))) > 0.25 + 0.7 * b) continue; // not every device is on all the time
      const kind = ["iPhone", "Android", "laptop", "iPad"][Math.floor(rnd(pid, r.number, k, "kind") * 4)];
      clients.push({ mac: simMac(pid, "guest", r.number, k), ip: `10.20.${f}.${(Number(String(r.number).replace(/\D/g, "")) * 3 + k) % 250 + 2}`,
        hostname: rnd(pid, r.number, k, "named") < 0.4 ? "" : `${kind}-${r.number}-${k + 1}`, vlan: 20, device: ap, ifIndex: 1, _rate: [4e6 * b * jitter(r.number + k), 6e5 * b * jitter("u" + r.number + k)], wireless: true });
    }
  }
  // traffic: each device's share on its port, ports add up, uplinks carry the sum
  const live = clients.filter((c) => !c._skip);
  const portKey = (p) => p.device + "#" + p.ifIndex;
  const load = new Map();
  for (const c of live) {
    let k = c.device + "#" + c.ifIndex;
    // wireless devices load the AP's switch port on the core switch
    const apPort = ports.find((p) => p._ap === c.device);
    if (apPort) k = portKey(apPort);
    const dn1 = c._rate[0] * jitter(c.mac), up1 = c._rate[1] * jitter("u" + c.mac);
    const l = load.get(k) || [0, 0]; l[0] += dn1; l[1] += up1; load.set(k, l);
    // Wi-Fi devices: the access point measures each one, and its signal (closer rooms are stronger, with a little drift)
    if (c.wireless) { c.downBps = Math.round(dn1); c.upBps = Math.round(up1); c.signalDbm = Math.round(-42 - 36 * rnd(pid, c.mac, "signal") - 4 * rnd(pid, c.mac, slot)); }
  }
  let dn = 0, up = 0;
  for (const p of ports) {
    if (p.device !== "core-switch" || p.uplink) continue;
    const l = load.get(portKey(p)) || [0, 0];
    p.outBps = p.up ? Math.round(l[0]) : 0; p.inBps = p.up ? Math.round(l[1]) : 0; dn += p.outBps; up += p.inBps;
    if (p._ap) { const own = ports.find((x) => x.device === p._ap && x.ifIndex === 1); if (own) { own.inBps = p.outBps; own.outBps = p.inBps; } }
  }
  for (const p of ports) if (p.uplink && p.inBps == null) { p.inBps = Math.round(p.device === "core-switch" ? up : dn); p.outBps = Math.round(p.device === "core-switch" ? dn : up); }
  const r1 = ports.find((p) => p.device === "core-router" && p.ifIndex === 1); r1.inBps = Math.round(dn * 1.02); r1.outBps = Math.round(up * 1.05);
  const r2 = ports.find((p) => p.device === "core-router" && p.ifIndex === 2); r2.inBps = Math.round(up); r2.outBps = Math.round(dn);
  for (const p of ports) { p.inErrors = p.uplink ? 0 : Math.floor(rnd(pid, p.device, p.ifIndex, "err") * 3); p.outErrors = 0; delete p._ap; delete p._floor; }
  // health: CPU follows how busy the network is, memory drifts slowly, temperature a little with load
  for (const d of devices) {
    if (d.up === false) continue;
    const base = d.kind === "router" ? 14 : d.kind === "switch" ? 6 : 10;
    d.sysName = d.key;
    d.cpuPct = Math.min(99, Math.round(base + 38 * b * jitter(d.key + "cpu")));
    d.memPct = Math.round(34 + 18 * rnd(pid, d.key, "mem") + 6 * rnd(pid, d.key, Math.floor(t / 3600000)));
    d.tempC = Math.round((41 + 9 * rnd(pid, d.key, "temp") + 6 * b) * 10) / 10;
  }
  return { version: "simulated", devices, ports, vlans: SIM_VLANS.map(([id, name]) => ({ id, name })),
    clients: live.map(({ _rate, _skip, ...c }) => c), links: [] };
}
/** Past traffic for the simulated history only: the same sums as a live report (device ports, not uplinks, per VLAN; the
 *  total; each link), written straight to the history without touching the live state or the internet readings. */
async function historyPoint(pid, body, at) {
  const r = parse(body);
  const per = new Map();
  for (const p of r.ports) {
    if (p.uplink || !p.up || p.vlan == null || (p.outBps == null && p.inBps == null)) continue;
    const v = per.get(p.vlan) || [0, 0];
    v[0] += p.outBps || 0; v[1] += p.inBps || 0; per.set(p.vlan, v);
  }
  const minute = new Date(Math.floor(at / MIN) * MIN).toISOString();
  const point = (scope, key, i, o) => db.run(`INSERT INTO net_traffic (property_id, at, scope, skey, in_bps, out_bps) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (property_id, scope, skey, at) DO UPDATE SET in_bps = excluded.in_bps, out_bps = excluded.out_bps`, [pid, minute, scope, key, Math.round(i), Math.round(o)]);
  if (per.size) await point("total", "all", [...per.values()].reduce((n, v) => n + v[0], 0), [...per.values()].reduce((n, v) => n + v[1], 0));
  for (const [id, v] of per) await point("vlan", String(id), v[0], v[1]);
  const known = new Set((await db.all("SELECT id FROM isp_links WHERE property_id = ?", [pid])).map((l) => l.id));
  for (const l of r.links) if (known.has(l.id) && l.downMbps != null) await point("link", l.id, l.downMbps * 1e6, (l.upMbps || 0) * 1e6);
  if (Date.now() - at < PORT_DAYS() * 86400000) await equipmentHistory(pid, r, at);
}
const simBusy = new Map(); // property id -> the run in progress, so two pages opening at once do not both write
const simLast = new Map(); // property id -> last simulated minute
/** On a developer's PC: keeps the simulated network up to date (and fills 24 hours of history the first time). */
async function catchUp(pid) {
  if (!(await simulated(pid))) return;
  const minute = Math.floor(Date.now() / MIN);
  if (simLast.get(pid) === minute) return;
  if (simBusy.has(pid)) return simBusy.get(pid);
  const run = tenant.system(async () => {
    const have = await db.get("SELECT COUNT(*) AS n FROM net_traffic WHERE property_id = ? AND scope = 'total'", [pid]);
    if (!Number(have.n)) { // first time: a day of history, one point every 10 minutes
      for (let t = Date.now() - 24 * 3600000; t < Date.now() - 5 * MIN; t += 10 * MIN) {
        if (!(await simulated(pid))) return; // a real collector was set up meanwhile: stop at once
        await historyPoint(pid, await simReport(pid, t), t);
      }
    }
    if (!(await simulated(pid))) return;
    await ingest(pid, await simReport(pid, Date.now()), Date.now());
    simLast.set(pid, minute);
  }).finally(() => simBusy.delete(pid));
  simBusy.set(pid, run);
  return run;
}
// ------------------------------------------------------------------ reading
const n0 = (v) => (v == null ? null : Number(v));
function shapeDevice(d, ports) {
  return { id: d.id, key: d.dkey, name: d.name, kind: d.kind, address: d.address, description: d.description, vendor: d.vendor || "",
    gaps: String(d.gaps || "").split(",").filter(Boolean), sysName: d.sys_name || "", cpuPct: n0(d.cpu_pct), memPct: n0(d.mem_pct), tempC: n0(d.temp_c),
    uptimeS: n0(d.uptime_s), status: d.status,
    lastError: d.last_error, portsUp: Number(d.ports_up), portsTotal: Number(d.ports_total), firstSeenAt: iso(d.first_seen_at), lastSeenAt: iso(d.last_seen_at),
    downSince: iso(d.down_since), ticketId: d.ticket_id || null,
    ports: ports.map((p) => ({ ifIndex: Number(p.if_index), name: p.name, alias: p.alias, up: !!Number(p.up), speedMbps: n0(p.speed_mbps), vlan: n0(p.vlan_id),
      uplink: !!Number(p.uplink), neighbor: p.neighbor, neighborAddr: p.neighbor_addr || "", inBps: n0(p.in_bps), outBps: n0(p.out_bps), inErrors: n0(p.in_errors), outErrors: n0(p.out_errors), clients: Number(p.clients) })) };
}
async function devices(pid) {
  const rows = await db.all("SELECT * FROM net_devices WHERE property_id = ? ORDER BY CASE kind WHEN 'router' THEN 0 WHEN 'firewall' THEN 1 WHEN 'switch' THEN 2 WHEN 'ap' THEN 3 ELSE 4 END, name", [pid]);
  const ports = await db.all("SELECT * FROM net_ports WHERE property_id = ? ORDER BY device_id, if_index", [pid]);
  return rows.map((d) => shapeDevice(d, ports.filter((p) => p.device_id === d.id)));
}
async function vlans(pid) {
  const rows = await db.all("SELECT * FROM net_vlans WHERE property_id = ? ORDER BY vlan_id", [pid]);
  const ports = await db.all("SELECT vlan_id, COUNT(*) AS n FROM net_ports WHERE property_id = ? AND vlan_id IS NOT NULL AND uplink = 0 GROUP BY vlan_id", [pid]);
  return rows.map((v) => ({ id: Number(v.vlan_id), name: v.name, clients: Number(v.clients), downBps: n0(v.in_bps), upBps: n0(v.out_bps),
    ports: Number((ports.find((p) => Number(p.vlan_id) === Number(v.vlan_id)) || {}).n || 0) }));
}
async function clients(pid, { vlan = null, q = "", active = true, limit = 2000 } = {}) {
  const where = ["c.property_id = ?"], params = [pid];
  if (active) { where.push("c.last_seen_at >= ?"); params.push(new Date(Date.now() - ACTIVE_MS()).toISOString()); }
  if (vlan != null) { where.push("c.vlan_id = ?"); params.push(vlan); }
  const rows = await db.all(`SELECT c.*, d.name AS device_name, d.kind AS device_kind FROM net_clients c LEFT JOIN net_devices d ON d.id = c.device_id
    WHERE ${where.join(" AND ")} ORDER BY c.vlan_id, c.ip, c.mac LIMIT ?`, [...params, Math.min(5000, limit)]);
  const needle = String(q || "").toLowerCase();
  const out = rows.map((c) => ({ mac: c.mac, ip: c.ip, hostname: c.hostname, vendor: c.vendor, randomised: !!Number(c.randomised), vlan: n0(c.vlan_id),
    deviceId: c.device_id, deviceName: c.device_name || "", deviceKind: c.device_kind || "", ifIndex: n0(c.if_index), portName: c.port_name,
    sharedPort: !!Number(c.shared_port), downBps: n0(c.in_bps), upBps: n0(c.out_bps), wireless: !!Number(c.wireless), signalDbm: n0(c.signal_dbm), firstSeenAt: iso(c.first_seen_at), lastSeenAt: iso(c.last_seen_at),
    active: Date.now() - Date.parse(iso(c.last_seen_at)) < ACTIVE_MS() }));
  return needle ? out.filter((c) => [c.mac, c.ip, c.hostname, c.vendor, c.deviceName, c.portName].some((x) => String(x || "").toLowerCase().includes(needle))) : out;
}
/** Traffic points, oldest first. Long ranges are averaged into buckets so a chart never gets more than ~300 points. */
async function traffic(pid, scope, key, hours) {
  const from = new Date(Date.now() - hours * 3600000).toISOString();
  const rows = await db.all("SELECT at, in_bps, out_bps FROM net_traffic WHERE property_id = ? AND scope = ? AND skey = ? AND at >= ? ORDER BY at", [pid, scope, key, from]);
  const bucket = Math.max(MIN, Math.ceil((hours * 3600000) / 300 / MIN) * MIN);
  const out = new Map();
  for (const r of rows) {
    const b = Math.floor(Date.parse(iso(r.at)) / bucket) * bucket;
    const x = out.get(b) || { n: 0, d: 0, u: 0 }; x.n++; x.d += Number(r.in_bps); x.u += Number(r.out_bps); out.set(b, x);
  }
  return [...out].map(([b, x]) => ({ at: new Date(b).toISOString(), downBps: Math.round(x.d / x.n), upBps: Math.round(x.u / x.n) }));
}
/** One device's health over time (CPU %, memory %, temperature), averaged into at most ~300 points. */
async function health(pid, deviceId, hours) {
  const from = new Date(Date.now() - hours * 3600000).toISOString();
  const rows = await db.all("SELECT at, cpu_pct, mem_pct, temp_c FROM net_health WHERE property_id = ? AND device_id = ? AND at >= ? ORDER BY at", [pid, deviceId, from]);
  const bucket = Math.max(MIN, Math.ceil((hours * 3600000) / 300 / MIN) * MIN);
  const out = new Map();
  const add = (x, k, v) => { if (v != null) { x[k] = (x[k] || 0) + Number(v); x[k + "n"] = (x[k + "n"] || 0) + 1; } };
  for (const r of rows) {
    const b = Math.floor(Date.parse(iso(r.at)) / bucket) * bucket;
    const x = out.get(b) || {}; add(x, "c", r.cpu_pct); add(x, "m", r.mem_pct); add(x, "t", r.temp_c); out.set(b, x);
  }
  const avg = (x, k, dp = 0) => (x[k + "n"] ? Math.round((x[k] / x[k + "n"]) * 10 ** dp) / 10 ** dp : null);
  return [...out].map(([b, x]) => ({ at: new Date(b).toISOString(), cpuPct: avg(x, "c"), memPct: avg(x, "m"), tempC: avg(x, "t", 1) }));
}
/** One port's traffic over time (5-minute averages; longer ranges averaged further). Download = what the port sent. */
async function portTraffic(pid, deviceId, ifIndex, hours) {
  const from = new Date(Date.now() - hours * 3600000).toISOString();
  const rows = await db.all("SELECT at, in_bps, out_bps FROM net_port_traffic WHERE property_id = ? AND device_id = ? AND if_index = ? AND at >= ? ORDER BY at", [pid, deviceId, ifIndex, from]);
  const bucket = Math.max(PORT_BUCKET, Math.ceil((hours * 3600000) / 300 / PORT_BUCKET) * PORT_BUCKET);
  const out = new Map();
  for (const r of rows) {
    const b = Math.floor(Date.parse(iso(r.at)) / bucket) * bucket;
    const x = out.get(b) || { n: 0, i: 0, o: 0 }; x.n++; x.i += Number(r.in_bps); x.o += Number(r.out_bps); out.set(b, x);
  }
  return [...out].map(([b, x]) => ({ at: new Date(b).toISOString(), downBps: Math.round(x.o / x.n), upBps: Math.round(x.i / x.n) }));
}
const portDays = () => PORT_DAYS();

/**
 * The map: equipment as nodes, and the cables between them as links, from what each port says is behind it (LLDP, CDP,
 * MikroTik neighbours, or the settings). A neighbour is matched by its address first, then by name; one that the collector
 * does not read shows as an unknown node so nothing on the cable is hidden. Each link carries its port's speed, traffic and
 * how full it is. The internet links hang off the router(s).
 */
async function topology(pid) {
  const devs = await devices(pid);
  const counts = await db.all(`SELECT device_id, COUNT(*) AS n, SUM(wireless) AS w FROM net_clients WHERE property_id = ? AND last_seen_at >= ? AND device_id IS NOT NULL GROUP BY device_id`,
    [pid, new Date(Date.now() - ACTIVE_MS()).toISOString()]);
  const nodes = new Map();
  const norm = (x) => String(x || "").trim().toLowerCase();
  const short = (x) => norm(x).split(".")[0];
  const byAddr = new Map(), byName = new Map();
  for (const d of devs) {
    const c = counts.find((x) => x.device_id === d.id) || {};
    nodes.set(d.id, { id: d.id, name: d.name, kind: d.kind, vendor: d.vendor, address: d.address, status: d.status, cpuPct: d.cpuPct, memPct: d.memPct, tempC: d.tempC,
      portsUp: d.portsUp, portsTotal: d.portsTotal, clients: Number(c.n || 0), wireless: Number(c.w || 0), external: false });
    if (d.address) byAddr.set(norm(d.address), d.id);
    for (const n of [d.name, d.key, d.sysName]) if (n) { byName.set(norm(n), d.id); byName.set(short(n), d.id); }
  }
  const links = new Map();
  for (const d of devs) {
    for (const p of d.ports) {
      if (!p.neighbor && !p.neighborAddr) continue;
      let to = (p.neighborAddr && byAddr.get(norm(p.neighborAddr))) || byName.get(norm(p.neighbor)) || byName.get(short(p.neighbor));
      if (to === d.id) continue;
      if (!to) {
        const internet = /^(isp|internet|wan|uplink to isp)$/i.test(p.neighbor || "");
        to = internet ? "internet" : "ext:" + (norm(p.neighbor) || norm(p.neighborAddr));
        if (!nodes.has(to)) nodes.set(to, { id: to, name: internet ? "Internet" : p.neighbor || p.neighborAddr, kind: internet ? "internet" : "unknown", vendor: "",
          address: p.neighborAddr || "", status: internet ? "up" : "unknown", cpuPct: null, memPct: null, tempC: null, portsUp: 0, portsTotal: 0, clients: 0, wireless: 0, external: true });
      }
      const key = [d.id, to].sort().join("|");
      const side = { node: d.id, port: p.name, ifIndex: p.ifIndex, up: p.up, speedMbps: p.speedMbps, inBps: p.inBps, outBps: p.outBps };
      const l = links.get(key);
      if (!l) links.set(key, { id: key, a: side, b: { node: to, port: "", ifIndex: null, up: null, speedMbps: null, inBps: null, outBps: null } });
      else if (l.b.node === d.id && l.b.ifIndex == null) l.b = side; // the far end reported the same cable
    }
  }
  // the internet links, on the router(s), when no port already leads there
  const isp = await db.all("SELECT id, label, is_primary FROM isp_links WHERE property_id = ? ORDER BY is_primary DESC, label", [pid]);
  const routers = devs.filter((d) => d.kind === "router" || d.kind === "firewall");
  if (isp.length && routers.length && !nodes.has("internet")) {
    const last = [];
    for (const l of isp) last.push((await db.get("SELECT status FROM isp_readings WHERE isp_link_id = ? ORDER BY timestamp DESC LIMIT 1", [l.id])) || { status: "unknown" });
    const status = last.some((x) => x.status === "healthy") ? "up" : last.some((x) => x.status === "degraded") ? "degraded" : last.every((x) => x.status === "unknown") ? "unknown" : "down";
    nodes.set("internet", { id: "internet", name: "Internet", kind: "internet", vendor: "", address: isp.map((l) => l.label).join(", "), status, cpuPct: null, memPct: null, tempC: null,
      portsUp: 0, portsTotal: 0, clients: 0, wireless: 0, external: true });
    for (const r of routers) links.set(r.id + "|internet", { id: r.id + "|internet", a: { node: r.id, port: "", ifIndex: null, up: status !== "down", speedMbps: null, inBps: null, outBps: null },
      b: { node: "internet", port: "", ifIndex: null, up: null, speedMbps: null, inBps: null, outBps: null } });
  }
  const out = [...links.values()].map((l) => {
    const m = l.a.inBps != null || l.a.outBps != null ? l.a : l.b;
    const speed = Math.max(l.a.speedMbps || 0, l.b.speedMbps || 0) || null;
    const peak = Math.max(m.inBps || 0, m.outBps || 0);
    return { ...l, speedMbps: speed, up: l.a.up !== false && l.b.up !== false, util: speed && (m.inBps != null || m.outBps != null) ? Math.min(100, Math.round((peak / (speed * 1e6)) * 1000) / 10) : null };
  });
  const c = await row(pid);
  return { nodes: [...nodes.values()], links: out, reportedAt: c ? iso(c.reported_at) : null, simulated: await simulated(pid) };
}
async function overview(pid) {
  const d = await db.all("SELECT kind, status, COUNT(*) AS n FROM net_devices WHERE property_id = ? GROUP BY kind, status", [pid]);
  const count = (f) => d.filter(f).reduce((n, x) => n + Number(x.n), 0);
  const v = await vlans(pid);
  const active = await db.get("SELECT COUNT(*) AS n FROM net_clients WHERE property_id = ? AND last_seen_at >= ?", [pid, new Date(Date.now() - ACTIVE_MS()).toISOString()]);
  const down = await db.all("SELECT id, name, kind, down_since, ticket_id FROM net_devices WHERE property_id = ? AND status = 'down' ORDER BY down_since", [pid]);
  const c = await row(pid);
  return {
    collector: shape(c, await simulated(pid)),
    equipment: { total: count(() => true), up: count((x) => x.status === "up"), down: count((x) => x.status === "down"),
      byKind: Object.fromEntries(["router", "firewall", "switch", "ap", "other"].map((k) => [k, count((x) => x.kind === k)])) },
    down: down.map((x) => ({ id: x.id, name: x.name, kind: x.kind, downSince: iso(x.down_since), ticketId: x.ticket_id || null })),
    activeDevices: Number(active.n), vlans: v,
    traffic: { downBps: v.reduce((n, x) => n + (x.downBps || 0), 0), upBps: v.reduce((n, x) => n + (x.upBps || 0), 0) },
  };
}

module.exports = { row, simulated, createPassword, remove, shape, checkReport, checkBox, Clash, parse, ingest, report, sweepProperty, sweepAll, prune, simReport, catchUp,
  devices, vlans, clients, traffic, overview, health, portTraffic, portDays, topology, Bad, linkStatus, mac, randomised };
