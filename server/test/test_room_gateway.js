// All requests use an isolated loopback fixture and an in-memory database.
const assert=require("node:assert/strict");
const http=require("node:http");
const {once}=require("node:events");
process.env.DB_DRIVER="sqlite";
process.env.SQLITE_PATH=":memory:";
process.env.MAIKI_NOVA_SITES="{}";
process.env.MAIKI_PUSH="off";
const pid="prop_kilimani";
async function run(){
  const now=Date.now();
  const at=new Date(now).toISOString();
  const meter={id:"meter1",kind:"meter",status:"online",kw:1.25,kwhToday:6.8,at};
  const lock={id:"door1",kind:"smart_lock",status:"online",batteryPct:15,locked:true,at};
  const other={...lock,id:"door2",batteryPct:80};
  let payload={siteId:"A",devices:[meter,lock,other]};
  const fixture=http.createServer((req,res)=>{
    assert.equal(req.method,"GET");
    assert.equal(req.headers.authorization,"Bearer test");
    res.end(JSON.stringify(payload));
  });
  fixture.listen(0,"127.0.0.1");
  await once(fixture,"listening");
  try{
    const url="http://127.0.0.1:"+fixture.address().port;
    process.env.MAIKI_ROOM_SITES=JSON.stringify({[pid]:{url,token:"test",siteId:"A",rooms:{
      "501":{meter:"meter1",smart_lock:"door1"},"502":{smart_lock:"door2"}
    }}});
    const gateway=require("../lib/roomGateway");
    const db=require("../db/connection");
    const pd=require("../db/property");
    await require("../db/migrate").run();
    await require("../db/repository").seedIfEmpty();
    for(const n of ["501A","501B","502"]){
      await db.run("INSERT INTO rooms(id,property_id,number,floor,status,shared_room,bed_label) VALUES(?,?,?,5,'vacant',?,?)",
        ["room_"+pid+"_"+n,pid,n,n==="502"?null:"501",n==="502"?null:n.slice(-1)]);
    }
    const find=async()=> (await gateway.dashboard(pid)).find(r=>r.number==="501");
    const poll=async()=>{await gateway.poll(pid);return find();};
    const check=(number,action,body={})=>pd.applyRoomAction({propertyId:pid,number,action,body,actor:{sub:"u_frontdesk",role:"frontdesk"}});
    const tasks=()=>db.all("SELECT * FROM room_key_tasks WHERE completed_at IS NULL AND cancelled_at IS NULL");
    const alerts=async()=>Number((await db.get("SELECT COUNT(*) AS n FROM inbox WHERE kind='room_hardware'")).n);
    assert.equal(require("../lib/nova").simulated(pid),false);
    assert.deepEqual(await gateway.dashboard("other"),[]);
    const shared=await poll();
    assert.equal(shared.units.length,2);
    assert.equal(shared.devices[0].kw,1.25);
    assert.equal(shared.devices[1].status,"low_battery");
    assert.equal(shared.devices[1].locked,true);
    assert.equal(shared.highLoad,true);
    await poll();assert.equal(await alerts(),0);
    await poll();assert.equal(await alerts(),2);
    await poll();assert.equal(await alerts(),2);
    await check("501A","check_in");
    assert.equal((await tasks())[0].operation,"issue");
    await check("501A","transfer",{destination:"501B"});
    assert.equal((await tasks()).length,1);
    assert.equal((await tasks())[0].room_id,"room_prop_kilimani_501B");
    assert.equal((await find()).highLoad,false);
    await check("501B","transfer",{destination:"502"});
    assert.deepEqual((await tasks()).map(t=>t.operation).sort(),["issue","revoke"]);
    await db.run("UPDATE room_stays SET departure_at=? WHERE status='in_house'",[new Date(now-1000).toISOString()]);
    await require("../lib/autoCheckout").sweep();
    assert.deepEqual((await tasks()).map(t=>t.operation),["revoke","revoke"]);
    payload={siteId:"A",devices:[{...meter,at:new Date(now-5000).toISOString()},lock,other]};
    assert.equal((await poll()).devices[0].status,"invalid");
    payload.devices=[meter,meter];
    assert.equal((await poll()).devices[0].status,"invalid");
    assert.equal((await find()).devices[1].status,"missing");
    payload.devices=[{...meter,kw:-1}];
    assert.equal((await poll()).devices[0].kw,undefined);
    payload.devices=[{...meter,at:new Date(now+600000).toISOString()}];
    assert.equal((await poll()).devices[0].status,"invalid");
    payload={siteId:"wrong",devices:[meter]};
    assert.equal((await poll()).devices[0].status,"unavailable");
    assert.equal((await find()).devices[0].kw,undefined);
    payload={siteId:"A",devices:[meter]};
    assert.equal((await poll()).devices[0].kw,1.25);
    const original=Date.now;
    try{
      Date.now=()=>now+130000;
      assert.equal((await find()).devices[0].status,"stale");
      assert.equal((await find()).devices[0].kw,undefined);
    }finally{Date.now=original;}
    console.log("Room gateway passed: shared occupancy, scoped measurements, alerts, invalid and stale data, transfers and automatic checkout.");
  }finally{fixture.closeAllConnections();fixture.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
