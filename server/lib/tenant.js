// Row-level security: which properties the current request may read and write.
//
// Every HTTP request runs inside its own store (server.js). Until the caller is signed in the scope is
// NONE (fail closed): property data cannot be read or written. requireAuth() then sets it:
//   "*"            super admin, Maiki service desk (central support teams)
//   [propertyId]   property staff, property admins, guests
//   [p1, p2…]      a Maiki technician: the properties of their active dispatches
// Code running outside any request (start-up, seeding, SLA sweeps, alert delivery) is the system and
// may touch everything. A request handler that must work before sign-in (a payment callback) runs the
// trusted part inside system() or narrow().
//
// Enforcement lives in the database layer (db/connection.js), not in each route:
//   SQLite   maiki_can() is a database function used by BEFORE INSERT/UPDATE/DELETE triggers on every
//            property table (migration 017), and reads drop rows of other properties.
//   Postgres the same maiki_can() rule as real row-level security policies, fed by set_config per query.
const { AsyncLocalStorage } = require("node:async_hooks");

const store = new AsyncLocalStorage();
const NONE = Object.freeze([]);

/** Run a request with no access until sign-in sets it. */
const run = (fn) => store.run({ scope: NONE, system: false }, fn);
/** The trusted part of a pre-sign-in handler, or a background job started inside a request. */
const system = (fn) => store.run({ scope: "*", system: true }, fn);
/** Narrow the current request to one property (a guest code check, a verified payment callback). */
const narrow = (propertyId, fn) => store.run({ scope: [propertyId], system: false }, fn);

/** Set the scope for the rest of this request (called by requireAuth). */
function set(scope) {
  const s = store.getStore();
  if (s && !s.system) s.scope = scope === "*" ? "*" : Object.freeze([...new Set(scope)]);
}
/** The scope now: "*" or a list of property IDs. Outside any request: "*". */
function scope() {
  const s = store.getStore();
  return s ? s.scope : "*";
}
/** May the current request touch rows of this property? NULL (central teams, shared rows) is always allowed. */
function can(propertyId) {
  if (propertyId === null || propertyId === undefined) return true;
  const sc = scope();
  return sc === "*" || sc.includes(String(propertyId));
}
/** For Postgres: the value given to set_config('maiki.scope', …). "" means none. */
function setting() {
  const sc = scope();
  return sc === "*" ? "*" : sc.join(",");
}

module.exports = { run, system, narrow, set, scope, can, setting, NONE };
