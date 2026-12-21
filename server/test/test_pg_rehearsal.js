// Exercise the production PostgreSQL DDL and policies in a disposable engine.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {PGlite}=require("@electric-sql/pglite");
const {uuid_ossp}=require("@electric-sql/pglite/contrib/uuid_ossp");
async function run(){
  const pg=new PGlite({extensions:{uuid_ossp}});
  const dir=path.join(__dirname,"../db");
  let stage="schema";
  try{
    await pg.exec(fs.readFileSync(path.join(dir,"schema.postgres.sql"),"utf8"));
    await pg.exec("SET maiki.scope='*'");
    const files=fs.readdirSync(path.join(dir,"migrations")).filter(n=>n.endsWith(".postgres.sql")).sort();
    for(const file of files){
      stage=file;
      await pg.transaction(tx=>tx.exec(fs.readFileSync(path.join(dir,"migrations",file),"utf8")));
    }
    stage="tenant policies";
    await pg.exec(`INSERT INTO properties(id,name) VALUES ('alpha','Alpha'),('beta','Beta');
      INSERT INTO rooms(id,property_id,number,floor,status) VALUES ('a','alpha','101',1,'vacant'),('b','beta','101',1,'vacant');
      INSERT INTO room_activity(property_id,room_id,revision,status,action,at)
        SELECT property_id,id,0,status,'baseline',now() FROM rooms;
      CREATE ROLE rehearsal_app NOSUPERUSER NOBYPASSRLS;
      GRANT USAGE ON SCHEMA public TO rehearsal_app;
      GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO rehearsal_app;
      SET ROLE rehearsal_app; SET maiki.scope='alpha';`);
    for(const table of ["properties","rooms","room_activity"]){
      assert.equal((await pg.query("SELECT * FROM "+table)).rows.length,1,table);
    }
    assert.equal((await pg.query("UPDATE rooms SET floor=2 WHERE property_id='beta'")).affectedRows,0);
    await assert.rejects(pg.exec("INSERT INTO room_activity(property_id,room_id,revision,status,action,at) VALUES ('beta','b',1,'vacant','blocked',now())"),/row-level security/);
    await pg.exec("SET maiki.scope=''");
    assert.equal((await pg.query("SELECT * FROM rooms")).rows.length,0);
    console.log("PostgreSQL rehearsal passed for "+files.length+" migrations, scoped reads, denied writes and empty scope");
  }catch(e){throw new Error(stage+" — "+e.message);}
  finally{await pg.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
