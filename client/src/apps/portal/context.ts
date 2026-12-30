// What every portal page shares: the signed-in person, the property picked, what they may do, and the teams.
import { createContext, useContext } from "react";
import type { Facility, Me, Permission, PropertySummary, Team } from "../../api/types";
import { get } from "../../api/client";

export interface PortalCtx {
  me: Me;
  setMe: (me: Me) => void;
  /** Member of a support team (or admin): sees the service-desk queue. */
  isSupport: boolean;
  /** Facilities by id, for showing where a ticket is. */
  fac: Record<string, Facility>;
  setFacilities: (list: Facility[]) => void;
  /** The property being looked at: where this person works, or the one a super admin picked. */
  pid: string;
  /** Name of that property. */
  propertyName: string | null;
  /** Super admin only: every property, for the switcher (empty for everyone else). */
  properties: PropertySummary[];
  /** Super admin only: look at another property. */
  setPid: (pid: string) => void;
  /** Reload the property list (after adding or editing one). */
  reloadProperties: () => Promise<void>;
  openChangePassword: () => void;
  /** Does this person's role have `p`? Used to show or hide pages and buttons; the server enforces it. */
  can: (p: Permission) => boolean;
}

export const PortalContext = createContext<PortalCtx | null>(null);

export function usePortal(): PortalCtx {
  const ctx = useContext(PortalContext);
  if (!ctx) throw new Error("usePortal outside PortalContext");
  return ctx;
}

export const facilityMap = (list: Facility[]) => Object.fromEntries(list.map((f) => [f.id, f]));

// Teams rarely change: fetch once per page load.
let teamsPromise: Promise<Team[]> | null = null;
export function loadTeams(): Promise<Team[]> {
  teamsPromise ||= get<{ teams: Team[] }>("/v1/support/teams").then((r) => r.teams, (e) => { teamsPromise = null; throw e; });
  return teamsPromise;
}
