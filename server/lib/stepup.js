// Step-up: the most dangerous admin actions (permissions, people, password / authenticator resets,
// unblocking addresses, prices and setup) need proof of identity from the last few minutes, not just a
// valid session. A session left open on a shared front-desk tablet, or a stolen token, cannot be used
// to hand out admin rights or lock people out without also knowing the password (and the authenticator code).
//
// The proof is the token's `sat` claim, set when the password / code was last checked (sign-in, password
// change, or POST /v1/auth/step-up). The answer when it is missing or old is 428 step_up_required; the
// web app then asks for the password and retries.
//
// Demo sign-ins (MAIKI_DEV_LOGIN=1, amr "dev") have no password to ask for, so they count as fresh. That
// mode is for local demos and tests only and is refused in production setups (see README).
const { HttpError } = require("./errors");

const windowMs = () => Number(process.env.MAIKI_STEPUP_SECONDS || 300) * 1000;

function isFresh(auth) {
  if (!auth) return false;
  if (process.env.MAIKI_DEV_LOGIN === "1" && (auth.amr || []).includes("dev")) return true;
  return !!auth.sat && Date.now() - Number(auth.sat) <= windowMs();
}
function requireFresh(auth) {
  if (!isFresh(auth)) throw new HttpError(428, "step_up_required", "confirm it's you: enter your password again");
}

module.exports = { isFresh, requireFresh, windowMs };
