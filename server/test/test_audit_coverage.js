// Every button that changes something must leave a line in the audit trail.
// A static check over server.js and the route files: each write route (POST, PUT, PATCH, DELETE) must reach a call to
// audit(...) in its handler or in a function the handler calls (followed through its own file and the lib/, routes/
// and db/ files it requires, a few levels deep). The few routes that are machine traffic rather than a person's
// action are listed below with the reason; anything else without an audit call fails, so a new button cannot be
// added without its audit line. No server or database is started.
// Usage: node --no-warnings test/test_audit_coverage.js
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");

// Write routes that are not a person changing data, and why they need no line of their own.
const EXEMPT = {
  "POST /v1/auth/refresh": "renews a signed-in session; sign-ins, sign-outs and failures are audited by auth",
  "POST /v1/events/ticket": "a short ticket for the live-updates connection; changes nothing",
  "POST /v1/me/inbox/read": "a person marking their own notifications read",
  "POST /v1/media/uploads/:id/chunk": "one piece of a video upload; starting, finishing and cancelling the upload are audited",
  "POST /v1/tv/pair": "a TV asking for a pairing code; the staff member pairing it is audited (media.screen_paired)",
  "POST /v1/tv/pair/poll": "a TV waiting for its pairing to be confirmed",
  "POST /v1/tv/plays": "TVs counting advert plays (kept in ad_plays, bounded and de-duplicated)",
};

let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };

const main = fs.readFileSync(path.join(ROOT, "server.js"), "utf8");
const files = new Map();
function src(rel) {
  if (!files.has(rel)) {
    let t = "";
    for (const f of [`${rel}.js`, path.posix.join(rel, "index.js")]) { try { t = fs.readFileSync(path.join(ROOT, f), "utf8"); break; } catch { /* next */ } }
    files.set(rel, t);
  }
  return files.get(rel);
}
/** The body of a named function (declared, or an arrow function) in a file. */
function bodyOf(text, name) {
  const re = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(|(?:const|let)\\s+${name}\\s*=\\s*(?:async\\s*)?\\(`);
  const m = re.exec(text);
  if (!m) return null;
  let i = m.index + m[0].length - 1, depth = 0;
  for (let pd = 0; i < text.length; i++) { if (text[i] === "(") pd++; else if (text[i] === ")") { pd--; if (!pd) break; } }
  i = text.indexOf("{", i);
  if (i < 0) return null;
  const start = i;
  for (; i < text.length; i++) { if (text[i] === "{") depth++; else if (text[i] === "}") { depth--; if (!depth) return text.slice(start, i + 1); } }
  return null;
}
const NOT_CALLS = /^(if|for|while|switch|catch|function|return|await|typeof|json|String|Number|Boolean|Object|Array|Date|Math|JSON|require|Promise|Set|Map|Buffer|Error|HttpError|RegExp|parseInt|encodeURIComponent)$/;
/** Does this function (or what it calls) write an audit line? */
function audited(rel, name, seen = new Set(), d = 0) {
  const key = `${rel}:${name}`;
  if (seen.has(key) || d > 6) return false;
  seen.add(key);
  const t = src(rel);
  let b = bodyOf(t, name);
  if (!b) { // wrapped where it is made: const write = endpoint(async (pid, auth, body) => { … })
    const w = new RegExp(`(?:const|let)\\s+${name}\\s*=\\s*[A-Za-z_]\\w*\\(`).exec(t);
    if (w) {
      let i = w.index + w[0].length - 1;
      const start = i;
      for (let pd = 0; i < t.length; i++) { if (t[i] === "(") pd++; else if (t[i] === ")") { pd--; if (!pd) break; } }
      b = t.slice(start, i + 1);
    }
  }
  if (!b) { // exported as a made function: module.exports = { disable: setDisabled(true) }
    const m = new RegExp(`\\b${name}\\s*:\\s*([A-Za-z_]\\w*)\\s*\\(`).exec(t);
    return m ? audited(rel, m[1], seen, d + 1) : false;
  }
  if (/\baudit\w*\s*\(/.test(b)) return true;
  for (const c of b.matchAll(/(?<![.\w])([A-Za-z_]\w*)\s*\(/g)) if (!NOT_CALLS.test(c[1]) && audited(rel, c[1], seen, d + 1)) return true;
  for (const c of b.matchAll(/\b([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*\(/g)) {
    const req = new RegExp(`const\\s+${c[1]}\\s*=\\s*require\\("(\\.\\.?/[\\w/]+)"\\)`).exec(t);
    if (!req) continue;
    const r = path.posix.normalize(path.posix.join(path.posix.dirname(rel), req[1]));
    if (audited(r, c[2], seen, d + 1)) return true;
  }
  // inline require: require("../lib/x").fn(
  for (const c of b.matchAll(/require\("(\.\.?\/[\w/]+)"\)\.([A-Za-z_]\w*)\s*\(/g)) {
    if (audited(path.posix.normalize(path.posix.join(path.posix.dirname(rel), c[1])), c[2], seen, d + 1)) return true;
  }
  return false;
}

const mods = {};
for (const m of main.matchAll(/const (\w+) = require\("\.\/((?:routes|lib)\/[\w/]+)"\)/g)) mods[m[1]] = m[2];
const routes = [];
for (const m of main.matchAll(/route\("(POST|PUT|PATCH|DELETE)",\s*"([^"]+)",\s*(.+)$/gm)) {
  // the handler as written, without a wrapper that only adds replay protection: idempotent(support.status)
  const h = m[3].trim().replace(/^idempotent\((.+?)\)/, "$1");
  routes.push({ method: m[1], path: m[2], handler: h });
}
T("server.js has write routes to check", routes.length > 100, String(routes.length));

const missing = [], unknown = [];
for (const r of routes) {
  const key = `${r.method} ${r.path}`;
  if (EXEMPT[key]) continue;
  let ok = false;
  const m = /^(\w+)\.(\w+)\b/.exec(r.handler);
  const inline = /^require\("\.\/((?:routes|lib)\/[\w/]+)"\)\.(\w+)/.exec(r.handler);
  if (inline) ok = audited(inline[1], inline[2]);
  else if (m && mods[m[1]]) ok = audited(mods[m[1]], m[2]);
  else if (/^(async\s*)?\(/.test(r.handler)) { // written in place in server.js
    const at = main.indexOf(`route("${r.method}", "${r.path}"`);
    ok = /\baudit\w*\s*\(/.test(main.slice(at, main.indexOf("\n  route(", at + 10)));
  } else { unknown.push(`${key} (${r.handler})`); continue; }
  if (!ok) missing.push(key);
}
T("every write route writes to the audit trail (or is listed above with its reason)", !missing.length, missing.join("; "));
T("every write route's handler could be found and read", !unknown.length, unknown.join("; "));
const stale = Object.keys(EXEMPT).filter((k) => !routes.some((r) => `${r.method} ${r.path}` === k));
T("every exemption is still a real route (none left behind)", !stale.length, stale.join("; "));
// the check itself works: a handler with no audit call is caught
T("the check catches a handler with no audit line", !audited("routes/me", "readInbox"));
T("...and follows a handler into the library that audits for it (payments)", audited("routes/payments", "sandboxCallback") || audited("lib/payments", "callback"));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
