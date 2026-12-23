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
  tickets: ["ticket_number", "subject", "status", "priority", "created_at"],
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

/**
 * For a business report: the columns to select, or why it may not run. Only the builder's own columns of the
 * builder's own table (no `*`, no embedded resources such as `clients(*)`, no other column), and filters on those
 * columns with the builder's operators.
 */
export function businessSelect(cfg: ReportCfg): { cols: string[] } | { problem: string } {
  const allowed = cfg.table ? BUSINESS_COLUMNS[cfg.table] : undefined;
  if (!allowed) return { problem: "not_a_report_source" };
  const cols = cfg.selectedCols && cfg.selectedCols.length ? cfg.selectedCols : [...allowed];
  if (cols.some((c) => !allowed.includes(c))) return { problem: "column_not_allowed" };
  for (const f of cfg.filters ?? []) {
    if (!f.value) continue;
    if (!allowed.includes(f.column) || !OPERATORS.has(f.operator)) return { problem: "filter_not_allowed" };
  }
  for (const k of [cfg.groupBy, cfg.aggColumn]) if (k && !allowed.includes(k)) return { problem: "column_not_allowed" };
  return { cols };
}

/**
 * A care report's email carries no one's row: a grouped report sends its totals (one line per group), anything
 * else only the number of rows, with a pointer to the app. Business reports send their rows, as before.
 */
export function emailRows(isCare: boolean, cfg: ReportCfg, out: Record<string, unknown>[]): Record<string, unknown>[] | null {
  if (!isCare) return out;
  const grouped = !!cfg.groupBy && !!cfg.aggType && cfg.aggType !== "none" && (cfg.aggType === "count" || !!cfg.aggColumn);
  return grouped ? out : null;
}
