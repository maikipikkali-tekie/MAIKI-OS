// Maiki Media: the property's own TV. What is on air on each channel, the programme guide, the channels and their
// playlists, the library (the media folder on the property's server, plus uploads), advert campaigns with how often
// they played, and the screens (room TVs, lobby and restaurant monitors) with their channel, live or not.
// Managers run it; admins pair screens and choose the media folder. Live: the page refreshes when anything changes.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, CalendarDays, Cast, Clapperboard, HardDrive, Pause, Play, Film, FolderSync, Image as ImageIcon, Megaphone, MonitorPlay, Plus, Radio, Settings2, Trash2, Tv, Upload, Volume2, VolumeX, X } from "lucide-react";
import { errText, get, post, postBytes } from "../../api/client";
import type { AdCampaign, AgeRating, MediaItem, MediaKind, MediaOverview, MediaStore, RoomBoard, RoomTv, ScreenPlace, TvChannel, TvEntry, TvGuide, TvScreen, TvSlot } from "../../api/types";
import { BarList, ChartCard, Nothing, SimpleTable, Stat, download } from "../../components/charts";
import { Artwork, ChipToggles, CineCard, EditPanel, EditSection, Rail, SaveBar, Sheet, TwoStep, isImage, minutesText, progressOf, reducedMotion, scrollBehavior, tint, useStill } from "../../components/cinema";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Chip, Empty, Freshness, Input, Label, LoadError, Loading, PageHeader, Select, StatusPill, Textarea } from "../../components/ui";
import { useAsync, useNow } from "../../hooks";
import { cx } from "../../lib/format";
import { usePortal } from "./context";

// ------------------------------------------------------------------ words
const KIND: Record<MediaKind, string> = { film: "Film", episode: "Episode", video: "Video", advert: "Advert", image: "Picture" };
export const PLACE: Record<ScreenPlace, string> = {
  room: "Guest room", lobby: "Lobby", reception: "Reception", restaurant: "Restaurant", bar: "Bar", gym: "Gym", pool: "Pool", conference: "Conference room", corridor: "Corridor", office: "Office", other: "Other",
};
const PLACES = Object.keys(PLACE) as ScreenPlace[];
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Nairobi" });
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Nairobi" });
const len = (s: number | null) => (s == null ? "–" : s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.floor(s / 60)} min${s % 60 >= 1 ? ` ${Math.round(s % 60)} s` : ""}` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`);
const size = (b: number) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(0)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const ago = (iso: string | null, now: number) => { if (!iso) return "never"; const s = Math.max(0, (now - Date.parse(iso)) / 1000); return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : when(iso); };
const today = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const NEEDS: Record<NonNullable<MediaItem["needs"]>, string> = { convert: "Needs converting to MP4 (a media server does it by itself: scan again later)", missing: "File missing from the folder", length: "Set its length" };

type Tab = "air" | "guide" | "channels" | "library" | "ads" | "screens" | "settings";

export function MediaPage() {
  const { pid, can, propertyName } = usePortal();
  const o = useAsync(() => get<MediaOverview>(`/v1/properties/${pid}/media`), [pid], { refreshOnFocus: true, live: (e) => (e.type === "media" || e.type === "room") && e.propertyId === pid });
  const [tab, setTab] = useState<Tab>("air");
  const d = o.data;
  const tabs: [Tab, string][] = [["air", "On air"], ["guide", "Guide"], ["channels", "Channels"], ["library", "Library"], ["ads", "Adverts"], ["screens", "Screens"], ...(can("media.setup") ? [["settings", "TV settings"] as [Tab, string]] : [])];
  return (
    <div className="media">
      <PageHeader eyebrow="Maiki Media" title="TV & media" sub={`${propertyName || "This property"}${d ? ` · ${d.channels.length} channels · ${d.screensOnline} of ${d.screens.length} screens on` : ""}`}
        actions={<Freshness at={o.updatedAt} onRefresh={o.reload} loading={o.loading} />} />
      <div className="mb-5 flex max-w-full overflow-x-auto"><div className="inline-flex rounded-lg border border-edge/10 bg-abyss/40 p-1" role="tablist">
        {tabs.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} data-tab={k} onClick={() => setTab(k)}
            className={cx("cursor-pointer whitespace-nowrap rounded-md px-3.5 py-1.5 text-[13px] font-semibold transition", tab === k ? "bg-gold text-ink" : "text-mute hover:text-fg")}>{label}</button>
        ))}
      </div></div>
      {!d ? (o.error != null ? <LoadError error={o.error} /> : <Loading label="Tuning in…" />) : (
        <>
          {tab === "air" && <OnAir d={d} reload={o.reload} onTab={setTab} />}
          {tab === "guide" && <Guide d={d} />}
          {tab === "channels" && <Channels d={d} reload={o.reload} />}
          {tab === "library" && <Library d={d} reload={o.reload} />}
          {tab === "ads" && <Adverts d={d} />}
          {tab === "screens" && <Screens d={d} reload={o.reload} />}
          {tab === "settings" && <><TvSettings d={d} reload={o.reload} /><MediaServerCard reload={o.reload} /></>}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ on air: the cinema
const RATING: Record<AgeRating, string> = { all: "All ages", pg: "PG", "16": "16+", "18": "18+" };
const factsOf = (i: MediaItem | undefined, e?: TvEntry | null) => {
  const out: ReactNode[] = [];
  const kind = i ? i.kind : e?.itemKind;
  if (kind) out.push(<span key="k">{kind === "episode" && i?.season != null ? `Season ${i.season} · Episode ${i.episode}` : KIND[kind]}</span>);
  if (i?.year) out.push(<span key="y">{i.year}</span>);
  if (i?.genre) out.push(<span key="g">{i.genre}</span>);
  if (i?.durationSec) out.push(<span key="d">{len(i.durationSec)}</span>);
  const r: AgeRating | undefined = i?.rating || e?.rating;
  if (r) out.push(<span key="r" className="cine-rating">{RATING[r]}</span>);
  if (i && !isImage(i)) out.push(<span key="hd" className="cine-hd">{i.mime === "video/webm" ? "WEBM" : "MP4"}</span>);
  return out;
};

function OnAir({ d, reload, onTab }: { d: MediaOverview; reload: () => void; onTab: (t: Tab) => void }) {
  const { pid } = usePortal();
  const now = useNow(1000);
  const lib = useAsync(() => get<{ items: MediaItem[] }>(`/v1/properties/${pid}/media/library`), [pid], { live: (e) => e.type === "media" && e.propertyId === pid });
  const items = useMemo(() => lib.data?.items || [], [lib.data]);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const live = d.channels.filter((c) => c.now);
  const [pick, setPick] = useState<string | null>(null);
  const [hold, setHold] = useState(false);
  // stopped by the person (pause button or picking a channel); never rotates for people who asked for less motion
  const [stopped, setStopped] = useState(reducedMotion);
  const [open, setOpen] = useState<MediaItem | null>(null);
  const feat = live.find((c) => c.id === pick) || live[0] || null;
  const liveIds = live.map((c) => c.id).join();
  // the billboard moves on to the next channel every 14 s (not while the pointer is on it, or a sheet is open)
  useEffect(() => {
    if (hold || stopped || open || live.length < 2) return;
    const id = window.setInterval(() => setPick((p) => { const ids = liveIds.split(","); return ids[(ids.indexOf(p || ids[0]) + 1) % ids.length]; }), 14000);
    return () => clearInterval(id);
  }, [hold, stopped, open, liveIds, live.length]);
  // when something on air ends, fetch what comes next
  const soonest = Math.min(...live.map((c) => Date.parse(c.now!.end)));
  useEffect(() => {
    if (!Number.isFinite(soonest)) return;
    const id = window.setTimeout(reload, Math.min(10 * 60000, Math.max(1500, soonest - Date.now() + 800)));
    return () => clearTimeout(id);
  }, [soonest, reload]);

  const lb = d.library;
  const films = items.filter((i) => i.kind === "film");
  const series = useMemo(() => {
    const m = new Map<string, MediaItem[]>();
    for (const i of items.filter((x) => x.kind === "episode")) { const k = i.series || i.title; m.set(k, [...(m.get(k) || []), i]); }
    return [...m.entries()].map(([name, eps]) => ({ name, eps: eps.sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0)) }));
  }, [items]);
  const videos = items.filter((i) => i.kind === "video");
  const ads = items.filter((i) => i.kind === "advert");
  const pics = items.filter((i) => i.kind === "image");
  const art = (i: MediaItem, at = 8) => <Artwork url={i.playable && !i.missing ? i.url : null} thumb={i.thumbUrl} image={isImage(i)} title={i.title} at={Math.min(at, Math.max(1, (i.durationSec || 20) / 3))} />;
  const note = (i: MediaItem) => (i.needs ? NEEDS[i.needs] : [i.year, i.genre, len(i.durationSec)].filter(Boolean).join(" · "));
  const episodesOf = (i: MediaItem) => series.find((s) => s.eps.some((e) => e.id === i.id))?.eps;

  return (
    <div className="space-y-5">
      <div className="cine-stage media-cinema">
        {feat ? <Billboard c={feat} item={byId.get(feat.now!.mediaId)} d={d} now={now} live={live} onPick={(id) => { setPick(id); setStopped(true); }} onHold={setHold} stopped={stopped} onStop={setStopped} onTab={onTab} />
          : <div className="cine-billboard"><div className="cine-billboard-art" style={tint(d.channels[0]?.name || "Maiki TV")} /><div className="cine-vignette" /><div className="cine-billboard-body"><div className="cine-live">Maiki TV</div><h2 className="cine-title">Nothing on air yet</h2><p className="cine-desc">Put films, videos or pictures in a channel's playlist under Channels, or scan the media folder under Library.</p><div className="cine-actions"><button className="cine-btn cine-btn-primary" onClick={() => onTab("library")}><Clapperboard />Open the library</button></div></div></div>}

        <div className="media-kpis cine-strip">
          <Stat label="Channels" value={d.channels.length} note={`${live.length} on air now`} />
          <Stat label="Screens on" value={`${d.screensOnline} / ${d.screens.length}`} note={d.screens.length ? `${d.screens.filter((s) => s.place === "room").length} room TVs` : "none paired yet"} />
          <Stat label="Films and shows" value={lb.film.count + lb.episode.count + lb.video.count} note={`${lb.film.count} films · ${lb.episode.count} episodes`} />
          <Stat label="Adverts running" value={d.campaignsRunning} note={`${lb.advert.count} in the library`} />
          <Stat label="Advert plays today" value={d.adPlaysToday} note="counted by the screens" />
        </div>

        <Rail title="On now" sub={`${live.length} of ${d.channels.length} channels live`} action={<button className="cine-btn h-8 px-3 text-xs" onClick={() => onTab("guide")}><CalendarDays />Full guide</button>}>
          {d.channels.map((c) => {
            const i = c.now ? byId.get(c.now.mediaId) : undefined;
            return (
              <CineCard key={c.id} className="media-channel" data-channel={c.id} title={c.now ? c.now.title : c.name}
                art={<Artwork url={i?.url} thumb={i?.thumbUrl} image={c.now?.image} title={c.now?.title || c.name} at={Math.min(8, Math.max(1, (i?.durationSec || 20) / 3))} />}
                badge={c.now ? <><span className="cine-dot" />CH {c.number}{c.now.kind === "ad" ? " · ad" : ""}</> : <>CH {c.number} · off air</>}
                progress={c.now ? progressOf(c.now, now) : undefined}
                meta={c.now ? `${c.name} · ends ${clock(c.now.end)}` : `${c.name} · add something to its playlist`}
                onOpen={() => { setPick(c.id); setStopped(true); window.scrollTo({ top: 0, behavior: scrollBehavior() }); }}>
                <div className="cine-reveal">{c.next ? `Next ${clock(c.next.start)} · ${c.next.title}` : c.description}{` · ${d.screens.filter((s) => s.channelId === c.id).length} screen(s)`}</div>
              </CineCard>
            );
          })}
          {!d.channels.length && <div className="px-1 py-6 text-sm text-mute">No channels yet. Add one under Channels.</div>}
        </Rail>

        {films.length > 0 && <Rail title="Films" sub={`${films.length} in the library`}>
          {films.map((i) => <CineCard key={i.id} shape="tall" data-media={i.id} title={i.title} art={art(i, 30)} meta={note(i)} onOpen={() => setOpen(i)} badge={i.needs ? "Needs work" : undefined} />)}
        </Rail>}
        {series.length > 0 && <Rail title="Shows" sub={`${series.length} series`}>
          {series.map((s) => <CineCard key={s.name} shape="tall" title={s.name} art={art(s.eps[0], 30)} meta={`${s.eps.length} episode${s.eps.length > 1 ? "s" : ""}`} onOpen={() => setOpen(s.eps[0])} />)}
        </Rail>}
        {videos.length > 0 && <Rail title="Welcome films and videos">
          {videos.map((i) => <CineCard key={i.id} data-media={i.id} title={i.title} art={art(i)} meta={note(i)} onOpen={() => setOpen(i)} badge={i.needs ? "Needs work" : undefined} />)}
        </Rail>}
        {ads.length > 0 && <Rail title="Adverts" sub={`${d.campaignsRunning} campaign${d.campaignsRunning === 1 ? "" : "s"} running · ${d.adPlaysToday} plays today`} action={<button className="cine-btn h-8 px-3 text-xs" onClick={() => onTab("ads")}><Megaphone />Campaigns</button>}>
          {ads.map((i) => <CineCard key={i.id} data-media={i.id} title={i.title} art={art(i, 3)} meta={note(i)} badge="Ad" onOpen={() => setOpen(i)} />)}
        </Rail>}
        {pics.length > 0 && <Rail title="Pictures for the screens">
          {pics.map((i) => <CineCard key={i.id} data-media={i.id} title={i.title} art={art(i)} meta="Shown for a set time on signage channels" onOpen={() => setOpen(i)} />)}
        </Rail>}
        {(d.screens.length > 0 || d.roomTvsTotal > 0) && <Rail title="Screens" sub={`${d.screensOnline} of ${d.screens.length} on`} action={<button className="cine-btn h-8 px-3 text-xs" onClick={() => onTab("screens")}><MonitorPlay />Manage</button>}>
          {d.roomTvsTotal > 0 && (
            <CineCard className="media-roomtvs-card" title="Room TVs" onOpen={() => onTab("screens")}
              art={<div className="cine-art cine-art-tint" style={tint("Room TVs")}><span>{d.roomTvsConnected} / {d.roomTvsTotal}</span></div>}
              badge="Rooms" meta={`${d.roomTvsConnected} of ${d.roomTvsTotal} rooms connected${d.roomTvsConnected < d.roomTvsTotal ? " · connect the rest" : ""}`} />
          )}
          {d.screens.map((s) => (
            <CineCard key={s.id} title={s.name} art={<div className="cine-art cine-art-tint" style={tint(s.channelName || s.name)}><span>{s.online ? s.nowPlaying || s.channelName || "On" : "Off"}</span></div>}
              badge={s.online ? <><span className="cine-dot" />On</> : "Off"} meta={`${s.roomNumber ? `Room ${s.roomNumber}` : PLACE[s.place]} · ${s.channelName || "no channel"}`} onOpen={() => onTab("screens")} />
          ))}
        </Rail>}
        {lib.loading && !lib.data && <div className="px-6 pt-6 text-sm text-mute">Loading the library…</div>}
      </div>
      <Messages d={d} reload={reload} />
      {open && <ItemSheet item={open} d={d} episodes={episodesOf(open)} onPick={setOpen} onClose={() => setOpen(null)} onTab={onTab} reload={reload} />}
    </div>
  );
}

/** The hero: what one channel is playing right now, playing silently behind its title, in step with the TVs. */
function Billboard({ c, item, d, now, live, onPick, onHold, stopped, onStop, onTab }: { c: TvChannel; item?: MediaItem; d: MediaOverview; now: number; live: TvChannel[]; onPick: (id: string) => void; onHold: (h: boolean) => void; stopped: boolean; onStop: (s: boolean) => void; onTab: (t: Tab) => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [sound, setSound] = useState(false);
  const v = useRef<HTMLVideoElement>(null);
  const e = c.now!;
  const start = Date.parse(e.start), end = Date.parse(e.end);
  const isVideo = !!item?.url && !e.image;
  // the poster (shown until the video paints) is a still from where the programme was when it came on screen
  const posterAt = useMemo(() => Math.max(1, Math.round((Date.now() - start) / 1000)), [e.mediaId, start]);
  const poster = useStill(isVideo ? item!.url : null, posterAt);
  useEffect(() => { if (v.current) v.current.muted = !sound; }, [sound]);
  useEffect(() => setSound(false), [c.id]);
  const seek = () => { const el = v.current; if (!el) return; const pos = (Date.now() - start) / 1000; if (pos > 1 && pos < (el.duration || Infinity)) el.currentTime = pos; el.play().catch(() => { el.muted = true; el.play().catch(() => {}); }); };
  const tuneAll = async () => {
    if (!window.confirm(`Put channel ${c.number} · ${c.name} on every screen now?`)) return;
    try { const r = await post<{ tuned: number }>(`/v1/properties/${pid}/media/screens/tune`, { channelId: c.id }); toast(`${r.tuned} screen(s) switched to ${c.name}`); } catch (er) { toast(errText(er), true); }
  };
  const desc = item?.description || (e.kind === "ad" ? "An advert break." : c.description);
  return (
    <section className="cine-billboard media-billboard" data-channel={c.id} onMouseEnter={() => onHold(true)} onMouseLeave={() => onHold(false)} onFocus={() => onHold(true)} onBlur={() => onHold(false)}>
      <div className="cine-billboard-art" key={e.mediaId + e.start}>
        {isVideo ? <video ref={v} className="cine-art" src={item!.url} poster={poster.src || undefined} muted playsInline autoPlay={!reducedMotion()} onLoadedMetadata={seek} aria-label={`${e.title}, playing on channel ${c.number}`} />
          : <Artwork url={item?.url} thumb={item?.thumbUrl} image={e.image} title={e.title} />}
      </div>
      <div className="cine-vignette" />
      <div className="cine-billboard-body">
        <div className="cine-live"><span className="cine-dot" />Live on {c.number} · {c.name}</div>
        <h2 className="cine-title">{e.title}</h2>
        <div className="cine-meta">{factsOf(item, e)}</div>
        {desc && <p className="cine-desc">{desc}</p>}
        <div className="cine-timeline"><span>{clock(e.start)}</span><div className="cine-bar"><span style={{ width: `${progressOf(e, now) * 100}%` }} /></div><span>{minutesText((end - now) / 1000)} left</span></div>
        <div className="cine-actions">
          {isVideo && <button className="cine-btn cine-btn-primary" onClick={() => setSound(!sound)}>{sound ? <VolumeX /> : <Volume2 />}{sound ? "Mute" : "Listen in"}</button>}
          <button className="cine-btn" onClick={() => onTab("guide")}><CalendarDays />Guide</button>
          {d.can.manage && d.screens.length > 0 && <button className="cine-btn media-tune-all-hero" onClick={tuneAll}><Cast />On every screen</button>}
        </div>
        {c.next && <div className="cine-next">Up next {clock(c.next.start)} · {c.next.title}</div>}
      </div>
      {live.length > 1 && (
        <div className="cine-pager" role="group" aria-label="Featured channel">
          <button className="media-rotate" aria-pressed={!stopped} aria-label={stopped ? "Go through the channels by itself" : "Stop going through the channels"} title={stopped ? "Go through the channels" : "Stay on this channel"} onClick={() => onStop(!stopped)}>{stopped ? <Play className="mx-auto size-3.5" /> : <Pause className="mx-auto size-3.5" />}</button>
          {live.map((x) => <button key={x.id} aria-pressed={x.id === c.id} aria-label={`Show channel ${x.number}, ${x.name}`} onClick={() => onPick(x.id)}>{x.number}</button>)}
        </div>
      )}
    </section>
  );
}

/** One film, show, video, advert or picture: preview it, see where it plays, put it on a channel. */
function ItemSheet({ item, d, episodes, onPick, onClose, onTab, reload }: { item: MediaItem; d: MediaOverview; episodes?: MediaItem[]; onPick: (i: MediaItem) => void; onClose: () => void; onTab: (t: Tab) => void; reload: () => void }) {
  const toast = useToast();
  const tvs = d.channels;
  const onLoop = tvs.filter((c) => c.playlist.some((p) => p.mediaId === item.id));
  const [cid, setCid] = useState(tvs.find((c) => !onLoop.includes(c))?.id || tvs[0]?.id || "");
  const [time, setTime] = useState("20:00");
  const ok = item.playable && !item.missing && !item.needs;
  const image = isImage(item);
  const ch = tvs.find((c) => c.id === cid);
  const addLoop = async () => {
    if (!ch) return;
    try { await post(`/v1/media/channels/${ch.id}/playlist`, { items: [...ch.playlist, { mediaId: item.id }] }); toast(`Added to ${ch.name}'s loop`); reload(); } catch (e) { toast(errText(e), true); }
  };
  const addSlot = async () => {
    if (!ch) return;
    try { await post(`/v1/media/channels/${ch.id}/slots`, { mediaId: item.id, time, days: "1234567" }); toast(`${item.title} is on ${ch.name} every day at ${time}`); reload(); } catch (e) { toast(errText(e), true); }
  };
  return (
    <Sheet title={item.title} onClose={onClose} className="media-sheet"
      hero={ok && item.url ? (image ? <img className="cine-art" src={item.url} alt={item.title} /> : <FilmVideo key={item.id} className="cine-art" src={item.url} label={item.title} />) : <div className="cine-art cine-art-tint" style={tint(item.title)}><span>{item.title}</span></div>}>
      <div className="cine-live">{KIND[item.kind]}{item.series ? ` · ${item.series}` : ""}</div>
      <h2 className="cine-title text-[clamp(1.6rem,3.5vw,2.6rem)]">{item.title}</h2>
      <div className="cine-meta">{factsOf(item)}</div>
      <p className="cine-desc">{item.description || (item.needs ? NEEDS[item.needs] + "." : "No description yet: add one in the Library.")}</p>
      <div className="mt-3 text-xs text-mute">{item.source === "folder" ? `From the media folder: ${item.file}` : "Uploaded"} · {size(item.sizeBytes)} · added {when(item.addedAt)}</div>
      <div className="mt-4 flex flex-wrap gap-2">{onLoop.map((c) => <span key={c.id} className="cine-hd px-2 py-0.5 text-xs">In the loop on {c.number} · {c.name}</span>)}</div>

      {episodes && episodes.length > 1 && (
        <div className="mt-5">
          <div className="mb-1 font-semibold">Episodes</div>
          {episodes.map((e) => (
            <div key={e.id} className="cine-ep" role="button" tabIndex={0} aria-current={e.id === item.id} onClick={() => onPick(e)} onKeyDown={(k) => { if (k.key === "Enter") onPick(e); }}>
              <div className="glance-thumb"><Artwork url={e.url} thumb={e.thumbUrl} title={e.title} at={20} /></div>
              <div className="min-w-0 flex-1"><div className="truncate text-sm font-semibold">{e.season != null ? `S${e.season} · E${e.episode} ` : ""}{e.title}</div><div className="text-xs text-mute">{len(e.durationSec)}</div></div>
            </div>
          ))}
        </div>
      )}

      {d.can.manage && ok && tvs.length > 0 && (item.kind === "advert" ? (
        <div className="cine-actions"><button className="cine-btn cine-btn-primary" onClick={() => { onClose(); onTab("ads"); }}><Megaphone />Run it as an advert</button></div>
      ) : (
        <div className="mt-5 grid gap-3 rounded-xl border border-edge/10 bg-edge/[0.04] p-4 sm:grid-cols-[1fr_auto_auto] sm:items-end">
          <div><Label>Channel</Label><Select value={cid} onChange={(e) => setCid(e.target.value)}>{tvs.map((c) => <option key={c.id} value={c.id}>{c.number} · {c.name}</option>)}</Select></div>
          <button className="cine-btn" onClick={addLoop}><Plus />Add to its loop</button>
          {!image && <div className="flex items-end gap-2"><div><Label>Every day at</Label><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="w-28" /></div><button className="cine-btn cine-btn-primary" onClick={addSlot}><CalendarDays />Schedule</button></div>}
        </div>
      ))}
    </Sheet>
  );
}

function Messages({ d, reload }: { d: MediaOverview; reload: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [kind, setKind] = useState<"announcement" | "ticker">("announcement");
  const [text, setText] = useState("");
  const [place, setPlace] = useState<"all" | ScreenPlace>("all");
  const [minutes, setMinutes] = useState(15);
  const send = async () => {
    try {
      await post(`/v1/properties/${pid}/media/messages`, { kind, text, places: place === "all" ? [] : [place], minutes });
      toast(kind === "announcement" ? "Announcement is on the screens" : "Ticker line added"); setText(""); reload();
    } catch (e) { toast(errText(e), true); }
  };
  return (
    <Card className="media-messages p-4">
      <div className="flex items-center gap-2 font-semibold"><Megaphone className="size-4 text-gold" />Messages on the screens</div>
      <p className="mt-1 text-sm text-mute">An announcement fills every chosen screen (fire drill, pool closed). A ticker line runs along the bottom (offers, events).</p>
      {d.can.manage && (
        <div className="mt-3 grid gap-3 md:grid-cols-[10rem_1fr_11rem_8rem_auto] md:items-end">
          <div><Label>Type</Label><Select value={kind} onChange={(e) => { const k = e.target.value as typeof kind; setKind(k); setMinutes(k === "ticker" ? 1440 : 15); }}><option value="announcement">Announcement</option><option value="ticker">Ticker line</option></Select></div>
          <div><Label>Text</Label><Input value={text} maxLength={kind === "ticker" ? 200 : 300} onChange={(e) => setText(e.target.value)} placeholder={kind === "ticker" ? "Happy hour at the pool bar, 17:00 – 19:00" : "Fire drill at 10:00. Please follow staff to the assembly point."} /></div>
          <div><Label>Screens</Label><Select value={place} onChange={(e) => setPlace(e.target.value as typeof place)}><option value="all">All screens</option>{PLACES.map((p) => <option key={p} value={p}>{PLACE[p]}</option>)}</Select></div>
          <div><Label>For</Label><Select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>{[[5, "5 min"], [15, "15 min"], [30, "30 min"], [60, "1 hour"], [240, "4 hours"], [1440, "1 day"], [10080, "1 week"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></div>
          <AsyncButton onClick={send} disabled={text.trim().length < 2} className="media-send">Show it</AsyncButton>
        </div>
      )}
      <div className="mt-3 divide-y divide-edge/10">
        {d.messages.map((m) => (
          <div key={m.id} className="flex items-center gap-3 py-2 text-sm">
            <Chip>{m.kind === "announcement" ? "Announcement" : "Ticker"}</Chip>
            <div className="min-w-0 flex-1"><div className="truncate">{m.text}</div><div className="text-xs text-mute">{m.places.length ? m.places.map((p) => PLACE[p]).join(", ") : "All screens"} · until {when(m.endsAt)}</div></div>
            {d.can.manage && <AsyncButton size="sm" variant="ghost" onClick={async () => { await post(`/v1/media/messages/${m.id}/delete`); reload(); }}><X className="size-4" />End</AsyncButton>}
          </div>
        ))}
        {!d.messages.length && <Nothing>No messages on the screens right now.</Nothing>}
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ guide
function Guide({ d }: { d: MediaOverview }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [cid, setCid] = useState(d.channels[0]?.id || "");
  const [day, setDay] = useState(today());
  const g = useAsync(() => (cid ? get<TvGuide>(`/v1/media/channels/${cid}/guide?day=${day}`) : Promise.resolve(null)), [cid, day], { live: (e) => e.type === "media" });
  const lib = useAsync(() => get<{ items: MediaItem[] }>(`/v1/properties/${pid}/media/library`), [pid]);
  const now = useNow(30000);
  // a run of adverts shows as one line; very short loop items are grouped per hour so a long day stays readable
  const rows = useMemo(() => {
    const out: { start: string; end: string; title: string; kind: string; fixed: boolean; count: number }[] = [];
    for (const e of g.data?.entries || []) {
      const last = out[out.length - 1];
      if (last && e.kind === "ad" && last.kind === "ad") { last.end = e.end; last.count++; continue; }
      out.push({ start: e.start, end: e.end, title: e.kind === "ad" ? "Advert break" : e.title, kind: e.kind, fixed: e.fixed, count: 1 });
    }
    return out;
  }, [g.data]);
  const [mediaId, setMediaId] = useState("");
  const [time, setTime] = useState("20:00");
  const [days, setDays] = useState("1234567");
  const [addErr, setAddErr] = useState("");
  const add = async () => {
    setAddErr("");
    try { await post(`/v1/media/channels/${cid}/slots`, { mediaId, time, days }); await g.reload(); toast("Programme added to the guide"); } catch (e) { setAddErr(errText(e)); toast(errText(e), true); }
  };
  const schedulable = (lib.data?.items || []).filter((i) => i.playable && !i.missing && !i.needs && i.kind !== "advert");
  if (!d.channels.length) return <Empty icon={<Radio className="size-8 opacity-60" />}>No channels yet.</Empty>;
  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <Card className="media-guide p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div><Label>Channel</Label><Select value={cid} onChange={(e) => setCid(e.target.value)}>{d.channels.map((c) => <option key={c.id} value={c.id}>{c.number} · {c.name}</option>)}</Select></div>
          <div><Label>Day</Label><Input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></div>
          <span className="ml-auto text-xs text-mute">{rows.length} slots · times in Nairobi time</span>
        </div>
        <ol className="mt-3 max-h-[60vh] divide-y divide-edge/10 overflow-y-auto">
          {g.loading && !g.data ? <Loading /> : rows.map((r, i) => {
            const on = Date.parse(r.start) <= now && Date.parse(r.end) > now;
            return (
              <li key={i} className={cx("flex items-center gap-3 py-1.5 text-sm", on && "rounded-md bg-gold/10 px-2")}>
                <b className="w-12 shrink-0 tabular-nums text-mute">{clock(r.start)}</b>
                <span className={cx("min-w-0 flex-1 truncate", r.kind === "ad" && "text-mute")}>{r.title}{r.count > 1 && ` (${r.count})`}</span>
                {r.fixed && <Chip>Programme</Chip>}
                {on && <StatusPill tone="green">Now</StatusPill>}
              </li>
            );
          })}
          {g.data && !rows.length && <Nothing>Nothing on this channel that day. Add items to its playlist or a programme at a set time.</Nothing>}
        </ol>
      </Card>
      <Card className="media-slots p-4">
        <div className="flex items-center gap-2 font-semibold"><Clapperboard className="size-4 text-gold" />Programmes at set times</div>
        <p className="mt-1 text-sm text-mute">A film or show that starts at the same time on the chosen days. The playlist loops around it.</p>
        <div className="mt-3 divide-y divide-edge/10">
          {(g.data?.slots || []).map((s) => (
            <div key={s.id} className="flex items-center gap-3 py-2 text-sm">
              <b className="tabular-nums">{s.time}{s.endTime && <span className="font-normal text-mute">–{s.endTime}</span>}</b>
              <span className="min-w-0 flex-1 truncate">{s.title}<SlotNote s={s} /></span>
              <span className="text-xs text-mute">{s.days === "1234567" ? "Every day" : [...s.days].map((x) => DAYS[Number(x) - 1]).join(" ")}</span>
              {d.can.manage && <AsyncButton size="sm" variant="ghost" aria-label="Remove programme" onClick={async () => { await post(`/v1/media/slots/${s.id}/delete`); g.reload(); }}><Trash2 className="size-4" /></AsyncButton>}
            </div>
          ))}
          {g.data && !g.data.slots.length && <Nothing>No set-time programmes on this channel.</Nothing>}
        </div>
        {d.can.manage && (
          <div className="mt-3 space-y-3 border-t border-edge/10 pt-3">
            <div><Label>Film or show</Label><Select value={mediaId} onChange={(e) => setMediaId(e.target.value)}><option value="">Choose…</option>{schedulable.map((i) => <option key={i.id} value={i.id}>{i.kind === "episode" && i.series ? `${i.series}: ` : ""}{i.title} ({len(i.durationSec)})</option>)}</Select></div>
            <div className="flex flex-wrap items-end gap-3">
              <div><Label>Starts</Label><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></div>
              <div className="flex gap-1" role="group" aria-label="Days">
                {DAYS.map((n, i) => { const k = String(i + 1), on = days.includes(k); return <button key={n} type="button" aria-pressed={on} onClick={() => setDays((s) => (on ? s.replace(k, "") : [...s + k].sort().join("")))} className={cx("cursor-pointer rounded-md px-2 py-1 text-xs font-semibold", on ? "bg-gold text-ink" : "bg-edge/10 text-mute")}>{n}</button>; })}
              </div>
            </div>
            <AsyncButton onClick={add} disabled={!mediaId || !days} className="media-add-slot"><Plus className="size-4" />Add to the guide</AsyncButton>
            {addErr && <p className="media-slot-error text-sm text-red-soft" role="alert">{addErr}</p>}
          </div>
        )}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ channels
const DAY_KEYS = ["1", "2", "3", "4", "5", "6", "7"] as const;
type DayKey = (typeof DAY_KEYS)[number];
const DAY_OPTS = DAY_KEYS.map((k, i) => ({ key: k, label: DAYS[i] }));
const daysText = (days: string) => (days === "1234567" ? "Every day" : days === "12345" ? "Weekdays" : days === "67" ? "Weekends" : days.split("").map((k) => DAYS[Number(k) - 1]).join(" "));
const titleOf = (i: MediaItem) => (i.kind === "episode" && i.series ? `${i.series}: ${i.title}` : i.title);

function Channels({ d, reload }: { d: MediaOverview; reload: () => void }) {
  const { pid } = usePortal();
  const now = useNow(1000);
  const [edit, setEdit] = useState<TvChannel | "new" | null>(null);
  const lib = useAsync(() => get<{ items: MediaItem[] }>(`/v1/properties/${pid}/media/library`), [pid], { live: (e) => e.type === "media" && e.propertyId === pid });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-mute">Each channel loops its playlist; set times override the loop. Every screen on a channel shows the same moment.</p>
        {d.can.manage && <Button onClick={() => setEdit("new")} className="media-new-channel"><Plus className="size-4" />New channel</Button>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {d.channels.map((c) => {
          const on = d.screens.filter((s) => s.channelId === c.id).length;
          return (
            <Card key={c.id} className="media-channel-edit overflow-hidden" data-channel={c.id}>
              <button type="button" className="block w-full cursor-pointer text-left" onClick={() => setEdit(c)} aria-label={`${d.can.manage ? "Edit" : "Open"} channel ${c.number}, ${c.name}`}>
                <div className="relative aspect-[16/7]" style={tint(c.now?.title || c.name)}>
                  <span className="cine-badge">{c.now && <span className="cine-dot" />}CH {c.number}</span>
                  {c.now && <div className="cine-progress"><span style={{ width: `${progressOf(c.now, now) * 100}%` }} /></div>}
                  <div className="absolute inset-x-3 bottom-4 truncate text-sm font-semibold text-white drop-shadow">{c.now ? c.now.title : "Nothing playing"}</div>
                </div>
                <div className="p-3.5">
                  <div className="flex items-center gap-2"><div className="min-w-0 flex-1 truncate font-semibold">{c.name}</div><span className="text-xs text-gold">{d.can.manage ? "Edit" : "Open"}</span></div>
                  <div className="mt-0.5 truncate text-xs text-mute">{c.kind === "signage" ? "Screens loop" : c.livePath ? `Live channel (${c.livePath})` : "TV channel"} · {c.playlist.length} items · loop {len(c.loopMinutes * 60)} · {on} screen{on === 1 ? "" : "s"} · {c.ads ? "adverts on" : "no adverts"}</div>
                </div>
              </button>
            </Card>
          );
        })}
        {!d.channels.length && <Empty>No channels yet. Add one to start playing on the screens.</Empty>}
      </div>
      {edit && <ChannelEditor ch={edit === "new" ? null : edit} d={d} items={lib.data?.items || []} onClose={() => setEdit(null)} onSaved={() => { reload(); lib.reload(); }} />}
    </div>
  );
}

function ChannelEditor({ ch, d, items, onClose, onSaved }: { ch: TvChannel | null; d: MediaOverview; items: MediaItem[]; onClose: () => void; onSaved: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [part, setPart] = useState<"details" | "playlist" | "schedule">("details");
  const start = useMemo(() => ({
    number: String(ch ? ch.number : (Math.max(0, ...d.channels.map((c) => c.number)) || 0) + 1), name: ch?.name || "", kind: (ch?.kind || "tv") as "tv" | "signage",
    description: ch?.description || "", ads: ch ? ch.ads : true, imageSecs: String(ch?.imageSecs || 10), livePath: ch?.livePath || "",
  }), [ch, d.channels]);
  const [f, setF] = useState(start);
  const [list, setList] = useState(ch?.playlist || []);
  const [pick, setPick] = useState("");
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const detailsDirty = JSON.stringify(f) !== JSON.stringify(start);
  const listDirty = JSON.stringify(list) !== JSON.stringify(ch?.playlist || []);
  const detailsBody = { number: Number(f.number), name: f.name, kind: f.kind, description: f.description, ads: f.ads, imageSecs: Number(f.imageSecs) || 10, livePath: f.kind === "tv" ? f.livePath.trim() : "" };
  const save = async () => {
    try {
      if (!ch) { await post(`/v1/properties/${pid}/media/channels`, detailsBody); toast(`Channel ${f.number} · ${f.name} added`); onSaved(); onClose(); return; }
      if (detailsDirty) await post(`/v1/media/channels/${ch.id}`, detailsBody);
      if (listDirty) await post(`/v1/media/channels/${ch.id}/playlist`, { items: list });
      toast("Channel saved: screens pick it up within a minute"); onSaved(); onClose();
    } catch (e) { toast(errText(e), true); }
  };
  const options = items.filter((i) => i.playable && !i.missing && (f.kind === "signage" || i.kind !== "advert"));
  const move = (i: number, by: number) => { const l = [...list]; const [x] = l.splice(i, 1); l.splice(Math.max(0, Math.min(l.length, i + by)), 0, x); setList(l); };
  const total = list.reduce((s, p) => { const it = byId.get(p.mediaId); return s + (it ? (isImage(it) ? p.secs || Number(f.imageSecs) || 10 : it.durationSec || 0) : 0); }, 0);
  return (
    <EditPanel title={ch ? `Channel ${ch.number} · ${ch.name}` : "New channel"} sub={ch ? `${ch.kind === "signage" ? "Screens loop" : "TV channel"} · ${d.screens.filter((s) => s.channelId === ch.id).length} screen(s) on it` : "Give it a number and a name; add its playlist after."}
      onClose={onClose} onSave={save} dirty={detailsDirty || listDirty} canSave={!!f.name.trim() && !!f.number} saveLabel={ch ? "Save channel" : "Add channel"} readOnly={!d.can.manage} className="media-channel-editor"
      danger={ch && <TwoStep label="Remove channel" run={async () => { try { await post(`/v1/media/channels/${ch.id}/delete`); toast(`${ch.name} removed; its screens moved to the first channel`); onSaved(); onClose(); } catch (e) { toast(errText(e), true); } }} />}>
      {ch && (
        <div className="cine-segment mt-4" role="tablist" aria-label="Part of the channel">
          {(["details", "playlist", "schedule"] as const).map((k) => <button key={k} type="button" role="tab" aria-selected={part === k} data-part={k} onClick={() => setPart(k)}>{k === "details" ? "Details" : k === "playlist" ? `Playlist (${list.length})` : "Set times"}</button>)}
        </div>
      )}
      {part === "details" && (
        <EditSection title="Details">
          <div className="grid gap-3 sm:grid-cols-[6rem_1fr]">
            <div><Label>Number</Label><Input inputMode="numeric" value={f.number} onChange={(e) => setF({ ...f, number: e.target.value.replace(/\D/g, "").slice(0, 3) })} /></div>
            <div><Label>Name</Label><Input value={f.name} maxLength={40} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Kids, Sports, Restaurant screens…" className="media-channel-name" /></div>
          </div>
          <div><Label>Kind</Label><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as "tv" | "signage" })}><option value="tv">TV channel (guests can pick it)</option><option value="signage">Screens loop (lobby, restaurant)</option></Select></div>
          {f.kind === "tv" && <div><Label>Live channel (stream on the site relay)</Label><Input value={f.livePath} maxLength={100} onChange={(e) => setF({ ...f, livePath: e.target.value })} placeholder="Empty: plays its playlist. e.g. tv/news: plays that live stream" className="font-mono media-live-path" />
            <p className="mt-1 text-xs text-mute">A live channel plays a TV stream (IPTV) that the property's site relay takes in. Without a relay it is simulated on this machine and off on a live server.</p></div>}
          <div><Label>Description</Label><Textarea rows={2} maxLength={200} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Shown in the guide and on the TV & media page" /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label>Pictures stay on screen for</Label><Select value={f.imageSecs} onChange={(e) => setF({ ...f, imageSecs: e.target.value })}>{[5, 8, 10, 15, 20, 30, 45, 60].map((n) => <option key={n} value={String(n)}>{n} seconds</option>)}</Select></div>
            <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={f.ads} onChange={(e) => setF({ ...f, ads: e.target.checked })} />Advert breaks on this channel</label>
          </div>
        </EditSection>
      )}
      {ch && part === "playlist" && (
        <EditSection title="Playlist" hint={`Plays in this order, then starts again. One loop lasts ${len(total)}.`}>
          <ol className="divide-y divide-edge/10 rounded-lg border border-edge/10">
            {list.map((p, i) => { const it = byId.get(p.mediaId); return (
              <li key={`${p.mediaId}-${i}`} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <span className="w-5 text-right text-xs tabular-nums text-mute">{i + 1}</span>
                <div className="glance-thumb !w-14"><Artwork url={it?.playable ? it.url : null} thumb={it?.thumbUrl} image={!!it && isImage(it)} title={it ? it.title : "?"} at={8} /></div>
                <span className="min-w-0 flex-1 basis-28 truncate">{it ? titleOf(it) : "Removed item"}{it?.needs && <span className="ml-2 text-xs text-amber">{NEEDS[it.needs]}</span>}</span>
                {it && isImage(it) ? (
                  <Select aria-label="Seconds on screen" className="!w-24" value={String(p.secs || "")} onChange={(e) => setList(list.map((x, k) => (k === i ? { ...x, secs: e.target.value ? Number(e.target.value) : null } : x)))}>
                    <option value="">{f.imageSecs} s</option>{[5, 8, 10, 15, 20, 30, 60].map((n) => <option key={n} value={String(n)}>{n} s</option>)}
                  </Select>
                ) : <span className="text-xs tabular-nums text-mute">{it ? len(it.durationSec) : ""}</span>}
                <span className="ml-auto flex">
                  <Button size="sm" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-4" /></Button>
                  <Button size="sm" variant="ghost" aria-label="Move down" disabled={i === list.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-4" /></Button>
                  <Button size="sm" variant="ghost" aria-label="Take out of the playlist" onClick={() => setList(list.filter((_, k) => k !== i))}><X className="size-4" /></Button>
                </span>
              </li>
            ); })}
            {!list.length && <li className="px-3 py-4 text-center text-sm text-mute">Empty: this channel shows nothing until you add something.</li>}
          </ol>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1 basis-56"><Label>Add from the library</Label><Select value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose…</option>{options.map((i) => <option key={i.id} value={i.id}>{KIND[i.kind]}: {titleOf(i)}</option>)}</Select></div>
            <Button variant="ghost" disabled={!pick} onClick={() => { setList([...list, { mediaId: pick, secs: null }]); setPick(""); }}><Plus className="size-4" />Add</Button>
          </div>
        </EditSection>
      )}
      {ch && part === "schedule" && <ChannelSchedule ch={ch} options={options} />}
    </EditPanel>
  );
}

/** Set times on a channel: a title at a time on chosen days, over the loop. Changes apply at once (no Save needed). */
function ChannelSchedule({ ch, options }: { ch: TvChannel; options: MediaItem[] }) {
  const toast = useToast();
  const g = useAsync(() => get<TvGuide>(`/v1/media/channels/${ch.id}/guide?day=${today()}`), [ch.id]);
  const [f, setF] = useState({ mediaId: "", time: "20:00", days: [...DAY_KEYS] as DayKey[], fromDate: "", toDate: "" });
  const [addErr, setAddErr] = useState("");
  const add = async () => {
    setAddErr("");
    try {
      await post(`/v1/media/channels/${ch.id}/slots`, { mediaId: f.mediaId, time: f.time, days: [...f.days].sort().join(""), fromDate: f.fromDate || undefined, toDate: f.toDate || undefined });
      setF({ ...f, mediaId: "" }); await g.reload(); toast("Added to the schedule");
    } catch (e) { setAddErr(errText(e)); toast(errText(e), true); }
  };
  return (
    <EditSection title="Set times" hint="These play at the chosen time on the chosen days; the loop carries on around them. Changes apply straight away.">
      {!g.data ? <Loading /> : (
        <ul className="media-slots divide-y divide-edge/10 rounded-lg border border-edge/10">
          {g.data.slots.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm" data-slot={s.id}>
              <span className="w-24 font-mono tabular-nums">{s.time}{s.endTime && <span className="text-mute">–{s.endTime}</span>}</span>
              <span className="min-w-0 flex-1 truncate">{s.title}<span className="block text-xs text-mute">{daysText(s.days)}{s.fromDate ? ` · from ${s.fromDate}` : ""}{s.toDate ? ` until ${s.toDate}` : ""}</span><SlotNote s={s} /></span>
              <TwoStep label="Remove" run={async () => { try { await post(`/v1/media/slots/${s.id}/delete`); await g.reload(); toast("Taken off the schedule"); } catch (e) { toast(errText(e), true); } }} className="h-8 px-3 text-xs" />
            </li>
          ))}
          {!g.data.slots.length && <li className="px-3 py-4 text-center text-sm text-mute">Nothing at set times: the channel just loops.</li>}
        </ul>
      )}
      <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
        <div><Label>Title</Label><Select value={f.mediaId} onChange={(e) => setF({ ...f, mediaId: e.target.value })}><option value="">Choose…</option>{options.filter((i) => !isImage(i)).map((i) => <option key={i.id} value={i.id}>{titleOf(i)}</option>)}</Select></div>
        <div><Label>At</Label><Input type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></div>
      </div>
      <div><Label>On</Label><ChipToggles label="Days" options={DAY_OPTS} value={f.days} onChange={(v) => setF({ ...f, days: v })} /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label>From (optional)</Label><Input type="date" value={f.fromDate} onChange={(e) => setF({ ...f, fromDate: e.target.value })} /></div>
        <div><Label>Until (optional)</Label><Input type="date" value={f.toDate} onChange={(e) => setF({ ...f, toDate: e.target.value })} /></div>
      </div>
      <div><AsyncButton onClick={add} disabled={!f.mediaId || !f.days.length || !f.time} className="media-add-slot"><CalendarDays className="size-4" />Add to the schedule</AsyncButton></div>
      {addErr && <p className="media-slot-error text-sm text-red-soft" role="alert">{addErr}</p>}
    </EditSection>
  );
}

// ------------------------------------------------------------------ library
type ConvertStatus = {
  store: boolean; converter: boolean; folder?: string; unreachable?: string; updatedAt?: string | null; passAt?: string | null; everyMin?: number; keepOriginals?: boolean;
  state?: "idle" | "checking" | "working" | "converting" | "busy_elsewhere";
  current?: { file: string; title?: string; how: string; startedAt: string; elapsedS: number; lengthS: number; doneS: number; pct: number; etaS: number | null; speed: string } | null;
  films?: { total: number; ready: number; converting: number; waiting: number; waitingForRoom: number; failed: number };
  recent?: { at: string; tookS: number; lengthS: number; how: string; file: string; title?: string }[];
  flagged?: { at: string; reason: string; file: string; title?: string }[];
};
const took = (s: number) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : len(s));
function Bar({ pct, className, label }: { pct: number; className?: string; label: string }) {
  return <div className={cx("h-2 overflow-hidden rounded-full bg-edge/10", className)} role="progressbar" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><div className="h-full rounded-full bg-gold" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></div>;
}
/** The media server's film converter for this property: the film being converted (percentage, time so far and left), how
 *  many are done, the time each took, and files flagged as unsafe (set aside on the box, never listed or played). */
function ConverterCard() {
  const { pid } = usePortal();
  const c = useAsync(() => get<ConvertStatus>(`/v1/properties/${pid}/media/convert`), [pid]);
  const busy = !!c.data && ["converting", "working", "checking"].includes(String(c.data.state));
  const again = useRef(c.reload); again.current = c.reload;
  useEffect(() => { const t = setInterval(() => again.current(), busy ? 5000 : 60000); return () => clearInterval(t); }, [busy]);
  const s = c.data;
  if (!s || !s.store) return null;
  if (!s.converter) return <Card className="media-converter p-4 text-sm text-mute">{s.unreachable ? `The media server cannot be reached: ${s.unreachable}` : "The film converter is not running on the media server yet (docs/media-server.md, \"The film converter\")."}</Card>;
  const f = s.films!, cur = s.current, flagged = s.flagged || [], recent = s.recent || [];
  const stale = s.updatedAt && Date.now() - Date.parse(s.updatedAt) > ((s.everyMin || 10) * 2 + 5) * 60000;
  const overall = f.total ? (f.ready / f.total) * 100 : 100;
  return (
    <Card className="media-converter space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Clapperboard className="size-5 text-gold" />
        <div className="min-w-0 flex-1"><div className="font-semibold">Film converter on the media server</div>
          <div className="text-xs text-mute">Checks every file for safety, then makes films play everywhere with sound{s.updatedAt ? ` · last report ${when(s.updatedAt)}` : ""}</div></div>
        <StatusPill tone={stale ? "red" : cur || s.state === "busy_elsewhere" ? "aqua" : f.waiting ? "amber" : "green"}>{stale ? "Not reporting" : cur ? "Converting" : s.state === "busy_elsewhere" ? "Busy with another property" : s.state === "checking" ? "Checking" : f.waiting ? "Waiting" : "All done"}</StatusPill>
      </div>
      <div className="converter-overall text-sm"><div className="mb-1 flex justify-between"><span>{f.ready} of {f.total} film{f.total === 1 ? "" : "s"} ready</span><b>{Math.floor(overall)}%</b></div><Bar pct={overall} label="Films ready" />
        <div className="mt-1 text-xs text-mute">{[f.waiting - f.waitingForRoom && `${f.waiting - f.waitingForRoom} waiting`, f.waitingForRoom && `${f.waitingForRoom} waiting for disk room`, f.failed && `${f.failed} failed`, flagged.length && `${flagged.length} flagged`].filter(Boolean).join(" · ") || "Nothing waiting"}</div></div>
      {cur && (
        <div className="converter-current rounded-lg bg-edge/[0.04] p-3 text-sm">
          <div className="flex justify-between gap-2"><span className="converter-title min-w-0 truncate font-medium" title={cur.file}>{cur.title || cur.file}</span><b className="converter-pct">{cur.pct}%</b></div>
          <Bar pct={cur.pct} className="my-1.5" label={`Converting ${cur.title || cur.file}`} />
          <div className="converter-left">{cur.etaS != null ? `About ${took(cur.etaS)} left` : "Working out the time left"}</div>
          <details className="converter-detail mt-1 text-xs text-mute"><summary className="cursor-pointer">Details</summary>
            <ul className="mt-1 space-y-0.5"><li>{took(cur.elapsedS)} so far, {len(cur.doneS)} of {len(cur.lengthS)} done{cur.speed ? `, at ${cur.speed} speed` : ""}</li><li>{cur.how}</li><li className="break-all font-mono">{cur.file}</li></ul>
          </details>
        </div>
      )}
      {flagged.length > 0 && (
        <div className="converter-flagged rounded-lg border border-red/30 p-3 text-sm">
          <div className="font-semibold text-red-soft">Flagged and set aside ({flagged.length})</div>
          <div className="text-xs text-mute">Moved to library/.quarantine on the media server. They are never listed, scheduled or played; delete them there once checked.</div>
          <ul className="mt-1 space-y-0.5 text-xs">{flagged.slice(0, 20).map((x) => <li key={x.at + x.file} className="break-words"><b title={x.file}>{x.title || x.file}</b> <span className="font-mono break-all text-mute">({x.file})</span>: {x.reason} <span className="text-mute">({when(x.at)})</span></li>)}</ul>
        </div>
      )}
      {recent.length > 0 && (
        <details className="converter-recent text-sm"><summary className="cursor-pointer text-xs font-semibold text-mute">Converted recently ({recent.length})</summary>
          <ul className="mt-1 divide-y divide-edge/10">{recent.map((x) => (
            <li key={x.at + x.file} className="py-1.5"><div className="truncate font-medium" title={x.file}>{x.title || x.file}</div>
              <div className="text-xs text-mute"><b className="text-fg">took {took(x.tookS)}</b> · {len(x.lengthS)} film · {x.how} · {when(x.at)}</div></li>
          ))}</ul>
        </details>
      )}
    </Card>
  );
}
function Library({ d, reload }: { d: MediaOverview; reload: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [kind, setKind] = useState<"" | MediaKind>("");
  const [q, setQ] = useState("");
  const lib = useAsync(() => get<{ items: MediaItem[] }>(`/v1/properties/${pid}/media/library?kind=${kind}&q=${encodeURIComponent(q)}`), [pid, kind, q], { live: (e) => e.type === "media" && e.propertyId === pid });
  const [preview, setPreview] = useState<MediaItem | null>(null);
  const [edit, setEdit] = useState<MediaItem | null>(null);
  const scan = async () => {
    try { const r = await post<{ note: string }>(`/v1/properties/${pid}/media/scan`); reload(); await lib.reload(); toast(r.note); } catch (e) { toast(errText(e), true); }
  };
  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <FolderSync className="size-5 text-gold" />
          <div className="min-w-0 flex-1 text-sm"><div className="font-semibold">Media folder on the property's server</div><div className="media-folder truncate font-mono text-xs text-mute">{d.settings.folderPath}</div>
            <div className="text-xs text-mute">{d.settings.lastScanAt ? `Last looked ${when(d.settings.lastScanAt)}: ${d.settings.lastScanNote}` : "Not looked at yet"}</div></div>
          {d.can.manage && <AsyncButton variant="ghost" onClick={scan} className="media-scan"><FolderSync className="size-4" />Look for new files</AsyncButton>}
          {d.can.manage && <Uploader maxMb={d.settings.maxUploadMb} onDone={() => { reload(); lib.reload(); }} />}
        </div>
        <p className="mt-2 text-xs text-mute">Copy films into <b>Films</b>, series into <b>Shows</b> (names like "Series S01E02"), adverts into <b>Adverts</b>. MP4 (H.264) and WebM play on every TV. On a media server, MKV, AVI and MOV files, DTS or Dolby sound and x265 are converted to MP4 by themselves, one film at a time: scan again later.</p>
      </Card>
      {d.can.manage && <ConverterCard />}
      <div className="flex flex-wrap items-center gap-2">
        {(["", "film", "episode", "video", "advert", "image"] as const).map((k) => (
          <button key={k || "all"} onClick={() => setKind(k)} aria-pressed={kind === k} className={cx("cursor-pointer rounded-full px-3 py-1 text-xs font-semibold", kind === k ? "bg-gold text-ink" : "bg-edge/10 text-mute hover:text-fg")}>{k ? `${KIND[k]}s` : "Everything"}</button>
        ))}
        <Input className="ml-auto w-56" placeholder="Search titles" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the library" />
      </div>
      {!lib.data ? <Loading /> : (
        <ChartCard title="Library" sub={`${lib.data.items.length} items`} csv={() => download("maiki-media-library", [["Title", "Kind", "Series", "Season", "Episode", "Year", "Length (s)", "Size (bytes)", "Source", "File", "Needs"], ...lib.data!.items.map((i) => [i.title, KIND[i.kind], i.series, i.season, i.episode, i.year, i.durationSec, i.sizeBytes, i.source, i.file, i.needs])])}>
          <div className="media-library divide-y divide-edge/10">
            {lib.data.items.map((i) => (
              <div key={i.id} className="flex flex-wrap items-center gap-3 py-2 text-sm" data-item={i.id}>
                {/* the media server's picture when it has made one; otherwise an icon (no still cut from each video here) */}
                {i.thumbUrl ? <span className="media-thumb aspect-video w-20 shrink-0 overflow-hidden rounded-md bg-field"><Artwork url={null} thumb={i.thumbUrl} title={i.title} /></span>
                  : isImage(i) ? <ImageIcon className="size-4 text-mute" /> : <Film className="size-4 text-mute" />}
                <div className="min-w-0 flex-1"><div className="truncate font-medium">{i.kind === "episode" && i.series ? `${i.series} · S${String(i.season ?? 0).padStart(2, "0")}E${String(i.episode ?? 0).padStart(2, "0")} · ` : ""}{i.title}{i.year ? ` (${i.year})` : ""}</div>
                  <div className="truncate text-xs text-mute">{KIND[i.kind]} · {isImage(i) ? "picture" : len(i.durationSec)} · {size(i.sizeBytes)} · {i.source === "folder" ? i.file : "uploaded"}</div></div>
                {i.needs && <Chip className="text-amber">{NEEDS[i.needs]}</Chip>}
                {i.url && <Button size="sm" variant="ghost" onClick={() => setPreview(i)} className="media-preview"><MonitorPlay className="size-4" />Preview</Button>}
                {d.can.manage && <Button size="sm" variant="ghost" onClick={() => setEdit(i)}>Edit</Button>}
              </div>
            ))}
            {!lib.data.items.length && <Nothing>Nothing here yet. Put files in the media folder and press "Look for new files", or upload.</Nothing>}
          </div>
        </ChartCard>
      )}
      {preview && <Preview item={preview} onClose={() => setPreview(null)} />}
      {edit && <EditItem item={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); lib.reload(); reload(); }} />}
    </div>
  );
}
/** A film or video with its sound on and no download button (nor "Save video as" on right-click). Opening it is a
 *  click, so browsers let it start with sound; if one still refuses, it starts muted and the sound button turns it on. */
function FilmVideo({ src, className, label, autoPlay = true }: { src?: string; className?: string; label: string; autoPlay?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v || !autoPlay) return;
    v.muted = false;
    v.play().catch(() => { v.muted = true; v.play().catch(() => { /* the play button is there */ }); });
  }, [src, autoPlay]);
  return <video ref={ref} className={`${className || ""} film-video`} src={src} controls controlsList="nodownload" playsInline aria-label={label} onContextMenu={(e) => e.preventDefault()} />;
}
function Preview({ item, onClose }: { item: MediaItem; onClose: () => void }) {
  return (
    <Sheet title={`Preview ${item.title}`} onClose={onClose} className="media-preview"
      hero={isImage(item) ? <img src={item.url} alt={item.title} className="cine-art" /> : <FilmVideo src={item.url} className="cine-art" label={item.title} autoPlay={!reducedMotion()} />}>
      <h2 className="text-xl font-bold">{item.title}</h2>
      <div className="mt-1 text-sm text-mute">{KIND[item.kind]} · {isImage(item) ? "picture" : len(item.durationSec)} · {size(item.sizeBytes)}</div>
    </Sheet>
  );
}
/** Under a programme at a set time: why it will not play, or what it runs into. */
function SlotNote({ s }: { s: TvSlot }) {
  if (s.problem === "missing") return <span className="media-slot-problem mt-0.5 block text-xs text-red-soft">The video was removed: this will not play</span>;
  if (s.problem === "cannot_play") return <span className="media-slot-problem mt-0.5 block text-xs text-red-soft">It has no length or cannot be shown here: this will not play</span>;
  if (s.clash) return <span className="media-slot-clash mt-0.5 block text-xs text-amber-soft">Clashes with {s.clash.title}, {s.clash.span} ({s.clash.days}): not shown then</span>;
  return null;
}
function EditItem({ item, onClose, onSaved }: { item: MediaItem; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const image = isImage(item);
  const start = useMemo(() => ({ title: item.title, kind: item.kind, series: item.series, season: item.season == null ? "" : String(item.season), episode: item.episode == null ? "" : String(item.episode), year: item.year == null ? "" : String(item.year), rating: item.rating, genre: item.genre, description: item.description, durationMin: item.durationSec ? String(Math.round((item.durationSec / 60) * 10) / 10) : "", onDemand: item.onDemand !== false }), [item]);
  const [f, setF] = useState(start);
  const dirty = JSON.stringify(f) !== JSON.stringify(start);
  const save = async () => {
    try {
      await post(`/v1/media/items/${item.id}`, { title: f.title, kind: f.kind, series: f.series, season: f.season === "" ? null : Number(f.season), episode: f.episode === "" ? null : Number(f.episode), year: f.year === "" ? null : Number(f.year), rating: f.rating, genre: f.genre, description: f.description, onDemand: f.onDemand,
        ...(image ? {} : { durationSec: f.durationMin === "" ? null : Math.round(Number(f.durationMin) * 60) }) });
      toast("Saved"); onSaved();
    } catch (e) { toast(errText(e), true); }
  };
  return (
    <EditPanel title={item.title} sub={`${KIND[item.kind]} · ${image ? "picture" : len(item.durationSec)} · ${size(item.sizeBytes)} · ${item.source === "folder" ? item.file : "uploaded"}`}
      onClose={onClose} onSave={save} dirty={dirty} canSave={!!f.title.trim()} className="media-edit"
      danger={<TwoStep label={item.source === "upload" ? "Delete" : "Hide"} confirm={item.source === "upload" ? "Tap again: the file is deleted" : "Tap again: it stays in the folder"} run={async () => { try { await post(`/v1/media/items/${item.id}/delete`); toast("Removed"); onSaved(); } catch (e) { toast(errText(e), true); } }} />}>
      <EditSection title="What it is">
        <div><Label>Title</Label><Input value={f.title} maxLength={120} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label>Kind</Label><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as MediaKind })}>{(image ? ["advert", "image"] : ["film", "episode", "video", "advert"]).map((k) => <option key={k} value={k}>{KIND[k as MediaKind]}</option>)}</Select></div>
          <div><Label>Age rating</Label><Select value={f.rating} onChange={(e) => setF({ ...f, rating: e.target.value as AgeRating })}><option value="all">Everyone</option><option value="pg">PG</option><option value="16">16+</option><option value="18">18+</option></Select></div>
        </div>
        {f.kind === "episode" && <div className="grid grid-cols-3 gap-3"><div className="col-span-3"><Label>Series</Label><Input value={f.series} onChange={(e) => setF({ ...f, series: e.target.value })} /></div><div><Label>Season</Label><Input inputMode="numeric" value={f.season} onChange={(e) => setF({ ...f, season: e.target.value.replace(/\D/g, "") })} /></div><div><Label>Episode</Label><Input inputMode="numeric" value={f.episode} onChange={(e) => setF({ ...f, episode: e.target.value.replace(/\D/g, "") })} /></div></div>}
      </EditSection>
      <EditSection title="Details shown to staff and guests">
        <div className="grid gap-3 sm:grid-cols-3">
          {f.kind === "film" && <div><Label>Year</Label><Input inputMode="numeric" value={f.year} onChange={(e) => setF({ ...f, year: e.target.value.replace(/\D/g, "").slice(0, 4) })} /></div>}
          {!image && <div><Label>Length (minutes)</Label><Input inputMode="decimal" value={f.durationMin} onChange={(e) => setF({ ...f, durationMin: e.target.value.replace(/[^\d.]/g, "") })} /></div>}
          <div><Label>Genre</Label><Input value={f.genre} maxLength={40} onChange={(e) => setF({ ...f, genre: e.target.value })} /></div>
        </div>
        <div><Label>Description</Label><Textarea rows={3} maxLength={600} value={f.description} placeholder="One or two lines for the TV & media page and the details" onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
        {(f.kind === "film" || f.kind === "episode") && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="media-item-on-demand" checked={f.onDemand} onChange={(e) => setF({ ...f, onDemand: e.target.checked })} />Guests can pick it on demand on room TVs (when films on demand is on)</label>}
      </EditSection>
    </EditPanel>
  );
}
/** Uploads in 8 MB pieces, 3 at a time, so a film of several GB goes up quickly without hitting any time limit, with progress. */
function Uploader({ maxMb, onDone }: { maxMb: number; onDone: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<MediaKind>("advert");
  const [pct, setPct] = useState<number | null>(null);
  const send = async (file: File) => {
    if (file.size > maxMb * 1048576) return toast(`Files up to ${maxMb} MB`, true);
    setPct(0);
    let id: string | null = null;
    try {
      const s = await post<{ uploadId: string; chunkBytes: number }>(`/v1/properties/${pid}/media/uploads`, { name: file.name, size: file.size, kind: file.type.startsWith("image/") && kind !== "advert" ? "image" : kind });
      id = s.uploadId;
      const pieces = Math.ceil(file.size / s.chunkBytes);
      let next = 0, done = 0, stop = false;
      const sendPiece = async (i: number) => {
        const off = i * s.chunkBytes, part = file.slice(off, off + s.chunkBytes);
        const url = `/v1/media/uploads/${s.uploadId}/chunk?pid=${encodeURIComponent(pid)}&offset=${off}`;
        // a dropped connection or a full server: try that piece three more times (the server writes each offset once, so no double bytes)
        for (let tries = 0; ; tries++) {
          try { await postBytes(url, part); return; } catch (e) {
            const st = (e as { status?: number }).status;
            // the answer to an earlier try was lost, but the piece was written: the server is already past it
            if (tries > 0 && st === 409 && Number(/has (\d+) bytes/.exec((e as Error).message)?.[1]) >= off + part.size) return;
            if (stop || tries >= 3 || (st && st !== 400 && st !== 429 && st < 500)) throw e;
            await new Promise((r) => setTimeout(r, 1500 * (tries + 1)));
          }
        }
      };
      // 3 pieces on the way at once: the next one travels while the server writes the one before
      const lane = async () => {
        while (!stop && next < pieces) {
          try { await sendPiece(next++); } catch (e) { stop = true; throw e; }
          setPct(Math.round((++done / pieces) * 100));
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, pieces) }, lane));
      await post(`/v1/media/uploads/${s.uploadId}/finish`, { propertyId: pid });
      id = null;
      toast(`"${file.name}" is in the library`); onDone();
    } catch (e) {
      toast(errText(e), true);
      if (id) post(`/v1/media/uploads/${id}/cancel`, { propertyId: pid }).catch(() => { /* already gone */ }); // frees the server's half file
    } finally { setPct(null); if (input.current) input.current.value = ""; }
  };
  return (
    <span className="flex items-center gap-2">
      <Select aria-label="Upload as" className="w-32" value={kind} onChange={(e) => setKind(e.target.value as MediaKind)}>{(["advert", "video", "film", "image"] as MediaKind[]).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}</Select>
      <input ref={input} type="file" accept="video/mp4,video/webm,image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => e.target.files?.[0] && send(e.target.files[0])} data-upload />
      <Button onClick={() => input.current?.click()} disabled={pct !== null} className="media-upload"><Upload className="size-4" />{pct !== null ? `Uploading ${Math.min(100, pct)}%` : "Upload"}</Button>
    </span>
  );
}

// ------------------------------------------------------------------ adverts
function Adverts({ d }: { d: MediaOverview }) {
  const { pid } = usePortal();
  const c = useAsync(() => get<{ days: string[]; campaigns: AdCampaign[] }>(`/v1/properties/${pid}/media/campaigns?days=14`), [pid], { live: (e) => e.type === "media" && e.propertyId === pid });
  const lib = useAsync(() => get<{ items: MediaItem[] }>(`/v1/properties/${pid}/media/library?kind=advert`), [pid]);
  const [edit, setEdit] = useState<AdCampaign | "new" | null>(null);
  const tone = { running: "green", scheduled: "aqua", ended: "mute", paused: "amber" } as const;
  return (
    <div className="space-y-5">
      {!c.data ? <Loading /> : (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <ChartCard title="Advert plays, last 14 days" sub="Counted by the screens as each advert starts" className="media-ad-plays"
            csv={() => download("maiki-advert-plays", [["Campaign", ...c.data!.days], ...c.data!.campaigns.map((x) => [x.name, ...x.perDay])])}
            table={<SimpleTable head={["Campaign", "Plays", "Screens", "State"]} rows={c.data.campaigns.map((x) => [x.name, x.plays, x.screens, x.state])} />}>
            {c.data.campaigns.some((x) => x.plays) ? <BarList rows={c.data.campaigns.map((x) => ({ key: x.id, label: x.name, value: x.plays, text: `${x.plays.toLocaleString("en-GB")} plays · ${x.screens} screens`, tip: `${x.name}: ${x.plays.toLocaleString("en-GB")} plays on ${x.screens} screens in 14 days` }))} /> : <Nothing>No advert plays recorded yet. Screens report each advert as it starts.</Nothing>}
          </ChartCard>
          <Card className="media-campaigns p-4">
            <div className="flex items-center gap-3"><div className="flex-1 font-semibold">Campaigns</div>{d.can.manage && <Button size="sm" onClick={() => setEdit("new")} className="media-add-campaign"><Plus className="size-4" />New campaign</Button>}</div>
            <div className="mt-2 divide-y divide-edge/10">
              {c.data.campaigns.map((x) => (
                <button type="button" key={x.id} className="flex w-full cursor-pointer flex-wrap items-center gap-3 py-2.5 text-left text-sm hover:bg-edge/[0.03]" onClick={() => setEdit(x)} data-campaign={x.id}>
                  <div className="min-w-0 flex-1"><div className="truncate font-medium">{x.name}</div><div className="text-xs text-mute">{x.mediaTitle} · {x.image ? "picture" : len(x.durationSec)} · {x.startsOn}{x.endsOn ? ` to ${x.endsOn}` : " onwards"} · {x.channelIds.length ? `${x.channelIds.length} channel(s)` : "all channels"} · weight {x.weight}</div></div>
                  <StatusPill tone={tone[x.state]}>{x.state}</StatusPill>
                  <span className="text-xs text-gold">{d.can.manage ? "Edit" : "Open"}</span>
                </button>
              ))}
              {!c.data.campaigns.length && <Nothing>No campaigns yet.</Nothing>}
            </div>
          </Card>
        </div>
      )}
      {edit && <CampaignEditor x={edit === "new" ? null : edit} d={d} ads={lib.data?.items || []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); c.reload(); }} />}
    </div>
  );
}
function CampaignEditor({ x, d, ads, onClose, onSaved }: { x: AdCampaign | null; d: MediaOverview; ads: MediaItem[]; onClose: () => void; onSaved: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const start = useMemo(() => ({ name: x?.name || "", mediaId: x?.mediaId || "", startsOn: x?.startsOn || today(), endsOn: x?.endsOn || "", weight: String(x?.weight || 1), channelIds: x?.channelIds || [], active: x ? x.active : true }), [x]);
  const [f, setF] = useState(start);
  const dirty = JSON.stringify(f) !== JSON.stringify(start);
  const save = async () => {
    const body = { ...f, endsOn: f.endsOn || null, weight: Number(f.weight) };
    try {
      if (x) await post(`/v1/media/campaigns/${x.id}`, body); else await post(`/v1/properties/${pid}/media/campaigns`, body);
      toast(x ? "Campaign saved" : f.active ? "Campaign is running" : "Campaign saved, paused"); onSaved();
    } catch (e) { toast(errText(e), true); }
  };
  const usable = ads.filter((i) => (i.playable && !i.needs) || i.id === f.mediaId);
  return (
    <EditPanel title={x ? x.name : "New campaign"} sub={x ? `${x.state} · ${x.plays.toLocaleString("en-GB")} plays on ${x.screens} screens in 14 days` : `Adverts play in breaks every ${d.settings.adEveryMin} minutes (${d.settings.adsPerBreak} per break) on channels with adverts on.`}
      onClose={onClose} onSave={save} dirty={dirty} canSave={!!f.name.trim() && !!f.mediaId} saveLabel={x ? "Save campaign" : "Start campaign"} readOnly={!d.can.manage} className="media-campaign-editor"
      danger={x && <TwoStep label="Remove campaign" run={async () => { try { await post(`/v1/media/campaigns/${x.id}/delete`); toast("Campaign removed"); onSaved(); } catch (e) { toast(errText(e), true); } }} />}>
      <EditSection title="The advert">
        <div><Label>Campaign name</Label><Input value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Spa weekend, December" /></div>
        <div><Label>Advert from the library</Label><Select value={f.mediaId} onChange={(e) => setF({ ...f, mediaId: e.target.value })}><option value="">Choose…</option>{usable.map((i) => <option key={i.id} value={i.id}>{i.title}{isImage(i) ? " (picture)" : ` (${len(i.durationSec)})`}</option>)}</Select></div>
      </EditSection>
      <EditSection title="When and where" hint="With no channel chosen it plays on every channel that has adverts on. A higher weight plays more often.">
        <div className="grid gap-3 sm:grid-cols-3">
          <div><Label>From</Label><Input type="date" value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} /></div>
          <div><Label>Until (optional)</Label><Input type="date" value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></div>
          <div><Label>Weight</Label><Select value={f.weight} onChange={(e) => setF({ ...f, weight: e.target.value })} className="media-campaign-weight">{[1, 2, 3, 5, 10].map((w) => <option key={w} value={String(w)}>{w === 1 ? "1 (normal)" : `${w}× as often`}</option>)}</Select></div>
        </div>
        <div><Label>Channels</Label><ChipToggles label="Channels" options={d.channels.map((ch) => ({ key: ch.id, label: `${ch.number} ${ch.name}` }))} value={f.channelIds} onChange={(v) => setF({ ...f, channelIds: v })} /></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />Running (untick to pause it)</label>
      </EditSection>
    </EditPanel>
  );
}

// ------------------------------------------------------------------ screens: every room's TV, plus lobby and other screens
type RoomTvState = "on" | "off" | "none";
const roomTvState = (r: RoomTv): RoomTvState => (r.screens.some((s) => s.online) ? "on" : r.screens.length ? "off" : "none");

function Screens({ d, reload }: { d: MediaOverview; reload: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const now = useNow(15000);
  const rooms = useAsync(() => (d.can.setup ? get<RoomBoard>(`/v1/properties/${pid}/rooms`) : Promise.resolve(null)), [pid, d.can.setup]);
  const roomList = rooms.data?.rooms.map((r) => ({ id: r.id, number: r.number })) || d.roomTvs.map((r) => ({ id: r.roomId, number: r.number }));
  const [filter, setFilter] = useState<"all" | RoomTvState>("all");
  const [pair, setPair] = useState<PairInit | null>(null);
  const [edit, setEdit] = useState<TvScreen | null>(null);
  const [bulk, setBulk] = useState({ place: "all", channelId: d.channels[0]?.id || "" });
  const counts = { on: 0, off: 0, none: 0 } as Record<RoomTvState, number>;
  for (const r of d.roomTvs) counts[roomTvState(r)]++;
  const floors = useMemo(() => {
    const m = new Map<number, RoomTv[]>();
    for (const r of d.roomTvs) if (filter === "all" || roomTvState(r) === filter) m.set(r.floor, [...(m.get(r.floor) || []), r]);
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  }, [d.roomTvs, filter]);
  const roomIds = new Set(d.roomTvs.map((r) => r.roomId));
  const others = d.screens.filter((s) => !s.roomId || !roomIds.has(s.roomId));
  const openRoom = (r: RoomTv) => {
    const s = r.screens[0] && d.screens.find((x) => x.id === r.screens[0].id);
    if (s) setEdit(s);
    else if (d.can.setup) setPair({ place: "room", roomId: r.roomId, name: `Room ${r.number} TV` });
  };
  return (
    <div className="space-y-5">
      {d.roomTvs.length > 0 && (
        <ChartCard title="Room TVs" sub={`${d.roomTvsConnected} of ${d.roomTvsTotal} rooms connected to Maiki TV · ${counts.on} on now`} className="media-room-tvs"
          actions={<div className="cine-chips" role="group" aria-label="Show">{([["all", `All ${d.roomTvs.length}`], ["on", `On ${counts.on}`], ["off", `Off ${counts.off}`], ["none", `Not connected ${counts.none}`]] as const).map(([k, label]) => <button key={k} type="button" className="cine-chip" aria-pressed={filter === k} data-filter={k} onClick={() => setFilter(k)}>{label}</button>)}</div>}>
          <div className="roomtv-wrap">
            {floors.map(([floor, list]) => (
              <div key={floor} className="roomtv-floor">
                <div className="roomtv-floor-label">Floor {floor}</div>
                <div className="roomtv-grid">
                  {list.map((r) => { const st = roomTvState(r); const s = r.screens[0]; return (
                    <button key={r.roomId} type="button" className="roomtv" data-room-tv={r.number} data-state={st} data-device={r.device} onClick={() => openRoom(r)}
                      data-guest={r.guestIn ? "1" : "0"} aria-label={`Room ${r.number}: ${st === "none" ? "TV not connected to Maiki TV" : st === "on" ? `on, ${s.channelName || "no channel"}` : "connected, off"}${r.guestIn ? ", guest in" : ""}`}>
                      <div className="roomtv-num">{r.number}</div>
                      <div className="roomtv-what">{st === "none" ? (d.can.setup ? "Connect" : "Not connected") : st === "on" ? s.nowPlaying || s.channelName || "On" : `Off · ${s.channelName || "no channel"}`}</div>
                      {r.device === "offline" && <div className="roomtv-warn">TV reported off</div>}
                      {r.guestIn && <div className="roomtv-guest">Guest in</div>}
                    </button>
                  ); })}
                </div>
              </div>
            ))}
            {!floors.length && <Nothing>No room TVs match.</Nothing>}
          </div>
        </ChartCard>
      )}
      <ChartCard title="Other screens" sub="Lobby, restaurant, gym and other shared screens" className="media-screens"
        csv={() => download("maiki-screens", [["Name", "Place", "Room", "Channel", "On", "Last seen", "Playing", "Device"], ...d.screens.map((s) => [s.name, PLACE[s.place], s.roomNumber, s.channelName, s.online ? "yes" : "no", s.lastSeenAt, s.nowPlaying, s.device])])}
        actions={d.can.setup ? <Button size="sm" onClick={() => setPair({ place: "lobby", roomId: "", name: "" })} className="media-pair-open"><Tv className="size-4" />Pair a screen</Button> : undefined}>
        <div className="divide-y divide-edge/10">
          {others.map((s) => (
            <button type="button" key={s.id} className="flex w-full cursor-pointer flex-wrap items-center gap-3 py-2.5 text-left text-sm hover:bg-edge/[0.03]" data-screen={s.id} onClick={() => setEdit(s)}>
              <StatusPill tone={s.online ? "green" : "mute"} pulse={s.online}>{s.online ? "On" : "Off"}</StatusPill>
              <div className="min-w-0 flex-1"><div className="truncate font-medium">{s.name}</div>
                <div className="truncate text-xs text-mute">{PLACE[s.place]}{s.roomNumber ? ` ${s.roomNumber}` : ""} · {s.channelName || "no channel"} · {s.online ? (s.nowPlaying ? `playing ${s.nowPlaying}` : "on") : `last seen ${ago(s.lastSeenAt, now)}`}</div></div>
              <span className="text-xs text-gold">{d.can.manage ? "Edit" : "Open"}</span>
            </button>
          ))}
          {!others.length && <Nothing>No other screens yet.</Nothing>}
        </div>
      </ChartCard>
      {d.can.manage && d.screens.length > 0 && (
        <Card className="p-4"><div className="flex flex-wrap items-end gap-3">
          <div className="font-semibold">Put a channel on many screens</div>
          <div><Label>Screens</Label><Select value={bulk.place} onChange={(e) => setBulk({ ...bulk, place: e.target.value })}><option value="all">All screens</option>{PLACES.map((p) => <option key={p} value={p}>{PLACE[p]}</option>)}</Select></div>
          <div><Label>Channel</Label><Select value={bulk.channelId} onChange={(e) => setBulk({ ...bulk, channelId: e.target.value })}>{d.channels.map((c) => <option key={c.id} value={c.id}>{c.number} · {c.name}</option>)}</Select></div>
          <AsyncButton className="media-tune-all" onClick={async () => { try { const r = await post<{ tuned: number; channel: string }>(`/v1/properties/${pid}/media/screens/tune`, bulk); toast(`${r.tuned} screen(s) now on ${r.channel}`); reload(); } catch (e) { toast(errText(e), true); } }}>Switch them</AsyncButton>
        </div></Card>
      )}
      {pair && <PairPanel init={pair} d={d} rooms={roomList} onClose={() => setPair(null)} onPaired={() => { setPair(null); reload(); }} />}
      {edit && <ScreenEditor s={edit} d={d} rooms={roomList} now={now} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </div>
  );
}

type PairInit = { place: ScreenPlace; roomId: string; name: string };
function PairPanel({ init, d, rooms, onClose, onPaired }: { init: PairInit; d: MediaOverview; rooms: { id: string; number: string }[]; onClose: () => void; onPaired: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const [f, setF] = useState({ code: "", name: init.name, place: init.place, roomId: init.roomId, channelId: d.channels.find((c) => c.kind === "tv")?.id || d.channels[0]?.id || "", guestCanSwitch: true });
  const room = rooms.find((r) => r.id === f.roomId);
  const save = async () => {
    try { await post(`/v1/properties/${pid}/media/screens`, { ...f, roomId: f.place === "room" ? f.roomId : null }); toast(`${f.name} paired: it starts playing in a few seconds`); onPaired(); } catch (e) { toast(errText(e), true); }
  };
  return (
    <EditPanel title={init.roomId && room ? `Connect the TV in room ${room.number}` : "Pair a screen"} sub="Three steps, about a minute." onClose={onClose} onSave={save} dirty={f.code.length > 0}
      canSave={f.code.length === 6 && !!f.name.trim() && (f.place !== "room" || !!f.roomId)} saveLabel="Pair" className="media-pair">
      <EditSection title="1 · On the TV" hint="Open the TV's browser on the property network and go to this address. For TVs that start by themselves, make it the browser's start page.">
        <div className="font-mono text-sm"><b>{`${window.location.origin}/tv`}</b></div>
      </EditSection>
      <EditSection title="2 · Type the code it shows">
        <Input inputMode="numeric" autoComplete="off" className="media-pair-code max-w-[12rem] text-center font-mono text-2xl tracking-[.35em]" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.replace(/\D/g, "").slice(0, 6) })} placeholder="000000" aria-label="6-digit code" />
      </EditSection>
      <EditSection title="3 · Say where it is">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label>Name</Label><Input value={f.name} maxLength={60} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Room 203 TV, Lobby left…" /></div>
          <div><Label>Where</Label><Select value={f.place} onChange={(e) => setF({ ...f, place: e.target.value as ScreenPlace })}>{PLACES.map((p) => <option key={p} value={p}>{PLACE[p]}</option>)}</Select></div>
          {f.place === "room" && <div><Label>Room</Label><Select value={f.roomId} onChange={(e) => setF({ ...f, roomId: e.target.value })} className="media-pair-room"><option value="">Choose…</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.number}</option>)}</Select></div>}
          <div><Label>Starts on channel</Label><Select value={f.channelId} onChange={(e) => setF({ ...f, channelId: e.target.value })}>{d.channels.map((c) => <option key={c.id} value={c.id}>{c.number} · {c.name}</option>)}</Select></div>
        </div>
        {f.place === "room" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.guestCanSwitch} onChange={(e) => setF({ ...f, guestCanSwitch: e.target.checked })} />Guests can change the channel</label>}
      </EditSection>
    </EditPanel>
  );
}

function ScreenEditor({ s, d, rooms, now, onClose, onSaved }: { s: TvScreen; d: MediaOverview; rooms: { id: string; number: string }[]; now: number; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const start = useMemo(() => ({ name: s.name, place: s.place, roomId: s.roomId || "", channelId: s.channelId || "", guestCanSwitch: s.guestCanSwitch, castName: s.castName || "" }), [s]);
  const [f, setF] = useState(start);
  const dirty = JSON.stringify(f) !== JSON.stringify(start);
  const setup = d.can.setup;
  const save = async () => {
    // only send what changed: a channel change alone needs less permission than moving or renaming the screen
    const b: Record<string, unknown> = {};
    for (const k of Object.keys(f) as (keyof typeof f)[]) if (f[k] !== start[k]) b[k] = k === "roomId" || k === "channelId" ? f[k] || null : f[k];
    if (b.place !== undefined && f.place === "room") b.roomId = f.roomId || null;
    try { await post(`/v1/media/screens/${s.id}`, b); toast(`${f.name}: saved`); onSaved(); } catch (e) { toast(errText(e), true); }
  };
  return (
    <EditPanel title={s.name} sub={<>{s.online ? <span className="text-green">On{s.nowPlaying ? ` · playing ${s.nowPlaying}` : ""}</span> : `Off · last seen ${ago(s.lastSeenAt, now)}`} · paired {when(s.pairedAt)}</>}
      onClose={onClose} onSave={save} dirty={dirty} canSave={!!f.name.trim() && (f.place !== "room" || !!f.roomId)} readOnly={!d.can.manage} className="media-screen-editor"
      danger={setup && <TwoStep label="Unpair" confirm="Tap again: it stops playing" run={async () => { try { await post(`/v1/media/screens/${s.id}/delete`); toast(`${s.name} unpaired`); onSaved(); } catch (e) { toast(errText(e), true); } }} />}>
      <EditSection title="What it plays">
        <div><Label>Channel</Label><Select value={f.channelId} onChange={(e) => setF({ ...f, channelId: e.target.value })} className="media-screen-channel">{d.channels.map((c) => <option key={c.id} value={c.id}>{c.number} · {c.name}</option>)}</Select></div>
        {f.place === "room" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!setup} checked={f.guestCanSwitch} onChange={(e) => setF({ ...f, guestCanSwitch: e.target.checked })} />Guests can change the channel</label>}
      </EditSection>
      <EditSection title="Where it is" hint={setup ? undefined : "Only admins can rename or move a screen."}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label>Name</Label><Input value={f.name} maxLength={60} disabled={!setup} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div><Label>Where</Label><Select value={f.place} disabled={!setup} onChange={(e) => setF({ ...f, place: e.target.value as ScreenPlace })}>{PLACES.map((p) => <option key={p} value={p}>{PLACE[p]}</option>)}</Select></div>
          {f.place === "room" && <div><Label>Room</Label><Select value={f.roomId} disabled={!setup} onChange={(e) => setF({ ...f, roomId: e.target.value })}><option value="">Choose…</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.number}</option>)}</Select></div>}
          {f.place === "room" && <div><Label>Cast name</Label><Input className="media-screen-cast" value={f.castName} maxLength={60} disabled={!setup} placeholder={`Room ${rooms.find((r) => r.id === f.roomId)?.number || "204"} TV`} onChange={(e) => setF({ ...f, castName: e.target.value })} />
            <p className="mt-1 text-xs text-mute">The name this TV shows in a phone's Cast list. On Google TV: Settings → System → About → Device name. Use the same name here.</p></div>}
        </div>
      </EditSection>
      {s.device && <EditSection title="Device"><div className="break-words text-xs text-mute">{s.device}</div></EditSection>}
    </EditPanel>
  );
}

// ------------------------------------------------------------------ the media server (admins)
const STORE_STATUS: Record<MediaStore["status"], { tone: "green" | "red" | "mute"; label: string }> = { online: { tone: "green", label: "Connected" }, offline: { tone: "red", label: "Not reachable" }, unknown: { tone: "mute", label: "Not checked yet" } };
const gbText = (n: number | null | undefined) => (n == null ? "?" : n >= 1024 ** 3 ? `${Math.round((n / 1024 ** 3) * 10) / 10} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`);
type StoreInfo = { store: MediaStore; localUploads: { count: number; bytes: number }; port: number };
function MediaServerCard({ reload }: { reload: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const now = useNow(30000);
  const r = useAsync(() => get<StoreInfo>(`/v1/properties/${pid}/media/store`), [pid]);
  const [url, setUrl] = useState("");
  const [password, setPassword] = useState("");
  const [test, setTest] = useState<{ ok: boolean; reason?: string; ms?: number; freeBytes?: number; totalBytes?: number } | null>(null);
  if (!r.data) return r.error != null ? <LoadError error={r.error} /> : null;
  const x = r.data.store;
  const save = async () => { try { await post(`/v1/properties/${pid}/media/store`, { url, ...(password ? { password } : {}) }); toast("Media server saved"); setPassword(""); setUrl(""); r.reload(); reload(); } catch (e) { toast(errText(e), true); } };
  const tryIt = async () => { try { setTest(await post(`/v1/properties/${pid}/media/store/test`, { url: url || undefined, password: password || undefined })); } catch (e) { setTest({ ok: false, reason: errText(e) }); } };
  return (
    <Card className="media-store cine-form mt-4 max-w-3xl p-5">
      <div className="flex items-center gap-2 font-semibold"><HardDrive className="size-4 text-gold" />Media server</div>
      <EditSection title="Where the films are kept" hint={<>A second box on the property's network that keeps the films, uploads and camera recordings, so a full media disk can never stop sign-ins or payments. Give its Tailscale address (it never changes, also after the app moves to the cloud), port {r.data.port}. Its password is in /srv/maiki/secrets/store-password on the box. Empty: films stay on this server.</>}>
        <div className="flex flex-wrap items-center gap-2 text-sm" data-store-status={x.configured ? x.status : "none"}>
          {x.configured ? <><b className="font-mono">{x.host}</b><StatusPill tone={STORE_STATUS[x.status].tone}>{STORE_STATUS[x.status].label}</StatusPill>
            <span className="text-xs text-mute">{x.lastCheckAt ? `checked ${ago(x.lastCheckAt, now)}` : ""}{x.freeBytes != null ? ` · ${gbText(x.freeBytes)} free of ${gbText(x.totalBytes)}` : ""}{x.lastError ? ` · ${x.lastError}` : ""}</span></>
            : <span className="text-mute">No media server: films and uploads are kept on this server.</span>}
        </div>
        {r.data.localUploads.count > 0 && x.configured && <p className="text-xs text-mute">{r.data.localUploads.count} older upload(s), {gbText(r.data.localUploads.bytes)}, are still on this server. Your administrator moves them with scripts/move-media-to-store.js (each file is checked).</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label>Media server address</Label><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={x.configured ? `${x.host}: type it again to change` : `http://100.64.0.5:${r.data.port}`} className="font-mono media-store-url" /></div>
          <div><Label>Media server password</Label><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" placeholder={x.hasPassword ? "saved: leave empty to keep" : "at least 24 characters"} className="media-store-password" /></div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <AsyncButton variant="ghost" onClick={tryIt} className="media-store-test">Test</AsyncButton>
          <AsyncButton onClick={save} disabled={!url.trim()} className="media-store-save">Save media server</AsyncButton>
          {x.configured && <TwoStep label="Remove" confirm="Tap again: new uploads stay on this server" run={async () => { try { await post(`/v1/properties/${pid}/media/store`, { remove: true }); await r.reload(); reload(); toast("Media server removed"); } catch (e) { toast(errText(e), true); } }} />}
          {test && (test.ok ? <span className="media-store-result text-sm text-green">Connected in {test.ms} ms · {gbText(test.freeBytes)} free of {gbText(test.totalBytes)}</span> : <span className="media-store-result text-sm text-red-soft">{test.reason}</span>)}
        </div>
      </EditSection>
    </Card>
  );
}

// ------------------------------------------------------------------ settings (admins)
function TvSettings({ d, reload }: { d: MediaOverview; reload: () => void }) {
  const { pid } = usePortal();
  const toast = useToast();
  const s = d.settings;
  const start = useMemo(() => ({ folder: s.folder, adEveryMin: s.adEveryMin, adsPerBreak: s.adsPerBreak, welcomeTitle: s.welcomeTitle, welcomeText: s.welcomeText, wifiOnTv: s.wifiOnTv, greetByName: s.greetByName, onDemand: !!s.onDemand, onDemandRating: (s.onDemandRating || "16") as AgeRating, guestWatch: !!s.guestWatch, staffWatch: !!s.staffWatch, guestCast: !!s.guestCast, guestFilms: s.guestFilms !== false }), [s]);
  const [f, setF] = useState(start);
  const dirty = JSON.stringify(f) !== JSON.stringify(start);
  const save = async () => { try { await post(`/v1/properties/${pid}/media/settings`, f); toast("Saved"); reload(); } catch (e) { toast(errText(e), true); } };
  return (
    <Card className="media-settings cine-form max-w-3xl p-5">
      <div className="flex items-center gap-2 font-semibold"><Settings2 className="size-4 text-gold" />TV settings</div>
      <EditSection title="Media folder" hint={s.folderPath ? <>A folder inside the server's media root ({s.folderPath.replace(/[\\/][^\\/]*$/, "")}). Empty: the property's own folder.</> : "Empty: the property's own folder."}>
        <Input value={f.folder} maxLength={60} onChange={(e) => setF({ ...f, folder: e.target.value })} placeholder="Leave empty for the default" />
      </EditSection>
      <EditSection title="Advert breaks">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label>A break every</Label><Select value={f.adEveryMin} onChange={(e) => setF({ ...f, adEveryMin: Number(e.target.value) })}>{[5, 10, 15, 20, 30, 45, 60].map((m) => <option key={m} value={m}>{m} minutes</option>)}</Select></div>
          <div><Label>Adverts per break</Label><Select value={f.adsPerBreak} onChange={(e) => setF({ ...f, adsPerBreak: Number(e.target.value) })}>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}</Select></div>
        </div>
      </EditSection>
      <EditSection title="Room TVs" hint="Shown when a room TV is first switched on, and again for each new guest. It also shows the check-out time and what is open now.">
        <div><Label>Welcome title</Label><Input value={f.welcomeTitle} maxLength={60} onChange={(e) => setF({ ...f, welcomeTitle: e.target.value })} /></div>
        <div><Label>Welcome text</Label><Textarea rows={3} value={f.welcomeText} maxLength={300} onChange={(e) => setF({ ...f, welcomeText: e.target.value })} /></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.wifiOnTv} onChange={(e) => setF({ ...f, wifiOnTv: e.target.checked })} />Show the Wi-Fi name and password on room TVs</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="media-greet" checked={f.greetByName} onChange={(e) => setF({ ...f, greetByName: e.target.checked })} />Greet the guest by first name ("Karibu, Wanjiru!")</label>
      </EditSection>
      <EditSection title="Films and series for guests" hint="Off hides every film and episode from guests until you turn it back on: the channels on every TV skip them, and the On demand list, the TV guide and the guest app leave them out. Nothing is removed: the library, the channels' playlists and timetables, and staff viewing in the portal stay as they are. Pictures, clips, adverts and live channels still play.">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="media-guest-films" checked={f.guestFilms} onChange={(e) => setF({ ...f, guestFilms: e.target.checked })} />Guests can see films and series (turn off until you are licensed to show them)</label>
        {!f.guestFilms && <p className="media-guest-films-off text-xs text-gold">Hidden from guests. A channel that plays only films shows "Nothing is scheduled right now" on the TVs.</p>}
      </EditSection>
      <EditSection title="Films on demand" hint="Guests pick a film or an episode on the room TV (or from their phone) and it starts from the beginning, just for them. Pause and resume work, and each stay starts fresh. Only offer titles you are licensed to show this way.">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="media-on-demand" checked={f.onDemand} onChange={(e) => setF({ ...f, onDemand: e.target.checked })} />Offer films and episodes on demand on room TVs</label>
        <div className="max-w-xs"><Label>Up to the age rating</Label><Select value={f.onDemandRating} disabled={!f.onDemand && !f.guestWatch && !f.staffWatch} onChange={(e) => setF({ ...f, onDemandRating: e.target.value as AgeRating })} className="media-on-demand-rating">
          <option value="all">Everyone only</option><option value="pg">PG</option><option value="16">16+</option><option value="18">18+ (adults)</option></Select></div>
        <p className="text-xs text-mute">Room TVs that let the guest change the channel get the menu. A title can be kept off the list in its details in the Library.</p>
      </EditSection>
      <EditSection title="Movies & series on phones and laptops" hint="The same titles (marked On demand, up to the age rating above) to watch on the person's own phone, tablet or laptop, with no download button. Only offer titles you are licensed to show this way.">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="media-guest-watch" checked={f.guestWatch} onChange={(e) => setF({ ...f, guestWatch: e.target.checked })} />Guests can watch films and series in the guest app (a Watch tab)</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="media-staff-watch" checked={f.staffWatch} onChange={(e) => setF({ ...f, staffWatch: e.target.checked })} />Staff can watch films and series in the portal (Movies & series in the menu)</label>
      </EditSection>
      <EditSection title="Guests cast their own apps" hint="Guests play Netflix, YouTube, Showmax or Prime Video from their own phone on the room TV, with their own account. It needs Google TV or Android TV in the rooms (Chromecast built in), a Cast name on each room TV (Screens), and a Wi-Fi key per room so a phone reaches only its own room's TV.">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="media-guest-cast" checked={f.guestCast} onChange={(e) => setF({ ...f, guestCast: e.target.checked })} />Guests can cast their own apps to the room TV</label>
        <p className="media-room-wifi text-xs text-mute" data-on={s.roomWifi?.on ? "1" : "0"}>
          {s.roomWifi?.on
            ? <>Room Wi-Fi keys are on{s.roomWifi.status === "error" ? ", but the controller has a problem" : ""}: {s.roomWifi.activeKeys} room{s.roomWifi.activeKeys === 1 ? "" : "s"} with a key now. <a className="text-gold underline" href="#/integrations">Integrations</a></>
            : <>Room Wi-Fi keys are not set up yet, so nothing shows to guests. Connect the Wi-Fi controller under <a className="text-gold underline" href="#/integrations">Integrations → UniFi room Wi-Fi keys</a>.</>}
        </p>
      </EditSection>
      <SaveBar dirty={dirty} onSave={save} onReset={() => setF(start)} />
    </Card>
  );
}
