// Exporting NDIS claims to the NDIA bulk file: each claim is marked exported in the database FIRST, and
// the file is built only from the claims the database accepted. The claim triggers can refuse a claim at
// that point (for example a claim priced for a registration group that is no longer on record,
// 20261223100000_ndis_unregistered_price_limits.sql); such a claim stays a draft and must not be in the
// file, or the next export would send it again.

export interface MarkResult { error: { message: string } | null }

export async function markThenKeep<R>(
  rows: R[], mark: (row: R) => PromiseLike<MarkResult>,
): Promise<{ accepted: R[]; refused: Array<{ row: R; message: string }> }> {
  const accepted: R[] = [];
  const refused: Array<{ row: R; message: string }> = [];
  for (const row of rows) {
    try {
      const { error } = await mark(row);
      if (error) refused.push({ row, message: error.message });
      else accepted.push(row);
    } catch (e) {
      refused.push({ row, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return { accepted, refused };
}
