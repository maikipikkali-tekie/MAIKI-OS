// The stay desk: front office's view of arrivals, guests in house and departures, with check-in, check-out,
// extend, move and add-a-charge for each stay.
import { useState } from "react";
import type { RoomBoard, RoomDetail, RoomStay } from "../../api/types";
import { AsyncButton, Button, Card } from "../../components/ui";
import { defaultArrivalInput, defaultDepartureInput, eat, fromNairobiInput, isTodayInNairobi, toNairobiInput } from "../../lib/format";
import { post, errText } from "../../api/client";
import { usePortal } from "./context";
import { useToast } from "../../components/toast";
import { download } from "../../components/charts";
import { useNow } from "../../hooks";
import { Residents } from "./Residents";
import { Finance } from "./Finance";

const field = "block w-full min-w-0 rounded-lg border border-edge/20 bg-panel px-3 py-2 text-sm text-fg";
const labels = { confirmed: "Confirmed", waiting: "Waiting", in_house: "In house", cancelled: "Cancelled", departed: "Departed", no_show: "No-show" };
const day = (ms: number) => toNairobiInput(new Date(ms)).slice(0, 10);
const inHouse = (s: RoomStay) => s.status === "in_house";
const roomLink = (n: string) => "#/rooms/" + n;
const name = (s: RoomStay) => s.resident || "Name missing";
const when = (iso: string | null) => (iso ? eat(iso) : "Unscheduled");
const DAY = 86400000;

export function StayDesk({ board, refresh }: { board: RoomBoard; refresh: () => void }) {
  const now = useNow(30000);
  const { can } = usePortal();
  const [tab, setTab] = useState("Board");
  const [query, setQuery] = useState("");
  const [date, setDate] = useState(day(now));
  const rows = board.stays || [];
  const unpaid = new Set(board.due?.filter((d) => Number(d.due) > 0).map((d) => d.id));
  const checkoutStatus = (s: RoomStay) => {
    if (!inHouse(s)) return "";
    if (!s.departure_at) return s.billing_mode === "monthly" ? "Monthly rent · no end date" : "Set departure to enable automatic checkout";
    if (unpaid.has(s.id)) return "Checkout on hold · payment or manager approval required";
    return Date.parse(s.departure_at) <= now ? "Checkout due · check status" : "Scheduled · subject to invoice clearance";
  };
  const overdue = rows.filter((s) => inHouse(s) && s.departure_at && Date.parse(s.departure_at) <= now);
  const soon = rows.filter((s) => inHouse(s) && s.departure_at && Date.parse(s.departure_at) > now && Date.parse(s.departure_at) <= now + 3600000);
  // A stay on monthly rent has no end date on purpose (the rent is billed each month), so that alone is not a problem.
  const openIsFine = (s: RoomStay) => s.billing_mode === "monthly";
  const matches = (s: RoomStay) => [s.resident, s.number, s.id].some((x) => x?.toLowerCase().includes(query.trim().toLowerCase()));
  const filter: Record<string, (s: RoomStay) => boolean> = {
    Reservations: (s) => !inHouse(s),
    Arrivals: (s) => !inHouse(s) && !!s.arrival_at && isTodayInNairobi(s.arrival_at),
    Waiting: (s) => s.status === "waiting",
    "In house": inHouse,
    Departures: (s) => inHouse(s) && !!s.departure_at && isTodayInNairobi(s.departure_at),
    Exceptions: (s) =>
      inHouse(s)
        ? (!s.departure_at && !openIsFine(s)) || (!!s.departure_at && Date.parse(s.departure_at) <= now)
        : (!s.departure_at && !openIsFine(s)) || (!!s.arrival_at && Date.parse(s.arrival_at) < now) || board.rooms.some((r) => r.id === s.room_id && r.state === "maintenance"),
  };
  const shown = rows.filter((s) => filter[tab]?.(s) && matches(s));
  const start = Date.parse((date || day(now)) + "T00:00:00+03:00");
  const days = Array.from({ length: 7 }, (_, i) => start + i * DAY);
  const byRoom = new Map<string, RoomStay[]>();
  for (const s of rows) byRoom.set(s.room_id, [...(byRoom.get(s.room_id) || []), s]);
  const handover = () =>
    download("room-handover-" + day(now) + ".csv", [
      ["Room / bed", "Room state", "Inspection", "Open repairs", "Reference", "Stay", "Arrival EAT", "Expected departure EAT", "Waiting since EAT", "Checkout"],
      ...board.rooms.flatMap((r) => {
        const roomRows = byRoom.get(r.id) || [];
        return (roomRows.length ? roomRows : [null]).map((s) => [
          r.number,
          r.state,
          r.inspectionPending ? "Pending" : "",
          r.openRepairs,
          s?.id || "",
          s ? labels[s.status] : "",
          ...[s?.checked_in_at || s?.arrival_at, s?.departure_at, s?.waiting_at].map((t) => (t ? toNairobiInput(new Date(t)) : "")),
          s ? checkoutStatus(s) : "",
        ]);
      }),
    ]);
  return (
    <Card className="mb-4 p-4">
      <div className="flex flex-wrap gap-1.5">
        {["Board", "Guests", ...(can("payments.view") ? ["Finance"] : []), "Calendar", ...Object.keys(filter)].map((k) => (
          <Button key={k} size="sm" variant={tab === k ? "primary" : "ghost"} aria-pressed={tab === k} onClick={() => setTab(k)}>
            {k}
            {filter[k] && <span className="ml-1 tabular-nums">{rows.filter(filter[k]).length}</span>}
          </Button>
        ))}
        <Button size="sm" variant="ghost" onClick={handover}>
          Handover CSV
        </Button>
      </div>
      {[
        { title: "Checkout due or on hold", items: overdue },
        { title: "Departures in the next hour", items: soon },
      ].map(
        ({ title, items }) =>
          items.length > 0 && (
            <details key={title} open={items === overdue} className="mt-3 border-t border-edge/10 pt-3 text-sm">
              <summary className="cursor-pointer font-semibold">
                {title} ({items.length})
              </summary>
              <div className="max-h-52 overflow-auto">
                {items
                  .sort((a, b) => Date.parse(a.departure_at!) - Date.parse(b.departure_at!))
                  .map((s) => (
                    <a className="mt-2 block underline" key={s.id} href={roomLink(s.number)}>
                      {s.number} · {when(s.departure_at)} · {checkoutStatus(s)}
                    </a>
                  ))}
              </div>
            </details>
          ),
      )}
      {!!board.due?.length && (
        <details className="mt-3 border-t border-edge/10 pt-3 text-sm">
          <summary className="cursor-pointer font-semibold">
            Outstanding stay invoices · KES {board.due.reduce((n, r) => n + Number(r.due), 0).toLocaleString()}
          </summary>
          <div className="max-h-52 overflow-auto">
            {board.due.map((row) => (
              <p key={row.id} className="mt-2">
                {row.number} · {row.resident || row.id} · {labels[row.status]} · KES {Number(row.due).toLocaleString()}
              </p>
            ))}
          </div>
        </details>
      )}
      {tab === "Guests" && <Residents board={board} refresh={refresh} />}
      {tab === "Finance" && can("payments.view") && <Finance refresh={refresh} />}
      {tab !== "Board" && tab !== "Guests" && tab !== "Finance" && (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-2">
            <input
              className={field + " max-w-xs"}
              aria-label="Find a room or guest"
              placeholder="Room, guest or reference"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {tab === "Calendar" && (
              <input className={field + " max-w-48"} type="date" aria-label="Week starting" value={date} onChange={(e) => setDate(e.target.value)} />
            )}
          </div>
          {tab === "Calendar" ? (
            <>
              <p className="text-xs text-mute">
                Nights by room in Nairobi time. Departure day can take a new arrival after turnover. Rooms under maintenance remain blocked until released.
              </p>
              <div className="max-h-96 overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-panel">
                    <tr>
                      <th className="p-2">Room</th>
                      {days.map((d) => (
                        <th className="p-2" key={d}>
                          {day(d).slice(5)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {board.rooms
                      .filter((r) => r.number.includes(query.trim()) || byRoom.get(r.id)?.some(matches))
                      .map((r) => (
                        <tr key={r.id}>
                          <th className="sticky left-0 bg-panel p-2">
                            <a href={roomLink(r.number)}>{r.number}</a>
                          </th>
                          {days.map((d) => {
                            const stays = (byRoom.get(r.id) || []).filter((s) => {
                              const from = inHouse(s) ? s.checked_in_at : s.arrival_at;
                              return (
                                (!from || day(Date.parse(from)) <= day(d)) &&
                                (!s.departure_at ||
                                  day(Date.parse(s.departure_at)) > day(d) ||
                                  (from && day(Date.parse(from)) === day(d)) ||
                                  (inHouse(s) && day(d) === day(now)))
                              );
                            });
                            const blocked = r.state === "maintenance";
                            return (
                              <td key={d} className="p-0.5">
                                <a
                                  href={roomLink(r.number)}
                                  className={
                                    "block min-w-20 rounded px-2 py-2 " +
                                    (blocked ? "bg-red/15 text-red-soft" : stays.length ? "bg-violet/15 text-violet" : "bg-green/10 text-green")
                                  }
                                >
                                  {blocked
                                    ? "Blocked"
                                    : stays.length
                                      ? stays.map((s) => labels[s.status]).join(" / ")
                                      : day(d) < day(now)
                                        ? "-"
                                        : r.state === "cleaning" && day(d) === day(now)
                                          ? "Cleaning"
                                          : "Open"}
                                </a>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="max-h-80 overflow-y-auto">
              {tab === "Exceptions" && (
                <p className="mb-2 text-xs text-mute">
                  Review missed arrivals, overdue departures and blocked rooms. Automatic checkout needs a departure time and no outstanding stay invoices. Stays on monthly rent may stay open without a departure.
                </p>
              )}
              {!shown.length && <p className="text-sm text-mute">No matching stays.</p>}
              {shown.map((s) => (
                <a key={s.id} className="flex flex-wrap justify-between gap-2 border-t border-edge/10 py-2 text-sm" href={roomLink(s.number)}>
                  <span>
                    <b>
                      {s.number} · {name(s)}
                    </b>
                    <br />
                    <small>
                      {s.id} · {labels[s.status]}
                      {s.waiting_at && !inHouse(s) ? " · " + Math.max(0, Math.floor((now - Date.parse(s.waiting_at)) / 60000)) + " min" : ""}
                    </small>
                  </span>
                  <span>
                    {when(s.checked_in_at || s.arrival_at)} → {when(s.departure_at)}
                  </span>
                  {inHouse(s) && <small className="text-mute">{checkoutStatus(s)}</small>}
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

type Task = "book" | "check_in" | "check_out" | "cancel_booking" | "transfer" | "extend" | "wait" | "no_show";
const titles: Record<Task, string> = {
  book: "Confirm booking",
  check_in: "Confirm check-in",
  check_out: "Confirm checkout",
  cancel_booking: "Cancel booking",
  transfer: "Transfer guest",
  extend: "Save departure",
  wait: "Add to waiting list",
  no_show: "Mark no-show",
};

function Charge({ stay, reload }: { stay: RoomStay; reload: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  return (
    <details>
      <summary className="cursor-pointer text-aqua">Add a room charge</summary>
      <div className="mt-2 space-y-2">
        <label className="block">
          Description
          <input className={field} maxLength={160} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label className="block">
          Amount in KES
          <input className={field} type="number" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <AsyncButton
          size="sm"
          disabled={!description.trim() || !Number.isSafeInteger(+amount) || +amount < 1}
          onClick={async () => {
            try {
              await post("/v1/properties/" + pid + "/invoices", {
                stayId: stay.id,
                roomId: stay.room_id,
                category: "room_charge",
                amount: +amount,
                description: description.trim(),
              });
              setAmount("");
              setDescription("");
              toast("Invoice created");
              reload();
            } catch (e) {
              toast(errText(e), true);
            }
          }}
        >
          Create invoice
        </AsyncButton>
      </div>
    </details>
  );
}

export function StayActions({
  detail,
  run,
  reload,
}: {
  reload: () => void;
  detail: RoomDetail;
  run: (a: Task, fields: Record<string, unknown>) => Promise<boolean>;
}) {
  const { room, type, stays = [] } = detail;
  const { can, me } = usePortal();
  const [reason, setReason] = useState("");
  const active = stays.find(inHouse);
  const outstanding = detail.invoices?.some((i) => ["pending", "failed"].includes(i.status));
  const manager = ["manager", "admin"].includes(me.role);
  const [form, setForm] = useState<{ task: Task; id?: string; version: number }>();
  const [arrival, setArrival] = useState(defaultArrivalInput);
  const [departure, setDeparture] = useState("");
  const [resident, setResident] = useState("");
  const [guests, setGuests] = useState("1");
  const [dest, setDest] = useState("");
  const open = (task: Task, s?: RoomStay) => {
    setForm({ task, id: s?.id, version: room.revision });
    // A new stay or a check-in without a departure starts with the usual one filled in (10:00 the next day, or the day
    // after the arrival for a booking), so the button is never greyed out for a field nobody noticed.
    const starts = task === "book" ? arrival : undefined;
    setDeparture(s?.departure_at ? toNairobiInput(new Date(s.departure_at)) : ["book", "check_in"].includes(task) ? defaultDepartureInput(starts) : "");
    setReason("");
    setResident("");
    setGuests("1");
    setDest("");
  };
  const selected = stays.find((s) => s.id === form?.id);
  const task = form?.task;
  const create = task === "book" || (task === "check_in" && !form?.id);
  const needsEnd = create || task === "extend" || (task === "check_in" && !selected?.departure_at);
  const ready = room.status === "vacant";
  const changed = form && form.version !== room.revision;
  const depart = fromNairobiInput(departure);
  const arrive = fromNairobiInput(arrival);
  const valid =
    (!needsEnd || (depart && (task === "book" ? arrive && depart > arrive : Date.parse(depart) > Date.now()))) &&
    (!create || (resident.trim() && Number.isInteger(+guests) && +guests > 0 && +guests <= type.maxGuests)) &&
    (task !== "transfer" || dest.trim());
  // what still stops the button, said in words next to it
  const missing = !form ? [] : [
    create && !resident.trim() ? "the guest's name" : "",
    create && !(Number.isInteger(+guests) && +guests > 0 && +guests <= type.maxGuests) ? `a guest count from 1 to ${type.maxGuests}` : "",
    needsEnd && !depart ? "the departure" : "",
    needsEnd && depart && task === "book" && arrive && depart <= arrive ? "a departure after the arrival" : "",
    needsEnd && depart && task !== "book" && Date.parse(depart) <= Date.now() ? "a departure in the future" : "",
    task === "book" && !arrive ? "the arrival" : "",
    task === "transfer" && !dest.trim() ? "the destination room" : "",
  ].filter(Boolean);
  return (
    <div className="mt-4 space-y-3 text-sm">
      <div className="flex flex-wrap gap-2">
        {ready && (
          <Button size="sm" onClick={() => open("check_in")}>
            {stays.length ? "Walk-in" : "Check in"}
          </Button>
        )}
        {room.state !== "maintenance" && (
          <Button size="sm" variant="ghost" onClick={() => open("book")}>
            Book
          </Button>
        )}
      </div>
      {stays.map((s) => (
        <div key={s.id} className="space-y-1.5 border-t border-edge/15 pt-2">
          <b>
            {name(s)} · {labels[s.status]}
          </b>
          <p className="break-all text-xs text-mute">
            {s.id} · {s.guests} guest(s)
          </p>
          <p>
            {when(s.checked_in_at || s.arrival_at)} → {when(s.departure_at)}
          </p>
          {s.rate_kes != null && <p className="text-xs text-mute">Booked rate KES {Number(s.rate_kes).toLocaleString()} per night</p>}
          <div className="flex flex-wrap gap-1">
            {inHouse(s) ? (
              <>
                <p className="w-full text-xs text-mute">
                  {s.departure_at
                    ? "At departure, automatic checkout ends guest access and sends the room for cleaning. Extend before this time if the guest is staying longer. Unpaid invoices pause checkout."
                    : "Set a departure time for automatic checkout."}
                </p>
                <Button size="sm" onClick={() => open("check_out", s)}>
                  Check out
                </Button>
                <Button variant="ghost" size="sm" onClick={() => open("extend", s)}>
                  Change departure
                </Button>
                <Button variant="ghost" size="sm" onClick={() => open("transfer", s)}>
                  Transfer
                </Button>
              </>
            ) : (
              <>
                {ready && (
                  <Button size="sm" onClick={() => open("check_in", s)}>
                    Check in
                  </Button>
                )}
                {s.status !== "waiting" && (
                  <Button size="sm" variant="ghost" onClick={() => open("wait", s)}>
                    Guest arrived
                  </Button>
                )}
                {s.status === "confirmed" && s.arrival_at && Date.parse(s.arrival_at) < Date.now() && (
                  <Button size="sm" variant="ghost" onClick={() => open("no_show", s)}>
                    No-show
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => open("cancel_booking", s)}>
                  Cancel booking
                </Button>
              </>
            )}
          </div>
        </div>
      ))}
      {active?.billing_mode && <p>Automatic {active.billing_mode} billing · manage under Rooms → Finance</p>}
      {active && !active.billing_mode && can("payments.invoice") && <Charge key={active.id} stay={active} reload={reload} />}
      {detail.invoices && detail.invoices.length > 0 && (
        <details open={task === "check_out"}>
          <summary className="cursor-pointer font-semibold">
            Stay invoices · KES{" "}
            {detail.invoices
              .filter((i) => ["pending", "failed"].includes(i.status))
              .reduce((n, i) => n + Number(i.amount) - Number(i.received), 0)
              .toLocaleString()}{" "}
            outstanding
          </summary>
          {detail.invoices.map((i) => (
            <p key={i.id} className="mt-1 text-xs">
              {i.description || i.id} · KES {Number(i.amount).toLocaleString()} · {i.status}
            </p>
          ))}
        </details>
      )}
      {!!detail.history?.length && (
        <details>
          <summary className="cursor-pointer">Recent stays and cancellations</summary>
          {detail.history.map((s) => (
            <p className="mt-1 text-xs" key={s.id}>
              {when(s.checked_in_at || s.arrival_at)} · {labels[s.status]} · {s.id}
            </p>
          ))}
        </details>
      )}
      {task && form && (
        <div className="space-y-2 rounded-xl border border-edge/20 p-3">
          <b>
            {titles[task]} · {selected ? name(selected) : "Room " + room.number}
          </b>
          {changed ? (
            <p role="alert">This room changed. Close and review the latest details.</p>
          ) : (
            <>
              {create && (
                <>
                  <label className="block">
                    Guest name or reference
                    <input className={field} value={resident} maxLength={100} onChange={(e) => setResident(e.target.value)} />
                  </label>
                  <label className="block">
                    Guests (maximum {type.maxGuests})
                    <input className={field} type="number" min={1} max={type.maxGuests} value={guests} onChange={(e) => setGuests(e.target.value)} />
                  </label>
                </>
              )}
              {task === "book" && (
                <label className="block" htmlFor="arrival">
                  Guest arrives (Nairobi time)
                  <input className={field} id="arrival" type="datetime-local" value={arrival} onChange={(e) => {
                    const v = e.target.value; setArrival(v);
                    // moving the arrival past the departure moves the departure to the next morning
                    const a = fromNairobiInput(v), d = fromNairobiInput(departure);
                    if (a && (!d || d <= a)) setDeparture(defaultDepartureInput(v));
                  }} />
                </label>
              )}
              {needsEnd && (
                <label className="block">
                  Departure (Nairobi time)
                  <input className={field} type="datetime-local" value={departure} onChange={(e) => setDeparture(e.target.value)} />
                </label>
              )}
              {task === "transfer" && (
                <label className="block">
                  Destination room
                  <input className={field} value={dest} onChange={(e) => setDest(e.target.value.toUpperCase())} />
                  Issue a new guest code after moving. The current room will need cleaning.
                </label>
              )}
              {task === "check_out" && (
                <p>
                  Confirm physical departure. Guest access ends and the room goes to housekeeping. Review invoices separately. Checkout does not settle unpaid
                  charges.
                </p>
              )}
              {task === "check_out" &&
                outstanding &&
                (manager ? (
                  <label className="block">
                    Reason for deferring payment
                    <input value={reason} className={field} maxLength={300} onChange={(e) => setReason(e.target.value)} />
                  </label>
                ) : (
                  <p className="text-amber">Ask a manager to approve checkout with a balance.</p>
                ))}
              {missing.length > 0 && <p className="stay-missing text-xs text-amber">Add {missing.join(" and ")} to continue.</p>}
              <AsyncButton
                size="sm"
                disabled={!valid || !!(task === "check_out" && outstanding && (!manager || reason.trim().length < 5))}
                onClick={async () => {
                  if (
                    await run(task, {
                      reason: reason.trim(),
                      stayId: form.id,
                      walkIn: task === "check_in" && !form.id,
                      ...(create ? { resident: resident.trim(), guests: +guests } : {}),
                      ...(task === "book" ? { arrivalAt: arrive } : {}),
                      ...(needsEnd ? { departureAt: depart } : {}),
                      ...(task === "transfer" ? { destination: dest.trim() } : {}),
                    })
                  )
                    setForm(undefined);
                }}
              >
                {titles[task]}
              </AsyncButton>
            </>
          )}
          <Button size="sm" variant="ghost" onClick={() => setForm(undefined)}>
            Close
          </Button>
        </div>
      )}
    </div>
  );
}
