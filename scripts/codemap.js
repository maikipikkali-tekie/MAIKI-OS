// Rebuilds the file index at the bottom of CODE-MAP.md from the note at the top of every file, so the map always
// matches the code. Everything above the line "<!-- file index -->" is written by hand and kept as it is.
// Usage: node scripts/codemap.js
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const MAP = path.join(ROOT, "CODE-MAP.md");
const MARK = "<!-- file index -->";

const files = execSync("git ls-files -co --exclude-standard", { cwd: ROOT, encoding: "utf8" })
  .split(/\r?\n/)
  .filter(Boolean)
  .filter((f) => !/^(campaign\/|client\/dist\/|node_modules\/)|package-lock\.json$|\.tsbuildinfo$|\.(png|jpg|jpeg|webp|svg|ico|mp4|webm|woff2?)$/i.test(f))
  .filter((f) => fs.existsSync(path.join(ROOT, f)))
  .sort();

/** The first sentence or two of a file's top note, as one line. */
function noteOf(file) {
  let text;
  try { text = fs.readFileSync(path.join(ROOT, file), "utf8"); } catch { return ""; }
  if (/\.md$/i.test(file)) { const h = text.match(/^#\s+(.+)$/m); return h ? h[1].trim() : ""; }
  if (/\.json$/i.test(file)) return "";
  const lines = text.split(/\r?\n/);
  const out = [];
  let started = false;
  for (const raw of lines) {
    const l = raw.trim();
    if (!started && (l === "" || l.startsWith("#!") || l === '"use strict";' || /^@import/.test(l))) continue;
    const m = l.match(/^(?:\/\/+|--|#|\/\*\*?|\*(?!\/))\s?(.*?)(?:\*\/)?$/);
    if (!m || l.startsWith("*/")) break;
    started = true;
    if (m[1]) out.push(m[1]);
    if (out.join(" ").length > 220) break;
  }
  let s = out.join(" ").replace(/\s+/g, " ").trim();
  // a migration with no note: say what it makes and changes
  if (!s && /\.sql$/.test(file)) {
    const made = [...new Set([...text.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/gi)].map((m) => m[1]).filter((t) => !/_new$/.test(t)))];
    const changed = [...new Set([...text.matchAll(/ALTER TABLE (\w+)/gi)].map((m) => m[1]).filter((t) => !/_new$/.test(t) && !made.includes(t)))];
    const idx = (text.match(/CREATE (?:UNIQUE )?INDEX/gi) || []).length;
    s = [made.length ? `New tables: ${made.join(", ")}.` : "", changed.length ? `Changes: ${changed.join(", ")}.` : "", !made.length && !changed.length && idx ? `${idx} indexes.` : ""].filter(Boolean).join(" ");
    return s.replace(/\|/g, "\\|");
  }
  const cut = s.match(/^(.{40,200}?[.:;])(\s|$)/);
  return (cut ? cut[1] : s.slice(0, 200)).replace(/\|/g, "\\|");
}

// Files that cannot carry a comment (JSON, HTML entry pages, config) are described here.
const FIXED = {
  ".vscode/extensions.json": "Editor extensions suggested for this project.",
  ".vscode/launch.json": "Editor debug settings for the server.",
  ".vscode/settings.json": "Editor settings shared by the project.",
  ".vscode/tasks.json": "Editor tasks: start the dev server, run tests.",
  ".editorconfig": "Spacing and line-ending rules for every editor.",
  ".gitignore": "Files git never stores: secrets, databases, uploads, builds.",
  ".nvmrc": "The Node version the project runs on (22).",
  "CLAUDE.md": "Notes for coding assistants: issue tracker, labels, domain docs.",
  "package.json": "The workspace: server and client, and the dev, build and test commands.",
  "client/package.json": "Client packages and its build commands.",
  "server/package.json": "Server packages and the full test command (every suite in order).",
  "client/tsconfig.json": "TypeScript settings for the client.",
  "client/index.html": "Entry page for the staff portal.",
  "client/guest.html": "Entry page for the guest app (room code sign-in).",
  "client/tech.html": "Entry page for the technician app.",
  "client/tv.html": "Entry page for room and lobby TV screens.",
  "client/public/manifest.webmanifest": "Install details for the phone apps (name, icons, colours).",
  "client/public/manifest-portal.webmanifest": "Install details for the staff portal.",
  "deploy/network-collector/network.example.json": "Example equipment list for the on-site network box.",
  "deploy/network-collector/package.json": "The on-site network box's own packages.",
  "docs/architecture/maiki-infrastructure.html": "Infrastructure picture: servers, sites, boxes and how they link.",
  "docs/architecture/maiki-infrastructure.pdf": "The same infrastructure picture as a PDF.",
};

const groups = new Map();
for (const f of files) {
  const parts = f.split("/");
  const g = parts.length > 2 ? parts.slice(0, 2).join("/") : parts.length === 2 ? parts[0] : "(top)";
  if (!groups.has(g)) groups.set(g, []);
  groups.get(g).push(f);
}

let out = `${MARK}\n\n## Every file\n\nMade by \`node scripts/codemap.js\` from the note at the top of each file (${files.length} files). Migrations are numbered and run in order; each has a SQLite and a PostgreSQL twin.\n`;
for (const [g, list] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
  out += `\n### ${g}\n\n| File | What it is |\n|---|---|\n`;
  for (const f of list) {
    if (/\.postgres\.sql$/.test(f) && list.includes(f.replace(".postgres.sql", ".sqlite.sql"))) continue; // one row per migration
    const shown = /\.sqlite\.sql$/.test(f) ? f.replace(".sqlite.sql", ".{sqlite,postgres}.sql") : f;
    const rel = /\.sqlite\.sql$/.test(f) ? f : f;
    out += `| [${shown.split("/").slice(-1)[0]}](${rel.replace(/ /g, "%20")}) | ${noteOf(f) || FIXED[f] || "—"} |\n`;
  }
}

const old = fs.existsSync(MAP) ? fs.readFileSync(MAP, "utf8") : `# Code map\n\n${MARK}\n`;
const head = old.includes(MARK) ? old.slice(0, old.indexOf(MARK)) : old + "\n";
fs.writeFileSync(MAP, head + out);
console.log(`CODE-MAP.md: ${files.length} files indexed`);
