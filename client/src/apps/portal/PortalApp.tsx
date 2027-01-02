// The staff portal's frame: sign-in, the side navigation (what each role may open), the property picker, the
// jump-to search (Ctrl K) and keyboard shortcuts, and the page for the address after #/.
import { lazy, Suspense } from "react";
// Maiki OS staff portal: overview, support, rooms, network, facilities, settings, admin.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  BedDouble, BrushCleaning, Building2, Command, KeySquare, LayoutDashboard, LifeBuoy, LogOut, MoreHorizontal, Network, ScrollText, Search, ShieldCheck, Tags, UserCog, X, ChartColumn, Zap, Tv, Cctv, Plug, Clapperboard,
} from "lucide-react";
import { get, setToken } from "../../api/client";
import type { Facility, Me, Permission, PropertiesList, PropertySummary, SignInResult } from "../../api/types";
import { loadJson, saveJson } from "../../lib/storage";
import { roleName } from "./PeoplePanel";
import { ChangePassword } from "../../auth/ChangePassword";
import { LoginScreen } from "../../auth/LoginScreen";
import { SurfaceWaves, Underwater } from "../../components/underwater";
import { ThemeButton, ThemeSwitch } from "../../components/theme";
import { Brand, Button, Loading, Select } from "../../components/ui";
import { useHash, useKeepAlive, useSignedOut } from "../../hooks";
import { cx, initials } from "../../lib/format";
import { PortalContext, facilityMap, usePortal, type PortalCtx } from "./context";
import { StepUpDialog } from "../../components/stepup";
import { QuickJump } from "./QuickJump";
import { InboxBell } from "../../components/inbox";
import { ShortcutsHelp, useShortcuts } from "./Shortcuts";
import { LiveAlerts } from "../../components/livealerts";
const ReportsPage = lazy(() => import("./ReportsPage").then(m => ({default:m.ReportsPage})));
const EnergyPage = lazy(() => import("./EnergyPage").then(m => ({default:m.EnergyPage})));
const MediaPage = lazy(() => import("./MediaPage").then(m => ({default:m.MediaPage})));
const WatchPage = lazy(() => import("./WatchPage").then(m => ({default:m.WatchPage})));
const VisionPage = lazy(() => import("./VisionPage").then(m => ({default:m.VisionPage})));
const IntegrationsPage = lazy(() => import("./IntegrationsPage").then(m => ({default:m.IntegrationsPage})));
import { StatusCard } from "./StatusCard";
import { OverviewPage } from "./OverviewPage";
const SupportPage = lazy(() => import("./SupportPage").then(m => ({default:m.SupportPage})));
const TicketPage = lazy(() => import("./TicketPage").then(m => ({default:m.TicketPage})));
const RaisePage = lazy(() => import("./RaisePage").then(m => ({default:m.RaisePage})));
const RoomsPage = lazy(() => import("./RoomsPage").then(m => ({default:m.RoomsPage})));
const NetworkPage = lazy(() => import("./NetworkPage").then(m => ({default:m.NetworkPage})));
const FacilitiesPage = lazy(() => import("./FacilitiesPage").then(m => ({default:m.FacilitiesPage})));
const CleaningPage = lazy(() => import("./CleaningPage").then(m => ({default:m.CleaningPage})));
const SetupPage = lazy(() => import("./SetupPage").then(m => ({default:m.SetupPage})));
import { ClockLine, LiveClock } from "../../components/clock";
const SettingsPage = lazy(() => import("./SettingsPage").then(m => ({default:m.SettingsPage})));
import { setLang, useLang } from "../../i18n";
const AdminPage = lazy(() => import("./AdminPage").then(m => ({default:m.AdminPage})));
const AuditPage = lazy(() => import("./AuditPage").then(m => ({default:m.AuditPage})));
import { AccessPage, NoAccess } from "./AccessPage";
import { resyncPush } from "../../lib/push";

type Screen =
  | { k: "loading" }
  | { k: "login" }
  | { k: "password"; forced: boolean }
  | { k: "app"; me: Me; isSupport: boolean };

const PID_KEY = "maiki.viewingProperty";

export function PortalApp() {
  const [screen, setScreen] = useState<Screen>({ k: "loading" });
  const [fac, setFac] = useState<Record<string, Facility>>({});
  const [properties, setProperties] = useState<PropertySummary[]>([]);
  const [pid, setPidState] = useState("");

  const loadFacilities = useCallback(async (me: Me, id: string) => {
    setFac({});
    if (!id || !(me.superAdmin || (me.permissions || []).includes("facilities.view"))) return;
    try { setFac(facilityMap((await get<{ facilities: Facility[] }>(`/v1/properties/${id}/facilities`)).facilities)); }
    catch { /* facilities are optional context */ }
  }, []);
  const loadProperties = useCallback(async (me: Me): Promise<PropertySummary[]> => {
    if (!me.superAdmin) return [];
    try { const list = (await get<PropertiesList>("/v1/properties")).properties; setProperties(list); return list; }
    catch { return []; }
  }, []);

  const start = useCallback(async () => {
    setScreen({ k: "loading" });
    let me: Me;
    try { me = await get<Me>("/v1/me"); } catch { setScreen({ k: "login" }); return; }
    if (me.lang) setLang(me.lang);
    void resyncPush();
    const isSupport = !!me.supportStaff; // the server says so in /v1/me, so nothing is asked (and refused) at sign-in
    // Which property to show: your own; a super admin picks one (remembered for this tab).
    const list = await loadProperties(me);
    const saved = loadJson<string>(PID_KEY, "");
    const id = me.propertyId || (list.find((p) => p.id === saved) || list[0])?.id || (me.superAdmin ? "" : "prop_kilimani");
    setPidState(id);
    await loadFacilities(me, id);
    setScreen({ k: "app", me, isSupport });
  }, [loadFacilities, loadProperties]);

  useEffect(() => { void start(); }, [start]);
  useSignedOut(() => setScreen({ k: "login" }));
  useKeepAlive(screen.k === "app", () => setScreen({ k: "login" }));

  let content: ReactNode;
  if (screen.k === "loading") content = <div className="relative z-10 grid min-h-screen place-items-center"><Loading label="Diving in…" /></div>;
  else if (screen.k === "login") content = <LoginScreen onSignedIn={(r: SignInResult) => (r.mustChangePassword ? setScreen({ k: "password", forced: true }) : void start())} />;
  else if (screen.k === "password") content = <ChangePassword forced={screen.forced} onDone={() => void start()} />;
  else {
    content = (
      <Portal
        me={screen.me}
        isSupport={screen.isSupport}
        pid={pid}
        properties={properties}
        setPid={(id) => { if (!screen.me.superAdmin || id === pid) return; setPidState(id); saveJson(PID_KEY, id); void loadFacilities(screen.me, id); }}
        reloadProperties={async () => { await loadProperties(screen.me); }}
        fac={fac}
        setFac={setFac}
        setMe={(me) => setScreen({ ...screen, me })}
        openChangePassword={() => setScreen({ k: "password", forced: false })}
      />
    );
  }
  return (
    <>
      <Underwater />
      {content}
    </>
  );
}

interface NavItem { href: string; label: string; icon: ReactNode }

function Portal({ me, isSupport, pid, properties, setPid, reloadProperties, fac, setFac, setMe, openChangePassword }: {
  me: Me; isSupport: boolean; pid: string; properties: PropertySummary[]; setPid: (id: string) => void; reloadProperties: () => Promise<void>; fac: Record<string, Facility>; setFac: (f: Record<string, Facility>) => void; setMe: (me: Me) => void; openChangePassword: () => void;
}) {
  const raw = useHash();
  const hash = !raw || raw === "#" || raw === "#/" ? "#/overview" : raw;
  const [jump, setJump] = useState(false);
  const [more, setMore] = useState(false);
  const lang = useLang();

  const ctx = useMemo<PortalCtx>(() => ({
    me, setMe, isSupport, fac, pid, properties, setPid, reloadProperties, openChangePassword,
    propertyName: me.propertyId ? me.propertyName : properties.find((p) => p.id === pid)?.name || null,
    // The server's list already leaves out the super-admin-only powers for a property admin.
    // the server's list is the truth: it already gives the super admin everything, minus modules paused on this deployment
    can: (p: Permission) => (me.permissions || []).includes(p),
    setFacilities: (list) => setFac(facilityMap(list)),
  }), [me, setMe, isSupport, fac, setFac, pid, properties, setPid, reloadProperties, openChangePassword]);

  useEffect(() => { setMore(false); }, [hash]);
  // Movies & series shows in the menu only where the property has switched it on for staff (TV settings); asked again
  // on leaving TV & media, where the switch is.
  const [watchOn, setWatchOn] = useState(false);
  const onMedia = hash.startsWith("#/media");
  // Not asked at all where TV & media is paused on this deployment; otherwise the check answers on or off (never a 404).
  const mediaOn = !(me.modulesOff || []).includes("media");
  useEffect(() => {
    if (!pid || !mediaOn) { setWatchOn(false); return; }
    let alive = true;
    get<{ on: boolean }>(`/v1/properties/${pid}/media/watch?check=1`).then((r) => alive && setWatchOn(!!r.on), () => alive && setWatchOn(false));
    return () => { alive = false; };
  }, [pid, onMedia, mediaOn]);

  const [path, query] = hash.split("?");
  const can = ctx.can;
  // A page this role may not use shows why instead of failing; the server refuses the data anyway.
  const need = pageNeeds(path);
  const canClean = can("rooms.mark_clean") || can("facilities.cleaning");
  const page = need && !can(need) ? <NoAccess perm={need} />
    : path === "#/cleaning" && !canClean ? <NoAccess perm="rooms.mark_clean" />
    : route(path, new URLSearchParams(query || ""));

  const operate: NavItem[] = [
    { href: "#/overview", label: "Overview", icon: <LayoutDashboard className="size-[18px]" /> },
    { href: "#/support", label: "Support", icon: <LifeBuoy className="size-[18px]" /> },
    { href: "#/rooms", label: "Rooms", icon: <BedDouble className="size-[18px]" /> },
    { href: "#/network", label: "Network", icon: <Network className="size-[18px]" /> },
    { href: "#/cleaning", label: "Cleaning", icon: <BrushCleaning className="size-[18px]" /> },
    { href: "#/facilities", label: "Facilities", icon: <Building2 className="size-[18px]" /> },
    { href: "#/energy", label: "Energy", icon: <Zap className="size-[18px]" /> },
    { href: "#/media", label: "Media", icon: <Tv className="size-[18px]" /> },
    { href: "#/vision", label: "Vision", icon: <Cctv className="size-[18px]" /> },
    { href: "#/reports", label: "Reports", icon: <ChartColumn className="size-[18px]" /> },
    { href: "#/integrations", label: "Integrations", icon: <Plug className="size-[18px]" /> },
    ...(watchOn ? [{ href: "#/watch", label: "Movies & series", icon: <Clapperboard className="size-[18px]" /> }] : []),
  ].filter((n) => n.href === "#/cleaning" ? canClean : (() => { const p = pageNeeds(n.href); return !p || can(p); })());
  const account: NavItem[] = [
    { href: "#/settings", label: "My account", icon: <UserCog className="size-[18px]" /> },
    ...(me.role === "admin" ? [{ href: "#/admin", label: "Admin", icon: <ShieldCheck className="size-[18px]" /> }] : []),
    ...(can("property.setup") ? [{ href: "#/setup", label: "Prices & setup", icon: <Tags className="size-[18px]" /> }] : []),
    ...(can("audit.view") ? [{ href: "#/audit", label: "Audit & security", icon: <ScrollText className="size-[18px]" /> }] : []),
    ...(can("access.manage") ? [{ href: "#/access", label: "Roles & access", icon: <KeySquare className="size-[18px]" /> }] : []),
  ];
  // Ctrl/⌘ K, N, /, G then a letter, ? (see Shortcuts.tsx).
  const keys = useShortcuts({
    onJump: () => setJump((v) => !v),
    canRaise: can("tickets.raise"),
    allowed: (href) => href === "#/cleaning" ? canClean : (() => { const p = pageNeeds(href); return !p || can(p); })(),
  });
  const isOn = (href: string) => hash.startsWith(href) || (href === "#/support" && hash.startsWith("#/ticket/")) || (href === "#/support" && hash.startsWith("#/raise"));
  const signOut = () => { setToken(null); location.hash = ""; location.reload(); };

  return (
    <PortalContext.Provider value={ctx}>
      <SurfaceWaves className="md:left-[76px] lg:left-[264px]" />
      <div className="app relative z-10 min-h-screen md:grid md:grid-cols-[76px_1fr] lg:grid-cols-[264px_1fr]">
        {/* ---------- sidebar: tablets get an icon rail, laptops and up the full panel. Three regions: the top and
             the footer (theme, who, sign out) never move; only the middle scrolls on short screens. */}
        <aside className="side glass-strong sticky top-0 z-20 hidden h-dvh flex-col border-r md:flex">
          <div className="side-top shrink-0 px-3 pt-5 lg:px-4 lg:pt-6">
            <Brand rail sub={ctx.propertyName} className={cx("px-1 lg:px-2", me.superAdmin && properties.length ? "mb-3" : "mb-5 lg:mb-6")} />
            {me.superAdmin && properties.length > 0 && <PropertySwitch className="mb-4 hidden px-1 lg:mb-5 lg:block" />}
            <button
              type="button"
              onClick={() => setJump(true)}
              title="Jump to… (Ctrl K) · press ? for all shortcuts"
              className="mb-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-edge/10 bg-abyss/40 px-3 py-2 text-left text-[13px] text-mute transition hover:border-edge/20 hover:text-fg lg:mb-4 lg:justify-start"
            >
              <Search className="size-4" />
              <span className="hidden flex-1 lg:inline">Jump to…</span>
              <kbd className="hidden items-center gap-0.5 rounded-md border border-edge/10 px-1.5 text-[11px] lg:inline-flex"><Command className="size-3" />K</kbd>
            </button>
          </div>
          <div className="side-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 lg:px-4">
            <nav className="nav flex flex-col gap-1" aria-label="Main">
              {NAV_GROUPS.map((g) => <NavGroup key={g.title} title={g.title} items={operate.filter((n) => g.hrefs.includes(n.href))} isOn={isOn} />)}
              <NavGroup title="Account" items={account} isOn={isOn} />
            </nav>
            <div className="hidden lg:block">
              <LiveClock className="mb-3" />
              <StatusCard />
            </div>
          </div>
          <div className="side-footer shrink-0 border-t border-edge/10 px-3 pt-3 pb-4 lg:px-4">
            <InboxBell ticketHref={(id) => "#/ticket/" + id} className="mx-auto mb-2 flex lg:mx-0 lg:w-full" />
            <LiveAlerts mode="portal" pid={pid} watchAll={isSupport} canSeeTickets={isSupport || can("tickets.view_property")} />
            <ThemeSwitch className="hidden lg:flex" />
            <ThemeButton className="mx-auto lg:hidden" />
            <div className="who mt-3 flex flex-col items-center gap-2 lg:flex-row lg:gap-3 lg:px-1">
              <span title={`${me.name} · ${roleName(me.role, me.propertyId)}`} className="grid size-9 shrink-0 place-items-center rounded-full bg-aqua/15 text-[13px] font-bold text-aqua ring-1 ring-aqua/25">{initials(me.name)}</span>
              <div className="hidden min-w-0 flex-1 lg:block">
                <b className="block truncate text-[13px]">{me.name}</b>
                <div className="truncate text-xs text-mute">{roleName(me.role, me.propertyId)}</div>
              </div>
              <Button variant="subtle" size="sm" title="Sign out" aria-label="Sign out" onClick={signOut}><LogOut className="size-4" /></Button>
            </div>
          </div>
        </aside>

        {/* ---------- page */}
        <main className="main mx-auto w-full min-w-0 max-w-[1320px] px-3 pt-[60px] pb-28 xs:px-4 sm:px-6 sm:pt-[68px] md:px-8 md:pt-[84px] md:pb-16 lg:px-10 lg:pt-[92px] 2xl:max-w-[1600px] 3xl:max-w-[1840px]" id="view">
          {/* phones: brand row (the sidebar is hidden) */}
          <div className="mb-5 flex items-center justify-between gap-2 md:hidden">
            {/* the brand gives way (a long property name ends in "…"); the clock and buttons keep their size */}
            <Brand sub={ctx.propertyName} className="min-w-0" />
            <span className="flex shrink-0 items-center gap-2">
              <ClockLine className="whitespace-nowrap text-[13px] [&>span]:hidden xs:[&>span]:inline" seconds={false} />
              <InboxBell ticketHref={(id) => "#/ticket/" + id} label={false} />
              <Button variant="ghost" size="sm" aria-label="Jump to" onClick={() => setJump(true)}><Search className="size-4" /></Button>
            </span>
          </div>
          {/* Fresh page per route, except Rooms: picking a room keeps the board and its filters */}
          <div key={lang + pid + (path.startsWith("#/rooms") ? "#/rooms" : hash)} className="rise"><Suspense fallback={<p role="status">Loading…</p>}>{page}</Suspense></div>
        </main>
      </div>

      {/* ---------- phones: bottom tab bar */}
      <nav style={{ gridTemplateColumns: `repeat(${Math.min(operate.length, 4) + 1}, minmax(0, 1fr))` }} className="tabbar glass-strong fixed inset-x-0 bottom-0 z-30 grid border-t px-1 pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom))] md:hidden" aria-label="Main">
        {operate.slice(0, 4).map((n) => (
          <a key={n.href} href={n.href} aria-current={isOn(n.href) ? "page" : undefined} className={cx("flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium no-underline transition-colors", isOn(n.href) ? "bg-gold/10 text-gold" : "text-mute")}>
            {n.icon}{n.label}
          </a>
        ))}
        <button type="button" onClick={() => setMore(true)} className="flex min-h-12 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium text-mute">
          <MoreHorizontal className="size-[18px]" />More
        </button>
      </nav>
      {more && (
        <>
          <button type="button" aria-label="Close" className="fixed inset-0 z-40 cursor-default bg-black/55 md:hidden" onClick={() => setMore(false)} />
          <div className="glass-strong glass-blur fixed inset-x-0 bottom-0 z-50 rounded-t-3xl border-t p-5 pb-[calc(20px+env(safe-area-inset-bottom))] md:hidden">
            <div className="mb-4 flex items-center justify-between">
              <b>More</b>
              <Button variant="subtle" size="sm" aria-label="Close" onClick={() => setMore(false)}><X className="size-4" /></Button>
            </div>
            <div className="grid gap-1">
              {[...operate.slice(4), ...account].map((n) => (
                <a key={n.href} href={n.href} className="flex min-h-12 items-center gap-3 rounded-xl px-3 py-3 text-fg no-underline hover:bg-edge/[0.05]">{n.icon}{n.label}</a>
              ))}
              <button type="button" onClick={signOut} className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-3 text-left text-red-soft hover:bg-edge/[0.05]"><LogOut className="size-[18px]" />Sign out</button>
            </div>
            {me.superAdmin && properties.length > 0 && <PropertySwitch className="mt-4" />}
            <ThemeSwitch className="mt-4" showLabels />
            <div className="mt-3"><StatusCard /></div>
          </div>
        </>
      )}

      <StepUpDialog />
      {keys.help && <ShortcutsHelp onClose={keys.closeHelp} />}
      {jump && <QuickJump onClose={() => setJump(false)} pages={[...operate, ...account]} />}
    </PortalContext.Provider>
  );
}

/** Super admin: which property the pages show. The Admin page has the whole-system view. */
function PropertySwitch({ className }: { className?: string }) {
  const { pid, properties, setPid } = usePortal();
  return (
    <div className={className}>
      <label htmlFor="prop-switch" className="mb-1 block px-2 text-[12px] font-medium text-mute">Viewing property</label>
      <Select id="prop-switch" value={pid} onChange={(e) => setPid(e.target.value)} className="text-[13px]">
        {properties.map((p) => <option key={p.id} value={p.id}>{p.name}{p.breachedTickets ? ` · ${p.breachedTickets} overdue` : ""}</option>)}
      </Select>
    </div>
  );
}

// The sidebar in groups a person can scan: daily work first, then the property's systems, then insight.
// (The phone tab bar and Jump to… keep the flat order, so the four most used pages stay on the tab bar.)
const NAV_GROUPS = [
  { title: "Operations", hrefs: ["#/overview", "#/support", "#/rooms", "#/cleaning", "#/facilities"] },
  { title: "Property systems", hrefs: ["#/network", "#/energy", "#/media", "#/vision", "#/watch"] },
  { title: "Insight", hrefs: ["#/reports", "#/integrations"] },
];

function NavGroup({ title, items, isOn }: { title: string; items: NavItem[]; isOn: (href: string) => boolean }) {
  if (!items.length) return null;
  return (
    <div className="mb-3 lg:mb-4">
      <div className="mb-1 hidden px-3 text-[12px] font-medium text-mute lg:block">{title}</div>
      <div className="mx-auto mb-2 h-px w-8 bg-edge/10 lg:hidden" aria-hidden />
      {items.map((n) => {
        const on = isOn(n.href);
        return (
          <a
            key={n.href}
            href={n.href}
            aria-current={on ? "page" : undefined}
            title={n.label}
            className={cx(
              "relative flex min-h-10 items-center justify-center gap-3 rounded-[10px] px-3 py-2 text-[14.5px] text-fg/80 no-underline transition-colors duration-150 hover:bg-edge/[0.05] hover:text-fg lg:justify-start",
              on && "on bg-edge/[0.07] font-semibold text-fg before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-gold",
            )}
          >
            <span className={cx("transition", on ? "text-gold" : "text-mute")}>{n.icon}</span>
            <span className="sr-only lg:not-sr-only">{n.label}</span>
          </a>
        );
      })}
    </div>
  );
}

/** The permission a page needs, if any (Overview, Support and My account are for every staff member). */
function pageNeeds(path: string): Permission | null {
  if (path.startsWith("#/rooms")) return "rooms.view";
  if (path === "#/network") return "network.view";
  if (path === "#/facilities") return "facilities.view";
  if (path === "#/raise") return "tickets.raise";
  if (path === "#/audit") return "audit.view";
  if (path === "#/access") return "access.manage";
  if (path === "#/setup") return "property.setup";
  if (path === "#/reports") return "reports.view";
  if (path === "#/energy") return "energy.view";
  if (path === "#/media") return "media.view";
  if (path === "#/vision") return "vision.view";
  if (path === "#/integrations") return "integrations.view";
  return null;
}

function route(path: string, q: URLSearchParams): ReactNode {
  let m: RegExpExecArray | null;
  if (path === "#/overview") return <OverviewPage />;
  if (path === "#/support") return <SupportPage />;
  if ((m = /^#\/ticket\/([\w-]+)$/.exec(path))) return <TicketPage id={m[1]} />;
  if (path === "#/raise") return <RaisePage room={q.get("room") || ""} />;
  if ((m = /^#\/rooms(?:\/(\w+))?$/.exec(path))) return <RoomsPage selected={m[1]} />;
  if (path === "#/network") return <NetworkPage />;
  if (path === "#/facilities") return <FacilitiesPage />;
  if (path === "#/cleaning") return <CleaningPage />;
  if (path === "#/settings") return <SettingsPage />;
  if (path === "#/admin") return <AdminPage />;
  if (path === "#/audit") return <AuditPage />;
  if (path === "#/access") return <AccessPage />;
  if (path === "#/setup") return <SetupPage />;
  if (path === "#/reports") return <ReportsPage />;
  if (path === "#/energy") return <EnergyPage />;
  if (path === "#/media") return <MediaPage />;
  if (path === "#/watch") return <WatchPage />;
  if (path === "#/vision") return <VisionPage />;
  if (path === "#/integrations") return <IntegrationsPage />;
  return <p>Page not found.</p>;
}
