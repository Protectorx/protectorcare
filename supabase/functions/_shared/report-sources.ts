// What the scheduled-report job (run-scheduled-reports) may read, and what it may put in an email. Pure, so vitest
// loads it; src/test/scheduled-reports-care.test.ts pins these lists to the report builder's own
// (src/components/ReportBuilder.tsx).

/** The builder's business sources and their columns: the only tables and columns a scheduled business report reads. */
export const BUSINESS_COLUMNS: Record<string, readonly string[]> = {
  invoices: ["invoice_number", "status", "subtotal", "tax_amount", "total", "issued_date", "due_date", "invoice_type", "created_at"],
  crm_deals: ["title", "stage", "value", "probability", "created_at"],
  sales_orders: ["order_number", "status", "total", "order_date", "created_at"],
  employees: ["full_name", "department", "position", "salary", "hire_date", "is_active"],
  products: ["name", "sku", "category", "price", "stock_qty", "created_at"],
  expenses: ["description", "category", "amount", "status", "expense_date"],
  leads: ["name", "email", "company", "status", "source", "created_at"],
  // the Helpdesk's tickets (Q24; the legacy tickets table had no ticket_number); no free-text subject or description
  helpdesk_tickets: ["ticket_no", "category", "status", "priority", "channel", "created_at", "resolved_at"],
};

/** Care sources (20261223182200): staff-only views, run through report_schedule_rows. */
export const CARE_TABLES: ReadonlySet<string> = new Set([
  "report_clients", "report_shifts", "report_claims", "report_incidents", "report_budgets", "report_workers",
]);

export type ReportCfg = {
  table?: string; selectedCols?: string[]; groupBy?: string;
  aggType?: "none" | "count" | "sum" | "avg"; aggColumn?: string;
  filters?: { column: string; operator: string; value: string }[];
};

const OPERATORS = new Set(["eq", "neq", "gt", "lt", "ilike"]);

/** The builder saves "Group by: None" as "none" (or ""): no grouping. */
export function normaliseCfg(cfg: ReportCfg): ReportCfg {
  return { ...cfg, groupBy: cfg.groupBy && cfg.groupBy !== "none" ? cfg.groupBy : "" };
}

/**
 * For a business report: the columns to select, or why it may not run. Only the builder's own columns of the
 * builder's own table (no `*`, no embedded resources such as `clients(*)`, no other column), and filters on those
 * columns with the builder's operators.
 */
export function businessSelect(raw: ReportCfg): { cols: string[] } | { problem: string } {
  const cfg = normaliseCfg(raw);
  const allowed = cfg.table ? BUSINESS_COLUMNS[cfg.table] : undefined;
  if (!allowed) return { problem: "not_a_report_source" };
  const cols = cfg.selectedCols && cfg.selectedCols.length ? cfg.selectedCols : [...allowed];
  if (cols.some((c) => !allowed.includes(c))) return { problem: "column_not_allowed" };
  for (const f of cfg.filters ?? []) {
    if (!f.value) continue;
    if (!allowed.includes(f.column) || !OPERATORS.has(f.operator)) return { problem: "filter_not_allowed" };
  }
  // the group and every column the report reads to group (a Count reads no column, so a leftover one is not refused)
  for (const k of [cfg.groupBy, ...(groupColumns(cfg) ?? [])]) if (k && !allowed.includes(k)) return { problem: "column_not_allowed" };
  // a grouped report also reads what it groups and adds up, whichever columns were chosen to show
  return { cols: [...new Set([...cols, ...(groupColumns(cfg) ?? [])])] };
}

/**
 * The columns a grouped report needs, or null when it is not grouped. Count needs only the group: the builder shows
 * no Column picker for it and saves no column (Q46: it used to need one, so a scheduled Count went out as rows).
 * Sum and Average need the group and their column.
 */
export function groupColumns(raw: ReportCfg): string[] | null {
  const { groupBy, aggType, aggColumn } = normaliseCfg(raw);
  if (!groupBy || !aggType || aggType === "none") return null;
  if (aggType === "count") return [groupBy];
  return aggColumn ? [...new Set([groupBy, aggColumn])] : null;
}

/** A grouped report's figures (one row a group, with its count, sum or average), or the rows as they are. */
export function aggregate(rows: Record<string, unknown>[], raw: ReportCfg): Record<string, unknown>[] {
  if (!groupColumns(raw)) return rows;
  const { groupBy, aggType, aggColumn } = normaliseCfg(raw);
  // a Map, so a group named "constructor" or "__proto__" is a group like any other, in the order first seen
  const groups = new Map<string, number[]>();
  for (const r of rows) {
    const k = String(r[groupBy!] ?? "Unknown");
    const vals = groups.get(k) ?? [];
    vals.push(aggType === "count" ? 1 : Number(r[aggColumn!]) || 0);
    groups.set(k, vals);
  }
  return [...groups.entries()].map(([group, vals]) => {
    const v = aggType === "count" ? vals.length
      : aggType === "sum" ? vals.reduce((a, b) => a + b, 0)
      : vals.reduce((a, b) => a + b, 0) / (vals.length || 1);
    return { group, [aggType!]: Math.round(v * 100) / 100 };
  });
}

/** A business report's email shows at most this many rows (or groups). */
export const MAX_ROWS_EMAILED = 100;
/** One request's worth of rows, and the most a grouped business report reads (in pages) before it says it was cut:
 *  the report builder's own limits (src/lib/report-query.ts). */
export const BUSINESS_PAGE = 1000;
export const BUSINESS_MAX_ROWS = 20_000;

export type BusinessPage = { data: unknown[] | null; error: { message: string } | null; count: number | null };

/** A count from the server, or null when it gave none (or one that is not a number). */
const known = (c: number | null | undefined): number | null => (typeof c === "number" && Number.isFinite(c) ? c : null);

/**
 * A business report's rows, the number of rows that match (the exact count, asked for with the first page only; null
 * when the server gave none), and how many were read. A grouped report reads every matching row a page at a time, up
 * to BUSINESS_MAX_ROWS: the caller asks for the grouped columns only, ordered by them, so (while the data does not
 * change during the run) a page boundary cannot change the figures. Without a count it reads on until a short page
 * or the limit. A plain one reads the rows the email shows. (Q48: the job used to read 500 rows in no order and email
 * what it read as if it were everything.)
 */
export async function readBusinessRows(
  raw: ReportCfg,
  fetchPage: (from: number, to: number, withCount: boolean) => PromiseLike<BusinessPage>,
): Promise<{ rows: Record<string, unknown>[]; total: number | null; read: number } | { error: string }> {
  if (!groupColumns(raw)) {
    const { data, error, count } = await fetchPage(0, MAX_ROWS_EMAILED - 1, true);
    if (error) return { error: error.message };
    const rows = (data ?? []) as Record<string, unknown>[];
    return { rows, total: known(count), read: rows.length };
  }
  const rows: Record<string, unknown>[] = [];
  let total: number | null = null;
  for (let from = 0; from < BUSINESS_MAX_ROWS; from += BUSINESS_PAGE) {
    const { data, error, count } = await fetchPage(from, Math.min(from + BUSINESS_PAGE, BUSINESS_MAX_ROWS) - 1, from === 0);
    if (error) return { error: error.message };
    const got = (data ?? []) as Record<string, unknown>[];
    rows.push(...got);
    if (from === 0) total = known(count);
    if (got.length < BUSINESS_PAGE || (total !== null && rows.length >= total)) break;
  }
  return { rows, total, read: rows.length };
}

const n = (v: number) => v.toLocaleString("en-AU");
const many = (v: number, one: string, more: string) => `${n(v)} ${v === 1 ? one : more}`;

/** What a business report's email says about what it covers, one line each (plain text; the caller escapes it).
 *  total is null when the server gave no count. */
export function businessEmailNotes(o: { grouped: boolean; read: number; total: number | null; shown: number; app: string }): string[] {
  const notes: string[] = [];
  if (o.shown > MAX_ROWS_EMAILED) notes.push(`Showing the first ${MAX_ROWS_EMAILED} of ${n(o.shown)} groups: open ${o.app} to see them all.`);
  if (o.read === 0 && (o.total ?? 0) === 0) return notes; // the email already says no rows matched
  if (o.grouped) {
    if (o.total === null) {
      notes.push(`These figures are computed over the ${many(o.read, "row", "rows")} read. The number of matching rows was not available, so there may be more.`);
    } else if (o.read < o.total) {
      notes.push(`These figures are computed over the first ${n(o.read)} of ${n(o.total)} matching rows, so the last groups may be missing or incomplete: add filters to the report to cover them all.`);
    } else {
      notes.push(`Computed over all ${many(o.total, "matching row", "matching rows")}.`);
    }
  } else if (o.total === null) {
    if (o.read >= MAX_ROWS_EMAILED) notes.push(`Showing the first ${n(o.read)} rows. The number of matching rows was not available, so there may be more: open ${o.app} for the full export.`);
  } else if (o.read < o.total) {
    notes.push(`Showing the first ${n(o.read)} of ${n(o.total)} matching rows: open ${o.app} for the full export.`);
  }
  return notes;
}

/** The email's plain-text summary of a business report: the matching rows (or the rows read, when cut or not
 *  counted), and for a grouped one its groups. */
export function businessEmailSummary(o: { grouped: boolean; read: number; total: number | null; groups: number }): string {
  const rows = o.total === null
    ? `${many(o.read, "row", "rows")} read`
    : o.read < o.total && o.grouped
      ? `the first ${n(o.read)} of ${many(o.total, "matching row", "matching rows")}`
      : many(o.total, "matching row", "matching rows");
  return o.grouped && o.groups > 0 ? `${many(o.groups, "group", "groups")} over ${rows}` : rows;
}

/**
 * What a scheduled report's email may show: a business report its rows, as before; a care report nothing (null):
 * its email says only how many rows it has, with a pointer to the app. Not even grouped totals, which can name
 * people (grouped by client or worker).
 */
export function emailRows(isCare: boolean, out: Record<string, unknown>[]): Record<string, unknown>[] | null {
  return isCare ? null : out;
}
