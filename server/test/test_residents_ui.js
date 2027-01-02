// Run after building the client. All data is held in an isolated SQLite database.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const { waitReady } = require("../lib/testdb");
const port = 4397;
const base = "http://localhost:"+port;
async function run() {
  const fixture=require("node:http").createServer((req,res)=>{
    const at=new Date().toISOString();
    res.end(JSON.stringify({siteId:"local",devices:[
      {id:"meter",kind:"meter",at,status:"online",kw:1.32,kwhToday:4},
      {id:"lock",kind:"smart_lock",at,status:"online",batteryPct:90,locked:true}
    ]}));
  });
  fixture.listen(0,"127.0.0.1");
  await require("node:events").once(fixture,"listening");
  const sites={prop_kilimani:{url:"http://127.0.0.1:"+fixture.address().port,siteId:"local",rooms:{"109":{meter:"meter",smart_lock:"lock"}}}};
  const server = spawn(process.execPath,["--no-warnings","server.js"],{
    cwd:require("node:path").resolve(__dirname,".."),stdio:["ignore","ignore","inherit"],
    env:{...process.env,PORT:String(port),DB_DRIVER:"sqlite",SQLITE_PATH:":memory:",MAIKI_DEV_LOGIN:"1",
      MAIKI_ROOM_SITES:JSON.stringify(sites),MAIKI_NOVA_SITES:"{}",MAIKI_SEED:"demo",MAIKI_MODULES_OFF:"vision,media",MAIKI_PUSH:"off",NODE_ENV:"test"}
  });
  let browser,page;
  try {
    await waitReady(port,60000);
    browser=await chromium.launch();
    page=await browser.newPage();
    page.setDefaultTimeout(8000);
    const token=(await (await page.request.post(base+"/v1/auth/login",{data:{userId:"u_admin"}})).json()).token;
    assert.ok(token);
    await page.addInitScript(t=>sessionStorage.setItem("maiki.token",t),token);
    await page.goto(base+"/#/rooms");
    const click=name=>page.getByRole("button",{name,exact:true}).click();
    await page.getByText(/Room equipment · 1 mapped/).click();
    await page.getByText(/90% battery · locked/).waitFor();
    const asRole=async userId=>{
      const session=await (await page.request.post(base+"/v1/auth/login",{data:{userId}})).json();
      return {authorization:"Bearer "+session.token};
    };
    const hardware=base+"/v1/properties/prop_kilimani/room-hardware";
    const hk=await asRole("u_housekeeping");
    const visible=await (await page.request.get(hardware,{headers:hk})).json();
    assert.deepEqual(visible.rows[0].devices.map(d=>d.kind),["smart_lock"]);
    assert.equal(visible.rows[0].devices[0].locked,undefined);
    await click("Guests");
    // no semesters any more: bookings, groups and the waiting list take their own dates
    assert.equal(await page.getByRole("button",{name:"Semesters",exact:true}).count(),0);
    const local=days=>new Date(Date.now()+3*3600000+days*86400000).toISOString().slice(0,16); // Nairobi wall time
    await click("Import CSV");
    const download=page.waitForEvent("download");
    await click("Download CSV template");
    const header=(await require("node:fs/promises").readFile(await (await download).path(),"utf8")).trim();
    assert.equal(header.replace(/"/g,""),"reference,name,phone,email"); // no programme or institution
    const csv=header+'\r\nST-019,"Example, Jane",,\r\nST-020,"Kamau, Peter",,';
    await page.getByLabel("Guest CSV",{exact:true}).setInputFiles({name:"demo.csv",mimeType:"text/csv",buffer:Buffer.from(csv)});
    await click("Review records");
    await click("Import 2 guests");
    await click("Group booking");
    await page.getByLabel("Group Arrival · Nairobi").fill(local(1));
    await page.getByLabel("Group Departure · Nairobi (optional)").fill(local(30));
    await page.getByPlaceholder("RES-123,599B").fill("ST-019,109");
    await click("Preview allocations");
    await page.getByRole("button",{name:"Reserve 1 place"}).waitFor();
    await click("Directory");
    await page.getByRole("button",{name:/Example, Jane/}).click();
    // a guest at the desk: "Check in now" is first, with tomorrow 10:00 as the departure and only clean, empty rooms
    assert.equal(await page.getByRole("button",{name:"Check in now",exact:true}).count(),1);
    const freeRooms=await page.getByLabel("Room to check in to").locator("option").allInnerTexts();
    assert.ok(freeRooms.some(t=>t.startsWith("209 ")) && !freeRooms.some(t=>/^(101|106|102) /.test(t)),"only clean, empty rooms: "+freeRooms.join(","));
    await click("Book a room");
    await page.getByLabel("Arrival · Nairobi",{exact:true}).fill(local(1));
    await page.getByLabel("Departure · Nairobi (optional)",{exact:true}).fill(local(30));
    await page.getByText("Join the waiting list for these dates").click();
    await page.getByLabel("Room preference").fill("Ground floor");
    await click("Add to waiting list");
    await click("Waiting list");
    await page.locator(".waitlist-entry").getByText(/Ground floor/).waitFor();
    await page.locator(".waitlist-entry").getByRole("button",{name:/Example, Jane/}).click();
    await click("Book a room");
    await page.getByLabel("Arrival · Nairobi",{exact:true}).fill(local(1));
    await page.getByLabel("Departure · Nairobi (optional)",{exact:true}).fill(local(30));
    await page.getByLabel("Room or bed",{exact:true}).selectOption("109");
    await click("Confirm booking");
    await page.getByText(/Unit 109.*confirmed/).first().waitFor();
    await click("Waiting list");
    await page.getByText(/^0 waiting for a room/).waitFor(); // booking those dates closed the entry
    // a second guest walks in: checked in from their profile in one step, linked to it
    await click("Directory");
    await page.getByRole("button",{name:/Kamau, Peter/}).click();
    await page.getByLabel("Room to check in to").selectOption("209");
    await click("Confirm check-in");
    await page.getByText("Kamau, Peter checked in to 209").waitFor();
    { const b=await (await page.request.get(base+"/v1/properties/prop_kilimani/rooms",{headers:{authorization:"Bearer "+token}})).json();
      const s=b.stays.find(x=>x.resident==="Kamau, Peter");
      assert.ok(s && s.status==="in_house" && s.number==="209" && s.resident_id && s.departure_at && Date.parse(s.departure_at)>Date.now(),"checked in, linked, with a departure: "+JSON.stringify(s)); }
    await click("Directory");
    await page.getByRole("button",{name:/Example, Jane/}).click();
    await click("Edit profile");
    assert.equal(await page.getByLabel("Programme or institution").count(),0);
    await page.getByLabel("Phone").fill("+254 700 111 222");
    await click("Save profile");
    await page.getByText(/\+254 700 111 222/).first().waitFor();
    console.log("Guests UI passed: CSV template, preview, intake, group dates, waiting list by dates, booking, history and profile edit");
    const rooms=base+"/v1/properties/prop_kilimani/rooms";
    const headers={authorization:"Bearer "+token};
    const board=await (await page.request.get(rooms,{headers})).json();
    const booked=board.stays.find(s=>s.resident==="Example, Jane");
    assert.ok((await page.request.post(rooms+"/"+booked.number+"/action",{headers,data:{action:"check_in",stayId:booked.id}})).ok());
    await click("Finance");
    const task=(await (await page.request.get(hardware,{headers})).json()).tasks[0];
    const ack=hardware+"/"+task.id+"/complete";
    const data={operation:"issue",number:"109",confirmed:true};
    assert.equal((await page.request.post(ack,{headers:hk,data})).status(),403);
    await click("Confirm issued");
    await page.getByText(/Physical key checks/).waitFor({state:"hidden"});
    assert.equal((await page.request.post(ack,{headers,data})).status(),409);
    await page.getByRole("button",{name:/Example, Jane/}).click();
    await page.getByText("Set up automatic billing").click();
    await page.getByLabel("Billing schedule").selectOption("monthly");
    await page.getByLabel("Monthly rent in KES").fill("24500");
    await page.getByLabel("I reviewed this change").check();
    await click("Activate and post");
    await page.getByText("Outstanding · KES 24,500").waitFor();
    await page.getByText("Record a payment, deposit or return").click();
    await page.getByLabel("Invoice",{exact:true}).selectOption({index:1});
    await page.getByLabel("Amount in KES",{exact:true}).fill("5000");
    await page.getByLabel("Unique receipt or bank reference").fill("TEST-100");
    await page.getByLabel("Reason or supporting details").fill("First instalment");
    await click("Record payment received");
    await page.getByText("Outstanding · KES 19,500").waitFor();
    await click("Reconciliation & closing");
    await page.getByText(/cash · TEST-100/).waitFor();
    await click("Mobile money");
    await page.getByText("M-Pesa: Simulator (development only)",{exact:false}).waitFor();
    await page.getByText("No reconciliation yet",{exact:false}).waitFor();
    await click("Run now");
    await page.locator(".mobile-money .run-summary").getByText("all adds up").waitFor();
    console.log("Finance UI passed: monthly rent, partial cash receipt, reconciliation and the mobile-money check");
    const code=(await (await page.request.post(rooms+"/109/access-code",{headers,data:{hours:2}})).json()).code;
    const guestToken=(await (await page.request.post(base+"/v1/guest/session",{data:{propertyId:"prop_kilimani",roomNumber:"109",code}})).json()).token;
    assert.ok(guestToken);
    const guest=await browser.newPage({viewport:{width:390,height:844}});
    guest.setDefaultTimeout(8000);
    await guest.addInitScript(t=>{
      sessionStorage.setItem("maiki.token",t);
      sessionStorage.setItem("maiki.guest",JSON.stringify({pid:"prop_kilimani",room:"109"}));
    },guestToken);
    await guest.goto(base+"/guest");
    await guest.getByLabel("Reception request").selectOption("visitor");
    await guest.getByLabel("Request details").fill("Pat, 14:00");
    await guest.getByText("Send to reception").click();
    await guest.getByText("Expected visitor · Waiting for reception").waitFor();
    await page.reload();
    await page.getByText(/Reception · 1 open/).click();
    page.once("dialog",d=>d.accept());
    await click("Verify and admit");
    await click("Record exit");
    await page.getByText(/Reception · 1 open/).waitFor({state:"hidden"});
    console.log("Guest phone and reception visitor workflow passed.");
    await page.goto(base+"/#/energy");
    await page.getByText(/1.32 kW across 1 reporting meters/).waitFor();
    console.log("Hardware UI passed: room meter, lock status, permission checks and one-time key acknowledgement.");
    await page.goto(base+"/#/reports");
    await page.getByText("Accommodation and turnover",{exact:true}).waitFor();
    await click("Monthly");
    const workbook=page.waitForEvent("download");
    await click("Excel XML");
    const xml=await require("node:fs/promises").readFile(await (await workbook).path(),"utf8");
    assert.ok(xml.includes("24500") && !xml.includes("Semester"));
    assert.equal(await page.evaluate(x=>new DOMParser().parseFromString(x,"application/xml").querySelectorAll("parsererror").length,xml),0);
    console.log("Accommodation reporting and Excel XML export passed.");
    await page.goto(base+"/#/overview");
    await page.getByText("Open tickets",{exact:true}).first().waitFor();
    await page.getByText("Arriving today",{exact:true}).first().waitFor();
    console.log("Overview counts rendered.");
    const tech=await asRole("u_technician");
    const context=await browser.newContext();
    let jobs=await context.newPage();
    jobs.setDefaultTimeout(8000);
    await jobs.addInitScript(token=>{
      sessionStorage.setItem("maiki.token",token);
      const pending=JSON.stringify([{method:"POST",path:"/v1/tickets/fixture_missing/status",body:{status:"in_progress"},at:1,label:"Review failed sync"}]);
      sessionStorage.setItem("maiki.outbox.u_technician",pending);
      localStorage.setItem("maiki.outbox.other",pending);
    },tech.authorization.slice(7));
    await jobs.goto(base+"/tech");
    await jobs.getByText(/Review failed sync/).waitFor();
    await jobs.close();
    jobs=await context.newPage();
    jobs.setDefaultTimeout(8000);
    await jobs.addInitScript(t=>sessionStorage.setItem("maiki.token",t),tech.authorization.slice(7));
    await jobs.goto(base+"/tech");
    await jobs.getByText(/Review failed sync/).waitFor();
    jobs.once("dialog",d=>d.accept());
    await jobs.getByText("Discard action").click();
    // the old text queue was moved into the device store (IndexedDB) and removed; discarding empties that account's queue
    const left=()=>jobs.evaluate(()=>new Promise((resolve,reject)=>{const r=indexedDB.open("maiki-offline");r.onerror=()=>reject(r.error);
      r.onsuccess=()=>{const d=r.result;const q=d.transaction("outbox").objectStore("outbox").index("owner").count("u_technician");q.onsuccess=()=>{d.close();resolve(q.result);};q.onerror=()=>reject(q.error);};}));
    for(let i=0;i<50 && await left();i++) await jobs.waitForTimeout(200);
    assert.equal(await left(),0);
    assert.equal(await jobs.evaluate(()=>JSON.parse(localStorage.getItem("maiki.outbox.other")).length),1);
    console.log("Failed offline actions retained and isolated per technician.");
  } catch(err) {
    if(page) console.error((await page.locator("body").innerText()).slice(0,1000));
    throw err;
  } finally {
    server.kill();
    fixture.closeAllConnections();
    fixture.close();
    await browser?.close();
  }
}
run().catch(err=>{ console.error(err);process.exitCode=1; });
