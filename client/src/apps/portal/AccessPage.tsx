// Roles & access (admins): what each role may see and do, as a grid. Changes are collected, reviewed and
// saved together; they apply at once to everyone with that role and land in the audit trail.
// The rules themselves live on the server (server/lib/permissions.js); this page only edits them.
import { Fragment, useMemo, useState, type ReactNode } from "react";
import {
  BedDouble, Check, Crown, DoorOpen, KeySquare, Lock, RotateCcw, ShieldCheck, Sparkles, UserRound, Users, Wrench,
} from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { AccessMatrix, Permission, Role } from "../../api/types";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, LoadError, Loading, PageHeader, StatusPill } from "../../components/ui";
import { useAsync } from "../../hooks";
import { cx } from "../../lib/format";
import { usePortal } from "./context";

const ROLE_INFO: Record<string, { name: string; job: string; icon: ReactNode; tone: string }> = {
  admin: { name: "Admin", job: "Runs the platform. Every permission at every property, always.", icon: <Crown className="size-4" />, tone: "text-gold bg-gold/12 ring-gold/30" },
  manager: { name: "Manager", job: "Runs the property: rooms, staff work, internet and money.", icon: <ShieldCheck className="size-4" />, tone: "text-aqua bg-aqua/12 ring-aqua/30" },
  frontdesk: { name: "Front desk", job: "Bookings, check-in and check-out, guest codes and facilities.", icon: <BedDouble className="size-4" />, tone: "text-violet bg-violet/12 ring-violet/30" },
  housekeeping: { name: "Housekeeping", job: "Cleans rooms, marks them ready and reports problems.", icon: <Sparkles className="size-4" />, tone: "text-green bg-green/12 ring-green/30" },
  technician: { name: "Technician", job: "Fixes things: maintenance jobs and room repairs. Service-desk engineers are technicians too.", icon: <Wrench className="size-4" />, tone: "text-amber bg-amber/12 ring-amber/30" },
};
const roleName = (r: string) => ROLE_INFO[r]?.name || r;

/** What a page needs, in words, for people who land somewhere their role does not include. */
const PAGE_PERM_LABEL: Partial<Record<Permission, string>> = {
  "rooms.view": "See the rooms board",
  "rooms.mark_clean": "Clean rooms and report it",
  "network.view": "See internet links",
  "facilities.view": "See facilities",
  "tickets.raise": "Raise tickets",
  "audit.view": "See the audit trail",
  "access.manage": "Change roles and access",
  "property.setup": "Change prices and set up facilities",
};

export function NoAccess({ perm }: { perm: Permission }) {
  const { me } = usePortal();
  return (
    <Card className="no-access mx-auto mt-10 flex max-w-lg flex-col items-center gap-3 py-12 text-center">
      <span className="grid size-12 place-items-center rounded-2xl bg-edge/[0.06] text-mute ring-1 ring-edge/10"><Lock className="size-5" /></span>
      <h1 className="text-xl font-semibold">Not part of your role</h1>
      <p className="max-w-sm text-sm text-mute">
        Your role ({roleName(me.role)}) does not include <b className="text-fg">“{PAGE_PERM_LABEL[perm] || perm}”</b>. If you need it for your work, ask an admin to change it under Roles &amp; access.
      </p>
      <a href="#/overview" className="mt-1 text-sm">Back to the overview</a>
    </Card>
  );
}

// The role headings stay in view while scrolling the long grid (wide screens; phones scroll the table sideways).
// The header row stays in view only where the whole table fits beside the menu (2xl); below that the table
// scrolls sideways instead, so no column is ever cut off (tablets, small laptops).
const STICKY = "2xl:sticky 2xl:top-[56px] 2xl:z-10 2xl:bg-[var(--glass-strong-bg)] 2xl:backdrop-blur-sm";

type Key = `${string}|${string}`;
const k = (role: string, perm: string): Key => `${role}|${perm}`;

export function AccessPage() {
  const { can } = usePortal();
  if (!can("access.manage")) return <NoAccess perm="access.manage" />;
  return <AccessEditor />;
}

function AccessEditor() {
  const toast = useToast();
  const r = useAsync(() => get<AccessMatrix>("/v1/admin/access"), []);
  const [data, setData] = useState<AccessMatrix | null>(null);
  const [pending, setPending] = useState<Map<Key, boolean>>(new Map());
  const m = data || r.data;

  const granted = useMemo(() => {
    const set = new Set<Key>();
    if (m) for (const [role, list] of Object.entries(m.grants)) for (const p of list) set.add(k(role, p));
    return set;
  }, [m]);
  const custom = useMemo(() => new Map((m?.overrides || []).map((o) => [k(o.role, o.permission), o])), [m]);

  if (!m) return r.error != null ? <LoadError error={r.error} /> : <Loading />;

  const editable = m.roles.filter((x) => x.editable).map((x) => x.role);
  const columns: Role[] = ["admin", ...editable];
  const groups = [...new Set(m.permissions.map((p) => p.group))];
  const isOn = (role: string, perm: string) => (pending.has(k(role, perm)) ? pending.get(k(role, perm))! : granted.has(k(role, perm)));
  const countFor = (role: string) => m.permissions.filter((p) => isOn(role, p.key)).length;
  const customCount = (role: string) => (m.overrides || []).filter((o) => o.role === role).length;

  const toggle = (role: string, perm: string) => {
    const next = new Map(pending);
    const want = !isOn(role, perm);
    if (want === granted.has(k(role, perm))) next.delete(k(role, perm)); else next.set(k(role, perm), want);
    setPending(next);
  };

  const save = async () => {
    const changes = [...pending].map(([key, allowed]) => { const [role, permission] = key.split("|"); return { role, permission, allowed }; });
    try {
      const res = await post<AccessMatrix & { applied: number }>("/v1/admin/access", { changes });
      setData(res); setPending(new Map());
      toast(`Saved: ${res.applied} change${res.applied === 1 ? "" : "s"}. They apply now and are in the audit trail.`);
    } catch (x) { toast(errText(x), true); }
  };

  const reset = async (role: string | null) => {
    if (!window.confirm(role ? `Put ${roleName(role)} back on its default permissions?` : "Put every role back on its default permissions?")) return;
    try {
      const res = await post<AccessMatrix & { removed: number }>("/v1/admin/access/reset", role ? { role } : {});
      setData(res); setPending(new Map());
      toast(res.removed ? `Back to defaults (${res.removed} custom rule${res.removed === 1 ? "" : "s"} removed)` : "Already on the defaults");
    } catch (x) { toast(errText(x), true); }
  };

  return (
    <>
      <PageHeader
        eyebrow="Platform · Security"
        title="Roles & access"
        sub="What each role can see and do. A change applies at once to everyone with that role and is recorded in the audit trail."
        actions={(m.overrides || []).length > 0 && <Button variant="ghost" size="sm" onClick={() => reset(null)}><RotateCcw className="size-4" />Reset all to defaults</Button>}
      />

      {/* ---- the roles */}
      <div className="roles mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        {m.roles.map((x) => {
          const info = ROLE_INFO[x.role];
          const n = customCount(x.role);
          return (
            <div key={x.role} className="role-card glass flex flex-col rounded-2xl border p-4" data-role={x.role}>
              <div className="flex items-center gap-2.5">
                <span className={cx("grid size-8 place-items-center rounded-xl ring-1", info?.tone)}>{info?.icon}</span>
                <b className="text-[15px]">{roleName(x.role)}</b>
                {!x.editable && <Lock className="ml-auto size-3.5 text-mute" aria-label="Fixed" />}
              </div>
              <p className="mt-2 flex-1 text-[13px] text-mute">{info?.job}</p>
              <div className="mt-3 flex items-center justify-between gap-2 text-xs text-mute">
                <span className="inline-flex items-center gap-1"><Users className="size-3.5" />{x.people} {x.people === 1 ? "person" : "people"}</span>
                <span className="tabular-nums"><b className="text-fg">{countFor(x.role)}</b> / {m.permissions.length}</span>
              </div>
              {x.editable && (n > 0 ? (
                <button type="button" onClick={() => reset(x.role)} className="mt-2.5 inline-flex cursor-pointer items-center gap-1.5 self-start text-xs font-semibold text-amber hover:underline">
                  <RotateCcw className="size-3" />{n} custom · reset
                </button>
              ) : <span className="mt-2.5 text-xs text-mute/80">On defaults</span>)}
            </div>
          );
        })}
        <div className="role-card glass flex flex-col rounded-2xl border border-dashed p-4" data-role="guest">
          <div className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-xl bg-edge/[0.06] text-mute ring-1 ring-edge/10"><DoorOpen className="size-4" /></span>
            <b className="text-[15px]">Guest</b>
            <Lock className="ml-auto size-3.5 text-mute" aria-label="Fixed" />
          </div>
          <p className="mt-2 flex-1 text-[13px] text-mute">Only their own room, guest facilities and the tickets they raised, with a room code from reception. Never any staff permission.</p>
          <span className="mt-3 text-xs text-mute/80">Fixed for safety</span>
        </div>
      </div>

      {/* ---- the grid */}
      <Card className="access-grid overflow-x-auto p-0 2xl:overflow-visible">
        <table className="w-full min-w-[880px] border-collapse text-left">
          <thead>
            <tr className="border-b border-edge/10">
              <th className={cx("px-5 py-3 text-[11px] font-semibold tracking-[0.12em] text-mute uppercase", STICKY)}>Permission</th>
              {columns.map((c) => (
                <th key={c} className={cx("w-[112px] px-2 py-3 text-center text-[12px] font-semibold", STICKY)}>
                  <span className={cx("inline-grid size-7 place-items-center rounded-lg ring-1", ROLE_INFO[c]?.tone)}>{ROLE_INFO[c]?.icon}</span>
                  <span className="mt-1 block">{roleName(c)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g}>
                <tr><td colSpan={columns.length + 1} className="border-b border-edge/[0.06] bg-edge/[0.03] px-5 py-2 text-[11px] font-semibold tracking-[0.14em] text-gold uppercase">{g}</td></tr>
                {m.permissions.filter((p) => p.group === g).map((p) => (
                  <tr key={p.key} className="perm-row border-b border-edge/[0.06] last:border-0 hover:bg-edge/[0.02]" data-perm={p.key}>
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-2 text-[14px] font-medium">{p.adminOnly && <Lock className="size-3.5 text-mute" aria-label="Admins only" />}{p.label}</div>
                      <div className="text-xs text-mute">{p.description}</div>
                    </td>
                    {columns.map((c) => {
                      if (c === "admin") return <td key={c} className="px-2 text-center"><Check className="mx-auto size-4 text-gold" aria-label="Admin: always" /></td>;
                      if (p.adminOnly) return <td key={c} className="px-2 text-center text-mute/50" aria-label="Admins only">—</td>;
                      const on = isOn(c, p.key);
                      const changed = pending.has(k(c, p.key));
                      const o = custom.get(k(c, p.key));
                      const isDefault = p.defaults.includes(c);
                      return (
                        <td key={c} className="px-2 text-center">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={on}
                            aria-label={`${roleName(c)}: ${p.label}`}
                            data-cell={`${c}|${p.key}`}
                            title={changed ? "Not saved yet" : o ? `Changed from the default (${isDefault ? "on" : "off"})${o.updated_by_name ? " by " + o.updated_by_name : ""}` : `Default (${isDefault ? "on" : "off"})`}
                            onClick={() => toggle(c, p.key)}
                            className={cx(
                              "relative inline-flex h-6 w-11 cursor-pointer items-center rounded-full border transition",
                              on ? "border-green/50 bg-green/70" : "border-edge/15 bg-edge/[0.08]",
                              changed && "ring-2 ring-gold ring-offset-2 ring-offset-transparent",
                            )}
                          >
                            <span className={cx("inline-block size-4.5 rounded-full bg-white shadow transition", on ? "translate-x-[22px]" : "translate-x-[3px]")} />
                            {!changed && o && <span className="absolute -top-1 -right-1 size-2.5 rounded-full bg-amber ring-2 ring-panel" aria-hidden />}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-edge/10 px-5 py-3 text-xs text-mute">
          <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-amber" />changed from the default</span>
          <span className="inline-flex items-center gap-1.5"><Lock className="size-3" />admins only, cannot be given to other roles</span>
          <span className="inline-flex items-center gap-1.5"><UserRound className="size-3" />Working tickets (queue, status, assigning) follows support-team membership, not this grid</span>
        </div>
      </Card>

      {/* ---- review and save */}
      {pending.size > 0 && (
        <div className="save-bar glass-strong glass-blur fixed inset-x-3 bottom-20 z-40 mx-auto flex max-w-2xl flex-wrap items-center gap-3 rounded-2xl border p-3 pl-5 shadow-2xl md:bottom-6 md:left-[280px]">
          <KeySquare className="size-4 text-gold" />
          <div className="min-w-0 flex-1 text-sm">
            <b>{pending.size} unsaved change{pending.size === 1 ? "" : "s"}</b>
            <div className="truncate text-xs text-mute">
              {[...pending].slice(0, 3).map(([key, v]) => { const [role, perm] = key.split("|"); return `${roleName(role)} ${v ? "+" : "−"} ${m.permissions.find((p) => p.key === perm)?.label}`; }).join(" · ")}
              {pending.size > 3 ? " …" : ""}
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setPending(new Map())}>Discard</Button>
          <AsyncButton size="sm" onClick={save}>Save changes</AsyncButton>
        </div>
      )}
      {pending.size > 0 && <div className="h-24" />}
      <StatusPill tone="mute" wrap className="mt-4">Admins keep every permission; nobody can remove that.</StatusPill>
    </>
  );
}
