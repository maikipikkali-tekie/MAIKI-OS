// Rooms board: see every room's state at a glance, filter, and act on a room in one tap.
import { useMemo, useState, type KeyboardEvent } from "react";
import { BedDouble, Search, TriangleAlert, X } from "lucide-react";
import { get } from "../../api/client";
import type { RoomBoard, RoomListItem, RoomState } from "../../api/types";
import { Button, Card, Empty, Freshness, LoadError, PageHeader, SectionTitle } from "../../components/ui";
import { useAsync, usePersisted } from "../../hooks";
import { arrivalShort, arrivalText, cx, isTodayInNairobi } from "../../lib/format";
import { usePortal } from "./context";
import { ROOM_STATE, ROOM_STATE_ORDER } from "./roomStates";
import { DeskRequests } from "./DeskRequests";
import { StayDesk } from "./StayDesk";
import { RoomPanel } from "./RoomPanel";
import { HardwarePanel,useHardware } from "./RoomHardware";

interface Filters { state: RoomState | null; floor: number | null; query: string; attention: boolean }
const NO_FILTERS: Filters = { state: null, floor: null, query: "", attention: false };
type Saved = Omit<Filters, "query">;
const NO_SAVED: Saved = { state: null, floor: null, attention: false };

const matches = (r: RoomListItem, f: Filters) =>
  (!f.state || r.state === f.state) &&
  (f.floor === null || r.floor === f.floor) &&
  (!f.query || r.number.startsWith(f.query.trim())) &&
  (!f.attention || r.openTickets > 0 || r.openRepairs > 0 || r.deviceIssues > 0);

export function RoomsPage({ selected }: { selected?: string }) {
  const { pid } = usePortal();
  return <PropertyRooms key={pid} selected={selected}/>;
}

function PropertyRooms({ selected }: { selected?: string }) {
  const { pid, can, me } = usePortal();
  const hardware=useHardware(pid);
  const board = useAsync(() => get<RoomBoard>(`/v1/properties/${pid}/rooms`), [pid], { refreshOnFocus: true, live: (e) => (e.type === "room" || e.type === "ticket") && e.propertyId === pid });
  // State, floor and "needs attention" are remembered per person and property; the typed room number is not.
  const [saved, setSaved] = usePersisted<Saved>(`rooms.filters.${pid}`, NO_SAVED, me.id);
  const [query, setQuery] = useState("");
  const f: Filters = { ...NO_SAVED, ...saved, query };
  const set = (patch: Partial<Filters>) => {
    const { query: q, ...rest } = patch;
    if (q !== undefined) setQuery(q);
    if (Object.keys(rest).length) setSaved((x) => ({ ...x, ...rest }));
  };
  const setF = (v: Filters) => { setQuery(v.query); setSaved({ state: v.state, floor: v.floor, attention: v.attention }); };

  const rooms = board.data?.rooms ?? [];
  const beds = rooms.filter(r=>r.shared_room);
  const whole = rooms.length - beds.length;
  const physical = whole + new Set(beds.map(r=>r.shared_room)).size;
  const floors = useMemo(() => [...new Set(rooms.map((r) => r.floor))].sort((a, b) => a - b), [rooms]);
  const active = f.state || f.floor !== null || f.query || f.attention;
  const matchCount = rooms.filter((r) => matches(r, f)).length;

  return (
    <>
      <PageHeader eyebrow="Operations" title="Rooms" sub={!board.data ? "Loading rooms…" : beds.length
        ? `${physical} physical rooms · ${whole} whole-room units + ${beds.length} individual beds · ${rooms.length} bookable units`
        : `${rooms.length} rooms · pick one to see it and act on it`} actions={<Freshness at={board.updatedAt} loading={board.loading} onRefresh={board.reload} />} />
      {board.data && rooms.length === 0 && (
        <Empty icon={<BedDouble className="size-6 text-aqua" />} action={can("property.setup") ? { href: "#/setup", label: "Add rooms in Prices & setup" } : undefined}>
          This property has no rooms yet.{!can("property.setup") && " Ask an admin to add them."}
        </Empty>
      )}
      {rooms.some(r=>r.shared_room) && <Card className="mb-4 p-4">
        <h2 className="mb-2 font-semibold">Shared rooms</h2>
        <div className="flex flex-wrap gap-4">{[...new Set(rooms.map(r=>r.shared_room).filter(Boolean))].map(n=>{
          const beds=rooms.filter(r=>r.shared_room===n);
          return <div key={n}><b>Room {n}</b><p className="text-xs text-mute">{beds.filter(r=>r.state==="occupied").length}/{beds.length} occupied · {beds.filter(r=>r.state==="vacant").length} ready</p>
            <div className="mt-1 flex gap-2">{beds.map(r=><a className="text-sm underline" href={"#/rooms/"+r.number} key={r.id}>{r.bed_label} · {ROOM_STATE[r.state].short}</a>)}</div>
          </div>;
        })}</div>
        <p className="mt-2 text-xs text-mute">Board totals count each private room and each separately bookable bed once.</p>
      </Card>}
      {board.error != null && !board.data && <LoadError error={board.error} />}

      {board.data ? (
        <Overview board={board.data} filter={f.state} onFilter={(s) => set({ state: f.state === s ? null : s })} />
      ) : !board.error && <OverviewSkeleton />}

      <HardwarePanel source={hardware}/>
      {can("rooms.front_office") && <DeskRequests key={"desk-"+pid} pid={pid}/>}
      {can("rooms.front_office") && board.data?.stays && <StayDesk key={pid} board={board.data} refresh={board.reload} />}
      <Toolbar
        f={f}
        floors={floors}
        attentionCount={rooms.filter((r) => r.openTickets || r.openRepairs || r.deviceIssues).length}
        set={set}
        onJump={(n) => { if (rooms.some((r) => r.number === n)) location.hash = "#/rooms/" + n; }}
      />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <Card className="p-4 sm:p-5">
          {active && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-edge/[0.05] px-3 py-2 text-[13px]">
              <span>{matchCount ? <>Showing <b>{matchCount}</b> of {rooms.length} rooms. The others are faded.</> : "No rooms match these filters."}</span>
              <Button size="sm" variant="ghost" onClick={() => setF(NO_FILTERS)}><X className="size-3.5" />Clear filters</Button>
            </div>
          )}
          {board.data ? <FloorGrid rooms={rooms} floors={floors} f={f} selected={selected} /> : <GridSkeleton />}
        </Card>
        <RoomPanel key={pid} number={selected} onChanged={board.reload} hardware={hardware.rows.find(r=>selected&&r.units.includes(selected))}/>
      </div>
    </>
  );
}

// ------------------------------------------------------------ overview: share of each state, cards that filter
function Overview({ board, filter, onFilter }: { board: RoomBoard; filter: RoomState | null; onFilter: (s: RoomState) => void }) {
  const total = board.rooms.length || 1;
  const count = (s: RoomState) => board.summary.find((x) => x.status === s)?.count ?? 0;
  const arrivalsToday = board.stays?.filter(s => s.status!=="in_house" && s.arrival_at && isTodayInNairobi(s.arrival_at)).length ?? board.rooms.filter((r) => r.arrivalAt && isTodayInNairobi(r.arrivalAt)).length;
  const sellable = count("vacant");
  return (
    <Card className="mb-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
          <div className="text-[12px] font-semibold text-mute">Occupancy</div>
          <div className="font-display text-3xl font-bold tabular-nums">{Math.round((count("occupied") / total) * 100)}%</div>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-mute">
          <span><b className="text-violet tabular-nums">{arrivalsToday}</b> arriving today</span>
          <span><b className="text-green tabular-nums">{sellable}</b> ready for a guest</span>
          <span><b className="text-gold tabular-nums">{count("cleaning")}</b> to clean</span>
        </div>
      </div>

      {/* one bar, one segment per state */}
      <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-line/50" role="img" aria-label={ROOM_STATE_ORDER.map((s) => `${ROOM_STATE[s].label} ${count(s)}`).join(", ")}>
        {ROOM_STATE_ORDER.map((s) => count(s) > 0 && (
          <div
            key={s}
            title={`${ROOM_STATE[s].label}: ${count(s)}`}
            className={cx("h-full transition-all first:rounded-l-full last:rounded-r-full", ROOM_STATE[s].solid, filter && filter !== s && "opacity-30")}
            style={{ width: (count(s) / total) * 100 + "%" }}
          />
        ))}
      </div>

      <div className="legend mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {ROOM_STATE_ORDER.map((s) => {
          const st = ROOM_STATE[s];
          const Icon = st.icon;
          const on = filter === s;
          return (
            <button
              key={s}
              type="button"
              aria-pressed={on}
              onClick={() => onFilter(s)}
              title={on ? "Show all rooms" : `Show only rooms that are ${st.label.toLowerCase()}`}
              className={cx(
                "group flex cursor-pointer items-center gap-3 rounded-xl border bg-abyss/40 px-3 py-2.5 text-left transition hover:bg-edge/[0.06]",
                on ? cx("ring-2 ring-offset-2 ring-offset-panel", st.banner, "ring-current", st.text) : "border-edge/10",
                filter && !on && "opacity-50",
              )}
            >
              <span className={cx("grid size-9 shrink-0 place-items-center rounded-lg", st.chip)}><Icon className="size-4.5" /></span>
              <span className="min-w-0">
                <span className="block text-xl leading-none font-semibold text-fg tabular-nums">{count(s)}</span>
                <span className="mt-1 block text-xs leading-tight text-mute">{st.label}<span className="hidden sm:inline"> · {Math.round((count(s) / total) * 100)}%</span></span>
              </span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}

function OverviewSkeleton() {
  return (
    <Card className="mb-4 animate-pulse p-5">
      <div className="h-8 w-24 rounded bg-edge/[0.06]" />
      <div className="mt-3 h-3 rounded-full bg-edge/[0.06]" />
      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">{ROOM_STATE_ORDER.map((s) => <div key={s} className="h-14 rounded-xl bg-edge/[0.06]" />)}</div>
    </Card>
  );
}

// ------------------------------------------------------------ toolbar: search, floors, needs attention
function Toolbar({ f, floors, attentionCount, set, onJump }: {
  f: Filters; floors: number[]; attentionCount: number; set: (p: Partial<Filters>) => void; onJump: (n: string) => void;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <label className="relative min-w-44 flex-1 sm:max-w-60">
        <span className="sr-only">Find a room</span>
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-mute" />
        <input
          data-search
          type="search"
          inputMode="numeric"
          placeholder="Find room, e.g. 204"
          value={f.query}
          onChange={(e) => set({ query: e.target.value.replace(/\D/g, "").slice(0, 6) })}
          onKeyDown={(e) => { if (e.key === "Enter") onJump(f.query.trim()); }}
          className="w-full rounded-lg border border-edge/10 bg-abyss/45 py-2 pr-3 pl-9 text-sm text-fg placeholder:text-mute/70 focus:border-teal focus:ring-2 focus:ring-teal/25 focus:outline-none"
        />
      </label>
      <div className="flex rounded-lg border border-edge/10 bg-abyss/40 p-0.5" role="group" aria-label="Floor">
        {[null, ...floors].map((fl) => (
          <button
            key={fl ?? "all"}
            type="button"
            aria-pressed={f.floor === fl}
            onClick={() => set({ floor: fl })}
            className={cx("cursor-pointer rounded-md px-3 py-1.5 text-[13px] font-semibold transition", f.floor === fl ? "bg-gold text-ink" : "text-mute hover:text-fg")}
          >
            {fl === null ? "All floors" : fl === 0 ? "Ground" : `Floor ${fl}`}
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-pressed={f.attention}
        onClick={() => set({ attention: !f.attention })}
        className={cx(
          "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-semibold transition",
          f.attention ? "border-amber bg-amber/15 text-amber" : "border-edge/10 text-mute hover:text-fg",
        )}
      >
        <TriangleAlert className="size-4" />Needs attention
        <span className="rounded-full bg-amber/20 px-1.5 text-xs text-amber tabular-nums">{attentionCount}</span>
      </button>
    </div>
  );
}

// ------------------------------------------------------------ the floor plan
function FloorGrid({ rooms, floors, f, selected }: { rooms: RoomListItem[]; floors: number[]; f: Filters; selected?: string }) {
  // Arrow keys move between rooms (up/down = same position on the next floor); Enter opens one.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (!el.dataset.floor) return;
    const floor = Number(el.dataset.floor), idx = Number(el.dataset.idx);
    const fi = floors.indexOf(floor);
    const target =
      e.key === "ArrowRight" ? [floor, idx + 1] : e.key === "ArrowLeft" ? [floor, idx - 1] :
      e.key === "ArrowDown" ? [floors[fi + 1], idx] : e.key === "ArrowUp" ? [floors[fi - 1], idx] : null;
    if (!target || target[0] === undefined) return;
    const next = e.currentTarget.querySelector<HTMLElement>(`[data-floor="${target[0]}"][data-idx="${target[1]}"]`);
    if (next) { e.preventDefault(); next.focus(); }
  };

  return (
    <div onKeyDown={onKey}>
      {floors.map((fl) => {
        const onFloor = rooms.filter((r) => r.floor === fl);
        const dimFloor = f.floor !== null && f.floor !== fl;
        return (
          <section key={fl} className={cx("mb-5 last:mb-0", dimFloor && "opacity-40")} aria-label={fl === 0 ? "Ground floor" : `Floor ${fl}`}>
            <SectionTitle className="flex items-center gap-2">
              {fl === 0 ? "Ground floor" : `Floor ${fl}`}
              <span className="font-normal tracking-normal normal-case">
                {ROOM_STATE_ORDER.map((s) => {
                  const n = onFloor.filter((r) => r.state === s).length;
                  return n ? <span key={s} className={cx("ml-2", ROOM_STATE[s].text)}>{n} {ROOM_STATE[s].short.toLowerCase()}</span> : null;
                })}
              </span>
            </SectionTitle>
            {/* from tablets up, as many columns as fit the board's own width (the room panel beside it takes 380 px),
                so a tile never gets too narrow for its number, icon and "In house" */}
            <div className="rooms grid grid-cols-4 gap-1.5 xs:grid-cols-5 xs:gap-2 sm:grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))]">
              {onFloor.map((r, i) => <RoomTile key={r.id} r={r} idx={i} dim={!matches(r, f)} selected={r.number === selected} />)}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function RoomTile({ r, idx, dim, selected }: { r: RoomListItem; idx: number; dim: boolean; selected: boolean }) {
  const st = ROOM_STATE[r.state];
  const Icon = st.icon;
  const detail = r.arrivalAt && (r.state === "booked" || r.state === "cleaning") ? arrivalShort(r.arrivalAt) : st.short;
  const problems = [
    r.openTickets ? `${r.openTickets} open ticket${r.openTickets > 1 ? "s" : ""}` : "",
    r.openRepairs ? r.openRepairs + " open repairs" : "",
    r.deviceIssues ? `${r.deviceIssues} device problem${r.deviceIssues > 1 ? "s" : ""}` : "",
  ].filter(Boolean);
  const tip = [`Room ${r.number}`, st.label, r.arrivalAt ? `guest arriving ${arrivalText(r.arrivalAt)}` : "", ...problems].filter(Boolean).join(" · ");
  return (
    <a
      href={"#/rooms/" + r.number}
      data-floor={r.floor}
      data-idx={idx}
      title={tip}
      aria-label={tip}
      aria-current={selected ? "true" : undefined}
      className={cx(
        "room relative flex min-h-16.5 flex-col justify-between rounded-lg border-2 px-2 pt-1.5 pb-1 text-fg no-underline transition",
        "hover:-translate-y-0.5 hover:shadow-lg hover:shadow-black/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg",
        r.status, r.state, st.tile,
        selected && "sel ring-2 ring-fg ring-offset-2 ring-offset-panel",
        dim && "opacity-25 hover:opacity-70",
      )}
    >
      <span className="flex items-start justify-between gap-1">
        <b className="text-[15px] leading-tight tabular-nums">{r.number}</b>
        <Icon className={cx("mt-0.5 size-4 shrink-0", st.text)} aria-hidden />
      </span>
      <small className={cx("block truncate text-[10.5px] leading-tight font-medium", r.state === "occupied" ? "text-fg/80" : st.text)}>{detail}</small>
      {(r.openTickets > 0 || r.openRepairs > 0 || r.deviceIssues > 0) && (
        <span className="absolute -top-1.5 -right-1.5 flex gap-0.5" aria-hidden>
          {r.openTickets > 0 && <span className="grid size-4.5 place-items-center rounded-full bg-red text-[10px] font-bold text-white ring-2 ring-panel">{r.openTickets}</span>}
          {r.openRepairs > 0 && <span className="rounded bg-amber px-1 text-xs text-ink">Repair</span>}
          {r.deviceIssues > 0 && <span className="grid size-4.5 place-items-center rounded-full bg-amber text-[10px] font-bold text-ink ring-2 ring-panel">!</span>}
        </span>
      )}
    </a>
  );
}

function GridSkeleton() {
  return (
    <div className="animate-pulse space-y-5">
      {[1, 2, 3, 4].map((fl) => (
        <div key={fl}>
          <div className="mb-2.5 h-3 w-16 rounded bg-edge/[0.06]" />
          <div className="grid grid-cols-5 xl:grid-cols-10 gap-2">{Array.from({ length: 10 }, (_, i) => <div key={i} className="h-16.5 rounded-lg bg-edge/[0.06]" />)}</div>
        </div>
      ))}
    </div>
  );
}
