// Admin: for a property admin, the property's details, tickets and people; for the super admin, every property,
// its tickets, people, alerts and oversight.
import { useState, type ReactNode } from "react";
import { AlertTriangle, BellRing, CheckCircle2, CircleDashed, DatabaseBackup, ScrollText, Server, Timer, XCircle } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { AuditEntry, NotificationRow } from "../../api/types";
import { useToast } from "../../components/toast";
import { AsyncButton, Card, LinkButton, LoadError, Loading, PageHeader } from "../../components/ui";
import { useAsync } from "../../hooks";
import { cx, eat } from "../../lib/format";
import { usePortal } from "./context";
import { PeoplePanel } from "./PeoplePanel";
import { PosLinkPanel } from "./PosLinkPanel";
import { PropertiesPanel } from "./PropertiesPanel";
import { TeamsPanel } from "./TeamsPanel";
import { TicketsButton } from "./TicketsDrawer";

export function AdminPage() {
  const { me, propertyName } = usePortal();
  if (me.role !== "admin") return <p>Admins only.</p>;
  if (!me.superAdmin) {
    // Property admin: their own property and its people. System-wide tools stay with the super admin.
    return (
      <>
        <PageHeader eyebrow="Property admin" title="Admin" sub={`Details, tickets and people of ${propertyName || "your property"}.`} actions={<TicketsButton />} />
        <PropertiesPanel />
        <PeoplePanel />
        <TeamsPanel />
        <PosLinkPanel />
      </>
    );
  }
  return <AdminTools />;
}

function AdminTools() {
  const toast = useToast();
  const data = useAsync(
    () => Promise.all([
      get<{ entries: AuditEntry[] }>("/v1/audit-log?limit=1"),
      get<{ notifications: NotificationRow[] }>("/v1/admin/notifications"),
      get<BackupStatus>("/v1/admin/backups").catch(() => null), // the page still opens if this check fails
      get<ServersStatus>("/v1/admin/servers").catch(() => null),
    ]),
    [],
  );
  if (!data.data) return data.error != null ? <LoadError error={data.error} /> : <Loading />;
  const [audit, outbox, backups, servers] = data.data;

  const act = (label: string, fn: () => Promise<{ temporaryPassword?: string }>) => (
    <AsyncButton
      variant="ghost"
      size="sm"
      onClick={async () => {
        try {
          const r = await fn();
          toast(r.temporaryPassword ? "Temporary password: " + r.temporaryPassword : "Done");
          data.reload();
        } catch (x) { toast(errText(x), true); }
      }}
    >
      {label}
    </AsyncButton>
  );

  return (
    <>
      <PageHeader eyebrow="Super admin" title="Admin" sub="Every property, its tickets, people, alerts and oversight." actions={<TicketsButton />} />
      <PropertiesPanel />
      <PeoplePanel />
      <TeamsPanel />
      <PosLinkPanel />
      <BackupsCard s={backups} />
      <ServersCard first={servers} />
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <Title icon={<Timer className="size-4" />}>Deadlines</Title>
          <p className="mb-3 text-sm text-mute">Checks run every minute. Run one now:</p>
          {act("Run SLA check", () => post("/v1/admin/support/sla-sweep"))}
        </Card>
        <Card>
          <Title icon={<BellRing className="size-4" />}>Alerts</Title>
          <p className="mb-3 text-sm text-mute">Delivery runs every 15 seconds. Run one now:</p>
          {act("Deliver queued alerts", () => post("/v1/admin/notifications/run"))}
        </Card>
      </div>

      <Card className="mb-4 overflow-x-auto">
        <Title>Alert outbox (latest 100)</Title>
        {outbox.notifications.length ? (
          <Table head={["When", "Channel", "To", "Message", "Status"]}>
            {outbox.notifications.slice(0, 25).map((x) => (
              <tr key={x.id} className="border-b border-edge/[0.06] last:border-0">
                <td className="px-3 py-2.5 text-[13px] whitespace-nowrap">{eat(x.created_at)}</td>
                <td className="px-3 py-2.5">{x.channel}</td>
                <td className="px-3 py-2.5 font-mono text-[13px]">{x.to_phone || "—"}</td>
                <td className="px-3 py-2.5 text-[13px]">{x.body}</td>
                <td className="px-3 py-2.5">
                  <b className={cx("text-sm", x.status === "sent" ? "text-green" : x.status === "failed" ? "text-red" : "text-amber")}>{x.status}</b>
                </td>
              </tr>
            ))}
          </Table>
        ) : <p className="text-mute">No alerts yet.</p>}
      </Card>

      <Card className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Title icon={<ScrollText className="size-4" />}>Audit trail</Title>
          <p className="-mt-1 text-sm text-mute">
            Latest: <b className="text-fg">{audit.entries[0] ? `${audit.entries[0].actor_name || audit.entries[0].actor_id}, ${audit.entries[0].action}` : "nothing yet"}</b>
            {audit.entries[0] ? ` · ${eat(audit.entries[0].timestamp)}` : ""}
          </p>
        </div>
        <LinkButton href="#/audit" variant="ghost" size="sm">Open Audit &amp; security</LinkButton>
      </Card>
    </>
  );
}

type BackupStatus = {
  state: "ok" | "stale" | "failed" | "missing" | "off";
  message: string;
  lastGoodAt: string | null;
  ageHours: number | null;
  sizeBytes?: number | null;
  tables?: number | null;
  offsite: { state: "ok" | "failed" | "off"; lastGoodAt?: string | null; remote?: string | null; error?: string | null };
  drill: { at: string; result: string | null; minutes: number | null; backup: string | null } | null;
};

const STATE_LABEL: Record<BackupStatus["state"], string> = { ok: "Healthy", stale: "Out of date", failed: "Failed", missing: "No backups", off: "Not set up" };
const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(0.1, n / 1e6).toFixed(1)} MB`);

/** Backup health from deploy/backup.sh (or the app's own snapshots): the super admin's check that a restore is possible. */
function BackupsCard({ s }: { s: BackupStatus | null }) {
  const bad = !!s && ["stale", "failed", "missing"].includes(s.state);
  return (
    <Card className={cx("mb-4", bad && "border-red/50")} data-testid="backups-card">
      <Title icon={<DatabaseBackup className="size-4" />}>Backups</Title>
      {!s ? <p className="text-sm text-mute">The backup state could not be read.</p> : (
        <>
          <p className="mb-3 text-sm">
            <b className={cx(s.state === "ok" ? "text-green" : bad ? "text-red" : "text-amber")}>{STATE_LABEL[s.state]}</b>
            <span className="text-mute"> · {s.message}</span>
          </p>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div><dt className="text-[11px] tracking-[0.07em] text-mute uppercase">Last good copy</dt>
              <dd>{s.lastGoodAt ? `${eat(s.lastGoodAt)} (${s.ageHours ?? "?"} h ago)` : "none"}{s.sizeBytes ? ` · ${mb(s.sizeBytes)}` : ""}{s.tables ? ` · ${s.tables} tables checked` : ""}</dd></div>
            <div><dt className="text-[11px] tracking-[0.07em] text-mute uppercase">Off-site copy</dt>
              <dd className={cx(s.offsite.state === "failed" && "text-red")}>{s.offsite.state === "ok" ? `${s.offsite.lastGoodAt ? eat(s.offsite.lastGoodAt) : "yes"}` : s.offsite.state === "failed" ? `failed${s.offsite.error ? ": " + s.offsite.error : ""}` : "not set up"}</dd></div>
            <div><dt className="text-[11px] tracking-[0.07em] text-mute uppercase">Last restore drill</dt>
              <dd className={cx(s.drill?.result === "fail" && "text-red")}>{s.drill ? `${eat(s.drill.at)}: ${s.drill.result === "pass" ? "passed" : "FAILED"}${s.drill.minutes != null ? ` in ${s.drill.minutes} min` : ""}` : "never: run deploy/drill.sh"}</dd></div>
            <div><dt className="text-[11px] tracking-[0.07em] text-mute uppercase">Targets</dt>
              <dd>lose at most 24 h · back within 2 h</dd></div>
          </dl>
        </>
      )}
    </Card>
  );
}

type Health = "ok" | "warn" | "bad" | "off";
type Box = { state: Health; message: string; host?: string; freeBytes?: number | null; totalBytes?: number | null; diskPct?: number | null; lastCheckAt?: string | null; reportedAt?: string | null; version?: string };
type ServersStatus = {
  checkedAt: string;
  state: Health;
  summary: { servers: number; ok: number; warn: number; bad: number };
  app: Box & { host: string; uptimeSeconds: number; disk: { freeBytes: number; totalBytes: number; usedPct: number } | null; memory: { usedPct: number; totalBytes: number }; load: number; cpus: number };
  database: Box & { driver: string; ms: number | null };
  properties: { id: string; name: string; state: Health; media: Box | null; relay: Box | null; collector: Box | null }[];
};

const HEALTH: Record<Health, { label: string; cls: string; icon: ReactNode }> = {
  ok: { label: "OK", cls: "text-green", icon: <CheckCircle2 className="size-4" /> },
  warn: { label: "Check", cls: "text-amber", icon: <AlertTriangle className="size-4" /> },
  bad: { label: "Down", cls: "text-red", icon: <XCircle className="size-4" /> },
  off: { label: "Not set up", cls: "text-mute", icon: <CircleDashed className="size-4" /> },
};
const uptime = (s: number) => (s >= 86400 ? `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h` : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.max(1, Math.floor(s / 60))} min`);
const space = (b: Box) => (b.freeBytes != null && b.totalBytes ? `${mb(b.freeBytes)} free of ${mb(b.totalBytes)}` : "");

/** One server's line: its state as an icon and a word (never colour alone), what it is, and the detail. */
function ServerRow({ name, kind, box, detail }: { name: string; kind: string; box: Box | null; detail?: string }) {
  const h = HEALTH[box ? box.state : "off"];
  return (
    <tr className="border-b border-edge/[0.06] last:border-0" data-server={kind} data-state={box ? box.state : "off"}>
      <td className="px-3 py-2.5 text-sm whitespace-nowrap">{name}</td>
      <td className="px-3 py-2.5"><span className={cx("inline-flex items-center gap-1.5 text-sm font-semibold", h.cls)}>{h.icon}{h.label}</span></td>
      <td className="px-3 py-2.5 text-[13px]">
        {box ? <>{box.message}{detail ? <span className="text-mute"> · {detail}</span> : null}</> : <span className="text-mute">none on this property</span>}
      </td>
    </tr>
  );
}

/** Every server at a glance: this one, the database, and each property's media server, site relay and network box. */
function ServersCard({ first }: { first: ServersStatus | null }) {
  const toast = useToast();
  const [s, setS] = useState(first);
  const bad = !!s && s.state === "bad";
  const check = async () => {
    try { setS(await post<ServersStatus>("/v1/admin/servers/check")); toast("Checked every server"); }
    catch (x) { toast(errText(x), true); }
  };
  return (
    <Card className={cx("mb-4 overflow-x-auto", bad && "border-red/50")} data-testid="servers-card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Title icon={<Server className="size-4" />}>Servers</Title>
        <AsyncButton variant="ghost" size="sm" onClick={check} data-testid="servers-check">Check now</AsyncButton>
      </div>
      {!s ? <p className="text-sm text-mute">The servers' state could not be read.</p> : (
        <>
          <p className="mb-3 text-sm" data-testid="servers-summary">
            <b className={HEALTH[s.state].cls}>{s.state === "ok" ? "All OK" : s.state === "bad" ? "Something is down" : "Something needs a look"}</b>
            <span className="text-mute"> · {s.summary.ok} of {s.summary.servers} OK{s.summary.warn ? `, ${s.summary.warn} to check` : ""}{s.summary.bad ? `, ${s.summary.bad} down` : ""} · checked {eat(s.checkedAt)}</span>
          </p>
          <Table head={["Server", "State", "Details"]}>
            <ServerRow name={`App server (${s.app.host})`} kind="app" box={s.app}
              detail={[s.app.disk ? `disk ${s.app.disk.usedPct}% used, ${mb(s.app.disk.freeBytes)} free` : "", `memory ${s.app.memory.usedPct}% used`, `up ${uptime(s.app.uptimeSeconds)}`].filter(Boolean).join(" · ")} />
            <ServerRow name="Database" kind="database" box={s.database} detail={`${s.database.driver}${s.database.ms != null ? `, ${s.database.ms} ms` : ""}`} />
            {s.properties.filter((p) => p.media || p.relay || p.collector).map((p) => (
              <PropertyServers key={p.id} p={p} />
            ))}
          </Table>
          {s.properties.some((p) => !p.media && !p.relay && !p.collector) && (
            <p className="mt-2 text-[13px] text-mute">
              No on-site boxes yet: {s.properties.filter((p) => !p.media && !p.relay && !p.collector).map((p) => p.name).join(", ")}. See docs/media-server.md.
            </p>
          )}
        </>
      )}
    </Card>
  );
}

function PropertyServers({ p }: { p: ServersStatus["properties"][number] }) {
  return (
    <>
      <ServerRow name={`${p.name}: media server`} kind="media" box={p.media} detail={p.media ? [p.media.host, space(p.media), p.media.lastCheckAt ? `checked ${eat(p.media.lastCheckAt)}` : ""].filter(Boolean).join(" · ") : ""} />
      <ServerRow name={`${p.name}: camera relay`} kind="relay" box={p.relay} detail={p.relay ? [p.relay.host, p.relay.diskPct != null ? `recordings disk ${p.relay.diskPct}% full` : ""].filter(Boolean).join(" · ") : ""} />
      <ServerRow name={`${p.name}: network box`} kind="collector" box={p.collector} detail={p.collector ? [p.collector.version, p.collector.reportedAt ? `last report ${eat(p.collector.reportedAt)}` : ""].filter(Boolean).join(" · ") : ""} />
    </>
  );
}

function Title({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">{icon && <span className="text-gold">{icon}</span>}{children}</h2>;
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <table className="w-full border-collapse text-left">
      <thead>
        <tr className="border-b border-edge/10 text-[11px] tracking-[0.07em] text-mute uppercase">
          {head.map((h) => <th key={h} className="px-3 py-2.5 font-semibold">{h}</th>)}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}
