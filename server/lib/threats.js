// Threat detection: watches what the audit trail records (and refused requests), recognises
// attack patterns, maps them to MITRE ATT&CK, links them into an attack path per source and
// answers back automatically when the pattern is clear (blocking the address for a while).
//
// Detectors run in-process on sliding windows, so they cost nothing per request. Alerts and
// blocks are stored, so they survive a restart and show on the Audit & security page.

const db = require("../db/connection");
const { id } = require("./ids");

const MIN = 60 * 1000;
const now = () => new Date().toISOString();
const iso = (v) => (v ? new Date(v).toISOString() : null);

// Kill-chain order (MITRE ATT&CK enterprise tactics, the ones this system can observe).
const STAGES = [
  { key: "reconnaissance", label: "Reconnaissance", id: "TA0043" },
  { key: "credential_access", label: "Credential access", id: "TA0006" },
  { key: "initial_access", label: "Initial access", id: "TA0001" },
  { key: "discovery", label: "Discovery", id: "TA0007" },
  { key: "privilege_escalation", label: "Privilege escalation", id: "TA0004" },
  { key: "persistence", label: "Persistence", id: "TA0003" },
  { key: "defense_evasion", label: "Defence evasion", id: "TA0005" },
  { key: "collection", label: "Collection", id: "TA0009" },
  { key: "impact", label: "Impact", id: "TA0040" },
];
const STAGE_INDEX = Object.fromEntries(STAGES.map((s, i) => [s.key, i]));
const SEVERITY_WEIGHT = { low: 5, medium: 15, high: 30, critical: 50 };
const SEVERITY_ORDER = ["low", "medium", "high", "critical"];

// What each kind of alert means. technique = ATT&CK technique ID and name.
const KINDS = {
  brute_force: { tactic: "credential_access", technique: "T1110.001", techniqueName: "Brute force: password guessing", severity: "high", title: "Password guessing on one account" },
  password_spray: { tactic: "credential_access", technique: "T1110.003", techniqueName: "Brute force: password spraying", severity: "high", title: "Password spraying across accounts" },
  guest_code_guessing: { tactic: "credential_access", technique: "T1110.001", techniqueName: "Brute force: password guessing", severity: "high", title: "Guessing guest room codes" },
  suspicious_login: { tactic: "initial_access", technique: "T1078", techniqueName: "Valid accounts", severity: "critical", title: "Sign-in succeeded after repeated failures" },
  new_device_privileged: { tactic: "initial_access", technique: "T1078", techniqueName: "Valid accounts", severity: "medium", title: "Privileged sign-in from a new device or address" },
  off_hours_admin: { tactic: "initial_access", technique: "T1078", techniqueName: "Valid accounts", severity: "low", title: "Admin sign-in at night (00:00–05:00 EAT)" },
  probing: { tactic: "reconnaissance", technique: "T1595", techniqueName: "Active scanning", severity: "medium", title: "Burst of refused requests (probing)" },
  rate_limited: { tactic: "reconnaissance", technique: "T1595", techniqueName: "Active scanning", severity: "low", title: "Request flood hit the rate limit" },
  cross_property: { tactic: "collection", technique: "T1213", techniqueName: "Data from information repositories", severity: "high", title: "Blocked a reach into another property's data" },
  ticket_enumeration: { tactic: "collection", technique: "T1213", techniqueName: "Data from information repositories", severity: "medium", title: "Opening tickets they have no access to" },
  privilege_change: { tactic: "privilege_escalation", technique: "T1098", techniqueName: "Account manipulation", severity: "medium", title: "Role permissions changed" },
  admin_created: { tactic: "persistence", technique: "T1136", techniqueName: "Create account", severity: "high", title: "New admin account created" },
  promoted_to_admin: { tactic: "privilege_escalation", technique: "T1098", techniqueName: "Account manipulation", severity: "high", title: "Account promoted to admin" },
  account_reenabled: { tactic: "persistence", technique: "T1098", techniqueName: "Account manipulation", severity: "low", title: "Switched-off account switched back on" },
  webhook_forgery: { tactic: "initial_access", technique: "T1190", techniqueName: "Exploit public-facing application", severity: "medium", title: "Forged or replayed payment callback" },
  honeypot: { tactic: "reconnaissance", technique: "T1595.003", techniqueName: "Active scanning: wordlist scanning", severity: "high", title: "Touched a trap path (scanner or attacker)" },
  canary_account: { tactic: "credential_access", technique: "T1078", techniqueName: "Valid accounts", severity: "critical", title: "Tried to sign in to a decoy account" },
  mass_failover: { tactic: "impact", technique: "T1489", techniqueName: "Service stop", severity: "medium", title: "Repeated manual internet failovers" },
  collector_clone: { tactic: "credential_access", technique: "T1552.001", techniqueName: "Unsecured credentials: credentials in files", severity: "high", title: "A second box is reporting with a property's network collector password" },
  cctv_blackout: { tactic: "defense_evasion", technique: "T1562", techniqueName: "Impair defenses", severity: "high", title: "Several CCTV cameras went offline together" },
};

// What usually comes next after the furthest stage reached, and what to do about it.
const NEXT = {
  reconnaissance: { next: "credential_access", advice: "Watch for password guessing from this address. Block it if the probing continues." },
  credential_access: { next: "initial_access", advice: "Block the address, and check the targeted accounts. Reset their passwords if a sign-in got through." },
  initial_access: { next: "discovery", advice: "Confirm with the account owner that it was them. If not, switch the account off and reset its password and 2-step." },
  discovery: { next: "privilege_escalation", advice: "Switch off the account doing the probing and review what it opened." },
  privilege_escalation: { next: "persistence", advice: "Review Roles & access and the admin list now. Undo any change nobody can explain." },
  persistence: { next: "collection", advice: "Remove unknown accounts, and reset passwords for every admin." },
  collection: { next: "impact", advice: "Switch off the account and check what data was viewed in the audit trail." },
  impact: { next: null, advice: "Contain now: switch off the account, block the address and restore service." },
};

// Thresholds (windows in minutes).
const T = {
  bruteForce: { n: 5, win: 10 },
  spray: { accounts: 3, win: 10 },
  guestGuess: { n: 5, win: 10 },
  probing: { n: 10, win: 5 },
  enumeration: { n: 5, win: 10 },
  failAfterLogin: { n: 3, win: 30 },
  failover: { n: 3, win: 30 },
  blockMinutes: 30,
};

// Never block the server's own address, or the operator locks themselves out of the console.
const NEVER_BLOCK = new Set(["127.0.0.1", "::1", "localhost"]);
// MAIKI_NEVER_BLOCK: addresses the detectors never block by themselves (alerts and account lockouts still apply; an admin
// can still block them by hand). Addresses and ranges, comma-separated ("192.168.1.0/24, 41.90.1.2"), or "private"
// for every private-network address: the owner's own PC on a test VM, whose address changes with each restart.
const net = require("net");
const ipType = (v) => (net.isIP(v) === 6 ? "ipv6" : net.isIP(v) === 4 ? "ipv4" : null);
const exemptList = (() => {
  const list = new net.BlockList();
  let any = false;
  for (const raw of String(process.env.MAIKI_NEVER_BLOCK || "").split(",").map((x) => x.trim()).filter(Boolean)) {
    if (raw === "private") {
      for (const [a, p, t] of [["10.0.0.0", 8, "ipv4"], ["172.16.0.0", 12, "ipv4"], ["192.168.0.0", 16, "ipv4"], ["fc00::", 7, "ipv6"]]) list.addSubnet(a, p, t);
      any = true; continue;
    }
    const [a, p] = raw.split("/"), type = ipType(a);
    if (!type || (p !== undefined && !(/^\d+$/.test(p) && Number(p) <= (type === "ipv4" ? 32 : 128)))) { console.warn(`[threats] MAIKI_NEVER_BLOCK: "${raw}" is not an address or range; ignored`); continue; }
    if (p === undefined) list.addAddress(a, type); else list.addSubnet(a, Number(p), type);
    any = true;
  }
  return any ? list : null;
})();
function exempt(ip) {
  const v = String(ip || "").replace(/^::ffff:/, ""), type = ipType(v);
  return !!exemptList && !!type && exemptList.check(v, type);
}

// ---------------------------------------------------------------- sliding windows
const windows = new Map(); // key -> [{t, v}]
function push(key, v, winMin) {
  const t = Date.now(), cut = t - winMin * MIN;
  const arr = (windows.get(key) || []).filter((e) => e.t >= cut);
  arr.push({ t, v });
  windows.set(key, arr);
  if (windows.size > 20000) for (const k of windows.keys()) { windows.delete(k); if (windows.size < 15000) break; } // bounded memory
  return arr;
}
function peek(key, winMin) {
  const cut = Date.now() - winMin * MIN;
  return (windows.get(key) || []).filter((e) => e.t >= cut);
}

// ---------------------------------------------------------------- blocks
const blocked = new Map(); // ip -> { reason, expiresAt (ms or null) }
async function loadBlocks() {
  blocked.clear();
  const rows = await db.all("SELECT ip, reason, expires_at, auto FROM blocked_ips");
  for (const r of rows) {
    const exp = r.expires_at ? new Date(r.expires_at).getTime() : null;
    if (exp && exp < Date.now()) continue;
    if (Number(r.auto) === 1 && exempt(r.ip)) continue; // made before the address was exempted
    blocked.set(r.ip, { reason: r.reason, expiresAt: exp });
  }
}
/** When the block on this address ends (ISO), or null if it lasts until an admin lifts it. */
function blockedUntil(ip) {
  const b = blocked.get(ip);
  return b && b.expiresAt ? new Date(b.expiresAt).toISOString() : null;
}
function isBlocked(ip) {
  if (!ip) return false;
  const b = blocked.get(ip);
  if (!b) return false;
  if (b.expiresAt && b.expiresAt < Date.now()) { blocked.delete(ip); return false; }
  return true;
}
async function block(ip, { reason, by = null, minutes = null, auto = false }) {
  if (!ip || NEVER_BLOCK.has(ip)) return false;
  const expires = minutes ? new Date(Date.now() + minutes * MIN).toISOString() : null;
  blocked.set(ip, { reason, expiresAt: expires ? new Date(expires).getTime() : null }); // at once: a scanner's next requests do not wait for the database
  await db.run("DELETE FROM blocked_ips WHERE ip = ?", [ip]);
  await db.run("INSERT INTO blocked_ips (ip, reason, blocked_by, auto, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
    [ip, reason, by, auto ? 1 : 0, now(), expires]);
  return true;
}
async function unblock(ip) {
  const r = await db.run("DELETE FROM blocked_ips WHERE ip = ?", [ip]);
  blocked.delete(ip);
  return r.changes > 0;
}
async function listBlocks() {
  const rows = await db.all(
    `SELECT b.*, u.name AS blocked_by_name FROM blocked_ips b LEFT JOIN users u ON u.id = b.blocked_by ORDER BY b.created_at DESC`);
  return rows
    .filter((r) => !r.expires_at || new Date(r.expires_at).getTime() > Date.now())
    .map((r) => ({ ip: r.ip, reason: r.reason, auto: !!r.auto, blockedBy: r.blocked_by_name || (r.auto ? "Automatic" : r.blocked_by), createdAt: iso(r.created_at), expiresAt: iso(r.expires_at) }));
}

// ---------------------------------------------------------------- alerts
// One open alert per kind + source; repeats raise the count instead of flooding the list.
async function raise(kind, { ip = null, actorId = null, detail = {}, severity } = {}) {
  const k = KINDS[kind];
  const sev = severity || k.severity;
  const since = new Date(Date.now() - 60 * MIN).toISOString();
  const existing = await db.get(
    `SELECT * FROM security_alerts WHERE kind = ? AND status <> 'resolved' AND last_seen >= ?
       AND COALESCE(ip, '') = ? AND COALESCE(actor_id, '') = ? ORDER BY last_seen DESC LIMIT 1`,
    [kind, since, ip || "", actorId || ""]);
  if (existing) {
    const higher = SEVERITY_ORDER.indexOf(sev) > SEVERITY_ORDER.indexOf(existing.severity) ? sev : existing.severity;
    await db.run("UPDATE security_alerts SET count = count + 1, last_seen = ?, severity = ?, detail = ? WHERE id = ?",
      [now(), higher, JSON.stringify(detail), existing.id]);
    return { id: existing.id, repeated: true };
  }
  const alertId = id("sec");
  await db.run(
    `INSERT INTO security_alerts (id, kind, severity, tactic, technique, title, detail, ip, actor_id, count, first_seen, last_seen, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'open')`,
    [alertId, kind, sev, k.tactic, k.technique, k.title, JSON.stringify(detail), ip, actorId, now(), now()]);
  console.warn(`[threat] ${sev.toUpperCase()} ${kind} ip=${ip || "-"} actor=${actorId || "-"}`);
  if (sev === "high" || sev === "critical") {
    // The super admins hear about serious new alerts in their inbox (not about repeats of an open one).
    try {
      const supers = (await db.all("SELECT id FROM users WHERE role = 'admin' AND property_id IS NULL AND disabled_at IS NULL")).map((r) => r.id);
      await require("./inbox").add(supers, { kind: "security_alert", title: `Security: ${k.title}${ip ? ` (from ${ip})` : ""}`, link: "#/audit", dedupeKey: "sec:" + alertId });
    } catch (e) { console.error("[threat] inbox:", e.message); }
  }
  return { id: alertId, repeated: false };
}

// Risk-based re-check: a flagged sign-in (a success after repeated failures, a privileged sign-in from an unknown
// device and address) means the session may be someone else's. From now on every change from the account needs the
// password and the authenticator code again (lib/auth.js answers 428 step_up_required; the apps ask "Confirm it's you").
// Reading still works, so the real person is never locked out. Audited; the person is told in their inbox.
async function requireRecheck(actorId, why, ip) {
  if (!actorId) return;
  try {
    const u = await db.get("SELECT id, role, property_id FROM users WHERE id = ?", [actorId]);
    if (!u || u.role === "guest") return;
    const at = new Date();
    await db.run("UPDATE users SET verify_after = ? WHERE id = ?", [at.toISOString(), u.id]);
    require("./userstate").set(u.id, { verifyAfter: at.getTime() });
    await require("../db/repository").audit("system", "auth.recheck_required", { userId: u.id, reason: why, ip: ip || null });
    // the detectors run before the request has a property scope: write the notice as the system (row-level security)
    await require("./tenant").system(() => require("./inbox").add([u.id], { propertyId: u.property_id, kind: "security", title: "Unusual sign-in: confirm it's you",
      body: "We noticed an unusual sign-in on your account, so changes need your password (and authenticator code) again. If it was not you, change your password now and tell your admin." }));
  } catch (e) { console.error("[threat] recheck:", e.message); }
}

async function autoBlock(ip, why) {
  if (!ip || NEVER_BLOCK.has(ip) || exempt(ip) || isBlocked(ip)) return;
  if (await block(ip, { reason: why, minutes: T.blockMinutes, auto: true })) {
    // Written straight to the audit table (not through repo.audit) so it can't loop back here.
    await require("./auditchain").append({ id: id("audit"), actor_id: "system", action: "security.auto_block",
      details: JSON.stringify({ ip, why, minutes: T.blockMinutes }), timestamp: now(), actor_name: "System", actor_role: "system", ip });
  }
}

// ---------------------------------------------------------------- detectors
const PRIVILEGED = new Set(["admin", "manager"]);
function eatHour(d = new Date()) { return (d.getUTCHours() + 3) % 24; } // East Africa Time, no daylight saving

/** Called after every audit entry. entry: { actorId, action, details, actorRole, ip, deviceId }. */
async function observe(e) {
  if (!e || !e.action || e.action.startsWith("security.")) return;
  const ip = e.ip || null, who = e.actorId || null, d = e.details || {};
  switch (e.action) {
    case "auth.failed":
    case "auth.blocked": {
      // Decoy accounts nobody real uses: any attempt on them is an attacker working a username list.
      if (CANARY.has(String(who || "").toLowerCase())) {
        await raise("canary_account", { ip, actorId: who, detail: { account: who } });
        await autoBlock(ip, "sign-in attempt on a decoy account");
      }
      const perAccount = push(`fail:acct:${who}`, ip, T.bruteForce.win);
      if (ip) push(`fail:ip:${ip}`, who, T.failAfterLogin.win);
      if (perAccount.length >= T.bruteForce.n) await raise("brute_force", { ip, actorId: who, detail: { attempts: perAccount.length, windowMinutes: T.bruteForce.win } });
      if (ip) {
        const accounts = new Set(peek(`fail:ip:${ip}`, T.spray.win).map((x) => x.v));
        if (accounts.size >= T.spray.accounts) {
          await raise("password_spray", { ip, detail: { accounts: accounts.size, windowMinutes: T.spray.win } });
          await autoBlock(ip, "password spraying");
        }
      }
      break;
    }
    case "guest.session_failed": {
      const key = ip ? `gfail:ip:${ip}` : `gfail:room:${who}`;
      const hits = push(key, who, T.guestGuess.win);
      if (hits.length >= T.guestGuess.n) {
        await raise("guest_code_guessing", { ip, detail: { attempts: hits.length, windowMinutes: T.guestGuess.win } });
        await autoBlock(ip, "guessing guest codes");
      }
      break;
    }
    case "auth.login": {
      // A success right after a run of failures (same address or same account) may be a guessed password.
      const fromIp = ip ? peek(`fail:ip:${ip}`, T.failAfterLogin.win).length : 0;
      const onAcct = peek(`fail:acct:${who}`, T.failAfterLogin.win).length;
      if (Math.max(fromIp, onAcct) >= T.failAfterLogin.n) {
        await raise("suspicious_login", { ip, actorId: who, detail: { failuresBefore: Math.max(fromIp, onAcct) } });
        await requireRecheck(who, "suspicious_login", ip);
      }
      if (PRIVILEGED.has(e.actorRole)) {
        const prev = await db.all(
          "SELECT ip, device_id FROM audit_log WHERE actor_id = ? AND action = 'auth.login' ORDER BY timestamp DESC LIMIT 200", [who]);
        const earlier = prev.slice(1); // the row just written is this sign-in
        if (earlier.length) {
          const knownIp = !ip || earlier.some((r) => r.ip === ip);
          const knownDevice = !e.deviceId || earlier.some((r) => r.device_id === e.deviceId);
          if (!knownIp && !knownDevice) {
            await raise("new_device_privileged", { ip, actorId: who, detail: { role: e.actorRole, device: e.device || null } });
            await requireRecheck(who, "new_device_privileged", ip);
          }
        }
        if (e.actorRole === "admin" && eatHour() < 5) await raise("off_hours_admin", { ip, actorId: who, detail: { hourEAT: eatHour() } });
      }
      break;
    }
    case "ticket.access_denied": {
      const hits = push(`deny:ticket:${who}`, d.ticketId, T.enumeration.win);
      if (new Set(hits.map((x) => x.v)).size >= T.enumeration.n) await raise("ticket_enumeration", { ip, actorId: who, detail: { tickets: hits.length } });
      break;
    }
    case "access.granted":
    case "access.revoked":
    case "access.reset":
      await raise("privilege_change", { ip, actorId: who, detail: { action: e.action, ...d } });
      break;
    case "user.created":
      if (d.role === "admin") await raise("admin_created", { ip, actorId: who, detail: { userId: d.userId } });
      break;
    case "user.updated": {
      const to = d.role && typeof d.role === "object" ? d.role.to : null;
      if (to === "admin") await raise("promoted_to_admin", { ip, actorId: who, detail: { userId: d.userId } });
      break;
    }
    case "user.enabled":
      await raise("account_reenabled", { ip, actorId: who, detail: { userId: d.userId } });
      break;
    case "webhook.rejected":
      await raise("webhook_forgery", { ip, detail: { why: d.why || d.reason || null } });
      break;
    case "network.failover": {
      if (d.trigger === "auto" || d.mode === "auto") break;
      const hits = push(`failover:${who}`, 1, T.failover.win);
      if (hits.length >= T.failover.n) await raise("mass_failover", { ip, actorId: who, detail: { switches: hits.length } });
      break;
    }
  }
}

// ---------------------------------------------------------------- traps
// Paths no real user or app of ours ever asks for: only scanners and attackers do.
const HONEYPOTS = ["/.env", "/.git/config", "/.git/HEAD", "/wp-login.php", "/wp-admin", "/xmlrpc.php", "/admin.php", "/phpmyadmin",
  "/pma", "/server-status", "/.aws/credentials", "/config.json", "/v1/admin/debug", "/v1/admin/config", "/backup.sql", "/.DS_Store"];
const CANARY = new Set(["u_root", "root", "administrator", "u_sysadmin", "u_backup_admin", "sa", "superuser"]);
function isHoneypot(pathname) {
  const p = String(pathname || "").toLowerCase().replace(/\/+$/, "");
  return HONEYPOTS.some((h) => p === h || p.startsWith(h + "/"));
}
async function honeypot(ip, pathname) {
  const blocking = autoBlock(ip, "touched a trap path");
  await Promise.all([blocking, raise("honeypot", { ip, detail: { path: String(pathname).slice(0, 120) } })]);
}

/** Called by the server when a request is refused (401/403) or throttled (429). */
async function refused(ip, status, actorId) {
  if (!ip) return;
  if (status === 429) { await raise("rate_limited", { ip, actorId }); return; }
  const hits = push(`refused:${ip}`, status, T.probing.win);
  if (hits.length >= T.probing.n) await raise("probing", { ip, actorId, detail: { refused: hits.length, windowMinutes: T.probing.win } });
}

// ---------------------------------------------------------------- analysis
function shapeAlert(r) {
  let detail = {}; try { detail = JSON.parse(r.detail || "{}"); } catch { /* keep empty */ }
  const k = KINDS[r.kind] || {};
  const stage = STAGES[STAGE_INDEX[r.tactic]] || {};
  return {
    id: r.id, kind: r.kind, severity: r.severity, title: r.title,
    tactic: r.tactic, tacticLabel: stage.label || r.tactic, tacticId: stage.id || null,
    technique: r.technique, techniqueName: k.techniqueName || null,
    detail, ip: r.ip, actorId: r.actor_id, actorName: r.actor_name || null, count: Number(r.count),
    firstSeen: iso(r.first_seen), lastSeen: iso(r.last_seen), status: r.status,
    handledBy: r.handled_by_name || r.handled_by || null, handledAt: iso(r.handled_at),
  };
}

/** Links alerts by source (address, else account) into attack paths along the kill chain. */
function buildPaths(alerts) {
  const bySource = new Map();
  for (const a of alerts) {
    if (a.status === "resolved") continue;
    const key = a.ip ? `ip:${a.ip}` : `actor:${a.actorId || "unknown"}`;
    if (!bySource.has(key)) bySource.set(key, []);
    bySource.get(key).push(a);
  }
  // An account touched from an address joins that address's path (e.g. sprayed, then signed in).
  const paths = [];
  for (const [key, list] of bySource) {
    const stagesHit = [...new Set(list.map((a) => a.tactic))].sort((x, y) => STAGE_INDEX[x] - STAGE_INDEX[y]);
    const furthest = stagesHit[stagesHit.length - 1];
    const base = list.reduce((s, a) => s + SEVERITY_WEIGHT[a.severity] * Math.min(3, 1 + Math.log10(a.count)), 0);
    const score = Math.min(100, Math.round(base * (1 + 0.35 * (stagesHit.length - 1)) * (1 + STAGE_INDEX[furthest] * 0.08)));
    const nx = NEXT[furthest] || {};
    const accounts = [...new Set(list.map((a) => a.actorName || a.actorId).filter(Boolean))];
    paths.push({
      source: key.startsWith("ip:") ? { type: "ip", value: key.slice(3) } : { type: "account", value: key.slice(6) },
      accounts,
      stages: STAGES.map((s) => ({ key: s.key, label: s.label, id: s.id, hit: stagesHit.includes(s.key), alerts: list.filter((a) => a.tactic === s.key).length })),
      reached: STAGES[STAGE_INDEX[furthest]].label,
      likelyNext: nx.next ? STAGES[STAGE_INDEX[nx.next]].label : null,
      advice: nx.advice || null,
      score, level: levelOf(score),
      alertIds: list.map((a) => a.id),
      blocked: key.startsWith("ip:") ? isBlocked(key.slice(3)) : false,
      lastSeen: list.map((a) => a.lastSeen).sort().pop(),
    });
  }
  return paths.sort((a, b) => b.score - a.score);
}
function levelOf(score) { return score >= 80 ? "critical" : score >= 50 ? "high" : score >= 20 ? "elevated" : "low"; }

async function overview({ hours = 72 } = {}) {
  const since = new Date(Date.now() - hours * 60 * MIN).toISOString();
  const rows = await db.all(
    `SELECT s.*, u.name AS actor_name, h.name AS handled_by_name FROM security_alerts s
       LEFT JOIN users u ON u.id = s.actor_id LEFT JOIN users h ON h.id = s.handled_by
      WHERE s.last_seen >= ? OR s.status = 'open' ORDER BY s.last_seen DESC LIMIT 300`, [since]);
  const alerts = rows.map(shapeAlert);
  const paths = buildPaths(alerts.filter((a) => a.status === "open" || a.status === "acknowledged"));
  const score = paths.length ? paths[0].score : 0;
  const open = alerts.filter((a) => a.status === "open");
  return {
    level: levelOf(score), score,
    counts: {
      open: open.length,
      critical: open.filter((a) => a.severity === "critical").length,
      high: open.filter((a) => a.severity === "high").length,
      blocked: (await listBlocks()).length,
    },
    paths, alerts, blocked: await listBlocks(),
    stages: STAGES,
  };
}

async function setStatus(alertId, status, by) {
  const r = await db.run("UPDATE security_alerts SET status = ?, handled_by = ?, handled_at = ? WHERE id = ?",
    [status, status === "open" ? null : by, status === "open" ? null : now(), alertId]);
  return r.changes > 0;
}

function _reset() { windows.clear(); } // tests

module.exports = { honeypot, isHoneypot, HONEYPOTS, CANARY, observe, refused, isBlocked, blockedUntil, exempt, block, unblock, loadBlocks, listBlocks, raise, overview, setStatus, buildPaths, levelOf, KINDS, STAGES, NEVER_BLOCK, T, _reset };
