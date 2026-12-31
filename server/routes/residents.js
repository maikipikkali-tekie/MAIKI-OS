// Residents on longer stays (students, tenants, staff housing): intake (one or many), changes, terms or semesters,
// room allocation and the waiting list. Names, phones and emails are sealed at rest (lib/pii.js) and opened here.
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
        throw new HttpError(409, "duplicate", "Reference or semester already exists. Refresh and review.");
      throw e;
    }
  };
}

function profile(row) {
  if (!row || typeof row !== "object") invalid("Expected a resident record");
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
  const terms = await db.all("SELECT * FROM academic_terms WHERE property_id=? ORDER BY starts_at DESC", [pid]);
  return { rows: all.slice(offset, offset + 50), terms, total: all.length };
});

const detail = endpoint(async (pid, auth, body, { residentId }) => {
  const resident = pii.openResident(await db.get("SELECT * FROM residents WHERE id=? AND property_id=?", [residentId, pid]));
  if (!resident) throw new HttpError(404, "not_found");
  delete resident.programme;
  const stays = await db.all(
    `SELECT s.id,s.status,s.arrival_at,s.checked_in_at,s.departure_at,s.checked_out_at,r.number,t.name AS term
    FROM room_stays s JOIN rooms r ON r.id=s.room_id LEFT JOIN academic_terms t ON t.id=s.term_id
    WHERE s.property_id=? AND s.resident_id=? ORDER BY s.created_at DESC`,
    [pid, residentId],
  );
  return { resident, stays };
});

const intake = endpoint(async (pid, auth, body) => {
  const rows = body.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > 250) invalid("Send 1 to 250 residents at a time");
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

const term = endpoint(async (pid, auth, body) => {
  const name = V.text(body.name, { field: "semester", max: 80, required: true, min: 1 });
  const start = require("../db/stays").date(body.startsAt);
  const end = require("../db/stays").date(body.endsAt);
  if (start >= end || Date.parse(end) <= Date.now()) invalid("Semester end must follow its start and be in the future");
  const termId = id("term");
  await db.run("INSERT INTO academic_terms(id,property_id,name,starts_at,ends_at) VALUES(?,?,?,?,?)", [termId, pid, name, start, end]);
  await repo.audit(auth.sub, "term.created", { propertyId: pid, termId, start, end });
  return { termId };
}, "property.setup");

const allocate = endpoint(async (pid, actor, body) => {
  if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length > 100) invalid("Select 1 to 100 allocations");
  const termId = V.text(body.termId, { field: "semester", required: true, min: 1, max: 100 });
  const rows = body.rows.map((row) => ({
    reference: V.text(row?.reference, { field: "reference", required: true, min: 1, max: 50 }).toUpperCase(),
    number: V.text(row?.number, { field: "room or bed", required: true, min: 1, max: 50 }),
  }));
  if (["reference", "number"].some((k) => new Set(rows.map((r) => r[k])).size !== rows.length))
    invalid("Each resident and room or bed must be unique");
  return require("../db/property").allocateBatch(pid, actor, termId, rows, body.commit === true);
});
const queue = endpoint(async (pid, actor, body) => {
  const now = new Date().toISOString();
  if (!body?.action) {
    return {
      rows: (
        await db.all(
          `SELECT q.*,r.name,r.reference,t.name AS semester FROM allocation_queue q
      JOIN residents r ON q.resident_id=r.id JOIN academic_terms t ON q.term_id=t.id
      WHERE q.property_id=? AND t.ends_at>? ORDER BY q.created_at,r.reference`,
          [pid, now],
        )
      ).map(pii.openResident),
    };
  }
  const action = V.oneOf(body.action, ["join", "withdraw"], { field: "action" });
  const resident = V.text(body.residentId, { required: true, field: "resident", max: 100 });
  const semester = V.text(body.termId, { required: true, field: "semester", max: 100 });
  const preference = V.text(body.preference, { max: 120, field: "preference" }) || "";
  await db.atomic(async () => {
    const args = [pid, resident, semester];
    if (action === "join") {
      const t = await db.get("SELECT * FROM academic_terms WHERE property_id=? AND id=? AND ends_at>?", [pid, semester, now]);
      if (!t) invalid("Choose an active or upcoming semester");
      await require("../db/stays").checkResident({ property_id: pid }, resident, t.starts_at > now ? t.starts_at : now, t.ends_at, null);
      const result = await db.run(
        "INSERT INTO allocation_queue(property_id,resident_id,term_id,preference,created_at) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING",
        [...args, preference, now],
      );
      if (!result.changes) throw new HttpError(409, "duplicate", "Already on this waiting list");
    } else {
      const result = await db.run("DELETE FROM allocation_queue WHERE property_id=? AND resident_id=? AND term_id=?", args);
      if (!result.changes) throw new HttpError(409, "changed", "Already removed");
    }
    await repo.audit(actor.sub, "allocation_queue." + action, { propertyId: pid, resident, semester });
  });
  require("../lib/events").publish({ type: "room", propertyId: pid, change: "allocation_queue" });
  return { ok: true };
});
// Programme / institution is no longer kept: blank any saved before (run at startup, a no-op after the first time).
// The column stays (it is NOT NULL in migration 036) and is always ''. Returns how many profiles were cleared.
async function eraseProgrammes() {
  const r = await db.run("UPDATE residents SET programme = '' WHERE programme <> ''");
  const n = Number(r.changes || 0);
  if (n) await repo.audit("system", "residents.programme_erased", { profiles: n });
  return n;
}

module.exports = { list, detail, intake, update, term, allocate, queue, eraseProgrammes };
