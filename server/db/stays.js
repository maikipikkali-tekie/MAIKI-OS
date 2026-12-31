// A reservation becomes the stay at check-in. The room row only caches the next
// arrival and scheduled departure, so the existing board stays fast and anonymous.
const db = require("./connection");
const { id } = require("../lib/ids");
const { HttpError } = require("../lib/errors");
const V = require("../lib/validate");
const conflict = message => { throw new HttpError(409, "stay_conflict", message); };
const invalid = message => { throw new HttpError(400, "invalid_request", message); };
const planned = s => s.status === "confirmed" || s.status === "waiting";
const live = s => s.status === "in_house";
// Stays come back with the guest's name opened (it is stored sealed: lib/pii.js).
const pii = require("../lib/pii");
const active = async roomId => pii.openStay(await db.get("SELECT * FROM room_stays WHERE room_id = ? AND status = 'in_house'", [roomId]));
const lock = roomId => db.get("SELECT * FROM rooms WHERE id = ?" + (db.driver === "postgres" ? " FOR UPDATE" : ""), [roomId]);
const list = async roomId => (await db.all("SELECT * FROM room_stays WHERE room_id = ? AND status IN ('confirmed','waiting','in_house') ORDER BY arrival_at, id", [roomId])).map(pii.openStay);
function date(value) {
  if (typeof value !== "string" || !/T.*(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) invalid("Choose a valid date and time with a time zone");
  return new Date(value).toISOString();
}
function available(rows, from, until, except) {
  if (until && until <= from) invalid("Departure must be after arrival");
  for (const r of rows) {
    if (r.id === except) continue;
    const start = live(r) ? r.checked_in_at : r.arrival_at;
    if ((!until || !start || start < until) && (!r.departure_at || r.departure_at > from))
      conflict("Dates overlap another stay or reservation. Check the calendar and scheduled departure.");
  }
}
// Serialise bookings for the same person even when the units differ.
async function checkResident(room, rid, start, end, except, checkingIn=false) {
  if (typeof rid!=="string" || !rid) invalid("Select a resident");
  const resident=await db.get("SELECT id,name FROM residents WHERE property_id=? AND id=?"+(db.driver==="postgres"?" FOR UPDATE":""),[room.property_id,rid]);
  if (!resident) invalid("Resident unavailable at this property");
  const others=await db.all("SELECT * FROM room_stays WHERE property_id=? AND resident_id=? AND status IN ('confirmed','waiting','in_house')",[room.property_id,rid]);
  if (checkingIn && others.some(s=>live(s)&&s.id!==except)) conflict("This resident is already checked in");
  available(others,start,end,except);
  return resident;
}
async function insert(room, actor, body, status, start, end, now, termId=null) {
  const type = await db.get("SELECT max_guests, nightly_rate_kes FROM room_types WHERE id = ?", [room.room_type_id || null]);
  const guests = body.guests ?? 1;
  if (!Number.isInteger(guests) || guests < 1 || guests > (room.bed_label ? 1 : Number(type?.max_guests ?? 1))) invalid("Guest count exceeds room capacity or is invalid");
  const person=body.residentId!=null ? await checkResident(room,body.residentId,start,end,null,status==="in_house") : null;
  const name = person ? person.name : body.resident == null ? null : V.text(body.resident, { field: "resident", required: true, max: 100 });
  const ref = id("stay");
  await db.run("INSERT INTO room_stays (id,property_id,room_id,resident,guests,status,arrival_at,departure_at,checked_in_at,rate_kes,created_by,created_at,resident_id,term_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    [ref,room.property_id,room.id,pii.seal(name),guests,status,start,end,status === "in_house" ? now : null,type?.nightly_rate_kes ?? null,actor.sub,now,person?.id??null,termId]);
  return ref;
}
async function sync(roomId) {
  const rows = await list(roomId);
  await db.run("UPDATE rooms SET arrival_at = ?, checkout_at = ?, revision = revision + 1 WHERE id = ?",
    [rows.find(planned)?.arrival_at ?? null, rows.find(live)?.departure_at ?? null, roomId]);
}
async function revoke(roomId, now) {
  await db.run("UPDATE room_access_codes SET revoked_at = ? WHERE room_id = ? AND revoked_at IS NULL", [now,roomId]);
}
const actions = ["book","check_in","check_out","cancel_booking","wait","no_show","extend","transfer","link_resident","renew"];
// opts.pos: what Maiki POS says is owed on the room bill (lib/poslink.js balance), asked before check-out. Never from the request body.
async function change(room, actor, body, now, opts = {}) {
  const { action, stayId } = body;
  const rows = await list(room.id);
  const current = rows.find(live);
  const next = rows.find(planned);
  const selected = stayId ? rows.find(s => s.id === stayId) : (["extend","transfer","check_out"].includes(action) ? current : next);
  if (stayId && !selected) conflict("The stay changed. Refresh the room.");
  const term = body.termId ? await db.get("SELECT * FROM academic_terms WHERE property_id=? AND id=?",[room.property_id,body.termId]) : null;
  if (body.termId && (!term || !["book","renew"].includes(action) || term.ends_at<=now)) invalid("Select a current or future semester at this property");
  const end = term ? term.ends_at : body.departureAt == null ? null : date(body.departureAt);
  let ref = selected?.id;
  let destination, deferred;
  if (action==="link_resident") {
    if (!stayId || !selected || selected.resident_id) conflict("Choose an unlinked stay");
    const person=await checkResident(room,body.residentId,selected.checked_in_at||selected.arrival_at,selected.departure_at,ref,live(selected));
    await db.run("UPDATE room_stays SET resident_id=?,resident=? WHERE id=?",[person.id,pii.seal(person.name),ref]);
  } else if (action === "book") {
    if (term && !body.residentId) invalid("Select a resident for this semester");
    const start = term ? (term.starts_at>now ? term.starts_at : now) : date(body.arrivalAt);
    if (Date.parse(start) < Date.now() - 60000 || Date.parse(start) > Date.now() + 366 * 86400000) invalid("Choose an arrival within the next year");
    if (room.status === "occupied" && !current) conflict("Reconcile this room first");
    available(rows,start,end);
    ref = await insert(room,actor,body,"confirmed",start,end,now,term?.id);
  } else if (action === "check_in") {
    if (current) conflict("Already checked in");
    if (body.walkIn || !selected) {
      available(rows,now,end);
      ref = await insert(room,actor,body,"in_house",now,end,now);
    } else {
      if (!planned(selected)) conflict("Choose a confirmed reservation");
      const until = selected.departure_at || end;
      if (until && until <= now) conflict("The departure has passed. Review the reservation.");
      available(rows,now,until,selected.id);
      if (selected.resident_id) await checkResident(room,selected.resident_id,now,until,selected.id,true);
      await db.run("UPDATE room_stays SET status='in_house', checked_in_at=?, departure_at=? WHERE id=?", [now,until,ref]);
    }
  } else if (["wait","no_show","cancel_booking"].includes(action)) {
    if (!selected || !planned(selected)) conflict("No active reservation selected");
    if (action === "no_show" && (selected.arrival_at > now || selected.status === "waiting")) conflict("Only missed arrivals can be marked no-show");
    if (action === "wait" && selected.status === "waiting") conflict("Already in the arrival queue");
    await db.run("UPDATE room_stays SET status=?, waiting_at=? WHERE id=?", [action === "wait" ? "waiting" : action === "no_show" ? "no_show" : "cancelled",action === "wait" ? now : null,ref]);
  } else {
    if (!current || current !== selected) conflict("Select the current stay");
    if (action === "renew") {
      if (!term || !stayId || !current.resident_id || current.resident_id!==body.residentId) invalid("Choose a linked stay and semester");
      if (!current.departure_at || current.departure_at<=now || term.starts_at>current.departure_at || end<=current.departure_at)
        conflict("Renewals must continue an active stay without a gap and extend its departure. Book a separate stay for a later semester.");
      available(rows,now,end,ref);
      await checkResident(room,current.resident_id,now,end,ref,true);
      if(current.billing_mode==="semester") {
        if (!require("../lib/permissions").can(actor,"payments.invoice")) throw new HttpError(403,"forbidden","Renewing this stay requires invoicing permission");
        if (body.confirmFee!==Number(current.billing_amount)) conflict("Review the semester fee before renewing");
        await require("./finance").charge(current,"term/"+term.id,"Semester · "+term.name);
      }
      await db.run("UPDATE room_stays SET departure_at=?,term_id=? WHERE id=?",[end,term.id,ref]);
    } else if (action === "extend") {
      if (!end) invalid("Choose a departure time");
      available(rows,now,end,ref);
      if (current.resident_id) await checkResident(room,current.resident_id,now,end,ref,true);
      await db.run("UPDATE room_stays SET departure_at=? WHERE id=?", [end,ref]);
    } else if (action === "transfer") {
      destination = await lock("room_" + room.property_id + "_" + body.destination);
      if (!destination || destination.property_id !== room.property_id || destination.status !== "vacant") conflict("Choose a clean, vacant room here");
      const type = await db.get("SELECT max_guests FROM room_types WHERE id=?", [destination.room_type_id || null]);
      if (current.guests > (destination.bed_label ? 1 : type?.max_guests ?? 1)) conflict("Destination capacity is too small");
      available(await list(destination.id),now,current.departure_at);
      await revoke(room.id,now);
      await db.run("UPDATE room_stays SET room_id=? WHERE id=?", [destination.id,ref]);
      await db.run("UPDATE guest_requests SET room_id=? WHERE stay_id=? AND done_at IS NULL", [destination.id,ref]);
      await db.run("UPDATE rooms SET status='occupied', status_changed_at=? WHERE id=?", [now,destination.id]);
      await sync(destination.id);
    } else {
      if(current.billing_mode==="nightly" && require("./finance").nights(current).count)
        conflict("Nightly charges pending. Refresh after the next billing run.");
      const balance = await db.get("SELECT SUM(amount-received) AS due FROM invoices WHERE property_id=? AND stay_id=? AND status IN ('pending','failed')",[room.property_id,ref]);
      if (Number(balance.due)>0) {
        if (!["admin","manager"].includes(actor.role)) conflict("Outstanding invoices require a manager to approve departure");
        const reason = V.text(body.reason,{field:"reason",required:true,min:5,max:300});
        deferred = { amount:Number(balance.due), reason };
      }
      const pos = opts.pos;
      if (pos && (!pos.reachable || pos.owed > 0)) {
        const why = pos.reachable ? `KES ${Math.round(pos.owed).toLocaleString("en-KE")} is owed on the Maiki POS room bill. Take the payment at the till first.`
          : "Maiki POS did not answer, so the room bill could not be checked.";
        if (!["admin","manager"].includes(actor.role)) conflict(why + (pos.reachable ? "" : " Ask a manager to check the guest out."));
        if (!body.reason) conflict(why + " A manager can still check the guest out by giving a reason.");
        const reason = V.text(body.reason,{field:"reason",required:true,min:5,max:300});
        deferred = { ...(deferred || {}), posOwed: pos.owed, posReachable: pos.reachable, reason };
      }
      await db.run("UPDATE room_stays SET status='departed', checked_out_at=? WHERE id=?", [now,ref]);
    }
  }
  if(term && body.residentId && ["book","renew"].includes(action)){
    await db.run("DELETE FROM allocation_queue WHERE property_id=? AND resident_id=? AND term_id=?",[room.property_id,body.residentId,term.id]);
  }
  await sync(room.id);
  return { stayId: ref, deferred, destination: destination?.number, termId:term?.id,
    residentId:["book","link_resident","renew"].includes(action)?body.residentId:undefined,
    previousTerm:action==="renew"?current.term_id:undefined, previousDeparture:action==="renew"?current.departure_at:undefined };
}
module.exports = { actions, change, active, lock, sync, list, date, checkResident };
