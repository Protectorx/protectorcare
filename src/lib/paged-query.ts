// Reading more rows than the data API returns at once (SEC4).
//
// The data API caps every response at a maximum number of rows: PostgREST's db-max-rows, set to 1,000 for the local and
// Rust stacks (backend/db/compose.yaml) and the "Max rows" setting of the Supabase project (1,000 by default). A
// query for more is cut off at the cap without an error, so a list, a total or an export over it was silently wrong.
//
// - fetchAllById reads a query in pages by id (keyset: each page asks for ids after the last one seen). Rows written
//   or removed between pages cannot make it read a row twice or skip one. For exports and for reports that must be
//   complete.
// - fetchAllRows reads by position (offset), for lists shown in another order (newest first, say). A row written or
//   removed between pages can shift the pages by one: a row read twice is dropped (by id), and one may be missed.
//
// Both read until a page comes back empty rather than until a short page, so they are right whatever the server's cap
// is (a production project may set it lower than 1,000), at the cost of one empty request at the end. Both stop at a
// stated maximum, and say when there was more.

/** The page size: the data API's cap. */
export const PAGE_ROWS = 1000;
/** The most rows one export reads (SEC4's export limit). */
export const EXPORT_MAX_ROWS = 10_000;
/** The most rows a screen list reads (more is shown as the first this many, with a note). */
export const LIST_MAX_ROWS = 5000;
/** The most rows a report that must be complete reads before refusing. */
export const REPORT_MAX_ROWS = 50_000;

type Result<T> = { data: T[] | null; error: { message: string; code?: string } | null };
type Page<T> = PromiseLike<Result<T>>;

export class TooManyRowsError extends Error {
  constructor(
    public readonly max: number,
    hint = "narrow the date range or filters and try again",
  ) {
    super(`More than ${max.toLocaleString("en-AU")} rows: ${hint}.`);
    this.name = "TooManyRowsError";
  }
}

/** The API refused a page for too many requests (its request limits, SEC4: `over_request_rate_limit`). */
export class RequestLimitError extends Error {
  constructor(message: string) {
    super(`${message} Wait a minute and try again.`);
    this.name = "RequestLimitError";
  }
}

/** For React Query's `retry`: a refusal for too many rows, or by the API's request limits, is not retried (either
 *  would read every page again, the second straight into the same limit); other failures once. */
export function retryUnlessTooManyRows(failureCount: number, error: unknown): boolean {
  return !(error instanceof TooManyRowsError) && !(error instanceof RequestLimitError) && failureCount < 1;
}

function pageError(error: { message: string; code?: string }): Error {
  return error.code === "over_request_rate_limit" ? new RequestLimitError(error.message) : new Error(error.message);
}

export interface AllRows<T> {
  rows: T[];
  /** True when there were more rows than `max` (only with `overMax: "truncate"`). */
  truncated: boolean;
}

interface Limit {
  max: number;
  /** "error" (the default): throw TooManyRowsError, for a report that would be wrong if partial. "truncate": return
   *  the first `max` with `truncated: true`, for an export or a list that says so. */
  overMax?: "error" | "truncate";
  /** The TooManyRowsError's advice. */
  hint?: string;
}

function over<T>(rows: T[], { max, overMax = "error", hint }: Limit): AllRows<T> {
  if (overMax === "error") throw new TooManyRowsError(max, hint);
  return { rows: rows.slice(0, max), truncated: true };
}

const idOf = (row: unknown): unknown => (row as { id?: unknown } | null)?.id;

/**
 * Every row of a query, `PAGE_ROWS` at a time by position. `page(from, to)` runs the query for rows `from`..`to`
 * inclusive, in a stable order, usually `(from, to) => db.from(t).select(...).order("date").order("id").range(from, to)`.
 */
export async function fetchAllRows<T>(page: (from: number, to: number) => Page<T>, limit: Limit): Promise<AllRows<T>> {
  const rows: T[] = [];
  const seen = new Set<unknown>();
  let offset = 0;
  for (;;) {
    // one row past the maximum, to know whether there is more
    const want = Math.min(PAGE_ROWS, limit.max + 1 - rows.length);
    const { data, error } = await page(offset, offset + want - 1);
    if (error) throw pageError(error);
    const got = data ?? [];
    offset += got.length;
    for (const row of got) {
      const id = idOf(row);
      if (id !== undefined && id !== null) {
        if (seen.has(id)) continue; // a page shifted by a row written in between
        seen.add(id);
      }
      rows.push(row);
    }
    if (rows.length > limit.max) return over(rows, limit);
    if (got.length === 0) return { rows, truncated: false };
  }
}

/** The part of a query builder fetchAllById uses (supabase-js's builders have it). */
interface KeysetQuery<T> {
  gt(column: "id", value: string): KeysetQuery<T>;
  order(column: "id"): KeysetQuery<T>;
  limit(count: number): Page<T>;
}

/**
 * Every row of a query, `PAGE_ROWS` at a time by id: `query()` builds the query with its filters but without an
 * order or a range, usually `() => db.from(t).select("id, ...").eq(...)`. Its rows must carry `id`. The rows come in
 * id order.
 */
export async function fetchAllById<T extends { id: string }>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supabase-js's builder types do not fit a narrow interface
  query: () => any,
  limit: Limit,
): Promise<AllRows<T>> {
  const rows: T[] = [];
  let after: string | null = null;
  for (;;) {
    const want = Math.min(PAGE_ROWS, limit.max + 1 - rows.length);
    let q = query() as KeysetQuery<T>;
    if (after !== null) q = q.gt("id", after);
    const { data, error } = await q.order("id").limit(want);
    if (error) throw pageError(error);
    const got = data ?? [];
    rows.push(...got);
    if (rows.length > limit.max) return over(rows, limit);
    if (got.length === 0) return { rows, truncated: false };
    const last = got[got.length - 1]?.id;
    if (typeof last !== "string" || last === "") throw new Error("fetchAllById: the query must select id");
    after = last;
  }
}
