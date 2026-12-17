// Property names in memory, so a ticket can say where it is without a join on every query.
// Loaded at start-up; routes/properties.js updates it when a property is added or renamed.
const db = require("../db/connection");
let names = new Map();
async function load() { names = new Map((await db.all("SELECT id, name FROM properties")).map((p) => [p.id, p.name])); }
const name = (id) => (id ? names.get(id) || null : null);
const set = (id, n) => names.set(id, n);
module.exports = { load, name, set };
