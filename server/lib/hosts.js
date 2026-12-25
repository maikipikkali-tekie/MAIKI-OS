// Which names this server answers to. A request naming any other host (the Host header) is refused with 421,
// which stops DNS-rebinding tricks (a hostile page whose name suddenly points at the server, then reads its
// replies in a guest's or staff member's browser) and requests that wandered in through a misconfigured proxy.
//
// MAIKI_ALLOWED_HOSTS: comma-separated names (ports ignored). In production, when it is not set, the names in
// MAIKI_DOMAIN and MAIKI_APP_URL are used. This machine's own names (localhost, 127.0.0.1, ::1) always work, so
// health checks and the operator on the server are never locked out. Nothing set in development: no check.

const LOCAL = ["localhost", "127.0.0.1", "::1"];

/** The host name without port or IPv6 brackets, lower-case; "" when there is none. */
function hostOf(value) {
  const v = String(value || "").trim().toLowerCase();
  if (!v) return "";
  if (v.startsWith("[")) return v.slice(1, v.indexOf("]") > 0 ? v.indexOf("]") : undefined);
  return v.replace(/:\d+$/, "").replace(/\.$/, "");
}

/** The set of allowed names, or null when no check applies. */
function allowed(env = process.env) {
  const list = String(env.MAIKI_ALLOWED_HOSTS || "").split(",").map(hostOf).filter(Boolean);
  if (!list.length && env.NODE_ENV === "production") {
    if (env.MAIKI_DOMAIN) list.push(hostOf(env.MAIKI_DOMAIN));
    try { if (env.MAIKI_APP_URL) list.push(hostOf(new URL(env.MAIKI_APP_URL).host)); } catch { /* preflight reports a bad URL */ }
  }
  return list.length ? new Set([...list, ...LOCAL]) : null;
}

let cached; // read once; tests start fresh processes
/** True when this request's Host may be served. */
function ok(hostHeader, env) {
  const set = env ? allowed(env) : (cached === undefined ? (cached = allowed()) : cached);
  return !set || set.has(hostOf(hostHeader));
}

module.exports = { ok, allowed, hostOf };
