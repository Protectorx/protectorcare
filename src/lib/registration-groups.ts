// NDIS Commission registration groups held by an organisation (public.tenant_registration_groups).
// From 1 Jan 2027 they decide whether a support is capped at the registered or the lower unregistered
// price limit (20261223100000_ndis_unregistered_price_limits.sql).

export interface TenantRegistrationGroup {
  id: string;
  registration_group: string;
  registered_from: string;
  registered_to: string | null;
  note: string | null;
}

/** The groups with lower unregistered limits from 1 Jan 2027, named as the NDIS Commission names them
 *  ("Registration-based pricing differentiation", read 23 Dec 2026). Other groups show their number. */
export const REGISTRATION_GROUP_NAMES: Record<string, string> = {
  "0104": "High Intensity Daily Personal Activities",
  "0107": "Assistance with daily personal activities",
  "0115": "Assistance with daily life tasks in a group or shared living arrangement",
  "0117": "Development of daily living and life skills",
  "0125": "Participation in community, social and civic activities",
  "0133": "Specialised supported employment",
};

export const isRegistrationGroup = (s: string) => /^\d{4}$/.test(s.trim());

const day = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });

/** "From 1 July 2026" or "1 July 2026 to 30 June 2027" (en-AU short months). */
export function describeGroupPeriod(g: Pick<TenantRegistrationGroup, "registered_from" | "registered_to">): string {
  return g.registered_to ? `${day(g.registered_from)} to ${day(g.registered_to)}` : `From ${day(g.registered_from)}`;
}
