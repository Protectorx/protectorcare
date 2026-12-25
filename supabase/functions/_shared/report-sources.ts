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
  for (const k of [cfg.groupBy, cfg.aggColumn]) if (k && !allowed.includes(k)) return { problem: "column_not_allowed" };
  return { cols };
}

/**
 * What a scheduled report's email may show: a business report its rows, as before; a care report nothing (null):
 * its email says only how many rows it has, with a pointer to the app. Not even grouped totals, which can name
 * people (grouped by client or worker).
 */
export function emailRows(isCare: boolean, out: Record<string, unknown>[]): Record<string, unknown>[] | null {
  return isCare ? null : out;
}
