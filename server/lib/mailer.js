// Sends one plain-text email through the property's SMTP server (any provider: settings below, on the server only).
// Used for the emailed sign-in codes, the backup for a lost phone. Small on purpose: one message per connection,
// TLS with the server's certificate checked, and the mailbox password never sent over plain text.
//
//   MAIKI_SMTP_HOST      the mail server, e.g. smtp.example.com          (unset: email is off)
//   MAIKI_SMTP_PORT      587 (default; STARTTLS) or 465 (TLS from the start)
//   MAIKI_SMTP_SECURE    starttls (default) | tls | none (none: only to this machine itself, for tests)
//   MAIKI_SMTP_USER / MAIKI_SMTP_PASSWORD   the mailbox that sends (typed into the server's settings, never shared)
//   MAIKI_MAIL_FROM      the sender address people see, e.g. no-reply@example.com
const net = require("net");
const tls = require("tls");
const os = require("os");
const crypto = require("crypto");

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);
const ADDRESS = /^[^\s@<>()",;:\\[\]]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function settings(env = process.env) {
  const secure = (env.MAIKI_SMTP_SECURE || "starttls").toLowerCase();
  return {
    host: env.MAIKI_SMTP_HOST || "", port: Number(env.MAIKI_SMTP_PORT || (secure === "tls" ? 465 : 587)), secure,
    user: env.MAIKI_SMTP_USER || "", password: env.MAIKI_SMTP_PASSWORD || "", from: env.MAIKI_MAIL_FROM || "",
    timeoutMs: Number(env.MAIKI_SMTP_TIMEOUT_MS || 20000),
  };
}
/** Can this server send email at all? */
const enabled = (env = process.env) => { const s = settings(env); return !!(s.host && validAddress(s.from)); };
const validAddress = (a) => typeof a === "string" && a.length <= 254 && ADDRESS.test(a);
/** j***@example.com: enough for the owner to recognise, not enough to collect. */
function mask(a) {
  const [local, domain] = String(a || "").split("@");
  return domain ? `${local.slice(0, 1)}***@${domain}` : "";
}

const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);
function message(s, { to, subject, text }) {
  const body = Buffer.from(text, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
  const domain = s.from.split("@")[1];
  return [
    `From: Maiki OS <${s.from}>`, `To: <${to}>`, `Subject: ${encodeHeader(subject)}`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64", "Auto-Submitted: auto-generated", "", body, "",
  ].join("\r\n");
}

/** One SMTP conversation over a socket: send a line, wait for the whole reply, check its code. */
function conversation(socket, timeoutMs) {
  let buf = "", waiting = null, failed = null;
  const onData = (d) => {
    buf += d.toString("utf8");
    if (buf.length > 64 * 1024) return fail(new Error("smtp: the reply is too long"));
    const lines = buf.split("\r\n");
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^\d{3} /.test(lines[i]) || /^\d{3}$/.test(lines[i])) { // the last line of a reply
        const reply = { code: Number(lines[i].slice(0, 3)), lines: lines.slice(0, i + 1).map((l) => l.slice(4)) };
        buf = lines.slice(i + 1).join("\r\n");
        const w = waiting; waiting = null;
        if (w) w.resolve(reply);
        return;
      }
    }
  };
  const fail = (e) => { failed = failed || e; if (waiting) { const w = waiting; waiting = null; w.reject(failed); } };
  const timer = setTimeout(() => { fail(new Error("smtp: the mail server took too long")); socket.destroy(); }, timeoutMs);
  const onClose = () => fail(new Error("smtp: the mail server closed the connection"));
  const attach = (s) => { s.on("data", onData); s.on("error", fail); s.on("close", onClose); };
  const detach = (s) => { s.removeListener("data", onData); s.removeListener("error", fail); s.removeListener("close", onClose); };
  attach(socket);
  return {
    /** Before STARTTLS: stop reading the plain socket, which TLS takes over. */
    release() { detach(socket); return socket; },
    swap(s) { attach(s); socket = s; },
    read() { return failed ? Promise.reject(failed) : new Promise((resolve, reject) => { waiting = { resolve, reject }; onData(Buffer.alloc(0)); }); },
    async say(line, expect, what = line.split(" ")[0]) {
      if (line !== null) socket.write(line + "\r\n");
      const r = await this.read();
      if (!expect.includes(r.code)) throw new Error(`smtp: ${what} refused (${r.code} ${r.lines.join(" ").slice(0, 200)})`);
      return r;
    },
    end() { clearTimeout(timer); try { socket.end("QUIT\r\n"); } catch { /* closed */ } },
    kill() { clearTimeout(timer); socket.destroy(); },
  };
}

/** Sends {to, subject, text}. Resolves when the mail server has accepted it; rejects with a reason (no secrets in it). */
async function send({ to, subject, text }, env = process.env) {
  const s = settings(env);
  if (!s.host) throw new Error("smtp: MAIKI_SMTP_HOST is not set");
  if (!validAddress(s.from)) throw new Error("smtp: MAIKI_MAIL_FROM is not a valid address");
  if (!validAddress(to)) throw new Error("smtp: not a valid address");
  if (!["starttls", "tls", "none"].includes(s.secure)) throw new Error("smtp: MAIKI_SMTP_SECURE must be starttls, tls or none");
  if (s.secure === "none" && !LOOPBACK.has(s.host)) throw new Error("smtp: plain text only to this machine itself; use starttls or tls");
  const tlsOptions = { host: s.host, servername: net.isIP(s.host) ? undefined : s.host, minVersion: "TLSv1.2" };
  const socket = s.secure === "tls" ? tls.connect({ ...tlsOptions, port: s.port }) : net.connect({ host: s.host, port: s.port });
  const c = conversation(socket, s.timeoutMs);
  try {
    await c.say(null, [220], "greeting");
    const hello = `EHLO ${os.hostname().replace(/[^a-z0-9.-]/gi, "") || "maiki"}`;
    let caps = (await c.say(hello, [250], "EHLO")).lines;
    if (s.secure === "starttls") {
      if (!caps.some((l) => /^STARTTLS\b/i.test(l))) throw new Error("smtp: the mail server does not offer STARTTLS");
      await c.say("STARTTLS", [220]);
      const secured = tls.connect({ ...tlsOptions, socket: c.release() });
      await new Promise((resolve, reject) => { secured.once("secureConnect", resolve); secured.once("error", reject); });
      c.swap(secured);
      caps = (await c.say(hello, [250], "EHLO")).lines;
    }
    if (s.user) {
      const auth = (caps.find((l) => /^AUTH\b/i.test(l)) || "").toUpperCase().split(/[\s=]+/);
      if (auth.includes("PLAIN")) await c.say("AUTH PLAIN " + Buffer.from(`\0${s.user}\0${s.password}`).toString("base64"), [235], "sign-in");
      else if (auth.includes("LOGIN")) {
        await c.say("AUTH LOGIN", [334], "sign-in");
        await c.say(Buffer.from(s.user).toString("base64"), [334], "sign-in");
        await c.say(Buffer.from(s.password).toString("base64"), [235], "sign-in");
      } else throw new Error("smtp: the mail server offers no sign-in this sender knows (PLAIN or LOGIN)");
    }
    await c.say(`MAIL FROM:<${s.from}>`, [250], "sender");
    await c.say(`RCPT TO:<${to}>`, [250, 251], "recipient");
    await c.say("DATA", [354]);
    await c.say(message(s, { to, subject, text }) + "\r\n.", [250], "message");
    c.end();
  } catch (e) { c.kill(); throw e; }
}

module.exports = { send, enabled, validAddress, mask, settings };
