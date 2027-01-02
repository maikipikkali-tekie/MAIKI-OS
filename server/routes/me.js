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
  // What the portal's menu needs, so it never has to ask and be refused: support staff (the same rule as the queue:
  // the super admin, a member of a support team, or a Maiki technician) and the modules paused on this deployment.
  const supportStaff = (u.role === "admin" && !u.property_id) || u.role === "technician" || (await require("../db/support").membershipsOf(u.id)).length > 0;
  res.end(JSON.stringify({ supportStaff, modulesOff: require("../lib/modules").paused(), id: u.id, name: u.name, role: u.role, propertyId: u.property_id, propertyName: prop ? prop.name : null, phone: notify.maskPhone(notify.normalizePhone(notify.openPhone(u.phone) || "")), notifyChannel: u.notify_channel, mfa: (auth.amr || []).includes("otp"), mfaEnrolled: !!(await dbc.get("SELECT 1 AS x FROM user_mfa WHERE user_id = ? AND confirmed = 1", [u.id])), mfaRequiredForRole: require("./auth").MFA_ROLES.includes(u.role), permissions: perms.listFor(u.role, u.property_id), superAdmin: u.role === "admin" && !u.property_id, lang: u.lang === "sw" ? "sw" : "en", email: u.email ? require("../lib/mailer").mask(u.email) : null, emailVerifiedAt: u.email_verified_at || null, emailCodes: require("../lib/mailer").enabled() }));
}

// Your email for sign-in codes, the backup for a lost phone. An address counts only once its owner has typed the code
// sent to it, and adding or removing one needs your password again just before (a stolen session must not be able to
// add its own address). The previous address, if any, is told when it is replaced.
const mailer = require("../lib/mailer");
const emailcodes = require("../lib/emailcodes");
const stepup = require("../lib/stepup");
const staffOnly = (req, res) => { const a = requireAuth(req, res); if (a && a.role === "guest") throw new HttpError(403, "forbidden"); return a; };
// POST /v1/me/email {email}   send a 6-digit code to the new address
async function setMyEmail(req, res, params, body) {
  const auth = staffOnly(req, res); if (!auth) return;
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!mailer.validAddress(email)) throw new HttpError(400, "invalid_request", "enter a valid email address, such as name@example.com");
  stepup.requireFresh(auth);
  const u = await repo.findUser(auth.sub);
  if (u.email && u.email.toLowerCase() === email.toLowerCase()) throw new HttpError(409, "same_email", "that is already your confirmed address");
  const sent = await emailcodes.issue(u, "verify", email);
  await repo.audit(auth.sub, "auth.email_code_sent", { purpose: "verify" });
  res.end(JSON.stringify(sent));
}
// POST /v1/me/email/confirm {code}   the address the code went to becomes yours
async function confirmMyEmail(req, res, params, body) {
  const auth = staffOnly(req, res); if (!auth) return;
  const code = typeof body.code === "string" ? body.code.replace(/\s/g, "") : "";
  const email = /^\d{6}$/.test(code) ? await emailcodes.use(auth.sub, "verify", code) : null;
  if (!email) {
    await repo.audit(auth.sub, "auth.email_confirm_failed", {});
    throw new HttpError(400, "invalid_code", "that code did not work; check the latest email, or ask for a new code");
  }
  const u = await repo.findUser(auth.sub);
  const taken = await dbc.get("SELECT id FROM users WHERE lower(email) = lower(?) AND id <> ?", [email, auth.sub]);
  if (taken) throw new HttpError(409, "email_in_use", "another account already uses that address; each person needs their own");
  await dbc.run("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?", [email, new Date().toISOString(), auth.sub]);
  await repo.audit(auth.sub, "auth.email_confirmed", { replaced: !!u.email });
  await notifyChange(u, `Your sign-in email is now ${mailer.mask(email)}`);
  return me(req, res);
}
// POST /v1/me/email/remove
async function removeMyEmail(req, res) {
  const auth = staffOnly(req, res); if (!auth) return;
  stepup.requireFresh(auth);
  const u = await repo.findUser(auth.sub);
  if (!u.email) throw new HttpError(409, "no_email", "there is no email on this account");
  await dbc.run("UPDATE users SET email = NULL, email_verified_at = NULL WHERE id = ?", [auth.sub]);
  await dbc.run("DELETE FROM email_codes WHERE user_id = ? AND used_at IS NULL", [auth.sub]);
  await repo.audit(auth.sub, "auth.email_removed", {});
  await notifyChange(u, "Your sign-in email was removed");
  return me(req, res);
}
/** In the inbox, and by email to the address that was there before (best effort: the change is already made). */
async function notifyChange(u, title) {
  const body = "Emailed sign-in codes are the backup for a lost phone. If you did not make this change, tell your admin now.";
  await require("../lib/tenant").system(() => require("../lib/inbox").add([u.id], { propertyId: u.property_id, kind: "security", title, body }));
  if (u.email && mailer.enabled()) {
    mailer.send({ to: u.email, subject: "Your Maiki OS sign-in email was changed", text: `${title}.\n\n${body}\n` })
      .catch((e) => console.warn(`[email] notice to ${mailer.mask(u.email)} not sent: ${e.message}`));
  }
}
async function setMyNotifications(req, res, params, body) {
  const auth = requireAuth(req, res); if (!auth) return;
  const sets = [], vals = [];
  if (body.phone !== undefined) {
    const p = body.phone === "" ? null : notify.normalizePhone(body.phone);
    if (body.phone !== "" && !p) throw new HttpError(400, "invalid_request", "phone must be a valid number such as 0712 345 678 or +254712345678");
    sets.push("phone = ?"); vals.push(notify.sealPhone(p));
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
  res.end(JSON.stringify({ notifications: rows.map((n) => ({ ...n, to_phone: notify.maskPhone(notify.openPhone(n.to_phone)) })) }));
}
async function runNotifications(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!perms.requirePerm(auth, res, "alerts.manage")) return;
  const out = await notify.deliverDue({});
  await repo.audit(auth.sub, "alerts.run_now", { result: out && typeof out === "object" ? Object.fromEntries(Object.entries(out).filter(([, v]) => typeof v === "number")) : null });
  res.end(JSON.stringify(out));
}
// GET /v1/admin/backups   are the backups healthy? (super admin only)
async function backups(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!require("../lib/scope").isSuper(auth)) throw new HttpError(403, "forbidden", "only the super admin sees the backups");
  res.end(JSON.stringify(await require("../lib/backupStatus").read()));
}
// GET /v1/admin/servers   is every server OK: this one, the database, each property's media server, relay and network box
async function servers(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!require("../lib/scope").isSuper(auth)) throw new HttpError(403, "forbidden", "only the super admin sees every server");
  res.end(JSON.stringify(await require("../lib/servers").overview()));
}
// POST /v1/admin/servers/check   check every media server now, then answer as GET does
async function checkServers(req, res) {
  const auth = requireAuth(req, res); if (!auth) return;
  if (!require("../lib/scope").isSuper(auth)) throw new HttpError(403, "forbidden", "only the super admin checks every server");
  const hit = require("../lib/ratelimit").hit(`servers-check:${auth.sub}`, 6, 60000);
  if (!hit.allowed) throw new HttpError(429, "rate_limited", "too many checks; wait a minute");
  const S = require("../lib/servers");
  const r = await S.checkMediaServers();
  await repo.audit(auth.sub, "servers.checked", r);
  res.end(JSON.stringify(await S.overview()));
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

module.exports = { setMyEmail, confirmMyEmail, removeMyEmail, backups, servers, checkServers, myPush, addPush, removePush, setMyLang, me, setMyNotifications, listNotifications, runNotifications, myInbox, readInbox };
