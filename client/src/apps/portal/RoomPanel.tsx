// The selected room: what state it is in, what you can do next (one tap), and what is in it.
// Sticky beside the board on desktop; a bottom sheet on phones.
import { useState, type ReactNode } from "react";
import {
  BatteryLow, BrushCleaning, CalendarClock, CalendarX2, CircleCheck, CircleX, DoorClosed, DoorOpen, Hammer, KeyRound, MousePointerClick, Plus, Sparkles, Wrench, X,
} from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { RoomAction, RoomDetail, RoomState } from "../../api/types";
import { useToast, useUndoToast, type Undoable } from "../../components/toast";
import { AsyncButton, Button, Card, Chip, FactGrid, KeyBox, LinkButton, Loading, Note, PriorityPill, SectionTitle } from "../../components/ui";
import { useAsync } from "../../hooks";
import { ago, arrivalText, cx, defaultArrivalInput, eat, fromNairobiInput, toNairobiInput } from "../../lib/format";
import { STATUS } from "../../lib/labels";
import { usePortal } from "./context";
import { ACTION_DONE, ACTION_LABEL, ROOM_STATE, actionsFor } from "./roomStates";

const ACTION_ICON: Record<RoomAction, typeof DoorOpen> = {
  check_in: DoorOpen,
  check_out: DoorClosed,
  book: CalendarClock,
  cancel_booking: CalendarX2,
  start_cleaning: BrushCleaning,
  mark_clean: Sparkles,
  needs_cleaning: BrushCleaning,
  service_done: Sparkles,
  start_maintenance: Hammer,
  end_maintenance: Wrench,
};

const DEVICE: Record<string, [string, typeof CircleCheck]> = {
  online: ["text-green", CircleCheck],
  offline: ["text-red", CircleX],
  low_battery: ["text-amber", BatteryLow],
};

export function RoomPanel({ number, onChanged }: { number?: string; onChanged: () => void }) {
  if (!number) {
    return (
      <Card className="hidden flex-col items-center gap-2 py-12 text-center text-mute lg:sticky lg:top-24 lg:flex">
        <MousePointerClick className="size-7 opacity-60" />
        <p className="max-w-64">Pick a room to see its state, check guests in or out, book it, and see what is in it.</p>
        <p className="text-xs">Tip: use the arrow keys to move between rooms.</p>
      </Card>
    );
  }
  return (
    <>
      {/* phones: dim the board behind the sheet; tap it to close */}
      <a href="#/rooms" aria-label="Close room" className="fixed inset-0 z-30 bg-black/55 backdrop-blur-[1px] lg:hidden" />
      <div className="glass-strong max-lg:glass-blur fixed inset-x-0 bottom-0 z-40 max-h-[88vh] overflow-y-auto rounded-t-3xl border-t p-5 shadow-2xl shadow-black/50 lg:sticky lg:top-24 lg:z-auto lg:max-h-[calc(100vh-7rem)] lg:rounded-2xl lg:border lg:shadow-none">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line lg:hidden" aria-hidden />
        <RoomBody key={number} number={number} onChanged={onChanged} />
      </div>
    </>
  );
}

function RoomBody({ number, onChanged }: { number: string; onChanged: () => void }) {
  const { pid, can } = usePortal();
  const toast = useToast();
  const undoToast = useUndoToast();
  const d = useAsync(() => get<RoomDetail>(`/v1/properties/${pid}/rooms/${number}`), [pid, number], { live: (e) => e.propertyId === pid && ((e.type === "room" && e.roomNumber === number) || e.type === "ticket") });
  const [booking, setBooking] = useState(false);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);

  if (!d.data) return d.error != null ? <p className="err text-red-soft">{errText(d.error)}</p> : <Loading />;
  const { room, type, amenities, devices, openTickets, recentMaintenance } = d.data;
  const state: RoomState = room.state;
  const st = ROOM_STATE[state];
  const StateIcon = st.icon;
  const { main, more } = actionsFor(state, !!room.arrivalAt, can);

  const run = async (action: RoomAction, extra: Record<string, unknown> = {}) => {
    try {
      const res = await post<Undoable>(`/v1/properties/${pid}/rooms/${number}/action`, { action, ...extra });
      undoToast(`Room ${number} ${ACTION_DONE[action]}`, res, () => { d.reload(); onChanged(); });
      setBooking(false);
      if (action === "check_out") setCode(null);
      d.reload();
      onChanged();
    } catch (x) { toast(errText(x), true); }
  };

  const facts: [string, ReactNode][] = [
    ["Beds", type.beds],
    ["Sleeps", type.maxGuests],
    ["Size", type.sizeSqm + " m²"],
    ["Rate", type.nightlyRateKes ? "KES " + type.nightlyRateKes.toLocaleString() : "—"],
  ];

  return (
    <div>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold">Room {number}</h2>
          <div className="text-sm text-mute">Floor {room.floor} · {type.name}</div>
        </div>
        <LinkButton href="#/rooms" variant="subtle" size="sm" className="-mr-2"><X className="size-4" /><span className="sr-only">Close</span></LinkButton>
      </div>

      {/* state banner, styled like the tile */}
      <div className={cx("mt-4 flex items-center gap-3 rounded-xl border-2 p-3.5", st.banner)}>
        <span className={cx("grid size-11 shrink-0 place-items-center rounded-full bg-deep/60", st.text)}><StateIcon className="size-6" /></span>
        <div className="min-w-0">
          <div className={cx("text-lg leading-tight font-semibold", st.text)}>{st.label}</div>
          <div className="text-[13px] text-fg/80">{st.hint}</div>
          <div className="mt-0.5 text-xs text-mute">
            {room.statusChangedAt && <>Since {ago(room.statusChangedAt)}</>}
            {room.arrivalAt && <>{room.statusChangedAt ? " · " : ""}<b className="text-violet">Guest arriving {arrivalText(room.arrivalAt)}</b></>}
          </div>
          {(room.cleaningStartedAt || room.lastCleanedAt) && (
            <div className="cleaning-info mt-0.5 text-xs text-mute">
              {room.cleaningStartedAt
                ? <b className="text-gold">Cleaning now{room.cleaningBy ? " · " + room.cleaningBy : ""} · started {ago(room.cleaningStartedAt)}</b>
                : <>Last cleaned {ago(room.lastCleanedAt!)}{room.lastCleanedBy ? " by " + room.lastCleanedBy : ""}</>}
            </div>
          )}
        </div>
      </div>

      {/* one-tap actions for this state */}
      {(main.length > 0 || more.length > 0) && (
        <div className="mt-3">
          <div className="grid grid-cols-2 gap-2">
            {main.map((a, i) => {
              const Icon = ACTION_ICON[a];
              if (a === "book") {
                return <Button key={a} variant={i === 0 ? "primary" : "ghost"} size="lg" aria-expanded={booking} onClick={() => setBooking((b) => !b)}><Icon className="size-4" />{ACTION_LABEL[a]}</Button>;
              }
              return <AsyncButton key={a} variant={i === 0 ? "primary" : "ghost"} size="lg" className={main.length === 1 ? "col-span-2" : ""} onClick={() => run(a)}><Icon className="size-4" />{ACTION_LABEL[a]}</AsyncButton>;
            })}
          </div>
          {booking && <BookingForm onBook={(arrivalAt) => run("book", { arrivalAt })} onCancel={() => setBooking(false)} />}
          {more.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2 border-t border-edge/[0.06] pt-2">
              {more.map((a) => {
                const Icon = ACTION_ICON[a];
                return <AsyncButton key={a} variant="subtle" size="sm" onClick={() => run(a)}><Icon className="size-3.5" />{ACTION_LABEL[a]}</AsyncButton>;
              })}
            </div>
          )}
        </div>
      )}

      <SectionTitle className="mt-6">{type.name}</SectionTitle>
      <p className="mb-3 text-sm text-fg/85">{type.description}</p>
      <FactGrid facts={facts} />

      <SectionTitle className="mt-5">In the room</SectionTitle>
      <div className="chips flex flex-wrap gap-1.5">{amenities.map((a) => <Chip key={a.code}>{a.label}</Chip>)}</div>

      <SectionTitle className="mt-5">Devices</SectionTitle>
      <div className="divide-y divide-edge/[0.06]">
        {devices.map((x) => {
          const [tone, Icon] = DEVICE[x.status] || ["text-mute", CircleCheck];
          return (
            <div key={x.kind + x.label} className="dev flex items-center justify-between gap-3 py-2">
              <div>{x.label}{x.detail && <div className="text-xs text-mute">{x.detail}</div>}</div>
              <b className={cx("inline-flex items-center gap-1.5 text-sm whitespace-nowrap", tone)}><Icon className="size-4" />{x.status.replace("_", " ")}</b>
            </div>
          );
        })}
      </div>

      <SectionTitle className="mt-5">Open tickets</SectionTitle>
      {openTickets.length ? (
        <div className="space-y-2">
          {openTickets.map((t) => (
            <a key={t.id} href={"#/ticket/" + t.id} className="job block rounded-lg border border-edge/10 bg-edge/[0.04] px-3.5 py-3 text-fg no-underline transition hover:bg-edge/[0.06]">
              <div className="flex items-center justify-between gap-2"><span className="font-mono text-xs text-mute">{t.number}</span><PriorityPill p={t.priority} /></div>
              <div className="mt-1 font-medium">{t.title}</div>
              <div className="text-[13px] text-mute">{STATUS[t.status]}</div>
            </a>
          ))}
        </div>
      ) : <p className="text-sm text-mute">None. All good.</p>}

      {recentMaintenance.length > 0 && (
        <>
          <SectionTitle className="mt-5">Recent maintenance</SectionTitle>
          {recentMaintenance.map((r) => <div key={r.id} className="text-sm">{r.title} · {r.status}</div>)}
        </>
      )}

      <div className="mt-5 flex flex-wrap gap-2 border-t border-edge/10 pt-4">
        <LinkButton href={"#/raise?room=" + number} size="sm" variant="ghost"><Plus className="size-4" />Report a problem here</LinkButton>
        {can("guests.codes") && (
          <AsyncButton
            size="sm"
            variant="ghost"
            onClick={async () => {
              try { setCode(await post<{ code: string; expiresAt: string }>(`/v1/properties/${pid}/rooms/${number}/access-code`, { hours: 72 })); }
              catch (x) { toast(errText(x), true); }
            }}
          >
            <KeyRound className="size-4" />New guest code
          </AsyncButton>
        )}
      </div>
      {code && (
        <Note className="mt-3">
          Give this code to the guest. It is shown only once and lasts until {eat(code.expiresAt)}. Checking out cancels it.
          <KeyBox className="mt-2 text-xl text-fg">{code.code}</KeyBox>
          <div className="mt-2 text-xs">Guests open <b className="text-fg">{location.origin + "/guest"}</b> and enter room {number} and this code.</div>
        </Note>
      )}
    </div>
  );
}

function BookingForm({ onBook, onCancel }: { onBook: (arrivalAt: string) => Promise<void>; onCancel: () => void }) {
  const [value, setValue] = useState(defaultArrivalInput);
  const iso = fromNairobiInput(value);
  return (
    <div className="mt-2 rounded-xl border border-dashed border-violet/70 bg-violet/8 p-3">
      <label htmlFor="arrival" className="mb-1.5 block text-[12.5px] font-medium text-mute">Guest arrives (Nairobi time)</label>
      <input
        id="arrival"
        type="datetime-local"
        value={value}
        min={toNairobiInput(new Date())}
        onChange={(e) => setValue(e.target.value)}
        className="w-full rounded-lg border border-edge/10 bg-abyss/45 px-3 py-2.5 text-fg focus:border-violet focus:ring-2 focus:ring-violet/30 focus:outline-none"
      />
      {iso && <p className="mt-1.5 text-xs text-mute">{arrivalText(iso)}</p>}
      <div className="mt-2.5 flex gap-2">
        <AsyncButton size="sm" variant="violet" disabled={!iso} onClick={() => (iso ? onBook(iso) : undefined)}>
          <CalendarClock className="size-4" />Confirm booking
        </AsyncButton>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
