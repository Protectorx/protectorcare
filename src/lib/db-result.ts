/**
 * A Supabase result's data, or a thrown Error saying what could not be read or written.
 *
 * supabase-js never throws on a failed query: it resolves `{ data: null, error }`. Code that keeps only
 * `data` and writes `data ?? []` therefore turns an outage, a timeout or an RLS refusal into "no rows" —
 * in a pay run that means sleepover allowances, salary sacrifice or a subcontractor exclusion quietly
 * drop out. Wrap the awaited query instead:
 *
 *   const rows = orThrow(await db.from("sleepover_periods").select("…").in("shift_id", ids), "sleepover periods");
 *
 * `data` may still be null when the query succeeded (maybeSingle() with no row, a write without select()).
 */
export function orThrow<R extends { data: unknown; error: { message: string } | null }>(
  res: R,
  what: string,
): R["data"] {
  // Typed from the result itself, so a dbUntyped (any) query stays `any` rather than becoming `unknown`.
  if (res.error) throw new Error(`Couldn't load ${what}: ${res.error.message}`);
  return res.data;
}

/** As orThrow, for writes: names the change that failed rather than a load. */
export function writeOrThrow(res: { error: { message: string } | null }, what: string): void {
  if (res.error) throw new Error(`Couldn't ${what}: ${res.error.message}`);
}
