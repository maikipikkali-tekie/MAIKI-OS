// Admin: for a property admin, the property's details, tickets and people; for the super admin, every property,
// its tickets, people, alerts and oversight.
import { type ReactNode } from "react";
import { BellRing, DatabaseBackup, ScrollText, Timer } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { AuditEntry, NotificationRow } from "../../api/types";
import { useToast } from "../../components/toast";
import { AsyncButton, Card, LinkButton, LoadError, Loading, PageHeader } from "../../components/ui";
import { useAsync } from "../../hooks";
import { cx, eat } from "../../lib/format";
import { usePortal } from "./context";
import { PeoplePanel } from "./PeoplePanel";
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
    ]),
    [],
  );
  if (!data.data) return data.error != null ? <LoadError error={data.error} /> : <Loading />;
  const [audit, outbox, backups] = data.data;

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
      <BackupsCard s={backups} />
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
