// The way back in for whoever runs the server, when nobody can reset the account from the app (the only super admin
// forgot their password or lost their phone). Gives the account a temporary password, printed once.
//   node --no-warnings scripts/reset-account.js [u_admin] [--authenticator]
// --authenticator also removes the authenticator and recovery codes, so it is set up again at the next sign-in.
//
// STOP THE APP FIRST: it keeps live sessions and the end of the audit chain in memory. deploy/reset-admin.sh stops it,
// runs this and starts it again.
const crypto = require("crypto");
const db = require("../db/connection");
const repo = require("../db/repository");
const S = require("../lib/secrets");
const userstate = require("../lib/userstate");
const { rememberOldPassword, tempExpiry } = require("../routes/auth");

async function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a.startsWith("--") && a !== "--authenticator");
  const ids = args.filter((a) => !a.startsWith("--"));
  if (unknown.length || ids.length > 1) throw new Error("usage: reset-account.js [user ID] [--authenticator]");
  const userId = ids[0] || "u_admin", authenticator = args.includes("--authenticator");
  const u = await repo.findUser(userId);
  if (!u || u.role === "guest") throw new Error(`no staff account called ${userId}`);
  if (u.disabled_at) throw new Error(`${userId} is switched off; an admin switches it back on under People`);

  const temp = crypto.randomBytes(9).toString("base64url");
  await rememberOldPassword(u);
  await db.run("UPDATE users SET password_hash = ?, must_change_password = 1, temp_password_expires_at = ?, failed_logins = 0, locked_until = NULL WHERE id = ?", [await S.hashPassword(temp), tempExpiry(), u.id]);
  if (authenticator) {
    await db.run("DELETE FROM mfa_recovery_codes WHERE user_id = ?", [u.id]);
    await db.run("DELETE FROM user_mfa WHERE user_id = ?", [u.id]);
  }
  await userstate.bump(u.id); // every session made before this is over
  await repo.audit("system", "auth.account_reset", { userId: u.id, authenticator, by: "server console" });

  console.log(`\n  User ID:             ${u.id}\n  Temporary password:  ${temp}\n`);
  console.log(authenticator ? "Sign in with it, set up the authenticator again and choose your own password."
    : "Sign in with it and your authenticator code, then choose your own password.");
}

main().then(() => process.exit(0), (e) => { console.error("Not reset: " + e.message); process.exit(1); });
