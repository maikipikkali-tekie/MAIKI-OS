// Cleaning: housekeeping's work list. Rooms waiting for a clean (guests arriving soonest first), occupied
// rooms due their daily service, and facilities. Tap Start when you begin and Done when you finish: the room
// becomes ready for a guest and everyone sees who cleaned what, and when.
import { useEffect, useState, type ReactNode } from "react";
import { BellRing, BrushCleaning, CalendarClock, CheckCheck, Clock, MapPin, Plus, Sparkles, Timer, UserRound, WifiOff } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { Facility, GuestRequest, RoomAction, RoomBoard, RoomListItem } from "../../api/types";
import { useToast, useUndoToast, type Undoable } from "../../components/toast";
import { AsyncButton, Card, Empty, Freshness, LinkButton, LoadError, Loading, OpenBadge, PageHeader } from "../../components/ui";
import { useAsync } from "../../hooks";
import { BulkBar, PickBox, bulkMessage, useSelection, type BulkResult } from "../../components/bulk";
import { ago, arrivalShort, cx, isTodayInNairobi, since } from "../../lib/format";
import { t, tn } from "../../i18n";
import { usePortal } from "./context";
import { useOutbox } from "../../lib/outbox";

const HOUR = 3600000;

const categories = ["Bedding", "Furniture", "Fixtures", "Appliances"];
function InventoryCheck({ room, save }: { room: RoomListItem; save: (items: Record<string, string>, note: string) => Promise<void> }) {
  const [items, setItems] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const check = room.turnoverCheck;
  if (check)
    return (
      <details className="text-sm">
        <summary className={cx("cursor-pointer font-semibold", check.repairId ? "text-amber" : "text-aqua")}>
          {check.repairId ? "Inventory · repair logged" : "Inventory checked"}
        </summary>
        {Object.entries(check.items).map(([key, value]) => (
          <p key={key}>
            {key} · {value === "na" ? "Not applicable" : value}
          </p>
        ))}
        <p className="break-words">{check.note}</p>
        {check.repairId && <p className="break-all text-xs text-mute">Request {check.repairId}</p>}
      </details>
    );
  if (room.inspectionPending) return <p className="text-xs text-mute">No inventory check recorded</p>;
  const issue = Object.values(items).some((v) => v === "damaged" || v === "missing");
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-semibold">Check inventory</summary>
      <div className="mt-2 space-y-2">
        {categories.map((key) => (
          <label key={key} className="flex items-center justify-between gap-2">
            {key}
            <select
              className="rounded-lg border border-edge/20 bg-panel p-1.5"
              value={items[key] || ""}
              onChange={(e) => setItems({ ...items, [key]: e.target.value })}
            >
              <option value="">Select</option>
              <option value="ok">Good</option>
              <option value="missing">Missing</option>
              <option value="damaged">Damaged</option>
              <option value="na">Not applicable</option>
            </select>
          </label>
        ))}
        <textarea
          className="w-full rounded-lg border border-edge/20 bg-panel p-2"
          maxLength={500}
          aria-label="Inventory notes"
          placeholder={issue ? "Describe missing or damaged items" : "Optional notes"}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        {issue && <p className="text-xs text-amber">This creates one maintenance request. Contact reception to block an unsafe room.</p>}
        <AsyncButton size="sm" disabled={!categories.every((k) => items[k]) || (issue && !note.trim())} onClick={() => save(items, note)}>
          {issue ? "Save and report damage" : "Save inventory check"}
        </AsyncButton>
      </div>
    </details>
  );
}

export function CleaningPage() {
  const { pid, can, me } = usePortal();
  const [mine, setMine] = useState(false);
  const toast = useToast();
  const undoToast = useUndoToast();
  const sel = useSelection();
  // Upper floors and back corridors lose the signal: Start / Done (and Submit) are kept on the phone and sent when it
  // is back, and the last list stays readable (lib/outbox.ts). Other actions need a connection.
  const [boxVersion, setBoxVersion] = useState(0);
  const box = useOutbox(() => setBoxVersion((v) => v + 1), me.id);
  const { cached, flush } = box;
  useEffect(() => {
    void flush();
  }, [flush]);
  // Kept offline: the list shows it at once, and the next action on that room carries the revision the room will have
  // after the saved ones (each Start / Done adds one), so Start then Done offline is not refused when it is sent.
  const [pending, setPending] = useState<Record<string, { revision: number; startedAt?: string; done?: "mark_clean" | "submit_clean"; at: string }>>({});
  useEffect(() => {
    if (!box.count) setPending({});
  }, [box.count]);
  const rooms = useAsync(
    () => (can("rooms.mark_clean") ? cached<RoomBoard>("rooms:" + pid, `/v1/properties/${pid}/rooms`) : Promise.resolve(null)),
    [pid, boxVersion, cached],
    { refreshOnFocus: true, live: (e) => e.type === "room" && e.propertyId === pid },
  );
  const facs = useAsync(
    () => (can("facilities.cleaning") ? cached<{ facilities: Facility[] }>("facilities:" + pid, `/v1/properties/${pid}/facilities`) : Promise.resolve(null)),
    [pid, cached],
    { refreshOnFocus: true, live: (e) => e.type === "facility" && e.propertyId === pid },
  );
  // Keep the list fresh while the phone stays on this page (someone else may finish a room).
  useEffect(() => {
    const t = setInterval(() => {
      rooms.reload();
      facs.reload();
    }, 30000);
    return () => clearInterval(t);
  }, [rooms.reload, facs.reload]);

  const error = rooms.error ?? facs.error;
  if (rooms.data === undefined || facs.data === undefined) return error != null ? <LoadError error={error} /> : <Loading />;

  const policy = rooms.data?.cleaningPolicy ?? "basic";
  const all = (rooms.data?.rooms ?? []).map((r): RoomListItem => {
    const p = pending[r.number];
    if (!p) return r;
    if (p.done === "mark_clean")
      return { ...r, state: r.arrivalAt ? "booked" : "vacant", cleaningStartedAt: null, lastCleanedAt: p.at, lastCleanedBy: me.name };
    if (p.done === "submit_clean") return { ...r, inspectionPending: true, cleaningStartedAt: null, lastCleanedBy: me.name };
    return { ...r, cleaningStartedAt: p.startedAt ?? r.cleaningStartedAt, cleaningBy: me.name };
  });
  const urgency = (r: RoomListItem) => (r.arrivalAt ? new Date(r.arrivalAt).getTime() : Infinity);
  const toClean = all
    .filter((r) => r.state === "cleaning" && (!mine || r.cleaning_assignee === me.id))
    .sort(
      (a, b) =>
        urgency(a) - urgency(b) ||
        Number(!!b.cleaningStartedAt) - Number(!!a.cleaningStartedAt) ||
        (a.statusChangedAt || "").localeCompare(b.statusChangedAt || ""),
    );
  const service = all.filter((r) => r.state === "occupied" && !(r.lastCleanedAt && isTodayInNairobi(r.lastCleanedAt)));
  const facilities = facs.data?.facilities ?? [];
  const doneToday = [
    ...all
      .filter((r) => r.lastCleanedAt && isTodayInNairobi(r.lastCleanedAt))
      .map((r) => ({ key: r.id, what: t("Room {n}", { n: r.number }), at: r.lastCleanedAt!, by: r.lastCleanedBy })),
    ...facilities
      .filter((f) => f.lastCleanedAt && isTodayInNairobi(f.lastCleanedAt))
      .map((f) => ({ key: f.id, what: f.name, at: f.lastCleanedAt!, by: f.lastCleanedBy || null })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  const roomAct = async (
    r: RoomListItem,
    action: RoomAction | "inspect" | "reclean" | "submit_clean" | "assign_cleaner" | "check_inventory",
    done: string,
    extra: Record<string, unknown> = {},
  ) => {
    if (action === "start_cleaning" || action === "mark_clean" || action === "submit_clean") {
      const label = t("Room {n} {done}", { n: r.number, done });
      const revision = pending[r.number]?.revision ?? r.revision;
      // the message comes after the list has refreshed, so the room is already where the message says
      let res: Undoable | undefined;
      const sent = await box.act(
        label,
        `/v1/properties/${pid}/rooms/${r.number}/action`,
        { action, revision, ...extra },
        {
          quiet: true,
          onSent: (d) => {
            res = d as Undoable;
          },
        },
      );
      if (sent === "queued") {
        const at = new Date().toISOString();
        setPending((m) => ({
          ...m,
          [r.number]: action === "start_cleaning" ? { revision: revision + 1, startedAt: at, at } : { revision: revision + 1, done: action, at },
        }));
      }
      await rooms.reload();
      if (res) undoToast(label, res, rooms.reload);
      return;
    }
    try {
      const res = await post<Undoable>(`/v1/properties/${pid}/rooms/${r.number}/action`, { action, revision: r.revision, ...extra });
      await rooms.reload();
      undoToast(t("Room {n} {done}", { n: r.number, done }), res, rooms.reload);
    } catch (x) {
      toast(errText(x), true);
      rooms.reload();
    }
  };
  const facAct = async (f: Facility, step: "start" | "done") => {
    try {
      const res = await post<Undoable>(`/v1/facilities/${f.id}/cleaning`, { step });
      await facs.reload();
      undoToast(step === "start" ? t("{name}: cleaning started", { name: f.name }) : t("{name}: cleaned", { name: f.name }), res, facs.reload);
    } catch (x) {
      toast(errText(x), true);
    }
  };

  const bulkClean = async () => {
    try {
      const r = await post<BulkResult>(`/v1/properties/${pid}/rooms/bulk`, { numbers: sel.ids, action: "mark_clean" });
      const m = bulkMessage(
        r,
        (n) => tn(n, "{n} room clean and ready", "{n} rooms clean and ready"),
        (x) => t("Room {n}", { n: x.number ?? "" }),
      );
      sel.clear();
      await rooms.reload(); // the message comes once the rooms have left the list
      toast(m.text, m.bad);
    } catch (x) {
      toast(errText(x), true);
      sel.clear();
      void rooms.reload();
    }
  };
  const shownIds = toClean.map((r) => r.number);
  const allPicked = shownIds.length > 0 && shownIds.every((n) => sel.has(n));

  const inProgress = toClean.filter((r) => r.cleaningStartedAt).length + facilities.filter((f) => f.cleaningNow).length;
  const arrivingSoon = toClean.filter((r) => r.arrivalAt && new Date(r.arrivalAt).getTime() - Date.now() < 6 * HOUR).length;

  return (
    <>
      <PageHeader
        eyebrow={t("Operations")}
        title={t("Cleaning")}
        sub={t("Tap Start when you begin and Done when you finish; everyone sees it at once.")}
        actions={
          <Freshness
            at={rooms.updatedAt ?? facs.updatedAt}
            loading={rooms.loading || facs.loading}
            onRefresh={() => {
              rooms.reload();
              facs.reload();
            }}
          />
        }
      />

      {(box.offline || box.count > 0) && (
        <div className="cleaning-offline mb-3 flex items-center gap-2 rounded-xl bg-amber px-3 py-2 text-[13px] font-semibold text-[#201305]" role="status">
          {box.offline && <WifiOff className="size-4" />}
          {box.offline ? t("Offline · {n} waiting to send", { n: box.count }) : t("{n} waiting to send", { n: box.count })}
        </div>
      )}
      {box.problem && (
        <div role="alert" className="mb-3 rounded-xl bg-panel p-4 text-sm">
          <p>{box.problem}</p>
          <button className="mr-4 underline" onClick={box.retry}>
            {t("Retry")}
          </button>
          <button className="underline" onClick={box.discard}>
            {t("Discard action")}
          </button>
        </div>
      )}
      <div className="mb-5 grid grid-cols-2 gap-2 xs:grid-cols-4 sm:gap-3">
        <Stat label={t("To clean")} value={toClean.length} tone="text-gold" icon={<BrushCleaning className="size-4" />} />
        <Stat label={t("In progress")} value={inProgress} tone="text-aqua" icon={<Timer className="size-4" />} />
        <Stat label={t("Arriving soon")} value={arrivingSoon} tone={arrivingSoon ? "text-violet" : "text-mute"} icon={<CalendarClock className="size-4" />} />
        <Stat label={t("Done today")} value={doneToday.length} tone="text-green" icon={<CheckCheck className="size-4" />} />
      </div>

      {can("property.setup") && (
        <label className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          Turnover policy
          <select
            value={policy}
            className="rounded-lg border border-edge/20 bg-panel p-2"
            onChange={async (e) => {
              try {
                await post("/v1/properties/" + pid + "/cleaning-policy", { policy: e.target.value });
                rooms.reload();
              } catch (err) {
                toast(errText(err), true);
              }
            }}
          >
            <option value="basic">Basic · mark clean</option>
            <option value="standard">Standard · start and finish</option>
            <option value="strict">Strict · supervisor inspection</option>
          </select>
        </label>
      )}
      {can("rooms.mark_clean") && <GuestRequests pid={pid} />}

      {rooms.data && (
        <Section title={t("Rooms to clean")} sub={t("Guests arriving soonest first")}>
          <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={mine}
                onChange={(e) => {
                  sel.set([]);
                  setMine(e.target.checked);
                }}
              />
              Assigned to me
            </label>
            {rooms.data.cleaners?.map((c) => (
              <label className="rounded-xl bg-panel px-3 py-2" key={c.id}>
                {c.name} · {c.workload} active
                <select
                  className="ml-2 bg-panel"
                  value=""
                  onChange={async (e) => {
                    try {
                      await post("/v1/properties/" + pid + "/cleaning-availability", { cleanerId: c.id, hours: Number(e.target.value) });
                      rooms.reload();
                    } catch (err) {
                      toast(errText(err), true);
                    }
                  }}
                >
                  <option value="" disabled>
                    {c.until_at ? "Paused until " + new Date(c.until_at).toLocaleString("en-KE", { timeZone: "Africa/Nairobi" }) + " EAT" : "Available"}
                  </option>
                  {c.until_at && <option value="0">Resume assignments</option>}
                  {[1, 4, 8, 12, 24].map((h) => (
                    <option key={h} value={h}>
                      Pause new work for {h}h
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          {toClean.length > 0 && (
            <p className="mb-3 text-sm text-amber">
              {t("Checkout can happen automatically. Confirm the guest has left before entering. Contact reception if the guest is still there.")}
            </p>
          )}
          {policy === "basic" && toClean.length > 1 && (
            <button
              type="button"
              onClick={() => sel.set(allPicked ? [] : shownIds)}
              className="pick-all mb-2 cursor-pointer text-xs text-mute underline hover:text-fg"
            >
              {allPicked ? t("Clear selection") : t("Select all {n}", { n: toClean.length })}
            </button>
          )}
          {toClean.length ? (
            <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {toClean.map((r) => {
                const soon = r.arrivalAt && new Date(r.arrivalAt).getTime() - Date.now() < 3 * HOUR;
                return (
                  <div
                    key={r.id}
                    className={cx(
                      "clean-room glass flex flex-col gap-3 rounded-2xl border p-4",
                      soon && "border-violet/50",
                      r.cleaningStartedAt && "border-aqua/40",
                      sel.has(r.number) && "ring-2 ring-gold/60",
                    )}
                    data-room={r.number}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        {policy === "basic" && !r.inspectionPending && (
                          <PickBox sel={sel} id={r.number} label={t("Select room {n}", { n: r.number })} className="mt-2" />
                        )}
                        <div>
                          <div className="text-2xl font-bold tabular-nums">{r.number}</div>
                          <div className="text-xs text-mute">
                            {t("Floor {n}", { n: r.floor })}
                            {r.typeName ? " · " + r.typeName : ""}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 text-xs">
                        {r.arrivalAt && (
                          <span className={cx("rounded-full px-2.5 py-0.5 font-semibold", soon ? "bg-violet/20 text-violet" : "bg-violet/10 text-violet")}>
                            {t("Guest {when}", { when: arrivalShort(r.arrivalAt) })}
                          </span>
                        )}
                        {r.statusChangedAt && (
                          <span className="inline-flex items-center gap-1 text-mute">
                            <Clock className="size-3" />
                            {t("waiting {time}", { time: since(r.statusChangedAt) })}
                          </span>
                        )}
                      </div>
                    </div>
                    {!r.cleaningStartedAt &&
                      !r.inspectionPending &&
                      (rooms.data?.cleaners ? (
                        <label className="text-xs text-mute">
                          Assigned housekeeper
                          <select
                            className="mt-1 w-full rounded-lg border border-edge/20 bg-panel p-2 text-sm text-fg"
                            value={r.cleaning_assignee ?? ""}
                            onChange={(e) => void roomAct(r, "assign_cleaner", "assignment updated", { cleanerId: e.target.value || null })}
                          >
                            <option value="">Unassigned</option>
                            {r.cleaning_assignee && !rooms.data.cleaners.some((c) => c.id === r.cleaning_assignee) && (
                              <option value={r.cleaning_assignee}>{r.assigned_name} · reassign</option>
                            )}
                            {rooms.data.cleaners.map((c) => (
                              <option disabled={!!c.until_at} key={c.id} value={c.id}>
                                {c.name} · {c.until_at ? "paused" : c.workload + " active"}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <p className="text-sm text-aqua">{r.assigned_name ? "Assigned to " + r.assigned_name : "Unassigned"}</p>
                      ))}
                    <InventoryCheck
                      key={r.statusChangedAt}
                      room={r}
                      save={(items, note) => roomAct(r, "check_inventory", "inventory recorded", { items, note })}
                    />
                    {r.cleaningStartedAt && (
                      <div className="flex items-center gap-1.5 text-[13px] text-aqua">
                        <UserRound className="size-3.5" />
                        {t("{who} started {when}", { who: r.cleaningBy || t("Someone"), when: ago(r.cleaningStartedAt) })}
                      </div>
                    )}
                    {r.inspectionPending ? (
                      <div className="space-y-2">
                        <p className="font-semibold text-violet">Awaiting inspection · {r.lastCleanedBy}</p>
                        {can("maintenance.assign") && (
                          <div className="flex gap-2">
                            <AsyncButton onClick={() => roomAct(r, "inspect", "inspected and ready")}>Approve</AsyncButton>
                            <AsyncButton variant="ghost" onClick={() => roomAct(r, "reclean", "returned for cleaning")}>
                              Reclean
                            </AsyncButton>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="mt-auto grid grid-cols-2 gap-2">
                        {!r.cleaningStartedAt ? (
                          <AsyncButton variant="ghost" onClick={() => roomAct(r, "start_cleaning", t("cleaning started"))}>
                            <BrushCleaning className="size-4" />
                            {t("Start")}
                          </AsyncButton>
                        ) : (
                          <LinkButton variant="ghost" href={"#/raise?room=" + r.number}>
                            <Plus className="size-4" />
                            {t("Problem")}
                          </LinkButton>
                        )}
                        <AsyncButton
                          disabled={policy !== "basic" && !r.cleaningStartedAt}
                          onClick={() =>
                            policy === "strict"
                              ? roomAct(r, "submit_clean", "awaiting inspection")
                              : roomAct(r, "mark_clean", t("is clean and ready for a guest"))
                          }
                        >
                          <Sparkles className="size-4" />
                          {policy === "strict" ? "Submit" : t("Done")}
                        </AsyncButton>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty icon={<Sparkles className="size-6 text-green" />}>{t("Every room is clean.")}</Empty>
          )}
        </Section>
      )}
      <BulkBar sel={sel} noun={[t("room"), t("rooms")]}>
        <AsyncButton size="sm" onClick={bulkClean} className="bulk-clean">
          <Sparkles className="size-4" />
          {t("Mark {n} clean", { n: sel.ids.length })}
        </AsyncButton>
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
                <AsyncButton
                  size="sm"
                  variant="ghost"
                  aria-label={t("Room {n} serviced", { n: r.number })}
                  onClick={() => roomAct(r, "service_done", t("serviced"))}
                >
                  <CheckCheck className="size-4" />
                </AsyncButton>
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
                <div
                  key={f.id}
                  className={cx("clean-fac glass flex flex-col gap-2 rounded-2xl border p-4", f.cleaningNow && "border-aqua/40")}
                  data-facility={f.id}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <b className="text-[15px]">{f.name}</b>
                      <div className="flex items-center gap-1 text-xs text-mute">
                        <MapPin className="size-3" />
                        {f.location}
                      </div>
                    </div>
                    <OpenBadge open={f.openNow} />
                  </div>
                  <div className="text-[13px]">
                    {f.cleaningNow ? (
                      <span className="text-aqua">
                        {f.cleaningBy ? t("Being cleaned by {who}", { who: f.cleaningBy }) : t("Being cleaned")} ·{" "}
                        {t("started {when}", { when: ago(f.cleaningStartedAt!) })}
                      </span>
                    ) : f.lastCleanedAt ? (
                      <span className={cleanToday ? "text-green" : "text-amber"}>
                        {f.lastCleanedBy
                          ? t("Cleaned {when} by {who}", { when: ago(f.lastCleanedAt), who: f.lastCleanedBy })
                          : t("Cleaned {when}", { when: ago(f.lastCleanedAt) })}
                      </span>
                    ) : (
                      <span className="text-amber">{t("No clean recorded yet")}</span>
                    )}
                  </div>
                  <div className="mt-1">
                    {f.cleaningNow ? (
                      <AsyncButton className="w-full" onClick={() => facAct(f, "done")}>
                        <Sparkles className="size-4" />
                        {t("Done")}
                      </AsyncButton>
                    ) : (
                      <AsyncButton variant="ghost" className="w-full" onClick={() => facAct(f, "start")}>
                        <BrushCleaning className="size-4" />
                        {t("Start cleaning")}
                      </AsyncButton>
                    )}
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
                <span className="inline-flex items-center gap-2">
                  <CheckCheck className="size-4 text-green" />
                  {d.what}
                </span>
                <span className="text-xs text-mute">
                  {d.by ? d.by + " · " : ""}
                  {ago(d.at)}
                </span>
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
      <div className="flex min-h-[2.6em] items-center justify-center gap-1 text-[10px] leading-tight sm:min-h-0 font-semibold tracking-[0.06em] text-mute uppercase sm:justify-between sm:text-[11px] sm:tracking-[0.12em]">
        {label}
        <span className={cx("hidden sm:inline", tone)}>{icon}</span>
      </div>
      <div className={cx("mt-1 text-2xl font-bold tabular-nums sm:mt-1.5 sm:text-3xl", tone)}>{value}</div>
    </div>
  );
}

/** What guests asked for from their phones (towels, a room clean…), oldest first. Hidden when there is nothing. */
function GuestRequests({ pid }: { pid: string }) {
  const toast = useToast();
  const r = useAsync(() => get<{ requests: GuestRequest[] }>(`/v1/properties/${pid}/guest-requests`), [pid], {
    refreshOnFocus: true,
    live: (e) => e.type === "room" && e.propertyId === pid && !!e.change?.startsWith("guest_request"),
  });
  const list = r.data?.requests ?? [];
  const open = list.filter((q) => !q.doneAt);
  if (!list.length) return null;
  const done = async (q: GuestRequest) => {
    try {
      await post(`/v1/guest-requests/${q.id}/done`, {});
      toast(t("Room {n}: {what} done", { n: q.roomNumber ?? "", what: t(q.label).toLowerCase() }));
    } catch (x) {
      toast(errText(x), true);
    }
    r.reload();
  };
  return (
    <Section title={open.length ? t("Guest requests ({n})", { n: open.length }) : t("Guest requests")} sub={t("Sent by guests from their phones")}>
      <div className="guest-requests grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {list.map((q) => (
          <Card
            key={q.id}
            className={cx("guest-req flex items-center justify-between gap-3 p-3", !q.doneAt && "border-violet/50")}
            data-req={q.id}
            data-done={q.doneAt ? "1" : "0"}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-semibold">
                <BellRing className={cx("size-4 shrink-0", q.doneAt ? "text-mute" : "text-violet")} />
                {t("Room {n}", { n: q.roomNumber ?? "" })} · {t(q.label)}
              </div>
              {q.note && <div className="truncate text-sm text-mute">“{q.note}”</div>}
              <div className="text-xs text-mute">
                {q.doneAt
                  ? q.doneBy
                    ? t("Done {when} by {who}", { when: ago(q.doneAt), who: q.doneBy })
                    : t("Done {when}", { when: ago(q.doneAt) })
                  : t("Asked {when}", { when: ago(q.createdAt) })}
              </div>
            </div>
            {!q.doneAt && (
              <AsyncButton size="sm" className="req-done shrink-0" onClick={() => done(q)}>
                <CheckCheck className="size-4" />
                {t("Done")}
              </AsyncButton>
            )}
          </Card>
        ))}
      </div>
    </Section>
  );
}
