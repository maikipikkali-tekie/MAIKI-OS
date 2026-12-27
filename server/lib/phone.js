// Phone-number and quiet-hours helpers (no database access).
const iso = (d = new Date()) => new Date(d).toISOString();
// ---------------------------------------------------------------- phone numbers
// Accepts +2547XXXXXXXX, 2547XXXXXXXX, 07XXXXXXXX, 01XXXXXXXX (Kenya) or any other E.164 number.
function normalizePhone(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/[\s()-]/g, "");
  let e = null;
  if (/^\+[1-9]\d{7,14}$/.test(s)) e = s;
  else if (/^254[17]\d{8}$/.test(s)) e = "+" + s;
  else if (/^0[17]\d{8}$/.test(s)) e = "+254" + s.slice(1);
  return e;
}
const maskPhone = (p) => (p ? p.slice(0, 4) + "••••" + p.slice(-3) : null);
// Staff phone numbers are stored sealed with the master key, like authenticator secrets, so a copied database
// or backup does not give anyone's number away. Numbers stored before sealing are still read as they are.
// (secrets is loaded only when used: this file is also used where no key is needed.)
const isSealedPhone = (v) => typeof v === "string" && v.startsWith("v1.");
const sealPhone = (p) => (p ? require("./secrets").seal(p) : null);
function openPhone(v) {
  if (!v) return null;
  if (!isSealedPhone(v)) return v;
  try { return require("./secrets").open(v); } catch { return null; } // another key: treated as no number on file
}

// ---------------------------------------------------------------- quiet hours (Nairobi, UTC+3)
// P1/P2 always go straight away. P3/P4 wait until 07:00 if they would arrive 21:00-07:00.
function holdUntil(priority, at = new Date()) {
  if (priority === "P1" || priority === "P2") return at;
  const eatHour = (at.getUTCHours() + 3) % 24;
  if (eatHour >= 7 && eatHour < 21) return at;
  const next = new Date(at); // next 07:00 EAT = 04:00 UTC
  next.setUTCHours(4, 0, 0, 0);
  if (next <= at) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}


module.exports = { normalizePhone, maskPhone, holdUntil, sealPhone, openPhone, isSealedPhone };
