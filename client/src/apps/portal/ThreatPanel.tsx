// Threats & response: what the detectors found, linked into attack paths along the MITRE ATT&CK
// kill chain, with the stage each attacker reached, what usually comes next and what to do now.
// Admins answer from here: block an address, switch an account off, acknowledge or resolve.
import { useEffect, useState, type FormEvent } from "react";
import { Ban, CheckCheck, ChevronRight, Crosshair, Eye, Radar, ShieldAlert, ShieldCheck, ShieldOff, Unlock, UserX } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { AlertSeverity, AttackPath, SecurityAlert, ThreatLevel, ThreatOverview } from "../../api/types";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Input, LoadError, Loading, SectionTitle, Select, StatusPill } from "../../components/ui";
import { useAsync } from "../../hooks";
import { ago, cx } from "../../lib/format";

const LEVEL: Record<ThreatLevel, { label: string; tone: "green" | "amber" | "red" | "gold"; text: string; ring: string; say: string }> = {
  low: { label: "Low", tone: "green", text: "text-green", ring: "border-green/50", say: "Nothing suggests an attack in progress." },
  elevated: { label: "Elevated", tone: "gold", text: "text-gold", ring: "border-gold/60", say: "Early signs: someone is probing or guessing. Keep an eye on it." },
  high: { label: "High", tone: "amber", text: "text-amber", ring: "border-amber/70", say: "An attack is under way. Act on the paths below." },
  critical: { label: "Critical", tone: "red", text: "text-red-soft", ring: "border-red/80", say: "An attacker may already be inside an account. Contain it now." },
};
const SEV: Record<AlertSeverity, { tone: "mute" | "gold" | "amber" | "red"; label: string }> = {
  low: { tone: "mute", label: "Low" }, medium: { tone: "gold", label: "Medium" }, high: { tone: "amber", label: "High" }, critical: { tone: "red", label: "Critical" },
};
const STAGE_HIT: Record<ThreatLevel, string> = {
  low: "border-green/50 bg-green/15 text-green", elevated: "border-gold/60 bg-gold/15 text-gold",
  high: "border-amber/60 bg-amber/15 text-amber", critical: "border-red/70 bg-red/15 text-red-soft",
};
const techniqueUrl = (t: string) => "https://attack.mitre.org/techniques/" + t.replace(".", "/") + "/";
const DURATIONS = [["60", "1 hour"], ["1440", "24 hours"], ["10080", "7 days"], ["", "Until unblocked"]] as const;

export function ThreatPanel({ onShowInTrail }: { onShowInTrail: (text: string) => void }) {
  const toast = useToast();
  const r = useAsync(() => get<ThreatOverview>("/v1/security/threats"), []);
  const { reload } = r;
  useEffect(() => { const t = setInterval(reload, 30000); return () => clearInterval(t); }, [reload]);
  const [showAll, setShowAll] = useState(false);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast(ok); reload(); } catch (e) { toast(errText(e), true); }
  };

  if (!r.data) return <Card className="mb-4">{r.error != null ? <LoadError error={r.error} /> : <Loading label="Checking for threats…" />}</Card>;
  const o = r.data;
  const L = LEVEL[o.level];
  const active = o.alerts.filter((a) => a.status !== "resolved");
  const list = showAll ? o.alerts : active;

  return (
    <section className="threats mb-5 space-y-4" aria-label="Threats">
      {/* ---- level */}
      <Card className={cx("threat-level flex flex-wrap items-center gap-5 border-2", L.ring)}>
        <div data-level={o.level} className={cx("threat-gauge grid size-24 shrink-0 place-items-center rounded-full border-4 text-center", L.ring)}>
          <div>
            <div className={cx("text-3xl leading-none font-bold tabular-nums", L.text)}>{o.score}</div>
            <div className="mt-1 text-[10px] tracking-[0.12em] text-mute uppercase">risk / 100</div>
          </div>
        </div>
        <div className="min-w-0 flex-1 sm:min-w-[220px]">
          <div className="text-[11px] font-semibold tracking-[0.12em] text-mute uppercase">Threat level</div>
          <div className={cx("text-2xl font-bold", L.text)}>{L.label}</div>
          <p className="mt-0.5 text-sm text-mute">{L.say}</p>
        </div>
        <div className="grid grid-cols-2 gap-4 text-center xs:grid-cols-4">
          {[["Open alerts", o.counts.open, o.counts.open ? "text-amber" : "text-green"], ["Critical", o.counts.critical, o.counts.critical ? "text-red-soft" : "text-mute"], ["High", o.counts.high, o.counts.high ? "text-amber" : "text-mute"], ["Blocked", o.counts.blocked, "text-aqua"]].map(([l, v, t]) => (
            <div key={l as string}><div className={cx("text-2xl font-bold tabular-nums", t as string)}>{v}</div><div className="text-[11px] text-mute">{l}</div></div>
          ))}
        </div>
      </Card>

      {/* ---- attack paths */}
      {o.paths.length > 0 && (
        <div>
          <SectionTitle className="flex items-center gap-1.5"><Crosshair className="size-3.5" />Attack paths · how far each source got</SectionTitle>
          <div className="space-y-3">
            {o.paths.slice(0, 6).map((p) => <PathCard key={p.source.type + p.source.value} p={p} alerts={o.alerts} act={act} onShowInTrail={onShowInTrail} />)}
          </div>
        </div>
      )}
      {o.paths.length === 0 && (
        <Card className="flex items-center gap-3 text-sm text-mute"><ShieldCheck className="size-5 text-green" />No attack paths open. The detectors watch every sign-in, refused request, permission change and payment callback.</Card>
      )}

      <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        {/* ---- alerts */}
        <Card>
          <div className="mb-2 flex items-center justify-between gap-2">
            <SectionTitle className="mb-0 flex items-center gap-1.5"><Radar className="size-3.5" />Detections · MITRE ATT&CK</SectionTitle>
            <button type="button" className="cursor-pointer text-xs text-aqua" onClick={() => setShowAll((v) => !v)}>{showAll ? "Hide resolved" : "Show resolved too"}</button>
          </div>
          {list.length === 0 ? <p className="py-3 text-sm text-mute">No detections.</p> : (
            <ul className="m-0 list-none divide-y divide-edge/[0.06] p-0">
              {list.slice(0, 40).map((a) => <AlertRow key={a.id} a={a} act={act} onShowInTrail={onShowInTrail} />)}
            </ul>
          )}
        </Card>

        {/* ---- blocked addresses */}
        <Card>
          <SectionTitle className="flex items-center gap-1.5"><Ban className="size-3.5" />Blocked addresses</SectionTitle>
          {o.blocked.length === 0 ? <p className="text-sm text-mute">None. Attackers are blocked here automatically for 30 minutes.</p> : (
            <ul className="m-0 list-none divide-y divide-edge/[0.06] p-0">
              {o.blocked.map((b) => (
                <li key={b.ip} className="blocked-ip flex items-center justify-between gap-3 py-2.5" data-ip={b.ip}>
                  <div className="min-w-0">
                    <div className="font-mono text-sm">{b.ip}</div>
                    <div className="text-xs text-mute">{b.reason} · {b.auto ? "automatic" : "by " + (b.blockedBy || "admin")} · {b.expiresAt ? "until " + new Date(b.expiresAt).toLocaleString("en-GB", { timeZone: "Africa/Nairobi", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "until unblocked"}</div>
                  </div>
                  <AsyncButton size="sm" variant="ghost" onClick={() => act(() => post("/v1/security/unblock", { ip: b.ip }), `${b.ip} unblocked`)}><Unlock className="size-3.5" />Unblock</AsyncButton>
                </li>
              ))}
            </ul>
          )}
          <BlockForm onBlock={(ip, minutes, reason) => act(() => post("/v1/security/blocks", { ip, minutes: minutes ? Number(minutes) : undefined, reason: reason || undefined }), `${ip} blocked`)} />
        </Card>
      </div>
    </section>
  );
}

function PathCard({ p, alerts, act, onShowInTrail }: { p: AttackPath; alerts: SecurityAlert[]; act: (fn: () => Promise<unknown>, ok: string) => Promise<void>; onShowInTrail: (t: string) => void }) {
  const [confirmOff, setConfirmOff] = useState<string | null>(null);
  const mine = alerts.filter((a) => p.alertIds.includes(a.id));
  // Accounts involved that are real staff accounts (not guessed names): candidates to switch off.
  const accountIds = [...new Set(mine.filter((a) => a.actorName && a.actorId).map((a) => a.actorId as string))];
  const names = Object.fromEntries(mine.map((a) => [a.actorId, a.actorName]));
  const last = p.stages.reduce((i, s, k) => (s.hit ? k : i), -1);
  return (
    <Card className={cx("attack-path", p.level === "critical" && "border-red/50")}>
      <div data-source={p.source.value} className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <StatusPill tone={LEVEL[p.level].tone} caps pulse={p.level === "critical"}>{LEVEL[p.level].label} · {p.score}</StatusPill>
          <span className="truncate font-mono text-sm">{p.source.type === "ip" ? p.source.value : "Account " + p.source.value}</span>
          {p.blocked && <StatusPill tone="aqua">Blocked</StatusPill>}
        </div>
        <span className="text-xs text-mute">{p.accounts.length ? "Accounts: " + p.accounts.join(", ") + " · " : ""}last seen {ago(p.lastSeen)}</span>
      </div>

      {/* kill chain */}
      <ol className="kill-chain m-0 mt-3 flex list-none gap-1 overflow-x-auto p-0 pb-1">
        {p.stages.map((s, k) => (
          <li key={s.key} className="flex shrink-0 items-center gap-1">
            <span title={`${s.label} (${s.id})${s.alerts ? ` · ${s.alerts} detection${s.alerts > 1 ? "s" : ""}` : ""}`}
              className={cx("stage rounded-lg border px-2 py-1.5 text-[11px] leading-tight whitespace-nowrap", s.hit ? "hit font-semibold " + STAGE_HIT[p.level] : s.label === p.likelyNext ? "next border-dashed border-edge/30 text-fg/80" : "border-edge/[0.07] text-mute/70")}>
              {s.label}
              <span className="block text-[9px] opacity-70">{s.id}</span>
            </span>
            {k < p.stages.length - 1 && <ChevronRight className={cx("size-3 shrink-0", k < last ? "text-fg/50" : "text-mute/30")} />}
          </li>
        ))}
      </ol>

      <div className="mt-3 grid gap-2 text-sm md:grid-cols-[auto_1fr]">
        <span className="text-mute">Reached</span><b className="font-semibold">{p.reached}{p.likelyNext && <span className="font-normal text-mute"> · usually next: <b className="font-semibold text-fg">{p.likelyNext}</b></span>}</b>
        {p.advice && <><span className="text-mute">Do now</span><span className="advice">{p.advice}</span></>}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {p.source.type === "ip" && !p.blocked && (
          <AsyncButton size="sm" variant="danger" onClick={() => act(() => post("/v1/security/blocks", { ip: p.source.value, minutes: 1440, reason: "attack path: " + p.reached.toLowerCase() }), `${p.source.value} blocked for 24 hours`)}><Ban className="size-3.5" />Block address (24 h)</AsyncButton>
        )}
        {accountIds.map((id) => confirmOff === id ? (
          <span key={id} className="flex items-center gap-1.5">
            <AsyncButton size="sm" variant="danger" onClick={() => act(() => post(`/v1/admin/users/${id}/disable`), `${names[id] || id} switched off`)}>Yes, switch off {names[id] || id}</AsyncButton>
            <Button size="sm" variant="subtle" onClick={() => setConfirmOff(null)}>Cancel</Button>
          </span>
        ) : (
          <Button key={id} size="sm" variant="ghost" onClick={() => setConfirmOff(id)}><UserX className="size-3.5" />Switch off {names[id] || id}</Button>
        ))}
        <AsyncButton size="sm" variant="ghost" onClick={() => act(async () => { for (const id of p.alertIds) await post(`/v1/security/alerts/${id}`, { status: "resolved" }); }, "Marked as handled")}><CheckCheck className="size-3.5" />Mark handled</AsyncButton>
        <Button size="sm" variant="subtle" onClick={() => onShowInTrail(p.source.value)}><Eye className="size-3.5" />Show in audit trail</Button>
      </div>
    </Card>
  );
}

function AlertRow({ a, act, onShowInTrail }: { a: SecurityAlert; act: (fn: () => Promise<unknown>, ok: string) => Promise<void>; onShowInTrail: (t: string) => void }) {
  const s = SEV[a.severity];
  const set = (status: SecurityAlert["status"], ok: string) => act(() => post(`/v1/security/alerts/${a.id}`, { status }), ok);
  return (
    <li className={cx("sec-alert py-2.5", a.status === "resolved" && "opacity-60")} data-kind={a.kind} data-status={a.status}>
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={s.tone} pulse={a.severity === "critical" && a.status === "open"}>{s.label}</StatusPill>
        <b className="font-semibold">{a.title}</b>
        {a.count > 1 && <span className="text-xs text-mute">×{a.count}</span>}
        {a.status !== "open" && <span className="text-xs text-mute">· {a.status}{a.handledBy ? " by " + a.handledBy : ""}</span>}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-mute">
        <a href={techniqueUrl(a.technique)} target="_blank" rel="noreferrer noopener" className="technique rounded border border-violet/40 px-1.5 font-mono text-violet no-underline hover:bg-violet/10" title={a.techniqueName || undefined}>{a.technique}</a>
        <span>{a.tacticLabel}{a.tacticId ? ` (${a.tacticId})` : ""}</span>
        {a.ip && <button type="button" className="cursor-pointer font-mono text-aqua" onClick={() => onShowInTrail(a.ip!)}>{a.ip}</button>}
        {(a.actorName || a.actorId) && <span>· {a.actorName || a.actorId}</span>}
        <span>· {ago(a.lastSeen)}</span>
      </div>
      <div className="mt-1.5 flex gap-1.5">
        {a.status === "open" && <AsyncButton size="sm" variant="ghost" onClick={() => set("acknowledged", "Acknowledged")}><ShieldAlert className="size-3.5" />Acknowledge</AsyncButton>}
        {a.status !== "resolved" && <AsyncButton size="sm" variant="ghost" onClick={() => set("resolved", "Resolved")}><CheckCheck className="size-3.5" />Resolve</AsyncButton>}
        {a.status === "resolved" && <AsyncButton size="sm" variant="subtle" onClick={() => set("open", "Reopened")}><ShieldOff className="size-3.5" />Reopen</AsyncButton>}
      </div>
    </li>
  );
}

function BlockForm({ onBlock }: { onBlock: (ip: string, minutes: string, reason: string) => Promise<void> }) {
  const [ip, setIp] = useState("");
  const [minutes, setMinutes] = useState("1440");
  const [reason, setReason] = useState("");
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!ip.trim()) return;
    await onBlock(ip.trim(), minutes, reason.trim());
    setIp(""); setReason("");
  };
  return (
    <form className="mt-3 space-y-2 border-t border-edge/[0.06] pt-3" onSubmit={(e) => void submit(e)}>
      <div className="text-xs font-semibold text-mute">Block an address by hand</div>
      <div className="flex gap-2">
        <Input id="block-ip" placeholder="e.g. 203.0.113.7" value={ip} onChange={(e) => setIp(e.target.value)} className="font-mono" />
        <Select aria-label="How long" value={minutes} onChange={(e) => setMinutes(e.target.value)} className="w-40 shrink-0">
          {DURATIONS.map(([v, l]) => <option key={l} value={v}>{l}</option>)}
        </Select>
      </div>
      <Input id="block-reason" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <AsyncButton size="sm" variant="danger" onClick={() => submit()}><Ban className="size-3.5" />Block</AsyncButton>
    </form>
  );
}
