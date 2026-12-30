// Raise a ticket: staff report a problem in a room or facility; the service desk is told at once.
import { useState, type FormEvent } from "react";
import { errText, post } from "../../api/client";
import type { Category, Priority, Ticket } from "../../api/types";
import { useToast } from "../../components/toast";
import { Button, Card, Input, Label, LinkButton, PageHeader, PriorityPill, Select, Textarea } from "../../components/ui";
import { CAT, PRIORITY_INFO } from "../../lib/labels";
import { cx } from "../../lib/format";
import { usePortal } from "./context";

const PRIORITY_ORDER: Priority[] = ["P4", "P3", "P2", "P1"];

export function RaisePage({ room: roomParam }: { room: string }) {
  const { isSupport, fac, pid, can } = usePortal();
  const toast = useToast();
  const privileged = can("tickets.urgent") || isSupport;
  const [category, setCategory] = useState<Category>("network");
  const [where, setWhere] = useState(roomParam ? "room" : "");
  const [room, setRoom] = useState(roomParam);
  const [priority, setPriority] = useState<Priority>("P3");
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, string> = { category, priority, title, description: desc };
    if (where === "room") body.roomNumber = room.trim();
    else if (where.startsWith("fac:")) body.facilityId = where.slice(4);
    setBusy(true);
    try {
      const r = await post<{ ticket: Ticket }>(`/v1/properties/${pid}/tickets`, body);
      toast("Ticket " + r.ticket.number + " raised");
      location.hash = "#/ticket/" + r.ticket.id;
    } catch (x) {
      toast(errText(x), true);
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader eyebrow="Support" title="Raise a ticket" sub="The service desk is notified straight away." />
      <Card className="max-w-2xl p-6">
        <form onSubmit={submit}>
          <h2 className="text-lg font-semibold">Report a problem</h2>
          <div className="grid gap-x-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="r-cat">What is affected?</Label>
              <Select id="r-cat" value={category} onChange={(e) => setCategory(e.target.value as Category)}>
                {Object.entries(CAT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </div>
            <div>
              <Label htmlFor="r-where">Where?</Label>
              <Select id="r-where" value={where} onChange={(e) => setWhere(e.target.value)}>
                <option value="">Whole property / not sure</option>
                <option value="room">A guest room</option>
                {Object.values(fac).map((f) => <option key={f.id} value={"fac:" + f.id}>{f.name}</option>)}
              </Select>
            </div>
          </div>
          {where === "room" && (
            <>
              <Label htmlFor="r-room">Room number</Label>
              <Input id="r-room" placeholder="Room number, e.g. 204" inputMode="numeric" value={room} onChange={(e) => setRoom(e.target.value)} />
            </>
          )}
          <Label htmlFor="r-pri">How urgent?</Label>
          <div id="r-pri" role="radiogroup" aria-label="How urgent?" className="priority-picker grid gap-2 sm:grid-cols-2">
            {PRIORITY_ORDER.map((k) => {
              const i = PRIORITY_INFO[k];
              const locked = k === "P1" && !privileged;
              const on = priority === k;
              return (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  data-priority={k}
                  disabled={locked}
                  onClick={() => setPriority(k)}
                  className={cx(
                    "rounded-xl border p-3 text-left transition",
                    on ? "border-aqua bg-aqua/10 ring-1 ring-aqua/60" : "border-edge/10 bg-edge/[0.02] hover:border-edge/25",
                    locked ? "cursor-not-allowed opacity-55" : "cursor-pointer",
                  )}
                >
                  <span className="flex items-center justify-between gap-2"><PriorityPill p={k} /><span className="text-[11px] text-mute">reply {i.reply} · fix {i.fix}</span></span>
                  <span className="mt-1.5 block text-sm font-semibold">{i.meaning}</span>
                  <span className="mt-0.5 block text-xs text-mute">e.g. {i.examples}</span>
                  {locked && <span className="mt-1 block text-xs text-amber">Managers and the service desk set Critical. Choose High; the desk will raise it if needed.</span>}
                </button>
              );
            })}
          </div>
          <Label htmlFor="r-title">Short summary</Label>
          <Input id="r-title" placeholder="e.g. Wi-Fi down in room 204" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
          <Label htmlFor="r-desc">Details</Label>
          <Textarea id="r-desc" placeholder="What did you see? What have you tried? (Never write passwords, PINs or ID numbers.)" value={desc} onChange={(e) => setDesc(e.target.value)} />
          <div className="mt-5 flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>Submit ticket</Button>
            <LinkButton href="#/support" variant="ghost">Cancel</LinkButton>
          </div>
        </form>
      </Card>
    </>
  );
}
