// Checks the support overview numbers: tickets per team, open and overdue counts, before and after new tickets.
process.env.DB_DRIVER="sqlite";
process.env.SQLITE_PATH=":memory:";
const assert=require("node:assert/strict");
const db=require("../db/connection");
const support=require("../db/support");
async function run(){
  await require("../db/migrate").run();
  await require("../db/repository").seedIfEmpty();
  await support.seedSupportIfEmpty();
  const pid="prop_kilimani";
  const team=(await db.get("SELECT id FROM support_teams WHERE kind='central' LIMIT 1")).id;
  const before=await support.stats({propertyId:pid});
  const stamp=new Date(Date.now()-3600000).toISOString();
  for(let i=0;i<125;i++){
    const id="bulk_"+i;
    await db.run(`INSERT INTO tickets(id,number,property_id,category,title,priority,status,channel,team_id,response_due,resolve_due,created_at,updated_at,resolution_code)
      VALUES(?,?,?,'other','Bulk test','P2',?,'app',?,?,?,?,?,?)`,[id,id,pid,i<123?"new":"closed",team,stamp,stamp,stamp,stamp,i<123?null:"fixed"]);
  }
  const after=await support.stats({propertyId:pid});
  assert.equal(after.open,before.open+123);
  assert.equal(after.breached,before.breached+123);
  assert.equal((await support.stats({teamIds:[],dispatched:["bulk_1","bulk_124"]})).open,1);
  const teamCount=(await support.stats({teamIds:[team]})).open;
  assert.equal((await support.stats({teamIds:[team],dispatched:["bulk_2"]})).open,teamCount);
  console.log("Overview passed for 123 open tickets, closed exclusions and dispatch deduplication.");
}
run().catch(e=>{console.error(e);process.exitCode=1;});
