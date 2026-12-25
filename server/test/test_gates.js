// Security gates: the settings preflight (scripts/preflight.js, lib/production.js) and the live check
// (scripts/check-live.js) against the real app, behind a local HTTPS proxy set up like Caddy (private test certificate).
// Usage: node --no-warnings test/test_gates.js     (needs openssl on the PATH for the certificates; Git for Windows has it)
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), https = require("https");
const { spawn, spawnSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4476, TLS_PORT = 4477;
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x && !c ? "  " + x : ""}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maiki-gates-"));
const node = (args, env = {}) => spawnSync(process.execPath, ["--no-warnings", ...args], { encoding: "utf8", env: { ...process.env, ...env } });
// the HTTPS proxy runs in this process, so the live check must not block it while it runs
const nodeAsync = (args, env = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, ["--no-warnings", ...args], { env: { ...process.env, ...env } });
  let stdout = ""; c.stdout.on("data", (d) => (stdout += d)); c.stderr.on("data", (d) => (stdout += d));
  const kill = setTimeout(() => c.kill("SIGKILL"), 60000);
  c.on("close", (status) => { clearTimeout(kill); resolve({ status, stdout }); });
});
const write = (name, text) => { const f = path.join(tmp, name); fs.writeFileSync(f, text); return f; };

const SECRET = "Qm9vbXRvd24tMTk4My1yYWluLW9uLXRoZS1yb29mLXNoYWRvdw", MASTER = "dGhpcy1pcy1hbm90aGVyLWxvbmctcmFuZG9tLWtleS0yMDI2LXg";
const good = [
  "NODE_ENV=production", "MAIKI_DOMAIN=maiki.co.ke", "MAIKI_TRUST_PROXY=1", "DB_DRIVER=postgres",
  "DATABASE_URL=postgresql://maiki_app:pw@db:5432/maiki?sslmode=disable", `MAIKI_SESSION_SECRET=${SECRET}`, `MAIKI_MASTER_KEY="${MASTER}"`,
  "MAIKI_DEV_LOGIN=0", "MAIKI_OFFSITE_REMOTE=b2:bucket/site1", "MAIKI_AGE_RECIPIENT=age1qqqq",
  "MAIKI_SMTP_HOST=smtp.example.net", "MAIKI_MAIL_FROM=no-reply@maiki.co.ke", "MAIKI_SMTP_USER=no-reply@maiki.co.ke", "MAIKI_SMTP_PASSWORD=pw", "# a comment", "",
].join("\n");

(async () => {
  // ---------------------------------------------------------------- preflight
  let r = node(["scripts/preflight.js", path.join(ROOT, "..", "deploy", ".env.production.example")]);
  T("the example settings file is refused: its secrets are empty", r.status === 1 && /PROBLEM\s+MAIKI_SESSION_SECRET/.test(r.stdout) && /PROBLEM\s+MAIKI_MASTER_KEY/.test(r.stdout), r.stdout.slice(0, 300));
  T("...and the example domain, missing off-site copies and missing email are warned about", /warning\s+MAIKI_DOMAIN/.test(r.stdout) && /off-site backups/.test(r.stdout) && /email is not set up/.test(r.stdout));
  r = node(["scripts/preflight.js", write("good.env", good)]);
  T("a complete settings file passes with no warnings", r.status === 0 && /No problems, no warnings/.test(r.stdout), r.stdout);
  T("the preflight never prints a secret", !r.stdout.includes(SECRET) && !r.stdout.includes(MASTER));
  r = node(["scripts/preflight.js", write("demo.env", good + "\nMAIKI_DEV_LOGIN=1\nMAIKI_SEED=demo\n")]);
  T("demo sign-in or the demo data (last value wins) are problems", r.status === 1 && /MAIKI_DEV_LOGIN=1/.test(r.stdout) && /MAIKI_SEED=demo/.test(r.stdout));
  r = node(["scripts/preflight.js", write("sqlite.env", good.replace("DB_DRIVER=postgres", "DB_DRIVER=sqlite"))]);
  T("the single-file database is a problem", r.status === 1 && /PostgreSQL/.test(r.stdout));
  const risky = good.replace("MAIKI_TRUST_PROXY=1", "MAIKI_TRUST_PROXY=0").replace("@db:5432", "@10.0.0.9:5432") + "\nMAIKI_NEVER_BLOCK=private\n";
  r = node(["scripts/preflight.js", write("risky.env", risky)]);
  T("risky but legal settings are warnings, not problems", r.status === 0 && /MAIKI_TRUST_PROXY/.test(r.stdout) && /sslmode=require/.test(r.stdout) && /MAIKI_NEVER_BLOCK=private/.test(r.stdout), r.stdout);
  T("--strict turns warnings into a failure", node(["scripts/preflight.js", path.join(tmp, "risky.env"), "--strict"]).status === 2);
  r = node(["scripts/preflight.js", write("weak.env", good.replace(SECRET, "x".repeat(40)) + `\nMAIKI_MASTER_KEY=${SECRET}\n`)]);
  T("made-up or repeated keys are warned about", /MAIKI_SESSION_SECRET looks made up/.test(r.stdout) && !/are the same/.test(r.stdout) && r.status === 0, r.stdout);
  r = node(["scripts/preflight.js", write("same.env", good + `\nMAIKI_MASTER_KEY=${SECRET}\n`)]);
  T("the same value for both keys is warned about", /are the same/.test(r.stdout));
  r = node(["scripts/preflight.js", write("crlf.env", good.replace(/\n/g, "\r\n"))]);
  T("Windows line endings in the file are pointed out", /Windows line endings/.test(r.stdout) && r.status === 0);
  T("the server refuses to start on the same problems (one list for both)", require("../lib/production").problems({ NODE_ENV: "production" }).length === 3 && require("../lib/production").problems({}).length === 0
    && /require\("\.\/lib\/production"\)/.test(fs.readFileSync(path.join(ROOT, "server.js"), "utf8")));

  // ---------------------------------------------------------------- the live check, against the real app
  const FIX = TD.fresh("test_gates");
  const srv = spawn(process.execPath, ["--no-warnings", "server.js"], { env: { ...process.env, ...FIX, PORT: String(PORT), MAIKI_DEV_LOGIN: "1" }, cwd: ROOT, stdio: "ignore" });
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  r = await nodeAsync(["scripts/check-live.js", `http://localhost:${PORT}`, "--http"]);
  T("the app passes the header checks on plain http (local)", r.status === 0 && /all checks passed/.test(r.stdout), r.stdout.split("\n").filter((l) => /FAIL/.test(l)).join(" | "));

  const openssl = spawnSync("openssl", ["version"], { encoding: "utf8" });
  if (openssl.status !== 0) { T("openssl is available for the HTTPS checks", false, "install openssl (Git for Windows includes it)"); }
  else {
    // a private test CA and two server certificates for localhost: one for a year, one about to run out
    const ssl = (...a) => spawnSync("openssl", a, { cwd: tmp, encoding: "utf8", input: "", timeout: 60000 });
    ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "30", "-subj", "/CN=Maiki test CA");
    fs.writeFileSync(path.join(tmp, "san.ext"), "subjectAltName=DNS:localhost\nbasicConstraints=CA:FALSE\n");
    for (const [name, days] of [["long", 365], ["short", 5]]) {
      ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", "/CN=localhost");
      ssl("x509", "-req", "-in", `${name}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", `${name}.pem`, "-days", String(days), "-extfile", "san.ext");
    }
    // like Caddy: HTTPS in front, the visitor's address and https passed on, TLS 1.2 and newer only
    const proxy = (name) => https.createServer({ key: fs.readFileSync(path.join(tmp, `${name}.key`)), cert: fs.readFileSync(path.join(tmp, `${name}.pem`)), minVersion: "TLSv1.2" }, (req, res) => {
      const up = http.request({ host: "127.0.0.1", port: PORT, path: req.url, method: req.method, headers: { ...req.headers, "x-forwarded-for": req.socket.remoteAddress.replace(/^::ffff:/, ""), "x-forwarded-proto": "https" } }, (u) => { res.writeHead(u.statusCode, u.headers); u.pipe(res); });
      up.on("error", () => { res.statusCode = 502; res.end(); }); req.pipe(up);
    });
    const CA = { MAIKI_CHECK_CA: path.join(tmp, "ca.pem") };
    let p = proxy("long"); await new Promise((ok) => p.listen(TLS_PORT, ok));
    r = await nodeAsync(["scripts/check-live.js", `https://localhost:${TLS_PORT}`], CA);
    T("behind HTTPS: trusted certificate, TLS 1.2+, old TLS refused, HSTS and every header", r.status === 0 && /PASS\s+TLS 1.0 and 1.1 are refused/.test(r.stdout) && /PASS\s+\/v1\/health: HSTS/.test(r.stdout), r.stdout.split("\n").filter((l) => /FAIL/.test(l)).join(" | "));
    r = await nodeAsync(["scripts/check-live.js", `https://localhost:${TLS_PORT}`]);
    T("a certificate nobody trusts fails the check", r.status === 1 && /FAIL\s+the certificate is valid for this name and trusted/.test(r.stdout));
    await new Promise((ok) => p.close(ok));
    p = proxy("short"); await new Promise((ok) => p.listen(TLS_PORT, ok));
    r = await nodeAsync(["scripts/check-live.js", `https://localhost:${TLS_PORT}`], CA);
    T("a certificate about to run out fails the check (renewal is not working)", r.status === 1 && /FAIL\s+the certificate has 14\+ days left/.test(r.stdout), r.stdout.slice(0, 300));
    await new Promise((ok) => p.close(ok));
    r = await nodeAsync(["scripts/check-live.js", `http://localhost:${PORT}`], CA);
    T("a plain-http address fails when https is expected", r.status === 1 && /FAIL\s+the address uses https/.test(r.stdout));
  }
  srv.kill("SIGKILL");
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_gates");
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
