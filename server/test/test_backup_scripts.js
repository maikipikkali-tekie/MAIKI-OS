// The backup shell scripts without Docker, root or a real storage account: deploy/offsite.sh runs in bash with stand-in
// age and rclone that write to a temp folder. Checks encryption before upload, daily/weekly/monthly placement, pruning
// to 7/4/3, failures that keep the local copy, the status file (read back by the app's own reader) and --health.
// Usage: node --no-warnings test/test_backup_scripts.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const DEPLOY = path.join(__dirname, "..", "..", "deploy");
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };

// On Windows "bash" can be WSL's; use Git's bash there.
const gitBash = ["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files (x86)\\Git\\bin\\bash.exe"].find((p) => fs.existsSync(p));
const BASH = process.platform === "win32" ? gitBash : "bash";
if (!BASH) { console.log("FAIL  no bash found (install Git for Windows)"); process.exit(1); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maiki-offsite-"));
const posix = (p) => p.replace(/\\/g, "/");
const REMOTE_DIR = path.join(tmp, "remote"), CALLS = path.join(tmp, "calls.log");
fs.mkdirSync(REMOTE_DIR);
// Stand-ins. age: "-r R -o OUT IN" writes a header plus the input; "-d -i KEY -o OUT IN" strips it.
fs.writeFileSync(path.join(tmp, "age"), `#!/usr/bin/env bash
echo "age $*" >>"$CALLS"
if [ "$1" = -r ]; then [ "$AGE_FAIL" = 1 ] && exit 1; { echo "AGE-ENCRYPTED-TO:$2"; cat "$5"; } >"$4"; exit 0; fi
if [ "$1" = -d ]; then grep -q '^AGE-SECRET-KEY-' "$3" || exit 1; tail -n +2 "$6" >"$5"; exit 0; fi
exit 2
`);
// rclone: "fake:" + path maps to $REMOTE_DIR/path.
fs.writeFileSync(path.join(tmp, "rclone"), `#!/usr/bin/env bash
echo "rclone $*" >>"$CALLS"
p() { echo "$REMOTE_DIR/\${1#fake:}"; }
case "$1" in
  copyto) [ "$RCLONE_FAIL" = copyto ] && exit 1; mkdir -p "$(dirname "$(p "$3")")"; cp "$2" "$(p "$3")" ;;
  lsjson) [ -f "$(p "$2")" ] || { echo "[]"; exit 0; }; s=$(wc -c <"$(p "$2")" | tr -d ' '); [ "$RCLONE_FAIL" = size ] && s=1; echo "[{\\"Path\\":\\"x\\",\\"Size\\":$s,\\"IsDir\\":false}]" ;;
  lsf) [ -d "$(p "$2")" ] && ls -1 "$(p "$2")" ;;
  deletefile) rm "$(p "$2")" ;;
  *) exit 2 ;;
esac
`);
const sh = (script, env = {}) => {
  const r = spawnSync(BASH, ["-c", `set -euo pipefail; cd "${posix(DEPLOY)}"; . ./offsite.sh; ${script}`], {
    env: { ...process.env, AGE: posix(path.join(tmp, "age")), RCLONE: posix(path.join(tmp, "rclone")), CALLS: posix(CALLS), REMOTE_DIR: posix(REMOTE_DIR), ...env },
    encoding: "utf8",
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
};
const listRemote = (folder) => { try { return fs.readdirSync(path.join(REMOTE_DIR, folder)).sort(); } catch { return []; } };
const backupFile = (day) => { const f = path.join(tmp, `maiki-${day}-020000.tgz`); fs.writeFileSync(f, "backup of " + day + "\n".repeat(50)); return posix(f); };

// ---- syntax of every deploy script
for (const f of fs.readdirSync(DEPLOY).filter((n) => n.endsWith(".sh"))) {
  const r = spawnSync(BASH, ["-n", posix(path.join(DEPLOY, f))], { encoding: "utf8" });
  T(`bash -n deploy/${f}`, r.status === 0, r.stderr);
}
// a Windows line ending in a deploy file breaks it on the Linux server
for (const f of fs.readdirSync(DEPLOY).filter((n) => /\.(sh|sql|yml|example|tsv)$/.test(n) || n === "Caddyfile")) {
  T(`deploy/${f} has Unix line endings`, !fs.readFileSync(path.join(DEPLOY, f), "utf8").includes("\r"));
}

// ---- which folders a day's copy goes to
const folders = (d) => sh("offsite_folders", { MAIKI_TODAY: d }).out.trim();
T("a Tuesday goes to daily only", folders("2026-12-22") === "daily");
T("a Sunday goes to daily and weekly", folders("2026-12-20") === "daily weekly");
T("the 1st goes to daily and monthly", folders("2026-12-01") === "daily monthly");
T("a Sunday the 1st goes to all three", folders("2026-11-01") === "daily weekly monthly");

// ---- one upload
let f = backupFile("2026-12-20");
let r = sh(`offsite_upload "${f}" fake:bucket/site1 age1testrecipient`, { MAIKI_TODAY: "2026-12-20" });
T("an upload succeeds", r.code === 0, r.out);
const daily = listRemote("bucket/site1/daily");
T("...the copy is in daily/ and weekly/ with .age added", daily.length === 1 && daily[0] === "maiki-2026-12-20-020000.tgz.age" && listRemote("bucket/site1/weekly").length === 1);
const up = fs.readFileSync(path.join(REMOTE_DIR, "bucket/site1/daily", daily[0]), "utf8");
T("...it was encrypted to the configured public key first", up.startsWith("AGE-ENCRYPTED-TO:age1testrecipient\n"));
T("...no unencrypted copy was sent", !fs.readFileSync(CALLS, "utf8").split("\n").some((l) => /^rclone copyto .*\.tgz /.test(l + " ")));
T("...the local backup stays and the encrypted temp file is gone", fs.existsSync(f) && !fs.existsSync(f + ".age"));

// ---- pruning over two months of nightly runs
fs.rmSync(path.join(REMOTE_DIR, "bucket"), { recursive: true, force: true });
const days = []; for (let t = Date.parse("2026-10-01T12:00:00Z"); t <= Date.parse("2026-11-30T12:00:00Z"); t += 86400000) days.push(new Date(t).toISOString().slice(0, 10));
let allOk = true;
for (const d of days) { const x = sh(`offsite_upload "${backupFile(d)}" fake:bucket/site1 age1testrecipient`, { MAIKI_TODAY: d }); if (x.code !== 0) { allOk = false; console.log(x.out); } }
T(`${days.length} nightly uploads succeed`, allOk);
const kept = listRemote("bucket/site1/daily");
T("daily keeps the newest 7", kept.length === 7 && kept[0] === "maiki-2026-11-24-020000.tgz.age" && kept[6] === "maiki-2026-11-30-020000.tgz.age", kept.join(" "));
const weekly = listRemote("bucket/site1/weekly");
T("weekly keeps the newest 4 Sundays", weekly.length === 4 && weekly.join(" ") === ["11-08", "11-15", "11-22", "11-29"].map((d) => `maiki-2026-${d}-020000.tgz.age`).join(" "), weekly.join(" "));
T("monthly keeps the 1st of each month (2 so far, at most 3)", listRemote("bucket/site1/monthly").join(" ") === "maiki-2026-10-01-020000.tgz.age maiki-2026-11-01-020000.tgz.age");
for (let i = 1; i <= 3; i++) sh(`offsite_upload "${backupFile(`2027-0${i}-01`)}" fake:bucket/site1 age1testrecipient`, { MAIKI_TODAY: `2027-0${i}-01` });
T("...and drops the oldest month once there are more than 3", listRemote("bucket/site1/monthly").join(" ") === ["2026-11-01", "2027-01-01", "2027-02-01", "2027-03-01"].slice(1).map((d) => `maiki-${d}-020000.tgz.age`).join(" "), listRemote("bucket/site1/monthly").join(" "));

// ---- failures keep the local copy and say what went wrong
f = backupFile("2026-12-22");
r = sh(`offsite_upload "${f}" fake:bucket/site1 age1x || { echo "ERR=$OFFSITE_ERROR"; exit 3; }`, { MAIKI_TODAY: "2026-12-22", RCLONE_FAIL: "copyto" });
T("a failed upload fails, says so and keeps the local backup", r.code === 3 && /ERR=upload to daily\/ failed/.test(r.out) && fs.existsSync(f) && !fs.existsSync(f + ".age"), r.out);
r = sh(`offsite_upload "${f}" fake:bucket/site1 age1x || { echo "ERR=$OFFSITE_ERROR"; exit 3; }`, { MAIKI_TODAY: "2026-12-22", RCLONE_FAIL: "size" });
T("a copy of the wrong size counts as failed, and is removed from the bucket", r.code === 3 && /wrong size/.test(r.out) && !listRemote("bucket/site1/daily").includes("maiki-2026-12-22-020000.tgz.age"), r.out);
r = sh(`offsite_upload "${f}" fake:bucket/site1 age1x || { echo "ERR=$OFFSITE_ERROR"; exit 3; }`, { MAIKI_TODAY: "2026-12-22", AGE_FAIL: "1" });
T("an encryption failure uploads nothing", r.code === 3 && /encryption failed/.test(r.out) && !listRemote("bucket/site1/daily").includes("maiki-2026-12-22-020000.tgz.age"), r.out);

// ---- the set-up test
r = sh(`offsite_test fake:bucket/site1 age1testrecipient && echo OK`);
T("--offsite-test passes and leaves nothing behind", r.code === 0 && /OK/.test(r.out) && listRemote("bucket/site1/test").length === 0, r.out);
r = sh(`offsite_test fake:bucket/site1 age1testrecipient`, { RCLONE_FAIL: "copyto" });
T("...and says so when the upload is refused", r.code !== 0 && /could not upload/.test(r.out), r.out);

// ---- settings: one line, quotes removed, the last one wins
const envFile = posix(path.join(tmp, "env.production"));
fs.writeFileSync(envFile, "MAIKI_MASTER_KEY=secret\nMAIKI_OFFSITE_REMOTE=old:x\nMAIKI_OFFSITE_REMOTE=\"b2maiki:maiki-backups/site1\"\nMAIKI_AGE_RECIPIENT='age1abc'\n");
r = sh(`echo "[$(env_value MAIKI_OFFSITE_REMOTE)] [$(env_value MAIKI_AGE_RECIPIENT)] [$(env_value MAIKI_NOT_SET)]"`, { ENV_FILE: envFile });
T("settings are read one line at a time", r.out.trim() === "[b2maiki:maiki-backups/site1] [age1abc] []", r.out);

// ---- free space before a backup (a backup that filled the disk stopped PostgreSQL on the test VM, 2026-12-30)
r = sh(`space_problem /tmp 102400 2097152 && echo REFUSED || echo ROOM`, { MAIKI_FREE_KB: String(3 * 1048576) });
T("a backup that leaves the reserve free may run", r.out.trim() === "ROOM", r.out);
r = sh(`space_problem /tmp 1048576 2097152 && echo REFUSED || echo ROOM`, { MAIKI_FREE_KB: String(2 * 1048576) });
T("one that would eat into the database's reserve is refused, with the sizes", /^not enough free space for a backup: it needs 1024 MB and 2048 MB must stay free for the database, but only 2048 MB is free\nREFUSED$/.test(r.out.trim()), r.out);
const backupSh = fs.readFileSync(path.join(DEPLOY, "backup.sh"), "utf8");
T("backup.sh checks the space before it copies anything", backupSh.indexOf("space_problem") > 0 && backupSh.indexOf("space_problem") < backupSh.indexOf("== Copying the database"));
const cleanBody = backupSh.slice(backupSh.indexOf("clean() {"), backupSh.indexOf("trap clean EXIT"));
T("...and a failed run deletes its half-made copy before anything else can fail", /set \+e\s*\n\s*rm -rf "\$tmp"/.test(cleanBody) && cleanBody.indexOf('rm -rf "$tmp"') < cleanBody.indexOf("status_write"));
T("the TV film library is left out unless MAIKI_BACKUP_MEDIA=1", /EXCLUDE\+=\(--exclude=\.\/uploads\/media\)/.test(backupSh) && /tar cf - "\$\{EXCLUDE\[@\]\}"/.test(backupSh));

// ---- status file and --health (the same checks backup.sh --health runs)
const S = posix(path.join(tmp, "status.json"));
const health = (now) => sh(`status_health "${S}"`, { MAIKI_NOW: now });
r = health("2026-12-22T03:00:00Z");
T("no status file: unhealthy", r.code === 1 && /No backup has run/.test(r.out), r.out);
sh(`status_write "${S}" ok=true at=2026-12-22T02:30:00Z lastGoodAt=2026-12-22T02:30:00Z file=/var/backups/maiki/maiki-a.tgz size=123456 tables=61 error= offsiteState=ok offsiteAt=2026-12-22T02:31:00Z offsiteRemote=fake:bucket offsiteError=`);
let parsed = null; try { parsed = JSON.parse(fs.readFileSync(S, "utf8")); } catch {}
T("the status file is valid JSON with numbers as numbers", parsed && parsed.ok === true && parsed.size === 123456 && parsed.tables === 61 && parsed.error === null, fs.readFileSync(S, "utf8"));
T("healthy an hour later", health("2026-12-22T03:30:00Z").code === 0);
r = health("2026-12-23T06:00:00Z");
T("27 hours later: unhealthy, with the age", r.code === 1 && /27 hours old/.test(r.out), r.out);
const BS = require("../lib/backupStatus");
T("the app reads the same file as ok", BS.fromStatusFile(parsed, Date.parse("2026-12-22T03:30:00Z")).state === "ok");

sh(`status_write "${S}" drillAt=2026-12-22T04:00:00Z drillResult=pass drillMinutes=23 drillBackup=maiki-a.tgz.age`);
sh(`status_write "${S}" ok=false at=2026-12-23T02:30:00Z error='failed while checking the copy (it did not match "the database") C:\\x'`);
parsed = JSON.parse(fs.readFileSync(S, "utf8"));
T("a failed run keeps the last good time and the last drill", parsed.ok === false && parsed.lastGoodAt === "2026-12-22T02:30:00Z" && parsed.drillResult === "pass" && parsed.drillMinutes === 23, JSON.stringify(parsed));
T("...and quotes and backslashes in the error survive", parsed.error === 'failed while checking the copy (it did not match "the database") C:\\x', parsed.error);
r = health("2026-12-23T03:00:00Z");
T("--health reports the failure", r.code === 1 && /last backup failed: failed while checking/.test(r.out), r.out);
T("the app shows it as failed", BS.fromStatusFile(parsed, Date.parse("2026-12-23T03:00:00Z")).state === "failed");
sh(`status_write "${S}" ok=false`); // carried over twice: still the same text, not escaped again
T("...and the text is not mangled when carried over again", JSON.parse(fs.readFileSync(S, "utf8")).error === parsed.error);

sh(`status_write "${S}" ok=true at=2026-12-24T02:30:00Z lastGoodAt=2026-12-24T02:30:00Z error= offsiteState=failed offsiteError="upload to daily/ failed"`);
r = health("2026-12-24T03:00:00Z");
T("a failed off-site copy is unhealthy", r.code === 1 && /off-site copy failed: upload to daily/.test(r.out), r.out);
sh(`status_write "${S}" offsiteState=ok offsiteAt=2026-12-22T02:31:00Z offsiteError=`);
r = health("2026-12-24T03:00:00Z");
T("an off-site copy two days old is unhealthy", r.code === 1 && /off-site copy is 48 hours old/.test(r.out), r.out);
sh(`status_write "${S}" offsiteState=off offsiteAt=`);
T("local-only backups that are recent are healthy", health("2026-12-24T03:00:00Z").code === 0);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
