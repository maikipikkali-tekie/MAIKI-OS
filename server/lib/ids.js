// Ids for new rows: a prefix and 12 random hex characters (tkt_1a2b3c4d5e6f).
const crypto = require("crypto");

function id(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

module.exports = { id };
