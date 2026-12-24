// Check a settings file before the server starts: the problems the server would refuse to start on, and the
// warnings worth fixing. It never prints a setting's value.
// Usage: node scripts/preflight.js ../deploy/.env.production [--strict]
//   exit 0: no problems (warnings are listed)   exit 1: problems   exit 2: warnings, with --strict
const fs = require("fs");
const production = require("../lib/production");

const file = process.argv[2];
if (!file) { console.error("usage: node scripts/preflight.js <env file> [--strict]"); process.exit(64); }
let text;
try { text = fs.readFileSync(file, "utf8"); } catch (e) { console.error(`cannot read ${file}: ${e.code}`); process.exit(64); }

// KEY=VALUE lines, comments and blank lines ignored, surrounding quotes removed; the last one wins (as with Docker).
const env = {};
for (const line of text.split(/\r?\n/)) {
  const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
  if (!m || line.trim().startsWith("#")) continue;
  env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
}
if (/\r\n/.test(text)) console.log("warning: the file has Windows line endings; Docker reads them into the values. Convert it: sed -i 's/\\r$//' " + file);

const problems = production.problems(env), warnings = production.warnings(env);
for (const p of problems) console.log("PROBLEM  " + p);
for (const w of warnings) console.log("warning  " + w);
if (problems.length) { console.log(`\n${problems.length} problem(s): the server will not start with these settings.`); process.exit(1); }
console.log(`\nNo problems${warnings.length ? `, ${warnings.length} warning(s)` : ", no warnings"}.`);
process.exit(warnings.length && process.argv.includes("--strict") ? 2 : 0);
