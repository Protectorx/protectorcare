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

/** The most rows the job reads for a business report. */
export const BUSINESS_READ_LIMIT = 500;

/** For a grouped business report that read as many rows as the job reads: that its figures may not cover every row
 *  (Q48 is to read them all). Otherwise null. */
export function groupedCutNote(raw: ReportCfg, read: number): string | null {
  if (!groupColumns(raw) || read < BUSINESS_READ_LIMIT) return null;
  return `These figures cover only ${BUSINESS_READ_LIMIT} of the matching rows, the most a scheduled report reads. Run the report in the app for figures over all of them.`;
}

/**
 * What a scheduled report's email may show: a business report its rows, as before; a care report nothing (null):
 * its email says only how many rows it has, with a pointer to the app. Not even grouped totals, which can name
 * people (grouped by client or worker).
 */
export function emailRows(isCare: boolean, out: Record<string, unknown>[]): Record<string, unknown>[] | null {
  return isCare ? null : out;
}
