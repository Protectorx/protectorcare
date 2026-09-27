// Australian public holiday helpers. Reads the caller organisation's EFFECTIVE calendar
// (effective_public_holidays: shared public.public_holidays + that organisation's own-state
// overrides from tenant_public_holidays) and feeds holiday date strings into the SCHADS penalty engine (schads-engine getDayType) and the leave
// accrual engine (leave-engine — excludes holidays from taken-day counting).

import { dbUntyped } from "@/integrations/supabase/db";

export type Jurisdiction = "NATIONAL" | "NSW" | "VIC" | "QLD" | "SA" | "WA" | "TAS" | "NT" | "ACT";

/** Best-effort map a tenant timezone to its state jurisdiction. Unknown → NATIONAL. */
export function jurisdictionFromTimezone(tz?: string | null): Jurisdiction {
  switch (tz) {
    case "Australia/Sydney": return "NSW";
    case "Australia/Melbourne": return "VIC";
    case "Australia/Brisbane": return "QLD";
    case "Australia/Adelaide": return "SA";
    case "Australia/Perth": return "WA";
    case "Australia/Hobart": return "TAS";
    case "Australia/Darwin": return "NT";
    case "Australia/Canberra": return "ACT";
    default: return "NATIONAL";
  }
}

/** One effective public holiday for the caller's organisation (see effective_public_holidays). */
export interface EffectiveHoliday {
  holiday_date: string;
  name: string;
  jurisdiction: string;
  /** 'shared' = the national/state calendar every organisation uses; 'organisation' = added by this organisation. */
  origin: "shared" | "organisation";
  /** public_holidays.id for shared rows, tenant_public_holidays.id for organisation rows. */
  holiday_id: string;
}

/**
 * Effective public holidays for the CALLER'S organisation: the shared NATIONAL + state calendar,
 * minus state holidays the organisation's company admin marked as not observed, plus days the
 * organisation added. Overrides are tenant-scoped server-side (effective_public_holidays always
 * uses the caller's own tenant), so one organisation's edits never change another's pay or billing.
 * `jurisdiction` omitted → the organisation's own state (from its timezone). Throws on failure.
 */
export async function fetchEffectiveHolidays(
  jurisdiction?: Jurisdiction | null,
  fromISO?: string,
  toISO?: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any = dbUntyped,
): Promise<EffectiveHoliday[]> {
  const { data, error } = await client.rpc("effective_public_holidays", {
    _jurisdiction: jurisdiction ?? null,
    _from: fromISO ?? null,
    _to: toISO ?? null,
  });
  if (error) throw new Error(`Couldn't load public holidays: ${error.message}`);
  return ((data ?? []) as EffectiveHoliday[]).map((h) => ({ ...h, holiday_date: String(h.holiday_date).slice(0, 10) }));
}

/**
 * Fetch holiday date strings (YYYY-MM-DD) for NATIONAL + the given jurisdiction, optionally within
 * a date range, with the caller's organisation overrides applied. `client` is any supabase-like
 * client (defaults to the shared untyped browser client).
 *
 * Throws when the calendar can't be read. It used to swallow the error and return [] — which priced
 * a public-holiday shift at ordinary rates and counted holidays as leave days without telling anyone.
 */
export async function fetchHolidayDates(
  jurisdiction: Jurisdiction,
  fromISO?: string,
  toISO?: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any = dbUntyped,
): Promise<string[]> {
  const rows = await fetchEffectiveHolidays(jurisdiction, fromISO, toISO, client);
  return [...new Set(rows.map((r) => r.holiday_date))];
}

/** Map an effective_public_holidays / override RPC error to a message a company admin can act on. */
export function describeHolidayError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String((err as { message?: string } | null)?.message ?? err ?? "");
  if (msg.includes("company_admin_required")) return "Only a company admin can change your organisation's holidays.";
  if (msg.includes("organisation_state_unknown")) return "Set your organisation's timezone to your state before editing state holidays.";
  if (msg.includes("already_a_public_holiday")) return "That date is already a public holiday for your state.";
  if (msg.includes("national_holiday_not_editable")) return "National public holidays can't be changed by an organisation.";
  if (msg.includes("not_a_state_holiday")) return "That date isn't a public holiday in your state.";
  if (msg.includes("name_required")) return "Enter a holiday name (2–120 characters).";
  if (msg.includes("override_not_found")) return "That holiday change no longer exists — refresh and try again.";
  if (msg.includes("read_only")) return "Read-only access: holidays can't be changed.";
  return msg || "Something went wrong changing holidays.";
}
