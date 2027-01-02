// Catch up missed nights and race two scheduler passes on isolated data; monthly rent posts each month once.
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
  // monthly rent: checked in 70 days ago, no departure yet -> three months owed (the first, then two more)
  const D=require("../lib/billingDates");
  assert.deepEqual(["2027-01-31","2027-02-28","2027-03-31","2027-04-30"],[0,1,2,3].map(k=>D.addMonths("2027-01-31",k)));
  assert.deepEqual(D.months({checked_in_at:"2027-01-10T09:00:00Z",departure_at:"2027-03-10T06:00:00Z"},Date.parse("2027-06-01T00:00:00Z")),["2027-01-10","2027-02-10"]);
  const room2="room_prop_kilimani_110";
  await db.run("INSERT INTO rooms(id,property_id,number,floor,status) VALUES (?,?,?,1,'occupied')",[room2,pid,"110"]);
  const moved=new Date(Date.now()-70*86400000).toISOString();
  await db.run(`INSERT INTO room_stays(id,property_id,room_id,status,checked_in_at,created_at,billing_mode,billing_by,billing_amount)
    VALUES ('month_test',?,?,'in_house',?,?,'monthly','u_manager',30000)`,[pid,room2,moved,moved]);
  const rent=()=>db.all("SELECT * FROM invoices WHERE stay_id='month_test' ORDER BY billing_key");
  await Promise.all([finance.sweep(),finance.sweep()]);
  await finance.sweep();
  const months=D.months({checked_in_at:moved});
  assert.ok(months.length>=3 && months.length<=4,String(months));
  assert.deepEqual((await rent()).map(i=>i.billing_key),months.map(m=>"month/"+m));
  assert.equal((await rent()).reduce((s,i)=>s+Number(i.amount),0),30000*months.length);
  assert.match((await rent())[0].description,/^Rent · \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d$/);
  const stay2=await db.get("SELECT * FROM room_stays WHERE id='month_test'");
  assert.equal((await finance.monthsDue(stay2)).length,0);
  console.log("Monthly rent passed: each month posts once, also when two billing runs overlap.");
}
run().catch(e=>{console.error(e);process.exitCode=1;});
