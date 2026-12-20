// Password rules for a person choosing their own password (on top of lib/secrets.js passwordProblem:
// length and the obvious). Attackers try the same few thousand passwords everywhere (credential stuffing,
// spraying); these checks refuse the ones they try first, anything built from the person's own name or
// user ID, the hotel's own words, keyboard walks, and the person's recent passwords.
const S = require("./secrets");

// The most used password bases (from public breach studies), compared after removing digits, symbols
// and common letter swaps, so "P@ssw0rd2026!" and "Welcome#1" are caught too.
const COMMON = new Set(`
password passw0rd passwd pass letmein welcome admin administrator login master secret qwerty qwertyuiop asdfgh
asdfghjkl zxcvbn zxcvbnm abc abcd abcdef abcdefg iloveyou love lovely loveme princess sunshine shadow monkey
dragon football baseball basketball soccer hockey superman batman spiderman starwars pokemon charlie michael
jennifer jordan hunter ranger buster tigger tiger killer freedom whatever trustno nothing ninja mustang
access flower hello hellothere computer internet google samsung apple iphone android windows linux server
changeme default temp temporary guest user test tester testing demo summer winter spring autumn fall monday
friday january february march april may june july august september october november december
hotel resort reception frontdesk manager housekeeping technician staff kenya nairobi mombasa kisumu nakuru
safaricom mpesa airtel jambo karibu asante hakuna matata simba mama baba
football123 qazwsx wsxedc qweasd zaq azerty trustme letmeinplease youcantguess secure security
`.split(/\s+/).filter(Boolean));

const KEYBOARD_RUNS = ["qwertyuiop", "asdfghjkl", "zxcvbnm", "1234567890", "0987654321", "abcdefghijklmnopqrstuvwxyz", "1qaz2wsx3edc", "qazwsxedc", "1q2w3e4r5t"];
const LEET = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i" };

/** "P@ssw0rd-2026!" -> "password": swap look-alike characters, keep letters only. */
function core(pw) {
  return pw.toLowerCase().replace(/[013457@$!]/g, (c) => LEET[c]).replace(/[^a-z]/g, "");
}
/** Letters/digits of the original, lower case, for "contains" checks. */
const flat = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Why a chosen password is not acceptable, or null when it is.
 * user: { id, name } of the person choosing it.
 */
function choiceProblem(pw, user = {}) {
  const base = S.passwordProblem(pw);
  if (base) return base;
  const f = flat(pw);
  // Several readings of the same guess: leet-swapped, plain letters, and with the usual "2026!" tail or "#1" head cut off.
  const trimmed = String(pw).replace(/^[^a-z]+|[^a-z]+$/gi, "");
  const readings = new Set([core(pw), core(trimmed), String(pw).toLowerCase().replace(/[^a-z]/g, "")]);
  for (const c of readings) {
    if (c && (COMMON.has(c) || COMMON.has(c.replace(/(.+?)\1+$/, "$1")))) return "that password is one attackers try first; choose something less common";
  }
  if (new Set(f).size < 5) return "use more different characters";
  if (KEYBOARD_RUNS.some((run) => { for (let i = 0; i + 6 <= run.length; i++) if (f.includes(run.slice(i, i + 6))) return true; return false; }))
    return "avoid keyboard runs like qwerty or 123456";
  const id = flat(String(user.id || "").replace(/^u_/, ""));
  if (id.length >= 3 && f.includes(id)) return "do not use your user ID in your password";
  for (const part of String(user.name || "").toLowerCase().split(/[^a-z]+/)) {
    if (part.length >= 4 && f.includes(part)) return "do not use your name in your password";
  }
  if (/maiki/.test(f)) return "do not use the system's name in your password";
  return null;
}

/** True when `pw` matches the current hash or one of the account's recent password hashes. */
async function reused(pw, hashes) {
  return (await Promise.all(hashes.filter(Boolean).map((h) => S.verifyPassword(pw, h)))).some(Boolean);
}

module.exports = { choiceProblem, reused, core };
