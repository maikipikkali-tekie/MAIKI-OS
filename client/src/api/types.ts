// Shapes of what the Maiki API returns (see server/routes/*.js and server/db/support.js `shape`).

export type Role = "guest" | "housekeeping" | "frontdesk" | "technician" | "manager" | "admin";
export type Priority = "P1" | "P2" | "P3" | "P4";
export type TicketStatus = "new" | "assigned" | "in_progress" | "pending_customer" | "resolved" | "closed" | "cancelled";
export type SlaState = "ok" | "at_risk" | "breached" | "paused" | "done";
export type Category = "network" | "power" | "payments" | "tv_media" | "cctv" | "access" | "other";
export type ResolutionCode =
  | "fixed" | "workaround" | "no_fault_found" | "duplicate" | "customer_action" | "hardware_replaced" | "config_change" | "third_party_isp";
export type NotifyChannel = "sms" | "whatsapp" | "none";
export type RoomStatus = "vacant" | "occupied" | "cleaning" | "maintenance";
/** What staff see: "booked" is a vacant room with an expected arrival. */
export type RoomState = "occupied" | "booked" | "vacant" | "cleaning" | "maintenance";
export type RoomAction = "book" | "cancel_booking" | "check_in" | "check_out" | "start_cleaning" | "mark_clean" | "needs_cleaning" | "service_done" | "start_maintenance" | "end_maintenance";
export type FacilityStatus = "open" | "limited" | "closed" | "maintenance";

export interface Me {
  /** Support staff (super admin, a support team member, or a Maiki technician): the portal shows the service desk. */
  supportStaff?: boolean;
  /** Modules paused on this deployment (MAIKI_MODULES_OFF), such as "media" or "vision". */
  modulesOff?: string[];
  /** The language this person uses the apps in. */
  lang?: "en" | "sw";
  id: string;
  name: string;
  role: Role;
  propertyId: string | null;
  propertyName: string | null;
  phone: string | null;
  notifyChannel: NotifyChannel;
  mfa: boolean;
  mfaEnrolled: boolean;
  mfaRequiredForRole: boolean;
  /** Your confirmed email for sign-in codes (masked: j***@example.com), or null. */
  email: string | null;
  emailVerifiedAt: string | null;
  /** Can this server send email? Off until the admin sets up SMTP. */
  emailCodes: boolean;
  /** What this person's role may do right now (server/lib/permissions.js). The server checks every call anyway. */
  permissions: Permission[];
  /** Admin with no property: oversees every property and holds the system-wide powers. */
  superAdmin?: boolean;
}

export type PropertyKind = "hotel" | "serviced_apartments" | "residence" | "guest_house" | "hostel" | "office" | "estate";
export type LinkProvider = "safaricom" | "airtel" | "faiba" | "starlink" | "liquid";
/** One property as the super admin sees it: details plus live health. */
export interface PropertySummary {
  id: string;
  name: string;
  kind: PropertyKind;
  city: string;
  address: string;
  phone: string | null;
  createdAt: string | null;
  rooms: number;
  occupied: number;
  maintenance: number;
  occupancyPct: number;
  openTickets: number;
  breachedTickets: number;
  p1Tickets: number;
  people: number;
  /** Admins and managers working there. */
  leads: string[];
  links: number;
  primaryLink: string | null;
}
export interface PropertiesList {
  superAdmin: boolean;
  properties: PropertySummary[];
  totals: { properties: number; rooms: number; occupied: number; openTickets: number; breachedTickets: number; people: number };
  kinds: PropertyKind[];
  providers: LinkProvider[];
}

export type Permission =
  | "tickets.raise" | "tickets.view_property" | "tickets.manage_property" | "tickets.urgent"
  | "rooms.view" | "rooms.front_office" | "rooms.mark_clean" | "rooms.maintenance" | "guests.codes"
  | "facilities.view" | "facilities.cleaning" | "facilities.manage" | "maintenance.view" | "maintenance.create" | "maintenance.assign" | "maintenance.resolve"
  | "network.view" | "network.failover" | "network.devices" | "network.setup" | "payments.view" | "payments.invoice"
  | "property.setup" | "reports.view" | "energy.view" | "energy.control" | "energy.setup"
  | "media.view" | "media.manage" | "media.setup" | "vision.view" | "vision.events" | "vision.setup"
  | "integrations.view" | "integrations.manage"
  | "audit.view" | "access.manage" | "users.manage" | "users.help" | "alerts.manage";

/** Roles & access page: GET /v1/admin/access */
export interface AccessMatrix {
  roles: { role: Role; editable: boolean; people: number }[];
  permissions: { key: Permission; group: string; label: string; description: string; adminOnly: boolean; defaults: Role[] }[];
  grants: Record<string, Permission[]>;
  overrides: { role: Role; permission: Permission; allowed: boolean; updated_at: string; updated_by: string | null; updated_by_name: string | null }[];
}

/** A Maiki technician sent to a ticket's property; access ends when the job does. */
export interface Dispatch {
  ticketId: string;
  propertyId: string;
  technicianId: string;
  technicianName: string;
  since: string;
  byName: string | null;
  /** When the technician said they set off / arrived (null until they do). */
  onWayAt: string | null;
  arrivedAt: string | null;
}
export interface Technician {
  id: string;
  name: string;
  hasPhone: boolean;
  serviceDesk: boolean;
  activeJobs: number;
  /** Names of the properties they are working at now. */
  at: string[];
}
export interface AdminTicket extends Ticket { assigneeName: string | null; teamName: string | null }
export interface AdminTickets {
  superAdmin: boolean;
  tickets: AdminTicket[];
  counts: { byStatus: Partial<Record<TicketStatus, number>>; byProperty: { id: string; name: string; open: number; total: number }[]; open: number; overdue: number };
}
export interface Ticket {
  id: string;
  number: string;
  propertyId: string;
  /** Where the ticket is (tickets now come from several properties). */
  propertyName: string | null;
  /** The Maiki technician sent to this job, if any. */
  dispatch: Dispatch | null;
  roomId: string | null;
  roomNumber: string | null;
  facilityId: string | null;
  category: Category;
  title: string;
  description: string | null;
  priority: Priority;
  status: TicketStatus;
  channel: string;
  requesterId: string | null;
  teamId: string;
  assigneeId: string | null;
  tier: number;
  responseDue: string;
  resolveDue: string;
  firstResponseAt: string | null;
  guestRef: string | null;
  sla: SlaState;
  responseBreached: boolean;
  resolveBreached: boolean;
  resolutionCode: ResolutionCode | null;
  /** How the guest rated the fix (guest-reported tickets). */
  guestRating?: { stars: number; comment: string; at: string | null } | null;
  createdAt: string;
  updatedAt: string;
}

export interface TimelineEvent {
  id: string;
  type: string;
  visibility: "public" | "internal";
  body: string;
  meta: Record<string, unknown>;
  actor: string;
  actorRole: string;
  at: string;
}

export interface Permissions {
  comment: boolean;
  internalNote: boolean;
  work: boolean;
  assignOthers: boolean;
  confirm: boolean;
}

export interface TicketDetail {
  ticket: Ticket;
  timeline: TimelineEvent[];
  permissions: Permissions;
}

export interface QueueStats {
  open: number;
  unassigned: number;
  breached: number;
  atRisk: number;
  byPriority: Record<Priority, number>;
}

export interface Queue {
  tickets: Ticket[];
  stats: QueueStats;
}

export interface Team {
  id: string;
  name: string;
  kind: "central" | "site";
  tier: number | null;
  property_id: string | null;
  members: { userId: string; name: string; isLead: boolean }[];
}

export interface RoomListItem {
  cleaning_assignee: string | null;
  assigned_name: string | null;
  turnoverCheck: {items:Record<string,string>;note:string;repairId:string|null;by:string;at:string} | null;
  shared_room: string | null; bed_label: string | null;
  id: string;
  number: string;
  floor: number;
  status: RoomStatus;
  state: RoomState;
  arrivalAt: string | null;
  statusChangedAt: string | null;
  typeName: string | null;
  openTickets: number;
  inspectionPending: boolean;
  revision: number;
  openRepairs: number;
  deviceIssues: number;
  /** Housekeeping: someone is cleaning it now (since when, who), and the last finished clean or service. */
  cleaningStartedAt: string | null;
  cleaningBy: string | null;
  lastCleanedAt: string | null;
  lastCleanedBy: string | null;
}

export interface RoomStay {
  /** "semester" only on stays set up before semesters were removed (2027-01-02); nothing new uses it. */
  billing_mode?: "nightly"|"monthly"|"semester"|null;
  billing_amount?: number|null;
  resident_id: string | null; term_id: string | null;
  id: string; room_id: string; number: string; resident: string | null; guests: number;
  status: "confirmed" | "waiting" | "in_house" | "cancelled" | "no_show" | "departed";
  arrival_at: string | null; departure_at: string | null; checked_in_at: string | null;
  waiting_at: string | null; rate_kes: number | null;
}

export interface RoomBoard {
  cleaners?: {id:string;name:string;workload:number|string;until_at:string|null}[];
  due?: {id:string;resident:string|null;status:RoomStay["status"];number:string;due:number}[];
  cleaningPolicy: "basic" | "standard" | "strict";
  stays?: RoomStay[];
  rooms: RoomListItem[];
  summary: { status: RoomState; count: number }[];
}

export interface RoomType {
  name: string;
  description: string;
  beds: number;
  maxGuests: number;
  sizeSqm: number;
  nightlyRateKes?: number;
}

export interface Device {
  kind: string;
  label: string;
  status: string; // online | offline | low_battery
  detail: string | null;
  updatedAt: string;
}

export interface Amenity {
  code: string;
  label: string;
}

/** What a guest sees of their own room. */
export interface GuestRoomDetail {
  room: { number: string; floor: number };
  type: RoomType;
  amenities: Amenity[];
}

/** What staff see of a room. */
export interface RoomDetail {
  cleaningPolicy: RoomBoard["cleaningPolicy"];
  history?: Pick<RoomStay,"id"|"status"|"arrival_at"|"checked_in_at">[];
  invoices?: { id:string; amount:number; received:number; description:string; status:string }[];
  stays?: RoomStay[];
  /** Room Wi-Fi keys (reception): null when the property does not use them. */
  wifiKey?: RoomWifiKeyState | null;
  room: {
    revision: number; inspectionPending: boolean;
    sharedRoom: string|null; sharedBlock: boolean; assignedName: string|null;
    number: string; floor: number; status: RoomStatus; state: RoomState; arrivalAt: string | null; statusChangedAt: string | null; checkoutAt: string | null;
    cleaningStartedAt: string | null; cleaningBy: string | null; lastCleanedAt: string | null; lastCleanedBy: string | null;
  };
  type: RoomType;
  amenities: Amenity[];
  devices: Device[];
  openTickets: Ticket[];
  recentMaintenance: { id: string; title: string; priority: string; status: string; createdAt: string; cost?:number|null }[];
}

export interface Facility {
  id: string;
  name: string;
  kind: string;
  location: string;
  opens: string;
  closes: string;
  open24h: boolean;
  capacity: number | null;
  status: FacilityStatus;
  note: string | null;
  openNow: boolean;
  guestFacing?: boolean;
  /** Being cleaned right now (guests see this too). */
  cleaningNow?: boolean;
  cleaningStartedAt?: string | null;
  cleaningBy?: string | null;
  lastCleanedAt?: string | null;
  lastCleanedBy?: string | null;
  /** Price in KES; null = free / included in the stay. */
  priceKes?: number | null;
  priceUnit?: PriceUnit | null;
}

export type PriceUnit = "per_visit" | "per_person" | "per_hour" | "per_day" | "per_night" | "per_kg" | "per_item";
export type FacilityKind = "reception" | "restaurant" | "pool" | "gym" | "parking" | "laundry" | "conference" | "generator" | "solar" | "other";

/** Prices & setup: GET /v1/properties/:id/setup */
export interface RoomTypeSetup {
  id: string; name: string; description: string; beds: string; maxGuests: number; sizeSqm: number;
  nightlyRateKes: number; rooms: number; roomNumbers: string[]; amenities: string[];
}
export interface SetupFacility extends Facility { openTickets: number; removedAt: string | null; removedBy: string | null }
export interface SetupOverview {
  roomTypes: RoomTypeSetup[]; facilities: SetupFacility[]; kinds: FacilityKind[]; priceUnits: PriceUnit[];
  amenities: { code: string; label: string }[]; roomNumbers: string[]; floors: number[];
  /** Every room and its type (the super admin can move a room to another type). */
  rooms: { id: string; number: string; roomTypeId: string | null }[];
  /** What the guest page's Wi-Fi card shows. An empty name hides the card. */
  guestInfo: { wifiName: string; wifiPassword: string };
}

/** Admin › People: GET /v1/admin/users */
export interface AdminUser {
  id: string;
  name: string;
  role: Role;
  propertyId: string | null;
  propertyName: string | null;
  phone: string | null;
  mustChangePassword: boolean;
  tempPasswordExpired: boolean;
  locked: boolean;
  disabled: boolean;
  disabledAt: string | null;
  mfa: boolean;
  createdAt: string | null;
  lastSignIn: string | null;
}

export interface NotificationRow {
  id: string;
  channel: string;
  user_id: string;
  to_phone: string | null;
  template: string;
  body: string;
  status: "queued" | "sending" | "sent" | "failed" | "skipped";
  created_at: string;
}

export interface AuditEntry {
  id: string;
  actor_id: string;
  /** Name and role at the time of the action (null on entries recorded before this was kept). */
  actor_name: string | null;
  actor_role: string | null;
  action: string;
  details: Record<string, unknown>;
  /** ISO 8601, UTC */
  timestamp: string;
  /** Which machine: network address, readable device name, raw browser string, per-browser ID. Null for background jobs. */
  ip: string | null;
  device: string | null;
  user_agent: string | null;
  device_id: string | null;
}

// ---- sign-in
export interface SignInResult {
  token?: string;
  role?: Role;
  name?: string;
  mustChangePassword?: boolean;
  mfaRequired?: boolean;
  challenge?: string;
  /** Lost phone: this person can ask for a sign-in code by email instead (POST /v1/auth/mfa/email). */
  emailCode?: boolean;
  mfaSetupRequired?: boolean;
  setupToken?: string;
  recoveryCodesLeft?: number;
}

/** Where an emailed code went (masked), and for how long it works. */
export interface EmailCodeSent {
  sent: true;
  to: string;
  expiresInSec: number;
}

export interface MfaEnrollment {
  secret: string;
  otpauthUri: string;
}

export interface MfaConfirmResult extends SignInResult {
  enrolled: true;
  recoveryCodes: string[];
}

// ---- guest
export type GuestStatus = "received" | "in_progress" | "needs_reply" | "resolved" | "closed" | "cancelled";
export type GuestCategory = "network" | "tv_media" | "power" | "access" | "other";

export interface GuestTicket {
  id: string;
  number: string;
  category: GuestCategory;
  title: string;
  description: string | null;
  status: GuestStatus;
  respondBy: string;
  createdAt: string;
  updatedAt: string;
  timeline: { at: string; by: "you" | "support"; text: string; photo?: string }[];
  /** The guest's own rating of the fix, once given. */
  rating: { stars: number; comment: string } | null;
}

export type GuestRequestKind = "towels" | "cleaning" | "toiletries" | "water";
export interface GuestRequest {
  id: string;
  kind: GuestRequestKind;
  label: string;
  note: string;
  createdAt: string;
  doneAt: string | null;
  /** Staff list only. */
  roomNumber?: string;
  doneBy?: string | null;
}
/** The TVs in the guest's own room that take commands from the guest's phone. */
/** A film or episode in Movies & series (guests' Watch tab, staff's portal page): ready to play on this device. */
export interface WatchTitle {
  id: string; kind: "film" | "episode"; title: string; url: string; thumbUrl?: string; description: string; genre: string; year: number | null; rating: AgeRating;
  durationSec: number | null; series: string; season: number | null; episode: number | null;
}
export interface WatchList { titles: WatchTitle[]; rating: AgeRating; serverTime: string }
/** "Watch your own apps": cast from the phone to the room TV, on the room's own Wi-Fi key. */
export interface CastInfo { name: string; wifi: { name: string; password: string } }
/** Wi-Fi for a guest: the property's, or with room keys (perRoom) the room's own (password null until it is ready). */
export interface GuestWifi { name: string; password: string | null; perRoom?: boolean }
/** A room's Wi-Fi key as reception sees it (never the key itself). */
export interface RoomWifiKeyState { on: true; state: "none" | "pending" | "active" | "failed"; madeAt: string | null; sentAt: string | null; problem: string }
export interface GuestTv { screens: { id: string; name: string; online: boolean; nowPlaying: string }[]; channels: { id: string; number: number; name: string; live: boolean }[]; films?: TvFilm[]; cast?: CastInfo | null }
export interface GuestStay {
  departureAt:string|null;
  desk:{kind:string;status:string}[];
  propertyName: string | null;
  roomNumber: string;
  wifi: GuestWifi | null;
  requests: GuestRequest[];
  requestKinds: { kind: GuestRequestKind; label: string }[];
}

// ---- network (Maiki Connect)
export type LinkHealth = "healthy" | "degraded" | "down";

export interface LinkReading {
  ispLinkId?: string;
  latencyMs: number;
  packetLossPct: number;
  throughputDownMbps: number | null;
  throughputUpMbps: number | null;
  status: LinkHealth;
}

export interface IspLink {
  id: string;
  property_id: string;
  provider: string;
  label: string;
  is_primary: number | boolean;
  /** null when there is no real reading yet (no collector at the property). */
  latestReading: LinkReading | null;
}

// ---- network platform (switches, router, access points, VLANs, devices on the network)
export interface NetCollector { configured: boolean; simulated: boolean; status: "online" | "offline" | "unknown"; reportedAt: string | null; version: string; lastError: string; updatedAt?: string }
export type NetKind = "router" | "firewall" | "switch" | "ap" | "other";
export interface NetPort { ifIndex: number; name: string; alias: string; up: boolean; speedMbps: number | null; vlan: number | null; uplink: boolean; neighbor: string; neighborAddr: string;
  /** the switch's own counters: in = received from the device */
  inBps: number | null; outBps: number | null; inErrors: number | null; outErrors: number | null; clients: number }
/** What a device did not share over SNMP (the collector's --check says how to turn each on). */
export type NetGap = "ports" | "counters32" | "macs" | "vlans" | "port_vlans" | "neighbours" | "arp";
export interface NetDevice { id: string; key: string; name: string; kind: NetKind; address: string; description: string; vendor: string; gaps: NetGap[]; sysName: string;
  /** health, where the device shares it (HOST-RESOURCES-MIB; MikroTik's gauges for temperature) */
  cpuPct: number | null; memPct: number | null; tempC: number | null; uptimeS: number | null; status: "up" | "down"; lastError: string;
  portsUp: number; portsTotal: number; firstSeenAt: string; lastSeenAt: string | null; downSince: string | null; ticketId: string | null; ports: NetPort[] }
export interface NetVlan { id: number; name: string; clients: number; ports: number; downBps: number | null; upBps: number | null }
export interface NetClient { mac: string; ip: string; hostname: string; vendor: string; randomised: boolean; vlan: number | null; deviceId: string | null; deviceName: string; deviceKind: NetKind | "";
  ifIndex: number | null; portName: string; sharedPort: boolean; downBps: number | null; upBps: number | null; wireless: boolean; signalDbm: number | null; firstSeenAt: string; lastSeenAt: string; active: boolean }
export interface NetOverview {
  collector: NetCollector;
  equipment: { total: number; up: number; down: number; byKind: Record<NetKind, number> };
  down: { id: string; name: string; kind: NetKind; downSince: string | null; ticketId: string | null }[];
  activeDevices: number; vlans: NetVlan[]; traffic: { downBps: number; upBps: number };
}
export interface NetPoint { at: string; downBps: number; upBps: number }
export interface NetHealthPoint { at: string; cpuPct: number | null; memPct: number | null; tempC: number | null }
/** The live map: equipment (and the unknown or internet ends of its cables) and the cables between them. */
export interface NetNode { id: string; name: string; kind: NetKind | "internet" | "unknown"; vendor: string; address: string; status: "up" | "down" | "degraded" | "unknown";
  cpuPct: number | null; memPct: number | null; tempC: number | null; portsUp: number; portsTotal: number; clients: number; wireless: number; external: boolean }
export interface NetLinkEnd { node: string; port: string; ifIndex: number | null; up: boolean | null; speedMbps: number | null; inBps: number | null; outBps: number | null }
export interface NetLink { id: string; a: NetLinkEnd; b: NetLinkEnd; speedMbps: number | null; up: boolean; util: number | null }
export interface NetTopology { nodes: NetNode[]; links: NetLink[]; reportedAt: string | null; simulated: boolean }

/** Stored reading rows (snake_case, as the database returns them). */
export interface LinkReadingRow {
  id: number;
  isp_link_id: string;
  timestamp: string;
  latency_ms: number;
  packet_loss_pct: number;
  throughput_down_mbps: number | null;
  throughput_up_mbps: number | null;
  status: LinkHealth;
}

export interface FailoverEvent {
  id: string;
  from_link_id: string | null;
  to_link_id: string;
  trigger: "auto" | "manual";
  triggered_by: string;
  triggered_by_name: string | null;
  reason: string | null;
  timestamp: string;
}

// ---------------------------------------------------------------- threats (server/lib/threats.js)
export type ThreatLevel = "low" | "elevated" | "high" | "critical";
export type AlertSeverity = "low" | "medium" | "high" | "critical";
export interface SecurityAlert {
  id: string; kind: string; severity: AlertSeverity; title: string;
  tactic: string; tacticLabel: string; tacticId: string | null;
  technique: string; techniqueName: string | null;
  detail: Record<string, unknown>; ip: string | null; actorId: string | null; actorName: string | null;
  count: number; firstSeen: string; lastSeen: string;
  status: "open" | "acknowledged" | "resolved"; handledBy: string | null; handledAt: string | null;
}
export interface AttackStage { key: string; label: string; id: string; hit: boolean; alerts: number }
export interface AttackPath {
  source: { type: "ip" | "account"; value: string };
  accounts: string[];
  stages: AttackStage[];
  reached: string; likelyNext: string | null; advice: string | null;
  score: number; level: ThreatLevel; alertIds: string[]; blocked: boolean; lastSeen: string;
}
export interface BlockedIp { ip: string; reason: string; auto: boolean; blockedBy: string | null; createdAt: string; expiresAt: string | null }
export interface ThreatOverview {
  level: ThreatLevel; score: number;
  counts: { open: number; critical: number; high: number; blocked: number };
  paths: AttackPath[]; alerts: SecurityAlert[]; blocked: BlockedIp[];
}

// ---- routine maintenance (Prices & setup)
export interface MaintenanceSchedule {
  id: string;
  propertyId: string;
  title: string;
  description: string;
  category: Category;
  priority: Priority;
  roomNumber: string | null;
  facilityId: string | null;
  everyDays: number;
  nextDue: string;
  active: boolean;
  lastRunAt: string | null;
  lastTicket: { id: string; number: string; status: TicketStatus } | null;
}

// ------------------------------------------------------------ Maiki Energy
export type EnergyMode = "solar" | "solar_grid" | "grid" | "battery_grid" | "battery" | "generator" | "short";
export interface EnergySystem {
  solarKwp: number; solarKwpInstalled: number; batteryKwh: number; batteryKwhInstalled: number; inverterKw: number; inverterKwInstalled: number;
  generatorKw: number; generatorKva: number; gridKva: number; gridConnected: boolean; evChargers: number; solarWaterLitres: number; configured: boolean;
}
export interface EnergyReading {
  at: string; solarKw: number; loadKw: number; batteryKw: number; socPct: number; gridKw: number; genKw: number; gridUp: boolean;
  curtailedKw: number; unservedKw: number; shedKw: number; inverterTempC: number; batteryTempC: number; autonomyHours?: number | null; mode?: EnergyMode;
}
export interface EnergyTotals {
  day?: string; solarKwh: number; expectedSolarKwh: number; loadKwh: number; gridInKwh: number; gridOutKwh: number; genKwh: number; genLitres: number; genMinutes: number;
  batteryInKwh: number; batteryOutKwh: number; curtailedKwh: number; unservedKwh: number; outageMinutes: number; peakKw: number; minSocPct: number | null;
  mix: { solar: number; battery: number; generator: number; grid: number };
  selfSufficiencyPct: number; renewablePct: number; costKes: number; withoutSolarKes: number; savingsKes: number; dieselKes: number;
  co2KgEmitted: number; co2KgAvoided: number; treesYear: number;
}
export interface EnergyInsight { key: string; level: "alert" | "warn" | "info"; title: string; detail: string; actions?: ("panels_cleaned" | "ticket" | "room_savers")[] }
export interface EnergySettings {
  tariff_kes_kwh: number; export_kes_kwh: number; diesel_kes_litre: number; gen_litres_per_kwh: number; battery_reserve_pct: number; shed_at_pct: number;
  gen_start_pct: number; grid_co2_kg_kwh: number; grid_renewable_pct: number; export_allowed: number; panels_cleaned_on: string | null;
}
export interface EnergyHealth {
  battery: { cycles: number; cyclesPerDay: number; sohPct: number; tempC: number | null; usableKwh: number } | null;
  inverter: { tempC: number | null; loadPct: number } | null;
  generator: { runHours30d: number; litres30d: number; runHoursYear: number } | null;
}
export interface EnergyTelemetry {
  checkedAt?: string;
  alarms?: string[];
  events?: { at: string; alarms: string[] }[];
  history?: { at: string; values: NonNullable<EnergyTelemetry["values"]> }[];
  status: "current" | "offline" | "stale" | "unconfigured";
  at?: string;
  maxAgeMs?: number;
  values?: Partial<Record<"solarKw" | "batteryKw" | "socPct" | "gridKw" | "generatorKw" | "inverterKw" | "heatPumpKw" | "loadKw", number>> & { gridUp?: boolean; inverterFault?: boolean };
}
export interface EnergyOverview {
  telemetry?: EnergyTelemetry;
  configured: boolean; system: EnergySystem; settings: EnergySettings; now?: EnergyReading | null; today?: EnergyTotals; week?: EnergyTotals; month?: EnergyTotals;
  insights?: EnergyInsight[]; health?: EnergyHealth; shedNow?: string[]; breakdown?: EnergyBreakdown;
  rooms?: { emptyUsingPower: number; saverOn: number; total: number; kwNow: number }; stepMinutes?: number; assets?: number; loads?: number;
}
export type EnergyAssetKind = "solar_array" | "battery" | "inverter" | "generator" | "grid" | "ev_charger" | "solar_water_heater" | "meter";
export interface EnergyAsset {
  id: string; kind: EnergyAssetKind; name: string; make: string; model: string; capacity: number; quantity: number; total: number; unit: string; serial: string;
  installedOn: string | null; warrantyUntil: string | null; status: "ok" | "warning" | "fault" | "offline"; notes: string;
}
export type LoadKind = "kitchen" | "laundry" | "pool_pump" | "water_heating" | "hvac" | "lighting" | "lifts" | "ev_charging" | "water_pumps" | "it_security" | "other";
export interface EnergyLoad { id: string; name: string; kind: LoadKind; ratedKw: number; priority: "essential" | "comfort" | "deferrable"; smart: boolean; on: boolean; shed: boolean; kwNow: number; updatedAt: string | null }
export interface RoomEnergy { number: string; floor: number; status: "vacant" | "occupied" | "cleaning" | "maintenance"; saver: boolean; kwNow: number; kwhToday: number; emptyUsingPower: boolean }
export interface EnergyEvent { id: string; at: string; kind: string; detail: string; by: string | null }
export interface EnergyPortfolioRow { propertyId: string; name: string; system: { solarKwp: number; batteryKwh: number; generatorKva: number }; now: EnergyReading | null; month: EnergyTotals }
export interface EnergyBreakdown { essential: number; comfort: number; deferrable: number; rooms: number; shedKw: number; smartOn: number; smartTotal: number; loadsOn: number; loadsTotal: number }
export interface EnergyOutage { from: string; to: string | null; minutes: number }
export interface EnergyReport {
  system: EnergySystem; settings: EnergySettings; total: EnergyTotals; days: EnergyTotals[]; bestSolarDay: { day: string; solarKwh: number } | null;
  events: { counts: Record<string, number>; outages: EnergyOutage[]; outageCount: number; list: EnergyEvent[]; more: number };
  assets: EnergyAsset[]; health: EnergyHealth; loads: EnergyLoad[];
}

// ------------------------------------------------------------------ Maiki Media (the property's own TV)
export type MediaKind = "film" | "episode" | "video" | "advert" | "image";
export type ScreenPlace = "room" | "lobby" | "reception" | "restaurant" | "bar" | "gym" | "pool" | "conference" | "corridor" | "office" | "other";
/** Age rating of a film, show or advert. */
export type AgeRating = "all" | "pg" | "16" | "18";
export interface MediaItem {
  id: string; source: "folder" | "upload"; kind: MediaKind; title: string; series: string; season: number | null; episode: number | null; year: number | null;
  genre: string; rating: AgeRating; description: string; file: string | null; mime: string; sizeBytes: number; durationSec: number | null;
  playable: boolean; missing: boolean; needs: "convert" | "missing" | "length" | null; addedAt: string; url?: string;
  /** A small picture made once on the media server (videos kept there). 404 until its converter has made it. */
  thumbUrl?: string;
  /** Guests may pick it from the room TV's on-demand menu (films and episodes, when the property offers it). */
  onDemand: boolean;
  /** Where the file is kept: the app server, or the property's media server. */
  storedOn?: "local" | "store";
}
/** The property's media server (a second box that keeps the films and uploads). */
export interface MediaStore {
  configured: boolean; host: string; status: "online" | "offline" | "unknown"; hasPassword: boolean; lastCheckAt: string | null; lastError: string; freeBytes: number | null; totalBytes: number | null;
}
export interface TvEntry { start: string; end: string; mediaId: string; title: string; kind: "programme" | "ad"; itemKind: MediaKind; image: boolean; fixed: boolean; campaignId: string | null; rating: AgeRating }
export interface TvChannel {
  id: string; number: number; name: string; kind: "tv" | "signage"; description: string; ads: boolean; imageSecs: number;
  playlist: { mediaId: string; secs: number | null }[]; playableCount: number; loopMinutes: number; now: TvEntry | null; next: TvEntry | null;
  /** The stream's name on the site relay: set = a live channel (IPTV). */
  livePath: string;
}
export interface TvScreen {
  id: string; name: string; place: ScreenPlace; roomId: string | null; roomNumber: string | null; channelId: string | null; channelName: string | null;
  guestCanSwitch: boolean; online: boolean; lastSeenAt: string | null; nowPlaying: string; device: string; pairedAt: string;
  /** The name the TV shows in a phone's Cast list, such as "Room 204 TV" (room TVs). */
  castName?: string;
}
export interface TvMessage { id: string; kind: "ticker" | "announcement"; text: string; places: ScreenPlace[]; screenIds: string[]; startsAt: string; endsAt: string; createdBy: string | null }
/** A room that has a TV (from Rooms), with the Maiki TV screens paired in it. */
export interface RoomTv {
  roomId: string; number: string; floor: number; device: "online" | "offline"; guestIn: boolean;
  screens: { id: string; name: string; online: boolean; channelId: string | null; channelName: string | null; nowPlaying: string }[];
}
export interface MediaOverview {
  settings: { folder: string; folderPath: string; adEveryMin: number; adsPerBreak: number; welcomeTitle: string; welcomeText: string; wifiOnTv: boolean; greetByName: boolean; lastScanAt: string | null; lastScanNote: string; maxUploadMb: number; onDemand: boolean; onDemandRating: AgeRating;
    /** Movies & series on phones and laptops: for the property's guests, and for its staff. */
    guestWatch?: boolean; staffWatch?: boolean;
    /** Off: every film and episode is hidden from guests (channels, On demand, TV guide, guest app); nothing is removed. */
    guestFilms?: boolean;
    /** Guests cast their own apps to the room TV (needs room Wi-Fi keys). */
    guestCast?: boolean; roomWifi?: { on: false } | { on: true; integrationId: string; status: "never" | "ok" | "error"; activeKeys: number } };
  channels: TvChannel[]; screens: TvScreen[]; screensOnline: number; roomTvs: RoomTv[]; roomTvsTotal: number; roomTvsConnected: number; library: Record<MediaKind, { count: number; needsAttention: number }>;
  messages: TvMessage[]; campaignsRunning: number; adPlaysToday: number; can: { manage: boolean; setup: boolean };
}
export interface TvSlot {
  id: string; mediaId: string; title: string; days: string; time: string; endTime: string | null; fromDate: string | null; toDate: string | null;
  /** Another programme that starts first where they meet, so this one is not shown then. */
  clash: { title: string; span: string; days: string } | null;
  problem: "missing" | "cannot_play" | null;
}
export interface TvGuide { day: string; channel: TvChannel; entries: TvEntry[]; slots: TvSlot[] }
export interface AdCampaign {
  id: string; name: string; mediaId: string; mediaTitle: string; image: boolean; durationSec: number | null; channelIds: string[]; startsOn: string; endsOn: string | null;
  weight: number; active: boolean; state: "running" | "scheduled" | "ended" | "paused"; plays: number; screens: number; perDay: number[];
}
export interface TvState {
  screen: { id: string; name: string; place: ScreenPlace; roomNumber: string | null }; property: { name: string };
  welcome: { title: string; text: string; wifi: GuestWifi | null; guestName: string | null; checkoutAt: string | null; openNow: string[] } | null;
  /** "Watch your own apps" (casting), when it is on and the room's Wi-Fi key is ready. */
  cast?: CastInfo | null;
  /** Changes with each stay in the room (null when nobody is in): a new value means start fresh. */
  stay: string | null;
  channels: { id: string; number: number; name: string; kind: "tv" | "signage"; live: boolean }[]; channelId: string | null; canSwitch: boolean;
  ticker: string[]; announcement: { id: string; text: string; endsAt: string } | null; version: string; serverTime: string;
  /** Films on demand on this room TV. */
  onDemand?: boolean;
}
/** What a guest sees about a title on the TV. */
export interface TvInfo { description: string; genre: string; year: number | null; rating: AgeRating; durationSec: number | null; series: string; season: number | null; episode: number | null }
export interface TvSchedule { channel: { id: string; number: number; name: string; kind: "tv" | "signage" }; entries: TvEntry[]; media: Record<string, { url: string; mime: string } & Partial<TvInfo>>; serverTime: string }
export type TvGuideEntry = TvEntry & TvInfo;
export interface TvGuideFeed { channels: { id: string; number: number; name: string; kind: "tv" | "signage"; live: boolean; description: string; now: TvGuideEntry | null; next: TvGuideEntry | null; later: TvGuideEntry[] }[]; serverTime: string }
export interface TvFilm extends TvInfo { id: string; kind: "film" | "episode"; title: string; url?: string; thumbUrl?: string }

// ------------------------------------------------------------------ Maiki Vision (CCTV)
export type CameraZone = "entrance" | "reception" | "lobby" | "corridor" | "stairs" | "lift" | "parking" | "gate" | "perimeter" | "pool" | "restaurant" | "bar" | "gym" | "kitchen" | "store" | "back_office" | "server_room" | "other";
export type CameraEventKind = "motion" | "person" | "vehicle" | "after_hours" | "offline" | "online" | "snapshot" | "line" | "tamper" | "storage" | "recording_stopped";
export interface Camera {
  id: string; index: number; name: string; zone: CameraZone; kind: "bullet" | "dome" | "ptz" | "turret" | "fisheye" | "doorbell"; source: "simulated" | "snapshot";
  host: string; auth: "none" | "basic" | "digest"; hasPassword: boolean; make: string; model: string; resolution: string; recording: "continuous" | "motion" | "off";
  retentionDays: number; watchAfterHours: boolean; status: "online" | "offline" | "unknown"; lastFrameAt: string | null; lastError: string; offlineSince: string | null; ticketId: string | null; ticketNumber: string | null; position: number;
  /** The camera's stream on the site relay ("" = still pictures only). */
  streamPath: string; live: boolean;
  /** Connected by make and address (Maiki sets it up on the site relay); null for demo cameras and hand-made streams. */
  connection: CameraConnection | null;
}
export type CameraBrandId = "hikvision" | "dahua" | "uniview" | "axis" | "hanwha" | "reolink" | "tplink" | "ezviz" | "unifi" | "other";
export interface CameraConnection {
  brand: CameraBrandId; device: "camera" | "nvr"; channel: number; stream: "main" | "sub"; ip: string; rtspPort: number; transport: "tcp" | "udp" | "automatic";
  path: string; stills: boolean; hasUser: boolean; codec: string; videoSize: string; relayState: "" | "pending" | "synced" | "error"; relayError: string;
}
export interface CameraBrand { id: CameraBrandId; label: string; user: string; auth: string; nvr: boolean; pasted: boolean; custom: boolean; sample: string; snapshot: boolean; tips: string }
export interface CameraProbe {
  ok: boolean; reason: string; warnings: string[]; codec: string; shown: string; path: string;
  camera: { ok: boolean; reason: string; code: string; tried: number };
  relay: { ok: boolean; reason: string; width: number | null; height: number | null } | null;
  /** The property has a site relay (relay is null then only when the camera refused the account or address). */
  relaySet: boolean;
}
/** How to watch: HLS video through a signed link, drawn pictures (simulated), or still pictures only. */
export type LiveInfo = { kind: "hls"; url: string; expiresInSec: number } | { kind: "sim"; fps: number; simulated: true } | { kind: "still"; reason: string };
export interface Recordings { day: string; from: string; to: string; earliest: string; retentionDays: number; simulated: boolean; recorded: boolean; spans: { start: string; secs: number }[] }
export type PlaybackInfo = { kind: "mp4"; start: string; secs: number; url: string } | { kind: "sim"; start: string; secs: number; fps: number; simulated: true };
export type ClipInfo = PlaybackInfo & { at: string; camera: string; detail: string };
export interface SiteRelay {
  configured: boolean; simulated: boolean; host: string; status: "online" | "offline" | "unknown"; hasPassword: boolean; lastCheckAt: string | null; lastError: string; diskPct: number | null; reportedAt: string | null;
}
export interface VisionOverview {
  cameras: Camera[]; online: number; offline: number; last24h: Record<CameraEventKind, number> | null; needsAttention: number | null;
  settings: { afterFrom: string; afterTo: string; offlineTicketMin: number; keepEventsDays: number }; simulated: boolean; can: { events: boolean; setup: boolean };
}
export interface CameraEvent {
  id: string; cameraId: string; cameraName: string; kind: CameraEventKind; severity: "info" | "warning" | "critical"; at: string; detail: string; hasFrame: boolean; hasClip: boolean;
  byUser: string | null; ackAt: string | null; ackBy: string | null; ackByName: string | null; ticketId: string | null; ticketNumber: string | null;
}
export interface CameraView { id: string; cameraId: string; camera: string; userId: string; user: string; role: string | null; at: string; ip: string | null; kind: "live" | "playback" | "clip"; atTime: string | null }

/** Admin › Teams: a support team, its people and who may join it. */
export interface TeamMember { userId: string; name: string; role: Role | null; isLead: boolean; disabled: boolean }
export interface SupportTeam {
  id: string; name: string; kind: "central" | "site"; tier: number | null;
  propertyId: string | null; propertyName: string | null;
  members: TeamMember[]; hasLead: boolean;
  eligible: { userId: string; name: string; role: Role }[];
}

// ------------------------------------------------------------------ Integrations (GET /v1/properties/:id/integrations)
export type IntegrationKind = "weather" | "fx" | "ical" | "json" | "unifi_ppsk";
export interface CatalogueEntry { kind?: IntegrationKind; connect?: "webhook" | "calendar" | "apikey"; category: string; label: string; about: string; preset?: Record<string, string> }
export interface WeatherData { current: { temperatureC: number; humidity: number | null; rainMm: number | null; windKmh: number | null; words: string; at: string | null }; days: { day: string; maxC: number | null; minC: number | null; rainMm: number | null; words: string; sunHours: number | null; solarMj: number | null }[]; place?: string }
export interface FxData { base: string; rates: Record<string, { per1Base: number; base1: number }>; updated: string | null }
export interface Integration {
  id: string; propertyId: string; kind: IntegrationKind; name: string; config: Record<string, unknown>; hasSecret: boolean; enabled: boolean; everyMin: number;
  status: "never" | "ok" | "error"; fails: number; lastRunAt: string | null; lastOkAt: string | null; lastError: string; lastNote: string; createdAt: string;
  latest: (Partial<WeatherData> & Partial<FxData> & { values?: Record<string, string | number | boolean | null>; clashes?: number; ssid?: string; roomKeys?: number }) | null; latestAt: string | null;
}
export interface ChannelBooking { id: string; integrationId: string; roomId: string | null; roomNumber: string | null; startsOn: string; endsOn: string; summary: "reserved" | "blocked" }
export interface ApiKeyRow { id: string; name: string; prefix: string; scopes: string[]; createdAt: string; lastUsedAt: string | null; lastIp: string | null; uses: number; revokedAt: string | null }
export type WebhookFormat = "maiki" | "slack" | "teams" | "google_chat" | "discord";
export interface WebhookRow { id: string; propertyId: string; name: string; format: WebhookFormat; host: string; events: string[]; enabled: boolean; fails: number; lastStatus: number | null; lastAt: string | null; pausedReason: string; createdAt: string; signed: boolean }
export interface IntegrationsOverview {
  canManage: boolean; catalogue: CatalogueEntry[]; scopes: Record<string, string>; events: Record<string, string>; formats: WebhookFormat[];
  integrations: Integration[]; channelBookings: ChannelBooking[]; apiKeys: ApiKeyRow[]; webhooks: WebhookRow[];
}
export interface IntegrationRun { id: string; startedAt: string; ms: number; ok: boolean; items: number; note: string; via: "schedule" | "manual" | "test" | "stay" }
