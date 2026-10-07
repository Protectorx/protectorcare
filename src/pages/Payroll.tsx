import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { generateSchadsPayrollRun, approvePayrollRun, processPayrollRun } from "@/lib/payroll-engine";
import { SchadsVerify } from "@/components/payroll/SchadsVerify";
import { insertMutation } from "@/lib/migrate-mutation";
import { logAuditAction } from "@/lib/audit-log";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import {
  Plus, Landmark, Calculator, Loader2, Clock, DollarSign,
  Shield, TrendingUp, CheckCircle, Lock, FileText, AlertTriangle,
} from "lucide-react";
import SchadsRatesManager from "@/components/client-management/SchadsRatesManager";
import SchadsCutoverTab from "@/components/client-management/SchadsCutoverTab";
import PayrollBankPayments from "@/components/payroll/PayrollBankPayments";
import SuperBatchManager from "@/components/finance/SuperBatchManager";
import { dbUntyped } from "@/integrations/supabase/db";
import { ModuleHeader } from "@/components/ModuleHeader";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";

const statusColors: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  approved: "bg-primary/15 text-primary",
  processed: "bg-info/15 text-info",
  paid: "bg-success/15 text-success",
};

const superStatusColors: Record<string, string> = {
  pending: "bg-warning/15 text-warning-emphasis",
  paid: "bg-success/15 text-success",
  overdue: "bg-destructive/15 text-destructive",
};

export default function Payroll() {
  const { tenantId, tenant, user } = useAuth();
  const qc = useQueryClient();
  const [genOpen, setGenOpen] = useState(false);
  const [genPeriodStart, setGenPeriodStart] = useState("");
  const [genPeriodEnd, setGenPeriodEnd] = useState("");
  const [genRate, setGenRate] = useState(30);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<Awaited<ReturnType<typeof generateSchadsPayrollRun>> | null>(null);
  const [confirmRun, setConfirmRun] = useState<{ kind: "approve" | "pay"; run: any } | null>(null);
  const [payslipBusy, setPayslipBusy] = useState<string | null>(null);

  // Fetch shift_pay records
  const { data: shiftPayRecords = [] } = useQuery({
    queryKey: ["shift_pay_records", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("shift_pay")
        .select("*, employees(full_name, schads_level)")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  // Fetch payroll runs
  const { data: payrollRuns = [] } = useQuery({
    queryKey: ["payroll_runs", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("payroll_runs")
        .select("*")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  // Fetch entries for selected run
  const { data: runEntries = [] } = useQuery({
    queryKey: ["payroll_entries", selectedRunId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("payroll_entries")
        .select("*, employees(full_name, schads_level)")
        .eq("payroll_run_id", selectedRunId!)
        .order("gross_pay", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!selectedRunId,
  });

  // Payslips (manual + generated)
  const { data: payslips = [] } = useQuery({
    queryKey: ["payslips", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("payslips")
        .select("*, employees(full_name)")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  // Super records
  const { data: superRecords = [] } = useQuery({
    queryKey: ["super_records", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("super_records")
        .select("*, employees(full_name)")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  const { data: employees = [] } = useQuery({
    queryKey: ["payroll_employees", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name").eq("tenant_id", tenantId!).eq("is_active", true).is("deleted_at", null);
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  // Generate payroll run
  const generateRun = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("Not authenticated");
      return generateSchadsPayrollRun(tenantId, user.id, genPeriodStart, genPeriodEnd, {
        defaultHourlyRate: genRate,
      });
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["payroll_runs"] });
      qc.invalidateQueries({ queryKey: ["super_records"] });
      setGenOpen(false);
      setDryRunResult(null);
      setSelectedRunId(result.runId);
      toast.success(`Payroll ${result.runNumber} created with ${result.entries.length} employees`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Dry run — compute every worker's pay WITHOUT saving anything, so the operator can review the diff
  // and sign off before a real run is created. Required before "Create payroll run" is enabled.
  const dryRunMutation = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("Not authenticated");
      return generateSchadsPayrollRun(tenantId, user.id, genPeriodStart, genPeriodEnd, { defaultHourlyRate: genRate, dryRun: true });
    },
    onSuccess: (result) => setDryRunResult(result),
    onError: (e: Error) => toast.error(e.message),
  });

  // Approve payroll run
  const approveMutation = useMutation({
    mutationFn: async (runId: string) => {
      if (!tenantId || !user) throw new Error("Not authenticated");
      return approvePayrollRun(tenantId, user.id, runId);
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["payroll_runs"] });
      qc.invalidateQueries({ queryKey: ["invoices"] });
      if (res.billsBooked && res.billsBooked > 0) {
        toast.success(`Payroll approved — ${res.billsBooked} accounting bill(s) booked in Finance`);
      } else {
        toast.warning("Payroll approved, but the wage/tax/super bills were not found in Finance.", {
          description: "Check Finance → Invoices before paying; the booking automation may have failed.",
          duration: 12000,
        });
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Process payroll run
  const processMutation = useMutation({
    mutationFn: async (runId: string) => {
      if (!tenantId || !user) throw new Error("Not authenticated");
      return processPayrollRun(tenantId, user.id, runId);
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["payroll_runs"] });
      toast.success("Payroll marked as paid");
      if (res.payslipDeliveryError) {
        toast.error(`Payslip emails were not sent: ${res.payslipDeliveryError}`, { duration: 12000 });
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Manual payslip (legacy)
  const [form, setForm] = useState({ employee_id: "", period_start: "", period_end: "", gross_salary: "0", deductions: "0" });
  const createManual = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("Not authenticated");
      const gross = parseFloat(form.gross_salary);
      const ded = parseFloat(form.deductions);
      if (!Number.isFinite(gross) || !Number.isFinite(ded)) throw new Error("Enter the gross salary and deductions");
      await insertMutation("payslips", {
        employee_id: form.employee_id,
        period_start: form.period_start,
        period_end: form.period_end,
        gross_salary: gross,
        deductions: ded,
        net_salary: gross - ded,
        tenant_id: tenantId,
      }, { tenantId, userId: user.id });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["payslips"] }); setManualOpen(false); toast.success("Payslip created"); },
    onError: (e: any) => toast.error(
      e?.code === "23505"
        ? "A payslip already exists for this employee and period."
        : e?.message || "Failed to create payslip",
    ),
  });

  // Stats
  const totalPayAmount = shiftPayRecords.reduce((s: number, r: any) => s + Number(r.pay_amount || 0), 0);
  const totalBillable = shiftPayRecords.reduce((s: number, r: any) => s + Number(r.billable_amount || 0), 0);
  const totalMargin = totalBillable - totalPayAmount;
  const totalSuperPending = superRecords.filter((s: any) => s.status === "pending").reduce((acc: number, s: any) => acc + Number(s.super_amount || 0), 0);
  const totalSuperOverdue = superRecords.filter((s: any) => {
    if (s.status === "paid") return false;
    return s.due_date && new Date(s.due_date) < new Date();
  }).length;

  const selectedRun = payrollRuns.find((r: any) => r.id === selectedRunId);
  const taxWarnEntries = runEntries.filter((e: any) => typeof e.breakdown_json?.tax_warning === "string");

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="payroll"
        title="Payroll"
        description="SCHADS Award-compliant pay management"
        actions={<>
          <Dialog open={genOpen} onOpenChange={setGenOpen}>
            <DialogTrigger asChild>
              <Button variant="outline"><Calculator className="h-4 w-4 mr-2" />Generate Payroll Run</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Clock className="h-5 w-5 text-primary" />
                  Generate SCHADS Payroll from Attendance
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  Calculates wages using SCHADS Award rates with penalties, loadings, and overtime.
                  Super (12% SG) and PAYG tax (progressive 2025-26 scale) are computed automatically.
                </p>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>Period Start</Label>
                    <Input type="date" value={genPeriodStart} onChange={(e) => { setGenPeriodStart(e.target.value); setDryRunResult(null); }} />
                  </div>
                  <div className="space-y-2">
                    <Label>Period End</Label>
                    <Input type="date" value={genPeriodEnd} onChange={(e) => { setGenPeriodEnd(e.target.value); setDryRunResult(null); }} />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Fallback Hourly Rate ($)</Label>
                  <Input type="number" min="0" step="0.01" value={genRate} onChange={(e) => { setGenRate(Number(e.target.value)); setDryRunResult(null); }} className="w-32" />
                  <p className="text-xs text-muted-foreground">Used when employee has no SCHADS level set</p>
                </div>

                {/* Step 1: dry run — compute + review, nothing saved. */}
                <Button variant="outline" className="w-full" onClick={() => dryRunMutation.mutate()} disabled={!genPeriodStart || !genPeriodEnd || dryRunMutation.isPending}>
                  {dryRunMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  Preview (dry run — nothing saved)
                </Button>

                {dryRunResult && (
                  <div className="rounded-md border border-border bg-secondary/20 p-3 space-y-2">
                    <p className="text-xs text-warning-emphasis">
                      Dry-run preview — nothing is saved yet; review before creating the run. Paid leave is valued at 8h/day with a flat 17.5% annual-leave loading; casuals excluded. Runs are blocked until the SCHADS award cutover is complete, and the created run still needs approval before anyone is paid.
                    </p>
                    <div className="max-h-64 overflow-auto">
                      <table className="w-full text-xs">
                        <thead className="text-muted-foreground"><tr className="text-left"><th className="py-1">Worker</th><th className="text-right">Hrs</th><th className="text-right">Leave</th><th className="text-right">Gross</th><th className="text-right">Tax</th><th className="text-right">Super</th><th className="text-right">Net</th></tr></thead>
                        <tbody>
                          {dryRunResult.entries.map((e) => (
                            <tr key={e.employeeId} className="border-t border-border/50">
                              <td className="py-1">
                                {e.employeeName}
                                {typeof e.breakdownJson?.tax_warning === "string" && (
                                  <span className="block text-[11px] text-warning-emphasis">Tax: {e.breakdownJson.tax_warning as string}</span>
                                )}
                              </td>
                              <td className="text-right tabular-nums">{e.totalHours.toFixed(1)}</td>
                              <td className="text-right tabular-nums">{(e.leaveHours ?? 0).toFixed(1)}</td>
                              <td className="text-right tabular-nums">${e.grossPay.toFixed(2)}</td>
                              <td className="text-right tabular-nums">${e.taxAmount.toFixed(2)}</td>
                              <td className="text-right tabular-nums">${e.superAmount.toFixed(2)}</td>
                              <td className="text-right tabular-nums font-medium">${e.netPay.toFixed(2)}</td>
                            </tr>
                          ))}
                          {dryRunResult.entries.length === 0 && <tr><td colSpan={7} className="py-2 text-center text-muted-foreground">No payable attendance or leave in this period.</td></tr>}
                        </tbody>
                        <tfoot className="border-t border-border font-medium">
                          <tr>
                            <td className="py-1">Total ({dryRunResult.entries.length})</td><td></td><td></td>
                            <td className="text-right tabular-nums">${dryRunResult.entries.reduce((s, e) => s + e.grossPay, 0).toFixed(2)}</td>
                            <td className="text-right tabular-nums">${dryRunResult.entries.reduce((s, e) => s + e.taxAmount, 0).toFixed(2)}</td>
                            <td className="text-right tabular-nums">${dryRunResult.entries.reduce((s, e) => s + e.superAmount, 0).toFixed(2)}</td>
                            <td className="text-right tabular-nums">${dryRunResult.entries.reduce((s, e) => s + e.netPay, 0).toFixed(2)}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </div>
                )}

                {/* Step 2: create the run (draft) — only after reviewing the dry run. Still needs approval before pay. */}
                <Button className="w-full" onClick={() => generateRun.mutate()} disabled={!dryRunResult || dryRunResult.entries.length === 0 || generateRun.isPending}>
                  {generateRun.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  Create payroll run (draft — needs approval before pay)
                </Button>
              </div>
            </DialogContent>
          </Dialog>

          <Dialog open={manualOpen} onOpenChange={setManualOpen}>
            <DialogTrigger asChild><Button variant="outline" size="sm"><Plus className="h-4 w-4 mr-2" />Manual Payslip</Button></DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>Create Manual Payslip</DialogTitle></DialogHeader>
              <div className="space-y-4">
                <Select value={form.employee_id} onValueChange={(v) => setForm((f) => ({ ...f, employee_id: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select employee" /></SelectTrigger>
                  <SelectContent>{employees.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}</SelectContent>
                </Select>
                <div className="grid grid-cols-2 gap-4">
                  <div><Label>Period Start</Label><Input type="date" value={form.period_start} onChange={(e) => setForm((f) => ({ ...f, period_start: e.target.value }))} /></div>
                  <div><Label>Period End</Label><Input type="date" value={form.period_end} onChange={(e) => setForm((f) => ({ ...f, period_end: e.target.value }))} /></div>
                </div>
                <Input type="number" placeholder="Gross salary" value={form.gross_salary} onChange={(e) => setForm((f) => ({ ...f, gross_salary: e.target.value }))} />
                <Input type="number" placeholder="Deductions" value={form.deductions} onChange={(e) => setForm((f) => ({ ...f, deductions: e.target.value }))} />
                <p className="text-sm text-muted-foreground">Net: ${(parseFloat(form.gross_salary) - parseFloat(form.deductions)).toFixed(2)}</p>
                <Button onClick={() => createManual.mutate()} disabled={createManual.isPending || !form.employee_id || !form.period_start || !form.period_end} className="w-full">
                  {createManual.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Create
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </>}
      />

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {[
          { label: "Total Pay", value: `$${totalPayAmount.toFixed(2)}`, icon: DollarSign, color: "text-primary" },
          { label: "Total Billable", value: `$${totalBillable.toFixed(2)}`, icon: TrendingUp, color: "text-success" },
          { label: "Margin", value: `$${totalMargin.toFixed(2)}`, icon: TrendingUp, color: totalMargin >= 0 ? "text-success" : "text-destructive" },
          { label: "Super Payable", value: `$${totalSuperPending.toFixed(2)}`, icon: Shield, color: "text-warning-emphasis" },
          { label: "Super Overdue", value: String(totalSuperOverdue), icon: AlertTriangle, color: totalSuperOverdue > 0 ? "text-destructive" : "text-muted-foreground" },
        ].map((kpi) => (
          <Card key={kpi.label}><CardContent className="p-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1"><kpi.icon className={`h-4 w-4 ${kpi.color}`} />{kpi.label}</div>
            <p className={`text-xl font-bold ${kpi.color}`}>{kpi.value}</p>
          </CardContent></Card>
        ))}
      </div>

      <Tabs defaultValue="payroll-runs">
        <TabsList>
          <TabsTrigger value="payroll-runs">Payroll Runs</TabsTrigger>
          <TabsTrigger value="shift-pay">Shift Pay (SCHADS)</TabsTrigger>
          <TabsTrigger value="super">Superannuation</TabsTrigger>
          <TabsTrigger value="payslips">Payslips</TabsTrigger>
          <TabsTrigger value="bank-payments">Bank Payments</TabsTrigger>
          <TabsTrigger value="schads-rates">SCHADS Rates</TabsTrigger>
          <TabsTrigger value="award-cutover">Award Cutover</TabsTrigger>
        </TabsList>

        {/* Payroll Runs Tab */}
        <TabsContent value="payroll-runs">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Run List */}
            <Card className="lg:col-span-1">
              <CardHeader className="pb-2"><CardTitle className="text-base">Payroll Runs</CardTitle></CardHeader>
              <CardContent className="p-0">
                {payrollRuns.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">No payroll runs yet</p>
                ) : (
                  <div className="divide-y">
                    {payrollRuns.map((r: any) => (
                      <div
                        key={r.id}
                        className={`p-3 cursor-pointer hover:bg-accent/50 transition-colors ${selectedRunId === r.id ? "bg-accent" : ""}`}
                        onClick={() => setSelectedRunId(r.id)}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-sm">{r.run_number}</span>
                          <Badge className={statusColors[r.status] || ""}>{r.status}</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground mt-1">{r.period_start} → {r.period_end}</p>
                        <p className="text-xs mt-1">Gross: <span className="font-medium">${Number(r.total_gross).toFixed(2)}</span> · Net: <span className="font-medium">${Number(r.total_net).toFixed(2)}</span></p>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Run Detail */}
            <Card className="lg:col-span-2">
              {selectedRun ? (
                <>
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <CardTitle className="text-base flex items-center gap-2">
                          {(selectedRun as any).run_number}
                          <Badge className={statusColors[(selectedRun as any).status] || ""}>{(selectedRun as any).status}</Badge>
                        </CardTitle>
                        <CardDescription>{(selectedRun as any).period_start} → {(selectedRun as any).period_end}</CardDescription>
                      </div>
                      <div className="flex gap-2">
                        {(selectedRun as any).status === "draft" && (
                          <Button size="sm" onClick={() => setConfirmRun({ kind: "approve", run: selectedRun })} disabled={approveMutation.isPending}>
                            {approveMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <CheckCircle className="h-4 w-4 mr-1" />}
                            Approve & Lock
                          </Button>
                        )}
                        {(selectedRun as any).status === "approved" && (
                          <Button size="sm" variant="outline" onClick={() => setConfirmRun({ kind: "pay", run: selectedRun })} disabled={processMutation.isPending}>
                            {processMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Lock className="h-4 w-4 mr-1" />}
                            Mark as Paid
                          </Button>
                        )}
                      </div>
                    </div>
                    {taxWarnEntries.length > 0 && (
                      <div className="mt-3 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm flex gap-2">
                        <AlertTriangle className="h-4 w-4 text-warning-emphasis shrink-0 mt-0.5" />
                        <div>
                          <p className="font-medium">{taxWarnEntries.length} worker(s) need their tax checked</p>
                          <p className="text-xs text-muted-foreground">
                            {taxWarnEntries.map((e: any) => `${e.employees?.full_name || "worker"} (${e.breakdown_json.tax_warning})`).join(", ")}.
                            {" "}Ask them to complete the TFN declaration in the worker app, or record their paper form from their employee file.
                          </p>
                        </div>
                      </div>
                    )}
                    {/* Summary row */}
                    <div className="grid grid-cols-4 gap-3 mt-3">
                      {[
                        { label: "Gross", value: `$${Number((selectedRun as any).total_gross).toFixed(2)}` },
                        { label: "Tax (PAYG)", value: `$${Number((selectedRun as any).total_tax).toFixed(2)}` },
                        { label: "Super (SG)", value: `$${Number((selectedRun as any).total_super).toFixed(2)}` },
                        { label: "Net Pay", value: `$${Number((selectedRun as any).total_net).toFixed(2)}` },
                      ].map((s) => (
                        <div key={s.label} className="text-center p-2 rounded bg-muted/50">
                          <p className="text-xs text-muted-foreground">{s.label}</p>
                          <p className="font-semibold text-sm">{s.value}</p>
                        </div>
                      ))}
                    </div>
                  </CardHeader>
                  <CardContent className="p-0">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Employee</TableHead>
                          <TableHead>SCHADS</TableHead>
                          <TableHead>Hours</TableHead>
                          <TableHead>OT</TableHead>
                          <TableHead className="text-right">Gross</TableHead>
                          <TableHead className="text-right">Tax</TableHead>
                          <TableHead className="text-right">Super</TableHead>
                          <TableHead className="text-right">Net</TableHead>
                          <TableHead></TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {runEntries.length === 0 ? (
                           <TableRow><TableCell colSpan={9} className="text-center py-8 text-muted-foreground">No entries</TableCell></TableRow>
                         ) : runEntries.map((e: any) => (
                           <TableRow key={e.id}>
                             <TableCell className="font-medium">{e.employees?.full_name || "—"}</TableCell>
                             <TableCell>
                               {(e.breakdown_json as any)?.schadsLevel ? <Badge variant="outline">L{(e.breakdown_json as any).schadsLevel}</Badge> : <span className="text-xs text-muted-foreground">Flat</span>}
                             </TableCell>
                             <TableCell>{Number(e.total_hours).toFixed(1)}h</TableCell>
                             <TableCell>{Number(e.overtime_hours) > 0 ? `${Number(e.overtime_hours).toFixed(1)}h` : "—"}</TableCell>
                             <TableCell className="text-right font-semibold">${Number(e.gross_pay).toFixed(2)}</TableCell>
                             <TableCell className="text-right text-muted-foreground">${Number(e.tax_amount).toFixed(2)}</TableCell>
                             <TableCell className="text-right text-muted-foreground">${Number(e.super_amount).toFixed(2)}</TableCell>
                             <TableCell className="text-right font-semibold">${Number(e.net_pay).toFixed(2)}</TableCell>
                             <TableCell>
                               <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={payslipBusy === e.id} onClick={async () => {
                                 // Open the window inside the click (before any await) so pop-up
                                 // blockers allow it; close it again if generation fails.
                                 const win = window.open("", "_blank");
                                 if (!win) { toast.error("Pop-up blocked — allow pop-ups for this site to view the payslip."); return; }
                                 setPayslipBusy(e.id);
                                 try {
                                   const { data, error } = await supabase.functions.invoke("generate-payslip", { body: { payroll_entry_id: e.id } });
                                   const html = (data as { html?: string } | null)?.html;
                                   if (error || (data as { error?: string } | null)?.error || !html) {
                                     throw new Error((data as { error?: string } | null)?.error || error?.message || "The payslip could not be generated");
                                   }
                                   win.document.write(html); win.document.close(); win.print();
                                 } catch (err: any) {
                                   win.close();
                                   toast.error(`Payslip not generated: ${err?.message || "unknown error"}`);
                                 } finally { setPayslipBusy(null); }
                               }}>
                                 {payslipBusy === e.id ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <FileText className="h-3 w-3 mr-1" />}Payslip
                               </Button>
                             </TableCell>
                           </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                  <CardContent className="border-t pt-4">
                    <SchadsVerify runId={selectedRunId!} />
                  </CardContent>
                </>
              ) : (
                <CardContent className="py-16 text-center text-muted-foreground">
                  <FileText className="h-8 w-8 mx-auto mb-2 opacity-50" />
                  <p>Select a payroll run to view details</p>
                </CardContent>
              )}
            </Card>
          </div>
        </TabsContent>

        {/* Shift Pay Tab */}
        <TabsContent value="shift-pay">
          <Card>
            <CardHeader>
              <CardTitle>Shift Pay Records</CardTitle>
              <CardDescription>Auto-generated from completed shifts using SCHADS Award rates</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>SCHADS</TableHead>
                    <TableHead>Hours</TableHead>
                    <TableHead>Rate</TableHead>
                    <TableHead>Penalty</TableHead>
                    <TableHead>Loading</TableHead>
                    <TableHead>OT</TableHead>
                    <TableHead className="text-right">Pay</TableHead>
                    <TableHead className="text-right">Billable</TableHead>
                    <TableHead className="text-right">Margin</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shiftPayRecords.length === 0 ? (
                    <TableRow><TableCell colSpan={10} className="text-center py-8 text-muted-foreground">No shift pay records yet</TableCell></TableRow>
                  ) : shiftPayRecords.map((r: any) => {
                    const margin = Number(r.billable_amount || 0) - Number(r.pay_amount || 0);
                    return (
                      <TableRow key={r.id}>
                        <TableCell className="font-medium">{r.employees?.full_name || "—"}</TableCell>
                        <TableCell>{r.schads_level ? <Badge variant="outline">L{r.schads_level}</Badge> : <span className="text-muted-foreground text-xs">—</span>}</TableCell>
                        <TableCell>{Number(r.hours_worked).toFixed(1)}h</TableCell>
                        <TableCell>${Number(r.hourly_rate).toFixed(2)}</TableCell>
                        <TableCell>{r.penalty_type && r.penalty_type !== "weekday" ? <Badge variant="secondary" className="text-xs">{r.penalty_type} ×{Number(r.penalty_multiplier).toFixed(2)}</Badge> : "—"}</TableCell>
                        <TableCell>{Number(r.loading_amount) > 0 ? `+$${Number(r.loading_amount).toFixed(2)}` : "—"}</TableCell>
                        <TableCell>{Number(r.overtime_hours) > 0 ? <span>{Number(r.overtime_hours).toFixed(1)}h (+${Number(r.overtime_amount).toFixed(2)})</span> : "—"}</TableCell>
                        <TableCell className="text-right font-semibold">${Number(r.pay_amount).toFixed(2)}</TableCell>
                        <TableCell className="text-right">${Number(r.billable_amount).toFixed(2)}</TableCell>
                        <TableCell className={`text-right font-medium ${margin >= 0 ? "text-success" : "text-destructive"}`}>${margin.toFixed(2)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Super Tab */}
        <TabsContent value="super">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>Superannuation (SG 12%)</CardTitle>
                  <CardDescription>Super Guarantee tracking per employee per pay run</CardDescription>
                </div>
                <div className="flex gap-3">
                  <div className="text-right">
                    <p className="text-xs text-muted-foreground">Pending</p>
                    <p className="font-bold text-warning-emphasis">${totalSuperPending.toFixed(2)}</p>
                  </div>
                  {totalSuperOverdue > 0 && (
                    <div className="text-right">
                      <p className="text-xs text-muted-foreground">Overdue</p>
                      <p className="font-bold text-destructive">{totalSuperOverdue} records</p>
                    </div>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Fund</TableHead>
                    <TableHead>ABN</TableHead>
                    <TableHead>Member #</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Due Date</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {superRecords.length === 0 ? (
                    <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No super records yet. Generate a payroll run to create super entries.</TableCell></TableRow>
                  ) : superRecords.map((s: any) => {
                    const isOverdue = s.status !== "paid" && s.due_date && new Date(s.due_date) < new Date();
                    const displayStatus = isOverdue ? "overdue" : s.status;
                    return (
                      <TableRow key={s.id}>
                        <TableCell className="font-medium">{s.employees?.full_name || "—"}</TableCell>
                        <TableCell>{s.fund_name}</TableCell>
                        <TableCell className="text-muted-foreground text-xs">{s.fund_abn || "—"}</TableCell>
                        <TableCell className="text-muted-foreground text-xs">{s.member_number || "—"}</TableCell>
                        <TableCell className="text-right font-semibold">${Number(s.super_amount).toFixed(2)}</TableCell>
                        <TableCell>{s.due_date || "—"}</TableCell>
                        <TableCell><Badge className={superStatusColors[displayStatus] || ""}>{displayStatus}</Badge></TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {/* Lodge super to the clearing house directly from the Super tab
              (previously only reachable under Finance → Super Batch). */}
          <div className="mt-6">
            <SuperBatchManager />
          </div>
        </TabsContent>

        <TabsContent value="payslips">
          <Card className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Period</TableHead>
                  <TableHead className="text-right">Gross</TableHead>
                  <TableHead className="text-right">Deductions</TableHead>
                  <TableHead className="text-right">Net</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payslips.length === 0 ? (
                  <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No payslips yet. Create one manually, or generate a payroll run and mark it paid.</TableCell></TableRow>
                ) : payslips.map((p: any) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-medium">{p.employees?.full_name || "—"}</TableCell>
                    <TableCell className="text-xs">{p.period_start} → {p.period_end}</TableCell>
                    <TableCell className="text-right">${Number(p.gross_salary || 0).toFixed(2)}</TableCell>
                    <TableCell className="text-right">${Number(p.deductions || 0).toFixed(2)}</TableCell>
                    <TableCell className="text-right font-semibold">${Number(p.net_salary || 0).toFixed(2)}</TableCell>
                    <TableCell><Badge variant={p.status === "paid" ? "default" : "secondary"}>{p.status || "draft"}</Badge></TableCell>
                    <TableCell className="text-xs text-muted-foreground">{p.created_at ? new Date(p.created_at).toLocaleDateString() : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </TabsContent>

        <TabsContent value="bank-payments">
          <PayrollBankPayments />
        </TabsContent>

        <TabsContent value="schads-rates">
          <SchadsRatesManager />
        </TabsContent>

        <TabsContent value="award-cutover">
          <SchadsCutoverTab />
        </TabsContent>
      </Tabs>

      <ConfirmActionDialog
        open={!!confirmRun}
        onOpenChange={(o) => { if (!o) setConfirmRun(null); }}
        title={confirmRun?.kind === "pay" ? `Mark ${confirmRun?.run?.run_number} as paid?` : `Approve and lock ${confirmRun?.run?.run_number}?`}
        description={confirmRun ? (
          <>
            <p>Period {confirmRun.run.period_start} → {confirmRun.run.period_end}. Gross ${Number(confirmRun.run.total_gross).toFixed(2)} · PAYG ${Number(confirmRun.run.total_tax).toFixed(2)} · Super ${Number(confirmRun.run.total_super).toFixed(2)} · Net ${Number(confirmRun.run.total_net).toFixed(2)}.</p>
            {confirmRun.kind === "approve"
              ? <p>Approving locks the run and books the wage, PAYG and super bills in Finance. This can't be undone from here.</p>
              : <p>Only do this once the net pay has actually been transferred. Each worker is emailed their payslip. This can't be undone from here.</p>}
          </>
        ) : null}
        confirmLabel={confirmRun?.kind === "pay" ? "Yes, mark as paid" : "Yes, approve & lock"}
        onConfirm={() => {
          if (!confirmRun) return;
          if (confirmRun.kind === "approve") approveMutation.mutate(confirmRun.run.id);
          else processMutation.mutate(confirmRun.run.id);
          setConfirmRun(null);
        }}
      />
    </div>
  );
}
