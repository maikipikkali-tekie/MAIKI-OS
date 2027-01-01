// Every minute: first bills nightly stays for the nights they have completed (db/finance.js sweep, each night once),
// then checks out stays past their departure time through the normal room action (which locks the room and checks
// the stay, departure and unpaid invoices again first).
const db = require("../db/connection");
const { applyRoomAction } = require("../db/property");
const tenant = require("./tenant");

// Only discover candidates here. applyRoomAction locks the room and checks the
// stay, departure and invoice balance again before changing occupancy.
async function sweep() {
  await require("../db/finance").sweep();
  const due = await db.all(`SELECT s.id, s.property_id, s.departure_at, r.number
    FROM room_stays s JOIN rooms r ON r.id=s.room_id AND r.property_id=s.property_id
    WHERE s.status='in_house' AND r.status='occupied' AND s.departure_at <= ?
      AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.stay_id=s.id
        AND i.property_id=s.property_id AND i.status IN ('pending','failed') AND i.amount>0)
    ORDER BY s.departure_at, s.id`, [new Date().toISOString()]);
  for (const stay of due) {
    try {
      await tenant.narrow(stay.property_id, () => applyRoomAction({
        propertyId: stay.property_id, number: stay.number, action: "check_out",
        actor: { sub: "system", role: "system" },
        scheduledDeparture: stay.departure_at, body: { stayId: stay.id }
      }));
      require("./roomwifi").kick(stay.property_id); // the departed guest's Wi-Fi key comes off the controller now
    } catch (error) {
      // Concurrent extensions, payments and manual departures are reconciled next pass.
      if (error.status !== 409) console.error("[checkout]", stay.id, error);
    }
  }
}

function start(intervalMs) {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try { await sweep(); }
    catch (error) { console.error("[checkout]", error); }
    finally { running = false; }
  }
  void tick();
  return setInterval(tick, intervalMs);
}

module.exports = { start, sweep };
