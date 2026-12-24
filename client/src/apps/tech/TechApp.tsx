// Maiki Jobs: the technician's phone view. Big buttons, one job at a time, and it keeps working
// when the signal drops (see outbox.ts).
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BatteryLow, CheckCheck, ChevronLeft, CircleCheck, CircleX, Hand, Inbox, Play, StickyNote, WifiOff, Wrench, Zap } from "lucide-react";
import { errText, get, getToken, isApiError } from "../../api/client";
import type { Me, Queue, ResolutionCode, RoomDetail, SignInResult, Ticket, TicketDetail } from "../../api/types";
import { ChangePassword } from "../../auth/ChangePassword";
import { LoginScreen } from "../../auth/LoginScreen";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Freshness, Input, Loading, SectionTitle, Select, SlaBar, Textarea, Timeline, slaTone } from "../../components/ui";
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
import { resyncPush } from "../../lib/push";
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

type Screen = { k: "loading" } | { k: "login" } | { k: "password" } | { k: "app"; me: Me };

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
  else if (screen.k === "login") content = <LoginScreen onSignedIn={(r: SignInResult) => (r.mustChangePassword ? setScreen({ k: "password" }) : void start())} />;
  else if (screen.k === "password") content = <ChangePassword forced onDone={() => void start()} />;
  else content = <Jobs key={lang} me={screen.me} />;
  return <><Underwater bubbles={8} />{content}</>;
}

function Jobs({ me }: { me: Me }) {
  const hash = useHash();
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const box = useOutbox(refresh,me.id);
  const [tab, setTab] = useState<"mine" | "team">("mine");
  const { flush } = box;
  useEffect(() => { void flush(); }, [flush]);

  const m = /^#\/job\/([\w-]+)/.exec(hash);
  const waiting = box.count;
  return (
    <div className="relative z-10 min-h-screen pt-10">
      <LiveAlerts mode="tech" />
      <SurfaceWaves height={40} />
      <div id="offbar" className={cx("offline flex items-center justify-center gap-2 bg-amber px-3 py-1.5 text-center text-[13px] font-semibold text-[#201305]", !(box.offline || waiting) && "hide")}>
        {box.offline && <WifiOff className="size-4" />}
        {box.offline ? tr("Offline · {n} waiting to send", { n: waiting }) : tr("{n} waiting to send", { n: waiting })}
      </div>
      {box.problem && <div role="alert" className="m-3 rounded-xl bg-panel p-4">
        <p>{box.problem}</p>
        <button className="mr-4 underline" onClick={box.retry}>Retry</button>
        <button className="underline" onClick={box.discard}>Discard action</button>
      </div>}
      {m ? <JobView key={m[1]} id={m[1]} me={me} box={box} version={version} refresh={refresh} /> : <JobList me={me} box={box} version={version} tab={tab} setTab={setTab} />}
    </div>
  );
}

function Header({ left: l, right }: { left: ReactNode; right?: ReactNode }) {
  return (
    <header className="glass-strong sticky top-10 z-20 flex items-center justify-between gap-3 border-b px-4 py-3">
      {l}
      <span className="flex items-center gap-2.5 text-[13px] text-mute"><ClockLine seconds={false} className="hidden text-fg/80 min-[400px]:inline" />{right}<InboxBell ticketHref={(id) => "#/job/" + id} label={false} className="p-1.5" /><LangButton className="px-1.5" /><ThemeButton className="size-8" /></span>
    </header>
  );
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
      <Header left={<b className="flex items-center gap-2 text-[17px]"><span className="grid size-7 place-items-center rounded-md bg-gold text-xs font-black text-ink">M</span>Maiki Jobs</b>} right={me.name.split(" ")[0]} />
      <Wrap wide>
        <div className="tabs my-2 grid grid-cols-2 gap-1 rounded-full border border-edge/10 bg-abyss/40 p-1">
          {([["mine", "My jobs"], ["team", "Waiting for someone"]] as const).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={cx("cursor-pointer rounded-full px-3 py-2.5 text-sm transition", tab === k ? "on bg-gold font-semibold text-ink" : "text-fg")}
            >
              {t(label)}
            </button>
          ))}
        </div>
        <div className="mb-1 flex justify-end"><Freshness at={q.updatedAt} loading={q.loading} onRefresh={q.reload} /></div>
        {!q.data && q.loading && <Loading />}
        {!q.data && q.error != null && <ErrorSheet text={offlineText(q.error)} />}
        {q.data && (tickets.length ? <JobGroups tickets={tickets} /> : (
          <div className="mt-12 flex flex-col items-center gap-2 text-center text-mute">
            <Inbox className="size-8 opacity-60" />
            {tab === "mine" ? t("No jobs for you right now.") : t("Nothing waiting.")}
          </div>
        ))}
        <Sheet className="push-card mt-6">
          <div className="mb-1 text-sm font-semibold">{t("Phone alerts")}</div>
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
function JobGroups({ tickets: all }: { tickets: Ticket[] }) {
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
              className={cx("cursor-pointer rounded-full border px-3 py-1.5 text-[13px]", place === id ? "border-gold bg-gold/15 font-semibold text-gold" : "border-edge/12 text-mute")}>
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
            <h2 className="mb-1 flex items-center gap-2 text-[11px] font-semibold tracking-[0.12em] text-mute uppercase">
              <PriorityBadge p={p} /> {tn(list.length, "{n} job", "{n} jobs")} · {t("fix within {fix}", { fix: PRIORITY_INFO[p].fix })}
            </h2>
            <div className="grid gap-x-3 md:grid-cols-2 2xl:grid-cols-3">{list.map((t) => <JobCard key={t.id} t={t} />)}</div>
          </section>
        );
      })}
    </>
  );
}

/** One job: where (room, big), what (incident type), how urgent (priority), and the clock. */
function JobCard({ t }: { t: Ticket }) {
  const place = t.roomNumber ? t.roomNumber : null;
  return (
    <a href={"#/job/" + t.id} data-ticket={t.id}
      className={cx("job glass my-2 flex items-stretch gap-3 rounded-2xl border border-l-4 py-3 pr-3 pl-3 text-fg no-underline transition active:scale-[0.99] hover:border-edge/15", PRIORITY_EDGE[t.priority])}>
      <div className="room-box grid w-[68px] shrink-0 place-items-center rounded-xl bg-abyss/50 py-1.5 text-center xs:w-[76px]">
        <span className="text-[10px] font-semibold tracking-[0.14em] text-mute uppercase">{place ? tr("Room") : tr("Where")}</span>
        <b className={cx("leading-none tabular-nums", place ? "text-2xl xs:text-[28px]" : "text-sm")}>{place || tr("Property")}</b>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <PriorityBadge p={t.priority} />
          <span className={cx("ml-auto text-xs whitespace-nowrap", slaTone(t.sla))}>{t.sla === "done" ? "" : t.sla === "paused" ? tr("paused") : left(t.resolveDue)}</span>
        </div>
        <IncidentType category={t.category} className="mt-1.5 text-[13px] font-semibold text-aqua" />
        <div className="mt-0.5 truncate font-semibold">{t.title}</div>
        <div className="truncate text-xs text-mute">{[t.propertyName, STATUS[t.status], t.number].filter(Boolean).join(" · ")}</div>
      </div>
    </a>
  );
}

const Sheet = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cx("sheet glass my-3 rounded-2xl border p-4", className)}>{children}</div>
);
const ErrorSheet = ({ text }: { text: string }) => <Sheet><p className="err text-red-soft">{text}</p></Sheet>;

const DEVICE_TONE: Record<string, [string, typeof CircleCheck]> = {
  online: ["text-green", CircleCheck],
  offline: ["text-red", CircleX],
  low_battery: ["text-amber", BatteryLow],
};

function JobView({ id, me, box, version, refresh }: { id: string; me: Me; box: Outbox; version: number; refresh: () => void }) {
  const toast = useToast();
  const [sheet, setSheet] = useState<null | "note" | "resolve">(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const r = useAsync(async () => {
    const d = await box.cached<TicketDetail>("t:" + id, "/v1/tickets/" + id);
    let room: RoomDetail | null = null;
    if (d.ticket.roomNumber) {
      try { room = await box.cached<RoomDetail>("r:" + d.ticket.propertyId + ":" + d.ticket.roomNumber, `/v1/properties/${d.ticket.propertyId}/rooms/${d.ticket.roomNumber}`); } catch { /* room box is optional */ }
    }
    return { d, room };
  }, [id, version], { live: (e) => e.type === "ticket" && e.ticketId === id });

  useEffect(() => { if (sheet) sheetRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }, [sheet]);

  if (!r.data) {
    return (
      <>
        <Header left={<a href="#/" className="inline-flex items-center gap-1 no-underline"><ChevronLeft className="size-4" />{tr("Back")}</a>} right={me.name.split(" ")[0]} />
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

  const bar: ReactNode[] = [];
  if (open && p.work) {
    if (t.assigneeId !== me.id) bar.push(<AsyncButton key="take" size="bar" onClick={() => doAct(tr("Taken"), `/v1/tickets/${id}/assign`, { assigneeId: me.id })}><Hand className="size-4" />{tr("Take job")}</AsyncButton>);
    if ((NEXT[t.status] || []).includes("in_progress")) {
      bar.push(<AsyncButton key="start" size="bar" onClick={() => doAct(tr("Work started"), `/v1/tickets/${id}/status`, { status: "in_progress" })}><Play className="size-4" />{t.status === "pending_customer" ? tr("Resume") : tr("Start work")}</AsyncButton>);
    }
    bar.push(<Button key="note" size="bar" variant="ghost" onClick={() => setSheet("note")}><StickyNote className="size-4" />{tr("Note")}</Button>);
    bar.push(<Button key="fixed" size="bar" onClick={() => setSheet("resolve")}><CheckCheck className="size-4" />{tr("Fixed")}</Button>);
  } else if (t.status === "resolved" && p.confirm) {
    bar.push(<AsyncButton key="close" size="bar" onClick={() => doAct(tr("Closed"), `/v1/tickets/${id}/status`, { status: "closed" })}>{tr("Close")}</AsyncButton>);
  }

  return (
    <>
      <Header left={<a href="#/" className="inline-flex items-center gap-1 no-underline"><ChevronLeft className="size-4" />{tr("Jobs")}</a>} right={<PriorityBadge p={t.priority} />} />
      <Wrap>
        <Sheet className={cx("job-sheet border-l-4", PRIORITY_EDGE[t.priority])}>
          <div className="flex items-start gap-3">
            <div className="grid w-[76px] shrink-0 place-items-center rounded-xl bg-abyss/50 py-2 text-center">
              <span className="text-[10px] font-semibold tracking-[0.14em] text-mute uppercase">{t.roomNumber ? tr("Room") : tr("Where")}</span>
              <b className={cx("leading-none tabular-nums", t.roomNumber ? "text-3xl" : "text-sm")}>{t.roomNumber || tr("Property")}</b>
            </div>
            <div className="min-w-0 flex-1">
              <IncidentType category={t.category} className="text-sm font-semibold text-aqua" />
              <div className="big mt-0.5 text-lg leading-snug font-bold xs:text-xl">{t.title}</div>
            </div>
          </div>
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
            <div className="mb-2.5 flex items-center justify-between gap-2"><h3 className="text-[11px] font-semibold tracking-[0.09em] text-mute uppercase">{tr("Room {n}", { n: t.roomNumber! })} · {room.type.name}</h3>{room.room.state && <RoomStateBadge state={room.room.state} />}</div>
            <div className="divide-y divide-edge/[0.06]">
              {room.devices.map((x) => {
                const [tone, Icon] = DEVICE_TONE[x.status] || ["text-mute", CircleCheck];
                return (
                  <div key={x.kind + x.label} className="dev flex items-center justify-between gap-3 py-2">
                    <div>{x.label}{x.detail && <div className="text-xs text-mute">{x.detail}</div>}</div>
                    <b className={cx("inline-flex items-center gap-1.5 text-sm whitespace-nowrap", tone)}><Icon className="size-4" />{tr(x.status.replace("_", " "))}</b>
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
            <SectionTitle className="flex items-center gap-1.5"><Zap className="size-3.5" />{tr("Quick update")}</SectionTitle>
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
        <div ref={sheetRef}>
          {sheet === "note" && <NoteSheet ticket={t} internalAllowed={p.internalNote} onSend={(body, internal) => doAct(tr("Note added"), `/v1/tickets/${id}/comments`, { body, internal })} onPending={() => doAct(tr("Waiting on customer"), `/v1/tickets/${id}/status`, { status: "pending_customer" })} />}
          {sheet === "resolve" && <ResolveSheet onResolve={(code, note) => (code ? doAct(tr("Resolved"), `/v1/tickets/${id}/status`, { status: "resolved", resolutionCode: code, note: note || undefined }) : (toast(tr("Choose how it was fixed"), true), Promise.resolve()))} />}
        </div>
      </Wrap>
      {bar.length > 0 && (
        <div className="bar glass-strong fixed inset-x-0 bottom-0 z-20 border-t px-3 pt-2.5 pb-[calc(10px+env(safe-area-inset-bottom))] backdrop-blur">
          <div className="mx-auto flex max-w-[520px] gap-2 md:max-w-2xl lg:max-w-3xl">{bar}</div>
        </div>
      )}
    </>
  );
}

function Fact({ k, v, hint }: { k: string; v: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0" title={hint}>
      <dt className="text-[10.5px] font-semibold tracking-[0.1em] text-mute uppercase">{k}</dt>
      <dd className="truncate font-medium">{v}</dd>
    </div>
  );
}

function NoteSheet({ ticket, internalAllowed, onSend, onPending }: { ticket: Ticket; internalAllowed: boolean; onSend: (body: string, internal: boolean) => Promise<void>; onPending: () => Promise<void> }) {
  const [text, setText] = useState("");
  const [internal, setInternal] = useState(false);
  return (
    <Sheet className="border-gold/40">
      <h2 className="mb-2 text-base font-semibold">{t("Add a note")}</h2>
      <Textarea placeholder={t("Update for the team…")} value={text} onChange={(e) => setText(e.target.value)} />
      {internalAllowed && (
        <label htmlFor="i" className="my-2.5 flex items-center gap-2 text-sm text-mute">
          <input id="i" type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
          {t("Internal (not visible to the property)")}
        </label>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <AsyncButton onClick={() => (text.trim() ? onSend(text, internal) : undefined)}>{t("Send")}</AsyncButton>
        {ticket.status !== "pending_customer" && <AsyncButton variant="ghost" onClick={onPending} title={t("Pauses the fix clock until the guest or property answers")}>{t("Waiting on guest (pauses the clock)")}</AsyncButton>}
      </div>
    </Sheet>
  );
}

function ResolveSheet({ onResolve }: { onResolve: (code: ResolutionCode | "", note: string) => Promise<void> }) {
  const [code, setCode] = useState<ResolutionCode | "">("");
  const [note, setNote] = useState("");
  return (
    <Sheet className="border-gold/40">
      <h2 className="text-base font-semibold">{t("Mark as fixed")}</h2>
      <p className="mb-3 text-sm text-mute">{t("Test it first, then record how it was fixed.")}</p>
      <Select value={code} onChange={(e) => setCode(e.target.value as ResolutionCode | "")}>
        <option value="">{t("How was it fixed?")}</option>
        {(Object.entries(CODES) as [ResolutionCode, string][]).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </Select>
      <Input className="mt-2" placeholder={t("What did you do? (optional)")} value={note} onChange={(e) => setNote(e.target.value)} />
      <AsyncButton size="lg" className="mt-3 w-full" onClick={() => onResolve(code, note)}>{t("Confirm fixed")}</AsyncButton>
    </Sheet>
  );
}
