// A stand-in mail server for the tests (test_email_codes, test_e2e): speaks enough SMTP for lib/mailer.js, on
// loopback. Not a test suite itself.
// smtpServer(opts, { user, password }): opts are starttls (offer it), tlsFrom (TLS from the start), key/cert, authLogin
// (offer LOGIN only), rejectRcpt (refuse every recipient; can be changed while running). It keeps every message and the
// raw plain-text traffic, so a test can see what crossed the wire unencrypted.
const net = require("net");
const tls = require("tls");

function smtpServer(opts = {}, { user: SMTP_USER = "", password: SMTP_PASS = "" } = {}) {
  const box = { messages: [], plain: "", authed: [], opts };
  const server = net.createServer((raw) => {
    let sock = raw, buf = "", data = null, from = null, to = [], authStep = null, secure = !!opts.tlsFrom;
    const say = (l) => sock.write(l + "\r\n");
    const handle = (line) => {
      if (data !== null) {
        if (line === ".") { box.messages.push({ from, to, raw: data.join("\r\n"), secure }); data = null; return say("250 queued"); }
        data.push(line.startsWith("..") ? line.slice(1) : line); return;
      }
      if (authStep === "user") { authStep = { user: Buffer.from(line, "base64").toString() }; return say("334 UGFzc3dvcmQ6"); }
      if (authStep && authStep.user) { const ok = authStep.user === SMTP_USER && Buffer.from(line, "base64").toString() === SMTP_PASS; authStep = null; if (ok) box.authed.push("LOGIN"); return say(ok ? "235 ok" : "535 no"); }
      const [cmd, ...rest] = line.split(" "), arg = rest.join(" ");
      switch (cmd.toUpperCase()) {
        case "EHLO": return say(["250-mail.test", ...(opts.starttls && !secure ? ["250-STARTTLS"] : []), `250 AUTH ${opts.authLogin ? "LOGIN" : "PLAIN LOGIN"}`].join("\r\n"));
        case "STARTTLS": {
          say("220 go ahead");
          sock.removeAllListeners("data");
          const s = new tls.TLSSocket(raw, { isServer: true, key: opts.key, cert: opts.cert });
          s.on("data", onData); s.on("error", () => {}); sock = s; secure = true; return;
        }
        case "AUTH": {
          if (/^PLAIN /i.test(arg)) { const [, u, p] = Buffer.from(arg.slice(6), "base64").toString().split("\0"); const ok = u === SMTP_USER && p === SMTP_PASS; if (ok) box.authed.push("PLAIN"); return say(ok ? "235 ok" : "535 no"); }
          if (/^LOGIN$/i.test(arg)) { authStep = "user"; return say("334 VXNlcm5hbWU6"); }
          return say("504 no");
        }
        case "MAIL": from = arg; return say("250 ok");
        case "RCPT": if (opts.rejectRcpt) return say("550 no such mailbox"); to.push(arg.replace(/^TO:/i, "")); return say("250 ok");
        case "DATA": data = []; return say("354 go");
        case "QUIT": say("221 bye"); return sock.end();
        default: return say("502 unknown");
      }
    };
    const onData = (d) => {
      if (!secure) box.plain += d.toString();
      buf += d.toString(); let i;
      while ((i = buf.indexOf("\r\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); handle(l); }
    };
    raw.on("error", () => {});
    if (opts.tlsFrom) { sock = new tls.TLSSocket(raw, { isServer: true, key: opts.key, cert: opts.cert }); sock.on("error", () => {}); }
    sock.on("data", onData);
    say("220 mail.test ready");
  });
  box.listen = (port) => new Promise((ok) => server.listen(port, "127.0.0.1", ok));
  box.close = () => new Promise((ok) => server.close(ok));
  box.text = (m) => { const parts = m.raw.split("\r\n\r\n"); return Buffer.from(parts.slice(1).join("").replace(/\s/g, ""), "base64").toString("utf8"); };
  box.header = (m, name) => (m.raw.split("\r\n").find((l) => l.toLowerCase().startsWith(name.toLowerCase() + ":")) || "").slice(name.length + 1).trim();
  return box;
}
/** The newest code of this many digits in the newest message. */
const lastCode = (box, digits) => { const m = box.messages[box.messages.length - 1]; const x = m && new RegExp(`\\b(\\d{${digits}})\\b`).exec(box.text(m)); return x ? x[1] : null; };

module.exports = { smtpServer, lastCode };
