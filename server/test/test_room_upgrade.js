// Rehearse upgrading an occupied property without opening an existing database.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(":memory:");
const root = path.resolve(__dirname,"../db");
const run = file => db.exec(fs.readFileSync(path.join(root,file),"utf8"));
db.function("maiki_can", property => 1);
db.exec("PRAGMA foreign_keys=ON");
run("schema.sqlite.sql");
const files = fs.readdirSync(path.join(root,"migrations")).filter(f=>f.endsWith(".sqlite.sql")).sort();
for (const file of files.filter(f=>f<"031")) run("migrations/"+file);
db.exec(`INSERT INTO properties (id,name) VALUES ('upgrade','Demo');
INSERT INTO users (id,name,role,property_id) VALUES ('fd','Reception','frontdesk','upgrade');
INSERT INTO rooms (id,property_id,number,floor,status,arrival_at) VALUES
 ('old','upgrade','101',1,'occupied',NULL),
 ('next','upgrade','102',1,'cleaning','2027-06-01T12:00:00.000Z');
INSERT INTO room_access_codes(id,room_id,code_hash,expires_at,created_by,created_at)
 VALUES('key','old','dummy','2029-01-01','fd','2026-01-01');`);
db.exec(`INSERT INTO invoices(id,property_id,category,amount,status,created_by) VALUES
 ('paid','upgrade','room_charge',1200.55,'paid','fd'),
 ('due','upgrade','room_charge',500,'pending','fd');`);
for (const file of files.filter(f=>f>="031")) run("migrations/"+file);
assert.equal(db.prepare("SELECT received FROM invoices WHERE id='paid'").get().received,1200.55);
assert.equal(db.prepare("SELECT received FROM invoices WHERE id='due'").get().received,0);
assert.equal(db.prepare("SELECT COUNT(*) n FROM room_stays WHERE billing_mode IS NOT NULL").get().n,0);
const rows=db.prepare("SELECT * FROM room_stays ORDER BY room_id").all();
assert.equal(rows.length,2);
assert.equal(rows[0].status,"confirmed");
assert.equal(rows[0].arrival_at,"2027-06-01T12:00:00.000Z");
assert.equal(rows[1].status,"in_house");
assert.equal(rows[1].resident,null);
assert.equal(rows[1].departure_at,null);
assert.ok(db.prepare("SELECT revoked_at FROM room_access_codes").get().revoked_at);
assert.equal(db.prepare("PRAGMA foreign_key_check").all().length,0);
db.close();
console.log("Room migration rehearsal passed");
