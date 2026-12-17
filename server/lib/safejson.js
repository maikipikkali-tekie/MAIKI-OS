// JSON.parse with guard rails, for every request body. Keys that could poison object prototypes
// (__proto__, constructor, prototype) are dropped, and absurdly deep or large documents (a cheap way
// to burn CPU in every handler that walks them) are refused with 400 too_complex.
const { HttpError } = require("./errors");

const JSON_LIMITS = { depth: 8, nodes: 2000, keyLength: 200 };
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * JSON.parse with guard rails: keys that could poison object prototypes are dropped, and absurdly
 * deep or large documents (a cheap way to burn CPU in every handler that walks them) are refused.
 */
function safeParse(raw) {
  let value;
  try {
    value = JSON.parse(raw, (k, v) => (FORBIDDEN_KEYS.has(k) ? undefined : v));
  } catch { throw new HttpError(400, "invalid_json"); }
  let nodes = 0;
  (function walk(v, depth) {
    if (v === null || typeof v !== "object") return;
    if (depth > JSON_LIMITS.depth) throw new HttpError(400, "too_complex", `nested deeper than ${JSON_LIMITS.depth} levels`);
    for (const k of Object.keys(v)) {
      if (++nodes > JSON_LIMITS.nodes) throw new HttpError(400, "too_complex", `more than ${JSON_LIMITS.nodes} values`);
      if (k.length > JSON_LIMITS.keyLength) throw new HttpError(400, "too_complex", "key too long");
      walk(v[k], depth + 1);
    }
  })(value, 1);
  return value;
}

module.exports = { safeParse, JSON_LIMITS };
