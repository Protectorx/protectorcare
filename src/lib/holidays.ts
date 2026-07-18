// Australian public holiday helpers. Reads public.public_holidays (shared reference) and feeds
// holiday date strings into the SCHADS penalty engine (schads-engine getDayType) and the leave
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

/**
 * Fetch holiday date strings (YYYY-MM-DD) for NATIONAL + the given jurisdiction, optionally within
 * a date range. `client` is any supabase-like client (pass the service client from payroll, or omit
 * to use the shared untyped browser client).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchHolidayDates(
  jurisdiction: Jurisdiction,
  fromISO?: string,
  toISO?: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any = dbUntyped,
): Promise<string[]> {
  try {
    const codes = jurisdiction === "NATIONAL" ? ["NATIONAL"] : ["NATIONAL", jurisdiction];
    let q = client.from("public_holidays").select("holiday_date").in("jurisdiction", codes);
    if (fromISO) q = q.gte("holiday_date", fromISO);
    if (toISO) q = q.lte("holiday_date", toISO);
    const { data } = await q;
    return [...new Set(((data ?? []) as { holiday_date: string }[]).map((r) => r.holiday_date))];
  } catch {
    return [];
  }
}
