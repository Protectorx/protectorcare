// Calendar helpers for the 24/7 RN coverage surface (RnCoverageTab). Pure, timezone-safe
// arithmetic on YYYY-MM-DD strings.
//
//   - Never `new Date("YYYY-MM-DDT00:00:00")` + `toISOString()`: that round-trips a LOCAL
//     midnight through UTC, which anywhere east of Greenwich (all of Australia) lands on the
//     previous day. That was the bug that put every RN-coverage row one day off its label,
//     made the default window end two days before today, and made prev/next move −8/+6 days.
//   - Week convention is the roster's: Monday–Sunday (see SilReconcilePanel / sil-reconcile).
//   - Dates are built with Date.UTC and read back with the UTC getters, so the runtime's zone
//     never leaks in. Same approach as src/lib/sil-reconcile.ts addDays.

function utcDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
}

/** iso + n calendar days, as YYYY-MM-DD. Unparseable input is returned unchanged. */
export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = Date.UTC(y, (m ?? 1) - 1, (d ?? 1) + n);
  return Number.isNaN(t) ? iso : new Date(t).toISOString().slice(0, 10);
}

/**
 * Today's calendar date (YYYY-MM-DD) in `timeZone` — default: the runtime's local zone.
 * Never the UTC date, which is "yesterday" until ~10am AEST.
 */
export function todayIso(now: Date = new Date(), timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

/** Monday of the Mon–Sun week containing `iso`. */
export function mondayOf(iso: string): string {
  const dow = utcDate(iso).getUTCDay(); // 0 Sun .. 6 Sat
  return addDays(iso, dow === 0 ? -6 : 1 - dow);
}

/** The 7 dates of the week starting at `start` (start … start+6). */
export function weekDays(start: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

const weekdayFmt = new Intl.DateTimeFormat("en-AU", { weekday: "short", timeZone: "UTC" });
const monthFmt = new Intl.DateTimeFormat("en-AU", { month: "short", timeZone: "UTC" });

/**
 * "Mon 2 Mar" (en-AU names, day-first). Composed by hand rather than one combined
 * Intl call so the shape is stable across ICU builds (the combined en-AU form adds a comma).
 */
export function formatDayEnAu(iso: string, withYear = false): string {
  const d = utcDate(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const s = `${weekdayFmt.format(d)} ${d.getUTCDate()} ${monthFmt.format(d)}`;
  return withYear ? `${s} ${d.getUTCFullYear()}` : s;
}

/** "Mon 2 Mar – Sun 8 Mar 2026"; the year appears on both ends only when the range straddles one. */
export function formatWeekRange(start: string, end: string): string {
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return `${formatDayEnAu(start, !sameYear)} – ${formatDayEnAu(end, true)}`;
}
