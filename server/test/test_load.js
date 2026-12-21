// A bounded, authenticated read workload against an isolated process only.
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const {waitReady}=require("../lib/testdb");
const port=4398;
async function run(){
  const child=spawn(process.execPath,["--no-warnings","server.js"],{
    cwd:require("node:path").join(__dirname,".."),stdio:["ignore","ignore","inherit"],
    env:{...process.env,DB_DRIVER:"sqlite",SQLITE_PATH:":memory:",PORT:String(port),NODE_ENV:"test",MAIKI_SEED:"demo",MAIKI_DEV_LOGIN:"1",MAIKI_API_RATE:"10000",
      MAIKI_PUSH:"off",MAIKI_MODULES_OFF:"media,vision",MAIKI_ROOM_SITES:"{}",MAIKI_NOVA_SITES:"{}",MAIKI_BACKUP_DIR:""}
  });
  const base="http://localhost:"+port+"/v1/";
  try{
    await waitReady(port,60000);
    assert.equal(child.exitCode,null);
    const login=await fetch(base+"auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({userId:"u_manager"})});
    const {token}=await login.json();
    assert.ok(token);
    const times=[];
    const workloads=[["overview",x=>x.board.total===40],["rooms",x=>x.rooms.length===40],["residents",x=>Array.isArray(x.rows)],["desk",x=>Array.isArray(x.rows)]];
    const start=performance.now();
    await Promise.all(Array.from({length:16},async(_,worker)=>{
      for(let i=0;i<16;i++){
        const [route,valid]=workloads[(i+worker)%workloads.length];
        const at=performance.now();
        const response=await fetch(base+"properties/prop_kilimani/"+route,{headers:{authorization:"Bearer "+token},signal:AbortSignal.timeout(15000)});
        assert.equal(response.status,200,route);
        assert.ok(valid(await response.json()),route);
        times.push(performance.now()-at);
      }
    }));
    times.sort((a,b)=>a-b);
    const percentile=p=>Math.round(times[Math.ceil(times.length*p)-1]);
    console.log("Load passed",JSON.stringify({requests:times.length,concurrency:16,requestsPerSecond:Math.round(times.length*1000/(performance.now()-start)),p50ms:percentile(.5),p95ms:percentile(.95),p99ms:percentile(.99)}));
  }finally{child.kill();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
