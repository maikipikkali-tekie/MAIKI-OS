// Which payment adapter each property uses, from MAIKI_PAYMENT_SITES (server settings only; the keys are typed there by
// whoever runs the server, never into the app). JSON on one line, keyed by property ID:
//   {"prop_x":{"mpesa":{"adapter":"daraja",...},"airtel":{"adapter":"airtel",...}}}
// A property or provider not listed uses the built-in simulator, and only on a development server.
//
// Sandbox only in this phase: an adapter may point at its provider's sandbox (or this machine, for tests), never at a
// live address. On a server with NODE_ENV=production the sandbox is used only with MAIKI_PAYMENTS_SANDBOX=1 (a staging
// box): its money is not real, so it must never settle a real guest's bill.
const daraja = require("./daraja");
const airtel = require("./airtel");
const { checkUrl } = require("./http");

const ADAPTERS = { daraja, airtel };
const PROVIDER_KEY = { mpesa: "mpesa", airtel_money: "airtel" }; // invoice provider -> settings key

function parse(raw) {
  if (raw === undefined || raw === "") return {};
  let config;
  try { config = JSON.parse(raw); } catch { throw new Error("MAIKI_PAYMENT_SITES must be JSON keyed by property ID"); } // never echo it: it holds keys
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("MAIKI_PAYMENT_SITES must be JSON keyed by property ID");
  for (const [pid, providers] of Object.entries(config)) {
    for (const [key, site] of Object.entries(providers || {})) {
      const a = site && ADAPTERS[site.adapter];
      if (!["mpesa", "airtel"].includes(key) || !a || a.provider !== Object.keys(PROVIDER_KEY).find((p) => PROVIDER_KEY[p] === key))
        throw new Error(`MAIKI_PAYMENT_SITES: ${pid}.${key} needs "adapter": ${key === "mpesa" ? '"daraja"' : '"airtel"'}`);
      const missing = a.required.filter((f) => typeof site[f] !== "string" || !site[f].trim());
      if (missing.length) throw new Error(`MAIKI_PAYMENT_SITES: ${pid}.${key} is missing ${missing.join(", ")}`);
      const base = new URL(site.base || a.SANDBOX);
      checkUrl(base.href);
      if (base.origin !== new URL(a.SANDBOX).origin && !["127.0.0.1", "[::1]", "localhost"].includes(base.hostname))
        throw new Error(`MAIKI_PAYMENT_SITES: ${pid}.${key} points at a live address; only the ${a.name} sandbox is allowed in this version`);
    }
  }
  return config;
}

let sites = parse(process.env.MAIKI_PAYMENT_SITES);
/** For the tests: read the settings again. */
function reload(env = process.env) { sites = parse(env.MAIKI_PAYMENT_SITES); }

/** The adapter for one property and invoice provider: { kind: "simulator" } | { kind: "sandbox", adapter, site } | null (none). */
function adapterFor(propertyId, provider) {
  const site = sites[propertyId] && sites[propertyId][PROVIDER_KEY[provider]];
  const production = process.env.NODE_ENV === "production";
  if (site) return production && process.env.MAIKI_PAYMENTS_SANDBOX !== "1" ? null : { kind: "sandbox", adapter: ADAPTERS[site.adapter], site };
  return production ? null : { kind: "simulator" };
}
/** Every configured property and provider, for the background checks and the reconciliation. */
function configured() {
  const out = [];
  for (const [pid, providers] of Object.entries(sites)) for (const key of Object.keys(providers)) {
    const provider = key === "mpesa" ? "mpesa" : "airtel_money";
    const a = adapterFor(pid, provider);
    if (a && a.kind === "sandbox") out.push({ propertyId: pid, provider, ...a });
  }
  return out;
}
/** What the Finance page may show: the adapter names, never a key. */
function describe(propertyId) {
  const out = {};
  for (const provider of ["mpesa", "airtel_money"]) {
    const a = adapterFor(propertyId, provider);
    out[provider] = !a ? { adapter: "none" } : a.kind === "simulator" ? { adapter: "simulator" } : { adapter: a.adapter.name, sandbox: true };
  }
  return out;
}

module.exports = { parse, reload, adapterFor, configured, describe };
