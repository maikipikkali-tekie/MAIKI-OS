// The guest's page on their own phone. No account: reception gives a code for the stay.
// Shows only their own room, the facilities meant for guests, and lets them report problems.
import { useCallback, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AirVent, Cast, Bath, BedDouble, Check, Clapperboard, ChevronDown, ChevronUp, CircleCheck, CircleDot, Clock, Compass, ConciergeBell, Copy, DoorOpen, GlassWater, Hourglass, KeyRound, LifeBuoy, Lightbulb, LogOut, MapPin, Pause, Play, Square, MessageCircle, MessageCircleQuestion, Send, ShowerHead, Sparkles, Star, Tag, Tv, UtensilsCrossed, Volume2, VolumeX, Wifi, Wrench } from "lucide-react";
import { errText, get, getToken, isApiError, post, setToken } from "../../api/client";
import type { CastInfo, Facility, GuestCategory, GuestRequestKind, GuestRoomDetail, GuestStatus, GuestStay, GuestTicket, GuestTv, WatchList } from "../../api/types";
import { Watch } from "../../components/watch";
import { CAST_APPS, wifiQrText } from "../../components/cast";
import { QrCode } from "../../components/qr";
import { useToast, useToastClearance } from "../../components/toast";
import { AsyncButton, Brand, Button, Chip, FactGrid, IconTile, Input, Label, Loading, OpenBadge, SectionTitle, Textarea, hoursText, type TileTone } from "../../components/ui";
import { ThemeButton } from "../../components/theme";
import { OrderTab } from "./OrderTab";
import { useAsync, useKeepAlive, useSignedOut } from "../../hooks";
import { ago, cx } from "../../lib/format";
import { loadJson, removeKey, saveJson } from "../../lib/storage";
import { priceText } from "../../lib/labels";
import { SurfaceWaves, Underwater } from "../../components/underwater";
import { PhotoAttach, TicketPhoto } from "../../components/photo";
import { ClockLine } from "../../components/clock";
import { t, useLang } from "../../i18n";
import { LangButton } from "../../components/lang";

const KEY = "maiki.guest";
// Reception requests as the guest reads them (the API sends the codes).
const DESK_KIND: Record<string, string> = { extension: "Later checkout", transfer: "Room change", visitor: "Expected visitor" };
const DESK_STATUS: Record<string, string> = { pending: "Waiting for reception", inside: "Visitor is in", handled: "Done", declined: "Declined", left: "Visitor has left" };
interface GuestSession { pid: string; room: string }
type Tab = "room" | "order" | "watch" | "info" | "help";

// Tap what's wrong: each tile files the right kind of ticket with a ready-made title (typing is optional).
interface Problem { key: string; cat: GuestCategory; label: string; title: string; Icon: typeof Wifi; tone: TileTone }
const PROBLEMS: Problem[] = [
  { key: "wifi", cat: "network", label: "Wi-Fi / internet", title: "Wi-Fi not working", Icon: Wifi, tone: "aqua" },
  { key: "tv", cat: "tv_media", label: "TV", title: "TV not working", Icon: Tv, tone: "violet" },
  { key: "ac", cat: "other", label: "Air conditioning", title: "Air conditioning not working", Icon: AirVent, tone: "teal" },
  { key: "water", cat: "other", label: "Water / shower", title: "Problem with the water or shower", Icon: ShowerHead, tone: "aqua" },
  { key: "power", cat: "power", label: "Lights / power", title: "Lights or power not working", Icon: Lightbulb, tone: "gold" },
  { key: "door", cat: "access", label: "Door / lock", title: "Problem with the door or lock", Icon: KeyRound, tone: "amber" },
  { key: "other", cat: "other", label: "Something else", title: "", Icon: Wrench, tone: "mute" },
];
const REQUEST_ICONS: Record<GuestRequestKind, typeof Wifi> = { towels: Bath, cleaning: Sparkles, toiletries: ShowerHead, water: GlassWater };
const GSTATUS: Record<GuestStatus, [string, string, typeof Wifi, TileTone]> = {
  received: ["We got your message", "text-teal", CircleDot, "teal"],
  in_progress: ["We're on it", "text-teal", Wrench, "aqua"],
  needs_reply: ["We need a reply from you", "text-amber", MessageCircleQuestion, "amber"],
  resolved: ["Fixed. Please confirm", "text-green", CircleCheck, "green"],
  closed: ["Closed", "text-mute", Check, "mute"],
  cancelled: ["Cancelled", "text-mute", Hourglass, "mute"],
};
const TAB_ICON = { room: BedDouble, order: UtensilsCrossed, watch: Clapperboard, info: Compass, help: LifeBuoy } as const;

export function GuestApp() {
  const [session, setSession] = useState<GuestSession | null>(() => (getToken() ? loadJson<GuestSession | null>(KEY, null) : null));
  const [tab, setTab] = useState<Tab>("room");
  const lang = useLang();

  const end = useCallback(() => { setToken(null); removeKey(KEY); setSession(null); }, []);
  useSignedOut(end);
  useKeepAlive(!!session);
  const tabsRef = useRef<HTMLElement>(null);
  useToastClearance(tabsRef); // toasts come up above the phone's tab bar
  // The Order tab shows only where the property links Maiki POS and offers room orders (Phase 36)
  const ordering = useAsync(async () => session ? (await get<{ available: boolean }>("/v1/guest/menu").catch(() => ({ available: false }))).available : false, [session]);
  // The Watch tab shows only where the property lets guests watch its films and series on their phone (TV settings)
  const watch = useAsync(async () => session ? await get<WatchList>("/v1/guest/media/watch").catch(() => null) : null, [session]);
  const tabs = ([["room", t("My room")], ["order", t("Order")], ["watch", t("Watch")], ["info", t("Around the property")], ["help", t("Help")]] as const)
    .filter(([k]) => (k !== "order" || ordering.data) && (k !== "watch" || watch.data));

  if (!session) return <div className="fx"><Underwater bubbles={6} rays /><div className="fixed top-3 right-3 z-40 flex items-center gap-1"><LangButton account={false} /><ThemeButton /></div><Entry onOpen={(s) => { saveJson(KEY, s); setSession(s); }} /></div>;

  return (
    <div className="fx">
    <Underwater bubbles={6} rays />
    <div className="guest-app relative z-10 min-h-screen pt-10">
      <SurfaceWaves height={40} />
      <header className="glass-strong sticky top-10 z-20 flex items-center justify-between gap-3 border-b px-4 py-3">
        <b className="text-[17px] whitespace-nowrap">{t("Your stay")}</b>
        <span className="inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap text-mute"><ClockLine seconds={false} className="mr-1.5 hidden text-fg/80 min-[430px]:inline" /><IconTile icon={DoorOpen} tone="gold" size="sm" />{t("Room {n}", { n: session.room })}<LangButton account={false} className="ml-1" /><ThemeButton className="ml-1.5 size-8" /></span>
      </header>
      <div key={lang} className={cx("wrap mx-auto px-4 pt-3 pb-[calc(var(--guest-tabbar)+2rem)]", tab === "watch" ? "max-w-[1100px]" : "max-w-[560px]")}>
        {/* Phones: a tab bar along the bottom, in thumb reach. Wider screens: a segmented control under the header. */}
        <nav ref={tabsRef} aria-label={t("Your stay")} className="tabs guest-tabs fixed inset-x-0 bottom-0 z-40 grid border-t border-line bg-panel/95 px-1 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] backdrop-blur-md sm:static sm:z-auto sm:mx-auto sm:my-3 sm:max-w-[560px] sm:rounded-full sm:border sm:bg-field sm:p-1 sm:backdrop-blur-none"
          style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
          {tabs.map(([k, label]) => {
            const Icon = TAB_ICON[k];
            return (
              <button key={k} onClick={() => { setTab(k); window.scrollTo({ top: 0 }); }} aria-current={tab === k ? "page" : undefined}
                className={cx("guest-tab flex min-h-14 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11.5px] leading-tight transition-colors sm:min-h-12 sm:flex-row sm:gap-1.5 sm:rounded-full sm:px-3 sm:text-[14px]",
                  tab === k ? "on font-semibold text-gold sm:bg-gold sm:text-ink" : "text-mute hover:text-fg")}>
                <Icon className="size-[22px] shrink-0 sm:size-4" aria-hidden /><span className="line-clamp-2 text-center">{label}</span>
              </button>
            );
          })}
        </nav>
        {tab === "room" && <RoomTab s={session} onExpired={end} />}
        {tab === "order" && ordering.data && <OrderTab onExpired={end} />}
        {tab === "watch" && watch.data && <div className="mt-3"><h2 className="mb-3 font-display text-2xl font-bold">{t("Movies & series")}</h2><Watch titles={watch.data.titles} rating={watch.data.rating} /></div>}
        {tab === "info" && <AroundTab s={session} onExpired={end} />}
        {tab === "help" && <HelpTab onExpired={end} />}
        <p className="mt-8 text-center text-sm">
          <a href="#" className="inline-flex min-h-12 items-center gap-1.5 px-3 text-mute" onClick={(e) => { e.preventDefault(); end(); }}>
            <LogOut className="size-3.5" />{t("Close my session")}
          </a>
        </p>
      </div>
    </div>
    </div>
  );
}

function Entry({ onOpen }: { onOpen: (s: GuestSession) => void }) {
  const qs = new URLSearchParams(location.search);
  const [room, setRoom] = useState(qs.get("r") || "");
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMsg("");
    setBusy(true);
    try {
      const pid = qs.get("p") || "prop_kilimani";
      const r = await post<{ token: string }>("/v1/guest/session", { propertyId: pid, roomNumber: room.trim(), code });
      setToken(r.token);
      onOpen({ pid, room: room.trim() });
    } catch (x) {
      setMsg(isApiError(x) && x.status === 429 ? t("Too many tries. Please ask reception.") : t("That code didn't work. Please check it, or ask reception."));
      codeRef.current?.focus();
    } finally { setBusy(false); }
  };

  return (
    <div className="wrap rise guest-app relative z-10 mx-auto max-w-[440px] px-4 pt-32 pb-10">
      <SurfaceWaves height={96} />
      <form onSubmit={submit} className="sheet glass-strong rounded-3xl border p-6 sm:p-7">
        <div className="flex items-center justify-between gap-3"><Brand label={t("Welcome")} className="text-lg" /><IconTile icon={KeyRound} tone="gold" size="lg" pulse /></div>
        <h1 className="mt-5 font-display text-[1.75rem] leading-tight font-bold">{t("Open your room")}</h1>
        <p className="mt-1 text-[15px] text-mute">{t("Enter your room number and the code reception gave you.")}</p>
        <Label htmlFor="g-room">{t("Room number")}</Label>
        <Input id="g-room" inputMode="numeric" placeholder={t("e.g. 204")} required autoComplete="off" className="min-h-12 text-lg" value={room} onChange={(e) => setRoom(e.target.value)} />
        <Label htmlFor="g-code">{t("Room code")}</Label>
        <Input id="g-code" ref={codeRef} placeholder="XXXX-XXXX" autoCapitalize="characters" required autoComplete="off" className="min-h-14 text-center font-mono text-2xl tracking-[0.2em]" value={code}
          aria-invalid={msg ? true : undefined} aria-describedby={msg ? "g-code-err" : undefined} onChange={(e) => { setCode(e.target.value); if (msg) setMsg(""); }} />
        {msg && <div id="g-code-err" className="err mt-2 text-[14px] text-red-soft" role="alert">{msg}</div>}
        <Button type="submit" size="lg" className="mt-5 w-full" disabled={busy}>{t("Open my room")}</Button>
      </form>
    </div>
  );
}

const Sheet = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cx("sheet glass my-3 rounded-2xl border p-4", className)}>{children}</div>
);

/** Loads guest data; a 401 means the stay's session ended, so go back to the code screen. */
function useGuestData<T>(load: () => Promise<T>, onExpired: () => void, deps: unknown[] = []) {
  return useAsync(async () => {
    try { return await load(); } catch (e) { if (isApiError(e) && e.status === 401) onExpired(); throw e; }
  }, deps);
}

function Failed({ error }: { error: unknown }) {
  return <Sheet><p className="err text-red-soft">{errText(error)}</p></Sheet>;
}

function RoomTab({ s, onExpired }: { s: GuestSession; onExpired: () => void }) {
  const r = useGuestData(() => get<GuestRoomDetail>(`/v1/properties/${s.pid}/rooms/${s.room}`), onExpired);
  if (!r.data) return r.error != null ? <Failed error={r.error} /> : <Loading />;
  const d = r.data;
  const facts: [string, ReactNode][] = [[t("Beds"), d.type.beds], [t("Sleeps"), d.type.maxGuests], [t("Size"), d.type.sizeSqm + " m²"], [t("Floor"), d.room.floor]];
  return (
    <>
      <StayCards onExpired={onExpired} />
      <TvRemote />
      <Sheet>
        <div className="flex items-center gap-3">
          <IconTile icon={BedDouble} tone="gold" size="md" />
          <div className="big text-lg font-bold">{d.type.name}</div>
        </div>
        <p className="mt-2 mb-3 text-sm text-mute">{d.type.description}</p>
        <FactGrid facts={facts} />
      </Sheet>
      <Sheet>
        <SectionTitle>{t("In your room")}</SectionTitle>
        <div className="chips flex flex-wrap gap-1.5">{d.amenities.map((a) => <Chip key={a.code}>{a.label}</Chip>)}</div>
      </Sheet>
    </>
  );
}

/** "Your TV": the guest's phone as the remote for the TV in their room (only when the room has one that allows it). */
function TvRemote() {
  const toast = useToast();
  const r = useAsync(() => get<GuestTv>("/v1/guest/media/tv").catch(() => null), []);
  const [vol, setVol] = useState(60);
  const [on, setOn] = useState<string | null>(null);
  if (!r.data) return null;
  const cast = r.data.cast || null;
  if (!r.data.screens.length) return cast ? <CastCard cast={cast} /> : null;
  const tvOn = r.data.screens.some((x) => x.online);
  const send = async (body: Record<string, unknown>, what?: string) => {
    try { await post("/v1/guest/media/tv", body); if (what) setOn(what); toast(tvOn ? t("Sent to your TV") : t("Your TV seems to be off. Turn it on, then try again."), !tvOn); }
    catch (e) { toast(errText(e), true); }
  };
  return (
    <>
    {cast && <CastCard cast={cast} />}
    <Sheet className="tv-remote space-y-3">
      <SectionTitle className="flex items-center gap-2"><IconTile icon={Tv} tone="violet" size="sm" />{t("Your TV")}</SectionTitle>
      <p className="text-sm text-mute">{t("Use your phone as the TV remote.")}</p>
      <div className="grid grid-cols-3 gap-2">
        <Button variant="ghost" className="tv-prev py-3" aria-label={t("Previous channel")} onClick={() => send({ kind: "prev" })}><ChevronDown className="size-5" /></Button>
        <Button variant="ghost" className="tv-mute py-3" aria-label={t("Sound on or off")} onClick={() => send({ kind: "mute" })}><VolumeX className="size-5" /></Button>
        <Button variant="ghost" className="tv-next py-3" aria-label={t("Next channel")} onClick={() => send({ kind: "next" })}><ChevronUp className="size-5" /></Button>
      </div>
      <label className="flex items-center gap-3 text-sm"><Volume2 className="size-4 text-mute" /><span className="sr-only">{t("Volume")}</span>
        <input type="range" min={0} max={100} step={5} value={vol} className="tv-volume flex-1" aria-label={t("Volume")}
          onChange={(e) => setVol(Number(e.target.value))} onPointerUp={() => send({ kind: "volume", volume: vol })} onKeyUp={() => send({ kind: "volume", volume: vol })} />
        <span className="w-8 text-right tabular-nums text-mute">{vol}</span>
      </label>
      <div className="text-xs font-semibold text-mute">{t("Channels")}</div>
      <div className="grid grid-cols-2 gap-2">
        {r.data.channels.map((c) => (
          <Button key={c.id} variant="ghost" data-channel={c.id} aria-pressed={on === c.id} className={cx("tv-channel justify-start py-3 text-left", on === c.id && "ring-1 ring-gold")} onClick={() => send({ kind: "channel", channelId: c.id }, c.id)}>
            <b className="tabular-nums">{c.number}</b><span className="truncate">{c.name}</span>{c.live && <Chip>{t("Live")}</Chip>}
          </Button>
        ))}
      </div>
      {!!r.data.films?.length && <>
        <div className="text-xs font-semibold text-mute">{t("Films on your TV")}</div>
        <p className="text-xs text-mute">{t("Starts from the beginning, just for you.")}</p>
        <div className="grid grid-cols-3 gap-2">
          <Button variant="ghost" className="tv-film-pause py-2 text-sm" onClick={() => send({ kind: "pause" })}><Pause className="size-4" />{t("Pause")}</Button>
          <Button variant="ghost" className="tv-film-resume py-2 text-sm" onClick={() => send({ kind: "resume" })}><Play className="size-4" />{t("Play")}</Button>
          <Button variant="ghost" className="tv-film-stop py-2 text-sm" onClick={() => send({ kind: "stop" })}><Square className="size-4" />{t("Back to TV")}</Button>
        </div>
        <ul className="tv-films space-y-1.5">
          {r.data.films.map((m) => (
            <li key={m.id} className="flex items-center gap-3 rounded-xl border border-line p-2">
              {m.thumbUrl && <img src={m.thumbUrl} alt="" loading="lazy" decoding="async" className="aspect-video w-20 shrink-0 rounded-lg bg-field object-cover" onError={(e) => { e.currentTarget.hidden = true; }} />}
              <span className="min-w-0 flex-1"><span className="block truncate font-medium">{m.title}</span>
                <span className="block truncate text-xs text-mute">{[m.kind === "episode" && m.series ? `${m.series}${m.season ? ` S${m.season}` : ""}${m.episode ? `E${m.episode}` : ""}` : "", m.genre, m.year, m.durationSec ? `${Math.round(m.durationSec / 60)} min` : ""].filter(Boolean).join(" · ")}</span></span>
              <Button variant="ghost" data-film={m.id} aria-pressed={on === m.id} className={cx("tv-film-play shrink-0 py-2", on === m.id && "ring-1 ring-gold")} aria-label={`${t("Play on the TV")}: ${m.title}`} onClick={() => send({ kind: "film", mediaId: m.id }, m.id)}><Play className="size-4" /></Button>
            </li>
          ))}
        </ul>
      </>}
    </Sheet>
    </>
  );
}

/**
 * "Watch your own apps": cast from the guest's own phone to the room TV. The Wi-Fi key is the room's own for this
 * stay (only this room's TV shows in the Cast list) and stops working at check-out.
 */
function CastCard({ cast }: { cast: CastInfo }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const [qr, setQr] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(cast.wifi.password); setCopied(true); window.setTimeout(() => setCopied(false), 2000); } catch { toast(t("Couldn't copy. Please type it in."), true); }
  };
  const step = (n: number) => <span aria-hidden="true" className="cast-step-n grid size-7 shrink-0 place-items-center rounded-full bg-gold/15 text-sm font-bold text-gold">{n}</span>;
  return (
    <Sheet className="cast-card space-y-3" data-cast={cast.name}>
      <SectionTitle className="flex items-center gap-2"><IconTile icon={Cast} tone="violet" size="sm" />{t("Watch your own apps")}</SectionTitle>
      <p className="text-sm text-mute">{t("Play {apps} from your phone on the room TV, with your own account.", { apps: CAST_APPS })}</p>
      <ol className="cast-steps space-y-3">
        <li className="flex gap-3">{step(1)}
          <div className="min-w-0 flex-1">
            <p>{t("Join your room's Wi-Fi")}: <b className="cast-ssid break-words">{cast.wifi.name}</b></p>
            <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-edge/10 bg-abyss/40 px-3 py-2">
              <div className="min-w-0"><div className="text-xs text-mute">{t("Password")}</div><div className="cast-key truncate font-mono text-base tracking-wide">{cast.wifi.password}</div></div>
              <Button size="sm" variant="ghost" className="cast-copy min-h-12 min-w-12" onClick={copy}>{copied ? <><Check className="size-4" />{t("Copied")}</> : <><Copy className="size-4" />{t("Copy")}</>}</Button>
            </div>
          </div>
        </li>
        <li className="flex gap-3">{step(2)}<p className="min-w-0 flex-1">{t("Open Netflix, YouTube or another app and sign in with your own account.")}</p></li>
        <li className="flex gap-3">{step(3)}<p className="min-w-0 flex-1">{t("Tap the Cast icon and choose {tv}.", { tv: cast.name })}</p></li>
      </ol>
      <p className="text-xs text-mute">{t("This Wi-Fi key is only for your room and stops working when you check out. When you're done, tap Cast, then Stop casting.")}</p>
      <Button size="sm" variant="ghost" className="cast-qr-toggle min-h-12" aria-expanded={qr} onClick={() => setQr(!qr)}>{qr ? t("Hide the code") : t("Show a code for another phone")}</Button>
      {qr && <div className="cast-qr-box"><QrCode text={wifiQrText(cast.wifi.name, cast.wifi.password)} label={t("Code to join your room's Wi-Fi")} className="cast-qr mx-auto block size-48 rounded-lg" /></div>}
    </Sheet>
  );
}

/** The Wi-Fi card and "ask housekeeping" buttons. */
function StayCards({ onExpired }: { onExpired: () => void }) {
  const toast = useToast();
  const r = useGuestData(() => get<GuestStay>("/v1/guest/stay"), onExpired);
  const [copied, setCopied] = useState(false);
  const [kind,choose]=useState("extension");
  const [detail,edit]=useState("");
  if (!r.data) return null;
  const { wifi, requests, requestKinds } = r.data;
  const open = new Set(requests.filter((q) => !q.doneAt).map((q) => q.kind));
  const ask = async (kind: GuestRequestKind, label: string) => {
    try { await post("/v1/guest/requests", { kind }); await r.reload(); toast(t("{what}: on its way", { what: t(label) })); }
    catch (x) { toast(isApiError(x) && x.code === "already_requested" ? t("We already have that request. It's on its way.") : errText(x), true); }
  };
  const copy = async () => {
    if (!wifi?.password) return;
    try { await navigator.clipboard.writeText(wifi.password); setCopied(true); window.setTimeout(() => setCopied(false), 2000); } catch { toast(t("Couldn't copy. Please type it in."), true); }
  };
  return (
    <>
      <Sheet className="space-y-3">
        <SectionTitle className="flex items-center gap-2"><IconTile icon={ConciergeBell} tone="gold" size="sm" />{t("Reception")}</SectionTitle>
        {r.data.departureAt && <p>{t("Scheduled checkout · {when} EAT",{when:new Date(r.data.departureAt).toLocaleString("en-KE",{timeZone:"Africa/Nairobi"})})}</p>}
        <select aria-label={t("Reception request")} className="w-full rounded-xl bg-panel p-3" value={kind} onChange={e=>{choose(e.target.value);edit("");}}>
          <option value="extension">{t("Request later checkout")}</option>
          <option value="transfer">{t("Request a room change")}</option>
          <option value="visitor">{t("Register an expected visitor")}</option>
        </select>
        <input aria-label={t("Request details")} className="w-full rounded-xl bg-panel p-3" maxLength={120} value={detail} onChange={e=>edit(e.target.value)}
          placeholder={t(kind==="visitor"?"Visitor name and expected time":kind==="extension"?"Requested date and time":"Room preference")}/>
        <p className="text-sm text-mute">{t("Reception must confirm changes and verify visitors in person. Leave out ID numbers and payment details.")}</p>
        <div className="flex flex-wrap items-center gap-3">
        <AsyncButton disabled={detail.trim().length<2 || r.data.desk.some(d=>d.kind===kind&&["pending","inside"].includes(d.status))} onClick={async()=>{
          try{await post("/v1/guest/desk",{kind,detail});edit("");r.reload();toast(t("Sent to reception"));}
          catch(e){toast(errText(e),true);}
        }}><Send className="size-4" />{t("Send to reception")}</AsyncButton>
        <button className="cursor-pointer text-sm text-mute underline" onClick={r.reload}>{t("Refresh requests")}</button>
        </div>
        {r.data.desk.map((d,i)=><p key={i} className="desk-line" data-kind={d.kind} data-status={d.status}>{t(DESK_KIND[d.kind]??d.kind)} · {t(DESK_STATUS[d.status]??d.status)}</p>)}
      </Sheet>
      {wifi && (
        <Sheet className="wifi-card">
          <div className="flex items-center gap-3">
            <IconTile icon={Wifi} tone="aqua" size="md" />
            <div className="min-w-0">
              <div className="text-xs text-mute">{wifi.perRoom ? t("Your room's Wi-Fi") : t("Wi-Fi network")}</div>
              <div className="wifi-name truncate text-lg font-bold">{wifi.name || t("Wi-Fi")}</div>
            </div>
          </div>
          {wifi.password ? (
            <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-edge/10 bg-abyss/40 px-3 py-2">
              <div className="min-w-0"><div className="text-xs text-mute">{t("Password")}</div><div className="wifi-pass truncate font-mono text-base tracking-wide">{wifi.password}</div></div>
              <Button size="sm" variant="ghost" onClick={copy}>{copied ? <><Check className="size-4" />{t("Copied")}</> : <><Copy className="size-4" />{t("Copy")}</>}</Button>
            </div>
          ) : wifi.perRoom ? <p className="wifi-ask mt-2 text-sm text-mute">{t("Ask reception for the Wi-Fi.")}</p> : <p className="mt-2 text-sm text-mute">{t("No password needed.")}</p>}
        </Sheet>
      )}
      <Sheet className="ask-housekeeping">
        <SectionTitle className="flex items-center gap-2"><IconTile icon={Sparkles} tone="violet" size="sm" />{t("Ask housekeeping")}</SectionTitle>
        <div className="grid grid-cols-2 gap-2">
          {requestKinds.map(({ kind, label }) => {
            const Icon = REQUEST_ICONS[kind];
            const waiting = open.has(kind);
            return (
              <AsyncButton key={kind} variant="ghost" disabled={waiting} data-kind={kind} className="guest-request justify-start py-3 text-left" onClick={() => ask(kind, label)}>
                <IconTile icon={Icon} tone={waiting ? "green" : "violet"} size="sm" pulse={waiting} />{waiting ? t("{what}: on its way", { what: t(label) }) : t(label)}
              </AsyncButton>
            );
          })}
        </div>
        {requests.length > 0 && (
          <ul className="mt-3 space-y-1 text-sm">
            {requests.map((q) => (
              <li key={q.id} className="flex justify-between gap-2" data-done={q.doneAt ? "1" : "0"}>
                <span>{t(q.label)}</span>
                <span className={q.doneAt ? "text-green" : "text-mute"}>{q.doneAt ? t("Done {when}", { when: ago(q.doneAt) }) : t("Asked {when}", { when: ago(q.createdAt) })}</span>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
    </>
  );
}

function AroundTab({ s, onExpired }: { s: GuestSession; onExpired: () => void }) {
  const r = useGuestData(() => get<{ facilities: Facility[] }>(`/v1/properties/${s.pid}/facilities`), onExpired);
  if (!r.data) return r.error != null ? <Failed error={r.error} /> : <Loading />;
  return (
    <>
      {r.data.facilities.map((f) => (
        <Sheet key={f.id}>
          <div className="flex items-start justify-between gap-2">
            <b className="flex items-center gap-2.5"><IconTile icon={MapPin} tone={f.openNow ? "green" : "mute"} size="sm" />{f.name}</b>
            <OpenBadge open={f.openNow} />
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[13px] text-mute"><MapPin className="size-3.5" />{f.location}</div>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <span className="inline-flex items-center gap-1.5"><Clock className="size-3.5 text-mute" />{hoursText(f)}</span>
            <span className={cx("price inline-flex items-center gap-1.5", f.priceKes ? "" : "text-green")}><Tag className="size-3.5 text-mute" />{f.priceKes ? priceText(f.priceKes, f.priceUnit) : t("Free for guests")}</span>
          </div>
          {f.cleaningNow && <div className="mt-1 text-sm font-medium text-aqua">{t("Being cleaned right now")}</div>}
          {f.note && <div className="mt-1 text-sm text-mute">{f.note}</div>}
        </Sheet>
      ))}
    </>
  );
}

function HelpTab({ onExpired }: { onExpired: () => void }) {
  const toast = useToast();
  const r = useGuestData(() => get<{ tickets: GuestTicket[] }>("/v1/guest/tickets"), onExpired);
  const [pick, setPick] = useState<Problem | null>(null);
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");

  const send = async () => {
    if (!pick) { toast(t("Choose what the problem is about"), true); return; }
    const words = title.trim() || pick.title;
    if (words.length < 3) { toast(t("Tell us in a few words what's wrong"), true); return; }
    try {
      await post("/v1/guest/tickets", { category: pick.cat, title: words, description: desc });
      toast(t("Sent. We're on it."));
      setPick(null); setTitle(""); setDesc("");
      r.reload();
    } catch (x) {
      toast(isApiError(x) && x.code === "already_reported" ? x.message.replace(/ \(MKI-\d+\)/, "") : errText(x), true);
    }
  };

  return (
    <>
      <p className="mt-3 text-sm text-mute">{t("Something not working? Tell us and we'll sort it. For an emergency, call reception.")}</p>
      <Sheet>
        <SectionTitle className="flex items-center gap-2"><IconTile icon={LifeBuoy} tone="red" size="sm" />{t("Report a problem")}</SectionTitle>
        <div className="am grid grid-cols-2 gap-2">
          {PROBLEMS.map((p) => (
            <button
              key={p.key}
              type="button"
              data-problem={p.key}
              onClick={() => setPick(p)}
              aria-pressed={pick?.key === p.key}
              className={cx(
                "flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-3 text-left text-sm font-semibold transition",
                pick?.key === p.key ? "border-gold bg-gold/10 text-gold" : "border-edge/10 text-fg hover:bg-edge/[0.06]",
              )}
            >
              <IconTile icon={p.Icon} tone={pick?.key === p.key ? "gold" : p.tone} size="md" />{t(p.label)}
            </button>
          ))}
        </div>
        <Label htmlFor="g-title">{t("In a few words")}</Label>
        <Input id="g-title" placeholder={pick?.title ? t("What's wrong? Leave empty for “{title}”", { title: t(pick.title) }) : t("What's wrong? (a few words)")} maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
        <Label htmlFor="g-desc">{t("Details")}</Label>
        <Textarea id="g-desc" placeholder={t("Anything else we should know? (optional)")} maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} />
        <AsyncButton size="lg" className="mt-4 w-full" onClick={send}><Send className="size-4" />{t("Send to the team")}</AsyncButton>
      </Sheet>
      {!r.data && (r.error != null ? <Failed error={r.error} /> : <Loading />)}
      {r.data && r.data.tickets.length > 0 && (
        <>
          <SectionTitle className="mt-6">{t("Your reports")}</SectionTitle>
          {r.data.tickets.map((t) => <GuestTicketCard key={t.id} t={t} onChanged={r.reload} />)}
        </>
      )}
    </>
  );
}

function GuestTicketCard({ t: tk, onChanged }: { t: GuestTicket; onChanged: () => void }) {
  const toast = useToast();
  const [reply, setReply] = useState("");
  const [label, tone, StatusIcon, tile] = GSTATUS[tk.status];
  const attempt = (fn: () => Promise<unknown>, ok?: string) => async () => {
    try { await fn(); if (ok) toast(ok); onChanged(); } catch (x) { toast(errText(x), true); }
  };
  return (
    <Sheet>
      <div className="flex justify-between gap-2">
        <b>{tk.title}</b>
        <span className="font-mono text-xs text-mute">{tk.number}</span>
      </div>
      <div className={cx("guest-status my-1.5 flex items-center gap-2 text-sm font-medium", tone)}><IconTile icon={StatusIcon} tone={tile} size="sm" pulse={tk.status === "needs_reply"} />{t(label)}</div>
      <ul className="tl m-0 list-none p-0">
        {tk.timeline.map((e, i) => (
          <li key={i} className={cx("relative ml-1.5 border-l-2 border-edge/10 py-2 pl-5", e.by !== "support" && "sys")}>
            <span className={cx("absolute top-[13px] -left-[6px] size-2.5 rounded-full ring-4 ring-panel", e.by === "support" ? "bg-teal" : "bg-mute")} />
            <div className="meta text-xs text-mute">{e.by === "you" ? t("You") : t("Support")} · {ago(e.at)}</div>
            {e.photo && <TicketPhoto id={e.photo} className="mt-1.5" />}
            {e.text && <div className="body wrap-break-word whitespace-pre-wrap">{e.text}</div>}
          </li>
        ))}
      </ul>
      {["received", "in_progress", "needs_reply"].includes(tk.status) && (
        <div className="mt-2 flex gap-2">
          <PhotoAttach size="sm" label="" className="shrink-0 px-2.5" onSend={async (image, caption) => { await post(`/v1/guest/tickets/${tk.id}/photos`, { image, caption: caption || undefined }); toast(t("Photo sent")); onChanged(); }} />
          <Input placeholder={t("Add a message…")} value={reply} onChange={(e) => setReply(e.target.value)} />
          <AsyncButton size="sm" onClick={attempt(async () => { if (!reply.trim()) return; await post(`/v1/guest/tickets/${tk.id}/comments`, { body: reply }); setReply(""); })}>
            <MessageCircle className="size-4" />{t("Send")}
          </AsyncButton>
        </div>
      )}
      {tk.status === "resolved" && (
        <div className="mt-2 flex flex-wrap gap-2">
          <AsyncButton size="sm" onClick={attempt(() => post(`/v1/guest/tickets/${tk.id}/confirm`), t("Thank you!"))}>{t("Yes, it's fixed")}</AsyncButton>
          <AsyncButton size="sm" variant="ghost" onClick={attempt(() => post(`/v1/guest/tickets/${tk.id}/not-fixed`, {}))}>{t("Still not working")}</AsyncButton>
        </div>
      )}
      {(tk.status === "resolved" || tk.status === "closed") && (tk.rating ? <RatingShown stars={tk.rating.stars} /> : <RateFix id={tk.id} onDone={onChanged} />)}
    </Sheet>
  );
}

const STAR_WORDS = ["", "Poor", "Not great", "OK", "Good", "Excellent"];

/** "How did we do?": 1–5 stars and an optional word. Rating a fix also confirms it. */
function RateFix({ id, onDone }: { id: string; onDone: () => void }) {
  const toast = useToast();
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState("");
  const send = async () => {
    try { await post(`/v1/guest/tickets/${id}/rate`, { stars, comment: comment.trim() || undefined }); toast(t("Thank you for the feedback!")); onDone(); }
    catch (x) { toast(errText(x), true); }
  };
  return (
    <div className="rate-fix mt-3 border-t border-edge/10 pt-3">
      <div className="text-sm font-semibold">{t("How did we do?")}</div>
      <div className="mt-1 flex items-center gap-1" role="radiogroup" aria-label={t("Rate the fix")}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={stars === n} aria-label={t("{n} of 5: {word}", { n, word: t(STAR_WORDS[n]) })} data-star={n}
            onClick={() => setStars(n)} className="cursor-pointer rounded-md p-1 hover:bg-edge/[0.06]">
            <Star className={cx("size-7", n <= stars ? "fill-gold text-gold" : "text-mute")} />
          </button>
        ))}
        {stars > 0 && <span className="ml-1 text-sm text-mute">{t(STAR_WORDS[stars])}</span>}
      </div>
      {stars > 0 && (
        <div className="mt-2 flex gap-2">
          <Input placeholder={t("Anything to add? (optional)")} maxLength={300} value={comment} onChange={(e) => setComment(e.target.value)} />
          <AsyncButton size="sm" className="rate-send" onClick={send}><Send className="size-4" />{t("Send")}</AsyncButton>
        </div>
      )}
    </div>
  );
}
function RatingShown({ stars }: { stars: number }) {
  return (
    <div className="rated mt-2 flex items-center gap-1 text-sm text-mute" aria-label={t("You rated this {n} of 5", { n: stars })}>
      {t("You rated this")} {[1, 2, 3, 4, 5].map((n) => <Star key={n} className={cx("size-4", n <= stars ? "fill-gold text-gold" : "text-mute/50")} aria-hidden />)}
    </div>
  );
}
