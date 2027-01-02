// Guests on the property's books (long-stay guests, tenants, staff housing): intake (one or many), changes, room
// allocation (one guest or a whole group, for chosen dates) and the waiting list by dates. Shown as "Guests" in Rooms;
// the stored table is still called residents. Names, phones and emails are sealed at rest (lib/pii.js) and opened here.
//   who       front office (rooms.front_office), the property in reach; every change is audited.
const db = require("../db/connection");
const repo = require("../db/repository");
const { requireAuth } = require("../lib/auth");
const { requirePerm } = require("../lib/permissions");
const scope = require("../lib/scope");
const { id } = require("../lib/ids");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");
const pii = require("../lib/pii");

const invalid = (msg) => {
  throw new HttpError(400, "invalid_request", msg);
};
function endpoint(fn, permission = "rooms.front_office") {
  return async (req, res, params, body) => {
    const auth = requireAuth(req, res);
    if (!auth || !requirePerm(auth, res, permission)) return;
    const pid = params.propertyId;
    if (!scope.canReach(auth, pid)) throw new HttpError(403, "forbidden");
    try {
      const result = await fn(pid, auth, body, params, new URL(req.url, "http://localhost").searchParams);
      res.end(JSON.stringify(result));
    } catch (e) {
      if (e.code === "23505" || /UNIQUE constraint failed/.test(e.message))
        throw new HttpError(409, "duplicate", "Reference already exists. Refresh and review.");
      throw e;
    }
  };
}

function profile(row) {
  if (!row || typeof row !== "object") invalid("Expected a guest record");
  const value = (field, max, required = false) => V.text(row[field], { field, max, required, min: 1 });
  const reference = value("reference", 50, true).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_./-]*$/.test(reference)) invalid("Use letters, digits, dot, slash, underscore or dash in the reference");
  const email = value("email", 160);
  const phone = value("phone", 32);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid("Check email address");
  if (phone && !/^\+?[0-9 ()-]+$/.test(phone)) invalid("Check phone number");
  // No programme or institution: Maiki keeps only what a stay needs (a "programme" sent by an old list is ignored).
  return { reference, name: value("name", 100, true), phone, email };
}

const list = endpoint(async (pid, auth, body, params, q) => {
  const search = V.text(q.get("q"), { field: "search", max: 100 });
  const offset = Number(q.get("offset") || 0);
  if (!Number.isSafeInteger(offset) || offset < 0) invalid("Invalid offset");
  // Names are sealed (lib/pii.js), so search and sort happen here after opening them.
  const needle = (search || "").toLowerCase();
  const all = (await db.all("SELECT id,name,reference FROM residents WHERE property_id=?", [pid]))
    .map(pii.openResident)
    .filter((r) => pii.has(r.name, needle) || pii.has(r.reference, needle))
    .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")) || a.reference.localeCompare(b.reference));
  return { rows: all.slice(offset, offset + 50), total: all.length };
});

const detail = endpoint(async (pid, auth, body, { residentId }) => {
  const resident = pii.openResident(await db.get("SELECT * FROM residents WHERE id=? AND property_id=?", [residentId, pid]));
  if (!resident) throw new HttpError(404, "not_found");
  delete resident.programme;
  const stays = await db.all(
    `SELECT s.id,s.status,s.arrival_at,s.checked_in_at,s.departure_at,s.checked_out_at,r.number
    FROM room_stays s JOIN rooms r ON r.id=s.room_id
    WHERE s.property_id=? AND s.resident_id=? ORDER BY s.created_at DESC`,
    [pid, residentId],
  );
  return { resident, stays };
});

const intake = endpoint(async (pid, auth, body) => {
  const rows = body.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > 250) invalid("Send 1 to 250 guests at a time");
  const seen = new Set();
  const review = rows.map((row, i) => {
    try {
      const p = profile(row);
      if (seen.has(p.reference)) invalid("Repeated reference in this file");
      seen.add(p.reference);
      return { row: i + 1, ...p };
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return { row: i + 1, error: e.message };
    }
  });
  if (seen.size) {
    const matches = await db.all(
      "SELECT reference FROM residents WHERE property_id=? AND reference IN (" + [...seen].map(() => "?").join(",") + ")",
      [pid, ...seen],
    );
    const used = new Set(matches.map((r) => r.reference));
    for (const p of review) if (used.has(p.reference)) p.error = "Already registered";
  }
  if (body.commit !== true) return { review };
  if (review.some((p) => p.error)) throw new HttpError(409, "invalid_batch", "No profiles saved. Review duplicates and invalid rows.");
  const ids = await db.atomic(async () => {
    const added = [];
    for (const p of review) {
      const rid = id("resident");
      await db.run("INSERT INTO residents(id,property_id,reference,name,phone,email,programme,created_at) VALUES(?,?,?,?,?,?,?,?)", [
        rid,
        pid,
        p.reference,
        pii.seal(p.name),
        pii.seal(p.phone),
        pii.seal(p.email),
        "",
        new Date().toISOString(),
      ]);
      added.push(rid);
    }
    return added;
  });
  await repo.audit(auth.sub, "residents.created", { propertyId: pid, ids });
  return { ids };
});

const update = endpoint(async (pid, auth, body, { residentId }) => {
  const p = profile(body);
  if (!Number.isInteger(body.revision)) invalid("Missing revision");
  const result = await db.run(
    "UPDATE residents SET name=?,phone=?,email=?,programme='',revision=revision+1 WHERE property_id=? AND id=? AND reference=? AND revision=?",
    [pii.seal(p.name), pii.seal(p.phone), pii.seal(p.email), pid, residentId, p.reference, body.revision],
  );
  if (!result.changes) throw new HttpError(409, "changed", "Profile changed. Reopen it to review.");
  await repo.audit(auth.sub, "resident.updated", { propertyId: pid, residentId });
  return { ok: true };
});

// Dates for a booking or a waiting-list entry: an arrival within the next year, and a departure after it (or none yet).
function datesOf(body) {
  const stays = require("../db/stays");
  const arrivalAt = stays.date(body.arrivalAt);
  const departureAt = body.departureAt == null || body.departureAt === "" ? null : stays.date(body.departureAt);
  if (Date.parse(arrivalAt) < Date.now() - 60000 || Date.parse(arrivalAt) > Date.now() + 366 * 86400000) invalid("Choose an arrival within the next year");
  if (departureAt && departureAt <= arrivalAt) invalid("Departure must be after arrival");
  return { arrivalAt, departureAt };
}

// POST .../residents/allocate   { arrivalAt, departureAt?, rows: [{ reference, number }], commit }   group booking
const allocate = endpoint(async (pid, actor, body) => {
  if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length > 100) invalid("Select 1 to 100 allocations");
  const dates = datesOf(body);
  const rows = body.rows.map((row) => ({
    reference: V.text(row?.reference, { field: "reference", required: true, min: 1, max: 50 }).toUpperCase(),
    number: V.text(row?.number, { field: "room or bed", required: true, min: 1, max: 50 }),
  }));
  if (["reference", "number"].some((k) => new Set(rows.map((r) => r[k])).size !== rows.length))
    invalid("Each guest and room or bed must be unique");
  return require("../db/property").allocateBatch(pid, actor, dates, rows, body.commit === true);
});

// GET  .../residents/waitlist                     who is waiting, oldest first (entries whose dates have not passed)
// POST .../residents/waitlist { action: "join", residentId, arrivalAt, departureAt?, preference? }
//                             { action: "withdraw", id }
const queue = endpoint(async (pid, actor, body) => {
  const now = new Date().toISOString();
  if (!body?.action) {
    return {
      rows: (
        await db.all(
          `SELECT w.id,w.resident_id,w.arrival_at,w.departure_at,w.preference,w.created_at,r.name,r.reference FROM stay_waitlist w
      JOIN residents r ON w.resident_id=r.id
      WHERE w.property_id=? AND (w.departure_at IS NULL OR w.departure_at>?) ORDER BY w.created_at,r.reference`,
          [pid, now],
        )
      ).map(pii.openResident),
    };
  }
  const action = V.oneOf(body.action, ["join", "withdraw"], { field: "action" });
  let details;
  await db.atomic(async () => {
    if (action === "join") {
      const resident = V.text(body.residentId, { required: true, field: "guest", max: 100 });
      const preference = V.text(body.preference, { max: 120, field: "preference" }) || "";
      const { arrivalAt, departureAt } = datesOf(body);
      // the guest has no stay on these dates already (and exists here)
      await require("../db/stays").checkResident({ property_id: pid }, resident, arrivalAt, departureAt, null);
      const same = await db.get(
        "SELECT id FROM stay_waitlist WHERE property_id=? AND resident_id=? AND arrival_at<? AND (departure_at IS NULL OR departure_at>?)",
        [pid, resident, departureAt || "9999-12-31T00:00:00.000Z", arrivalAt],
      );
      if (same) throw new HttpError(409, "duplicate", "Already on the waiting list for these dates");
      const entryId = id("wait");
      await db.run(
        "INSERT INTO stay_waitlist(id,property_id,resident_id,arrival_at,departure_at,preference,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)",
        [entryId, pid, resident, arrivalAt, departureAt, preference, now, actor.sub],
      );
      details = { entryId, resident, arrivalAt, departureAt };
    } else {
      const entryId = V.text(body.id, { required: true, field: "entry", max: 100 });
      const row = await db.get("SELECT resident_id FROM stay_waitlist WHERE property_id=? AND id=?", [pid, entryId]);
      if (!row) throw new HttpError(409, "changed", "Already removed");
      await db.run("DELETE FROM stay_waitlist WHERE property_id=? AND id=?", [pid, entryId]);
      details = { entryId, resident: row.resident_id };
    }
    await repo.audit(actor.sub, "waitlist." + action, { propertyId: pid, ...details });
  });
  require("../lib/events").publish({ type: "room", propertyId: pid, change: "waitlist" });
  return { ok: true, ...(details.entryId && action === "join" ? { id: details.entryId } : {}) };
});
// Programme / institution is no longer kept: blank any saved before (run at startup, a no-op after the first time).
// The column stays (it is NOT NULL in migration 036) and is always ''. Returns how many profiles were cleared.
async function eraseProgrammes() {
  const r = await db.run("UPDATE residents SET programme = '' WHERE programme <> ''");
  const n = Number(r.changes || 0);
  if (n) await repo.audit("system", "residents.programme_erased", { profiles: n });
  return n;
}

module.exports = { list, detail, intake, update, allocate, queue, eraseProgrammes };
