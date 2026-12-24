// JSON over HTTPS to a payment provider. Plain http only to this machine itself (the stand-ins in the tests).
// Errors carry the status, never the request (it holds keys) or the whole answer.
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);

function checkUrl(u) {
  const url = new URL(u);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) throw new Error("payments: use an https address for the provider");
  return url;
}
async function fetchJson(site, u, { method = "POST", headers = {}, body } = {}) {
  const url = checkUrl(u);
  const res = await fetch(url, {
    method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(Number(site.timeoutMs) || 15000),
    headers: { Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON: the status says enough */ }
  return { status: res.status, json };
}

module.exports = { fetchJson, checkUrl };
