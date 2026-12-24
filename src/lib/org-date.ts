/**
 * The organisation's calendar (Q10). "Today" is the date where the organisation is, not the UTC date:
 * `new Date().toISOString().slice(0, 10)` is yesterday in Australia until 10 or 11 am, so screens defaulted claims and
 * forms to yesterday and showed no shifts today. The server uses tenant_tz() (default Australia/Sydney); this module is
 * the browser's copy of that rule.
 *
 * The organisation's timezone is set once its tenant loads (AuthContext calls setOrgTimeZone), so plain functions,
 * not only components, can ask for today. Until then, or for a timezone the browser does not know, it is
 * Australia/Sydney, as tenant_tz() falls back to.
 */

export const DEFAULT_ORG_TIME_ZONE = "Australia/Sydney";

let orgTimeZone = DEFAULT_ORG_TIME_ZONE;

function validZone(tz: string | null | undefined): string | null {
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** Set the organisation's timezone (an IANA name such as Australia/Perth); an unknown or empty one falls back. */
export function setOrgTimeZone(tz: string | null | undefined): void {
  orgTimeZone = validZone(tz) ?? DEFAULT_ORG_TIME_ZONE;
}

export function getOrgTimeZone(): string {
  return orgTimeZone;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function ymdFormat(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    fmtCache.set(tz, f);
  }
  return f;
}

/** The calendar date (YYYY-MM-DD) of an instant in the organisation's timezone (or `tz`). */
export function orgDateOf(instant: Date | number | string, tz: string = orgTimeZone): string {
  const d = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(d.getTime())) return "";
  return ymdFormat(validZone(tz) ?? DEFAULT_ORG_TIME_ZONE).format(d);
}

/** Today's date (YYYY-MM-DD) where the organisation is. */
export function orgToday(now: Date = new Date(), tz: string = orgTimeZone): string {
  return orgDateOf(now, tz);
}

/**
 * The calendar date a Date shows on this device (its local year, month and day), as YYYY-MM-DD. For a Date built from
 * local parts (new Date(y, m, d), setHours(0, 0, 0, 0)): toISOString() would give the UTC date, the day before in
 * Australia.
 */
export function localYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A YYYY-MM-DD date `n` calendar days later (earlier when negative). Pure date arithmetic, no timezone. */
export function addDaysYmd(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = Date.UTC(y, (m ?? 1) - 1, (d ?? 1) + n);
  return Number.isNaN(t) ? ymd : new Date(t).toISOString().slice(0, 10);
}

/** Today in the organisation, `n` days on (back when negative). */
export function orgDaysFromToday(n: number, now: Date = new Date(), tz: string = orgTimeZone): string {
  return addDaysYmd(orgToday(now, tz), n);
}

// The instant a local date begins is payroll-export.ts's localMidnightMs (P14).
