// Audit & security (admins): every sensitive action with when, who, what and from which machine.
// Filters run on the server (text, person, period); category and "alerts only" narrow what is loaded.
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle, ChevronDown, Cpu, Download, Fingerprint, KeyRound, Monitor, RefreshCw, Search, ShieldAlert,
  ShieldCheck, Smartphone, Tablet, UserRound, Users, X,
} from "lucide-react";
import { errText, get } from "../../api/client";
import { useToast } from "../../components/toast";
import type { AuditEntry } from "../../api/types";
import { Button, Card, Empty, Input, LoadError, Loading, PageHeader, StatusPill } from "../../components/ui";
import { useAsync } from "../../hooks";
import { ago, cx, initials } from "../../lib/format";
import { usePortal } from "./context";
import { ThreatPanel } from "./ThreatPanel";

// ---------------------------------------------------------------- what the actions mean
const LABELS: Record<string, string> = {
  "auth.login": "Signed in",
  "auth.failed": "Failed sign-in",
  "auth.locked": "Account locked after failed sign-ins",
  "auth.blocked": "Sign-in tried while account locked",
  "auth.password_changed": "Changed their password",
  "auth.mfa_enroll_started": "Started two-step sign-in setup",
  "auth.mfa_enrolled": "Turned on two-step sign-in",
  "auth.mfa_reset": "Reset someone's authenticator",
  "auth.password_reset": "Issued a temporary password",
  "auth.step_up": "Confirmed it's them (password re-entered)",
  "auth.signout_all": "Signed out on every device",
  "ticket.create": "Raised a ticket",
  "ticket.comment": "Replied on a ticket",
  "ticket.internal_note": "Added an internal note",
  "ticket.assign": "Assigned a ticket",
  "ticket.status": "Changed ticket status",
  "ticket.escalate": "Escalated a ticket",
  "ticket.auto_escalate": "Ticket escalated automatically",
  "ticket.priority": "Changed ticket priority",
  "ticket.reopen": "Reopened a ticket",
  "ticket.sla_breach": "Ticket missed its deadline",
  "ticket.access_denied": "Tried to open a ticket without access",
  "guest.code_issued": "Issued a guest room code",
  "guest.code_revoked": "Revoked a guest room code",
  "guest.session": "Guest opened their room page",
  "guest.session_failed": "Wrong guest room code",
  "maintenance.create": "Logged a maintenance job",
  "maintenance.assign": "Assigned a maintenance job",
  "maintenance.resolve": "Resolved a maintenance job",
  "facility.status": "Changed a facility's status",
  "network.failover": "Switched the internet link",
  "network.auto_failover": "Internet switched automatically",
  "notify.settings_changed": "Changed their alert settings",
  "invoice.create": "Created an invoice",
  "payment.initiate": "Started a payment",
  "payment.webhook_processed": "Payment confirmed by provider",
  "payment.webhook_duplicate_ignored": "Duplicate payment message ignored",
  "webhook.rejected": "Rejected a forged, stale or replayed payment message",
  "access.granted": "Gave a role a permission",
  "access.revoked": "Took a permission from a role",
  "access.reset": "Reset role permissions to defaults",
  "user.created": "Added a person",
  "user.updated": "Changed a person's account",
  "user.disabled": "Switched an account off",
  "user.enabled": "Switched an account on",
  "facility.cleaning_started": "Started cleaning a facility",
  "facility.cleaned": "Finished cleaning a facility",
  "room.start_cleaning": "Started cleaning a room",
  "room.mark_clean": "Finished cleaning a room (ready)",
  "room.needs_cleaning": "Sent a room for cleaning",
  "room.service_done": "Serviced an occupied room",
  "ticket.photo": "Sent a photo on a ticket",
  "price.room_rate": "Changed a room rate",
  "price.facility": "Changed a facility price",
  "setup.room_type": "Changed a room type's details",
  "room_type.created": "Added a room type",
  "room_type.deleted": "Deleted a room type",
  "room.created": "Added a room",
  "room.type_changed": "Changed a room's type (and so its price)",
  "residents.programme_erased": "Erased residents' programme / institution details",
  "facility.created": "Added a facility",
  "facility.updated": "Changed a facility's details",
  "facility.removed": "Removed a facility",
  "facility.restored": "Restored a removed facility",
  "security.auto_block": "Address blocked automatically (attack detected)",
  "security.ip_blocked": "Blocked an address",
  "security.ip_unblocked": "Unblocked an address",
  "security.audit_verified": "Checked the audit trail for tampering",
  "security.alert_acknowledged": "Acknowledged a security alert",
  "security.alert_resolved": "Resolved a security alert",
  "security.alert_open": "Reopened a security alert",
  "security.lockdown_started": "Started a lockdown (sign-ins paused)",
  "security.lockdown_ended": "Ended the lockdown",
  "auth.lockdown_refused": "Sign-in refused: lockdown",
  "auth.recheck_required": "Unusual sign-in: changes need a fresh check",
  "media.disk_full": "Upload refused: the server's disk is nearly full",
  "media.store_saved": "Set the media server",
  "media.store_removed": "Removed the media server",
  "media.store_tested": "Tested the media server",
  "media.store_full": "Upload refused: the media server is full",
  "media.store_unreachable": "The media server could not be reached",
  "media.store_back_online": "The media server is back online",
  "servers.checked": "Checked every server",
  "guest.order": "Guest ordered from the room page (Maiki POS)",
  "pos_link.save": "Changed the Maiki POS link",
  "pos_link.test": "Tested the Maiki POS link",
  "media.moved_to_store": "Moved a video to the media server",
  "media.local_copies_deleted": "Freed the app server's copies of moved videos",
  "integration.added": "Connected an app",
  "integration.changed": "Changed a connected app",
  "integration.run": "Updated a connected app now",
  "integration.removed": "Removed a connected app",
  "integration.failed": "A connected app stopped updating",
  "integration.booking_clash": "Double booking found with a booking channel",
  "apikey.created": "Made an API key",
  "apikey.revoked": "Revoked an API key",
  "api.key_refused": "Refused a wrong API key",
  "webhook.added": "Added a webhook",
  "webhook.changed": "Changed a webhook",
  "webhook.tested": "Sent a webhook test",
  "webhook.removed": "Removed a webhook",
  "webhook.paused": "Paused a webhook that kept failing",
};
const label = (a: string) => LABELS[a] || (a.startsWith("room.") ? "Room: " + a.slice(5).replace(/_/g, " ") : a);

/** Red: someone may be trying something. Amber: powerful actions worth a second look. */
const ALERTS = new Set(["security.auto_block", "auth.recheck_required", "auth.lockdown_refused", "auth.failed", "auth.locked", "auth.blocked", "ticket.access_denied", "guest.session_failed", "webhook.rejected"]);
const SENSITIVE = new Set(["room.created", "room.type_changed", "residents.programme_erased", "room_type.deleted", "price.room_rate", "price.facility", "facility.removed", "security.ip_blocked", "security.ip_unblocked", "security.alert_resolved", "security.lockdown_started", "security.lockdown_ended", "apikey.created", "apikey.revoked", "webhook.added", "integration.added", "media.store_saved", "media.store_removed", "media.local_copies_deleted", "user.created", "user.updated", "user.disabled", "user.enabled", "access.granted", "access.revoked", "access.reset", "auth.mfa_reset", "auth.password_reset", "network.failover", "guest.code_issued", "guest.code_revoked", "pos_link.save", "auth.password_changed", "auth.mfa_enrolled", "auth.signout_all"]);
const severity = (a: string) => (ALERTS.has(a) ? "alert" : SENSITIVE.has(a) ? "sensitive" : "info");

const CATEGORIES: { key: string; label: string; match: (a: string) => boolean }[] = [
  { key: "all", label: "All", match: () => true },
  { key: "auth", label: "Sign-in", match: (a) => a.startsWith("auth.") },
  { key: "security", label: "Threat response", match: (a) => a.startsWith("security.") },
  { key: "access", label: "People & access", match: (a) => a.startsWith("access.") || a.startsWith("user.") },
  { key: "ticket", label: "Tickets", match: (a) => a.startsWith("ticket.") },
  { key: "room", label: "Rooms & guests", match: (a) => a.startsWith("room.") || a.startsWith("guest.") },
  { key: "price", label: "Prices & setup", match: (a) => a.startsWith("price.") || a.startsWith("setup.") || a.startsWith("room_type.") || a === "room.created" || a === "room.type_changed" || /^facility\.(created|updated|removed|restored)$/.test(a) },
  { key: "ops", label: "Facilities & maintenance", match: (a) => a.startsWith("facility.") || a.startsWith("maintenance.") },
  { key: "network", label: "Network", match: (a) => a.startsWith("network.") },
  { key: "pay", label: "Payments", match: (a) => /^(invoice|payment|webhook)\./.test(a) },
];

const RANGES = [
  { key: "24h", label: "24 hours", ms: 86400000 },
  { key: "7d", label: "7 days", ms: 7 * 86400000 },
  { key: "30d", label: "30 days", ms: 30 * 86400000 },
  { key: "all", label: "All time", ms: 0 },
] as const;
type RangeKey = (typeof RANGES)[number]["key"];

// ---------------------------------------------------------------- time in Nairobi
const TZ = "Africa/Nairobi";
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
function dayTitle(iso: string): string {
  const k = dayKey(iso);
  if (k === dayKey(new Date().toISOString())) return "Today";
  if (k === dayKey(new Date(Date.now() - 86400000).toISOString())) return "Yesterday";
  return new Date(iso).toLocaleDateString("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
}
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" });
const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" });
const fullTime = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) + " EAT";

// ---------------------------------------------------------------- small helpers
const who = (e: AuditEntry) => e.actor_name || (e.actor_id === "unknown" ? "Unknown user" : e.actor_id);
const machineKey = (e: AuditEntry) => e.device_id || (e.ip ? e.ip + "|" + (e.device || "") : "");
const LOCAL = new Set(["127.0.0.1", "::1"]);
/** "127.0.0.1 (this server)" makes clear the action came from the machine Maiki runs on. */
const ipText = (ip: string | null) => (!ip ? "no address" : LOCAL.has(ip) ? ip + " (this server)" : ip);
const shortId = (id: string) => "#" + id.replace(/^d/, "").slice(0, 6);
function DeviceIcon({ device, className }: { device: string | null; className?: string }) {
  const d = device || "";
  const I = /phone\)/.test(d) ? Smartphone : /tablet\)/.test(d) ? Tablet : /Script|API/.test(d) ? Cpu : Monitor;
  return <I className={className} aria-hidden />;
}
const humanKey = (k: string) => k.replace(/([A-Z])/g, " $1").replace(/_/g, " ").toLowerCase();
function detailText(d: Record<string, unknown>): string {
  const parts: string[] = [];
  if ("from" in d && "to" in d) parts.push(`${String(d.from)} → ${String(d.to)}`);
  for (const [k, v] of Object.entries(d)) {
    if (k === "from" || k === "to" || v === null || v === undefined || v === "") continue;
    parts.push(`${humanKey(k)}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  }
  return parts.join(" · ");
}

function toCsv(rows: AuditEntry[]): string {
  const cols = ["time_utc", "time_nairobi", "actor_id", "actor_name", "actor_role", "action", "description", "details", "ip", "device", "device_id", "user_agent", "entry_id"];
  const esc = (v: unknown) => {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheets running a cell as a formula
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = rows.map((e) => [e.timestamp, fullTime(e.timestamp), e.actor_id, e.actor_name, e.actor_role, e.action, label(e.action), JSON.stringify(e.details || {}), e.ip, e.device, e.device_id, e.user_agent, e.id].map(esc).join(","));
  return [cols.join(","), ...lines].join("\r\n");
}

// ---------------------------------------------------------------- page
export function AuditPage() {
  const { me } = usePortal();
  if (me.role !== "admin") return <p>Admins only.</p>;
  return <AuditLog />;
}

function AuditLog() {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [actor, setActor] = useState<{ id: string; name: string } | null>(null);
  const [range, setRange] = useState<RangeKey>("7d");
  const [cat, setCat] = useState("all");
  const [alertsOnly, setAlertsOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 300); return () => clearTimeout(t); }, [text]);

  const r = useAsync(() => {
    const p = new URLSearchParams({ limit: "500" });
    if (q) p.set("q", q);
    if (actor) p.set("actor", actor.id);
    const ms = RANGES.find((x) => x.key === range)!.ms;
    if (ms) p.set("since", new Date(Date.now() - ms).toISOString());
    return get<{ entries: AuditEntry[] }>("/v1/audit-log?" + p.toString());
  }, [q, actor, range]);

  const all = r.data?.entries;
  const rows = useMemo(() => {
    const c = CATEGORIES.find((x) => x.key === cat)!;
    return (all || []).filter((e) => c.match(e.action) && (!alertsOnly || severity(e.action) === "alert"));
  }, [all, cat, alertsOnly]);

  const stats = useMemo(() => {
    const list = all || [];
    return {
      actions: list.length,
      failed: list.filter((e) => e.action === "auth.failed" || e.action === "auth.blocked" || e.action === "guest.session_failed").length,
      alerts: list.filter((e) => severity(e.action) === "alert").length,
      people: new Set(list.filter((e) => e.actor_id !== "system").map((e) => e.actor_id)).size,
      machines: new Set(list.map(machineKey).filter(Boolean)).size,
    };
  }, [all]);

  const exportCsv = () => {
    const blob = new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `maiki-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const rangeLabel = RANGES.find((x) => x.key === range)!.label.toLowerCase();

  return (
    <>
      <PageHeader
        eyebrow="Platform · Security"
        title="Audit & security"
        sub="Live threat detection mapped to MITRE ATT&CK, and every sensitive action: when, who, what changed and from which machine."
        actions={
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={r.reload} aria-label="Refresh"><RefreshCw className={cx("size-4", r.loading && "animate-spin")} />Refresh</Button>
            <Button variant="ghost" size="sm" onClick={exportCsv} disabled={!rows.length}><Download className="size-4" />Export CSV</Button>
            <VerifyButton />
          </div>
        }
      />

      <ThreatPanel onShowInTrail={(t) => { setText(t); setCat("all"); setAlertsOnly(false); document.querySelector(".audit-stats")?.scrollIntoView({ behavior: "smooth", block: "start" }); }} />

      {/* ---- at a glance */}
      <div className="audit-stats mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat icon={<ShieldCheck className="size-4" />} tone="text-aqua" label="Actions" value={stats.actions} sub={`last ${rangeLabel}`} />
        <Stat icon={<KeyRound className="size-4" />} tone={stats.failed ? "text-red" : "text-green"} label="Failed sign-ins" value={stats.failed} sub="staff and guest codes" onClick={stats.failed ? () => { setCat("all"); setAlertsOnly(true); } : undefined} />
        <Stat icon={<ShieldAlert className="size-4" />} tone={stats.alerts ? "text-red" : "text-green"} label="Security alerts" value={stats.alerts} sub="failures, lockouts, denials" onClick={stats.alerts ? () => setAlertsOnly(true) : undefined} />
        <Stat icon={<Users className="size-4" />} tone="text-gold" label="People" value={stats.people} sub="who acted" />
        <Stat icon={<Monitor className="size-4" />} tone="text-violet" label="Machines" value={stats.machines} sub="distinct devices" />
      </div>

      {/* ---- filters */}
      <Card className="mb-4 p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-mute" />
            <Input id="audit-q" data-search className="pl-10" placeholder="Search person, action, network address or device…" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <Segmented value={range} onChange={(v) => setRange(v as RangeKey)} options={RANGES.map((x) => [x.key, x.label])} label="Period" />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {CATEGORIES.map((c) => (
            <button key={c.key} type="button" onClick={() => setCat(c.key)} aria-pressed={cat === c.key}
              className={cx("cursor-pointer rounded-full border px-3 py-1 text-[13px] font-medium transition",
                cat === c.key ? "border-gold/50 bg-gold/15 text-fg" : "border-edge/10 bg-edge/[0.03] text-mute hover:text-fg")}>
              {c.label}
            </button>
          ))}
          <label className="ml-auto inline-flex cursor-pointer items-center gap-2 text-[13px] text-mute select-none">
            <input id="audit-alerts" type="checkbox" checked={alertsOnly} onChange={(e) => setAlertsOnly(e.target.checked)} />
            Security alerts only
          </label>
        </div>
        {(actor || q) && (
          <div className="mt-3 flex flex-wrap gap-2 text-[13px]">
            {actor && <FilterTag onClear={() => setActor(null)}>Person: {actor.name}</FilterTag>}
            {q && <FilterTag onClear={() => { setText(""); setQ(""); }}>Search: “{q}”</FilterTag>}
          </div>
        )}
      </Card>

      {/* ---- the trail */}
      {!all ? (
        r.error != null ? <LoadError error={r.error} /> : <Loading />
      ) : !rows.length ? (
        <Empty icon={<ShieldCheck className="size-6 text-green" />}>Nothing matches these filters{alertsOnly ? ": no security alerts in this period." : "."}</Empty>
      ) : (
        <Card className="audit overflow-hidden p-0">
          <div className="hidden grid-cols-[150px_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.15fr)_28px] gap-4 border-b border-edge/10 px-5 py-3 text-[11px] font-semibold tracking-[0.12em] text-mute uppercase md:grid">
            <span>When</span><span>Who</span><span>What</span><span>Machine</span><span />
          </div>
          {rows.map((e, i) => {
            const newDay = i === 0 || dayKey(e.timestamp) !== dayKey(rows[i - 1].timestamp);
            return (
              <Fragment key={e.id}>
                {newDay && <div className="day border-b border-edge/[0.06] bg-edge/[0.03] px-5 py-2 text-xs font-semibold text-mute">{dayTitle(e.timestamp)}</div>}
                <Row e={e} open={open === e.id} onToggle={() => setOpen(open === e.id ? null : e.id)}
                  onPerson={() => { setActor({ id: e.actor_id, name: who(e) }); setOpen(null); }}
                  onMachine={(v) => { setText(v); setOpen(null); }} />
              </Fragment>
            );
          })}
          <div className="px-5 py-3 text-xs text-mute">
            Showing {rows.length} of {all.length} loaded{all.length >= 500 ? " (newest 500; narrow the period or search to see older ones)" : ""}. Times are Nairobi time (EAT).
          </div>
        </Card>
      )}
    </>
  );
}

function Row({ e, open, onToggle, onPerson, onMachine }: { e: AuditEntry; open: boolean; onToggle: () => void; onPerson: () => void; onMachine: (v: string) => void }) {
  const sev = severity(e.action);
  const detail = detailText(e.details || {});
  const system = e.actor_id === "system";
  return (
    <div className={cx("audit-row border-b border-edge/[0.06] last:border-0", sev === "alert" && "bg-red/[0.06]", open && "bg-edge/[0.03]")}>
      <button type="button" onClick={onToggle} aria-expanded={open}
        className="grid w-full cursor-pointer grid-cols-1 gap-x-4 gap-y-2 px-5 py-3.5 text-left transition hover:bg-edge/[0.03] md:grid-cols-[150px_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.15fr)_28px] md:items-center">
        {/* when */}
        <span className="flex items-baseline gap-2 md:block">
          <span className="font-mono text-[13.5px] font-semibold tabular-nums">{clock(e.timestamp)}</span>
          <span className="block text-xs text-mute">{shortDate(e.timestamp)} · {ago(e.timestamp)}</span>
        </span>
        {/* who */}
        <span className="flex min-w-0 items-center gap-2.5">
          <span className={cx("grid size-8 shrink-0 place-items-center rounded-full text-[11px] font-bold ring-1",
            system ? "bg-edge/[0.06] text-mute ring-edge/10" : e.actor_role === "guest" ? "bg-violet/15 text-violet ring-violet/25" : "bg-aqua/15 text-aqua ring-aqua/25")}>
            {system ? <Cpu className="size-3.5" /> : e.actor_name ? initials(e.actor_name) : <UserRound className="size-3.5" />}
          </span>
          <span className="min-w-0">
            <b className="block truncate text-[13.5px]">{who(e)}</b>
            <span className="block truncate text-xs text-mute">{[e.actor_role, e.actor_id !== who(e) ? e.actor_id : null].filter(Boolean).join(" · ") || "—"}</span>
          </span>
        </span>
        {/* what */}
        <span className="min-w-0">
          <span className="flex items-center gap-2">
            {sev === "alert" && <AlertTriangle className="size-4 shrink-0 text-red" aria-label="Security alert" />}
            {sev === "sensitive" && <span className="size-2 shrink-0 rounded-full bg-amber" aria-label="Sensitive action" />}
            <span className={cx("truncate text-[13.5px] font-medium", sev === "alert" && "text-red-soft")}>{label(e.action)}</span>
          </span>
          {detail && <span className="mt-0.5 block truncate text-xs text-mute">{detail}</span>}
        </span>
        {/* machine */}
        <span className="flex min-w-0 items-center gap-2.5">
          {e.device || e.ip ? (
            <>
              <DeviceIcon device={e.device} className="size-4 shrink-0 text-mute" />
              <span className="min-w-0">
                <span className="block truncate text-[13px]">{e.device || "Unknown device"}</span>
                <span className="block truncate font-mono text-[11.5px] text-mute">{ipText(e.ip)}{e.device_id ? " · " + shortId(e.device_id) : ""}</span>
              </span>
            </>
          ) : (
            <span className="text-xs text-mute">{system ? "Server (automatic)" : "Not recorded"}</span>
          )}
        </span>
        <ChevronDown className={cx("hidden size-4 text-mute transition md:block", open && "rotate-180")} aria-hidden />
      </button>

      {open && (
        <div className="audit-detail grid gap-4 px-5 pb-5 md:grid-cols-2">
          <dl className="grid grid-cols-[130px_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-xl border border-edge/10 bg-abyss/40 p-4 text-[13px]">
            <Fact k="Exact time">{fullTime(e.timestamp)}<span className="block font-mono text-[11.5px] text-mute">{e.timestamp} (UTC)</span></Fact>
            <Fact k="Person">{who(e)}{e.actor_role ? ` (${e.actor_role})` : ""}</Fact>
            <Fact k="Account ID"><span className="font-mono">{e.actor_id}</span></Fact>
            <Fact k="Action"><span className="font-mono">{e.action}</span></Fact>
            {Object.entries(e.details || {}).map(([k, v]) => <Fact key={k} k={humanKey(k)}><span className="font-mono break-all">{typeof v === "object" ? JSON.stringify(v) : String(v)}</span></Fact>)}
            <Fact k="Entry"><span className="font-mono text-mute">{e.id}</span></Fact>
          </dl>
          <dl className="grid content-start grid-cols-[130px_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-xl border border-edge/10 bg-abyss/40 p-4 text-[13px]">
            <Fact k="Device">{e.device || "—"}</Fact>
            <Fact k="Network address"><span className="font-mono">{e.ip ? ipText(e.ip) : "—"}</span></Fact>
            <Fact k="Device ID"><span className="font-mono">{e.device_id || "—"}</span></Fact>
            <Fact k="Browser string"><span className="font-mono text-[11.5px] break-all text-mute">{e.user_agent || "—"}</span></Fact>
            <dd className="col-span-2 mt-2 flex flex-wrap gap-2">
              {!system && e.actor_id !== "unknown" && <Button variant="ghost" size="sm" onClick={onPerson}><UserRound className="size-3.5" />Everything by this person</Button>}
              {e.ip && <Button variant="ghost" size="sm" onClick={() => onMachine(e.ip!)}><Fingerprint className="size-3.5" />Everything from this address</Button>}
              {e.device_id && <Button variant="ghost" size="sm" onClick={() => onMachine(e.device_id!)}><Monitor className="size-3.5" />This device</Button>}
            </dd>
            <dd className="col-span-2 mt-1 text-[11.5px] text-mute">The network address is seen by the server. The device ID is set by the browser and can be cleared, so treat it as a hint, not proof.</dd>
          </dl>
        </div>
      )}
    </div>
  );
}

function Fact({ k, children }: { k: string; children: ReactNode }) {
  return (<><dt className="text-mute first-letter:uppercase">{k}</dt><dd className="min-w-0">{children}</dd></>);
}

function Stat({ icon, tone, label: l, value, sub, onClick }: { icon: ReactNode; tone: string; label: string; value: number; sub: string; onClick?: () => void }) {
  const body = (
    <>
      <span className="flex items-center justify-between text-[11px] font-semibold tracking-[0.12em] text-mute uppercase">{l}<span className={tone}>{icon}</span></span>
      <span className={cx("mt-2 block text-3xl font-bold tabular-nums", tone)}>{value}</span>
      <span className="mt-0.5 block text-xs text-mute">{sub}</span>
    </>
  );
  const cls = "glass rounded-2xl border p-4 text-left";
  return onClick
    ? <button type="button" onClick={onClick} className={cx(cls, "cursor-pointer transition hover:-translate-y-0.5")}>{body}</button>
    : <div className={cls}>{body}</div>;
}

function Segmented({ value, onChange, options, label: l }: { value: string; onChange: (v: string) => void; options: (readonly [string, string])[]; label: string }) {
  return (
    <div role="radiogroup" aria-label={l} className="grid shrink-0 grid-cols-4 gap-1 rounded-xl border border-edge/10 bg-edge/[0.04] p-1">
      {options.map(([k, t]) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} onClick={() => onChange(k)}
          className={cx("cursor-pointer rounded-lg px-3 py-1.5 text-[13px] font-medium whitespace-nowrap transition", value === k ? "bg-panel text-fg shadow-sm ring-1 ring-edge/10" : "text-mute hover:text-fg")}>
          {t}
        </button>
      ))}
    </div>
  );
}

function FilterTag({ children, onClear }: { children: ReactNode; onClear: () => void }) {
  return (
    <StatusPill tone="gold" className="pr-1.5">
      {children}
      <button type="button" onClick={onClear} aria-label="Clear filter" className="grid size-5 cursor-pointer place-items-center rounded-full hover:bg-gold/20"><X className="size-3" /></button>
    </StatusPill>
  );
}

// Re-checks the audit trail's hash chain on the server: any edited, removed or inserted row shows up.
// With an entry number and fingerprint from the daily fingerprint email it also proves that the history up to
// that entry is still the one that was sent out (someone holding the database and the master key could re-seal a
// rewrite, but not change an email that already left).
interface VerifyResult { ok: boolean; checked: number; legacy: number; brokenAt: number | null; reason: string | null; anchor?: { seq: number; ok: boolean; reason: string | null } }
function VerifyButton() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [open, setOpen] = useState(false);
  const [seq, setSeq] = useState("");
  const [hash, setHash] = useState("");
  const withAnchor = open && seq.trim() !== "" && hash.trim() !== "";
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button variant="ghost" size="sm" id="audit-verify" disabled={busy} onClick={async () => {
        setBusy(true);
        try {
          const q = withAnchor ? `?seq=${encodeURIComponent(seq.trim())}&hash=${encodeURIComponent(hash.trim())}` : "";
          setResult(await get<VerifyResult>("/v1/security/audit-verify" + q));
        }
        catch (x) { toast(errText(x), true); }
        finally { setBusy(false); }
      }}><ShieldCheck className="size-4" />Verify integrity</Button>
      <Button variant="ghost" size="sm" id="audit-anchor-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>Emailed fingerprint</Button>
      {open && (
        <span className="flex flex-wrap items-center gap-2">
          <Input id="audit-anchor-seq" aria-label="Entry number from the fingerprint email" placeholder="Entry #" inputMode="numeric" className="w-24" value={seq} onChange={(e) => setSeq(e.target.value)} />
          <Input id="audit-anchor-hash" aria-label="Fingerprint from the email" placeholder="Fingerprint (64 characters)" className="w-72 font-mono" value={hash} onChange={(e) => setHash(e.target.value)} />
        </span>
      )}
      {result && (
        <span className="audit-verify-result" data-ok={result.ok ? "1" : "0"}>
          {result.anchor && !result.anchor.ok
            ? <StatusPill tone="red"><span className="audit-anchor-bad">Does not match the email for entry #{result.anchor.seq}: {result.anchor.reason}</span></StatusPill>
            : !result.ok
              ? <StatusPill tone="red">Tampered at entry #{result.brokenAt}: {result.reason}</StatusPill>
              : result.anchor
                ? <StatusPill tone="green">Intact · matches the emailed fingerprint for entry #{result.anchor.seq}</StatusPill>
                : <StatusPill tone="green">Intact · {result.checked} entries</StatusPill>}
        </span>
      )}
    </span>
  );
}
