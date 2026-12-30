// Internet links (the property's ISPs): their health readings, switching to another link by hand, the history of
// switches, and automatic failover after several bad readings in a row. Audited.
const repo = require("../db/repository");
const scope = require("../lib/scope");
const { requireAuth } = require("../lib/auth");
const perms = require("../lib/permissions");

// Network data: people with "See internet links" at this property (admins: any property).
function staffOfProperty(auth, res, propertyId) {
  if (!perms.can(auth, "network.view") || !scope.canReach(auth, propertyId)) {
    res.statusCode = 403;
    res.end(JSON.stringify({ error: "forbidden", detail: "staff of this property only" }));
    return false;
  }
  return true;
}

const BASELINE = {
  safaricom: { latency: 55, jitter: 130, loss: 0.4 },
  starlink: { latency: 32, jitter: 12, loss: 0.1 },
  faiba: { latency: 40, jitter: 15, loss: 0.2 },
};

// Stands in for the real per-ISP probe containers on the Proxmox edge node.
// Produces a reading and persists it — real version replaces just this
// function's body with an actual ping/HTTP/SNMP probe.
async function probeAndRecord(link) {
  const b = BASELINE[link.provider] || { latency: 60, jitter: 40, loss: 1 };
  const latency = Math.round(b.latency + Math.random() * b.jitter);
  const loss = +(Math.random() * b.loss).toFixed(2);
  const down = +(latency < 80 ? 40 + Math.random() * 60 : 5 + Math.random() * 15).toFixed(1);
  const up = +(down * 0.15).toFixed(1);
  let status = "healthy";
  if (latency > 150 || loss > 1.5) status = "degraded";
  if (latency > 400 || loss > 5) status = "down";

  const reading = {
    ispLinkId: link.id, latencyMs: latency, packetLossPct: loss,
    throughputDownMbps: down, throughputUpMbps: up, status,
  };
  await repo.insertReading(reading);
  return reading;
}

// A stored reading in the same shape as a fresh probe, or null when the link has none yet.
function shapeStored(r) {
  if (!r) return null;
  return { ispLinkId: r.isp_link_id, latencyMs: Number(r.latency_ms), packetLossPct: Number(r.packet_loss_pct),
    throughputDownMbps: r.throughput_down_mbps == null ? null : Number(r.throughput_down_mbps), throughputUpMbps: r.throughput_up_mbps == null ? null : Number(r.throughput_up_mbps),
    status: r.status, at: r.timestamp instanceof Date ? r.timestamp.toISOString() : r.timestamp };
}

// GET /v1/properties/:propertyId/network/links
async function listLinks(req, res, params) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!staffOfProperty(auth, res, params.propertyId)) return;

  const links = await repo.listIspLinks(params.propertyId);
  // Real readings come from the property's network collector (lib/netplatform.js). Made-up probes only on a
  // developer's PC for a property without one; elsewhere the latest real reading, or none yet.
  const sim = await require("../lib/netplatform").simulated(params.propertyId);
  const withReadings = await Promise.all(
    links.map(async (l) => ({ ...l, latestReading: sim ? await probeAndRecord(l) : shapeStored((await repo.readingsHistory(l.id, 1))[0]) }))
  );
  res.end(JSON.stringify({ links: withReadings }));
}

// GET /v1/properties/:propertyId/network/links/:linkId/readings
async function linkReadings(req, res, params) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!staffOfProperty(auth, res, params.propertyId)) return;

  const link = await repo.getIspLink(params.linkId);
  if (!link || link.property_id !== params.propertyId) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: "not_found" }));
  }
  const asked = Number(new URL(req.url, "http://x").searchParams.get("limit")) || 12;
  const limit = Math.min(Math.max(Math.floor(asked), 1), 48);
  // Simulated probes: only top up when there is not enough history yet, so viewing the page never grows the table.
  if (await require("../lib/netplatform").simulated(params.propertyId)) {
    const have = (await repo.readingsHistory(params.linkId, limit)).length;
    for (let i = have; i < limit; i++) await probeAndRecord(link);
  }
  const readings = (await repo.readingsHistory(params.linkId, limit)).reverse(); // oldest first, ready to chart
  res.end(JSON.stringify({ readings }));
}

// POST /v1/properties/:propertyId/network/failover   body: { toLinkId, reason }
async function failover(req, res, params, body) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!perms.requirePerm(auth, res, "network.failover")) return;
  if (!staffOfProperty(auth, res, params.propertyId)) return; // a manager may only switch their own property

  const { toLinkId, reason } = body;
  const target = await repo.getIspLink(toLinkId);
  if (!target || target.property_id !== params.propertyId) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: "invalid_request", detail: "toLinkId not found on this property" }));
  }

  const links = await repo.listIspLinks(params.propertyId);
  const current = links.find((l) => l.is_primary);

  await repo.setPrimaryLink(params.propertyId, toLinkId);
  const eventId = await repo.recordFailover({
    propertyId: params.propertyId, fromLinkId: current ? current.id : null,
    toLinkId, trigger: "manual", triggeredBy: auth.sub, reason: reason || "manual switch",
  });
  await repo.audit(auth.sub, "network.failover", {
    propertyId: params.propertyId, from: current ? current.id : null, to: toLinkId, reason,
  });

  res.statusCode = 200;
  res.end(JSON.stringify({ eventId, newPrimary: target.label }));
}

// GET /v1/properties/:propertyId/network/failover-history
async function failoverHistory(req, res, params) {
  const auth = requireAuth(req, res);
  if (!auth) return;
  if (!staffOfProperty(auth, res, params.propertyId)) return;
  const events = await repo.listFailoverHistory(params.propertyId);
  res.end(JSON.stringify({ events }));
}

// Auto-failover sweep — sustained degradation only, never a single bad
// reading, per the spec. Called on a timer from server.js.
async function checkAutoFailover(propertyId, consecutiveBadReadings = 3) {
  const links = await repo.listIspLinks(propertyId);
  const primary = links.find((l) => l.is_primary);
  if (!primary) return null;

  let badCount = 0;
  if (await require("../lib/netplatform").simulated(propertyId)) {
    for (let i = 0; i < consecutiveBadReadings; i++) {
      const r = await probeAndRecord(primary);
      if (r.status !== "healthy") badCount++;
    }
  } else {
    // Real readings from the property's collector: the latest ones, and only if they are recent. Old readings (the
    // collector is quiet) are no reason to switch: that case is a "monitoring box stopped reporting" ticket instead.
    const recent = (await repo.readingsHistory(primary.id, consecutiveBadReadings)).filter((r) => {
      const at = r.timestamp instanceof Date ? r.timestamp.getTime() : Date.parse(String(r.timestamp).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(r.timestamp)) ? "" : "Z"));
      return Date.now() - at < 5 * 60000;
    });
    if (recent.length < consecutiveBadReadings) return null;
    badCount = recent.filter((r) => r.status !== "healthy").length;
  }
  if (badCount < consecutiveBadReadings) return null;

  const backup = links.find((l) => !l.is_primary);
  if (!backup) {
    // Nothing to fail over to: tell a human, via the support queue (L2 engineers).
    await require("../db/support").raiseMonitoringTicket({
      propertyId, category: "network", priority: "P1",
      title: `Internet down: ${primary.label} degraded and no backup link`,
      description: "Raised automatically by Maiki Connect after 3 consecutive bad readings with no healthy backup.",
    });
    return null;
  }

  await repo.setPrimaryLink(propertyId, backup.id);
  const eventId = await repo.recordFailover({
    propertyId, fromLinkId: primary.id, toLinkId: backup.id,
    trigger: "auto", triggeredBy: "system", reason: `sustained degradation on ${primary.label}`,
  });
  await repo.audit("system", "network.auto_failover", { propertyId, from: primary.id, to: backup.id });
  return eventId;
}

module.exports = { listLinks, linkReadings, failover, failoverHistory, checkAutoFailover };
