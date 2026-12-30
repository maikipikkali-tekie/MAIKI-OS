// Front office's list of guests' requests (longer stay, room change, visitor pass), to accept or decline.
import { get, post, errText } from "../../api/client";
import { useAsync } from "../../hooks";
import { AsyncButton } from "../../components/ui";
import { useToast } from "../../components/toast";

type Row = { id: string; kind: string; detail: string; number: string; status: string; stay_status: string; created_at: string; admitted_at: string | null };
export function DeskRequests({ pid }: { pid: string }) {
  const url = "/v1/properties/" + pid + "/desk";
  const toast = useToast();
  const queue = useAsync(() => get<{ rows: Row[] }>(url), [pid], { refreshOnFocus: true, live: (e) => e.type === "room" && e.propertyId === pid });
  async function resolve(id: string, status: string) {
    if (status === "inside" && !window.confirm("Have you verified the visitor in person and confirmed the host’s consent?")) return;
    try {
      await post(url, { id, status, verified: status === "inside" });
    } catch (e) {
      toast(errText(e), true);
    }
    queue.reload();
  }
  if (queue.error) return <button onClick={queue.reload}>Reception unavailable · Retry</button>;
  if (!queue.data?.rows.length) return null;
  return (
    <details className="my-3 rounded-xl border border-edge/15 p-4 text-sm">
      <summary className="cursor-pointer font-semibold">
        Reception · {queue.data.rows.length} open · {queue.data.rows.filter((r) => r.status === "inside").length} visitors inside
      </summary>
      {queue.data.rows.map((r) => (
        <div className="mt-3 flex flex-wrap items-center gap-2" key={r.id}>
          <span className="mr-auto break-words">
            Room {r.number} · {r.kind} · {r.detail} · {r.status} ·{" "}
            {new Date(r.admitted_at || r.created_at).toLocaleString("en-KE", { timeZone: "Africa/Nairobi" })} EAT
          </span>
          {r.status === "inside" ? (
            <AsyncButton size="sm" onClick={() => resolve(r.id, "left")}>
              Record exit
            </AsyncButton>
          ) : (
            <>
              {r.stay_status !== "in_house" ? (
                <span>Stay ended</span>
              ) : r.kind === "visitor" ? (
                <AsyncButton size="sm" onClick={() => resolve(r.id, "inside")}>
                  Verify and admit
                </AsyncButton>
              ) : (
                <AsyncButton size="sm" onClick={() => resolve(r.id, "handled")}>
                  Mark handled after updating stay
                </AsyncButton>
              )}
              <AsyncButton size="sm" variant="ghost" onClick={() => resolve(r.id, "declined")}>
                Decline
              </AsyncButton>
            </>
          )}
        </div>
      ))}
    </details>
  );
}
