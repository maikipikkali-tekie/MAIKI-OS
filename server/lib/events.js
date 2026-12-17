// Live updates: an in-process bus. Writers publish small events (ids only, never data); listeners
// (the live-update stream, item 11) decide who may hear each one. Publishing never throws.
const listeners = new Set();

function publish(evt) {
  const e = { ...evt, at: Date.now() };
  for (const fn of listeners) { try { fn(e); } catch (err) { console.error("[events]", err.message); } }
}
function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }

module.exports = { publish, subscribe, _listeners: listeners };
