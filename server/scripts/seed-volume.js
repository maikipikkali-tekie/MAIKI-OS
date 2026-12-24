// Fill a test or staging database with a realistic year of data, for query plans (scripts/explain.js) and load tests.
//
//   SQLITE_PATH=db/volume.db node scripts/seed-volume.js            (SQLite)
//   DB_DRIVER=postgres DATABASE_URL=... node scripts/seed-volume.js  (PostgreSQL staging)
//
// Options: --properties 5 --units 300 --months 12 --staff 12. Start the app once on the database first (MAIKI_SEED=demo), so the
// demo property exists: every new row is copied from one of its rows, which keeps each CHECK rule and default valid on
// both databases. New properties are named vol_1, vol_2… and the script stops if they already exist. It refuses to run
// with NODE_ENV=production: this is invented data.
//
// --staff N adds N load-test accounts to each volume property (scripts/loadtest.js signs in with them): u_load_<p>_<i>,
// three front desk to one housekeeping, all with the password in MAIKI_LOAD_PASSWORD (12+ characters, chosen by you).
// --staff-only adds just those accounts, to volume data that is already there.
const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? Number(process.argv[i + 1]) : def; };
const PROPS = arg("properties", 5), UNITS = arg("units", 300), MONTHS = arg("months", 12), STAFF = arg("staff", 0);
const STAFF_ONLY = process.argv.includes("--staff-only");
if (process.env.NODE_ENV === "production") { console.error("seed-volume: refused, NODE_ENV=production"); process.exit(1); }
if (!process.env.SQLITE_PATH && process.env.DB_DRIVER !== "postgres") { console.error("seed-volume: set SQLITE_PATH, or DB_DRIVER=postgres and DATABASE_URL"); process.exit(1); }

const db = require("../db/connection");
const TEMPLATE = "prop_kilimani";
const DAY = 86400000, NOW = Date.now(), START = NOW - MONTHS * 30 * DAY;
let n = 0; const id = (p) => `${p}_v${(++n).toString(36)}`;
// Random but repeatable, so two runs give the same data.
let seed = 42; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];

const ts = (ms) => new Date(ms).toISOString(); // the form the app itself writes (ISO text on SQLite)

async function template(table, where = `property_id = '${TEMPLATE}'`) {
  const row = await db.get(`SELECT * FROM ${table} WHERE ${where} LIMIT 1`);
  return row || {}; // none (the demo has no tickets, say): the rows below carry every required column themselves
}

const counts = {};
/** Insert rows built from a template row, in batches (one statement each, a few hundred rows). */
async function insert(table, tpl, rows) {
  if (!rows.length) return;
  const cols = [...new Set([...Object.keys(tpl), ...Object.keys(rows[0])])].filter((c) => !(c === "id" && typeof tpl.id === "number"));
  const per = Math.max(1, Math.floor(900 / cols.length));
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per), params = [];
    for (const r of chunk) for (const c of cols) params.push(c in r ? r[c] : tpl[c]);
    await db.run(`INSERT INTO ${table} (${cols.join(", ")}) VALUES ${chunk.map(() => `(${cols.map(() => "?").join(", ")})`).join(", ")}`, params);
  }
  counts[table] = (counts[table] || 0) + rows.length;
}

/** Load-test accounts on the volume properties only (never on a real property): see --staff above. */
const loadPassword = () => {
  const pw = process.env.MAIKI_LOAD_PASSWORD || "";
  if (pw.length < 12) throw new Error("--staff needs MAIKI_LOAD_PASSWORD (12+ characters) for the load-test accounts");
  return pw;
};
async function staff() {
  if (!STAFF) return;
  const pw = loadPassword();
  const hash = await require("../lib/secrets").hashPassword(pw);
  const tpl = (await db.get("SELECT * FROM users WHERE id = 'u_frontdesk'")) || {};
  const rows = [];
  for (let p = 1; p <= PROPS; p++) {
    if (!(await db.get("SELECT id FROM properties WHERE id = ?", [`vol_${p}`]))) throw new Error(`vol_${p} is missing: seed the volume data first`);
    for (let i = 1; i <= STAFF; i++) {
      const uid = `u_load_${p}_${i}`;
      if (await db.get("SELECT id FROM users WHERE id = ?", [uid])) continue;
      rows.push({ id: uid, role: i % 4 === 0 ? "housekeeping" : "frontdesk", name: `Load test ${p}-${i}`, property_id: `vol_${p}`, password_hash: hash,
        must_change_password: 0, failed_logins: 0, locked_until: null, disabled_at: null, temp_password_expires_at: null, token_version: 0, phone: null, created_by: "u_admin", created_at: ts(NOW) });
    }
  }
  await insert("users", tpl, rows);
  console.log(`  load-test accounts: ${rows.length} added (${STAFF} per volume property)`);
}

async function main() {
  if (STAFF) loadPassword(); // refuse before writing anything
  if (STAFF_ONLY) { await staff(); return; }
  const prop = await template("properties", `id = '${TEMPLATE}'`);
  if (!prop) throw new Error(`the demo property ${TEMPLATE} is missing: start the app once on this database with MAIKI_SEED=demo`);
  if (await db.get("SELECT id FROM properties WHERE id = 'vol_1'")) throw new Error("volume data is already there (vol_1 exists)");

  const t = {
    room: await template("rooms"), stay: await template("room_stays"), resident: await template("residents"),
    ticket: await template("tickets"), event: await template("ticket_events", `ticket_id IN (SELECT id FROM tickets WHERE property_id = '${TEMPLATE}')`),
    invoice: await template("invoices"), energy: await template("energy_readings"), activity: await template("room_activity"),
    request: await template("guest_requests"),
  };
  const ticketNo = Number((await db.get("SELECT COUNT(*) AS c FROM tickets")).c) + 100000;
  const started = Date.now();

  for (let p = 1; p <= PROPS; p++) {
    const pid = `vol_${p}`;
    await insert("properties", prop, [{ id: pid, name: `Volume Property ${p}`, created_at: ts(START) }]);
    // Each property has its own room types (copies of the demo's): a room may not point at another property's type.
    const demoTypes = await db.all(`SELECT * FROM room_types WHERE property_id = '${TEMPLATE}' ORDER BY id`);
    const types = demoTypes.map((x) => ({ ...x, id: `${pid}_${x.id}`, property_id: pid }));
    if (types.length) await insert("room_types", demoTypes[0], types);
    for (const [i, x] of demoTypes.entries()) {
      const codes = await db.all("SELECT code FROM room_type_amenities WHERE room_type_id = ?", [x.id]);
      if (codes.length) await insert("room_type_amenities", { room_type_id: null, code: null }, codes.map((c) => ({ room_type_id: types[i].id, code: c.code })));
    }
    const number = (i) => String(100 * (1 + Math.floor(i / 30)) + (i % 30) + 1);
    // the id the app looks a room up by: room_<property>_<number>
    const rooms = Array.from({ length: UNITS }, (_, i) => ({ id: `room_${pid}_${number(i)}`, property_id: pid, number: number(i),
      room_type_id: types.length ? types[i % types.length].id : null,
      floor: 1 + Math.floor(i / 30), status: pick(["vacant", "occupied", "occupied", "cleaning", "maintenance"]), shared_room: null, bed_label: null,
      cleaning_assignee: null, arrival_at: null, checkout_at: null, revision: 0, created_at: ts(START) }));
    await insert("rooms", t.room, rooms);

    const residents = rooms.map((r, i) => ({ id: id("res"), property_id: pid, reference: `${pid}-R${i + 1}`, name: `Resident ${p}-${i + 1}`,
      phone: `+2547${String(10000000 + p * 1000 + i).slice(-8)}`, email: `resident${p}_${i + 1}@example.test`, programme: "Long stay", revision: 0, created_at: ts(START) }));
    await insert("residents", t.resident, residents);

    // Stays back to back in each unit, 3–14 nights with gaps; the last one in a busy unit is still in house.
    const stays = [], invoices = [], activity = [];
    rooms.forEach((r, i) => {
      let at = START + rnd() * 5 * DAY;
      while (at < NOW) {
        const nights = 3 + Math.floor(rnd() * 12), out = at + nights * DAY, inHouse = out > NOW && r.status === "occupied";
        if (out > NOW && !inHouse) break;
        const sid = id("stay");
        stays.push({ id: sid, property_id: pid, room_id: r.id, resident: residents[i].name, resident_id: residents[i].id, guests: 1 + Math.floor(rnd() * 2),
          status: inHouse ? "in_house" : "departed", arrival_at: ts(at), departure_at: ts(out), checked_in_at: ts(at), checked_out_at: inHouse ? null : ts(out),
          waiting_at: null, term_id: null, billing_mode: null, billing_amount: null, billing_by: null, billed_through: null, rate_kes: 3500 + Math.floor(rnd() * 6) * 500, created_at: ts(at - DAY) });
        invoices.push({ id: id("inv"), property_id: pid, room_id: r.id, stay_id: sid, billing_key: null, category: "room_charge", amount: nights * 4000, currency: "KES", created_by: "u_admin", received: 0,
          status: inHouse ? "pending" : pick(["paid", "paid", "paid", "pending"]), created_at: ts(at), description: `${nights} nights` });
        for (const [action, status, when] of [["check_in", "occupied", at], ["check_out", "cleaning", out], ["mark_clean", "vacant", out + 3 * 3600000]])
          if (when < NOW) activity.push({ property_id: pid, room_id: r.id, revision: (r.revision = (r.revision || 0) + 1), status, action, actor: "u_housekeeping", rate_kes: null, at: ts(when), turnover_minutes: action === "mark_clean" ? 30 + Math.floor(rnd() * 90) : null });
        if (inHouse) break;
        at = out + rnd() * 4 * DAY;
      }
    });
    await insert("room_stays", t.stay, stays);
    await insert("invoices", t.invoice, invoices);
    await insert("room_activity", t.activity, activity);
    // each room's revision is its last history entry, so the next real change gets the next number
    await db.run("UPDATE rooms SET revision = COALESCE((SELECT MAX(a.revision) FROM room_activity a WHERE a.room_id = rooms.id), 0) WHERE property_id = ?", [pid]);

    // About three support tickets a day, most closed, each with a few events.
    const tickets = [], events = [];
    for (let at = START; at < NOW; at += DAY / 3 * (0.5 + rnd())) {
      const tid = id("tkt"), open = NOW - at < 3 * DAY, done = at + (1 + rnd() * 30) * 3600000;
      tickets.push({ id: tid, number: `MK-${ticketNo + tickets.length + (p - 1) * 10000}`, property_id: pid, room_id: pick(rooms).id, facility_id: null, guest_ref: null,
        category: pick(["network", "power", "tv_media", "access", "other"]), title: "Volume test ticket", description: "", requester_id: null, team_id: "team_l1", tier: 1, paused_at: null,
        response_breached: 0, resolve_breached: 0, resolve_warned: 0, resolution_code: open ? null : pick(["fixed", "fixed", "workaround", "no_fault_found"]), guest_comment: null, priority: pick(["P2", "P3", "P3", "P4"]),
        status: open ? pick(["new", "assigned", "in_progress"]) : "closed", channel: pick(["app", "phone", "monitoring"]), assignee_id: null,
        created_at: ts(at), updated_at: ts(open ? at : done), response_due: ts(at + 1800000), resolve_due: ts(at + 8 * 3600000),
        first_response_at: ts(at + 600000), resolved_at: open ? null : ts(done), closed_at: open ? null : ts(done), guest_rating: null, rated_at: null });
      for (const [k, type] of ["created", "assigned", "comment", "status_change"].entries())
        if (!open || k < 2) events.push({ id: id("ev"), ticket_id: tid, actor_id: "u_l1_agent", type, visibility: "public", body: "", meta: "{}", created_at: ts(at + k * 3600000) });
    }
    await insert("tickets", t.ticket, tickets);
    await insert("ticket_events", t.event, events);

    // Energy readings every 15 minutes, with a day curve for the sun.
    const energy = [];
    for (let at = Math.ceil(START / 900000) * 900000; at < NOW; at += 900000) {
      const hour = new Date(at + 3 * 3600000).getUTCHours(), sun = Math.max(0, Math.sin(((hour - 6) / 12) * Math.PI));
      energy.push({ property_id: pid, at: ts(at), solar_kw: +(sun * 40 * (0.6 + rnd() * 0.4)).toFixed(2), load_kw: +(15 + rnd() * 20).toFixed(2),
        battery_kw: 0, soc_pct: 60 + Math.round(rnd() * 30), grid_kw: 5, gen_kw: 0, grid_up: 1, curtailed_kw: 0, unserved_kw: 0, shed_kw: 0, inverter_temp_c: 38, battery_temp_c: 27 });
    }
    await insert("energy_readings", t.energy, energy);

    const requests = [];
    for (let at = START; at < NOW; at += DAY / 2 * (0.5 + rnd())) requests.push({ id: id("greq"), property_id: pid, room_id: pick(rooms).id, stay_id: null,
      kind: pick(["towels", "cleaning", "toiletries", "water"]), note: "", created_at: ts(at), done_at: NOW - at < DAY ? null : ts(at + 3600000), done_by: null });
    await insert("guest_requests", t.request, requests);
    console.log(`  ${pid}: ${UNITS} units, ${stays.length} stays, ${tickets.length} tickets, ${energy.length} energy readings`);
  }
  await staff();
  await db.exec("ANALYZE"); // fresh table statistics, so the query planner sees the new size
  console.log(`seed-volume done in ${Math.round((Date.now() - started) / 1000)} s`, JSON.stringify(counts));
}
main().then(() => process.exit(0), (e) => { console.error("seed-volume:", e.message); process.exit(1); });
