import { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FileDown, Play, Plus, X, BarChart3, Save, FileSpreadsheet, Printer } from "lucide-react";
import { toast } from "sonner";
import { insertMutation } from "@/lib/migrate-mutation";
import { exportRows } from "@/lib/report-export";

interface DataSourceConfig {
  label: string;
  table: string;
  columns: { key: string; label: string; type: "text" | "number" | "date" }[];
}

const DATA_SOURCES: DataSourceConfig[] = [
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
    label: "Helpdesk Tickets",
    table: "tickets",
    columns: [
      { key: "ticket_number", label: "Ticket #", type: "text" },
      { key: "subject", label: "Subject", type: "text" },
      { key: "status", label: "Status", type: "text" },
      { key: "priority", label: "Priority", type: "text" },
      { key: "created_at", label: "Created", type: "date" },
    ],
  },
];

type AggType = "none" | "count" | "sum" | "avg";
interface FilterDef { column: string; operator: string; value: string }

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
    setSourceIdx(initialConfig.sourceIdx ?? 0);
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

  const removeFilter = (i: number) => {
    setFilters((prev) => prev.filter((_, idx) => idx !== i));
  };

  const cols = selectedCols.length > 0 ? selectedCols : source.columns.map((c) => c.key);

  const { data: reportData = [], isLoading, refetch } = useQuery({
    queryKey: ["report_builder", source.table, tenantId, cols, filters, groupBy, aggType, aggColumn],
    queryFn: async () => {
      if (!tenantId) return [];
      let query = supabase.from(source.table as any).select(cols.join(",")).eq("tenant_id", tenantId).limit(100);

      // Apply filters
      for (const f of filters) {
        if (!f.value) continue;
        if (f.operator === "eq") query = query.eq(f.column, f.value);
        else if (f.operator === "neq") query = query.neq(f.column, f.value);
        else if (f.operator === "gt") query = query.gt(f.column, f.value);
        else if (f.operator === "lt") query = query.lt(f.column, f.value);
        else if (f.operator === "ilike") query = query.ilike(f.column, `%${f.value}%`);
      }

      // Soft-delete filter for applicable tables
      const softDeleteTables = ["invoices", "crm_deals", "employees", "products", "leads"];
      if (softDeleteTables.includes(source.table)) {
        query = query.is("deleted_at", null);
      }

      const { data, error } = await query;
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId && executed,
  });

  // Client-side aggregation
  const aggregatedData = useMemo(() => {
    if (!groupBy || aggType === "none" || !aggColumn || reportData.length === 0) return null;

    const groups: Record<string, number[]> = {};
    reportData.forEach((row: any) => {
      const key = String(row[groupBy] ?? "Unknown");
      if (!groups[key]) groups[key] = [];
      groups[key].push(Number(row[aggColumn]) || 0);
    });

    return Object.entries(groups).map(([group, values]) => {
      let result: number;
      if (aggType === "count") result = values.length;
      else if (aggType === "sum") result = values.reduce((a, b) => a + b, 0);
      else result = values.reduce((a, b) => a + b, 0) / values.length;
      return { group, [aggType]: Math.round(result * 100) / 100 };
    });
  }, [reportData, groupBy, aggType, aggColumn]);

  const doExport = (format: "csv" | "xlsx" | "pdf") => {
    const data = (aggregatedData || reportData) as Record<string, unknown>[];
    if (!data.length) return;
    exportRows(data, `report-${source.table}`, format);
    if (format !== "pdf") toast.success(`Report exported as ${format.toUpperCase()}`);
  };

  const numericCols = source.columns.filter((c) => c.type === "number");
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
              <Select value={String(sourceIdx)} onValueChange={(v) => { setSourceIdx(Number(v)); setSelectedCols([]); setFilters([]); setGroupBy(""); setExecuted(false); }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {DATA_SOURCES.map((ds, i) => <SelectItem key={i} value={String(i)}>{ds.label}</SelectItem>)}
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
                <Select value={f.column} onValueChange={(v) => setFilters((prev) => prev.map((x, j) => j === i ? { ...x, column: v } : x))}>
                  <SelectTrigger className="w-36 h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>{source.columns.map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}</SelectContent>
                </Select>
                <Select value={f.operator} onValueChange={(v) => setFilters((prev) => prev.map((x, j) => j === i ? { ...x, operator: v } : x))}>
                  <SelectTrigger className="w-24 h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="eq">Equals</SelectItem>
                    <SelectItem value="neq">Not Equal</SelectItem>
                    <SelectItem value="gt">Greater</SelectItem>
                    <SelectItem value="lt">Less</SelectItem>
                    <SelectItem value="ilike">Contains</SelectItem>
                  </SelectContent>
                </Select>
                <Input className="h-8 flex-1" value={f.value} onChange={(e) => setFilters((prev) => prev.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} placeholder="Value" />
                <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => removeFilter(i)}><X className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
          </div>

          <div className="flex gap-2">
            <Button onClick={() => { setExecuted(true); setTimeout(() => refetch(), 100); }}><Play className="h-4 w-4 mr-1" /> Run Report</Button>
            <Button variant="outline" onClick={() => setSaveOpen(true)}><Save className="h-4 w-4 mr-1" /> Save</Button>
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
          </CardHeader>
          <CardContent className="p-0">
            {isLoading ? (
              <div className="flex justify-center py-8 text-muted-foreground">Loading...</div>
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
