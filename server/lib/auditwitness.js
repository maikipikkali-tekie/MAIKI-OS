// The audit trail's fingerprint, emailed off the server once a day.
//
// The keyed seal (lib/auditchain.js) stops anyone who has the database but not MAIKI_MASTER_KEY. Someone holding
// BOTH could rewrite history and re-seal it. This closes that: the newest entry's number and fingerprint go to
// one or more mailboxes outside the server (MAIKI_AUDIT_WITNESS_TO). An email that already left cannot be changed,
// so "Verify integrity" with that number and fingerprint shows whether the history up to it is still the same.
//
// Settings: MAIKI_AUDIT_WITNESS_TO (comma list; off when empty), MAIKI_AUDIT_WITNESS_HOURS (default 24, 0 = off).
// Needs the mail server settings (lib/mailer.js). Use a mailbox the server's operators cannot quietly edit,
// e.g. the owner's own address or a shared compliance inbox.
const mailer = require("./mailer");
const auditchain = require("./auditchain");

function recipients(env = process.env) {
  return String(env.MAIKI_AUDIT_WITNESS_TO || "").split(",").map((a) => a.trim()).filter((a) => mailer.validAddress(a));
}

/** Sends the current fingerprint. Returns { sent, seq?, to?, reason? }; never throws. */
async function send(env = process.env) {
  const to = recipients(env);
  if (!to.length) return { sent: false, reason: "no recipients (MAIKI_AUDIT_WITNESS_TO)" };
  if (!mailer.enabled(env)) return { sent: false, reason: "email is not set up" };
  const h = await auditchain.head();
  if (!h) return { sent: false, reason: "the audit trail is empty" };
  const host = env.MAIKI_DOMAIN || (env.MAIKI_APP_URL ? new URL(env.MAIKI_APP_URL).host : "this server");
  const subject = `Maiki OS audit fingerprint: entry #${h.seq}`;
  const text = [
    `The audit trail on ${host} had ${h.seq} chained entries at ${h.at}.`,
    "",
    `Entry number: ${h.seq}`,
    `Fingerprint:  ${h.hash}`,
    "",
    "Keep this email. To check later that nobody has rewritten the history, an admin opens",
    "Audit & security, enters this entry number and fingerprint next to Verify integrity, and presses it.",
    "If the answer is anything but \"matches\", the history was changed after this email was sent.",
  ].join("\n");
  const done = [];
  for (const a of to) {
    try { await mailer.send({ to: a, subject, text }, env); done.push(mailer.mask(a)); }
    catch (e) { console.warn(`[audit] fingerprint to ${mailer.mask(a)} not sent: ${e.message}`); }
  }
  if (!done.length) return { sent: false, seq: h.seq, reason: "the mail server refused it" };
  await require("../db/repository").audit("system", "audit.witness_sent", { seq: h.seq, to: done });
  return { sent: true, seq: h.seq, to: done };
}

let timer = null;
/** Sends 5 minutes after start (MAIKI_AUDIT_WITNESS_FIRST_MS), then every MAIKI_AUDIT_WITNESS_HOURS. */
function schedule(env = process.env) {
  if (timer) clearInterval(timer);
  const hours = Number(env.MAIKI_AUDIT_WITNESS_HOURS ?? 24);
  if (!(hours > 0) || !recipients(env).length) return false;
  const go = () => send(env).catch((e) => console.error("[audit] fingerprint:", e.message));
  setTimeout(go, Number(env.MAIKI_AUDIT_WITNESS_FIRST_MS ?? 300000)).unref();
  timer = setInterval(go, hours * 3600000); timer.unref();
  return true;
}

module.exports = { send, schedule, recipients };
