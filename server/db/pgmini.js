// Minimal PostgreSQL wire-protocol client (protocol v3) so the Postgres path
// can be exercised with ZERO npm dependencies. Supports trust, cleartext and
// md5 authentication, the extended query protocol (parameters are sent
// separately from the SQL, never interpolated), and one connection with a
// FIFO queue. It does NOT support TLS or SCRAM-SHA-256.
//
// Production should use the standard `pg` package (connection.js prefers it
// automatically). This client exists so the test-suite can run against a real
// PostgreSQL server in places where `npm install` is not possible.
const net = require("net");
const crypto = require("crypto");

const OID = { BOOL: 16, INT8: 20, INT2: 21, INT4: 23, FLOAT4: 700, FLOAT8: 701, NUMERIC: 1700, TS: 1114, TSTZ: 1184, JSON: 114, JSONB: 3802 };
function parseValue(oid, text) {
  switch (oid) {
    case OID.BOOL: return text === "t";
    case OID.INT2: case OID.INT4: case OID.INT8: case OID.FLOAT4: case OID.FLOAT8: case OID.NUMERIC: return Number(text);
    case OID.TSTZ: return new Date(text);
    case OID.TS: return new Date(text.replace(" ", "T") + "Z");
    case OID.JSON: case OID.JSONB: try { return JSON.parse(text); } catch { return text; }
    default: return text;
  }
}
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const i16 = (n) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const cstr = (s) => Buffer.concat([Buffer.from(s, "utf8"), Buffer.from([0])]);
const msg = (type, body) => Buffer.concat([Buffer.from(type), i32(body.length + 4), body]);

function parseUrl(url) {
  const u = new URL(url);
  return { host: u.hostname || "localhost", port: Number(u.port || 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: u.pathname.slice(1) };
}

class Client {
  constructor(url) { this.cfg = parseUrl(url); this.buf = Buffer.alloc(0); this.queue = Promise.resolve(); this.ready = this._connect(); }
  _connect() {
    return new Promise((resolve, reject) => {
      this.sock = net.connect(this.cfg.port, this.cfg.host);
      this.waiter = null; this.fail = reject; this.onReady = resolve;
      this.sock.on("data", (d) => { this.buf = Buffer.concat([this.buf, d]); this._pump(); });
      this.sock.on("error", (e) => { (this.fail || (() => {}))(e); });
      this.sock.on("connect", () => {
        const params = Buffer.concat([cstr("user"), cstr(this.cfg.user), cstr("database"), cstr(this.cfg.database), Buffer.from([0])]);
        this.sock.write(Buffer.concat([i32(params.length + 8), i32(196608), params]));
      });
      this.handler = (t, p) => this._startup(t, p);
    });
  }
  _startup(t, p) {
    if (t === "R") {
      const code = p.readInt32BE(0);
      if (code === 0) return;
      if (code === 3) return this.sock.write(msg("p", cstr(this.cfg.password)));
      if (code === 5) {
        const md5 = (x) => crypto.createHash("md5").update(x).digest("hex");
        const inner = md5(this.cfg.password + this.cfg.user);
        return this.sock.write(msg("p", cstr("md5" + md5(Buffer.concat([Buffer.from(inner), p.subarray(4, 8)])))));
      }
      this.fail(new Error("pgmini: unsupported authentication method (use trust/md5, or install `pg` for SCRAM)"));
    } else if (t === "E") this.fail(new Error("pgmini: " + this._err(p).message));
    else if (t === "Z") { this.handler = null; this.fail = null; this.onReady(); }
  }
  _err(p) {
    const f = {}; let i = 0;
    while (i < p.length && p[i] !== 0) { const k = String.fromCharCode(p[i]); const e = p.indexOf(0, i + 1); f[k] = p.toString("utf8", i + 1, e); i = e + 1; }
    return { message: f.M, code: f.C, detail: f.D, constraint: f.n };
  }
  _pump() {
    while (this.buf.length >= 5) {
      const len = this.buf.readInt32BE(1);
      if (this.buf.length < len + 1) return;
      const t = String.fromCharCode(this.buf[0]); const p = this.buf.subarray(5, len + 1);
      this.buf = this.buf.subarray(len + 1);
      if (this.handler) this.handler(t, p);
    }
  }
  _roundtrip(packets, onMsg) {
    return new Promise((resolve, reject) => {
      let error = null; const out = { rows: [], fields: [], rowCount: 0 };
      this.handler = (t, p) => {
        if (t === "T") { let o = 2; out.fields = []; for (let k = 0; k < p.readInt16BE(0); k++) { const e = p.indexOf(0, o); const name = p.toString("utf8", o, e); const oid = p.readInt32BE(e + 7); out.fields.push({ name, oid }); o = e + 19; } }
        else if (t === "D") { let o = 2; const row = {}; for (let k = 0; k < p.readInt16BE(0); k++) { const l = p.readInt32BE(o); o += 4; if (l === -1) row[out.fields[k].name] = null; else { row[out.fields[k].name] = parseValue(out.fields[k].oid, p.toString("utf8", o, o + l)); o += l; } } out.rows.push(row); }
        else if (t === "C") { const tag = p.toString("utf8", 0, p.length - 1).split(" "); out.rowCount = Number(tag[tag.length - 1]) || 0; }
        else if (t === "E") { const e = this._err(p); error = Object.assign(new Error(e.message), { code: e.code, detail: e.detail, constraint: e.constraint }); }
        else if (t === "Z") { this.handler = null; error ? reject(error) : resolve(out); }
      };
      this.sock.write(Buffer.concat(packets));
    });
  }
  // The socket only keeps the process alive while a query is in flight, so one-off scripts exit cleanly.
  _enqueue(fn) {
    this.pending = (this.pending || 0) + 1; this.sock && this.sock.ref();
    const r = this.queue.then(() => this.ready).then(fn);
    const done = () => { if (--this.pending === 0 && this.sock) this.sock.unref(); };
    this.queue = r.then(done, done); return r;
  }
  query(sql, params = []) {
    return this._enqueue(() => {
      const enc = (v) => v === null || v === undefined ? i32(-1) : (() => { const s = typeof v === "boolean" ? (v ? "t" : "f") : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v); const b = Buffer.from(s, "utf8"); return Buffer.concat([i32(b.length), b]); })();
      const bind = Buffer.concat([cstr(""), cstr(""), i16(0), i16(params.length), ...params.map(enc), i16(0)]);
      return this._roundtrip([msg("P", Buffer.concat([cstr(""), cstr(sql), i16(0)])), msg("B", bind), msg("D", Buffer.concat([Buffer.from("P"), cstr("")])), msg("E", Buffer.concat([cstr(""), i32(0)])), msg("S", Buffer.alloc(0))]);
    });
  }
  exec(sql) { return this._enqueue(() => this._roundtrip([msg("Q", cstr(sql))])); }
}
class Pool {
  constructor({ connectionString }) { this.c = new Client(connectionString); this.lock = Promise.resolve(); }
  query(sql, params) { return (params && params.length) ? this.c.query(sql, params) : this.c.exec(sql); } // no params = simple protocol like `pg` (multi-statement OK)
  /** One connection: a "client" holds it exclusively until release(), so transactions never interleave. */
  async connect() {
    let release; const held = new Promise((r) => (release = r));
    const before = this.lock; this.lock = before.then(() => held);
    await before;
    return { query: (sql, params) => this.query(sql, params), release };
  }
}
module.exports = { Pool, Client };
