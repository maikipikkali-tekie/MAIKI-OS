// Cleaning: housekeeping's work list. Rooms waiting for a clean (guests arriving soonest first), occupied
// rooms due their daily service, and facilities. Tap Start when you begin and Done when you finish: the room
// becomes ready for a guest and everyone sees who cleaned what, and when.
import { useEffect, type ReactNode } from "react";
import { BellRing, BrushCleaning, CalendarClock, CheckCheck, Clock, MapPin, Plus, Sparkles, Timer, UserRound } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { Facility, GuestRequest, RoomAction, RoomBoard, RoomListItem } from "../../api/types";
import { useToast, useUndoToast, type Undoable } from "../../components/toast";
import { AsyncButton, Card, Empty, Freshness, LinkButton, LoadError, Loading, OpenBadge, PageHeader } from "../../components/ui";
import { useAsync } from "../../hooks";
import { BulkBar, PickBox, bulkMessage, useSelection, type BulkResult } from "../../components/bulk";
import { ago, arrivalShort, cx, isTodayInNairobi, since } from "../../lib/format";
import { t, tn } from "../../i18n";
import { usePortal } from "./context";

const HOUR = 3600000;

export function CleaningPage() {
  const { pid, can } = usePortal();
  const toast = useToast();
  const undoToast = useUndoToast();
  const sel = useSelection();
  const rooms = useAsync(() => (can("rooms.mark_clean") ? get<RoomBoard>(`/v1/properties/${pid}/rooms`) : Promise.resolve(null)), [pid], { refreshOnFocus: true, live: (e) => e.type === "room" && e.propertyId === pid });
  const facs = useAsync(() => (can("facilities.cleaning") ? get<{ facilities: Facility[] }>(`/v1/properties/${pid}/facilities`) : Promise.resolve(null)), [pid], { refreshOnFocus: true, live: (e) => e.type === "facility" && e.propertyId === pid });
  // Keep the list fresh while the phone stays on this page (someone else may finish a room).
  useEffect(() => { const t = setInterval(() => { rooms.reload(); facs.reload(); }, 30000); return () => clearInterval(t); }, [rooms.reload, facs.reload]);

  const error = rooms.error ?? facs.error;
  if ((rooms.data === undefined || facs.data === undefined)) return error != null ? <LoadError error={error} /> : <Loading />;

  const all = rooms.data?.rooms ?? [];
  const urgency = (r: RoomListItem) => (r.arrivalAt ? new Date(r.arrivalAt).getTime() : Infinity);
  const toClean = all.filter((r) => r.state === "cleaning").sort((a, b) =>
    urgency(a) - urgency(b) || Number(!!b.cleaningStartedAt) - Number(!!a.cleaningStartedAt) || (a.statusChangedAt || "").localeCompare(b.statusChangedAt || ""));
  const service = all.filter((r) => r.state === "occupied" && !(r.lastCleanedAt && isTodayInNairobi(r.lastCleanedAt)));
  const facilities = facs.data?.facilities ?? [];
  const doneToday = [
    ...all.filter((r) => r.lastCleanedAt && isTodayInNairobi(r.lastCleanedAt)).map((r) => ({ key: r.id, what: t("Room {n}", { n: r.number }), at: r.lastCleanedAt!, by: r.lastCleanedBy })),
    ...facilities.filter((f) => f.lastCleanedAt && isTodayInNairobi(f.lastCleanedAt)).map((f) => ({ key: f.id, what: f.name, at: f.lastCleanedAt!, by: f.lastCleanedBy || null })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  const roomAct = async (r: RoomListItem, action: RoomAction, done: string) => {
    try { const res = await post<Undoable>(`/v1/properties/${pid}/rooms/${r.number}/action`, { action }); undoToast(t("Room {n} {done}", { n: r.number, done }), res, rooms.reload); rooms.reload(); }
    catch (x) { toast(errText(x), true); rooms.reload(); }
  };
  const facAct = async (f: Facility, step: "start" | "done") => {
    try { const res = await post<Undoable>(`/v1/facilities/${f.id}/cleaning`, { step }); undoToast(step === "start" ? t("{name}: cleaning started", { name: f.name }) : t("{name}: cleaned", { name: f.name }), res, facs.reload); facs.reload(); }
    catch (x) { toast(errText(x), true); }
  };

  const bulkClean = async () => {
    try {
      const r = await post<BulkResult>(`/v1/properties/${pid}/rooms/bulk`, { numbers: sel.ids, action: "mark_clean" });
      const m = bulkMessage(r, (n) => tn(n, "{n} room clean and ready", "{n} rooms clean and ready"), (x) => t("Room {n}", { n: x.number ?? "" }));
      toast(m.text, m.bad);
    } catch (x) { toast(errText(x), true); }
    sel.clear(); rooms.reload();
  };
  const shownIds = toClean.map((r) => r.number);
  const allPicked = shownIds.length > 0 && shownIds.every((n) => sel.has(n));

  const inProgress = toClean.filter((r) => r.cleaningStartedAt).length + facilities.filter((f) => f.cleaningNow).length;
  const arrivingSoon = toClean.filter((r) => r.arrivalAt && new Date(r.arrivalAt).getTime() - Date.now() < 6 * HOUR).length;

  return (
    <>
      <PageHeader eyebrow={t("Operations")} title={t("Cleaning")} sub={t("Tap Start when you begin and Done when you finish; everyone sees it at once.")}
        actions={<Freshness at={rooms.updatedAt ?? facs.updatedAt} loading={rooms.loading || facs.loading} onRefresh={() => { rooms.reload(); facs.reload(); }} />} />

      <div className="mb-5 grid grid-cols-2 gap-2 xs:grid-cols-4 sm:gap-3">
        <Stat label={t("To clean")} value={toClean.length} tone="text-gold" icon={<BrushCleaning className="size-4" />} />
        <Stat label={t("In progress")} value={inProgress} tone="text-aqua" icon={<Timer className="size-4" />} />
        <Stat label={t("Arriving soon")} value={arrivingSoon} tone={arrivingSoon ? "text-violet" : "text-mute"} icon={<CalendarClock className="size-4" />} />
        <Stat label={t("Done today")} value={doneToday.length} tone="text-green" icon={<CheckCheck className="size-4" />} />
      </div>

      {can("rooms.mark_clean") && <GuestRequests pid={pid} />}

      {rooms.data && (
        <Section title={t("Rooms to clean")} sub={t("Guests arriving soonest first")}>
          {toClean.length > 1 && (
            <button type="button" onClick={() => sel.set(allPicked ? [] : shownIds)} className="pick-all mb-2 cursor-pointer text-xs text-mute underline hover:text-fg">
              {allPicked ? t("Clear selection") : t("Select all {n}", { n: toClean.length })}
            </button>
          )}
          {toClean.length ? (
            <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {toClean.map((r) => {
                const soon = r.arrivalAt && new Date(r.arrivalAt).getTime() - Date.now() < 3 * HOUR;
                return (
                  <div key={r.id} className={cx("clean-room glass flex flex-col gap-3 rounded-2xl border p-4", soon && "border-violet/50", r.cleaningStartedAt && "border-aqua/40", sel.has(r.number) && "ring-2 ring-gold/60")} data-room={r.number}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        <PickBox sel={sel} id={r.number} label={t("Select room {n}", { n: r.number })} className="mt-2" />
                        <div>
                        <div className="text-2xl font-bold tabular-nums">{r.number}</div>
                        <div className="text-xs text-mute">{t("Floor {n}", { n: r.floor })}{r.typeName ? " · " + r.typeName : ""}</div>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 text-xs">
                        {r.arrivalAt && <span className={cx("rounded-full px-2.5 py-0.5 font-semibold", soon ? "bg-violet/20 text-violet" : "bg-violet/10 text-violet")}>{t("Guest {when}", { when: arrivalShort(r.arrivalAt) })}</span>}
                        {r.statusChangedAt && <span className="inline-flex items-center gap-1 text-mute"><Clock className="size-3" />{t("waiting {time}", { time: since(r.statusChangedAt) })}</span>}
                      </div>
                    </div>
                    {r.cleaningStartedAt && (
                      <div className="flex items-center gap-1.5 text-[13px] text-aqua"><UserRound className="size-3.5" />{t("{who} started {when}", { who: r.cleaningBy || t("Someone"), when: ago(r.cleaningStartedAt) })}</div>
                    )}
                    <div className="mt-auto grid grid-cols-2 gap-2">
                      {!r.cleaningStartedAt
                        ? <AsyncButton variant="ghost" onClick={() => roomAct(r, "start_cleaning", t("cleaning started"))}><BrushCleaning className="size-4" />{t("Start")}</AsyncButton>
                        : <LinkButton variant="ghost" href={"#/raise?room=" + r.number}><Plus className="size-4" />{t("Problem")}</LinkButton>}
                      <AsyncButton onClick={() => roomAct(r, "mark_clean", t("is clean and ready for a guest"))}><Sparkles className="size-4" />{t("Done")}</AsyncButton>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : <Empty icon={<Sparkles className="size-6 text-green" />}>{t("Every room is clean.")}</Empty>}
        </Section>
      )}
      <BulkBar sel={sel} noun={[t("room"), t("rooms")]}>
        <AsyncButton size="sm" onClick={bulkClean} className="bulk-clean"><Sparkles className="size-4" />{t("Mark {n} clean", { n: sel.ids.length })}</AsyncButton>
      </BulkBar>

      {rooms.data && service.length > 0 && (
        <Section title={t("Daily service")} sub={t("Occupied rooms not serviced yet today")}>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5 2xl:grid-cols-8">
            {service.map((r) => (
              <div key={r.id} className="service-room glass flex items-center justify-between gap-2 rounded-xl border px-3 py-2" data-room={r.number}>
                <div>
                  <b className="tabular-nums">{r.number}</b>
                  <div className="text-[11px] text-mute">{r.lastCleanedAt ? t("last {when}", { when: ago(r.lastCleanedAt) }) : t("not yet")}</div>
                </div>
                <AsyncButton size="sm" variant="ghost" aria-label={t("Room {n} serviced", { n: r.number })} onClick={() => roomAct(r, "service_done", t("serviced"))}><CheckCheck className="size-4" /></AsyncButton>
              </div>
            ))}
          </div>
        </Section>
      )}

      {facs.data && (
        <Section title={t("Facilities")} sub={t("Cleaning does not open or close a facility")}>
          <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
            {facilities.map((f) => {
              const cleanToday = f.lastCleanedAt && isTodayInNairobi(f.lastCleanedAt);
              return (
                <div key={f.id} className={cx("clean-fac glass flex flex-col gap-2 rounded-2xl border p-4", f.cleaningNow && "border-aqua/40")} data-facility={f.id}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <b className="text-[15px]">{f.name}</b>
                      <div className="flex items-center gap-1 text-xs text-mute"><MapPin className="size-3" />{f.location}</div>
                    </div>
                    <OpenBadge open={f.openNow} />
                  </div>
                  <div className="text-[13px]">
                    {f.cleaningNow
                      ? <span className="text-aqua">{f.cleaningBy ? t("Being cleaned by {who}", { who: f.cleaningBy }) : t("Being cleaned")} · {t("started {when}", { when: ago(f.cleaningStartedAt!) })}</span>
                      : f.lastCleanedAt
                        ? <span className={cleanToday ? "text-green" : "text-amber"}>{f.lastCleanedBy ? t("Cleaned {when} by {who}", { when: ago(f.lastCleanedAt), who: f.lastCleanedBy }) : t("Cleaned {when}", { when: ago(f.lastCleanedAt) })}</span>
                        : <span className="text-amber">{t("No clean recorded yet")}</span>}
                  </div>
                  <div className="mt-1">
                    {f.cleaningNow
                      ? <AsyncButton className="w-full" onClick={() => facAct(f, "done")}><Sparkles className="size-4" />{t("Done")}</AsyncButton>
                      : <AsyncButton variant="ghost" className="w-full" onClick={() => facAct(f, "start")}><BrushCleaning className="size-4" />{t("Start cleaning")}</AsyncButton>}
                  </div>
                </div>
              );
            })}
          </div>
        </Section>
      )}

      {doneToday.length > 0 && (
        <Section title={t("Done today")}>
          <Card className="divide-y divide-edge/[0.06] p-0">
            {doneToday.map((d) => (
              <div key={d.key + d.at} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <span className="inline-flex items-center gap-2"><CheckCheck className="size-4 text-green" />{d.what}</span>
                <span className="text-xs text-mute">{d.by ? d.by + " · " : ""}{ago(d.at)}</span>
              </div>
            ))}
          </Card>
        </Section>
      )}
    </>
  );
}

function Section({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <section className="mb-7">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        {sub && <span className="text-xs text-mute">{sub}</span>}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, tone, icon }: { label: string; value: number; tone: string; icon: ReactNode }) {
  return (
    <div className="glass rounded-2xl border p-2.5 text-center sm:p-4 sm:text-left">
      <div className="flex min-h-[2.6em] items-center justify-center gap-1 text-[10px] leading-tight sm:min-h-0 font-semibold tracking-[0.06em] text-mute uppercase sm:justify-between sm:text-[11px] sm:tracking-[0.12em]">{label}<span className={cx("hidden sm:inline", tone)}>{icon}</span></div>
      <div className={cx("mt-1 text-2xl font-bold tabular-nums sm:mt-1.5 sm:text-3xl", tone)}>{value}</div>
    </div>
  );
}

/** What guests asked for from their phones (towels, a room clean…), oldest first. Hidden when there is nothing. */
function GuestRequests({ pid }: { pid: string }) {
  const toast = useToast();
  const r = useAsync(() => get<{ requests: GuestRequest[] }>(`/v1/properties/${pid}/guest-requests`), [pid],
    { refreshOnFocus: true, live: (e) => e.type === "room" && e.propertyId === pid && !!e.change?.startsWith("guest_request") });
  const list = r.data?.requests ?? [];
  const open = list.filter((q) => !q.doneAt);
  if (!list.length) return null;
  const done = async (q: GuestRequest) => {
    try { await post(`/v1/guest-requests/${q.id}/done`, {}); toast(t("Room {n}: {what} done", { n: q.roomNumber ?? "", what: t(q.label).toLowerCase() })); }
    catch (x) { toast(errText(x), true); }
    r.reload();
  };
  return (
    <Section title={open.length ? t("Guest requests ({n})", { n: open.length }) : t("Guest requests")} sub={t("Sent by guests from their phones")}>
      <div className="guest-requests grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {list.map((q) => (
          <Card key={q.id} className={cx("guest-req flex items-center justify-between gap-3 p-3", !q.doneAt && "border-violet/50")} data-req={q.id} data-done={q.doneAt ? "1" : "0"}>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-semibold"><BellRing className={cx("size-4 shrink-0", q.doneAt ? "text-mute" : "text-violet")} />{t("Room {n}", { n: q.roomNumber ?? "" })} · {t(q.label)}</div>
              {q.note && <div className="truncate text-sm text-mute">“{q.note}”</div>}
              <div className="text-xs text-mute">{q.doneAt ? (q.doneBy ? t("Done {when} by {who}", { when: ago(q.doneAt), who: q.doneBy }) : t("Done {when}", { when: ago(q.doneAt) })) : t("Asked {when}", { when: ago(q.createdAt) })}</div>
            </div>
            {!q.doneAt && <AsyncButton size="sm" className="req-done shrink-0" onClick={() => done(q)}><CheckCheck className="size-4" />{t("Done")}</AsyncButton>}
          </Card>
        ))}
      </div>
    </Section>
  );
}
