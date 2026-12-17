// Fixed-window rate limiter, in memory. One instance per edge node is fine
// for a single property; a multi-node cloud tier would back this with Redis.
const buckets = new Map();

function hit(key, limit, windowMs) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || now >= b.reset) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return { allowed: true, remaining: limit - 1, retryAfterSec: 0 };
  }
  b.count++;
  if (b.count > limit) return { allowed: false, remaining: 0, retryAfterSec: Math.ceil((b.reset - now) / 1000) };
  return { allowed: true, remaining: limit - b.count, retryAfterSec: 0 };
}

// Keep memory bounded.
setInterval(() => { const now = Date.now(); for (const [k, v] of buckets) if (now >= v.reset) buckets.delete(k); }, 60000).unref();

module.exports = { hit };
