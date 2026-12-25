import { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FileDown, Play, Plus, X, BarChart3, Save, FileSpreadsheet, Printer } from "lucide-react";
import { toast } from "sonner";
import { insertMutation } from "@/lib/migrate-mutation";
import { exportRows } from "@/lib/report-export";
import {
  OPERATORS, REPORT_MAX_ROWS, REPORT_PAGE, REPORT_SHOW_ROWS, aggregateProblem, aggregateRows, describeReportError,
  filterProblem, groupedColumns, operatorAllowed, type AggType, type FilterDef,
} from "@/lib/report-query";

interface DataSourceConfig {
  label: string;
  table: string;
  /** "care": one of the staff-only report views (20261223182200); the database returns no rows to anyone else. */
  group?: "care";
  columns: { key: string; label: string; type: "text" | "number" | "date" }[];
}

// Care sources. Each is a database view that returns rows only to staff of the caller's own organisation and
// carries reportable columns only (no contact details, scheme numbers, bank, super or tax details, salary or
// incident narratives). Appended after the business sources so saved reports' sourceIdx keeps pointing where it did.
export const CARE_SOURCES: DataSourceConfig[] = [
  {
    label: "Clients", table: "report_clients", group: "care",
    columns: [
      { key: "name", label: "Name", type: "text" },
      { key: "preferred_name", label: "Preferred name", type: "text" },
      { key: "status", label: "Status", type: "text" },
      { key: "programme", label: "Programme", type: "text" },
      { key: "support_level", label: "Support level", type: "text" },
      { key: "primary_disability", label: "Primary disability", type: "text" },
      { key: "plan_management", label: "Plan management", type: "text" },
      { key: "is_complex", label: "Complex", type: "text" },
      { key: "suburb", label: "Suburb", type: "text" },
      { key: "state", label: "State", type: "text" },
      { key: "age", label: "Age", type: "number" },
      { key: "client_since", label: "Client since", type: "date" },
    ],
  },
  {
    label: "Shifts", table: "report_shifts", group: "care",
    columns: [
      { key: "shift_date", label: "Date", type: "date" },
      { key: "start_time", label: "Start", type: "text" },
      { key: "end_time", label: "End", type: "text" },
      { key: "hours", label: "Hours", type: "number" },
      { key: "status", label: "Status", type: "text" },
      { key: "client", label: "Client", type: "text" },
      { key: "worker", label: "Worker", type: "text" },
      { key: "service", label: "Service", type: "text" },
      { key: "programme", label: "Programme", type: "text" },
      { key: "support_item", label: "Support item", type: "text" },
      { key: "unit_price", label: "Unit price", type: "number" },
      { key: "is_sleepover", label: "Sleepover", type: "text" },
      { key: "mileage_km", label: "Km", type: "number" },
      { key: "compliance_status", label: "Compliance", type: "text" },
      { key: "authorization_status", label: "Authorisation", type: "text" },
      { key: "day_type", label: "Day type", type: "text" },
    ],
  },
  {
    label: "Claims", table: "report_claims", group: "care",
    columns: [
      { key: "programme", label: "Programme", type: "text" },
      { key: "claim_reference", label: "Claim ref", type: "text" },
      { key: "client", label: "Client", type: "text" },
      { key: "item", label: "Item", type: "text" },
      { key: "service_from", label: "Service from", type: "date" },
      { key: "service_to", label: "Service to", type: "date" },
      { key: "quantity", label: "Quantity", type: "number" },
      { key: "unit_price", label: "Unit price", type: "number" },
      { key: "total", label: "Total", type: "number" },
      { key: "status", label: "Status", type: "text" },
      { key: "payment_status", label: "Payment", type: "text" },
      { key: "payment_amount", label: "Paid", type: "number" },
      { key: "reject_reason", label: "Reject reason", type: "text" },
      { key: "submitted_at", label: "Submitted", type: "date" },
      { key: "created_at", label: "Created", type: "date" },
    ],
  },
  {
    label: "Incidents", table: "report_incidents", group: "care",
    columns: [
      { key: "occurred_at", label: "Occurred", type: "date" },
      { key: "reported_at", label: "Reported", type: "date" },
      { key: "incident_type", label: "Type", type: "text" },
      { key: "severity", label: "Severity", type: "text" },
      { key: "status", label: "Status", type: "text" },
      { key: "programme", label: "Programme", type: "text" },
      { key: "reportable_category", label: "Reportable category", type: "text" },
      { key: "reportable", label: "Reportable", type: "text" },
      { key: "triage_status", label: "Triage", type: "text" },
      { key: "follow_up_required", label: "Follow-up", type: "text" },
      { key: "notification_due_at", label: "Notice due", type: "date" },
      { key: "notified_at", label: "Notified", type: "date" },
      { key: "resolution_date", label: "Resolved", type: "date" },
      { key: "client", label: "Client", type: "text" },
      { key: "worker", label: "Worker", type: "text" },
    ],
  },
  {
    label: "Budgets", table: "report_budgets", group: "care",
    columns: [
      { key: "client", label: "Client", type: "text" },
      { key: "programme", label: "Programme", type: "text" },
      { key: "category", label: "Category", type: "text" },
      { key: "category_code", label: "Category code", type: "text" },
      { key: "allocated", label: "Allocated", type: "number" },
      { key: "spent", label: "Spent", type: "number" },
      { key: "committed", label: "Committed", type: "number" },
      { key: "remaining", label: "Remaining", type: "number" },
      { key: "used_pct", label: "Used %", type: "number" },
      { key: "effective_from", label: "From", type: "date" },
      { key: "effective_until", label: "Until", type: "date" },
      { key: "is_active", label: "Active", type: "text" },
    ],
  },
  {
    label: "Workers", table: "report_workers", group: "care",
    columns: [
      { key: "name", label: "Name", type: "text" },
      { key: "position", label: "Position", type: "text" },
      { key: "department", label: "Department", type: "text" },
      { key: "employment_type", label: "Employment type", type: "text" },
      { key: "schads_level", label: "SCHADS level", type: "number" },
      { key: "is_active", label: "Active", type: "text" },
      { key: "hire_date", label: "Hire date", type: "date" },
      { key: "weekly_capacity_hours", label: "Weekly capacity (h)", type: "number" },
      { key: "is_registered_nurse", label: "Registered nurse", type: "text" },
      { key: "onboarding_status", label: "Onboarding", type: "text" },
    ],
  },
];

export const DATA_SOURCES: DataSourceConfig[] = [
  {
    label: "Invoices",
    table: "invoices",
    columns: [
      { key: "invoice_number", label: "Invoice #", type: "text" },
      { key: "status", label: "Status", type: "text" },
      { key: "subtotal", label: "Subtotal", type: "number" },
      { key: "tax_amount", label: "Tax", type: "number" },
      { key: "total", label: "Total", type: "number" },
      { key: "issued_date", label: "Issue Date", type: "date" },
      { key: "due_date", label: "Due Date", type: "date" },
      { key: "invoice_type", label: "Type", type: "text" },
      { key: "created_at", label: "Created", type: "date" },
    ],
  },
  {
    label: "Deals",
    table: "crm_deals",
    columns: [
      { key: "title", label: "Title", type: "text" },
      { key: "stage", label: "Stage", type: "text" },
      { key: "value", label: "Value", type: "number" },
      { key: "probability", label: "Probability", type: "number" },
      { key: "created_at", label: "Created", type: "date" },
    ],
  },
  {
    label: "Sales Orders",
    table: "sales_orders",
    columns: [
      { key: "order_number", label: "Order #", type: "text" },
      { key: "status", label: "Status", type: "text" },
      { key: "total", label: "Total", type: "number" },
      { key: "order_date", label: "Order Date", type: "date" },
      { key: "created_at", label: "Created", type: "date" },
    ],
  },
  {
    label: "Employees",
    table: "employees",
    columns: [
      { key: "full_name", label: "Name", type: "text" },
      { key: "department", label: "Department", type: "text" },
      { key: "position", label: "Position", type: "text" },
      { key: "salary", label: "Salary", type: "number" },
      { key: "hire_date", label: "Hire Date", type: "date" },
      { key: "is_active", label: "Active", type: "text" },
    ],
  },
  {
    label: "Products",
    table: "products",
    columns: [
      { key: "name", label: "Name", type: "text" },
      { key: "sku", label: "SKU", type: "text" },
      { key: "category", label: "Category", type: "text" },
      { key: "price", label: "Price", type: "number" },
      { key: "stock_qty", label: "Stock Qty", type: "number" },
      { key: "created_at", label: "Created", type: "date" },
    ],
  },
  {
    label: "Expenses",
    table: "expenses",
    columns: [
      { key: "description", label: "Description", type: "text" },
      { key: "category", label: "Category", type: "text" },
      { key: "amount", label: "Amount", type: "number" },
      { key: "status", label: "Status", type: "text" },
      { key: "expense_date", label: "Date", type: "date" },
    ],
  },
  {
    label: "Leads",
    table: "leads",
    columns: [
      { key: "name", label: "Name", type: "text" },
      { key: "email", label: "Email", type: "text" },
      { key: "company", label: "Company", type: "text" },
      { key: "status", label: "Status", type: "text" },
      { key: "source", label: "Source", type: "text" },
      { key: "created_at", label: "Created", type: "date" },
    ],
  },
  {
    // The Helpdesk's own tickets (20260930050000_helpdesk): the legacy public.tickets table this source read had no
    // ticket_number column and is written by nothing, so the source failed or showed nothing (Q24). Readable by the
    // organisation's helpdesk agents, as on the Helpdesk screen. No subject or description: both are free text from
    // workers, participants and families, and a scheduled business report emails its rows.
    label: "Helpdesk Tickets",
    table: "helpdesk_tickets",
    columns: [
      { key: "ticket_no", label: "Ticket #", type: "number" },
      { key: "category", label: "Category", type: "text" },
      { key: "status", label: "Status", type: "text" },
      { key: "priority", label: "Priority", type: "text" },
      { key: "channel", label: "Channel", type: "text" },
      { key: "created_at", label: "Created", type: "date" },
      { key: "resolved_at", label: "Resolved", type: "date" },
    ],
  },
  ...CARE_SOURCES,
];

export function isCareTable(table: string | null | undefined): boolean {
  return !!table && CARE_SOURCES.some((d) => d.table === table);
}

/** A saved report's source: by its table when it has one (older saves have only the index). */
export function sourceIndexFor(cfg: { sourceIdx?: number; table?: string } | null | undefined): number {
  const byTable = cfg?.table ? DATA_SOURCES.findIndex((d) => d.table === cfg.table) : -1;
  if (byTable >= 0) return byTable;
  const i = cfg?.sourceIdx ?? 0;
  return i >= 0 && i < DATA_SOURCES.length ? i : 0;
}

export type { AggType, FilterDef };

export interface ReportConfig {
  sourceIdx: number;
  selectedCols: string[];
  groupBy: string;
  aggType: AggType;
  aggColumn: string;
  filters: FilterDef[];
}

export function ReportBuilder({ initialConfig }: { initialConfig?: ReportConfig } = {}) {
  const { tenant } = useAuth();
  const tenantId = tenant?.id;
  const qc = useQueryClient();

  const [sourceIdx, setSourceIdx] = useState(0);
  const [selectedCols, setSelectedCols] = useState<string[]>([]);
  const [groupBy, setGroupBy] = useState<string>("");
  const [aggType, setAggType] = useState<AggType>("none");
  const [aggColumn, setAggColumn] = useState<string>("");
  const [filters, setFilters] = useState<FilterDef[]>([]);
  const [executed, setExecuted] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [reportName, setReportName] = useState("");

  // Load a saved report definition and run it. The parent passes a new object
  // only on "Run", so this doesn't clobber in-progress edits.
  useEffect(() => {
    if (!initialConfig) return;
    setSourceIdx(sourceIndexFor(initialConfig as ReportConfig & { table?: string }));
    setSelectedCols(initialConfig.selectedCols ?? []);
    setGroupBy(initialConfig.groupBy ?? "");
    setAggType(initialConfig.aggType ?? "none");
    setAggColumn(initialConfig.aggColumn ?? "");
    setFilters(initialConfig.filters ?? []);
    setExecuted(true);
  }, [initialConfig]);

  const source = DATA_SOURCES[sourceIdx];

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!tenantId) throw new Error("No tenant");
      await insertMutation("report_definitions", {
        tenant_id: tenantId,
        name: reportName,
        // Persist the resolved table so scheduled delivery can run the query server-side
        // without the client-side DATA_SOURCES map.
        query_config: { sourceIdx, table: source.table, selectedCols, groupBy, aggType, aggColumn, filters },
      });
    },
    onSuccess: () => {
      setSaveOpen(false); setReportName("");
      qc.invalidateQueries({ queryKey: ["report_definitions"] });
      toast.success("Report saved — reuse it from Saved Reports");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const toggleColumn = (key: string) => {
    setSelectedCols((prev) => prev.includes(key) ? prev.filter((c) => c !== key) : [...prev, key]);
  };

  const addFilter = () => {
    setFilters((prev) => [...prev, { column: source.columns[0].key, operator: "eq", value: "" }]);
  };

  const columnOf = (key: string) => source.columns.find((c) => c.key === key);
  const setFilterColumn = (i: number, column: string) => {
    const type = columnOf(column)?.type ?? "text";
    // an operator the new column's type does not take goes back to Equals
    setFilters((prev) => prev.map((x, j) => j === i ? { ...x, column, operator: operatorAllowed(type, x.operator) ? x.operator : "eq" } : x));
  };
  // Why each filter cannot run as it stands (null: it can). The report does not run while any filter has a problem.
  const filterProblems = filters.map((f) => {
    const col = columnOf(f.column);
    return col ? filterProblem(col.type, col.label, f) : `${f.column} is not a column of ${source.label}.`;
  });
  const numericCols = source.columns.filter((c) => c.type === "number");
  // "none" in the Group By list means no grouping
  const group = groupBy && groupBy !== "none" ? groupBy : "";
  // a grouped Sum or Average without its number column does not run (it used to run as a plain list, saying nothing)
  const aggProblem = aggregateProblem(group, aggType, aggColumn, numericCols.map((c) => c.key));
  const blocked = filterProblems.some((p) => p !== null) || aggProblem !== null;

  const removeFilter = (i: number) => {
    setFilters((prev) => prev.filter((_, idx) => idx !== i));
  };

  const cols = selectedCols.length > 0 ? selectedCols : source.columns.map((c) => c.key);

  // The columns a grouped report reads: the group alone for Count, the group and the number column for Sum or Average.
  const groupCols = groupedColumns(group, aggType, aggColumn);
  const grouped = groupCols !== null;

  const { data: result, isLoading, error, refetch } = useQuery({
    queryKey: ["report_builder", source.table, tenantId, cols, filters, group, aggType, groupCols],
    queryFn: async (): Promise<{ rows: Record<string, unknown>[]; total: number; read: number }> => {
      if (!tenantId) return { rows: [], total: 0, read: 0 };
      // A grouped report reads only the columns it needs, every matching row a page at a time (ordered by them,
      // so a page boundary cannot change the figures), up to REPORT_MAX_ROWS; a plain one shows the first
      // REPORT_SHOW_ROWS. Both ask for the exact number of matching rows, so the screen can say when it shows fewer.
      const select = groupCols ? groupCols.join(",") : cols.join(",");
      const page = (from: number, to: number) => {
        let query = supabase.from(source.table as any).select(select, { count: "exact" }).eq("tenant_id", tenantId);
        for (const f of filters) {
          if (!f.value.trim()) continue;
          if (f.operator === "eq") query = query.eq(f.column, f.value);
          else if (f.operator === "neq") query = query.neq(f.column, f.value);
          else if (f.operator === "gt") query = query.gt(f.column, f.value);
          else if (f.operator === "lt") query = query.lt(f.column, f.value);
          else if (f.operator === "ilike") query = query.ilike(f.column, `%${f.value}%`);
        }
        // Soft-delete filter for applicable tables
        const softDeleteTables = ["invoices", "crm_deals", "employees", "products", "leads"];
        if (softDeleteTables.includes(source.table)) query = query.is("deleted_at", null);
        for (const c of groupCols ?? []) query = query.order(c);
        return query.range(from, to);
      };
      if (!grouped) {
        const { data, error, count } = await page(0, REPORT_SHOW_ROWS - 1);
        if (error) throw error;
        const rows = (data ?? []) as unknown as Record<string, unknown>[];
        return { rows, total: count ?? rows.length, read: rows.length };
      }
      const rows: Record<string, unknown>[] = [];
      let total = 0;
      for (let from = 0; from < REPORT_MAX_ROWS; from += REPORT_PAGE) {
        const { data, error, count } = await page(from, Math.min(from + REPORT_PAGE, REPORT_MAX_ROWS) - 1);
        if (error) throw error;
        const got = (data ?? []) as unknown as Record<string, unknown>[];
        rows.push(...got);
        total = count ?? rows.length;
        if (got.length < REPORT_PAGE || rows.length >= total) break;
      }
      return { rows, total, read: rows.length };
    },
    enabled: !!tenantId && executed && !blocked,
    retry: false,
  });
  const reportData = result?.rows ?? [];

  // Grouped figures over every row read (all matching rows, unless the result says it was cut)
  const aggregatedData = useMemo(() => {
    if (!grouped || reportData.length === 0) return null;
    return aggregateRows(reportData, group, aggType as Exclude<AggType, "none">, aggColumn);
  }, [reportData, grouped, group, aggType, aggColumn]);

  const doExport = (format: "csv" | "xlsx" | "pdf") => {
    const data = (aggregatedData || reportData) as Record<string, unknown>[];
    if (!data.length) return;
    exportRows(data, `report-${source.table}`, format);
    if (format !== "pdf") toast.success(`Report exported as ${format.toUpperCase()}`);
  };

  const displayData = aggregatedData || reportData;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2"><BarChart3 className="h-4 w-4" /> Report Builder</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Data Source */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs">Data Source</Label>
              <Select value={String(sourceIdx)} onValueChange={(v) => { setSourceIdx(Number(v)); setSelectedCols([]); setFilters([]); setGroupBy(""); setAggColumn(""); setExecuted(false); }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectLabel>Care</SelectLabel>
                    {DATA_SOURCES.map((ds, i) => ds.group === "care" ? <SelectItem key={i} value={String(i)}>{ds.label}</SelectItem> : null)}
                  </SelectGroup>
                  <SelectGroup>
                    <SelectLabel>Business</SelectLabel>
                    {DATA_SOURCES.map((ds, i) => ds.group !== "care" ? <SelectItem key={i} value={String(i)}>{ds.label}</SelectItem> : null)}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Group By</Label>
              <Select value={groupBy} onValueChange={setGroupBy}>
                <SelectTrigger><SelectValue placeholder="None" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  {source.columns.filter((c) => c.type === "text").map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <Label className="text-xs">Aggregate</Label>
                <Select value={aggType} onValueChange={(v) => setAggType(v as AggType)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    <SelectItem value="count">Count</SelectItem>
                    <SelectItem value="sum">Sum</SelectItem>
                    <SelectItem value="avg">Average</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {aggType !== "none" && aggType !== "count" && (
                <div className="space-y-1.5">
                  <Label className="text-xs">Column</Label>
                  <Select value={aggColumn} onValueChange={setAggColumn}>
                    <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                    <SelectContent>
                      {numericCols.map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
          </div>
          {aggProblem && <p className="text-xs text-destructive" data-testid="report-aggregate-problem">{aggProblem}</p>}

          {source.group === "care" && (
            <p className="text-xs text-muted-foreground" data-testid="care-source-note">
              Care data: only managers and administrators of your organisation can run this, and it leaves out contact
              details, scheme numbers, bank and pay details and incident descriptions.
            </p>
          )}

          {/* Column Selection */}
          <div className="space-y-1.5">
            <Label className="text-xs">Columns ({selectedCols.length === 0 ? "all" : selectedCols.length})</Label>
            <div className="flex flex-wrap gap-1.5">
              {source.columns.map((c) => (
                <Badge
                  key={c.key}
                  variant={selectedCols.includes(c.key) ? "default" : "outline"}
                  className="cursor-pointer text-xs"
                  onClick={() => toggleColumn(c.key)}
                >
                  {c.label}
                </Badge>
              ))}
            </div>
          </div>

          {/* Filters */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs">Filters</Label>
              <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={addFilter}><Plus className="h-3 w-3 mr-1" /> Filter</Button>
            </div>
            {filters.map((f, i) => (
              <div key={i} className="flex gap-2 items-center">
                <Select value={f.column} onValueChange={(v) => setFilterColumn(i, v)}>
                  <SelectTrigger className="w-36 h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>{source.columns.map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}</SelectContent>
                </Select>
                <Select value={f.operator} onValueChange={(v) => setFilters((prev) => prev.map((x, j) => j === i ? { ...x, operator: v } : x))}>
                  <SelectTrigger className="w-24 h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {/* only the operators this column's type takes (no Contains on a number or a date) */}
                    {OPERATORS[columnOf(f.column)?.type ?? "text"].map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Input className="h-8 flex-1" value={f.value} onChange={(e) => setFilters((prev) => prev.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} placeholder="Value" />
                <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => removeFilter(i)}><X className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
            {filterProblems.map((p, i) => p && (
              <p key={i} className="text-xs text-destructive" data-testid="report-filter-problem">{p}</p>
            ))}
          </div>

          <div className="flex gap-2">
            <Button onClick={() => { setExecuted(true); setTimeout(() => refetch(), 100); }} disabled={blocked}><Play className="h-4 w-4 mr-1" /> Run Report</Button>
            {/* a report that cannot run as it stands is not saved either (a scheduled copy would run it differently) */}
            <Button variant="outline" onClick={() => setSaveOpen(true)} disabled={blocked}><Save className="h-4 w-4 mr-1" /> Save</Button>
            {displayData.length > 0 && (
              <>
                <Button variant="outline" onClick={() => doExport("csv")}><FileDown className="h-4 w-4 mr-1" /> CSV</Button>
                <Button variant="outline" onClick={() => doExport("xlsx")}><FileSpreadsheet className="h-4 w-4 mr-1" /> Excel</Button>
                <Button variant="outline" onClick={() => doExport("pdf")}><Printer className="h-4 w-4 mr-1" /> PDF</Button>
              </>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Save this configuration as a reusable report definition */}
      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Save report</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Name</Label>
              <Input value={reportName} onChange={(e) => setReportName(e.target.value)} placeholder="e.g. Overdue invoices" />
            </div>
            <p className="text-xs text-muted-foreground">Saves the current data source, columns, filters, grouping and aggregation. Run it later from Saved Reports.</p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setSaveOpen(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate()} disabled={!reportName || saveMutation.isPending}>
                <Save className="h-4 w-4 mr-1" /> Save
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Results */}
      {executed && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              Results — {displayData.length} {aggregatedData ? "groups" : "rows"}
            </CardTitle>
            {!error && result && (aggregatedData ? (
              <p className="text-xs text-muted-foreground" data-testid="report-coverage">
                {result.read < result.total
                  ? `Computed over the first ${result.read.toLocaleString("en-AU")} of ${result.total.toLocaleString("en-AU")} matching rows: add filters to cover them all.`
                  : `Computed over all ${result.total.toLocaleString("en-AU")} matching rows.`}
              </p>
            ) : result.read < result.total ? (
              <p className="text-xs text-muted-foreground" data-testid="report-coverage">
                {`Showing the first ${result.read.toLocaleString("en-AU")} of ${result.total.toLocaleString("en-AU")} matching rows. Group the report, or add filters, to see figures over all of them.`}
              </p>
            ) : null)}
          </CardHeader>
          <CardContent className="p-0">
            {isLoading ? (
              <div className="flex justify-center py-8 text-muted-foreground">Loading...</div>
            ) : error ? (
              <div className="text-center py-8 text-sm text-destructive" role="alert" data-testid="report-error">
                {describeReportError(error as { code?: string; message?: string })}
              </div>
            ) : displayData.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No results found. Adjust filters and try again.</div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      {Object.keys(displayData[0]).map((key) => (
                        <TableHead key={key} className="text-xs">{key}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {displayData.slice(0, 100).map((row: any, i: number) => (
                      <TableRow key={i}>
                        {Object.values(row).map((val: any, j: number) => (
                          <TableCell key={j} className="text-sm">{val != null ? String(val) : "—"}</TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
