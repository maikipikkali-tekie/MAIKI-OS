// The selected room: what state it is in, what you can do next (one tap), and what is in it.
// Sticky beside the board on desktop; a bottom sheet on phones.
import { useState, type ReactNode } from "react";
import {
  BatteryLow, BrushCleaning, CalendarClock, CalendarX2, CircleCheck, CircleX, DoorClosed, DoorOpen, Hammer, KeyRound, MousePointerClick, Plus, Sparkles, Wrench, X,
} from "lucide-react";
import { errText, get, post } from "../../api/client";
import { HardwareReadings,type HardwareRow } from "./RoomHardware";
import type { RoomAction, RoomDetail, RoomState, RoomWifiKeyState } from "../../api/types";
import { useToast, useUndoToast, type Undoable } from "../../components/toast";
import { AsyncButton, Card, Chip, FactGrid, KeyBox, LinkButton, Loading, Note, PriorityPill, SectionTitle } from "../../components/ui";
import { useAsync } from "../../hooks";
import { StayActions } from "./StayDesk";
import { ago, arrivalText, cx, eat } from "../../lib/format";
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
  registered: ["text-mute", CalendarClock],
  online: ["text-green", CircleCheck],
  offline: ["text-red", CircleX],
  low_battery: ["text-amber", BatteryLow],
};

export function RoomPanel({ number, onChanged,hardware }: { number?: string; onChanged: () => void;hardware?:HardwareRow }) {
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
        <RoomBody key={number} number={number} onChanged={onChanged} hardware={hardware}/>
      </div>
    </>
  );
}

function RepairCost({requestId,reload}:{requestId:string;reload:()=>void}){
  const {pid}=usePortal();
  const toast=useToast();
  const [amount,setAmount]=useState("");
  return <details className="my-1">
    <summary className="cursor-pointer text-aqua">Record final repair cost</summary>
    <label>Actual cost in KES<input className="my-2 w-full rounded-lg bg-panel p-2" type="number" step="0.01" min="0" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
    <AsyncButton size="sm" disabled={!amount||+amount<0} onClick={async()=>{
      try{await post("/v1/properties/"+pid+"/finance/repair",{requestId,amount:+amount});reload();toast("Repair cost recorded");}
      catch(e){toast(errText(e),true);}
    }}>Save final amount</AsyncButton>
  </details>;
}

function RoomBody({ number, onChanged,hardware }: { number: string; onChanged: () => void;hardware?:HardwareRow }) {
  const { pid, can } = usePortal();
  const toast = useToast();
  const undoToast = useUndoToast();
  const d = useAsync(() => get<RoomDetail>(`/v1/properties/${pid}/rooms/${number}`), [pid, number], { live: (e) => e.propertyId === pid && ((e.type === "room" && e.roomNumber === number) || e.type === "ticket") });

  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);

  if (!d.data) return d.error != null ? <p className="err text-red-soft">{errText(d.error)}</p> : <Loading />;
  const { room, type, amenities, devices, openTickets, recentMaintenance } = d.data;
  const state: RoomState = room.state;
  const st = ROOM_STATE[state];
  const StateIcon = st.icon;
  const { main: primary, more: options } = actionsFor(state, !!room.arrivalAt, can);
  const main = primary.filter(a => !(a==="mark_clean" && (room.inspectionPending || d.data?.cleaningPolicy==="strict" || (d.data?.cleaningPolicy==="standard" && !room.cleaningStartedAt))) && !["book","check_in","check_out","cancel_booking"].includes(a));
  const more = options.filter(a => a !== "start_cleaning" || (!room.cleaningStartedAt && !room.inspectionPending));
  const visible = (a:RoomAction) => !(room.sharedBlock && a==="end_maintenance");

  const run = async (action: RoomAction, extra: Record<string, unknown> = {}) => {
    try {
      const res = await post<Undoable>(`/v1/properties/${pid}/rooms/${number}/action`, { action, revision: room.revision, ...extra });
      undoToast(`Room ${number} ${ACTION_DONE[action]}`, res, () => { d.reload(); onChanged(); });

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

      {can("rooms.front_office") && <StayActions reload={()=>{d.reload();onChanged();}} detail={d.data} run={async (action, extra) => {
        try {
          await post("/v1/properties/" + pid + "/rooms/" + number + "/action", {action, revision: room.revision, ...extra});
          if (action==="check_out" || action==="transfer") setCode(null);
          toast("Room " + number + " updated");
          d.reload(); onChanged();
          return true;
        } catch (x) { toast(errText(x), true); d.reload(); return false; }
      }} />}
      {can("rooms.front_office") && d.data.wifiKey && <RoomWifi pid={pid} number={number} k={d.data.wifiKey} reload={d.reload} />}
      {room.state==="cleaning" && (room.inspectionPending || d.data.cleaningPolicy==="strict") && <LinkButton href="#/cleaning" size="sm" variant="ghost">{room.inspectionPending ? "Awaiting inspection" : "Finish on Cleaning board"}</LinkButton>}
      {room.state==="cleaning" && room.assignedName && !room.cleaningStartedAt && !room.inspectionPending &&
        <p className="mt-2 text-sm text-aqua">Assigned to {room.assignedName}</p>}
      {room.sharedRoom && can("rooms.maintenance") && (room.sharedBlock || (state!=="occupied" && state!=="maintenance")) &&
        <details className="mt-3 rounded-xl border border-edge/15 p-3 text-sm">
          <summary className="cursor-pointer font-semibold">Maintenance for all beds in {room.sharedRoom}</summary>
          <p className="my-2 text-mute">{room.sharedBlock ? "Release all beds together for cleaning." : "All beds must be empty and free of separate maintenance blocks. Future reservations stay on the calendar."}</p>
          <AsyncButton variant="ghost" onClick={()=>run(room.sharedBlock?"end_maintenance":"start_maintenance",{wholeRoom:true})}>
            {room.sharedBlock?"Send all beds to cleaning":"Block all beds for maintenance"}
          </AsyncButton>
        </details>}
      {/* one-tap actions for this state */}
      {(main.length > 0 || more.length > 0) && (
        <div className="mt-3">
          <div className="grid grid-cols-2 gap-2">
            {main.filter(visible).map((a, i) => {
              const Icon = ACTION_ICON[a];
              return <AsyncButton key={a} variant={i === 0 ? "primary" : "ghost"} size="lg" className={main.length === 1 ? "col-span-2" : ""} onClick={() => run(a)}><Icon className="size-4" />{ACTION_LABEL[a]}</AsyncButton>;
            })}
          </div>
          {more.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2 border-t border-edge/[0.06] pt-2">
              {more.filter(visible).map((a) => {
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

      {hardware && <><SectionTitle className="mt-5">Room {hardware.number} · read-only monitoring</SectionTitle><HardwareReadings row={hardware}/></>}
      <SectionTitle className="mt-5">Device inventory</SectionTitle>
      <div className="divide-y divide-edge/[0.06]">
        {devices.filter(x=>!hardware?.devices.some(d=>d.kind===x.kind)).map((x) => {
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
          {recentMaintenance.map((r) => <div key={r.id} className="text-sm">{r.title} · {r.status}
            {r.cost!=null?" · KES "+Number(r.cost).toLocaleString():can("payments.view")&&can("maintenance.assign")&&<RepairCost requestId={r.id} reload={d.reload}/>}
          </div>)}
        </>
      )}

      <div className="mt-5 flex flex-wrap gap-2 border-t border-edge/10 pt-4">
        <LinkButton href={"#/raise?room=" + number} size="sm" variant="ghost"><Plus className="size-4" />Report a problem here</LinkButton>
        {state === "occupied" && can("guests.codes") && (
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
      {state === "occupied" && code && (
        <Note className="mt-3">
          Give this code to the guest. It is shown only once and lasts until {eat(code.expiresAt)}. Checking out cancels it.
          <KeyBox className="mt-2 text-xl text-fg">{code.code}</KeyBox>
          <div className="mt-2 text-xs">Guests open <b className="text-fg">{location.origin + "/guest?p=" + encodeURIComponent(pid) + "&r=" + encodeURIComponent(number)}</b> and enter room {number} and this code.</div>
        </Note>
      )}
    </div>
  );
}

// The room's own Wi-Fi key for the stay (server/lib/roomwifi.js). Reception sees whether it is ready; the key itself
// shows only after confirming it's you, and "Make a new key" stops the old one (a guest who shared it, a lost phone).
const WIFI_STATE: Record<RoomWifiKeyState["state"], string> = { none: "No key now (one is made at check-in)", pending: "Being sent to the Wi-Fi", active: "Ready", failed: "Could not be sent" };
function RoomWifi({ pid, number, k, reload }: { pid: string; number: string; k: RoomWifiKeyState; reload: () => void }) {
  const toast = useToast();
  const [shown, setShown] = useState<string | null>(null);
  return (
    <div className="room-wifi mt-3 rounded-xl border border-edge/15 p-3 text-sm" data-state={k.state}>
      <div className="flex items-center justify-between gap-2"><span className="font-semibold">Room Wi-Fi key</span><span className={cx("text-xs font-semibold", k.state === "active" ? "text-green" : k.state === "failed" ? "text-red" : "text-mute")}>{WIFI_STATE[k.state]}</span></div>
      {k.problem && <p className="mt-1 text-xs text-red">{k.problem}. The guest is told to ask reception; Maiki tries again every few minutes.</p>}
      {shown && <KeyBox className="room-wifi-key mt-2">{shown}</KeyBox>}
      {k.state !== "none" && <div className="mt-2 flex flex-wrap gap-2">
        {!shown && <AsyncButton size="sm" variant="ghost" className="room-wifi-show" onClick={async () => { try { setShown((await get<{ key: string }>(`/v1/properties/${pid}/rooms/${encodeURIComponent(number)}/wifi-key`)).key); } catch (x) { toast(errText(x), true); } }}>Show the key</AsyncButton>}
        <AsyncButton size="sm" variant="ghost" className="room-wifi-renew" onClick={async () => { try { await post(`/v1/properties/${pid}/rooms/${encodeURIComponent(number)}/wifi-key/renew`); setShown(null); toast(`Room ${number}: a new Wi-Fi key is on its way, and the old one stops working`); reload(); } catch (x) { toast(errText(x), true); } }}>Make a new key</AsyncButton>
      </div>}
    </div>
  );
}
