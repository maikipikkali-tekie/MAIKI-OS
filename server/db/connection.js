// One driver-agnostic interface — db.all(), db.get(), db.run() — so
// repository.js is identical regardless of which database is behind it.
// This sandbox has no network access to install `pg` or run a real
// Postgres instance, so DB_DRIVER defaults to sqlite here. On the real
// server: `npm install pg`, set DB_DRIVER=postgres and DATABASE_URL,
// and nothing else in this codebase changes.

const DRIVER = process.env.DB_DRIVER || "sqlite";
const tenant = require("../lib/tenant");

// ---- row-level security helpers (both drivers)
// Tables that carry a property: a row read by a request whose scope does not include it is dropped.
// (Child tables such as room_devices or ticket_events have no property column; they are protected on
// write by triggers / policies that look up the parent, and on read by the parent check in each route.)
const PROPERTY_TABLES = new Set(["properties", "property_secrets", "invoices", "isp_links", "failover_events", "rooms",
  "residents", "academic_terms",
  "stay_entries", "finance_closes",
  "desk_requests",
  "cleaning_breaks",
  "allocation_queue", "stay_waitlist", "room_wifi_keys",
  "payment_reconciliations",
  "room_key_tasks",
  "room_activity",
  "maintenance_requests", "tickets", "room_types", "facilities", "support_teams", "dispatches", "inbox", "guest_requests", "maintenance_schedules",
  "room_stays", "energy_settings", "energy_assets", "energy_loads", "room_energy", "energy_samples", "energy_alarms", "energy_readings", "energy_days", "energy_events",
  "media_settings", "media_items", "tv_channels", "tv_channel_items", "tv_slots", "ad_campaigns", "tv_screens", "tv_messages", "ad_plays", "vision_settings", "cameras", "camera_events", "camera_views", "site_relays", "media_stores", "pos_links",
  "net_collectors", "net_devices", "net_ports", "net_vlans", "net_clients", "net_traffic", "net_health", "net_port_traffic",
  "integrations", "integration_runs", "integration_data", "channel_bookings", "api_keys", "webhooks", "webhook_deliveries"]);
// SQLite has no row-level security, so reads get the next best thing: a security view per query. In a scoped
// request every property table (and every child table, through its parent) is replaced by a filtered
// sub-select, e.g. "FROM rooms r" -> "FROM (SELECT * FROM rooms WHERE maiki_can(property_id)) AS r", so the
// rows of other properties never leave the database, whatever columns the query selects. Writes are guarded
// by the triggers of migration 017. Requests with scope "*" (super admin, service desk, system) are untouched.
const READ_FILTER = {
  room_activity: "maiki_can(property_id)",
  desk_requests: "maiki_can(property_id)",
  cleaning_breaks: "maiki_can(property_id)",
  allocation_queue: "maiki_can(property_id)", stay_waitlist: "maiki_can(property_id)", room_wifi_keys: "maiki_can(property_id)",
  payment_reconciliations: "maiki_can(property_id)",
  room_key_tasks: "maiki_can(property_id)",
  stay_entries: "maiki_can(property_id)", finance_closes: "maiki_can(property_id)",
  residents: "maiki_can(property_id)", academic_terms: "maiki_can(property_id)",
  net_collectors: "maiki_can(property_id)", net_devices: "maiki_can(property_id)", net_ports: "maiki_can(property_id)",
  integrations: "maiki_can(property_id)", integration_runs: "maiki_can(property_id)", integration_data: "maiki_can(property_id)", channel_bookings: "maiki_can(property_id)", api_keys: "maiki_can(property_id)", webhooks: "maiki_can(property_id)", webhook_deliveries: "maiki_can(property_id)",
  net_vlans: "maiki_can(property_id)", net_clients: "maiki_can(property_id)", net_traffic: "maiki_can(property_id)", net_health: "maiki_can(property_id)", net_port_traffic: "maiki_can(property_id)",
  properties: "maiki_can(id)", property_secrets: "maiki_can(property_id)", invoices: "maiki_can(property_id)",
  isp_links: "maiki_can(property_id)", failover_events: "maiki_can(property_id)", rooms: "maiki_can(property_id)",
  maintenance_requests: "maiki_can(property_id)", tickets: "maiki_can(property_id)", room_types: "maiki_can(property_id)",
  facilities: "maiki_can(property_id)", support_teams: "maiki_can(property_id)", dispatches: "maiki_can(property_id)", inbox: "maiki_can(property_id)", guest_requests: "maiki_can(property_id)", maintenance_schedules: "maiki_can(property_id)",
  energy_settings: "maiki_can(property_id)", energy_assets: "maiki_can(property_id)", energy_loads: "maiki_can(property_id)", room_energy: "maiki_can(property_id)",
  room_stays: "maiki_can(property_id)", energy_samples: "maiki_can(property_id)", energy_alarms: "maiki_can(property_id)", energy_readings: "maiki_can(property_id)", energy_days: "maiki_can(property_id)", energy_events: "maiki_can(property_id)",
  media_settings: "maiki_can(property_id)", media_items: "maiki_can(property_id)", tv_channels: "maiki_can(property_id)", tv_channel_items: "maiki_can(property_id)", tv_slots: "maiki_can(property_id)", ad_campaigns: "maiki_can(property_id)", tv_screens: "maiki_can(property_id)", tv_messages: "maiki_can(property_id)", ad_plays: "maiki_can(property_id)", vision_settings: "maiki_can(property_id)", cameras: "maiki_can(property_id)", camera_events: "maiki_can(property_id)", camera_views: "maiki_can(property_id)", site_relays: "maiki_can(property_id)", media_stores: "maiki_can(property_id)", pos_links: "maiki_can(property_id)",
  room_amenities: "maiki_can((SELECT property_id FROM rooms WHERE id = x.room_id))",
  room_devices: "maiki_can((SELECT property_id FROM rooms WHERE id = x.room_id))",
  room_access_codes: "maiki_can((SELECT property_id FROM rooms WHERE id = x.room_id))",
  room_type_amenities: "maiki_can((SELECT property_id FROM room_types WHERE id = x.room_type_id))",
  ticket_events: "maiki_can((SELECT property_id FROM tickets WHERE id = x.ticket_id))",
  attachments: "maiki_can((SELECT property_id FROM tickets WHERE id = x.ticket_id))",
  isp_readings: "maiki_can((SELECT property_id FROM isp_links WHERE id = x.isp_link_id))",
  payment_attempts: "maiki_can((SELECT property_id FROM invoices WHERE id = x.invoice_id))",
};
const NOT_ALIAS = new Set(["where", "join", "left", "right", "inner", "outer", "cross", "natural", "on", "using", "group", "order", "limit",
  "having", "union", "except", "intersect", "window", "set", "values", "returning", "indexed", "not", "full"]);
const TABLE_REF = new RegExp(`\\b(FROM|JOIN)\\s+(${Object.keys(READ_FILTER).join("|")})\\b(?:\\s+(?:AS\\s+)?([A-Za-z_][A-Za-z0-9_]*))?`, "gi");
function scopeSql(sql) {
  if (tenant.scope() === "*") return sql;
  return String(sql).replace(TABLE_REF, (all, kw, table, alias) => {
    const t = table.toLowerCase();
    const keepAlias = alias && !NOT_ALIAS.has(alias.toLowerCase());
    const name = keepAlias ? alias : t;
    const view = `${kw} (SELECT * FROM ${t} x WHERE ${READ_FILTER[t]}) AS ${name}`;
    return keepAlias ? view : view + (alias ? " " + alias : "");
  });
}
/** The table a SELECT reads from (top level, ignoring sub-queries). */
function mainTable(sql) {
  let s = String(sql);
  for (let i = 0; i < 8 && /\([^()]*\)/.test(s); i++) s = s.replace(/\([^()]*\)/g, "()");
  const m = /\bFROM\s+([a-z_]+)/i.exec(s);
  return m ? m[1].toLowerCase() : null;
}
let blockedSince = 0;
function readGuard(sql, rows) {
  const sc = tenant.scope();
  if (sc === "*" || !rows.length) return rows;
  const table = mainTable(sql);
  if (!table || !PROPERTY_TABLES.has(table)) return rows;
  const col = table === "properties" ? "id" : "property_id";
  const kept = rows.filter((r) => !(col in r) || tenant.can(r[col]));
  if (kept.length !== rows.length) {
    const dropped = rows.length - kept.length;
    console.warn(`[rls] dropped ${dropped} ${table} row(s) outside scope ${JSON.stringify(sc)}`);
    // A route asked for another property's rows: raise it (at most once a second; never fails the request).
    if (Date.now() - blockedSince > 1000) {
      blockedSince = Date.now();
      const ctx = require("../lib/reqctx").current();
      tenant.system(() => require("../lib/threats").raise("cross_property", { ip: ctx && ctx.ip, detail: { table, dropped } }).catch(() => {}));
    }
  }
  return kept;
}
/** A write refused by row-level security becomes a plain 404: the other property's row "does not exist". */
function rlsError(e) {
  if (e && /rls_denied|row-level security/i.test(String(e.message))) {
    const { HttpError } = require("../lib/errors");
    console.warn(`[rls] write refused outside scope ${JSON.stringify(tenant.scope())}`);
    return new HttpError(404, "not_found");
  }
  return e;
}

let impl;
const transaction = new (require("node:async_hooks").AsyncLocalStorage)();

if (DRIVER === "sqlite") {
  const { DatabaseSync } = require("node:sqlite");
  const fs = require("fs");
  const path = require("path");

  const DB_PATH = process.env.SQLITE_PATH || path.join(__dirname, "maiki.db");
  const isNew = !fs.existsSync(DB_PATH);
  const raw = new DatabaseSync(DB_PATH);
  // Write-ahead log on every file database. The driver is synchronous, so each commit blocks the server:
  // the default rollback journal costs about 9 ms a write on Windows, WAL with FULL sync about 2.5 ms,
  // and a commit still survives a power cut. Backups use VACUUM INTO, which reads a consistent snapshot.
  if (DB_PATH !== ":memory:") raw.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
  // Disposable fixture files only: they may lose their last commits on a power cut. Keep process-restart tests file-backed.
  if(process.env.MAIKI_TEST_FIXTURE==="1" && process.env.NODE_ENV!=="production" &&
     path.dirname(path.dirname(DB_PATH))===require("node:os").tmpdir() &&
     /^maiki-test-[a-z0-9]+$/i.test(path.basename(path.dirname(DB_PATH))) && path.basename(DB_PATH)==="fixture.db"){
    raw.exec("PRAGMA synchronous=NORMAL;");
  }
  raw.exec("PRAGMA foreign_keys = ON;");
  // Another process (a backup, a test tool, a second server) can hold the file for a moment: wait for it rather than fail.
  raw.exec(`PRAGMA busy_timeout = ${Number(process.env.MAIKI_SQLITE_BUSY_MS || 3000)};`);
  // Row-level security (lib/tenant.js): the triggers of migration 017 call this on every write to a
  // property table. Synchronous, so it always sees the store of the request that is running the query.
  raw.function("maiki_can", { deterministic: false, directOnly: false }, (p) => (tenant.can(p) ? 1 : 0));

  if (isNew) {
    const schema = fs.readFileSync(path.join(__dirname, "schema.sqlite.sql"), "utf8");
    raw.exec(schema);
    console.log(`[db] new SQLite database created at ${DB_PATH}, schema applied`);
  } else {
    console.log(`[db] reusing existing SQLite database at ${DB_PATH}`);
  }

  impl = {
    driver: "sqlite",
    async all(sql, params = []) {
      return readGuard(sql, raw.prepare(scopeSql(sql)).all(...params));
    },
    async get(sql, params = []) {
      const row = raw.prepare(scopeSql(sql)).get(...params);
      return row === undefined ? row : readGuard(sql, [row])[0];
    },
    async run(sql, params = []) {
      try {
        const info = raw.prepare(sql).run(...params);
        return { changes: info.changes };
      } catch (e) { throw rlsError(e); }
    },
    async exec(sql) {
      raw.exec(sql);
    },
    raw,
  };
  // One SQLite handle: keep unrelated requests outside an open transaction.
  let tail = Promise.resolve();
  let pending = 0;
  for (const method of ["run","all","get","exec"]) {
    const query = impl[method];
    impl[method] = async (...args) => {
      while (pending && !transaction.getStore()?.active) await tail;
      return query(...args);
    };
  }
  impl.atomic = async fn => {
    if (transaction.getStore()?.active) return fn();
    const prev = tail;
    let release;
    tail = new Promise(resolve => { release = resolve; });
    pending++;
    await prev;
    const ctx = { active: true };
    let began = false;
    try {
      raw.exec("BEGIN IMMEDIATE");
      began = true;
      const result = await transaction.run(ctx, fn);
      raw.exec("COMMIT");
      return result;
    } catch (e) {
      if (began) { try { raw.exec("ROLLBACK"); } catch { /* SQLite already rolled back */ } }
      throw rlsError(e);
    } finally { ctx.active = false; pending--; release(); }
  };
} else if (DRIVER === "postgres") {
  // Real production path. Requires `npm install pg` on the target server —
  // deliberately not vendored into this prototype, since this sandbox
  // can't reach npm's registry to install it or run Postgres itself.
  // Prefer the standard `pg` package. If it is not installed, fall back to
  // the bundled minimal client ONLY when MAIKI_PG_MINI=1 (test use; no TLS,
  // no SCRAM). Production: `npm install pg`.
  let Pool;
  try {
    ({ Pool } = require("pg"));
    const { types } = require("pg");
    types.setTypeParser(1700, (v) => Number(v)); // NUMERIC -> number, same as SQLite
    types.setTypeParser(20, (v) => Number(v));   // BIGINT  -> number (COUNT etc.)
    // Dates as text, as SQLite gives them: pages do text work on them (cutting out the day, adding the time zone).
    const iso = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? v : d.toISOString(); };
    types.setTypeParser(1184, iso);                                         // TIMESTAMPTZ -> "2026-12-17T14:41:24.816Z"
    types.setTypeParser(1114, (v) => iso(String(v).replace(" ", "T") + "Z")); // TIMESTAMP (no zone) is UTC here
    types.setTypeParser(1082, (v) => v);                                    // DATE -> "2026-12-17"
  } catch {
    if (process.env.MAIKI_PG_MINI === "1") ({ Pool } = require("./pgmini"));
    else throw new Error("DB_DRIVER=postgres requires the 'pg' package. Run `npm install pg` on the server this is deployed to.");
  }
  // Limits, so one slow query or a stuck transaction can't hold the database (0 turns a limit off; a bad value keeps the default).
  const ms = (name, def) => { const n = Number(process.env[name]); return Number.isInteger(n) && n >= 0 ? n : def; };
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: ms("PG_POOL_MAX", 10) || 10,                                        // connections open at once
    connectionTimeoutMillis: ms("PG_CONNECT_TIMEOUT_MS", 10000),             // give up waiting for a connection
    idleTimeoutMillis: ms("PG_IDLE_TIMEOUT_MS", 30000),                      // close a connection left unused
  });
  // Set on each new connection (sent first, so it runs before any query on it): the database stops a query running
  // longer than this, and ends a transaction left open and idle.
  const limits = `SET statement_timeout = ${ms("PG_STATEMENT_TIMEOUT_MS", 30000)}; SET idle_in_transaction_session_timeout = ${ms("PG_IDLE_IN_TX_TIMEOUT_MS", 60000)}`;
  // The database dropped a connection (a restart, say). The pool replaces it and a query in progress fails by itself;
  // without these handlers Node would stop the whole app. One is needed for idle connections, one for those in use.
  if (pool.on) {
    pool.on("error", (e) => console.warn(`[db] connection lost: ${e.message}`));
    pool.on("connect", (client) => { client.on("error", () => {}); client.query(limits).catch((e) => console.warn(`[db] could not set limits: ${e.message}`)); });
  }

  // Postgres uses $1, $2... placeholders; sqlite uses ?. Repository code
  // below always writes '?' — this driver rewrites them at call time so
  // the same query string works against either backend.
  function toPgPlaceholders(sql) {
    let i = 0;
    return sql.replace(/\?/g, () => `$${++i}`);
  }

  // Row-level security: every query runs in a short transaction that first tells Postgres the caller's
  // scope (set_config(..., true) lasts only for that transaction), so the policies of migration 017 apply.
  async function scoped(sql, params) {
    const ctx = transaction.getStore();
    if (ctx?.active) return ctx.client.query(toPgPlaceholders(sql), params);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('maiki.scope', $1, true)", [tenant.setting()]);
      const result = await client.query(toPgPlaceholders(sql), params);
      await client.query("COMMIT");
      return result;
    } catch (e) {
      try { await client.query("ROLLBACK"); } catch { /* connection already broken */ }
      throw rlsError(e);
    } finally { client.release(); }
  }

  impl = {
    driver: "postgres",
    async atomic(fn) {
      if (transaction.getStore()?.active) return fn();
      const client = await pool.connect();
      const ctx = { active: true, client };
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('maiki.scope', $1, true)", [tenant.setting()]);
        const value = await transaction.run(ctx, fn);
        await client.query("COMMIT");
        return value;
      } catch(e) {
        try { await client.query("ROLLBACK"); } catch {}
        throw rlsError(e);
      } finally { ctx.active = false; client.release(); }
    },
    async all(sql, params = []) {
      const { rows } = await scoped(sql, params);
      return readGuard(sql, rows);
    },
    async get(sql, params = []) {
      const { rows } = await scoped(sql, params);
      return rows[0] === undefined ? undefined : readGuard(sql, [rows[0]])[0];
    },
    async run(sql, params = []) {
      const result = await scoped(sql, params);
      return { changes: result.rowCount };
    },
    async exec(sql) {
      // Multi-statement scripts (migrations) run as one implicit transaction: give it the caller's scope first.
      const scope = tenant.setting().replace(/'/g, "''");
      await pool.query(`SELECT set_config('maiki.scope', '${scope}', true);\n${sql}`);
    },
  };
} else {
  throw new Error(`Unknown DB_DRIVER: ${DRIVER}`);
}

// Risk-based re-check (lib/threats.js requireRecheck, lib/auth.js): a request from a session that must confirm it's
// you may read, and permission answers (403/404) come first as usual, but its first change to the data is refused
// with 428 here, so nothing is changed until the person proves it again. The audit trail and the threat detectors
// still write (a denied action stays on record, an attacker can still be blocked).
const RECHECK_FREE = /^\s*(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?(?:audit_log|security_alerts|blocked_ips)\b/i;
const WRITES = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i;
function recheckGuard(sql) {
  const ctx = require("../lib/reqctx").current();
  if (!ctx || !ctx.recheck || !WRITES.test(sql) || RECHECK_FREE.test(sql)) return;
  const { HttpError } = require("../lib/errors");
  throw new HttpError(428, "step_up_required", "we noticed an unusual sign-in on your account: confirm it's you to make changes");
}
for (const k of ["run", "get", "all"]) {
  const inner = impl[k].bind(impl);
  impl[k] = (sql, params) => { recheckGuard(sql); return inner(sql, params); };
}

module.exports = impl;
module.exports._scopeSql = typeof scopeSql === "function" ? scopeSql : null;
