// Maiki Jobs: the technician's phone view. Big buttons, one job at a time, and it keeps working
// when the signal drops (see outbox.ts).
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlarmClock, BatteryLow, BellRing, Building2, CheckCheck, ChevronLeft, ChevronRight, CircleCheck, CircleHelp, CircleX, CloudUpload, Flame, Hand, Inbox, KeyRound, Languages, ListChecks, LogOut, Mail, Phone, Play, ShieldCheck, Smartphone, StickyNote, UserRound, WifiOff, Wrench, Zap } from "lucide-react";
import { errText, get, getToken, isApiError, setToken } from "../../api/client";
import type { Me, Queue, ResolutionCode, RoomDetail, SignInResult, Ticket, TicketDetail } from "../../api/types";
import { ChangePassword } from "../../auth/ChangePassword";
import { LoginScreen } from "../../auth/LoginScreen";
import { useToast, useToastClearance } from "../../components/toast";
import { BottomSheet } from "../../components/sheet";
import { AsyncButton, Button, Freshness, IconTile, Input, Loading, SectionTitle, Select, SlaBar, Textarea, Timeline, slaTone, type TileTone } from "../../components/ui";
import { InboxBell } from "../../components/inbox";
import { LiveAlerts } from "../../components/livealerts";
import { ThemeButton } from "../../components/theme";
import { useAsync, useHash, useKeepAlive, useSignedOut } from "../../hooks";
import { cx, left } from "../../lib/format";
import { CAT, CODES, NEXT, OPEN_STATUSES, PRIORITIES, PRIORITY_INFO, STATUS } from "../../lib/labels";
import { IncidentType, PRIORITY_EDGE, PriorityBadge } from "../../components/incident";
import { loadJson, saveJson } from "../../lib/storage";
import { useOutbox, type Outbox } from "./outbox";
import { SurfaceWaves, Underwater } from "../../components/underwater";
import { RoomStateBadge } from "../portal/roomStates";
import { PhotoAttach } from "../../components/photo";
import { ClockLine } from "../../components/clock";
import { locale, setLang, t, tn, useLang } from "../../i18n";
import { LangButton } from "../../components/lang";
import { PushButton } from "../../components/push";
import { resyncPush, type PushState } from "../../lib/push";
import { StepUpDialog } from "../../components/stepup";
import { AlertsForm, LangChoice, MfaSetup, MotionSwitch, SignInEmail, SignOutEverywhere } from "../../components/account";
import { ThemeSwitch } from "../../components/theme";
const tr = t; // inside JobView, `t` is the ticket

// One-tap updates, like quick replies in a chat. "status" also moves the job when that is allowed.
// "progress": when you were sent to this job, these also tell the property you are coming / have arrived.
const QUICK: { text: string; status?: "in_progress"; progress?: "on_the_way" | "arrived" }[] = [
  { text: "On my way.", progress: "on_the_way" },
  { text: "Arrived. Working on it now.", status: "in_progress", progress: "arrived" },
  { text: "Waiting for parts. Will be back to finish." },
  { text: "Need access to the room. Please let me in." },
  { text: "Fixed. Please check it works." },
];

type Screen = { k: "loading" } | { k: "login" } | { k: "password"; forced: boolean } | { k: "app"; me: Me };

export function TechApp() {
  const lang = useLang();
  const [screen, setScreen] = useState<Screen>({ k: "loading" });

  const start = useCallback(async () => {
    setScreen({ k: "loading" });
    try {
      const me = await get<Me>("/v1/me");
      saveJson("maiki.me", me);
      if (me.lang) setLang(me.lang);
      void resyncPush();
      setScreen({ k: "app", me });
    } catch (e) {
      // Offline with a saved sign-in: carry on with what we know.
      const saved = isApiError(e) && e.offline && getToken() ? loadJson<Me | null>("maiki.me", null) : null;
      setScreen(saved ? { k: "app", me: saved } : { k: "login" });
    }
  }, []);

  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
    void start();
  }, [start]);
  useSignedOut(() => setScreen({ k: "login" }));
  useKeepAlive(screen.k === "app", () => setScreen({ k: "login" }));

  let content: ReactNode;
  if (screen.k === "loading") content = <div className="relative z-10 grid min-h-screen place-items-center"><Loading label="Diving in…" /></div>;
  else if (screen.k === "login") content = <LoginScreen onSignedIn={(r: SignInResult) => (r.mustChangePassword ? setScreen({ k: "password", forced: true }) : void start())} />;
  else if (screen.k === "password") content = <ChangePassword forced={screen.forced} onDone={() => void start()} />;
  else content = <Jobs key={lang} me={screen.me} onChangePassword={() => setScreen({ k: "password", forced: false })} />;
  return <div className="fx tech-app"><Underwater />{content}<StepUpDialog /></div>;
}

function Jobs({ me, onChangePassword }: { me: Me; onChangePassword: () => void }) {
  const hash = useHash();
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const box = useOutbox(refresh,me.id);
  const [tab, setTab] = useState<"mine" | "team">("mine");
  const { flush } = box;
  useEffect(() => { void flush(); }, [flush]);

  const m = /^#\/job\/([\w-]+)/.exec(hash);
  const account = /^#\/account/.test(hash);
  const waiting = box.count;
  return (
    <div className="relative z-10 min-h-screen pt-10">
      <LiveAlerts mode="tech" />
      <SurfaceWaves height={40} />
      {/* What the phone is doing with the work: no signal (amber), or sending what it kept (teal). Hidden when all is sent. */}
      <div id="offbar" role="status" aria-live="polite" data-state={box.offline ? "offline" : waiting ? "sending" : "sent"}
        className={cx("offline flex min-h-11 items-center justify-center gap-2 px-3 py-2 text-center text-[13.5px] font-semibold", box.offline ? "bg-amber text-[#201305]" : "bg-primary text-white", !(box.offline || waiting) && "hide")}>
        {box.offline ? <WifiOff className="size-4 shrink-0" aria-hidden /> : <CloudUpload className="size-4 shrink-0 animate-pulse motion-reduce:animate-none" aria-hidden />}
        {box.offline ? tr("Offline · {n} waiting to send", { n: waiting }) : tr("{n} waiting to send", { n: waiting })}
      </div>
      {box.problem && <div role="alert" className="problem m-3 rounded-2xl border border-red/30 bg-panel p-4">
        <p className="font-medium">{box.problem}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={box.retry}>{tr("Retry")}</Button>
          <Button variant="ghost" onClick={box.discard}>Discard action</Button>
        </div>
      </div>}
      {account ? <AccountView me={me} box={box} version={version} onChangePassword={onChangePassword} />
        : m ? <JobView key={m[1]} id={m[1]} me={me} box={box} version={version} refresh={refresh} /> : <JobList me={me} box={box} version={version} tab={tab} setTab={setTab} />}
    </div>
  );
}

function Header({ left: l, right, me }: { left: ReactNode; right?: ReactNode; me: Me }) {
  return (
    <header className="glass-strong sticky top-10 z-20 flex items-center justify-between gap-3 border-b px-4 py-3">
      {l}
      <span className="flex items-center gap-2.5 text-[13px] text-mute"><ClockLine seconds={false} className={cx("hidden text-fg/80", right ? "sm:inline" : "min-[400px]:inline")} />{right}<InboxBell ticketHref={(id) => "#/job/" + id} label={false} className="p-1.5" /><LangButton className="px-1.5 max-[379px]:hidden" /><ThemeButton className="size-8 max-[379px]:hidden" />
        <a href="#/account" className="account-link grid place-items-center rounded-full no-underline" aria-label={tr("My account")} title={tr("My account")}><Initials name={me.name} /></a>
      </span>
    </header>
  );
}

// Letters only: "Joel (Technician)" gives "JT", not "J(".
const initialsOf = (name: string) => name.split(/\s+/).map((w) => w.match(/\p{L}/u)?.[0] || "").filter(Boolean).slice(0, 2).join("").toUpperCase() || "?";
/** A round gold badge with the person's initials: the way into their account page. */
function Initials({ name, big }: { name: string; big?: boolean }) {
  return big
    ? <IconTile tone="gold" size="xl" className="rounded-full!"><b>{initialsOf(name)}</b></IconTile>
    : <span aria-hidden className="grid size-8 place-items-center rounded-full bg-linear-to-b from-[#ddb83a] to-[#b38f1c] text-[12px] font-black text-[#16222a] shadow-[0_0_0_2px_rgb(201_162_39/0.25),0_6px_14px_-6px_rgb(201_162_39/0.9)] transition hover:scale-105">{initialsOf(name)}</span>;
}

// Phones: one column. Tablets and up: wider, with jobs in two (then three) columns.
const Wrap = ({ children, wide }: { children: ReactNode; wide?: boolean }) => (
  <div className={cx("wrap mx-auto px-3 pt-3 pb-32 xs:px-4", wide ? "max-w-[520px] md:max-w-3xl lg:max-w-5xl 2xl:max-w-7xl" : "max-w-[520px] md:max-w-2xl lg:max-w-3xl")}>{children}</div>
);

function offlineText(e: unknown) {
  return isApiError(e) && e.offline ? t("No signal and this page was not saved on the phone yet.") : errText(e);
}

function JobList({ me, box, version, tab, setTab }: { me: Me; box: Outbox; version: number; tab: "mine" | "team"; setTab: (t: "mine" | "team") => void }) {
  const q = useAsync(() => box.cached<Queue>("q:" + tab, "/v1/support/queue" + (tab === "mine" ? "?mine=1" : "")), [tab, version], { refreshOnFocus: true, live: ["ticket"] });
  const tickets = q.data ? (tab === "mine" ? q.data.tickets : q.data.tickets.filter((t) => t.status === "new")) : [];
  // Keep each of my open jobs (and its room) on the phone, so any of them opens with no signal, not only those opened before.
  const { prefetch } = box;
  useEffect(() => {
    if (tab !== "mine" || !q.data || box.offline) return;
    prefetch(q.data.tickets.flatMap((t): [string, string][] => [["t:" + t.id, "/v1/tickets/" + t.id],
      ...(t.roomNumber ? [["r:" + t.propertyId + ":" + t.roomNumber, `/v1/properties/${t.propertyId}/rooms/${t.roomNumber}`] as [string, string]] : [])]));
  }, [q.data, tab, prefetch, box.offline]);
  return (
    <>
      <Header left={<b className="flex items-center gap-2 font-display text-[17px]"><span className="grid size-7 place-items-center rounded-md bg-gold text-xs font-black text-ink">M</span>Maiki Jobs</b>} right={<span className="hidden min-[420px]:inline">{me.name.split(" ")[0]}</span>} me={me} />
      <Wrap wide>
        <div className="tabs my-2 grid grid-cols-2 gap-1 rounded-full border border-edge/10 bg-abyss/40 p-1" role="tablist" aria-label={t("Jobs")}>
          {([["mine", "My jobs"], ["team", "Waiting for someone"]] as const).map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={cx("min-h-12 cursor-pointer rounded-full px-3 py-2.5 text-sm transition", tab === k ? "on bg-gold font-semibold text-ink" : "text-fg")}
            >
              {t(label)}
            </button>
          ))}
        </div>
        <div className="mb-1 flex justify-end"><Freshness at={q.updatedAt} loading={q.loading} onRefresh={q.reload} /></div>
        {!q.data && q.loading && <Loading />}
        {!q.data && q.error != null && <ErrorSheet text={offlineText(q.error)} />}
        {q.data && (tickets.length ? <JobGroups tickets={tickets} pending={box.pending} /> : (
          <div className="mt-12 flex flex-col items-center gap-3 text-center text-mute">
            <IconTile icon={Inbox} tone="teal" size="lg" />
            {tab === "mine" ? t("No jobs for you right now.") : t("Nothing waiting.")}
          </div>
        ))}
        <Sheet className="push-card mt-6">
          <div className="mb-1 flex items-center gap-2 text-sm font-semibold"><IconTile icon={BellRing} tone="aqua" size="sm" />{t("Phone alerts")}</div>
          <PushButton />
        </Sheet>
        <p className="saved-on-phone mt-2 text-center text-xs text-mute" data-persistent={box.persistent ? "1" : "0"}>
          {box.persistent
            ? t("Work without signal is kept on this phone{kept}.", { kept: box.stored.persisted ? "" : t(" (the browser may clear it if space runs out)") })
            : t("This browser keeps work without signal only while this tab is open.")}
          {box.stored.actions ? " " + t("{n} waiting, photos {mb} MB.", { n: box.stored.actions, mb: (box.stored.photoBytes / 1e6).toFixed(1) }) : ""}
        </p>
      </Wrap>
    </>
  );
}

/** Jobs grouped by priority (most urgent first), each group sorted by its fix deadline. */
function JobGroups({ tickets: all, pending }: { tickets: Ticket[]; pending: Outbox["pending"] }) {
  // Sent to more than one property today: pick one to see only its jobs (or all of them).
  const places = [...new Map(all.map((t) => [t.propertyId, t.propertyName || tr("Property")])).entries()];
  const [place, setPlace] = useState("");
  const tickets = place && places.some(([id]) => id === place) ? all.filter((t) => t.propertyId === place) : all;
  return (
    <>
      {places.length > 1 && (
        <div className="job-places mt-3 flex flex-wrap gap-2" role="group" aria-label="Jobs by property">
          {[["", t("All places")] as [string, string], ...places].map(([id, name]) => (
            <button key={id || "all"} type="button" aria-pressed={place === id} onClick={() => setPlace(id)}
              className={cx("min-h-12 cursor-pointer rounded-full border px-4 py-1.5 text-[13px]", place === id ? "border-gold bg-gold/15 font-semibold text-gold" : "border-edge/12 text-mute")}>
              {name}{id ? ` (${all.filter((t) => t.propertyId === id).length})` : ""}
            </button>
          ))}
        </div>
      )}
      {PRIORITIES.map((p) => {
        const list = tickets.filter((t) => t.priority === p).sort((a, b) => +new Date(a.resolveDue) - +new Date(b.resolveDue));
        if (!list.length) return null;
        return (
          <section key={p} className="job-group mt-4" aria-label={`${PRIORITY_INFO[p].name} jobs`} data-priority={p}>
            <h2 className="mb-1 flex items-center gap-2 text-[12px] font-semibold text-mute">
              <PriorityBadge p={p} /> {tn(list.length, "{n} job", "{n} jobs")} · {t("fix within {fix}", { fix: PRIORITY_INFO[p].fix })}
            </h2>
            <div className="grid grid-cols-1 gap-x-3 md:grid-cols-2 2xl:grid-cols-3">{list.map((t) => <JobCard key={t.id} t={t} waiting={waitingFor(pending, t.id)} />)}</div>
          </section>
        );
      })}
    </>
  );
}

/** How many actions kept on the phone still have to reach this job. */
const waitingFor = (pending: Outbox["pending"], id: string) => pending.filter((a) => a.path.startsWith(`/v1/tickets/${id}/`)).length;

/** Kept on the phone, not sent yet: shown on the job's card and on the job itself. */
function WaitingNote({ n, long }: { n: number; long?: boolean }) {
  if (!n) return null;
  return (
    <span className="job-waiting inline-flex items-center gap-1.5 rounded-full bg-amber/15 px-2.5 py-1 text-[12.5px] font-semibold text-amber-soft" data-waiting={n}>
      <CloudUpload className="size-3.5 shrink-0" aria-hidden />
      {long ? tn(n, "{n} update saved on this phone, waiting to send", "{n} updates saved on this phone, waiting to send") : tn(n, "{n} waiting to send", "{n} waiting to send")}
    </span>
  );
}

/** One job: where (room, big), what (incident type), how urgent (priority), and the clock. The whole card is the
 *  button, at least 88 px tall, with an arrow to say it opens. */
function JobCard({ t, waiting }: { t: Ticket; waiting: number }) {
  const place = t.roomNumber ? t.roomNumber : null;
  return (
    <a href={"#/job/" + t.id} data-ticket={t.id}
      className={cx("job glass my-2 flex min-h-22 items-stretch gap-3 rounded-2xl border border-l-4 py-3 pr-2 pl-3 text-fg no-underline transition active:scale-[0.99] hover:border-edge/15", PRIORITY_EDGE[t.priority])}>
      <div className="room-box grid w-[68px] shrink-0 place-items-center rounded-xl bg-abyss/50 py-1.5 text-center xs:w-[76px]">
        <span className="text-[11.5px] font-semibold text-mute">{place ? tr("Room") : tr("Where")}</span>
        <b className={cx("font-display leading-none tabular-nums", place ? "text-2xl xs:text-[28px]" : "text-sm")}>{place || tr("Property")}</b>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <PriorityBadge p={t.priority} />
          <span className={cx("ml-auto text-xs whitespace-nowrap", slaTone(t.sla))}>{t.sla === "done" ? "" : t.sla === "paused" ? tr("paused") : left(t.resolveDue)}</span>
        </div>
        <IncidentType category={t.category} className="mt-1.5 text-[13px] font-semibold text-aqua" />
        <div className="mt-0.5 truncate font-semibold">{t.title}</div>
        <div className="truncate text-xs text-mute">{[t.propertyName, STATUS[t.status], t.number].filter(Boolean).join(" · ")}</div>
        {waiting > 0 && <div className="mt-1.5"><WaitingNote n={waiting} /></div>}
      </div>
      <ChevronRight className="size-5 shrink-0 self-center text-mute" aria-hidden />
    </a>
  );
}

const Sheet = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cx("sheet glass my-3 rounded-2xl border p-4", className)}>{children}</div>
);
const ErrorSheet = ({ text }: { text: string }) => <Sheet><p className="err text-red-soft">{text}</p></Sheet>;

const DEVICE_TONE: Record<string, [string, typeof CircleCheck, TileTone]> = {
  online: ["text-green", CircleCheck, "green"],
  offline: ["text-red", CircleX, "red"],
  low_battery: ["text-amber", BatteryLow, "amber"],
};

function JobView({ id, me, box, version, refresh }: { id: string; me: Me; box: Outbox; version: number; refresh: () => void }) {
  const toast = useToast();
  const [sheet, setSheet] = useState<null | "note" | "resolve">(null);
  const barRef = useRef<HTMLDivElement>(null);
  useToastClearance(barRef);
  const r = useAsync(async () => {
    const d = await box.cached<TicketDetail>("t:" + id, "/v1/tickets/" + id);
    let room: RoomDetail | null = null;
    if (d.ticket.roomNumber) {
      try { room = await box.cached<RoomDetail>("r:" + d.ticket.propertyId + ":" + d.ticket.roomNumber, `/v1/properties/${d.ticket.propertyId}/rooms/${d.ticket.roomNumber}`); } catch { /* room box is optional */ }
    }
    return { d, room };
  }, [id, version], { live: (e) => e.type === "ticket" && e.ticketId === id });

  if (!r.data) {
    return (
      <>
        <Header me={me} left={<a href="#/" className="inline-flex items-center gap-1 no-underline"><ChevronLeft className="size-4" />{tr("Back")}</a>} right={me.name.split(" ")[0]} />
        <Wrap>{r.error != null ? <ErrorSheet text={offlineText(r.error)} /> : <Loading />}</Wrap>
      </>
    );
  }

  const { d, room } = r.data;
  const t = d.ticket, p = d.permissions;
  const open = OPEN_STATUSES.includes(t.status);
  const doAct = async (label: string, path: string, body: unknown) => { await box.act(label, path, body); setSheet(null); refresh(); };
  const canMaint = (me.permissions || []).includes("rooms.maintenance");
  const roomAct = async (action: "start_maintenance" | "end_maintenance", label: string) => {
    await box.act(label, `/v1/properties/${t.propertyId}/rooms/${t.roomNumber}/action`, { action });
    refresh();
  };

  // The action bar, in thumb reach: the next step is the one filled button (take it, start it, or mark it fixed);
  // the others are outlined. Each is at least 56 px tall.
  const acts: { key: string; icon?: typeof Hand; label: string; run: () => Promise<unknown> | void; async?: boolean }[] = [];
  if (open && p.work) {
    if (t.assigneeId !== me.id) acts.push({ key: "take", icon: Hand, label: tr("Take job"), async: true, run: () => doAct(tr("Taken"), `/v1/tickets/${id}/assign`, { assigneeId: me.id }) });
    if ((NEXT[t.status] || []).includes("in_progress")) {
      acts.push({ key: "start", icon: Play, label: t.status === "pending_customer" ? tr("Resume") : tr("Start work"), async: true, run: () => doAct(tr("Work started"), `/v1/tickets/${id}/status`, { status: "in_progress" }) });
    }
    acts.push({ key: "note", icon: StickyNote, label: tr("Note"), run: () => setSheet("note") });
    acts.push({ key: "fixed", icon: CheckCheck, label: tr("Fixed"), run: () => setSheet("resolve") });
  } else if (t.status === "resolved" && p.confirm) {
    acts.push({ key: "close", label: tr("Close"), async: true, run: () => doAct(tr("Closed"), `/v1/tickets/${id}/status`, { status: "closed" }) });
  }
  const main = (acts.find((a) => a.key === "take" || a.key === "start") || acts.find((a) => a.key === "fixed" || a.key === "close"))?.key;
  const bar = acts.map((a) => {
    const inner = <>{a.icon && <a.icon className="size-5" aria-hidden />}{a.label}</>;
    const props = { key: a.key, size: "bar" as const, variant: a.key === main ? "primary" as const : "ghost" as const, "data-act": a.key, "data-main": a.key === main ? "1" : undefined };
    return a.async ? <AsyncButton {...props} onClick={a.run}>{inner}</AsyncButton> : <Button {...props} onClick={a.run}>{inner}</Button>;
  });
  const waiting = waitingFor(box.pending, id);

  return (
    <>
      <Header me={me} left={<a href="#/" className="inline-flex items-center gap-1 no-underline"><ChevronLeft className="size-4" />{tr("Jobs")}</a>} right={<PriorityBadge p={t.priority} />} />
      <Wrap>
        <Sheet className={cx("job-sheet border-l-4", PRIORITY_EDGE[t.priority])}>
          <div className="flex items-start gap-3">
            <div className="grid w-[76px] shrink-0 place-items-center rounded-xl bg-abyss/50 py-2 text-center">
              <span className="text-[11.5px] font-semibold text-mute">{t.roomNumber ? tr("Room") : tr("Where")}</span>
              <b className={cx("leading-none tabular-nums", t.roomNumber ? "text-3xl" : "text-sm")}>{t.roomNumber || tr("Property")}</b>
            </div>
            <div className="min-w-0 flex-1">
              <IncidentType category={t.category} className="text-sm font-semibold text-aqua" />
              <div className="big mt-0.5 font-display text-lg leading-snug font-bold xs:text-xl">{t.title}</div>
            </div>
          </div>
          {waiting > 0 && <div className="mt-3"><WaitingNote n={waiting} long /></div>}
          <dl className="job-facts mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-edge/[0.06] pt-3 text-sm sm:grid-cols-3">
            <Fact k={tr("Property")} v={t.propertyName || "—"} />
            <Fact k={tr("Room")} v={t.roomNumber ? `${t.roomNumber}${room ? ` · ${tr("floor {f}", { f: room.room.floor === 0 ? "G" : room.room.floor })}` : ""}` : tr("Whole property")} />
            <Fact k={tr("Incident")} v={CAT[t.category]} />
            <Fact k={tr("Priority")} v={`${t.priority} · ${PRIORITY_INFO[t.priority].name}`} hint={PRIORITY_INFO[t.priority].meaning} />
            <Fact k={tr("Status")} v={STATUS[t.status]} />
            <Fact k={tr("Fix due")} v={t.sla === "done" ? tr("Done") : t.sla === "paused" ? tr("Paused") : left(t.resolveDue)} />
            <Fact k={tr("Reported")} v={new Date(t.createdAt).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} />
            <Fact k={tr("Ticket")} v={t.number} />
            {t.dispatch && <Fact k={tr("Sent by")} v={t.dispatch.byName || "—"} />}
          </dl>
        </Sheet>
        {t.description && <Sheet><SectionTitle>{tr("What was reported")}</SectionTitle><div className="wrap-break-word whitespace-pre-wrap">{t.description}</div></Sheet>}
        <SlaBar t={t} />
        <div className="mt-1 mb-2 text-xs text-mute">{t.sla === "done" ? "" : t.sla === "paused" ? tr("Clock paused: waiting on customer") : tr("Fix due {when}", { when: left(t.resolveDue) })}</div>
        {room && (
          <Sheet>
            <div className="mb-2.5 flex items-center justify-between gap-2"><h3 className="text-[12px] font-semibold text-mute">{tr("Room {n}", { n: t.roomNumber! })} · {room.type.name}</h3>{room.room.state && <RoomStateBadge state={room.room.state} />}</div>
            <div className="divide-y divide-edge/[0.06]">
              {room.devices.map((x) => {
                const [tone, Icon, tile] = DEVICE_TONE[x.status] || ["text-mute", CircleCheck, "mute"];
                return (
                  <div key={x.kind + x.label} className="dev flex items-center justify-between gap-3 py-2">
                    <div>{x.label}{x.detail && <div className="text-xs text-mute">{x.detail}</div>}</div>
                    <b className={cx("inline-flex items-center gap-2 text-sm whitespace-nowrap", tone)}><IconTile icon={Icon} tone={tile} size="sm" pulse={x.status === "offline"} />{tr(x.status.replace("_", " "))}</b>
                  </div>
                );
              })}
            </div>
            {canMaint && room.room.state === "maintenance" && (
              <AsyncButton className="room-act mt-3 w-full" variant="ghost" onClick={() => roomAct("end_maintenance", tr("Room {n}: maintenance finished, sent for cleaning", { n: t.roomNumber! }))}>
                <CircleCheck className="size-4" />{tr("End maintenance on room {n}", { n: t.roomNumber! })}
              </AsyncButton>
            )}
            {canMaint && ["vacant", "booked", "cleaning"].includes(room.room.state) && (
              <AsyncButton className="room-act mt-3 w-full" variant="ghost" onClick={() => roomAct("start_maintenance", tr("Room {n} is now under maintenance", { n: t.roomNumber! }))}>
                <Wrench className="size-4" />{tr("Put room {n} under maintenance", { n: t.roomNumber! })}
              </AsyncButton>
            )}
            {canMaint && room.room.state === "occupied" && <p className="mt-2.5 text-xs text-mute">{tr("Guests are in this room. Ask front desk before taking it out of service.")}</p>}
          </Sheet>
        )}
        {open && p.comment && (
          <Sheet className="quick">
            <SectionTitle className="flex items-center gap-2"><IconTile icon={Zap} tone="gold" size="sm" />{tr("Quick update")}</SectionTitle>
            <div className="flex flex-wrap gap-2">
              {QUICK.map((q) => (
                <AsyncButton
                  key={q.text}
                  variant="ghost"
                  size="sm"
                  className="quick-reply rounded-full"
                  data-progress={q.progress}
                  onClick={async () => {
                    if (q.progress && t.dispatch?.technicianId === me.id) {
                      await box.act(q.progress === "arrived" ? tr("Arrived: the property is told") : tr("On your way: the property is told"), `/v1/tickets/${id}/progress`, { step: q.progress });
                      refresh(); return;
                    }
                    const r = await box.act(tr("Sent: {text}", { text: tr(q.text) }), `/v1/tickets/${id}/comments`, { body: tr(q.text), internal: false });
                    if (r !== "failed" && q.status && p.work && (NEXT[t.status] || []).includes(q.status)) await box.act(tr("Work started"), `/v1/tickets/${id}/status`, { status: q.status });
                    refresh();
                  }}
                >
                  {tr(q.text)}
                </AsyncButton>
              ))}
            </div>
            <div className="mt-3 flex items-center gap-2 border-t border-edge/[0.06] pt-3">
              <PhotoAttach
                variant="primary"
                label={tr("Send a photo")}
                className="flex-1"
                internalNote={undefined}
                onSend={async (image, caption) => {
                  const r = await box.act(tr("Photo sent"), `/v1/tickets/${id}/photos`, { image, caption: caption || undefined });
                  if (r === "failed") throw new Error(tr("Not sent. Try again."));
                  refresh();
                }}
              />
            </div>
            <p className="mt-2 text-xs text-mute">{tr("Photos show the property what you found and what you fixed. Location data is removed before sending.")}</p>
          </Sheet>
        )}
        <Sheet>
          <SectionTitle>{tr("Timeline")}</SectionTitle>
          <Timeline events={d.timeline} relative />
        </Sheet>
      </Wrap>
      {sheet === "note" && <BottomSheet id="t-note" title={tr("Add a note")} focusField onClose={() => setSheet(null)}><NoteSheet ticket={t} internalAllowed={p.internalNote} onSend={(body, internal) => doAct(tr("Note added"), `/v1/tickets/${id}/comments`, { body, internal })} onPending={() => doAct(tr("Waiting on customer"), `/v1/tickets/${id}/status`, { status: "pending_customer" })} /></BottomSheet>}
      {sheet === "resolve" && <BottomSheet id="t-fixed" title={tr("Mark as fixed")} onClose={() => setSheet(null)}><ResolveSheet onResolve={(code, note) => (code ? doAct(tr("Resolved"), `/v1/tickets/${id}/status`, { status: "resolved", resolutionCode: code, note: note || undefined }) : (toast(tr("Choose how it was fixed"), true), Promise.resolve()))} /></BottomSheet>}
      {bar.length > 0 && (
        <div ref={barRef} className="bar glass-strong fixed inset-x-0 bottom-0 z-20 border-t px-3 pt-2.5 pb-[calc(10px+env(safe-area-inset-bottom))] backdrop-blur">
          {box.offline && <p className="bar-offline mx-auto mb-2 flex max-w-[520px] items-center justify-center gap-1.5 text-center text-[12.5px] font-semibold text-amber-soft md:max-w-2xl lg:max-w-3xl"><WifiOff className="size-3.5 shrink-0" aria-hidden />{tr("No signal: what you tap is saved on this phone and sent later.")}</p>}
          <div className="mx-auto flex max-w-[520px] gap-2 md:max-w-2xl lg:max-w-3xl">{bar}</div>
        </div>
      )}
    </>
  );
}

function Fact({ k, v, hint }: { k: string; v: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0" title={hint}>
      <dt className="text-[12px] font-semibold text-mute">{k}</dt>
      <dd className="truncate font-medium">{v}</dd>
    </div>
  );
}

function NoteSheet({ ticket, internalAllowed, onSend, onPending }: { ticket: Ticket; internalAllowed: boolean; onSend: (body: string, internal: boolean) => Promise<void>; onPending: () => Promise<void> }) {
  const [text, setText] = useState("");
  const [internal, setInternal] = useState(false);
  return (
    <div className="mt-3">
      <Textarea aria-label={t("Add a note")} placeholder={t("Update for the team…")} value={text} onChange={(e) => setText(e.target.value)} />
      {internalAllowed && (
        <label htmlFor="i" className="my-2.5 flex min-h-12 items-center gap-3 text-sm text-mute">
          <input id="i" type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
          {t("Internal (not visible to the property)")}
        </label>
      )}
      <div className="mt-3 grid gap-2">
        <AsyncButton size="lg" onClick={() => (text.trim() ? onSend(text, internal) : undefined)}>{t("Send")}</AsyncButton>
        {ticket.status !== "pending_customer" && <AsyncButton size="lg" variant="ghost" onClick={onPending} title={t("Pauses the fix clock until the guest or property answers")}>{t("Waiting on guest (pauses the clock)")}</AsyncButton>}
      </div>
    </div>
  );
}

function ResolveSheet({ onResolve }: { onResolve: (code: ResolutionCode | "", note: string) => Promise<void> }) {
  const [code, setCode] = useState<ResolutionCode | "">("");
  const [note, setNote] = useState("");
  return (
    <div className="mt-1">
      <p className="mb-3 text-sm text-mute">{t("Test it first, then record how it was fixed.")}</p>
      <Select value={code} onChange={(e) => setCode(e.target.value as ResolutionCode | "")}>
        <option value="">{t("How was it fixed?")}</option>
        {(Object.entries(CODES) as [ResolutionCode, string][]).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </Select>
      <Input className="mt-2" placeholder={t("What did you do? (optional)")} value={note} onChange={(e) => setNote(e.target.value)} />
      <AsyncButton size="lg" className="mt-3 w-full" onClick={() => onResolve(code, note)}>{t("Confirm fixed")}</AsyncButton>
    </div>
  );
}

// ------------------------------------------------------------ my account
const ROLE_NAME: Record<string, string> = { technician: "Technician", manager: "Manager", admin: "Admin", frontdesk: "Front desk", housekeeping: "Housekeeping" };
const CHANNEL_NAME: Record<string, string> = { sms: "SMS", whatsapp: "WhatsApp", none: "No alerts" };

/** One titled block of the account page, with a glowing icon tile in its heading. */
function Section({ icon, tone, title, sub, id, children }: { icon: typeof Inbox; tone: TileTone; title: string; sub?: string; id: string; children: ReactNode }) {
  return (
    <Sheet className={"acct-section acct-" + id}>
      <h2 className="mb-3 flex items-center gap-3">
        <IconTile icon={icon} tone={tone} size="md" />
        <span className="min-w-0"><span className="block text-base font-semibold">{title}</span>{sub && <span className="block text-xs text-mute">{sub}</span>}</span>
      </h2>
      {children}
    </Sheet>
  );
}

/** A row of the safety checklist: what it is, whether it is on, and why it matters. */
function SafetyRow({ id, icon, on, title, why, children }: { id: string; icon: typeof Inbox; on: boolean; title: string; why: string; children?: ReactNode }) {
  return (
    <li className="safety-row border-t border-edge/[0.06] py-3 first:border-t-0 first:pt-0" data-check={id} data-on={on ? "1" : "0"}>
      <div className="flex items-start gap-3">
        <IconTile icon={icon} tone={on ? "green" : "amber"} size="sm" pulse={!on} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <b className="text-sm">{title}</b>
            <span className={cx("safety-state inline-flex items-center gap-1 text-xs font-semibold", on ? "text-green" : "text-amber")}>{on ? <><CircleCheck className="size-3.5" />{tr("On")}</> : tr("Not yet")}</span>
          </div>
          <p className="mt-0.5 text-[13px] text-mute">{why}</p>
          {children && <div className="mt-2.5">{children}</div>}
        </div>
      </div>
    </li>
  );
}

function AccountView({ me: start, box, version, onChangePassword }: { me: Me; box: Outbox; version: number; onChangePassword: () => void }) {
  const r = useAsync(async () => { const fresh = await get<Me>("/v1/me"); saveJson("maiki.me", fresh); return fresh; }, [version]);
  const q = useAsync(() => box.cached<Queue>("q:mine", "/v1/support/queue?mine=1"), [version]);
  const [push, setPush] = useState<PushState | null>(null);
  const me = r.data || start;
  const offline = !r.data && (box.offline || (isApiError(r.error) && r.error.offline));
  const jobs = q.data?.tickets || [];
  const urgent = jobs.filter((x) => x.priority === "P1" || x.priority === "P2").length;
  const late = jobs.filter((x) => x.sla === "breached").length;
  const checks = [me.mfaEnrolled, !!me.email, push === "on", true];
  const on = checks.filter(Boolean).length;
  const where = me.propertyName || tr("Maiki staff · sent to properties as needed");

  return (
    <>
      <Header me={me} left={<a href="#/" className="inline-flex items-center gap-1 no-underline"><ChevronLeft className="size-4" />{tr("Jobs")}</a>} />
      <Wrap>
        <div className="account-page rise">
          <Sheet className="acct-profile overflow-hidden">
            <div className="flex items-center gap-4">
              <Initials name={me.name} big />
              <div className="min-w-0">
                <div className="acct-name truncate text-xl font-bold">{me.name}</div>
                <div className="acct-role text-sm font-semibold text-gold">{tr(ROLE_NAME[me.role] || me.role)}</div>
                <div className="acct-where mt-0.5 flex items-start gap-1.5 text-[13px] leading-snug text-mute"><Building2 className="mt-0.5 size-3.5 shrink-0" />{where}</div>
              </div>
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-edge/[0.06] pt-3 text-sm">
              <Fact k={tr("Phone")} v={me.phone || tr("Not added")} />
              <Fact k={tr("Alerts by")} v={tr(CHANNEL_NAME[me.notifyChannel] || me.notifyChannel)} />
            </dl>
            {offline && <p className="acct-offline mt-3 flex items-center gap-2 rounded-xl bg-amber/12 px-3 py-2 text-[13px] text-amber-soft"><WifiOff className="size-4 shrink-0" />{tr("No signal: showing what this phone saved. Changes need a connection.")}</p>}
          </Sheet>

          <Section id="today" icon={ListChecks} tone="aqua" title={tr("Today")} sub={tr("Your open jobs at a glance")}>
            <div className="grid grid-cols-3 gap-2">
              {([["open", jobs.length, tr("Open jobs"), Inbox, "aqua"], ["urgent", urgent, tr("Urgent"), Flame, urgent ? "red" : "mute"], ["late", late, tr("Overdue"), AlarmClock, late ? "amber" : "mute"]] as const).map(([k, n, label, Icon, tone]) => (
                <a key={k} href="#/" data-stat={k} className="acct-stat flex flex-col items-center gap-1.5 rounded-xl border border-edge/[0.08] bg-abyss/30 px-2 py-3 text-center text-fg no-underline transition hover:border-edge/20">
                  <IconTile icon={Icon} tone={tone} size="sm" />
                  <b className="text-2xl leading-none tabular-nums">{q.data ? n : "–"}</b>
                  <span className="text-[11px] text-mute">{label}</span>
                </a>
              ))}
            </div>
          </Section>

          <Section id="safety" icon={ShieldCheck} tone={on === 4 ? "green" : "amber"} title={tr("Account safety")} sub={tr("{n} of 4 protections on", { n: on })}>
            <div className="safety-meter mb-4 flex gap-1" role="meter" aria-label={tr("Account safety")} aria-valuemin={0} aria-valuemax={4} aria-valuenow={on}>
              {checks.map((_, i) => <span key={i} className={cx("h-1.5 flex-1 rounded-full transition", i < on ? (on === 4 ? "bg-green" : "bg-amber") : "bg-edge/10")} />)}
            </div>
            <fieldset disabled={offline} className="m-0 border-0 p-0 disabled:opacity-60">
              <ul className="m-0 list-none p-0">
                <SafetyRow id="mfa" icon={KeyRound} on={me.mfaEnrolled} title={tr("Authenticator app")} why={tr("A code from your phone at sign-in, so a stolen password alone can't open your jobs.")}>
                  {!me.mfaEnrolled && <MfaSetup me={me} />}
                </SafetyRow>
                <SafetyRow id="email" icon={Mail} on={!!me.email} title={tr("Email for a lost phone")} why={tr("If your phone is lost or broken, we email you a sign-in code.")}>
                  <SignInEmail me={me} onSaved={r.reload} bare />
                </SafetyRow>
                <SafetyRow id="push" icon={BellRing} on={push === "on"} title={tr("Alerts on this phone")} why={tr("New jobs and messages reach you even when the app is closed.")}>
                  <PushButton onState={setPush} />
                </SafetyRow>
                <SafetyRow id="password" icon={ShieldCheck} on title={tr("Your own password")} why={tr("Only you know it. Change it if anyone else may have seen it.")} />
              </ul>
            </fieldset>
          </Section>

          <Section id="signin" icon={KeyRound} tone="violet" title={tr("Password and sign-out")}>
            <fieldset disabled={offline} className="m-0 border-0 p-0 disabled:opacity-60">
              <div className="grid gap-2 sm:grid-cols-2">
                <Button variant="ghost" className="acct-password justify-start" onClick={onChangePassword}><IconTile icon={KeyRound} tone="violet" size="sm" />{tr("Change password")}<ChevronRight className="ml-auto size-4 text-mute" /></Button>
                <Button variant="ghost" className="acct-signout justify-start" onClick={() => { if (confirm(tr("Sign out of this phone?"))) { setToken(null); location.hash = ""; location.reload(); } }}><IconTile icon={LogOut} tone="mute" size="sm" />{tr("Sign out of this phone")}</Button>
              </div>
              <SignOutEverywhere />
            </fieldset>
          </Section>

          <Section id="alerts" icon={Phone} tone="teal" title={tr("Text and WhatsApp alerts")} sub={tr("For when the app is not open")}>
            <fieldset disabled={offline} className="m-0 border-0 p-0 disabled:opacity-60">
              <AlertsForm me={me} onSaved={r.reload} />
            </fieldset>
          </Section>

          <Section id="phone" icon={Smartphone} tone={box.count ? "amber" : "green"} title={tr("This phone and no signal")}>
            <ul className="m-0 list-none space-y-2 p-0 text-sm">
              <li className="flex items-center justify-between gap-3"><span className="text-mute">{tr("Work saved on this phone")}</span><b className="kept" data-persistent={box.persistent ? "1" : "0"}>{box.persistent ? (box.stored.persisted ? tr("Yes, kept safely") : tr("Yes, while space allows")) : tr("Only while this tab is open")}</b></li>
              <li className="flex items-center justify-between gap-3"><span className="text-mute">{tr("Waiting to send")}</span><b className="waiting tabular-nums">{box.count}{box.stored.photoBytes ? ` · ${(box.stored.photoBytes / 1e6).toFixed(1)} MB ${tr("photos")}` : ""}</b></li>
              <li className="flex items-center justify-between gap-3"><span className="text-mute">{tr("Connection")}</span><b className={box.offline ? "text-amber" : "text-green"}>{box.offline ? tr("No signal") : tr("Online")}</b></li>
              <li className="flex items-center justify-between gap-3"><span className="text-mute">{tr("Jobs last updated")}</span><Freshness at={q.updatedAt} loading={q.loading} onRefresh={q.reload} /></li>
            </ul>
            {box.count > 0 && <AsyncButton className="acct-flush mt-3 w-full" onClick={() => box.flush()}><IconTile icon={CloudUpload} tone="current" size="sm" />{tr("Send now")}</AsyncButton>}
          </Section>

          <Section id="look" icon={Languages} tone="gold" title={tr("Language and look")}>
            <div className="space-y-4">
              <div><div className="mb-1.5 text-sm font-semibold">{tr("Language")}</div><LangChoice /></div>
              <div><div className="mb-1.5 text-sm font-semibold">{tr("Light or dark")}</div><ThemeSwitch showLabels /></div>
              <MotionSwitch />
            </div>
          </Section>

          <Section id="help" icon={CircleHelp} tone="aqua" title={tr("Help")}>
            <div className="space-y-2">
              {([
                ["Lost your phone?", "Sign in on another phone with a code sent to your email, or with one of your recovery codes. Then ask an admin to reset your authenticator, and use Sign out all my devices."],
                ["No signal?", "Keep working. Notes, updates and photos are saved on this phone and sent by themselves when the signal comes back."],
                ["Wrong job or property?", "Add a note on the job, or call the person who sent you. Their name is on the job under Sent by."],
              ] as const).map(([q2, a]) => (
                <details key={q2} className="acct-faq group rounded-xl border border-edge/[0.08] bg-abyss/30 px-3 py-2.5">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold">{tr(q2)}<ChevronRight className="size-4 text-mute transition group-open:rotate-90" /></summary>
                  <p className="mt-2 text-[13px] text-mute">{tr(a)}</p>
                </details>
              ))}
            </div>
            <p className="mt-3 flex items-center gap-1.5 text-xs text-mute"><UserRound className="size-3.5" />{tr("Signed in as {name}", { name: me.name })}</p>
          </Section>
        </div>
      </Wrap>
    </>
  );
}
