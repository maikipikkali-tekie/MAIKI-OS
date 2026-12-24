// What a real server (NODE_ENV=production) must and should have. server.js refuses to start on any "problem";
// scripts/preflight.js shows the problems and the "warnings" for deploy/.env.production before anything starts.

/** What a new, empty database is filled with: "demo" (Kilimani Residence and its people) or "clean" (only the
 *  platform admin). MAIKI_SEED chooses; the default is clean on a real server and demo everywhere else. */
function seedMode(env = process.env) {
  return env.MAIKI_SEED === "demo" || env.MAIKI_SEED === "clean" ? env.MAIKI_SEED : env.NODE_ENV === "production" ? "clean" : "demo";
}

/** Demo settings that would ship a server anyone can get into: the server does not start with any of these. */
function problems(env = process.env) {
  if (env.NODE_ENV !== "production") return [];
  const out = [];
  if (env.MAIKI_DEV_LOGIN === "1") out.push("MAIKI_DEV_LOGIN=1 lets anyone sign in with just a user ID: set MAIKI_DEV_LOGIN=0");
  if (String(env.MAIKI_SESSION_SECRET || "").length < 32) out.push("MAIKI_SESSION_SECRET must be set to 32+ random characters (sessions are signed with it)");
  if (String(env.MAIKI_MASTER_KEY || "").length < 32) out.push("MAIKI_MASTER_KEY must be set to 32+ random characters (sign-in secrets are encrypted with it)");
  if ((env.DB_DRIVER || "sqlite") !== "postgres" || !env.DATABASE_URL) out.push("use PostgreSQL: DB_DRIVER=postgres and DATABASE_URL=postgresql://…");
  if (seedMode(env) === "demo") out.push("MAIKI_SEED=demo would fill a new database with the demo property, its people and its known payment secrets: remove it");
  try { require("./payments/config").parse(env.MAIKI_PAYMENT_SITES); } catch (e) { out.push(e.message); }
  return out;
}

const weak = (v) => /^(change-?me|secret|password|x+|0+|1234.*|test.*|demo.*)$/i.test(String(v || "")) || new Set(String(v || "")).size < 10;

/** Legal, but risky on a real server: shown by the preflight, never a reason to refuse to start. */
function warnings(env = process.env) {
  if (env.NODE_ENV !== "production") return ["NODE_ENV is not production: none of the production checks apply"];
  const out = [];
  if (env.MAIKI_TRUST_PROXY !== "1") out.push("MAIKI_TRUST_PROXY is not 1: behind Caddy every visitor looks like the proxy, so one attacker's block would lock everyone out");
  for (const k of ["MAIKI_SESSION_SECRET", "MAIKI_MASTER_KEY"]) if (env[k] && String(env[k]).length >= 32 && weak(env[k])) out.push(`${k} looks made up (too few different characters): use openssl rand -base64 48`);
  if (env.MAIKI_SESSION_SECRET && env.MAIKI_SESSION_SECRET === env.MAIKI_MASTER_KEY) out.push("MAIKI_SESSION_SECRET and MAIKI_MASTER_KEY are the same: use two different random values");
  if (/sslmode=disable/.test(env.DATABASE_URL || "") && !/@(db|localhost|127\.0\.0\.1)[:/]/.test(env.DATABASE_URL || "")) out.push("DATABASE_URL turns TLS off to a database on another machine: use sslmode=require");
  if (/(^|,)\s*private\s*(,|$)/.test(env.MAIKI_NEVER_BLOCK || "")) out.push("MAIKI_NEVER_BLOCK=private exempts every private address from blocking: list your own addresses instead");
  if (!env.MAIKI_DOMAIN || /example/.test(env.MAIKI_DOMAIN)) out.push("MAIKI_DOMAIN is still the example: set the real address, pointed at this server in DNS");
  if (!env.MAIKI_OFFSITE_REMOTE || !env.MAIKI_AGE_RECIPIENT) out.push("off-site backups are not set up (MAIKI_OFFSITE_REMOTE, MAIKI_AGE_RECIPIENT): every copy stays on this server");
  if (!env.MAIKI_SMTP_HOST || !env.MAIKI_MAIL_FROM) out.push("email is not set up (MAIKI_SMTP_HOST, MAIKI_MAIL_FROM): staff who lose their phone can sign in only with a recovery code or an admin's help");
  else if (!require("./mailer").validAddress(env.MAIKI_MAIL_FROM)) out.push("MAIKI_MAIL_FROM is not a valid email address: no email can be sent");
  else if (env.MAIKI_SMTP_USER && !env.MAIKI_SMTP_PASSWORD) out.push("MAIKI_SMTP_USER is set without MAIKI_SMTP_PASSWORD: the mail server will refuse to send");
  if (env.MAIKI_PAYMENTS_SANDBOX === "1") out.push("MAIKI_PAYMENTS_SANDBOX=1: mobile money goes to the providers' sandboxes, whose money is not real. Only on a staging box, never on the live server");
  if (env.MAIKI_PAYMENT_SIMULATOR === "1") out.push("MAIKI_PAYMENT_SIMULATOR=1: the simulator stays off in production anyway, so remove it");
  if (env.MAIKI_MEDIA_DEMO === "1" || env.MAIKI_VISION_DEMO === "1") out.push("demo TV or camera content is switched on (MAIKI_MEDIA_DEMO / MAIKI_VISION_DEMO)");
  if (String(env.MAIKI_SEED_PASSWORD || "").length > 0 && String(env.MAIKI_SEED_PASSWORD).length < 12) out.push("MAIKI_SEED_PASSWORD is short: the first admin's temporary password should be 12+ characters");
  return out;
}

module.exports = { seedMode, problems, warnings };
