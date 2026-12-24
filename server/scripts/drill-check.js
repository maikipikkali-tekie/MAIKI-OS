// Smoke checks for a restored copy: run by deploy/drill.sh inside the throwaway app container, next to the app it
// started (never against production). Prints one JSON line and exits 1 if anything is wrong.
//   - the app answers /v1/health
//   - MAIKI_MASTER_KEY opens every stored authenticator secret (without it, nobody's authenticator works)
//   - every ticket photo, uploaded media file and saved camera frame the database names is there, with its hash
//   - a summary per property (rooms, open tickets, invoices and their total) for the drill log
const port = Number(process.env.DRILL_PORT || process.env.PORT || 4000);
const db = require("../db/connection");
const tenant = require("../lib/tenant");
const files = require("../lib/filestore");

async function healthy(deadline) {
  for (;;) {
    try { const r = await fetch(`http://127.0.0.1:${port}/v1/health`, { signal: AbortSignal.timeout(3000) }); if (r.ok) return true; } catch { /* still starting */ }
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function main() {
  const out = { ok: false, problems: [] };
  out.health = await healthy(Date.now() + Number(process.env.DRILL_WAIT_MS || 180000));
  if (!out.health) out.problems.push("the app did not answer /v1/health");
  await tenant.system(async () => {
    const S = require("../lib/secrets");
    const secrets = await db.all("SELECT user_id, secret_enc FROM user_mfa");
    let opened = 0;
    for (const r of secrets) { try { S.open(r.secret_enc); opened++; } catch { /* counted below */ } }
    out.authenticators = { stored: secrets.length, opened };
    if (opened !== secrets.length) out.problems.push(`MAIKI_MASTER_KEY opens ${opened} of ${secrets.length} authenticator secrets: it is not this backup's key`);

    const wanted = [
      ...(await db.all("SELECT storage_key AS k, sha256 AS h FROM attachments WHERE storage_key IS NOT NULL")),
      ...(await db.all("SELECT DISTINCT file_ref AS k, sha256 AS h FROM media_items WHERE source = 'upload'").catch(() => [])),
      ...(await db.all("SELECT DISTINCT frame_key AS k, frame_sha AS h FROM camera_events WHERE frame_key IS NOT NULL").catch(() => [])),
    ];
    const missing = [];
    for (const f of wanted) if (!(await files.get(f.k, f.h))) missing.push(f.k);
    out.files = { expected: wanted.length, missing: missing.length, firstMissing: missing.slice(0, 5) };
    if (missing.length) out.problems.push(`${missing.length} of ${wanted.length} stored files are missing or damaged`);

    out.properties = await db.all(`SELECT p.id, p.name,
        (SELECT COUNT(*) FROM rooms r WHERE r.property_id = p.id) AS rooms,
        (SELECT COUNT(*) FROM tickets t WHERE t.property_id = p.id AND t.status NOT IN ('resolved','closed','cancelled')) AS open_tickets,
        (SELECT COUNT(*) FROM invoices i WHERE i.property_id = p.id) AS invoices,
        (SELECT COALESCE(SUM(i.amount), 0) FROM invoices i WHERE i.property_id = p.id AND i.status <> 'void') AS invoiced_kes
      FROM properties p ORDER BY p.name`);
    if (!out.properties.length) out.problems.push("the restored database holds no properties");
  });
  out.ok = !out.problems.length;
  console.log(JSON.stringify(out));
  process.exit(out.ok ? 0 : 1);
}
main().catch((e) => { console.log(JSON.stringify({ ok: false, problems: [e.message] })); process.exit(1); });
