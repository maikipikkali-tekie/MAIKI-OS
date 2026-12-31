// Whole modules can be paused on a deployment: MAIKI_MODULES_OFF=media,vision (comma-separated).
// A paused module loses its permissions (so no app shows it), its API routes (404), its pages, its demo data and its
// background work. Its tables and saved data stay untouched, so switching it back on picks up where it left off.
// Everything is on by default.
const KNOWN = ["media", "vision", "energy", "pos"]; // pos: the Maiki POS link (Phase 36)

const off = new Set(String(process.env.MAIKI_MODULES_OFF || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
for (const m of off) if (!KNOWN.includes(m)) console.warn(`[modules] MAIKI_MODULES_OFF: unknown module "${m}" (known: ${KNOWN.join(", ")})`);

/** Is this module running on this deployment? */
const on = (m) => !off.has(m);

/** Which module a permission key belongs to ("media.view" -> "media"), or null for the core. */
const ofPermission = (key) => { const m = String(key).split(".")[0]; return KNOWN.includes(m) ? m : null; };

/** Which module an API path or page belongs to, or null for the core. The TV player belongs to media. */
function ofPath(p) {
  if (/^\/v1\/tv\//.test(p) || p === "/tv" || /\/media(\/|$)/.test(p)) return "media";
  if (/\/vision(\/|$)/.test(p)) return "vision";
  if (/\/energy(\/|$)/.test(p)) return "energy";
  if (/^\/v1\/link\//.test(p) || /\/pos-link(\/|$)/.test(p) || /^\/v1\/guest\/(menu|orders)(\/|$)/.test(p)) return "pos";
  return null;
}

module.exports = { KNOWN, on, ofPermission, ofPath, paused: () => KNOWN.filter((m) => off.has(m)) };
