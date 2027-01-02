// The Maiki OS server: one plain Node http server for every app (staff portal, technician app, guest page, TV).
//   routes     the table below maps each address to its handler in routes/ (write routes are checked for an audit
//              line by test/test_audit_coverage.js); modules switched off with MAIKI_MODULES_OFF lose their routes.
//   requests   size, header and time limits, the Host check, rate limits, security headers and threat detection run
//              before any handler; bodies must be JSON; errors become { error, detail } with the right status.
//   pages      the built apps (client/dist) are served with a strict content security policy.
//   background the sweeps that run on a timer (alerts, SLA clocks, nightly billing, auto check-out, cameras, energy,
//              network, backups' health) start at the bottom.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { login, requireAuth } = require("./lib/auth");
const repo = require("./db/repository");
const payments = require("./routes/payments");
const network = require("./routes/network");
const netplatform = require("./routes/netplatform");
const access = require("./routes/access");
const users = require("./routes/users");
const userstate = require("./lib/userstate");
const perms = require("./lib/permissions");
const hospitality = require("./routes/hospitality");
const support = require("./routes/support");
const auth = require("./routes/auth");
const me = require("./routes/me");
const guest = require("./routes/guest");
const notify = require("./lib/notify");
const property = require("./routes/property");
const propertyDb = require("./db/property");
const supportDb = require("./db/support");
const rl = require("./lib/ratelimit");
const { HttpError } = require("./lib/errors");
const tenant = require("./lib/tenant");
const migrate = require("./db/migrate");
const hosts = require("./lib/hosts");
const reqctx = require("./lib/reqctx");
const security = require("./routes/security");
const integrations = require("./routes/integrations");
const poslink = require("./routes/poslink");
const setup = require("./routes/setup");
const properties = require("./routes/properties");
const dispatch = require("./routes/dispatch");
const bulk = require("./routes/bulk");
const live = require("./lib/live");
const requests = require("./routes/requests");
const schedules = require("./routes/schedules");
const energy = require("./routes/energy");
const media = require("./routes/media");
const vision = require("./routes/vision");
const reports = require("./routes/reports");
const propnames = require("./lib/propnames");
const threats = require("./lib/threats");
const photos = require("./lib/photos");
// The routes the technician outbox sends offline actions to: a repeat with the same Idempotency-Key is answered, not run again.
const { idempotent } = require("./lib/idempotency");

const modules = require("./lib/modules");

const PORT = process.env.PORT || 4000;

function route(method, pattern, handler, opts = {}) {
  const paramNames = [];
  const regex = new RegExp(
    "^" +
      pattern.replace(/:([A-Za-z]+)/g, (_, name) => {
        paramNames.push(name);
        return "([^/]+)";
      }) +
      "$"
  );
  return { method, pattern, regex, paramNames, handler, maxBody: opts.maxBody, stream: !!opts.stream };
}

const routes = [
  route("POST", "/v1/auth/login", auth.login),
  route("GET", "/v1/auth/dev-users", auth.devUsers),
  route("POST", "/v1/auth/refresh", auth.refresh),
  route("POST", "/v1/auth/mfa/verify", auth.mfaVerify),
  route("POST", "/v1/auth/mfa/email", auth.mfaEmail),
  route("POST", "/v1/auth/mfa/enroll", auth.mfaEnroll),
  route("POST", "/v1/auth/mfa/confirm", auth.mfaConfirm),
  route("POST", "/v1/auth/password", auth.changePassword),
  route("POST", "/v1/auth/recover", auth.recover),
  route("POST", "/v1/auth/step-up", auth.stepUp),
  route("POST", "/v1/auth/signout-all", auth.signoutAll),
  route("GET", "/v1/me", me.me),
  route("POST", "/v1/me/lang", me.setMyLang),
  route("POST", "/v1/me/email", me.setMyEmail),
  route("POST", "/v1/me/email/confirm", me.confirmMyEmail),
  route("POST", "/v1/me/email/remove", me.removeMyEmail),
  route("GET", "/v1/me/push", me.myPush),
  route("POST", "/v1/me/push", me.addPush),
  route("POST", "/v1/me/push/delete", me.removePush),
  route("POST", "/v1/me/notifications", me.setMyNotifications),
  route("GET", "/v1/me/inbox", me.myInbox),
  route("POST", "/v1/events/ticket", live.issue),
  route("GET", "/v1/events", live.stream),
  route("POST", "/v1/me/inbox/read", me.readInbox),
  route("GET", "/v1/admin/notifications", me.listNotifications),
  route("GET", "/v1/admin/backups", me.backups),
  route("GET", "/v1/admin/servers", me.servers),
  route("POST", "/v1/admin/servers/check", me.checkServers),
  route("POST", "/v1/admin/notifications/run", me.runNotifications),
  route("POST", "/v1/admin/users/:userId/reset-mfa", auth.adminResetMfa),
  route("POST", "/v1/admin/users/:userId/reset-password", auth.adminResetPassword),
  route("GET", "/v1/admin/users", users.list),
  route("POST", "/v1/admin/users", users.create),
  route("POST", "/v1/admin/users/:userId", users.update),
  route("POST", "/v1/admin/users/:userId/disable", users.disable),
  route("POST", "/v1/admin/users/:userId/enable", users.enable),
  route("POST", "/v1/admin/users/:userId/signout", users.signout),
  route("GET", "/v1/admin/teams", users.teams),
  route("POST", "/v1/admin/teams/:teamId/members", users.setTeamMember),
  route("POST", "/v1/admin/teams/:teamId/members/:userId/delete", users.removeTeamMember),
  route("GET", "/v1/admin/access", access.get),
  route("POST", "/v1/admin/access", access.change),
  route("POST", "/v1/admin/access/reset", access.reset),

  route("POST", "/v1/properties/:propertyId/invoices", payments.createInvoice),
  route("GET", "/v1/properties/:propertyId/finance", require("./routes/finance").read),
  route("POST", "/v1/properties/:propertyId/finance/repair", require("./routes/finance").repairCost),
  route("POST", "/v1/properties/:propertyId/finance", require("./routes/finance").write),
  route("GET", "/v1/properties/:propertyId/finance/day", require("./routes/finance").report),
  route("POST", "/v1/properties/:propertyId/finance/day", require("./routes/finance").close),
  route("GET", "/v1/invoices/:invoiceId", payments.getInvoice),
  route("POST", "/v1/invoices/:invoiceId/pay", payments.payInvoice),
  route("POST", "/v1/webhooks/mpesa/callback", payments.webhookHandler("mpesa")),
  route("POST", "/v1/webhooks/airtel/callback", payments.webhookHandler("airtel")),
  route("POST", "/v1/webhooks/mpesa/:propertyId/:token", payments.sandboxCallback("mpesa")),
  route("POST", "/v1/webhooks/airtel/:propertyId/:token", payments.sandboxCallback("airtel")),
  route("GET", "/v1/properties/:propertyId/payments/reconciliation", payments.reconciliation),
  route("POST", "/v1/properties/:propertyId/payments/reconciliation", payments.reconciliation),
  route("GET", "/v1/properties/:propertyId/transactions", payments.listTransactions),

  route("GET", "/v1/properties/:propertyId/network/links", network.listLinks),
  route("GET", "/v1/properties/:propertyId/network/links/:linkId/readings", network.linkReadings),
  route("POST", "/v1/properties/:propertyId/network/failover", network.failover),
  route("GET", "/v1/properties/:propertyId/network/failover-history", network.failoverHistory),
  route("GET", "/v1/properties/:propertyId/network/overview", netplatform.overview),
  route("GET", "/v1/properties/:propertyId/network/devices", netplatform.devices),
  route("GET", "/v1/properties/:propertyId/network/vlans", netplatform.vlans),
  route("GET", "/v1/properties/:propertyId/network/clients", netplatform.clients),
  route("GET", "/v1/properties/:propertyId/network/traffic", netplatform.traffic),
  route("GET", "/v1/properties/:propertyId/network/topology", netplatform.topology),
  route("GET", "/v1/properties/:propertyId/network/devices/:deviceId/health", netplatform.deviceHealth),
  route("GET", "/v1/properties/:propertyId/network/devices/:deviceId/ports/:ifIndex/traffic", netplatform.portTraffic),
  route("GET", "/v1/properties/:propertyId/network/collector", netplatform.collectorGet),
  route("POST", "/v1/properties/:propertyId/network/collector", netplatform.collectorSave),
  route("POST", "/v1/network/collector/:propertyId/report", netplatform.report, { maxBody: 4 * 1024 * 1024 }),
  route("GET", "/v1/properties/:propertyId/energy", energy.overview),
  route("GET", "/v1/properties/:propertyId/energy/history", energy.history),
  route("GET", "/v1/properties/:propertyId/energy/days", energy.days),
  route("GET", "/v1/properties/:propertyId/energy/events", energy.events),
  route("GET", "/v1/properties/:propertyId/energy/loads", energy.listLoads),
  route("POST", "/v1/properties/:propertyId/energy/loads", energy.createLoad),
  route("POST", "/v1/properties/:propertyId/energy/loads/typical", energy.typical),
  route("POST", "/v1/energy/loads/:id/switch", energy.switchLoad),
  route("POST", "/v1/energy/loads/:id", energy.updateLoad),
  route("POST", "/v1/energy/loads/:id/delete", energy.removeLoad),
  route("GET", "/v1/properties/:propertyId/energy/rooms", energy.rooms),
  route("POST", "/v1/properties/:propertyId/energy/rooms/saver", energy.roomSaver),
  route("GET", "/v1/properties/:propertyId/energy/assets", energy.listAssets),
  route("POST", "/v1/properties/:propertyId/energy/assets", energy.createAsset),
  route("POST", "/v1/energy/assets/:id", energy.updateAsset),
  route("POST", "/v1/energy/assets/:id/delete", energy.removeAsset),
  route("POST", "/v1/properties/:propertyId/energy/settings", energy.saveSettings),
  route("POST", "/v1/properties/:propertyId/energy/panels-cleaned", energy.panelsCleaned),
  route("POST", "/v1/properties/:propertyId/energy/insights/:key/ticket", energy.insightTicket),
  route("GET", "/v1/energy/portfolio", energy.portfolio),
  // Maiki Media (the property's own TV)
  route("GET", "/v1/properties/:propertyId/media", media.overview),
  route("GET", "/v1/properties/:propertyId/media/library", media.library),
  route("POST", "/v1/properties/:propertyId/media/scan", media.scanFolder),
  route("POST", "/v1/properties/:propertyId/media/uploads", media.uploadStart),
  route("POST", "/v1/media/uploads/:id/chunk", media.uploadChunk, { stream: true }),
  route("POST", "/v1/media/uploads/:id/finish", media.uploadFinish),
  route("POST", "/v1/media/uploads/:id/cancel", media.uploadCancel),
  route("POST", "/v1/media/items/:id", media.updateItem),
  route("POST", "/v1/media/items/:id/delete", media.removeItem),
  route("GET", "/v1/media/file/:id", media.file),
  route("HEAD", "/v1/media/file/:id", media.file),
  route("GET", "/v1/media/thumb/:id", media.thumb),
  route("HEAD", "/v1/media/thumb/:id", media.thumb),
  route("POST", "/v1/properties/:propertyId/media/channels", media.createChannel),
  route("POST", "/v1/media/channels/:id", media.updateChannel),
  route("POST", "/v1/media/channels/:id/delete", media.removeChannel),
  route("POST", "/v1/media/channels/:id/playlist", media.setPlaylist),
  route("GET", "/v1/media/channels/:id/guide", media.guide),
  route("POST", "/v1/media/channels/:id/slots", media.addSlot),
  route("POST", "/v1/media/slots/:id/delete", media.removeSlot),
  route("GET", "/v1/properties/:propertyId/media/campaigns", media.campaigns),
  route("POST", "/v1/properties/:propertyId/media/campaigns", media.createCampaign),
  route("POST", "/v1/media/campaigns/:id", media.updateCampaign),
  route("POST", "/v1/media/campaigns/:id/delete", media.removeCampaign),
  route("POST", "/v1/properties/:propertyId/media/messages", media.createMessage),
  route("POST", "/v1/media/messages/:id/delete", media.endMessage),
  route("GET", "/v1/properties/:propertyId/media/screens", media.listScreens),
  route("POST", "/v1/properties/:propertyId/media/screens", media.pairScreen),
  route("POST", "/v1/properties/:propertyId/media/screens/tune", media.tuneScreens),
  route("POST", "/v1/media/screens/:id", media.updateScreen),
  route("POST", "/v1/media/screens/:id/delete", media.removeScreen),
  route("POST", "/v1/properties/:propertyId/media/settings", media.saveSettings),
  route("GET", "/v1/properties/:propertyId/media/watch", media.staffWatch),
  route("GET", "/v1/properties/:propertyId/media/store", media.storeGet),
  route("GET", "/v1/properties/:propertyId/media/convert", media.convertGet),
  route("POST", "/v1/properties/:propertyId/media/store", media.storeSave),
  route("POST", "/v1/properties/:propertyId/media/store/test", media.storeTest),
  // the TV player (/tv): pairing without sign-in, then its screen key
  route("POST", "/v1/tv/pair", media.tvPair),
  route("POST", "/v1/tv/pair/poll", media.tvPairPoll),
  route("GET", "/v1/tv/state", media.tvState),
  route("GET", "/v1/tv/channels/:id/schedule", media.tvSchedule),
  route("GET", "/v1/tv/guide", media.tvGuide),
  route("GET", "/v1/tv/films", media.tvFilms),
  route("POST", "/v1/tv/plays", media.tvPlays),
  route("GET", "/v1/tv/channels/:id/live", media.tvLive),
  route("GET", "/v1/tv/live/:token", media.tvLiveFile),
  route("GET", "/v1/tv/commands", media.tvCommands),
  route("GET", "/v1/guest/media/tv", media.guestTv),
  route("GET", "/v1/guest/media/watch", media.guestWatch),
  route("POST", "/v1/guest/media/tv", media.guestTvCommand),
  // Maiki Vision (CCTV)
  route("GET", "/v1/properties/:propertyId/vision", vision.overview),
  route("GET", "/v1/vision/cameras/:id/frame", vision.frame),
  route("POST", "/v1/vision/cameras/:id/snapshot", vision.snapshot),
  route("GET", "/v1/properties/:propertyId/vision/events", vision.events),
  route("POST", "/v1/properties/:propertyId/vision/events/ack-all", vision.ackAll),
  route("GET", "/v1/vision/events/:id/frame", vision.eventFrame),
  route("POST", "/v1/vision/events/:id/ack", vision.ack),
  route("POST", "/v1/vision/events/:id/ticket", vision.ticket),
  route("POST", "/v1/properties/:propertyId/vision/cameras", vision.createCamera),
  route("POST", "/v1/properties/:propertyId/vision/cameras/test", vision.testCamera),
  route("POST", "/v1/properties/:propertyId/vision/cameras/probe", vision.probeCamera),
  route("GET", "/v1/properties/:propertyId/vision/brands", vision.brands),
  route("POST", "/v1/vision/cameras/:id", vision.updateCamera),
  route("POST", "/v1/vision/cameras/:id/delete", vision.removeCamera),
  route("POST", "/v1/properties/:propertyId/vision/settings", vision.saveSettings),
  route("GET", "/v1/properties/:propertyId/vision/views", vision.views),
  route("GET", "/v1/vision/cameras/:id/live", vision.live),
  route("GET", "/v1/vision/stream/:token", vision.stream),
  route("GET", "/v1/vision/cameras/:id/recordings", vision.recordings),
  route("GET", "/v1/vision/cameras/:id/playback", vision.playback),
  route("GET", "/v1/vision/clip/:token", vision.clip),
  route("GET", "/v1/vision/events/:id/clip", vision.eventClip),
  route("GET", "/v1/vision/events/:id/clip/frame", vision.eventClipFrame),
  route("GET", "/v1/properties/:propertyId/vision/relay", vision.relayGet),
  route("POST", "/v1/properties/:propertyId/vision/relay", vision.relaySave),
  route("POST", "/v1/properties/:propertyId/vision/relay/test", vision.relayTest),
  route("POST", "/v1/vision/relay/:propertyId/report", vision.relayReport, { maxBody: 256 * 1024 }),

  route("GET", "/v1/properties/:propertyId/residents", require("./routes/residents").list),
  route("POST", "/v1/properties/:propertyId/residents", require("./routes/residents").intake, { maxBody: 512 * 1024 }),
  route("GET", "/v1/properties/:propertyId/residents/waitlist", require("./routes/residents").queue),
  route("GET", "/v1/properties/:propertyId/residents/:residentId", require("./routes/residents").detail),
  route("POST", "/v1/properties/:propertyId/residents/waitlist", require("./routes/residents").queue),
  route("POST", "/v1/properties/:propertyId/residents/allocate", require("./routes/residents").allocate),
  route("POST", "/v1/properties/:propertyId/residents/:residentId", require("./routes/residents").update),
  route("GET", "/v1/properties/:propertyId/rooms", hospitality.listRooms),
  route("GET", "/v1/properties/:propertyId/overview", require("./routes/overview").overview),
  route("GET", "/v1/properties/:propertyId/room-hardware", require("./routes/roomHardware").list),
  route("POST", "/v1/properties/:propertyId/room-hardware/:taskId/complete", require("./routes/roomHardware").complete),
  route("GET", "/v1/properties/:propertyId/rooms/:number", property.roomDetail),
  route("POST", "/v1/properties/:propertyId/rooms/:number/action", idempotent(property.roomAction)),
  route("GET", "/v1/properties/:propertyId/rooms/:number/wifi-key", property.wifiKey),
  route("POST", "/v1/properties/:propertyId/rooms/:number/wifi-key/renew", property.renewWifiKey),
  route("POST", "/v1/undo", property.undoChange),
  route("POST", "/v1/properties/:propertyId/cleaning-availability", property.availability),
  route("POST", "/v1/properties/:propertyId/cleaning-policy", property.cleaningPolicy),
  route("POST", "/v1/properties/:propertyId/rooms/bulk", bulk.rooms),
  route("POST", "/v1/tickets/bulk", bulk.tickets),
  route("GET", "/v1/properties/:propertyId/facilities", property.listFacilities),
  route("GET", "/v1/facilities/:facilityId", property.facilityDetail),
  route("POST", "/v1/facilities/:facilityId/status", property.setStatus),
  route("POST", "/v1/facilities/:facilityId/cleaning", property.cleaning),
  route("GET", "/v1/technicians", dispatch.pool),
  route("POST", "/v1/tickets/:ticketId/dispatch", dispatch.send),
  route("POST", "/v1/tickets/:ticketId/recall", dispatch.recall),
  route("POST", "/v1/tickets/:ticketId/progress", idempotent(dispatch.progress)),
  route("GET", "/v1/admin/tickets", support.adminList),
  route("GET", "/v1/properties", properties.list),
  route("POST", "/v1/properties", properties.create),
  route("POST", "/v1/properties/:propertyId", properties.update),
  route("GET", "/v1/properties/:propertyId/checklist", properties.checklist),
  route("GET", "/v1/properties/:propertyId/setup", setup.overview),
  route("POST", "/v1/properties/:propertyId/guest-info", setup.guestInfo),
  route("GET", "/v1/reports", reports.report),
  route("GET", "/v1/properties/:propertyId/schedules", schedules.list),
  route("POST", "/v1/properties/:propertyId/schedules", schedules.create),
  route("POST", "/v1/schedules/:scheduleId", schedules.update),
  route("POST", "/v1/schedules/:scheduleId/delete", schedules.remove),
  route("POST", "/v1/properties/:propertyId/facilities", setup.createFacility),
  route("POST", "/v1/facilities/:facilityId/edit", setup.editFacility),
  route("POST", "/v1/facilities/:facilityId/remove", setup.removeFacility),
  route("POST", "/v1/facilities/:facilityId/restore", setup.restoreFacility),
  route("POST", "/v1/room-types/:typeId", setup.updateRoomType),
  route("POST", "/v1/room-types/:typeId/delete", setup.deleteRoomType),
  route("POST", "/v1/properties/:propertyId/room-types", setup.createRoomType),
  route("POST", "/v1/properties/:propertyId/rooms", setup.createRoom),
  route("POST", "/v1/rooms/:roomId/type", setup.changeRoomType),
  route("GET", "/v1/properties/:propertyId/maintenance", hospitality.list),
  route("POST", "/v1/properties/:propertyId/maintenance", hospitality.createMaintenance),
  route("POST", "/v1/maintenance/:requestId/assign", hospitality.assign),
  route("POST", "/v1/maintenance/:requestId/resolve", hospitality.resolve),

  route("POST", "/v1/properties/:propertyId/tickets", support.create),
  route("GET", "/v1/properties/:propertyId/tickets", support.listForProperty),
  route("GET", "/v1/support/queue", support.queue),
  route("GET", "/v1/support/teams", support.teams),
  route("POST", "/v1/admin/support/sla-sweep", support.sweep),
  route("GET", "/v1/tickets/:ticketId", support.detail),
  route("POST", "/v1/tickets/:ticketId/comments", idempotent(support.comment)),
  route("POST", "/v1/tickets/:ticketId/photos", idempotent(support.photo), { maxBody: photos.MAX_BODY }),
  route("GET", "/v1/attachments/:attachmentId", support.attachment),
  route("POST", "/v1/tickets/:ticketId/assign", idempotent(support.assign)),
  route("POST", "/v1/tickets/:ticketId/status", idempotent(support.status)),
  route("POST", "/v1/tickets/:ticketId/escalate", support.escalate),
  route("POST", "/v1/tickets/:ticketId/priority", support.priority),
  route("POST", "/v1/tickets/:ticketId/reopen", support.reopen),

  route("POST", "/v1/properties/:propertyId/rooms/:number/access-code", guest.issueCode),
  route("POST", "/v1/properties/:propertyId/rooms/:number/access-code/revoke", guest.revokeCode),
  route("POST", "/v1/guest/session", guest.startSession),
  route("POST", "/v1/guest/tickets", guest.create),
  route("GET", "/v1/guest/tickets", guest.list),
  route("GET", "/v1/guest/tickets/:ticketId", guest.detail),
  route("POST", "/v1/guest/tickets/:ticketId/comments", guest.comment),
  route("POST", "/v1/guest/tickets/:ticketId/photos", guest.photo, { maxBody: photos.MAX_BODY }),
  route("POST", "/v1/guest/tickets/:ticketId/confirm", guest.confirm),
  route("POST", "/v1/guest/tickets/:ticketId/not-fixed", guest.notFixed),
  route("POST", "/v1/guest/tickets/:ticketId/rate", guest.rate),
  route("POST", "/v1/guest/desk", require("./routes/desk").submit),
  route("GET", "/v1/properties/:propertyId/desk", require("./routes/desk").desk),
  route("POST", "/v1/properties/:propertyId/desk", require("./routes/desk").desk),
  route("GET", "/v1/guest/stay", guest.stay),
  route("POST", "/v1/guest/requests", guest.request),
  route("GET", "/v1/properties/:propertyId/guest-requests", requests.list),
  route("POST", "/v1/guest-requests/:requestId/done", requests.done),

  route("GET", "/v1/audit-log", async (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!perms.requirePerm(auth, res, "audit.view")) return;
    const q = new URL(req.url, "http://x").searchParams;
    const text = (k, max) => { const v = (q.get(k) || "").trim(); return v ? v.slice(0, max) : undefined; };
    const date = (k) => { const v = text(k, 40); if (!v) return undefined; const d = new Date(v); if (isNaN(d)) throw new HttpError(400, "invalid_date", k); return d.toISOString(); };
    const limit = Math.min(500, Math.max(1, Number(q.get("limit")) || 100));
    const entries = await repo.listAuditLog(limit, { actor: text("actor", 80), action: text("action", 60), q: text("q", 80), since: date("since"), until: date("until") });
    res.end(JSON.stringify({ entries }));
  }),

  route("GET", "/v1/security/threats", security.overview),
  route("POST", "/v1/security/alerts/:alertId", security.alertStatus),
  route("POST", "/v1/security/blocks", security.blockIp),
  route("POST", "/v1/security/unblock", security.unblockIp),
  route("GET", "/v1/security/audit-verify", security.auditVerify),
  route("GET", "/v1/security/lockdown", security.lockdownGet),
  route("POST", "/v1/security/lockdown", security.lockdownSet),

  // Phase 36, the Maiki POS link (routes/poslink.js): POS reads rooms, stays, cleaning and staff (signed, no sign-in);
  // admins set the link up; guests order from the POS menu on their room page.
  route("GET", "/v1/link/hello", poslink.inbound),
  route("GET", "/v1/link/rooms", poslink.inbound),
  route("GET", "/v1/link/stays", poslink.inbound),
  route("GET", "/v1/link/cleaning", poslink.inbound),
  route("GET", "/v1/link/staff", poslink.inbound),
  route("GET", "/v1/properties/:propertyId/pos-link", poslink.settings),
  route("POST", "/v1/properties/:propertyId/pos-link", poslink.save),
  route("POST", "/v1/properties/:propertyId/pos-link/test", poslink.test),
  route("POST", "/v1/properties/:propertyId/pos-link/switch", poslink.switchLink),
  route("GET", "/v1/guest/menu", poslink.menu),
  route("GET", "/v1/guest/menu/image/:itemId", poslink.image),
  route("GET", "/v1/guest/orders", poslink.orders),
  route("POST", "/v1/guest/orders", poslink.order),

  // Integrations: other apps, both ways (routes/integrations.js)
  route("GET", "/v1/properties/:propertyId/integrations", integrations.overview),
  route("POST", "/v1/properties/:propertyId/integrations", integrations.add),
  route("POST", "/v1/integrations/:id", integrations.change),
  route("POST", "/v1/integrations/:id/run", integrations.runNow),
  route("POST", "/v1/integrations/:id/remove", integrations.removeOne),
  route("GET", "/v1/integrations/:id/runs", integrations.runs),
  route("POST", "/v1/properties/:propertyId/api-keys", integrations.keyAdd),
  route("POST", "/v1/integrations/api-keys/:id/revoke", integrations.keyRevoke),
  route("POST", "/v1/properties/:propertyId/webhooks", integrations.hookAdd),
  route("POST", "/v1/integrations/webhooks/:id", integrations.hookChange),
  route("POST", "/v1/integrations/webhooks/:id/test", integrations.hookTest),
  route("POST", "/v1/integrations/webhooks/:id/remove", integrations.hookRemove),
  route("GET", "/v1/integrations/webhooks/:id/deliveries", integrations.hookDeliveries),
  route("GET", "/v1/open/rooms", integrations.openRooms),
  route("GET", "/v1/open/occupancy", integrations.openOccupancy),
  route("GET", "/v1/open/bookings", integrations.openBookings),
  route("GET", "/v1/open/tickets", integrations.openTickets),
  route("GET", "/v1/open/invoices", integrations.openInvoices),
  route("GET", "/v1/open/calendar.ics", integrations.openCalendar),

  route("GET", "/v1/health", async (req, res) => {
    res.end(JSON.stringify({ status: "ok", timestamp: Date.now() }));
  }),
].filter((r) => { const m = modules.ofPath(r.pattern); return !m || modules.on(m); }); // paused modules: their routes answer 404

const MAX_BODY = 100 * 1024; // 100 KB: nothing legitimate here is bigger
const MAX_URL = 2048;         // longer request lines are attacks or bugs: 414
const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST"]);
const { safeParse } = require("./lib/safejson");
function readBody(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let raw = "", size = 0, done = false;
    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > max) { done = true; raw = ""; reject(new HttpError(413, "payload_too_large")); return; }
      raw += chunk;
    });
    req.on("end", () => { if (!done) resolve(raw); });
    req.on("error", (e) => { if (!done) reject(e); });
  });
}

// ---- the web apps (staff portal, technician mobile view, guest page) are built by the client
// workspace (client/ -> client/dist) and served from here in production.
const PUBLIC = path.resolve(process.env.MAIKI_CLIENT_DIST || path.join(__dirname, "..", "client", "dist"));
const PAGES = { "/": "index.html", "/tech": "tech.html", "/guest": "guest.html", ...(modules.on("media") ? { "/tv": "tv.html" } : {}) };
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff" }; // the interface font (it used to 404, so pages fell back to a system font)
function serveStatic(req, res, pathname) {
  if (PAGES[pathname] && !fs.existsSync(PUBLIC)) {
    res.setHeader("Content-Type", "text/plain; charset=utf-8"); res.statusCode = 503;
    res.end("The web apps are not built yet. For development run `npm run dev` from the repository root and open http://localhost:5173. For production run `npm run build` first.");
    return true;
  }
  if (!modules.on("media") && /^\/tv(\.html)?$/.test(pathname)) return false; // TV & media paused: no TV player
  const rel = PAGES[pathname] || pathname.replace(/^\/+/, "");
  const file = path.resolve(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  const type = MIME[path.extname(file)];
  if (!type) return false;
  res.setHeader("Content-Type", type);
  // Scripts and styles only from this server: nothing injected into a page can phone home or load remote code.
  // Video may also come from blob: (live camera video and live TV are fed to the player by the page's own script).
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  // Built files carry a content hash in their name, so they can be cached for a year; pages are always re-checked.
  res.setHeader("Cache-Control", pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
  res.statusCode = 200;
  res.end(req.method === "HEAD" ? undefined : fs.readFileSync(file));
  return true;
}

// RFC 9116: where to report a security problem. The contact is MAIKI_SECURITY_CONTACT (a mailto: or https:
// address), else security@ the server's own domain. With neither, nothing is published (never a made-up address).
function securityContact(env = process.env) {
  const c = String(env.MAIKI_SECURITY_CONTACT || "").trim();
  if (c) return /^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/[^\s]+)$/i.test(c) ? c : null;
  const d = String(env.MAIKI_DOMAIN || "").trim().toLowerCase();
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? `mailto:security@${d}` : null;
}
function securityTxt(req, res) {
  const contact = securityContact();
  if (!contact) return false;
  const lines = [`Contact: ${contact}`, `Expires: ${new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 19)}Z`, "Preferred-Languages: en, sw"];
  try { if (process.env.MAIKI_APP_URL) lines.push(`Canonical: ${new URL("/.well-known/security.txt", process.env.MAIKI_APP_URL).href}`); } catch { /* a bad URL is reported by the start-up checks */ }
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.statusCode = 200;
  res.end(req.method === "HEAD" ? undefined : lines.join("\n") + "\n");
  return true;
}

const envMs = (k, d) => { const n = Number(process.env[k]); return Number.isFinite(n) && n > 0 ? n : d; };
const server = http.createServer({
  maxHeaderSize: 16 * 1024,     // 16 KB of headers is plenty; oversized ones get 431
  requestTimeout: envMs("MAIKI_REQUEST_TIMEOUT_MS", 30000), // whole request (headers + body) must arrive in time
  headersTimeout: envMs("MAIKI_HEADERS_TIMEOUT_MS", 10000), // slow-loris: dribbling headers gets cut off
  connectionsCheckingInterval: Math.min(1000, envMs("MAIKI_HEADERS_TIMEOUT_MS", 10000) / 2),
}, async (req, res) => {
  // Baseline response hardening on every reply.
  res.setHeader("Content-Type", "application/json");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  if (req.socket.encrypted || (reqctx.clientIp(req) && String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https"))
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains"); // only over HTTPS, where it means something

  // Request-line sanity, before any work: unknown methods and absurd URLs are refused outright.
  if (!ALLOWED_METHODS.has(req.method)) {
    res.statusCode = 405; res.setHeader("Allow", "GET, HEAD, POST");
    return res.end(JSON.stringify({ error: "method_not_allowed" }));
  }
  if (String(req.url || "").length > MAX_URL) {
    res.statusCode = 414; res.setHeader("Connection", "close");
    return res.end(JSON.stringify({ error: "uri_too_long" }));
  }
  // Only the names this server is meant to answer to (lib/hosts.js): blocks DNS rebinding and stray proxies.
  if (!hosts.ok(req.headers.host)) {
    res.statusCode = 421; res.setHeader("Connection", "close");
    return res.end(JSON.stringify({ error: "misdirected_request", detail: "this server does not answer to that name" }));
  }
  let url;
  try { url = new URL(req.url, `http://localhost:${PORT}`); }
  catch { res.statusCode = 400; return res.end(JSON.stringify({ error: "bad_request" })); }

  // Trap paths: only scanners ask for these. Alert, block the source (never this machine), answer like any 404.
  if (threats.isHoneypot(url.pathname)) {
    const ip = reqctx.clientIp(req);
    threats.honeypot(ip, url.pathname).catch((e) => console.error("[threats]", e));
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: "not_found" }));
  }
  if ((req.method === "GET" || req.method === "HEAD") && (url.pathname === "/.well-known/security.txt" || url.pathname === "/security.txt") && securityTxt(req, res)) return;
  if ((req.method === "GET" || req.method === "HEAD") && !url.pathname.startsWith("/v1/") && serveStatic(req, res, url.pathname)) return;
  const match = routes.find((r) => r.method === req.method && r.regex.test(url.pathname));

  if (!match) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: "not_found" }));
  }

  const callerIp = reqctx.clientIp(req);
  // Addresses caught attacking (or blocked by an admin) are refused before anything else runs.
  if (threats.isBlocked(callerIp)) {
    res.statusCode = 403;
    const until = threats.blockedUntil(callerIp);
    return res.end(JSON.stringify({ error: "ip_blocked", until, detail: until
      ? `too many failed sign-ins from this network; try again after ${until}, or ask whoever runs the server to lift the block`
      : "this network address is blocked; ask whoever runs the server to lift the block" }));
  }

  // Refused requests feed the probing detector (sign-in failures have their own, sharper detectors).
  const signIn = url.pathname.startsWith("/v1/auth/") || url.pathname === "/v1/guest/session";
  res.on("finish", () => {
    const st = res.statusCode;
    if (st === 429 || ((st === 401 || st === 403) && !signIn))
      threats.refused(callerIp, st, req.auth && req.auth.sub).catch((e) => console.error("[threats]", e));
  });

  try {
    // Throttle by caller: tight on login (credential guessing), generous elsewhere.
    const ip = reqctx.clientIp(req);
    const isLogin = req.method === "POST" && url.pathname.startsWith("/v1/auth/"); // sign-in, MFA and password endpoints share the tight limit
    // Video, upload chunks and camera pictures come in steady streams (seeking, a wall of cameras): their own, larger bucket.
    const isMedia = /^\/v1\/(media\/file\/|media\/uploads\/[^/]+\/chunk|vision\/cameras\/[^/]+\/frame|vision\/events\/[^/]+\/(frame|clip\/frame)|vision\/(stream|clip)\/|tv\/)/.test(url.pathname);
    const bucket = isLogin ? "login" : isMedia ? "media" : "api";
    const limit = isLogin ? Number(process.env.MAIKI_LOGIN_RATE || 20) : isMedia ? Number(process.env.MAIKI_MEDIA_RATE || 6000) : Number(process.env.MAIKI_API_RATE || 600);
    const hit = rl.hit(`${bucket}:${ip}`, limit, 60 * 1000);
    if (!hit.allowed) {
      res.setHeader("Retry-After", String(hit.retryAfterSec));
      throw new HttpError(429, "rate_limited", `slow down; retry in ${hit.retryAfterSec}s`);
    }

    const values = match.regex.exec(url.pathname).slice(1);
    const params = {};
    match.paramNames.forEach((name, i) => (params[name] = values[i]));

    const rawBody = match.stream ? "" : await readBody(req, match.maxBody); // streamed routes read the body themselves
    let body = {};
    if (rawBody) {
      // Only JSON is accepted: stops cross-site "simple" form posts (text/plain, form-encoded) dead. A body with
      // no Content-Type at all is refused too: every Maiki app, the relay box and the payment providers say JSON.
      const ctype = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      if (ctype !== "application/json") throw new HttpError(415, "unsupported_media_type", "send JSON (Content-Type: application/json)");
      body = safeParse(rawBody);
      if (body === null || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "invalid_json", "body must be a JSON object");
    }
    // Everything the handler audits is stamped with this caller's address and device.
    // Row-level security: no property data until requireAuth() sets this request's scope (lib/tenant.js).
    await reqctx.run(reqctx.fromRequest(req), () => tenant.run(async () => {
      await guest.validateSession(req, url.pathname);
      return match.handler(req, res, params, body, rawBody);
    }));
  } catch (err) {
    if (res.headersSent) return;
    if (err instanceof HttpError) {
      res.statusCode = err.status;
      // Too big: let the sender finish for a moment (the rest is thrown away) so it can read this answer. Cutting the
      // connection while it is still sending would show a network error instead. After 3 s it is cut anyway.
      if (err.status === 413 && !req.complete) {
        const cut = setTimeout(() => { if (!req.complete) req.destroy(); }, 3000);
        req.once("close", () => clearTimeout(cut)); req.resume();
      }
      return res.end(JSON.stringify({ error: err.code, ...(err.detail ? { detail: err.detail } : {}) }));
    }
    console.error("[error]", err);
    res.statusCode = 500;
    // Never leak internals to the caller; details stay in the server log.
    res.end(JSON.stringify({ error: "internal_error" }));
  }
});

server.keepAliveTimeout = envMs("MAIKI_KEEPALIVE_TIMEOUT_MS", 5000);
server.maxHeadersCount = 100;
server.maxRequestsPerSocket = 1000;
server.timeout = envMs("MAIKI_SOCKET_TIMEOUT_MS", 60000); // idle sockets are closed

// Per-address connection cap: one machine can't hold thousands of sockets open and starve everyone.
// This machine (the Vite proxy, health checks) is exempt unless a test switches the cap on for it, and so is our own
// reverse proxy on the private network (MAIKI_TRUST_PROXY=1): every visitor arrives through it, so capping its address
// would cap the whole site. Behind a proxy the per-visitor limits use the forwarded address instead.
const MAX_CONN_PER_IP = envMs("MAIKI_MAX_CONN_PER_IP", 60);
const openByIp = new Map();
server.on("connection", (socket) => {
  const ip = String(socket.remoteAddress || "").replace(/^::ffff:/, "");
  const loopback = ip === "127.0.0.1" || ip === "::1";
  if (loopback && process.env.MAIKI_CONN_CAP_LOOPBACK !== "1") return;
  if (!loopback && reqctx.fromProxy(ip)) return;
  const n = (openByIp.get(ip) || 0) + 1;
  if (n > MAX_CONN_PER_IP) { socket.destroy(); return; }
  openByIp.set(ip, n);
  socket.once("close", () => { const m = (openByIp.get(ip) || 1) - 1; if (m <= 0) openByIp.delete(ip); else openByIp.set(ip, m); });
});
server.on("clientError", (err, socket) => {
  if (!socket.writable) return socket.destroy();
  const code = err && err.code === "HPE_HEADER_OVERFLOW" ? "431 Request Header Fields Too Large"
    : err && err.code === "ERR_HTTP_REQUEST_TIMEOUT" ? "408 Request Timeout" : "400 Bad Request";
  socket.end(`HTTP/1.1 ${code}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
});

/**
 * A real server (NODE_ENV=production) refuses to start with demo settings, so a missed setting cannot ship:
 * demo sign-in, made-up session or encryption keys, or the single-file database (lib/production.js).
 */
const { seedMode, problems: productionProblems } = require("./lib/production");

async function start() {
  const problems = productionProblems();
  if (problems.length) {
    console.error("[startup] NODE_ENV=production, but this is still set up for a demo. Not starting:");
    for (const p of problems) console.error("  - " + p);
    process.exit(1);
  }
  if (process.env.NODE_ENV === "production") console.warn("[startup] Live mobile collection unavailable. Simulator disabled in production.");
  const migrated = await migrate.run();
  await perms.load(); // role permissions, including any changes an admin made
  if (seedMode() === "demo") {
    await require("./db/connection").atomic(async () => {
    // the demo property Kilimani Residence with its people, rooms, links, tickets, energy kit, TV channels and cameras
    await repo.seedIfEmpty();
    await repo.seedRoomsIfEmpty("prop_kilimani");
    await repo.fillDemoStays("prop_kilimani"); // a demo database made before the seed stays had guests and dates
    await propertyDb.seedPropertyDetailsIfEmpty("prop_kilimani");
    await supportDb.seedSupportIfEmpty();
    if (modules.on("energy")) await energy.seedEnergyIfEmpty("prop_kilimani"); // Maiki Energy demo: solar, battery, inverters, generator, mains
    if (modules.on("media") && process.env.MAIKI_MEDIA_DEMO !== "0") await require("./lib/media").seedIfEmpty("prop_kilimani"); // Maiki Media demo channels (+ the media folder)
    if (modules.on("vision") && process.env.MAIKI_VISION_DEMO !== "0") await require("./lib/vision").seedIfEmpty("prop_kilimani"); // Maiki Vision demo cameras (simulated)
    });
  } else {
    // a real deployment: nothing made up (no demo property, people or payment secrets), only the platform admin
    await repo.seedAdminIfEmpty();
    await supportDb.seedSupportIfEmpty({ demo: false });
  }
  await auth.ensureCredentials();
  await require("./db/accommodation").baseline();
  await require("./lib/filestore").moveFromDatabase(require("./db/connection")); // photos saved in the database before files
  await threats.loadBlocks(); // addresses still under a block
  await userstate.load(); // live role / property / switched-off state for every account
  { const n = await require("./lib/notify").sealStoredPhones(); if (n) console.log(`[startup] sealed ${n} stored phone number(s) with the master key`); }
  { const n = await require("./lib/tenant").system(() => require("./lib/pii").sealStored(require("./db/connection"))); if (n) console.log(`[startup] sealed ${n} stored guest and resident detail(s) with the master key`); }
  { const n = await require("./lib/tenant").system(() => require("./routes/residents").eraseProgrammes()); if (n) console.log(`[startup] erased the programme / institution of ${n} resident profile(s)`); }
  await require("./lib/auditchain").sealAfterUpgrade(migrated.includes("048_audit_seal")); // first start with the keyed audit seal
  await propnames.load(); // property names for ticket cards
  if (process.env.MAIKI_DEV_LOGIN === "1") console.warn("[auth] WARNING: MAIKI_DEV_LOGIN=1 lets anyone sign in with just a user ID. For local demos and tests ONLY.");

  userstate.schedule(); // sign-outs and switch-offs made by another server process reach this one within seconds
  require("./db/backup").schedule();
  require("./lib/payments").schedule();            // asks the sandbox providers about payments still waiting
  require("./lib/payments").schedulePrune();
  require("./lib/auditwitness").schedule(); // the audit fingerprint emailed off the server (MAIKI_AUDIT_WITNESS_TO)       // trims the payment callback log to the last 30 days
  require("./lib/payments/reconcile").schedule();  // nightly mobile-money reconciliation
  require("./lib/autoCheckout").start(envMs("MAIKI_CHECKOUT_INTERVAL_MS", 60000));
  // SLA engine: warn, breach, escalate, auto-close. Every minute.
  setInterval(() => supportDb.slaSweep().catch((e) => console.error("[sla-sweep]", e)), 60000);
  // Routine maintenance: raise tickets for jobs that have come round.
  setInterval(() => schedules.sweep().catch((e) => console.error("[schedules]", e)), envMs("MAIKI_SCHEDULE_INTERVAL_MS", 60000));
  if (modules.on("energy")) require("./lib/energyMonitor").start();
  require("./lib/roomGateway").start();
  // Maiki Energy: bring every property's readings up to now (simulated until the inverters are connected).
  if (modules.on("energy")) setInterval(() => require("./lib/energy").tickAll().catch((e) => console.error("[energy]", e)), envMs("MAIKI_ENERGY_INTERVAL_MS", 60000));
  // Maiki Vision: camera health, events (simulated cameras), offline tickets. Maiki Media: room TVs that went quiet.
  if (modules.on("vision")) {
    const visionTick = () => require("./lib/vision").tickAll().catch((e) => console.error("[vision]", e));
    visionTick();
    setInterval(visionTick, envMs("MAIKI_VISION_INTERVAL_MS", 60000));
  }
  if (modules.on("media")) setInterval(() => require("./lib/media").tick().catch((e) => console.error("[media]", e)), envMs("MAIKI_MEDIA_INTERVAL_MS", 60000));
  // Backups failing, stale or missing: tell the super admins (production only, once a day per problem).
  setInterval(() => require("./lib/backupStatus").sweep().catch((e) => console.error("[backups]", e)), envMs("MAIKI_BACKUP_SWEEP_MS", 30 * 60000));
  // a full disk stops the database: warn the super admins well before (lib/diskguard.js)
  setTimeout(() => require("./lib/diskguard").sweep(), 15000).unref();
  setInterval(() => require("./lib/diskguard").sweep(), envMs("MAIKI_DISK_SWEEP_MS", 10 * 60000));
  setInterval(() => require("./lib/servers").sweep(), require("./lib/servers").checkEvery()); // media servers: online, free space
  setInterval(() => require("./lib/idempotency").prune().catch((e) => console.error("[idempotency-prune]", e)), 3600000);
  setInterval(() => require("./lib/inbox").prune().catch((e) => console.error("[inbox-prune]", e)), 6 * 3600000);

  // Alert delivery: SMS / WhatsApp outbox, with retries.
  setInterval(() => notify.deliverDue({}).catch((e) => console.error("[notify]", e)), Number(process.env.MAIKI_NOTIFY_INTERVAL_MS || 15000));
  // Integrations: fetch from connected apps when due, and send queued webhooks (lib/integrations.js, lib/webhooks.js)
  setInterval(() => require("./lib/integrations").tick().catch((e) => console.error("[integrations]", e.message)), envMs("MAIKI_INTEGRATIONS_INTERVAL_MS", 60000));
  setInterval(() => require("./lib/webhooks").deliverDue().catch((e) => console.error("[webhooks]", e.message)), envMs("MAIKI_WEBHOOK_INTERVAL_MS", 10000));

  // Auto-failover sweep — checks every property on a timer, per the
  // Network Service spec's "sustained degradation" rule.
  // A failed check (e.g. the database briefly busy) is logged and retried next time; it must never stop the server.
  setInterval(async () => {
    // every property with internet links (it used to check only the demo property)
    let props = [];
    try { props = await require("./db/connection").all("SELECT id FROM properties"); } catch (e) { console.error("[failover-sweep]", e.message); }
    for (const { id } of props) {
      try {
        const links = await repo.listIspLinks(id);
        if (links.length) await network.checkAutoFailover(id);
      } catch (e) { console.error("[failover-sweep]", id, e.message); }
    }
  }, Number(process.env.MAIKI_FAILOVER_SWEEP_MS || 30000));

  // Network monitoring: tickets for equipment that stopped answering and collectors that went quiet; old history pruned.
  setInterval(() => require("./lib/netplatform").sweepAll().catch((e) => console.error("[network-sweep]", e.message)), Number(process.env.MAIKI_NET_SWEEP_MS || 60000));

  server.listen(PORT, () => {
    console.log(`Maiki backend (DB-backed) listening on http://localhost:${PORT}`);
    console.log(`  Staff portal:    http://localhost:${PORT}/`);
    console.log(`  Technician app:  http://localhost:${PORT}/tech`);
    console.log(`  Guest page:      http://localhost:${PORT}/guest`);
    if (modules.on("media")) console.log(`  TV player:       http://localhost:${PORT}/tv`);
    if (modules.paused().length) console.log(`  Paused modules:  ${modules.paused().join(", ")} (MAIKI_MODULES_OFF)`);
  });
}

start();
