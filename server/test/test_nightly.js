// Catch up missed nights and race two scheduler passes on isolated data.
process.env.DB_DRIVER="sqlite";
process.env.SQLITE_PATH=":memory:";
process.env.MAIKI_ROOM_SITES="{}";
const assert=require("node:assert/strict");
const db=require("../db/connection");
const finance=require("../db/finance");
const checkout=require("../lib/autoCheckout");
const pid="prop_kilimani";
const room="room_prop_kilimani_109";
const list=()=>db.all("SELECT * FROM invoices WHERE stay_id='night_test' ORDER BY billing_key");
async function run(){
  await require("../db/migrate").run();
  await require("../db/repository").seedIfEmpty();
  await db.run("INSERT INTO rooms(id,property_id,number,floor,status) VALUES (?,?,?,1,'occupied')",[room,pid,"109"]);
  const today=finance.day(Date.now());
  const first=finance.next(today,-5);
  const departure=finance.next(today,-1)+"T07:00:00.000Z";
  await db.run(`INSERT INTO room_stays(id,property_id,room_id,status,checked_in_at,departure_at,created_at,billing_mode,billing_by,billing_amount)
    VALUES ('night_test',?,?,'in_house',?,?,?,'nightly','u_manager',2200)`,[pid,room,first+"T12:00:00.000Z",departure,first+"T12:00:00.000Z"]);
  const stay=await db.get("SELECT * FROM room_stays WHERE id='night_test'");
  await db.atomic(()=>finance.bill(stay,Date.parse(stay.checked_in_at)));
  assert.equal((await list()).length,1);
  await Promise.all([checkout.sweep(),checkout.sweep()]);
  await checkout.sweep();
  const invoices=await list();
  assert.deepEqual(invoices.map(i=>i.billing_key),[0,1,2,3].map(n=>"night/"+finance.next(first,n)));
  assert.equal(invoices.reduce((s,i)=>s+Number(i.amount),0),8800);
  assert.equal((await db.get("SELECT status FROM rooms WHERE id=?",[room])).status,"occupied");
  await db.run("UPDATE invoices SET status='paid',received=amount WHERE stay_id='night_test'");
  await checkout.sweep();
  assert.equal((await db.get("SELECT status FROM rooms WHERE id=?",[room])).status,"cleaning");
  assert.equal((await db.get("SELECT status FROM room_stays WHERE id='night_test'")).status,"departed");
  assert.equal((await list()).length,4);
  console.log("Night billing passed: concurrent catch-up, cutoff, hold and automatic checkout.");
}
run().catch(e=>{console.error(e);process.exitCode=1;});
