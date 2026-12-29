// The network platform's API: equipment, VLANs, devices on the network and traffic (lib/netplatform.js), the
// collector's password, and the signed reports the collector sends.
const db = require("../db/connection");
const repo = require("../db/repository");
const scope = require("../lib/scope");
const perms = require("../lib/permissions");
const stepup = require("../lib/stepup");
const tenant = require("../lib/tenant");
const rl = require("../lib/ratelimit");
const threats = require("../lib/threats");
const { clientIp } = require("../lib/reqctx");
const { requireAuth } = require("../lib/auth");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");
const NP = require("../lib/netplatform");

const json = (res, code, body) => { res.statusCode = code; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(body)); };
const qs = (req) => new URL(req.url, "http://x").searchParams;
function allowed(req, res, pid, perm) {
  const auth = requireAuth(req, res); if (!auth) return null;
  if (!perms.can(auth, perm)) throw new HttpError(403, "forbidden", "your role cannot see this");
  if (!scope.canReach(auth, pid)) throw new HttpError(404, "not_found");
  if (req.method === "POST" && perm === "network.setup") stepup.requireFresh(auth);
  return auth;
}
const publish = (pid) => { try { require("../lib/events").publish({ type: "network", propertyId: pid }); } catch { /* live updates are a nicety */ } };

// GET /v1/properties/:propertyId/network/overview
async function overview(req, res, { propertyId: pid }) {
  if (!allowed(req, res, pid, "network.view")) return;
  await NP.catchUp(pid);
  json(res, 200, await NP.overview(pid));
}
// GET /v1/properties/:propertyId/network/devices   switches, router, access points, with their ports
async function devices(req, res, { propertyId: pid }) {
  if (!allowed(req, res, pid, "network.devices")) return;
  await NP.catchUp(pid);
  json(res, 200, { devices: await NP.devices(pid) });
}
// GET /v1/properties/:propertyId/network/vlans
async function vlans(req, res, { propertyId: pid }) {
  if (!allowed(req, res, pid, "network.devices")) return;
  await NP.catchUp(pid);
  json(res, 200, { vlans: await NP.vlans(pid) });
}
// GET /v1/properties/:propertyId/network/clients?vlan=&q=&all=1   devices seen on the network (active ones unless all=1)
async function clients(req, res, { propertyId: pid }) {
  if (!allowed(req, res, pid, "network.devices")) return;
  const q = qs(req);
  const vlan = q.get("vlan") ? Number(q.get("vlan")) : null;
  if (vlan != null && !(Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094)) throw new HttpError(400, "invalid_request", "vlan must be 1 to 4094");
  const search = V.text(q.get("q"), { field: "search", max: 100 }) || "";
  await NP.catchUp(pid);
  json(res, 200, { clients: await NP.clients(pid, { vlan, q: search, active: q.get("all") !== "1" }) });
}
// GET /v1/properties/:propertyId/network/traffic?scope=total|vlan|link&key=&hours=24
async function traffic(req, res, { propertyId: pid }) {
  const q = qs(req);
  const sc = V.oneOf(q.get("scope") || "total", ["total", "vlan", "link"], { field: "scope" });
  if (!allowed(req, res, pid, sc === "link" ? "network.view" : "network.devices")) return;
  const key = sc === "total" ? "all" : V.text(q.get("key"), { field: "key", max: 64, required: true, min: 1 });
  const hours = Math.min(168, Math.max(1, Math.floor(Number(q.get("hours")) || 24)));
  await NP.catchUp(pid);
  json(res, 200, { scope: sc, key, hours, points: await NP.traffic(pid, sc, key, hours) });
}

// GET /v1/properties/:propertyId/network/collector
async function collectorGet(req, res, { propertyId: pid }) {
  if (!allowed(req, res, pid, "network.view")) return;
  json(res, 200, { collector: NP.shape(await NP.row(pid), await NP.simulated(pid)) });
}
// POST /v1/properties/:propertyId/network/collector   { action: "password" | "remove" }
//   password: makes a new collector password (shown once; the old one stops working at once)
async function collectorSave(req, res, { propertyId: pid }, b) {
  const auth = allowed(req, res, pid, "network.setup"); if (!auth) return;
  const action = V.oneOf(b && b.action, ["password", "remove"], { field: "action" });
  if (action === "remove") {
    await NP.remove(pid);
    await repo.audit(auth.sub, "network.collector_removed", { propertyId: pid });
    publish(pid);
    return json(res, 200, { collector: NP.shape(null, await NP.simulated(pid)) });
  }
  const had = !!(await NP.row(pid));
  const password = await NP.createPassword(pid, auth.sub);
  await repo.audit(auth.sub, had ? "network.collector_password_changed" : "network.collector_created", { propertyId: pid });
  publish(pid);
  json(res, 200, { collector: NP.shape(await NP.row(pid), false), password });
}

// POST /v1/network/collector/:propertyId/report   signed by the property's collector (x-maiki-timestamp, x-maiki-signature)
async function report(req, res, { propertyId: pid }, b, rawBody) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid)) throw new HttpError(404, "not_found");
  // Limits: per sender before the signature is checked (so forged reports from elsewhere can't use up the box's
  // allowance and silence it), and per property only for reports that are really signed.
  const ip = clientIp(req);
  if (!rl.hit(`network-report-from:${pid}:${ip}`, 60, 60000).allowed) throw new HttpError(429, "rate_limited", "too many reports");
  const out = await tenant.system(async () => {
    const why = await NP.checkReport(pid, req.headers["x-maiki-timestamp"], req.headers["x-maiki-signature"], rawBody || "");
    if (why) {
      await repo.audit("system", "network.report_refused", { propertyId: pid, reason: why });
      throw new HttpError(401, "unauthorized", "report not accepted");
    }
    if (!rl.hit(`network-report:${pid}`, 30, 60000).allowed) throw new HttpError(429, "rate_limited", "too many reports");
    // the box itself: a second machine sending with the same password is refused while the first one still reports
    try {
      const moved = await NP.checkBox(pid, b && b.box, ip);
      if (moved) await repo.audit("system", "network.collector_box_changed", { propertyId: pid, from: moved.from, to: ip });
    } catch (e) {
      if (!(e instanceof NP.Clash)) throw e;
      await repo.audit("system", "network.report_refused", { propertyId: pid, reason: "second box", firstBox: e.firstIp, otherBox: ip });
      await threats.raise("collector_clone", { ip, detail: { propertyId: pid, reportingBox: e.firstIp } });
      throw new HttpError(409, "box_conflict", "another box is already reporting with this password; make a new collector password in the portal");
    }
    try { return await NP.report(pid, b || {}, (b && b.version) || ""); } catch (e) {
      if (!(e instanceof NP.Bad)) throw e;
      await db.run("UPDATE net_collectors SET last_error = ? WHERE property_id = ?", [e.message.slice(0, 200), pid]);
      throw new HttpError(400, "invalid_request", e.message);
    }
  });
  publish(pid);
  json(res, 200, { ok: true, ...out });
}

// GET /v1/properties/:propertyId/network/topology   the live map: equipment, the cables between them, how full each one is
async function topology(req, res, { propertyId: pid }) {
  if (!allowed(req, res, pid, "network.devices")) return;
  await NP.catchUp(pid);
  json(res, 200, await NP.topology(pid));
}
async function deviceOf(pid, deviceId) {
  if (!/^netdev_[0-9a-f]{16}$/.test(String(deviceId))) throw new HttpError(404, "not_found");
  const d = await db.get("SELECT id FROM net_devices WHERE id = ? AND property_id = ?", [deviceId, pid]);
  if (!d) throw new HttpError(404, "not_found");
  return d.id;
}
// GET /v1/properties/:propertyId/network/devices/:deviceId/health?hours=24   CPU, memory, temperature over time
async function deviceHealth(req, res, { propertyId: pid, deviceId }) {
  if (!allowed(req, res, pid, "network.devices")) return;
  const id = await deviceOf(pid, deviceId);
  const hours = Math.min(168, Math.max(1, Math.floor(Number(qs(req).get("hours")) || 24)));
  await NP.catchUp(pid);
  json(res, 200, { deviceId: id, hours, points: await NP.health(pid, id, hours) });
}
// GET /v1/properties/:propertyId/network/devices/:deviceId/ports/:ifIndex/traffic?hours=6   one port's traffic (5-minute averages)
async function portTraffic(req, res, { propertyId: pid, deviceId, ifIndex }) {
  if (!allowed(req, res, pid, "network.devices")) return;
  const id = await deviceOf(pid, deviceId);
  const i = Number(ifIndex);
  if (!Number.isInteger(i) || i < 0 || i > 2 ** 31 - 1) throw new HttpError(404, "not_found");
  const hours = Math.min(NP.portDays() * 24, Math.max(1, Math.floor(Number(qs(req).get("hours")) || 6)));
  await NP.catchUp(pid);
  json(res, 200, { deviceId: id, ifIndex: i, hours, points: await NP.portTraffic(pid, id, i, hours) });
}

module.exports = { overview, devices, vlans, clients, traffic, topology, deviceHealth, portTraffic, collectorGet, collectorSave, report };
