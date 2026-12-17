// Your own alert settings, plus admin views of the alert outbox.
const repo = require("../db/repository");
const dbc = require("../db/connection");
const notify = require("../lib/notify");
const { requireAuth } = require("../lib/auth");
const perms = require("../lib/permissions");
const { HttpError } = require("../lib/errors");
const { oneOf } = require("../lib/validate");
async function me(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  const u = await repo.findUser(auth.sub);
  const prop = u.property_id ? await repo.getProperty(u.property_id) : null;
  res.end(JSON.stringify({ id: u.id, name: u.name, role: u.role, propertyId: u.property_id, propertyName: prop ? prop.name : null, phone: notify.maskPhone(notify.normalizePhone(u.phone || "")), notifyChannel: u.notify_channel, mfa: (auth.amr || []).includes("otp"), mfaEnrolled: !!(await dbc.get("SELECT 1 AS x FROM user_mfa WHERE user_id = ? AND confirmed = 1", [u.id])), mfaRequiredForRole: require("./auth").MFA_ROLES.includes(u.role), permissions: perms.listFor(u.role, u.property_id), superAdmin: u.role === "admin" && !u.property_id, lang: u.lang === "sw" ? "sw" : "en" }));
}
async function setMyNotifications(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const sets = [], vals = [];
  if (body.phone !== undefined) {
    const p = body.phone === "" ? null : notify.normalizePhone(body.phone);
    if (body.phone !== "" && !p) throw new HttpError(400, "invalid_request", "phone must be a valid number such as 0712 345 678 or +254712345678");
    sets.push("phone = ?"); vals.push(p);
  }
  if (body.channel !== undefined) { sets.push("notify_channel = ?"); vals.push(oneOf(body.channel, ["sms", "whatsapp", "none"], { field: "channel" })); }
  if (!sets.length) throw new HttpError(400, "invalid_request", "send phone and/or channel");
  await dbc.run(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`, [...vals, auth.sub]);
  await repo.audit(auth.sub, "notify.settings_changed", { phoneChanged: body.phone !== undefined, channel: body.channel });
  return me(req, res);
}
async function listNotifications(req, res, params) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.requirePerm(auth, res, "alerts.manage")) return;
  const rows = await dbc.all("SELECT id, channel, user_id, to_phone, template, body, ticket_id, status, attempts, next_attempt_at, last_error, created_at, sent_at FROM notifications ORDER BY created_at DESC LIMIT 100");
  res.end(JSON.stringify({ notifications: rows.map((n) => ({ ...n, to_phone: notify.maskPhone(n.to_phone) })) }));
}
async function runNotifications(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.requirePerm(auth, res, "alerts.manage")) return;
  res.end(JSON.stringify(await notify.deliverDue({})));
}
// GET /v1/me/inbox[?unread=1]   your newest in-app messages and how many are unread
async function myInbox(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden");
  const unread = new URL(req.url, "http://x").searchParams.get("unread") === "1";
  res.end(JSON.stringify(await require("../lib/inbox").list(auth.sub, { unreadOnly: unread })));
}
// POST /v1/me/inbox/read   { ids: [...] } or { all: true }
async function readInbox(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden");
  let ids;
  if (body.all === true) ids = "all";
  else if (Array.isArray(body.ids) && body.ids.length && body.ids.length <= 100 && body.ids.every((x) => typeof x === "string" && x.length <= 64)) ids = body.ids;
  else throw new HttpError(400, "invalid_request", "send ids (1 to 100) or all: true");
  const inbox = require("../lib/inbox");
  const marked = await inbox.markRead(auth.sub, ids);
  const { unread } = await inbox.list(auth.sub, { limit: 1 });
  res.end(JSON.stringify({ marked, unread }));
}

// POST /v1/me/lang  { lang: "en" | "sw" }   The language you use the apps in; follows you to any phone or computer.
async function setMyLang(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden", "guests choose their language on their own phone");
  const lang = oneOf(body.lang, ["en", "sw"], { field: "lang" });
  await dbc.run("UPDATE users SET lang = ? WHERE id = ?", [lang, auth.sub]);
  await repo.audit(auth.sub, "user.language", { lang });
  res.end(JSON.stringify({ lang }));
}

// Phone alerts. GET /v1/me/push: the server's public key and how many of your phones get alerts.
async function myPush(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden");
  const wp = require("../lib/webpush");
  res.end(JSON.stringify({ publicKey: wp.publicKey(), devices: await wp.count(auth.sub) }));
}
// POST /v1/me/push  { endpoint, keys: { p256dh, auth } }  (what the browser's PushSubscription.toJSON() gives)
async function addPush(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden", "phone alerts are for staff");
  const wp = require("../lib/webpush");
  const bad = wp.endpointProblem(body.endpoint) || wp.keyProblem(body.keys);
  if (bad) throw new HttpError(400, "invalid_request", bad);
  await wp.subscribe(auth.sub, { endpoint: body.endpoint, keys: { p256dh: body.keys.p256dh, auth: body.keys.auth } });
  await repo.audit(auth.sub, "push.subscribed", { service: new URL(body.endpoint).host });
  res.statusCode = 201;
  res.end(JSON.stringify({ ok: true, devices: await wp.count(auth.sub) }));
}
// POST /v1/me/push/delete  { endpoint }
async function removePush(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (auth.role === "guest") throw new HttpError(403, "forbidden");
  if (typeof body.endpoint !== "string" || body.endpoint.length > 1000) throw new HttpError(400, "invalid_request", "endpoint is required");
  const wp = require("../lib/webpush");
  const n = await wp.unsubscribe(auth.sub, body.endpoint);
  if (n) await repo.audit(auth.sub, "push.unsubscribed", {});
  res.end(JSON.stringify({ ok: true, removed: n, devices: await wp.count(auth.sub) }));
}

module.exports = { myPush, addPush, removePush, setMyLang, me, setMyNotifications, listNotifications, runNotifications, myInbox, readInbox };
