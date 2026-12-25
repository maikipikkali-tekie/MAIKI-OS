// Admin › Teams: who works the support tickets. The central L1/L2/L3 teams are Maiki technicians who reach every
// property (super admin only); each property's on-site team is its own manager, front desk and housekeeping.
// The lead assigns work and gets the escalations, so a team with people always keeps one.
import { useState } from "react";
import { Crown, Globe2, MapPin, Plus, TriangleAlert, Users, X } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { SupportTeam } from "../../api/types";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, LoadError, Loading, Select, StatusPill } from "../../components/ui";
import { useAsync } from "../../hooks";
import { cx, initials } from "../../lib/format";
import { roleName } from "./PeoplePanel";

export function TeamsPanel() {
  const toast = useToast();
  const r = useAsync(() => get<{ teams: SupportTeam[]; superAdmin: boolean }>("/v1/admin/teams"), []);
  if (!r.data) return r.error != null ? <LoadError error={r.error} title="Could not load teams" /> : <Loading />;
  const { teams } = r.data;

  const act = async (fn: () => Promise<unknown>, done: string) => {
    try { await fn(); await r.reload(); toast(done); } catch (x) { toast(errText(x), true); }
  };

  return (
    <Card className="teams mb-4 p-0">
      <div className="border-b border-edge/10 p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold"><Users className="size-4 text-gold" />Teams</h2>
        <p className="text-sm text-mute">Who works the support tickets. The lead hands out jobs and gets the escalations.</p>
      </div>
      {teams.length === 0 && <p className="px-5 py-8 text-center text-sm text-mute">No teams yet. Each property gets its on-site team when it is added.</p>}
      <div className="grid gap-4 p-5 lg:grid-cols-2">
        {teams.map((t) => <TeamCard key={t.id} team={t} act={act} />)}
      </div>
    </Card>
  );
}

function TeamCard({ team: t, act }: { team: SupportTeam; act: (fn: () => Promise<unknown>, done: string) => Promise<void> }) {
  const [pick, setPick] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const central = t.kind === "central";
  const base = `/v1/admin/teams/${t.id}/members`;
  return (
    <div className="team-card rounded-2xl border border-edge/10 bg-abyss/30 p-4" data-team={t.id}>
      <div className="flex flex-wrap items-start gap-2">
        <div className="mr-auto min-w-0">
          <b className="block">{t.name}</b>
          <span className="flex items-center gap-1 text-xs text-mute">
            {central ? <><Globe2 className="size-3" />Maiki central{t.tier ? ` · level ${t.tier}` : ""} · every property</> : <><MapPin className="size-3" />On-site · {t.propertyName || "property"}</>}
          </span>
        </div>
        {t.members.length > 0 && !t.hasLead && <StatusPill tone="amber" className="team-nolead"><TriangleAlert className="size-3" />No lead</StatusPill>}
      </div>

      <ul className="mt-3 divide-y divide-edge/[0.06]">
        {t.members.length === 0 && <li className="py-2 text-sm text-mute">Nobody yet.</li>}
        {t.members.map((m) => (
          <li key={m.userId} className={cx("team-member flex flex-wrap items-center gap-2 py-2", m.disabled && "opacity-60")} data-member={m.userId}>
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-aqua/15 text-[11px] font-bold text-aqua">{initials(m.name)}</span>
            <span className="min-w-0 flex-1">
              <b className="block text-[13px]">{m.name}</b>
              <span className="text-xs text-mute">{m.role ? roleName(m.role, null) : ""}{m.disabled ? " · switched off" : ""}</span>
            </span>
            {m.isLead && <StatusPill tone="gold" className="team-lead-pill"><Crown className="size-3" />Lead</StatusPill>}
            <span className="ml-auto flex gap-1.5">
              <AsyncButton variant="subtle" size="sm" className="team-lead-toggle"
                onClick={() => act(() => post(base, { userId: m.userId, lead: !m.isLead }), m.isLead ? `${m.name} no longer leads ${t.name}` : `${m.name} now leads ${t.name}`)}>
                <Crown className="size-3.5" />{m.isLead ? "Not lead" : "Make lead"}
              </AsyncButton>
              {removing === m.userId ? (
                <>
                  <AsyncButton variant="danger" size="sm" className="team-remove-confirm"
                    onClick={() => act(() => post(`${base}/${m.userId}/delete`), `${m.name} left ${t.name}`).then(() => setRemoving(null))}>Remove</AsyncButton>
                  <Button variant="ghost" size="sm" onClick={() => setRemoving(null)}>Keep</Button>
                </>
              ) : (
                <Button variant="subtle" size="sm" className="team-remove" aria-label={`Remove ${m.name} from ${t.name}`} onClick={() => setRemoving(m.userId)}><X className="size-3.5" /></Button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {removing && <p className="mt-1 text-xs text-mute">Their open tickets in this team go back to its queue.</p>}

      <div className="mt-3 flex flex-wrap gap-2">
        {t.eligible.length ? (
          <>
            <Select className="team-add-pick min-w-0 flex-1" value={pick} onChange={(e) => setPick(e.target.value)} aria-label={`Add someone to ${t.name}`}>
              <option value="">Add someone…</option>
              {t.eligible.map((p) => <option key={p.userId} value={p.userId}>{p.name} · {roleName(p.role, null)}</option>)}
            </Select>
            <AsyncButton size="sm" className="team-add" disabled={!pick}
              onClick={() => { const who = t.eligible.find((p) => p.userId === pick); return act(() => post(base, { userId: pick }), `${who?.name || "They"} joined ${t.name}`).then(() => setPick("")); }}>
              <Plus className="size-3.5" />Add
            </AsyncButton>
          </>
        ) : (
          <p className="text-xs text-mute">{central ? "Every active technician is already here. Add technicians under People." : "All of this property's manager, front desk and housekeeping are here. Add them under People."}</p>
        )}
      </div>
    </div>
  );
}
