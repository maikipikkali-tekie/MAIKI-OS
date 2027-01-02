// Guests (Rooms → Guests): the property's guest book, for long stays, tenants and staff housing as much as a night.
// Paste or type an intake list, keep each guest's profile, book rooms for chosen dates (one guest or a whole group),
// and run the waiting list by dates. The API and stored table keep the older name "residents".
// Names and contact details are sealed on the server; every change is audited there.
import { useState } from "react";
import { errText, get, post } from "../../api/client";
import type { RoomBoard } from "../../api/types";
import { useAsync } from "../../hooks";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Loading } from "../../components/ui";
import { download } from "../../components/charts";
import { defaultDepartureInput, fromNairobiInput } from "../../lib/format";
import { usePortal } from "./context";

const field = "mt-1 w-full rounded-lg border border-edge/20 bg-panel px-3 py-2 text-sm text-fg";
const panel = "space-y-3 rounded-xl border border-edge/15 p-3 text-sm";
// No programme or institution: only what a stay needs. A list made with the old five-column template still imports
// (its programme column is dropped here and never sent).
const columns = ["reference", "name", "phone", "email"] as const;
const OLD_HEADER = "reference,name,programme,phone,email";
type Profile = Record<(typeof columns)[number], string>;
type Person = Profile & { id: string; revision: number };
type Directory = { rows: Pick<Person, "id" | "name" | "reference">[]; total: number };
type History = {
  id: string;
  number: string;
  status: string;
  arrival_at: string | null;
  departure_at: string | null;
  checked_in_at: string | null;
  checked_out_at: string | null;
};
type Review = Partial<Profile> & { row: number; error?: string };
const labels = { reference: "Guest reference", name: "Full name", phone: "Phone", email: "Email" };
const blank: Profile = { name: "", reference: "", phone: "", email: "" };
const when = (v: string | null) =>
  v ? new Date(v).toLocaleString("en-GB", { timeZone: "Africa/Nairobi", dateStyle: "medium", timeStyle: "short" }) : "Unscheduled";

function parseIntake(text: string): Profile[] {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim());
  const header = lines
    .shift()
    ?.split(",")
    .map((s) =>
      s
        .trim()
        .replace(/^"(.*)"$/, "$1")
        .toLowerCase(),
    )
    .join(",");
  const old = header === OLD_HEADER;
  if (!old && header !== columns.join(",")) throw Error("Use the template header with all four columns.");
  if (!lines.length || lines.length > 250) throw Error("Choose a CSV with 1–250 records.");
  return lines.map((line, index) => {
    // One record per line. Accept quoted commas and doubled quotation marks.
    const fields: string[] = [];
    let rest = line + ",";
    while (rest) {
      const m = /^(?:"((?:[^"]|"")*)"|([^",]*)),/.exec(rest);
      if (!m) throw Error("Invalid CSV quoting in record " + (index + 1));
      fields.push((m[1] ?? m[2]).replace(/""/g, '"'));
      rest = rest.slice(m[0].length);
    }
    if (old) fields.splice(2, 1);
    if (fields.length !== columns.length) throw Error(`Expected ${old ? "five" : "four"} columns in record ` + (index + 1));
    return Object.fromEntries(columns.map((k, i) => [k, fields[i]])) as Profile;
  });
}

function Intake({ url, done }: { url: string; done: () => void }) {
  const [text, setText] = useState("");
  const [review, setReview] = useState<Review[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (commit: boolean) => {
    setBusy(true);
    setError("");
    try {
      const rows = parseIntake(text);
      if (commit) {
        await post(url, { rows, commit: true });
        done();
      } else setReview((await post<{ review: Review[] }>(url, { rows })).review);
    } catch (e) {
      setError(e instanceof Error ? e.message : errText(e));
      setReview([]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={panel}>
      <p>One guest per row, up to 250 per batch. Include a unique reference and name. Leave optional fields empty. Import creates profiles only.</p>
      <Button size="sm" variant="ghost" onClick={() => download("guest-intake.csv", [[...columns]])}>
        Download CSV template
      </Button>
      <input
        type="file"
        aria-label="Guest CSV"
        disabled={busy}
        className="block max-w-full"
        accept=".csv,text/csv"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setReview([]);
          setText("");
          setError("");
          setBusy(true);
          try {
            if (file.size > 256000) throw Error("Split this file into smaller batches.");
            setText(await file.text());
          } catch (e) {
            setError(errText(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      <textarea
        disabled={busy}
        aria-label="Guest CSV data"
        rows={4}
        className={field}
        placeholder={columns.join(",")}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setReview([]);
          setError("");
        }}
      />
      <AsyncButton size="sm" disabled={busy || !text.trim()} onClick={() => submit(false)}>
        Review records
      </AsyncButton>
      {error && (
        <p role="alert" className="text-red-soft">
          {error}
        </p>
      )}
      {!!review.length && (
        <>
          <div className="max-h-52 overflow-auto">
            {review.map((row) => (
              <p key={row.row} className="border-t border-edge/10 py-1">
                {row.row} · {row.reference} {row.name} <span className={row.error ? "text-amber" : "text-aqua"}>{row.error || "Ready"}</span>
              </p>
            ))}
          </div>
          {review.some((r) => r.error) ? (
            <p>Correct flagged rows and review again. No records saved.</p>
          ) : (
            <AsyncButton disabled={busy} onClick={() => submit(true)}>
              Import {review.length} {review.length === 1 ? "guest" : "guests"}
            </AsyncButton>
          )}
        </>
      )}
    </div>
  );
}

function ProfileForm({ url, person, done }: { url: string; person?: Person; done: (id: string) => void }) {
  const [form, set] = useState<Profile & { revision?: number }>(person ?? blank);
  const toast = useToast();
  return (
    <div className={panel}>
      <div className="grid gap-3 sm:grid-cols-2">
        {columns.map((k) => (
          <label key={k}>
            {labels[k]}
            <input
              className={field}
              disabled={!!person && k === "reference"}
              maxLength={k === "reference" ? 50 : k === "email" ? 160 : k === "phone" ? 32 : 100}
              value={form[k]}
              onChange={(e) => set({ ...form, [k]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <AsyncButton
        disabled={!form.reference.trim() || !form.name.trim()}
        onClick={async () => {
          try {
            if (person) {
              await post(url + "/" + person.id, form);
              done(person.id);
            } else {
              const result = await post<{ ids: string[] }>(url, { rows: [form], commit: true });
              done(result.ids[0]);
            }
          } catch (e) {
            toast(errText(e), true);
          }
        }}
      >
        {person ? "Save profile" : "Register guest"}
      </AsyncButton>
    </div>
  );
}

/** Arrival and departure for a booking or a waiting-list entry, in Nairobi time. Departure may stay empty (not known yet). */
function Dates({ arrive, leave, setArrive, setLeave, prefix = "" }: { arrive: string; leave: string; setArrive: (v: string) => void; setLeave: (v: string) => void; prefix?: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label>
        {prefix}Arrival · Nairobi
        <input className={field} type="datetime-local" value={arrive} onChange={(e) => setArrive(e.target.value)} />
      </label>
      <label>
        {prefix}Departure · Nairobi (optional)
        <input className={field} type="datetime-local" value={leave} onChange={(e) => setLeave(e.target.value)} />
      </label>
    </div>
  );
}
/** The dates as sent to the server: an arrival a little in the past (the form was filled in a while ago) becomes now. */
function datesOut(arrive: string, leave: string) {
  const a = fromNairobiInput(arrive);
  const arrivalAt = a && Date.parse(a) < Date.now() ? new Date().toISOString() : a;
  return { arrivalAt, departureAt: leave ? fromNairobiInput(leave) : null };
}
const datesValid = (arrive: string, leave: string) => {
  const a = fromNairobiInput(arrive);
  if (!a) return false;
  const d = leave ? fromNairobiInput(leave) : null;
  return !leave || (!!d && Date.parse(d) > Math.max(Date.parse(a), Date.now()));
};

function Allocation({ person, board, refresh }: { person: Person; board: RoomBoard; refresh: () => void }) {
  const [preference, prefer] = useState("");
  const { pid } = usePortal();
  const toast = useToast();
  // "Check in now" comes first: the guest is at the desk, so one step checks them in to a clean, free room and links
  // the stay to their profile. "Book a room" reserves for later dates; Rooms checks a booking in when they arrive.
  const [mode, setMode] = useState("check_in");
  const [arrive, setArrive] = useState("");
  const [leave, setLeave] = useState("");
  const [nowLeave, setNowLeave] = useState(defaultDepartureInput);
  const [number, setNumber] = useState("");
  const [stayId, setStay] = useState("");
  const stays = board.stays || [];
  const unlinked = stays.filter((s) => !s.resident_id);
  const linked = unlinked.find((s) => s.id === stayId);
  const unit = board.rooms.find((r) => r.number === (mode === "link_resident" ? linked?.number : number));
  // check in now: rooms that are clean and empty, and free from now until the departure (or open-ended)
  const nowOut = nowLeave ? fromNairobiInput(nowLeave) : null;
  const nowEnd = nowOut ? Date.parse(nowOut) : Infinity;
  const nowOk = !nowLeave || (!!nowOut && nowEnd > Date.now());
  const busyNow = new Set(stays.filter((s) => s.status === "in_house" || ((!s.departure_at || Date.parse(s.departure_at) > Date.now()) && (!s.arrival_at || Date.parse(s.arrival_at) < nowEnd))).map((s) => s.room_id));
  const freeNow = nowOk ? board.rooms.filter((r) => r.status === "vacant" && r.state !== "maintenance" && !busyNow.has(r.id)) : [];
  const datesOk = datesValid(arrive, leave);
  const out = datesOut(arrive, leave);
  const start = Date.parse(out.arrivalAt || "");
  const end = out.departureAt ? Date.parse(out.departureAt) : Infinity;
  const blocked = new Set(
    stays
      .filter((s) => (!s.departure_at || Date.parse(s.departure_at) > start) && (!s.arrival_at || Date.parse(s.checked_in_at || s.arrival_at) < end))
      .map((s) => s.room_id),
  );
  const candidates = datesOk ? board.rooms.filter((r) => r.state !== "maintenance" && !blocked.has(r.id)) : [];
  const valid = mode === "link_resident" ? !!linked : mode === "check_in" ? nowOk && freeNow.includes(unit!) : datesOk && candidates.includes(unit!);
  return (
    <div className={panel}>
      <div className="flex flex-wrap gap-2">
        {[
          ["check_in", "Check in now"],
          ["book", "Book a room"],
          ["link_resident", "Link existing stay"],
        ].map(([key, label]) => (
          <Button
            key={key}
            size="sm"
            variant={mode === key ? "primary" : "ghost"}
            onClick={() => {
              setMode(key);
              setNumber("");
              setStay("");
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      {mode === "check_in" ? (
        <>
          <label>
            Departure · Nairobi (optional)
            <input className={field} type="datetime-local" value={nowLeave} onChange={(e) => { setNowLeave(e.target.value); setNumber(""); }} />
          </label>
          {!nowOk && <p className="text-xs text-amber">Choose a departure in the future, or leave it empty for an open stay (monthly rent).</p>}
          {nowOk && (
            <label>
              Room or bed
              <select aria-label="Room to check in to" className={field} value={number} onChange={(e) => setNumber(e.target.value)}>
                <option value="">{freeNow.length ? "Select a clean, empty room" : "No clean, empty room is free for these dates"}</option>
                {freeNow.map((r) => (
                  <option key={r.id} value={r.number}>
                    {r.number} · {r.typeName}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="text-xs text-mute">Checks {person.name} in now and links the stay to this profile. Rooms waiting for cleaning are not listed.</p>
        </>
      ) : mode === "link_resident" ? (
        <>
          <label>
            Unlinked reservation or current stay
            <select className={field} value={stayId} onChange={(e) => setStay(e.target.value)}>
              <option value="">Choose a stay</option>
              {unlinked.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.number} · {s.resident || s.id} · {when(s.checked_in_at || s.arrival_at)}
                </option>
              ))}
            </select>
          </label>
          {linked && (
            <p className="text-amber">
              Verify the identity for {linked.id}. Linking replaces the displayed guest name with {person.name} and cannot be undone here.
            </p>
          )}
        </>
      ) : (
        <>
          <Dates arrive={arrive} leave={leave} setArrive={(v) => { setArrive(v); setNumber(""); }} setLeave={(v) => { setLeave(v); setNumber(""); }} />
          {datesOk && (
            <details>
              <summary className="cursor-pointer">Join the waiting list for these dates</summary>
              <p>No room is reserved. Booking the guest for these dates removes the entry.</p>
              <input
                className={field}
                aria-label="Room preference"
                placeholder="Optional room or floor preference"
                maxLength={120}
                value={preference}
                onChange={(e) => prefer(e.target.value)}
              />
              <AsyncButton
                size="sm"
                onClick={async () => {
                  try {
                    await post("/v1/properties/" + pid + "/residents/waitlist", { action: "join", residentId: person.id, ...out, preference });
                    prefer("");
                    toast("Added to waiting list");
                  } catch (e) {
                    toast(errText(e), true);
                  }
                }}
              >
                Add to waiting list
              </AsyncButton>
            </details>
          )}
          {datesOk && (
            <>
              <label>
                Room or bed
                <select aria-label="Room or bed" className={field} value={number} onChange={(e) => setNumber(e.target.value)}>
                  <option value="">{candidates.length ? "Select available unit" : "No available units"}</option>
                  {candidates.map((r) => (
                    <option key={r.id} value={r.number}>
                      {r.number} · {r.typeName} · {r.state}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-xs text-mute">
                Creates a reservation for one guest. Complete check-in in Rooms, and use Extend on the room to lengthen a stay.
              </p>
            </>
          )}
          {!arrive && <p className="text-xs text-mute">Choose the arrival to see the free rooms and beds.</p>}
        </>
      )}
      <AsyncButton
        disabled={!valid || !unit}
        onClick={async () => {
          if (!unit) return;
          try {
            await post("/v1/properties/" + pid + "/rooms/" + encodeURIComponent(unit.number) + "/action", {
              action: mode,
              revision: unit.revision,
              residentId: person.id,
              ...(mode === "check_in" ? { walkIn: true, departureAt: nowOut } : mode === "book" ? datesOut(arrive, leave) : { stayId: linked?.id }),
            });
            toast(mode === "check_in" ? `${person.name} checked in to ${unit.number}` : mode === "book" ? "Reservation confirmed" : "Stay linked");
            setNumber("");
            setStay("");
            refresh();
          } catch (e) {
            toast(errText(e), true);
            refresh();
          }
        }}
      >
        {mode === "check_in" ? "Confirm check-in" : mode === "book" ? "Confirm booking" : "Confirm link"}
      </AsyncButton>
    </div>
  );
}

function Profile({ url, id, board, refresh }: { url: string; id: string; board: RoomBoard; refresh: () => void }) {
  const [editing, setEditing] = useState(false);
  const { pid } = usePortal();
  const info = useAsync(() => get<{ resident: Person; stays: History[] }>(url + "/" + id), [url, id], {
    refreshOnFocus: true,
    live: (e) => e.type === "room" && e.propertyId === pid,
  });
  if (info.error) return <p role="alert">{errText(info.error)}</p>;
  if (!info.data) return <Loading />;
  const { resident, stays } = info.data;
  const reload = () => {
    info.reload();
    refresh();
  };
  return (
    <div className="min-w-0 space-y-3 text-sm">
      <div className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <b>
            {resident.name} · {resident.reference}
          </b>
          <Button size="sm" variant="ghost" onClick={() => setEditing(!editing)}>
            {editing ? "Cancel" : "Edit profile"}
          </Button>
        </div>
        {editing ? (
          <ProfileForm
            person={resident}
            url={url}
            done={() => {
              setEditing(false);
              reload();
            }}
          />
        ) : (
          <p className="break-words text-mute">{[resident.phone, resident.email].filter(Boolean).join(" · ") || "No contact details"}</p>
        )}
      </div>
      <Allocation person={resident} board={board} refresh={reload} />
      <div className={panel}>
        <b>Accommodation history</b>
        {!stays.length && <p>No linked stays yet.</p>}
        {stays.map((s) => (
          <div key={s.id} className="border-t border-edge/10 pt-2">
            <a className="font-semibold text-aqua underline" href={"#/rooms/" + s.number}>
              Unit {s.number}
            </a>{" "}
            · {s.status.replaceAll("_", " ")}
            <p>
              {when(s.checked_in_at || s.arrival_at)} → {when(s.checked_out_at || s.departure_at)}
            </p>
            <small>{s.id}</small>
          </div>
        ))}
      </div>
    </div>
  );
}

function GroupBooking({ url, refresh }: { url: string; refresh: () => void }) {
  const [arrive, setArrive] = useState("");
  const [leave, setLeave] = useState("");
  const [text, edit] = useState("");
  const [review, show] = useState<{ number: string; reference: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  async function submit(commit: boolean) {
    setBusy(true);
    try {
      const rows = text
        .trim()
        .split(/\r?\n/)
        .map((line) => {
          const parts = line.split(/[,\t]/).map((x) => x.trim());
          if (parts.length !== 2) throw new Error("Use two columns per line");
          return { reference: parts[0], number: parts[1] };
        });
      const data = await post<{ review: typeof review }>(url + "/allocate", { ...datesOut(arrive, leave), rows, commit });
      if (commit) {
        toast("Reserved " + data.review.length + " places");
        edit("");
        show([]);
        refresh();
      } else show(data.review);
    } catch (e) {
      show([]);
      toast(errText(e), true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={panel}>
      <p>Book a whole group for the same dates: a team, a wedding party, a company block or staff housing.</p>
      <Dates prefix="Group " arrive={arrive} leave={leave} setArrive={(v) => { setArrive(v); show([]); }} setLeave={(v) => { setLeave(v); show([]); }} />
      <label className="block">
        Paste up to 100 registered guest references and room or bed numbers. Use two spreadsheet columns without headings.
        <textarea
          className={field}
          rows={5}
          disabled={busy}
          value={text}
          placeholder="RES-123,599B"
          onChange={(e) => {
            edit(e.target.value);
            show([]);
          }}
        />
      </label>
      {review.map((r) => (
        <p key={r.number}>
          {r.number} · {r.name} ({r.reference})
        </p>
      ))}
      <AsyncButton disabled={busy || !datesValid(arrive, leave) || !text.trim()} onClick={() => submit(!!review.length)}>
        {review.length ? "Reserve " + review.length + (review.length === 1 ? " place" : " places") : "Preview allocations"}
      </AsyncButton>
    </section>
  );
}
function Waitlist({ pid, open }: { pid: string; open: (id: string) => void }) {
  type Entry = { id: string; resident_id: string; arrival_at: string; departure_at: string | null; reference: string; name: string; preference: string; created_at: string };
  const url = "/v1/properties/" + pid + "/residents/waitlist";
  const toast = useToast();
  const list = useAsync(() => get<{ rows: Entry[] }>(url), [url], { refreshOnFocus: true, live: (e) => e.propertyId === pid && e.type === "room" });
  if (list.error) return <p role="alert">{errText(list.error)}</p>;
  if (!list.data) return <Loading />;
  return (
    <div className={panel}>
      <p>{list.data.rows.length} waiting for a room, oldest first. Open a guest to see what is free for their dates and book it.</p>
      {list.data.rows.map((r) => (
        <div key={r.id} className="waitlist-entry flex flex-wrap items-center gap-3">
          <button className="mr-auto text-left" onClick={() => open(r.resident_id)}>
            <b className="text-aqua">
              {r.name} · {r.reference}
            </b>
            <br />
            {when(r.arrival_at)} → {r.departure_at ? when(r.departure_at) : "open"} · {r.preference || "No preference"} · waiting since {when(r.created_at)}
          </button>
          <AsyncButton
            size="sm"
            variant="ghost"
            onClick={async () => {
              if (!window.confirm("Take " + r.name + " off the waiting list?")) return;
              try {
                await post(url, { action: "withdraw", id: r.id });
                list.reload();
              } catch (e) {
                toast(errText(e), true);
              }
            }}
          >
            Withdraw
          </AsyncButton>
        </div>
      ))}
    </div>
  );
}
export function Residents({ board, refresh }: { board: RoomBoard; refresh: () => void }) {
  const { pid } = usePortal();
  const url = "/v1/properties/" + pid + "/residents";
  const toast = useToast();
  const [view, setView] = useState("Directory");
  const [id, select] = useState("");
  const [q, search] = useState("");
  const [offset, page] = useState(0);
  const list = useAsync(() => get<Directory>(url + "?q=" + encodeURIComponent(q) + "&offset=" + offset), [url, q, offset], { refreshOnFocus: true });
  const data = list.data;
  const done = (rid = "") => {
    select(rid);
    search("");
    page(0);
    setView("Directory");
    list.reload();
    toast(rid ? "Profile registered" : "Import complete");
  };
  return (
    <div className="mt-4 space-y-3 border-t border-edge/15 pt-3">
      <div className="flex flex-wrap gap-2">
        {["Directory", "Add guest", "Import CSV", "Group booking", "Waiting list"].map((k) => (
          <Button key={k} size="sm" variant={view === k ? "primary" : "ghost"} onClick={() => setView(k)}>
            {k}
          </Button>
        ))}
      </div>
      {list.error != null && <p role="alert">{errText(list.error)}</p>}
      {view === "Waiting list" && (
        <Waitlist
          pid={pid}
          open={(rid) => {
            select(rid);
            setView("Directory");
          }}
        />
      )}
      {view === "Group booking" && <GroupBooking url={url} refresh={refresh} />}
      {view === "Add guest" && <ProfileForm url={url} done={done} />}
      {view === "Import CSV" && <Intake url={url} done={() => done()} />}
      {view === "Directory" && (
        <div className="grid gap-4 lg:grid-cols-[minmax(16rem,1fr)_2fr]">
          <div className="min-w-0 space-y-2">
            <input
              className={field}
              aria-label="Search guest directory"
              placeholder="Search name or reference"
              maxLength={100}
              value={q}
              onChange={(e) => {
                search(e.target.value);
                page(0);
                select("");
              }}
            />
            {data && <p className="text-xs text-mute">{data.total} matching guests</p>}
            <div className="max-h-96 overflow-auto">
              {data?.rows.map((r) => (
                <button
                  key={r.id}
                  aria-pressed={r.id === id}
                  className="block w-full rounded-lg p-2 text-left text-sm hover:bg-panel aria-pressed:bg-aqua/10"
                  onClick={() => select(r.id)}
                >
                  <b>{r.name}</b>
                  <br />
                  <span className="text-xs text-mute">
                    {r.reference}
                  </span>
                </button>
              ))}
            </div>
            {data && data.total > 50 && (
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" disabled={!offset} onClick={() => page(offset - 50)}>
                  Previous
                </Button>
                <Button size="sm" variant="ghost" disabled={offset + 50 >= data.total} onClick={() => page(offset + 50)}>
                  Next
                </Button>
              </div>
            )}
          </div>
          {id ? (
            <Profile
              key={id}
              url={url}
              id={id}
              board={board}
              refresh={() => {
                refresh();
                list.reload();
              }}
            />
          ) : (
            <p className={panel}>Select a guest to see their history, book a room or bed, or link a stay.</p>
          )}
        </div>
      )}
    </div>
  );
}
