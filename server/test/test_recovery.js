// Checks backup recovery: a snapshot with its photo files is taken, verified and restored into an empty folder; restore refuses to overwrite, and health flags a stale snapshot.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {snapshot,verify,restore,health}=require("../db/backup");
async function run(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"maiki-recovery-"));
  const dest=path.join(root,"snapshots");
  process.env.MAIKI_UPLOADS_DIR=path.join(root,"uploads");
  process.env.SQLITE_PATH=path.join(root,"source.db");
  process.env.DB_DRIVER="sqlite";
  const source=new DatabaseSync(process.env.SQLITE_PATH);
  try{
    source.exec("PRAGMA journal_mode=WAL; CREATE TABLE schema_migrations(version TEXT); INSERT INTO schema_migrations VALUES('test'); CREATE TABLE attachments(id TEXT,mime TEXT,storage_key TEXT,sha256 TEXT);");
    source.exec("CREATE TABLE media_items(file_ref TEXT,sha256 TEXT,source TEXT); CREATE TABLE camera_events(frame_key TEXT,frame_sha TEXT);");
    const bytes=Buffer.from("fixture photo");
    const key=await require("../lib/filestore").put("att_123456789abc","image/png",bytes);
    source.prepare("INSERT INTO attachments VALUES(?,?,?,?)").run("att_123456789abc","image/png",key,require("node:crypto").createHash("sha256").update(bytes).digest("hex"));
    const digest=require("node:crypto").createHash("sha256").update(bytes).digest("hex");
    for(const kind of ["media","vision"]){
      fs.mkdirSync(path.join(process.env.MAIKI_UPLOADS_DIR,kind,"aa"),{recursive:true});
      fs.writeFileSync(path.join(process.env.MAIKI_UPLOADS_DIR,kind,"aa","test.png"),bytes);
    }
    source.prepare("INSERT INTO media_items VALUES('media/aa/test.png',?,'upload')").run(digest);
    source.prepare("INSERT INTO camera_events VALUES('vision/aa/test.png',?)").run(digest);
    const saved=await snapshot(dest);
    assert.equal((await health(dest)).latest,path.basename(saved));
    const manifest=path.join(saved,"manifest.json");
    const original=fs.readFileSync(manifest,"utf8");
    fs.writeFileSync(manifest,JSON.stringify({...JSON.parse(original),createdAt:"2000-01-01T00:00:00Z"}));
    await assert.rejects(health(dest),/stale/);
    fs.writeFileSync(manifest,original);
    source.exec("DELETE FROM attachments");
    assert.equal((await verify(saved)).photos,1);
    const target=path.join(root,"recovered");
    const restored=await restore(saved,target);
    assert.deepEqual([restored.photos,restored.frames,restored.media],[1,1,1]);
    const copy=new DatabaseSync(path.join(target,"maiki.db"),{readOnly:true});
    try{assert.equal(copy.prepare("SELECT storage_key FROM attachments").get().storage_key,key);}
    finally{copy.close();}
    assert.deepEqual(fs.readFileSync(path.join(target,"uploads",key)),bytes);
    await assert.rejects(restore(saved,target),/EEXIST/);
    fs.appendFileSync(path.join(saved,"uploads",key),"corruption");
    await assert.rejects(verify(saved),/Upload integrity/);
    fs.writeFileSync(path.join(saved,"uploads",key),bytes);
    fs.appendFileSync(path.join(saved,"maiki.db"),"corruption");
    await assert.rejects(verify(saved));
    console.log("Recovery passed for an online snapshot, stale alerts, photos, media, camera frames, overwrite protection and damaged files");
  }finally{source.close();fs.rmSync(root,{recursive:true,force:true});}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
