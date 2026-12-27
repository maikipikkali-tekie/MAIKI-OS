// Personal details of guests and residents (names, phone numbers, email addresses) are stored sealed with the
// master key (lib/secrets.js, AES-256-GCM), so a copied database or backup does not give them away.
//
//   residents.name / .phone / .email   the resident register
//   room_stays.resident                the name on each stay (a walk-in guest, or a copy of the resident's name)
//
// Values written before sealing are still read as they are, and sealStored() seals them at startup. Search and
// sorting by name happen here in the app after opening, not in SQL (a property has hundreds of residents, not millions).
// Empty values stay empty: there is nothing to hide, and "no phone given" keeps working in plain SQL.
const SEALED = /^v1\.[A-Za-z0-9+/=]{16}\.[A-Za-z0-9+/=]{24}\.[A-Za-z0-9+/=]*$/;
const isSealed = (v) => typeof v === "string" && SEALED.test(v);
const seal = (v) => (v == null || v === "" || isSealed(v) ? v : require("./secrets").seal(String(v)));
/** The plain value, or null when it was sealed with another key (it cannot be read: shown as unknown). */
function open(v) {
  if (!isSealed(v)) return v;
  try { return require("./secrets").open(v); } catch { return null; }
}
const RESIDENT = ["name", "phone", "email"];
/** Opens a residents row (or any row with name/phone/email from residents) in place and returns it. */
function openResident(r) { if (r) for (const k of RESIDENT) if (k in r) r[k] = open(r[k]); return r; }
/** Opens a room_stays row (its resident name) in place and returns it. */
function openStay(s) { if (s && "resident" in s) s.resident = open(s.resident); return s; }
const has = (text, q) => !q || (text != null && String(text).toLowerCase().includes(q));

/** Seals every plain value still in the database. Returns how many values it sealed. */
async function sealStored(db) {
  let n = 0;
  for (const r of await db.all("SELECT id, name, phone, email FROM residents")) {
    const next = RESIDENT.map((k) => seal(r[k]));
    if (RESIDENT.every((k, i) => next[i] === r[k])) continue;
    const res = await db.run("UPDATE residents SET name = ?, phone = ?, email = ? WHERE id = ? AND name = ? AND phone = ? AND email = ?",
      [...next, r.id, r.name, r.phone, r.email]);
    n += res.changes ? RESIDENT.filter((k, i) => next[i] !== r[k]).length : 0;
  }
  for (const s of await db.all("SELECT id, resident FROM room_stays WHERE resident IS NOT NULL AND resident <> ''")) {
    if (isSealed(s.resident)) continue;
    n += (await db.run("UPDATE room_stays SET resident = ? WHERE id = ? AND resident = ?", [seal(s.resident), s.id, s.resident])).changes || 0;
  }
  return n;
}

module.exports = { isSealed, seal, open, openResident, openStay, has, sealStored };
