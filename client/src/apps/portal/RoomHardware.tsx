// Room hardware: what in-room devices report (locks, meters, sensors) and the key-card jobs left by check-ins and
// check-outs. Front office confirms a key job by checking the room and the action before it is marked done.
import { useEffect, useState } from "react";
import { errText, get, post } from "../../api/client";
import { AsyncButton, Card } from "../../components/ui";
import { useToast } from "../../components/toast";
import { useAsync, useNow } from "../../hooks";
import { eat } from "../../lib/format";
import { usePortal } from "./context";

type Device = { kind: string; status: string; at?: string | null; kw?: number; kwhToday?: number; locked?: boolean; batteryPct?: number };
export type HardwareRow = { number: string; units: string[]; occupied: number; vacant: boolean; highLoad?: boolean; devices: Device[] };
type Task = { id: string; operation: "issue" | "revoke"; stay_id: string; physical_room: string; number: string; created_at: string };
type Snapshot = { configured: boolean; rows: HardwareRow[]; tasks: Task[] };
const labels: Record<string, string> = { meter: "Electricity", smart_lock: "Door lock", wifi_ap: "Wi-Fi", tv: "TV" };
const kw = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 3 }) + " kW";

export function useHardware(pid: string) {
  const data = useAsync(() => get<Snapshot>("/v1/properties/" + pid + "/room-hardware"), [pid], {
    refreshOnFocus: true,
    live: (e) => e.type === "room" && e.propertyId === pid,
  });
  const now = useNow(5000);
  const poll = data.data?.configured || !!data.error;
  useEffect(() => {
    if (!poll) return;
    const id = window.setInterval(() => {
      if (!document.hidden) data.reload();
    }, 15000);
    return () => window.clearInterval(id);
  }, [data.reload, poll]);
  const rows = (data.data?.rows ?? []).map((r) => {
    const devices = r.devices.map((d) =>
      data.error
        ? { kind: d.kind, status: "unavailable", at: d.at }
        : d.at && now - Date.parse(d.at) >= 120000
          ? { kind: d.kind, status: "stale", at: d.at }
          : d,
    );
    return { ...r, devices, highLoad: r.highLoad && devices.some((d) => d.kw != null) };
  });
  return { ...data, rows };
}

export function HardwareReadings({ row }: { row: HardwareRow }) {
  return (
    <div className="space-y-1.5 text-sm">
      {row.devices.map((d) => (
        <div key={d.kind}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <b>{labels[d.kind]}</b>
            <span className={d.status === "online" ? "text-aqua" : "text-amber"}>
              {d.status.replace("_", " ")}
              {d.kw != null && " · " + kw(d.kw)}
              {d.kwhToday != null && " · " + d.kwhToday + " kWh today"}
              {d.batteryPct != null && " · " + d.batteryPct + "% battery"}
              {d.locked != null && (d.locked ? " · locked" : " · unlocked")}
            </span>
          </div>
          {d.at && <p className="text-xs text-mute">Reading · {eat(d.at)} EAT</p>}
        </div>
      ))}
      {row.highLoad && <p className="font-semibold text-amber">High load in a vacant room. Verify occupancy and inspect equipment.</p>}
    </div>
  );
}

export function HardwarePanel({ source, meters = false }: { source: ReturnType<typeof useHardware>; meters?: boolean }) {
  const { pid, can } = usePortal();
  const toast = useToast();
  const [issues, setIssues] = useState(false);
  const [query, setQuery] = useState("");
  const tasks = meters ? [] : (source.data?.tasks ?? []);
  const rows = meters ? source.rows.map((r) => ({ ...r, devices: r.devices.filter((d) => d.kind === "meter") })).filter((r) => r.devices.length) : source.rows;
  if (!rows.length && !tasks.length && !source.error) {
    if (!meters && source.data && !source.data.configured && can("property.setup"))
      return (
        <details className="mb-4 rounded-xl border border-edge/15 p-3 text-sm">
          <summary className="cursor-pointer font-semibold">Room monitoring · no gateway connected</summary>
          <p className="mt-2 text-mute">
            Ask the installer to map meter and lock IDs to physical rooms in MAIKI_ROOM_SITES on the property server. Registering a device in setup does not
            verify connectivity.
          </p>
        </details>
      );
    return null;
  }
  const needsReview = (r: HardwareRow) => r.highLoad || r.devices.some((d) => d.status !== "online");
  const shown = rows.filter((r) => (!issues || needsReview(r)) && r.number.toLowerCase().includes(query.trim().toLowerCase()));
  const measured = rows.flatMap((r) => r.devices.filter((d) => d.kw != null));
  return (
    <Card className="mb-4 space-y-3 p-4">
      {source.error != null && <p className="text-amber">Room gateway status unavailable. Refresh before relying on any readings.</p>}
      {!!tasks.length && (
        <details open>
          <summary className="cursor-pointer font-semibold text-amber">Physical key checks · {tasks.length} pending</summary>
          <p className="my-2 text-xs text-mute">
            Complete each action in the lock system first. Confirm only the named stay’s key. Maiki OS cannot change physical access.
          </p>
          <div className="max-h-56 overflow-auto">
            {tasks.map((task) => (
              <div key={task.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-edge/15 py-2 text-sm">
                <div>
                  <b>
                    {task.operation === "issue" ? "Issue key" : "Revoke key"} · {task.number}
                  </b>{" "}
                  · Door {task.physical_room}
                  <p className="break-all text-xs text-mute">
                    {task.stay_id} · {eat(task.created_at)} EAT
                  </p>
                </div>
                <AsyncButton
                  disabled={!!source.error}
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    try {
                      await post("/v1/properties/" + pid + "/room-hardware/" + task.id + "/complete", {
                        operation: task.operation,
                        number: task.number,
                        confirmed: true,
                      });
                      toast("Key verification recorded");
                    } catch (e) {
                      toast(errText(e), true);
                    } finally {
                      source.reload();
                    }
                  }}
                >
                  {task.operation === "issue" ? "Confirm issued" : "Confirm revoked"}
                </AsyncButton>
              </div>
            ))}
          </div>
        </details>
      )}
      {!!rows.length && (
        <details open={meters}>
          <summary className="cursor-pointer font-semibold">
            {meters ? "Room electricity" : "Room equipment"} · {rows.length} mapped · {rows.filter(needsReview).length} need review
          </summary>
          <p className="mt-2 text-xs text-mute">Read-only · one entry per physical room · refreshed every 15 seconds</p>
          {!!measured.length && (
            <p className="mt-2 font-semibold text-aqua">
              {kw(measured.reduce((n, d) => n + Number(d.kw), 0))} across {measured.length} reporting meters
            </p>
          )}
          <div className="my-3 flex flex-wrap items-center gap-3 text-sm">
            <input
              className="rounded-lg border border-edge/20 bg-panel p-2"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filter physical rooms"
              placeholder="Physical room"
            />
            <label>
              <input type="checkbox" checked={issues} onChange={(e) => setIssues(e.target.checked)} /> Needs review
            </label>
          </div>
          <div className="grid max-h-96 gap-3 overflow-auto md:grid-cols-2">
            {shown.map((r) => (
              <div className="space-y-2 rounded-xl border border-edge/15 p-3" key={r.number}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <b>Room {r.number}</b>
                  <span className="text-xs text-mute">
                    {!r.units.length ? "Check mapping" : r.vacant ? "Vacant" : r.occupied + " of " + r.units.length + " units occupied"}
                  </span>
                </div>
                <HardwareReadings row={r} />
              </div>
            ))}
            {!shown.length && <p>No matching rooms.</p>}
          </div>
        </details>
      )}
    </Card>
  );
}

export function RoomMeters({ pid }: { pid: string }) {
  const source = useHardware(pid);
  return <HardwarePanel source={source} meters />;
}
