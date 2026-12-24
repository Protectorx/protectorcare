import { orgToday } from "@/lib/org-date";
import { useState } from "react";
import { TrendingUp, FileDown, DollarSign, ShoppingCart, Briefcase, CalendarIcon, Wrench } from "lucide-react";
import { KpiCard } from "@/components/KpiCard";
import { MetricKpiCard, MetricValue } from "@/components/dashboard/MetricValue";
import { formatMetric, formatPercent } from "@/lib/metric-format";
import { ReportBuilder, isCareTable, type ReportConfig } from "@/components/ReportBuilder";
import { NdiaMarketPanel } from "@/components/NdiaMarketPanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { cn } from "@/lib/utils";
import { format, subDays, isWithinInterval, parseISO, startOfDay, endOfDay } from "date-fns";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend,
} from "recharts";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/hooks/use-toast";

const COLORS = [
  "hsl(var(--chart-1))", "hsl(var(--chart-2))", "hsl(var(--chart-3))",
  "hsl(var(--chart-4))", "hsl(var(--chart-5))", "hsl(var(--muted-foreground))",
];

const money = (n: number) => formatMetric(n, { prefix: "$" });

const PRESETS = [
  { label: "Last 7 days", days: 7 },
  { label: "Last 30 days", days: 30 },
  { label: "Last 90 days", days: 90 },
  { label: "All time", days: 0 },
];

function downloadCSV(data: Record<string, unknown>[], filename: string) {
  if (!data.length) return;
  const headers = Object.keys(data[0]);
  const csv = [headers.join(","), ...data.map((row) => headers.map((h) => `"${row[h] ?? ""}"`).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `${filename}.csv`; a.click();
  URL.revokeObjectURL(url);
}

function inRange(dateStr: string, from: Date | undefined, to: Date | undefined): boolean {
  if (!from) return true;
  try {
    const d = parseISO(dateStr);
    return isWithinInterval(d, { start: startOfDay(from), end: endOfDay(to || from) });
  } catch { return true; }
}

export default function Reporting() {
  const { tenant } = useAuth();
  const tenantId = tenant?.id;
  const [from, setFrom] = useState<Date | undefined>(subDays(new Date(), 30));
  const [to, setTo] = useState<Date | undefined>(new Date());
  const [reportTab, setReportTab] = useState("pipeline");
  const [loadedConfig, setLoadedConfig] = useState<ReportConfig | undefined>(undefined);

  const { data: rawDeals = [] } = useQuery({
    queryKey: ["report-deals-raw", tenantId],
    queryFn: async () => {
      if (!tenantId) return [];
      const { data, error } = await supabase.from("crm_deals").select("stage, value, created_at").eq("tenant_id", tenantId).is("deleted_at", null);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  const { data: rawInvoices = [] } = useQuery({
    queryKey: ["report-invoices-raw", tenantId],
    queryFn: async () => {
      if (!tenantId) return [];
      const { data, error } = await supabase.from("invoices").select("status, total, created_at").eq("tenant_id", tenantId).is("deleted_at", null);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  const { data: rawProducts = [] } = useQuery({
    queryKey: ["report-products-raw", tenantId],
    queryFn: async () => {
      if (!tenantId) return [];
      const { data, error } = await supabase.from("products").select("name, price, stock_qty, category, created_at").eq("tenant_id", tenantId).is("deleted_at", null);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  const { data: rawTasks = [] } = useQuery({
    queryKey: ["report-tasks-raw", tenantId],
    queryFn: async () => {
      if (!tenantId) return [];
      const { data, error } = await supabase.from("tasks").select("status, created_at").eq("tenant_id", tenantId);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  // Filter by date range
  const deals = rawDeals.filter((d) => inRange(d.created_at, from, to));
  const invoices = rawInvoices.filter((i) => inRange(i.created_at, from, to));
  const tasks = rawTasks.filter((t) => inRange(t.created_at, from, to));

  // Aggregations
  const pipelineData = (() => {
    const stages: Record<string, number> = {};
    deals.forEach((d) => { stages[d.stage] = (stages[d.stage] || 0) + Number(d.value); });
    return Object.entries(stages).map(([stage, value]) => ({ stage, value }));
  })();

  const invoiceAgg = (() => {
    const byStatus: Record<string, number> = {};
    let total = 0, paid = 0, overdue = 0;
    invoices.forEach((inv) => {
      total += Number(inv.total);
      if (inv.status === "paid") paid += Number(inv.total);
      if (inv.status === "overdue") overdue += Number(inv.total);
      byStatus[inv.status] = (byStatus[inv.status] || 0) + Number(inv.total);
    });
    return { total, paid, overdue, byStatus: Object.entries(byStatus).map(([name, value]) => ({ name, value })) };
  })();

  const inventoryAgg = (() => {
    let totalValue = 0;
    const cats: Record<string, number> = {};
    rawProducts.forEach((p) => {
      const val = Number(p.price) * Number(p.stock_qty);
      totalValue += val;
      const cat = p.category || "Uncategorized";
      cats[cat] = (cats[cat] || 0) + val;
    });
    return { totalValue, byCategory: Object.entries(cats).map(([name, value]) => ({ name, value })) };
  })();

  const taskData = (() => {
    const statuses: Record<string, number> = {};
    tasks.forEach((t) => { statuses[t.status] = (statuses[t.status] || 0) + 1; });
    return Object.entries(statuses).map(([name, value]) => ({ name, value }));
  })();

  const handleExport = (label: string, data: Record<string, unknown>[]) => {
    downloadCSV(data, `${label}-${orgToday()}`);
    toast({ title: "Exported", description: `${label} data downloaded as CSV.` });
  };

  const pipelineTotal = pipelineData.reduce((s, d) => s + d.value, 0);
  const totalTasks = taskData.reduce((s, d) => s + d.value, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Reporting</h1>
          <p className="text-muted-foreground text-sm mt-1">Cross-module analytics & data export</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {PRESETS.map((p) => (
            <Button
              key={p.label}
              variant={p.days === 0 && !from ? "secondary" : "outline"}
              size="sm"
              className="text-xs"
              onClick={() => {
                if (p.days === 0) { setFrom(undefined); setTo(undefined); }
                else { setFrom(subDays(new Date(), p.days)); setTo(new Date()); }
              }}
            >
              {p.label}
            </Button>
          ))}
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="text-xs">
                <CalendarIcon className="h-3.5 w-3.5 mr-1" />
                {from ? `${format(from, "MMM d")} – ${to ? format(to, "MMM d") : "..."}` : "Custom"}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="end">
              <Calendar
                mode="range"
                selected={{ from, to }}
                onSelect={(range) => { setFrom(range?.from); setTo(range?.to); }}
                numberOfMonths={2}
                className={cn("p-3 pointer-events-auto")}
              />
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* A sum over an EMPTY set is not "$0" — there is nothing to sum, so the tile reads "—". */}
        <MetricKpiCard title="Pipeline Value" value={deals.length > 0 ? pipelineTotal : null} format={money} reason="Not computable — no deals in this range" icon={TrendingUp} />
        <MetricKpiCard title="Total Invoiced" value={invoices.length > 0 ? invoiceAgg.total : null} format={money} reason="Not computable — no invoices in this range" icon={DollarSign} />
        <MetricKpiCard title="Inventory Value" value={rawProducts.length > 0 ? inventoryAgg.totalValue : null} format={money} reason="Not computable — no products recorded yet" icon={ShoppingCart} />
        <KpiCard title="Tasks Tracked" value={String(totalTasks)} icon={Briefcase} />
      </div>

      <Tabs value={reportTab} onValueChange={setReportTab}>
        <TabsList>
          <TabsTrigger value="pipeline">Pipeline</TabsTrigger>
          <TabsTrigger value="invoices">Invoices</TabsTrigger>
          <TabsTrigger value="inventory">Inventory</TabsTrigger>
          <TabsTrigger value="tasks">Tasks</TabsTrigger>
          <TabsTrigger value="builder"><Wrench className="h-3.5 w-3.5 mr-1" /> Report Builder</TabsTrigger>
          <TabsTrigger value="saved">Saved Reports</TabsTrigger>
          <TabsTrigger value="market">Market data</TabsTrigger>
        </TabsList>

        <TabsContent value="pipeline" className="mt-4">
          <Card>
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <CardTitle className="text-base font-semibold">Deal Pipeline by Stage</CardTitle>
              <Button variant="outline" size="sm" onClick={() => handleExport("pipeline", pipelineData)}><FileDown className="h-4 w-4 mr-1" /> Export</Button>
            </CardHeader>
            <CardContent>
              {pipelineData.length === 0 ? (
                <p className="flex items-center justify-center h-[300px] text-sm text-muted-foreground">No deals in this range</p>
              ) : (
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={pipelineData}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border) / 0.35)" />
                  <XAxis dataKey="stage" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} />
                  <YAxis tick={{ fontSize: 12 }} tickLine={false} axisLine={false} tickFormatter={(v) => `$${v / 1000}k`} />
                  <Tooltip formatter={(v: number) => `$${v.toLocaleString()}`} />
                  <Bar dataKey="value" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="invoices" className="mt-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-2 flex flex-row items-center justify-between">
                <CardTitle className="text-base font-semibold">Invoice Breakdown</CardTitle>
                <Button variant="outline" size="sm" onClick={() => handleExport("invoices", invoiceAgg.byStatus)}><FileDown className="h-4 w-4 mr-1" /> Export</Button>
              </CardHeader>
              <CardContent className="flex items-center justify-center">
                {invoices.length === 0 ? (
                  <p className="flex items-center justify-center h-[280px] text-sm text-muted-foreground">No invoices in this range</p>
                ) : (
                <ResponsiveContainer width="100%" height={280}>
                  <PieChart>
                    {/* In-slice labels clipped and overlapped at this size ("maining 100%" — QA 2026-09-24);
                        the share lives in the legend instead. recharts' `percent` is NaN when every slice
                        is 0 — formatPercent renders "—", not "NaN%". */}
                    <Pie data={invoiceAgg.byStatus} cx="50%" cy="50%" innerRadius={60} outerRadius={90} dataKey="value" labelLine={false}>
                      {invoiceAgg.byStatus.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                    </Pie>
                    <Tooltip formatter={(v: number) => `$${v.toLocaleString()}`} />
                    <Legend
                      formatter={(value: string, entry) => {
                        const total = invoiceAgg.byStatus.reduce((s, d) => s + (Number(d.value) || 0), 0);
                        const v = Number((entry?.payload as { value?: number } | undefined)?.value ?? 0);
                        return `${value} ${formatPercent(total > 0 ? v / total : null, { ratio: true })}`;
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-6 space-y-4">
                <div className="flex justify-between items-center py-3 border-b"><span className="text-sm text-muted-foreground">Total Invoiced</span><MetricValue value={invoices.length > 0 ? invoiceAgg.total : null} format={money} reason="Not computable — no invoices in this range" className="text-lg font-bold" /></div>
                <div className="flex justify-between items-center py-3 border-b"><span className="text-sm text-muted-foreground">Paid</span><MetricValue value={invoices.length > 0 ? invoiceAgg.paid : null} format={money} reason="Not computable — no invoices in this range" className="text-lg font-bold text-success" /></div>
                <div className="flex justify-between items-center py-3"><span className="text-sm text-muted-foreground">Overdue</span><MetricValue value={invoices.length > 0 ? invoiceAgg.overdue : null} format={money} reason="Not computable — no invoices in this range" className="text-lg font-bold text-destructive" /></div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="inventory" className="mt-4">
          <Card>
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <CardTitle className="text-base font-semibold">Inventory Value by Category</CardTitle>
              <Button variant="outline" size="sm" onClick={() => handleExport("inventory", inventoryAgg.byCategory)}><FileDown className="h-4 w-4 mr-1" /> Export</Button>
            </CardHeader>
            <CardContent>
              {inventoryAgg.byCategory.length === 0 ? (
                <p className="flex items-center justify-center h-[300px] text-sm text-muted-foreground">No products recorded yet</p>
              ) : (
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={inventoryAgg.byCategory} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="hsl(var(--border) / 0.35)" />
                  <XAxis type="number" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} tickFormatter={(v) => `$${v / 1000}k`} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} width={100} />
                  <Tooltip formatter={(v: number) => `$${v.toLocaleString()}`} />
                  <Bar dataKey="value" fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="tasks" className="mt-4">
          <Card>
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <CardTitle className="text-base font-semibold">Tasks by Status</CardTitle>
              <Button variant="outline" size="sm" onClick={() => handleExport("tasks", taskData)}><FileDown className="h-4 w-4 mr-1" /> Export</Button>
            </CardHeader>
            <CardContent className="flex items-center justify-center">
              {taskData.length === 0 ? (
                <p className="flex items-center justify-center h-[300px] text-sm text-muted-foreground">No tasks in this range</p>
              ) : (
              <ResponsiveContainer width="100%" height={300}>
                <PieChart>
                  <Pie data={taskData} cx="50%" cy="50%" innerRadius={60} outerRadius={100} dataKey="value" labelLine={false}>
                    {taskData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                  </Pie>
                  <Tooltip />
                  {/* Counts in the legend, not in-slice labels that clip at small sizes. */}
                  <Legend formatter={(value: string, entry) => `${value}: ${Number((entry?.payload as { value?: number } | undefined)?.value ?? 0)}`} />
                </PieChart>
              </ResponsiveContainer>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="builder" className="mt-4">
          <ReportBuilder initialConfig={loadedConfig} />
        </TabsContent>

        <TabsContent value="market" className="mt-4">
          <NdiaMarketPanel />
        </TabsContent>

        <TabsContent value="saved" className="mt-4">
          <SavedReportsTab tenantId={tenantId} onRun={(cfg) => { setLoadedConfig(cfg); setReportTab("builder"); }} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* ─── Saved Reports Tab ─── */
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2 as Loader2Icon, Trash2, Play as PlayIcon, CalendarClock } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

function SavedReportsTab({ tenantId, onRun }: { tenantId?: string; onRun: (cfg: ReportConfig) => void }) {
  const queryClient = useQueryClient();
  const [scheduleFor, setScheduleFor] = useState<{ id: string; name: string } | null>(null);
  const [frequency, setFrequency] = useState("weekly");
  const [recipients, setRecipients] = useState("");

  const { data: reports = [], isLoading } = useQuery({
    queryKey: ["report_definitions", tenantId],
    queryFn: async () => {
      if (!tenantId) return [];
      const { data, error } = await supabase.from("report_definitions").select("*").eq("tenant_id", tenantId).order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  const { data: schedules = [] } = useQuery({
    queryKey: ["report_schedules", tenantId],
    queryFn: async (): Promise<{ id: string; report_definition_id: string; frequency: string; recipients: string[] }[]> => {
      if (!tenantId) return [];
      const { data, error } = await dbUntyped.from("report_schedules").select("id, report_definition_id, frequency, recipients").eq("tenant_id", tenantId).eq("active", true);
      if (error) throw error;
      return (data ?? []) as any[];
    },
    enabled: !!tenantId,
  });
  const scheduleByReport = new Map(schedules.map((s) => [s.report_definition_id, s]));
  const scheduleForIsCare = isCareTable((reports as any[]).find((r) => r.id === scheduleFor?.id)?.query_config?.table);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await migrateMutation("report_definitions", "delete", {}, { id: id });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["report_definitions"] }),
  });

  const scheduleMutation = useMutation({
    mutationFn: async () => {
      if (!tenantId || !scheduleFor) throw new Error("No report");
      const emails = recipients.split(/[,\s]+/).map((e) => e.trim()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
      if (emails.length === 0) throw new Error("Enter at least one valid recipient email");
      const existing = scheduleByReport.get(scheduleFor.id);
      // PostgREST reports a refusal (a care report to someone who is not staff, a policy) as `error`, not a throw.
      const { error } = existing
        ? await dbUntyped.from("report_schedules").update({ frequency, recipients: emails }).eq("id", existing.id)
        : await dbUntyped.from("report_schedules").insert({ tenant_id: tenantId, report_definition_id: scheduleFor.id, frequency, recipients: emails });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["report_schedules"] }); setScheduleFor(null); setRecipients(""); toast({ title: "Scheduled", description: "Report will be emailed on the chosen cadence." }); },
    onError: (e: any) => toast({ title: "Couldn't schedule", description: e.message, variant: "destructive" }),
  });

  const unscheduleMutation = useMutation({
    mutationFn: async (scheduleId: string) => { await dbUntyped.from("report_schedules").delete().eq("id", scheduleId); },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["report_schedules"] }); toast({ title: "Schedule removed" }); },
  });

  if (isLoading) return <div className="flex justify-center py-8"><Loader2Icon className="h-6 w-6 animate-spin text-muted-foreground" /></div>;

  return (
    <div className="space-y-4">
      {reports.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-muted-foreground text-sm">No saved reports yet. Build a report in the Report Builder tab and click Save to reuse it here.</CardContent></Card>
      ) : (
        <Card>
          <Table>
            <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Description</TableHead><TableHead>Created</TableHead><TableHead></TableHead></TableRow></TableHeader>
            <TableBody>
              {reports.map((r: any) => {
                const sched = scheduleByReport.get(r.id);
                return (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.name}
                    {sched && <Badge variant="secondary" className="ml-2 text-[10px] capitalize">{sched.frequency}</Badge>}
                  </TableCell>
                  <TableCell className="text-muted-foreground text-sm">{r.description || "—"}</TableCell>
                  <TableCell className="text-muted-foreground text-sm">{new Date(r.created_at).toLocaleDateString()}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onRun((r.query_config || {}) as ReportConfig)}>
                        <PlayIcon className="h-3 w-3 mr-1" /> Run
                      </Button>
                      <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => { setScheduleFor({ id: r.id, name: r.name }); setFrequency(sched?.frequency || "weekly"); setRecipients((sched?.recipients || []).join(", ")); }}>
                        <CalendarClock className="h-3 w-3 mr-1" /> {sched ? "Edit schedule" : "Schedule"}
                      </Button>
                      {sched && (
                        <Button variant="ghost" size="icon" className="h-7 w-7" title="Remove schedule" onClick={() => unscheduleMutation.mutate(sched.id)}>
                          <CalendarClock className="h-3 w-3 text-muted-foreground" />
                        </Button>
                      )}
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => deleteMutation.mutate(r.id)}>
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );})}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog open={!!scheduleFor} onOpenChange={(o) => { if (!o) setScheduleFor(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Schedule "{scheduleFor?.name}"</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Frequency</Label>
              <Select value={frequency} onValueChange={setFrequency}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="daily">Daily</SelectItem>
                  <SelectItem value="weekly">Weekly</SelectItem>
                  <SelectItem value="monthly">Monthly</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Recipients</Label>
              <Input value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="alice@org.au, bob@org.au" />
              <p className="text-xs text-muted-foreground">Comma-separated emails. The report result is emailed on the cadence (top 100 rows inline).</p>
              {scheduleForIsCare && (
                <p className="text-xs text-muted-foreground" data-testid="care-schedule-note">
                  This is a care report: it can only be sent to staff of your organisation (managers and administrators, by their login email). It runs the report as it is now, with your access, and stops if you are no longer staff or the report is deleted. The email says only how many rows the report has; nobody's details are emailed.
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setScheduleFor(null)}>Cancel</Button>
              <Button onClick={() => scheduleMutation.mutate()} disabled={scheduleMutation.isPending}>
                <CalendarClock className="h-4 w-4 mr-1" /> Save schedule
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
