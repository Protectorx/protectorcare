import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { previewPayrollRun, generatePayrollRunOnServer, approvePayrollRunOnServer, markPayrollRunPaid, reviewReasonLabel, getPayrollApprovalPolicy, setPayrollSecondApprover, type PayrollPreview } from "@/lib/payroll-server";
import { orgToday, getOrgTimeZone } from "@/lib/org-date";
import { SchadsVerify } from "@/components/payroll/SchadsVerify";
import { AttendanceFixDialog, type AttendanceFixTarget } from "@/components/payroll/AttendanceFixDialog";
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
  Shield, TrendingUp, CheckCircle, Lock, FileText, AlertTriangle, Flag, PencilLine, Trash2,
} from "lucide-react";
import SchadsRatesManager from "@/components/client-management/SchadsRatesManager";
import SchadsCutoverTab from "@/components/client-management/SchadsCutoverTab";
import PayrollBankPayments from "@/components/payroll/PayrollBankPayments";
import SuperBatchManager from "@/components/finance/SuperBatchManager";
import PayrollExportPanel from "@/components/payroll/PayrollExportPanel";
import { dbUntyped } from "@/integrations/supabase/db";
import { ModuleHeader } from "@/components/ModuleHeader";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import {
  CorrectEntryDialog, FlagEntryDialog, RunCorrectionsPanel, DiscardDraftDialog, ShiftPayTable,
  useCanCorrectPayroll, useOpenFlagCounts, usePendingAdjustments,
  type PayrollEntryLike, type ShiftPayRow,
} from "@/components/payroll/PayrollCorrections";
import { PayslipEmailCell } from "@/components/payroll/PayslipEmailCell";
import { QueryError } from "@/components/QueryError";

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
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<PayrollPreview | null>(null);
  // the day the pay will be made (it chooses the withholding schedules); empty: the period's last day until it is set
  const [genPaymentDate, setGenPaymentDate] = useState("");
  const [replaceDraft, setReplaceDraft] = useState(false);
  const [paidOn, setPaidOn] = useState("");
  const [confirmRun, setConfirmRun] = useState<{ kind: "approve" | "pay"; run: any } | null>(null);
  const [payslipBusy, setPayslipBusy] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get("tab") || "payroll-runs";
  const canCorrect = useCanCorrectPayroll();
  // who approves pay runs: a second person, unless the organisation allows a one-person payroll (an admin's setting)
  // (refused while the organisation may not use payroll, e.g. in the read-only window after expiry: the line is then
  // left out, without the app-wide "couldn't load" toast)
  const { data: approvalPolicy } = useQuery({
    queryKey: ["payroll_approval_policy", tenantId],
    queryFn: getPayrollApprovalPolicy,
    enabled: !!tenantId,
    retry: false,
    meta: { errorInline: true },
  });
  const [correcting, setCorrecting] = useState<{ entry: PayrollEntryLike; flagId: string | null } | null>(null);
  const [flagging, setFlagging] = useState<PayrollEntryLike | null>(null);
  const [discarding, setDiscarding] = useState(false);

  // Fetch shift_pay records
  const { data: shiftPayRecords = [], isLoading: shiftPayLoading, error: shiftPayError } = useQuery({
    queryKey: ["shift_pay_records", tenantId],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("shift_pay")
        .select("*, employees(full_name, schads_level), client_shifts(shift_date)")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  // Fetch payroll runs
  const { data: payrollRuns = [], error: payrollRunsError, refetch: refetch_payrollRuns } = useQuery({
    queryKey: ["payroll_runs", tenantId],
    meta: { errorInline: true },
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
  const { data: runEntries = [], isLoading: runEntriesLoading, error: runEntriesError } = useQuery({
    queryKey: ["payroll_entries", selectedRunId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("payroll_entries")
        .select("*, employees(full_name, schads_level, user_id, email)")
        .eq("payroll_run_id", selectedRunId!)
        .order("gross_pay", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!selectedRunId,
  });

  // Payslips (manual + generated)
  const { data: payslips = [], error: payslipsError, refetch: refetch_payslips } = useQuery({
    queryKey: ["payslips", tenantId],
    meta: { errorInline: true },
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
  const { data: superRecords = [], error: superRecordsError, refetch: refetch_superRecords } = useQuery({
    queryKey: ["super_records", tenantId],
    meta: { errorInline: true },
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
      // a draft of exactly this period is replaced only when the person ticks it (the server refuses otherwise)
      const sameDraft = dryRunResult?.overlappingRuns.find((o) => o.status === "draft" && o.period_start === genPeriodStart && o.period_end === genPeriodEnd);
      return generatePayrollRunOnServer(genPeriodStart, genPeriodEnd, {
        paymentDate: genPaymentDate || null,
        replaceDraftId: replaceDraft && sameDraft ? sameDraft.id : null,
        // Q67: the digest of the preview shown above; the server refuses if pay changed since (a claim filed in between)
        expectedPreview: dryRunResult?.previewDigest || null,
      });
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["payroll_runs"] });
      qc.invalidateQueries({ queryKey: ["super_records"] });
      setGenOpen(false);
      setDryRunResult(null);
      setSelectedRunId(result.runId);
      qc.invalidateQueries({ queryKey: ["payroll_corrections"] });
      setReplaceDraft(false);
      if (result.needsReview > 0) {
        toast.warning(`Payroll ${result.runNumber} created (draft) — ${result.needsReview} worker(s) need review`, {
          description: "Hours or leave that could not be paid are listed on the run, and it can't be approved until they are fixed. Fix them, then generate the run again.",
          duration: 12000,
        });
      } else {
        toast.success(`Payroll ${result.runNumber} created with ${result.entries} employees — another manager or admin approves it`);
      }
      if (result.adjustments.applied > 0) {
        toast.info(`${result.adjustments.applied} correction(s) from paid runs added to ${result.runNumber}`);
      }
      if (result.adjustments.negativeEntries > 0) {
        toast.warning(`${result.adjustments.negativeEntries} worker(s) have a negative net after corrections — review before approving`, { duration: 12000 });
      }
    },
    onError: (e: Error) => {
      // Q67: pay changed since the preview this Create was checked against (the digest no longer matches): drop the
      // stale preview so the manager works from a fresh one; editing the dates already clears it (below)
      if (/changed since it was previewed/i.test(e.message)) setDryRunResult(null);
      toast.error(e.message);
    },
  });

  // Q65: the record a manager is fixing from the preview's review list
  const [fixTarget, setFixTarget] = useState<AttendanceFixTarget | null>(null);

  // Dry run — compute every worker's pay WITHOUT saving anything, so the operator can review the diff
  // and sign off before a real run is created. Required before "Create payroll run" is enabled.
  const dryRunMutation = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("Not authenticated");
      return previewPayrollRun(genPeriodStart, genPeriodEnd, genPaymentDate || null);
    },
    onSuccess: (result) => setDryRunResult(result),
    onError: (e: Error) => toast.error(e.message),
  });

  // Approve payroll run
  const approveMutation = useMutation({
    mutationFn: async (run: { id: string; total_net: number | string }) => {
      if (!tenantId || !user) throw new Error("Not authenticated");
      // the net total this person reviewed: the server refuses if the run has changed since
      return approvePayrollRunOnServer(run.id, Number(run.total_net));
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["payroll_runs"] });
      qc.invalidateQueries({ queryKey: ["invoices"] });
      toast.success(`${res.runNumber} approved${res.selfApproved ? " by the person who generated it (recorded)" : ""} — ${res.bills.map((b) => b.invoice_number).join(", ") || "no bills"} booked in Finance`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const secondApproverMutation = useMutation({
    mutationFn: async (required: boolean | null) => setPayrollSecondApprover(required),
    onSuccess: (p) => {
      qc.setQueryData(["payroll_approval_policy", tenantId], p);
      toast.success(p.requiresSecondApprover ? "A second person now approves pay runs" : "The person who generates a pay run may now approve it (recorded each time)");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Process payroll run
  const processMutation = useMutation({
    mutationFn: async (runId: string) => {
      if (!tenantId || !user) throw new Error("Not authenticated");
      return markPayrollRunPaid(runId, paidOn || null);
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["payroll_runs"] });
      qc.invalidateQueries({ queryKey: ["super_records"] });
      setPaidOn("");
      toast.success(`Payroll marked as paid on ${res.paymentDate} — super due by ${res.superDue}`);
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
  // Shifts whose pay needs review have no pay yet — leave them out of pay AND billable so the margin
  // is not overstated; the Shift Pay tab lists them.
  const pricedShiftPay = shiftPayRecords.filter((r: any) => r.pay_status !== "needs_review");
  const totalPayAmount = pricedShiftPay.reduce((s: number, r: any) => s + Number(r.pay_amount || 0), 0);
  const totalBillable = pricedShiftPay.reduce((s: number, r: any) => s + Number(r.billable_amount || 0), 0);
  const totalMargin = totalBillable - totalPayAmount;
  const totalSuperPending = superRecords.filter((s: any) => s.status === "pending").reduce((acc: number, s: any) => acc + Number(s.super_amount || 0), 0);
  const totalSuperOverdue = superRecords.filter((s: any) => {
    if (s.status === "paid") return false;
    return s.due_date && new Date(s.due_date) < new Date();
  }).length;

  const selectedRun = payrollRuns.find((r: any) => r.id === selectedRunId);
  const { data: openFlagCounts, error: openFlagCountsError } = useOpenFlagCounts(selectedRunId);
  const { data: pendingAdjustments, error: pendingAdjustmentsError } = usePendingAdjustments(tenantId);
  const taxWarnEntries = runEntries.filter((e: any) => typeof e.breakdown_json?.tax_warning === "string");
  // Notes about the run rather than a worker's declaration: out-of-date tables, and earlier drafts not counted.
  const taxTablesNotice = runEntries.map((e: any) => e.breakdown_json?.tax_tables_notice).find((n: unknown) => typeof n === "string") as string | undefined;
  const taxYtdEntries = runEntries.filter((e: any) => typeof e.breakdown_json?.tax_ytd_note === "string");
  const unpricedEntries = runEntries.filter((e: any) => Array.isArray(e.breakdown_json?.pay_needs_review) && e.breakdown_json.pay_needs_review.length > 0);
  const shiftPayNeedsReview = (shiftPayRecords as ShiftPayRow[]).filter((r) => r.pay_status === "needs_review").length;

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
                  Super (12% SG) and PAYG tax (the ATO's withholding schedules for the pay date) are computed automatically.
                </p>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>Period Start</Label>
                    <Input type="date" value={genPeriodStart} onChange={(e) => { setGenPeriodStart(e.target.value); setDryRunResult(null); setReplaceDraft(false); }} />
                  </div>
                  <div className="space-y-2">
                    <Label>Period End</Label>
                    <Input type="date" value={genPeriodEnd} onChange={(e) => { setGenPeriodEnd(e.target.value); setDryRunResult(null); setReplaceDraft(false); }} />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Payment date (optional)</Label>
                  <Input type="date" value={genPaymentDate} onChange={(e) => { setGenPaymentDate(e.target.value); setDryRunResult(null); }} />
                  <p className="text-xs text-muted-foreground">
                    The day the pay will be made: it chooses the ATO's withholding schedules. Until it is set, the period's last day is used; it is set when the run is marked paid.
                  </p>
                </div>
                <p className="text-xs text-muted-foreground">
                  There is no fallback rate: hours for a worker with no SCHADS classification (or no award rate) are listed for review and are not paid until fixed — the run can't be approved while any remain.
                </p>
                {pendingAdjustmentsError && (
                  <p className="text-xs text-destructive">Pending corrections from paid runs could not be checked: {(pendingAdjustmentsError as Error).message}</p>
                )}
                {pendingAdjustments && pendingAdjustments.count > 0 && (
                  <p className="text-xs text-info">
                    {pendingAdjustments.count} correction(s) from paid runs ({pendingAdjustments.net >= 0 ? "+" : "−"}${Math.abs(pendingAdjustments.net).toFixed(2)} net) will be added to the run when it is created.
                  </p>
                )}

                {/* Step 1: dry run — compute + review, nothing saved. */}
                <Button variant="outline" className="w-full" onClick={() => dryRunMutation.mutate()} disabled={!genPeriodStart || !genPeriodEnd || dryRunMutation.isPending}>
                  {dryRunMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  Preview (dry run — nothing saved)
                </Button>

                {dryRunResult && (
                  <div className="rounded-md border border-border bg-secondary/20 p-3 space-y-2">
                    <p className="text-xs text-warning-emphasis">
                      Preview — nothing is saved yet; review before creating the run. Paid leave is the ordinary hours of each weekday (the worker's weekly hours ÷ 5, at most 7.6), with the 17.5% loading on annual leave; a public holiday inside leave is paid as a public holiday. Super is on ordinary-time earnings. The created run still needs approval by another manager or admin before anyone is paid.
                    </p>
                    {!dryRunResult.periodEnded && (
                      <p className="text-xs text-warning-emphasis" role="alert">
                        This period has not ended yet (it ends at midnight after {genPeriodEnd}, the organisation's time). The run can be created once it has, so every shift in the period is paid.
                      </p>
                    )}
                    {dryRunResult.payDateIsPeriodEnd && (
                      <p className="text-xs text-muted-foreground" role="status">
                        No payment date set: the withholding schedules are chosen by the period's last day ({genPeriodEnd}) until the run is paid.
                      </p>
                    )}
                    {dryRunResult.overlappingRuns.length > 0 && (() => {
                      const same = dryRunResult.overlappingRuns.find((o) => o.status === "draft" && o.period_start === genPeriodStart && o.period_end === genPeriodEnd);
                      return (
                        <div className="text-xs text-warning-emphasis" role="alert">
                          {dryRunResult.overlappingRuns.map((o) => `${o.run_number} (${o.status}, ${o.period_start} → ${o.period_end})`).join(", ")} already cover{dryRunResult.overlappingRuns.length === 1 ? "s" : ""} part of this period: one run pays a period.
                          {same && dryRunResult.overlappingRuns.length === 1 ? (
                            <label className="mt-1 flex items-center gap-2 text-foreground">
                              <input type="checkbox" checked={replaceDraft} onChange={(e) => setReplaceDraft(e.target.checked)} />
                              Replace draft {same.run_number} with this run
                            </label>
                          ) : <span> Discard or correct it first.</span>}
                        </div>
                      );
                    })()}
                    {dryRunResult.leaveNotPaid.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        Leave not paid (casual workers accrue no paid leave; a manager decides, for example for family and domestic violence leave):{" "}
                        {dryRunResult.leaveNotPaid.map((l) => `${l.employee_name ?? "worker"} ${l.date} (${l.type})`).join(", ")}.
                      </p>
                    )}
                    {dryRunResult.entries.some((e) => typeof e.breakdownJson?.tax_tables_notice === "string") && (
                      <p className="text-xs text-warning-emphasis" role="status">
                        Tax tables out of date for this pay date: the ATO's 2027-28 withholding schedules are not in the app yet, so every worker's tax uses the 2026-27 schedules.
                      </p>
                    )}
                    <div className="max-h-64 overflow-auto">
                      <table className="w-full text-xs">
                        <thead className="text-muted-foreground"><tr className="text-left"><th className="py-1">Worker</th><th className="text-right">Hrs</th><th className="text-right">Leave</th><th className="text-right">Gross</th><th className="text-right">Tax</th><th className="text-right">Super</th><th className="text-right">Travel</th><th className="text-right">Net</th></tr></thead>
                        <tbody>
                          {dryRunResult.entries.map((e) => (
                            <tr key={e.employeeId} className="border-t border-border/50">
                              <td className="py-1">
                                {e.employeeName}
                                {e.payNeedsReview.length > 0 && (
                                  <span className="block text-[11px] text-warning-emphasis">
                                    {(() => { const h = e.payNeedsReview.reduce((s, x) => s + x.hours, 0); return h > 0 ? `${h.toFixed(1)}h not paid` : "Not paid yet"; })()} — {[...new Set(e.payNeedsReview.map((x) => reviewReasonLabel(x.reason)))].join("; ")}
                                  </span>
                                )}
                                {/* Q65: a record the manager can close with its real time (or void), or a sleepover period's end */}
                                {e.payNeedsReview.filter((x) => (x.attendance_id && x.source) || x.sleepover_period_id).map((x) => (
                                  <button key={`${x.reason}-${x.attendance_id ?? x.sleepover_period_id}`} type="button"
                                    className="block text-[11px] underline text-primary"
                                    onClick={() => setFixTarget(x.sleepover_period_id
                                      ? { kind: "sleepover", id: x.sleepover_period_id, label: `${e.employeeName}: sleepover on ${x.date}` }
                                      : { kind: "attendance", source: x.source!, id: x.attendance_id!,
                                          label: `${e.employeeName}: shift on ${x.date}${x.check_in ? `, checked in ${new Date(x.check_in).toLocaleString("en-AU", { timeZone: getOrgTimeZone() })}` : ""}` })}>
                                    {x.sleepover_period_id ? `Record the end of ${x.date}'s active period` : `Fix ${x.date}'s shift (check-out or void)`}
                                  </button>
                                ))}
                                {typeof e.breakdownJson?.tax_warning === "string" && (
                                  <span className="block text-[11px] text-warning-emphasis">Tax: {e.breakdownJson.tax_warning as string}</span>
                                )}
                                {typeof e.breakdownJson?.tax_ytd_note === "string" && (
                                  <span className="block text-[11px] text-warning-emphasis">Tax: {e.breakdownJson.tax_ytd_note as string}</span>
                                )}
                              </td>
                              <td className="text-right tabular-nums">{e.totalHours.toFixed(1)}</td>
                              <td className="text-right tabular-nums">{(e.leaveHours ?? 0).toFixed(1)}</td>
                              <td className="text-right tabular-nums">${e.grossPay.toFixed(2)}</td>
                              <td className="text-right tabular-nums">${e.taxAmount.toFixed(2)}</td>
                              <td className="text-right tabular-nums">${e.superAmount.toFixed(2)}</td>
                              <td className="text-right tabular-nums">{e.kmTravel > 0 ? `$${e.kmTravel.toFixed(2)}` : "-"}</td>
                              <td className="text-right tabular-nums font-medium">${e.netPay.toFixed(2)}</td>
                            </tr>
                          ))}
                          {dryRunResult.entries.length === 0 && <tr><td colSpan={8} className="py-2 text-center text-muted-foreground">No payable attendance or leave in this period.</td></tr>}
                        </tbody>
                        <tfoot className="border-t border-border font-medium">
                          <tr>
                            <td className="py-1">Total ({dryRunResult.entries.length})</td><td></td><td></td>
                            <td className="text-right tabular-nums">${dryRunResult.entries.reduce((s, e) => s + e.grossPay, 0).toFixed(2)}</td>
                            <td className="text-right tabular-nums">${dryRunResult.entries.reduce((s, e) => s + e.taxAmount, 0).toFixed(2)}</td>
                            <td className="text-right tabular-nums">${dryRunResult.entries.reduce((s, e) => s + e.superAmount, 0).toFixed(2)}</td>
                            <td className="text-right tabular-nums">${dryRunResult.entries.reduce((s, e) => s + e.kmTravel, 0).toFixed(2)}</td>
                            <td className="text-right tabular-nums">${dryRunResult.entries.reduce((s, e) => s + e.netPay, 0).toFixed(2)}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </div>
                )}

                <AttendanceFixDialog target={fixTarget} onClose={() => setFixTarget(null)}
                  onDone={() => { setFixTarget(null); dryRunMutation.mutate(); }} />
                {/* Step 2: create the run (draft) — only after reviewing the dry run. Still needs approval before pay. */}
                <Button className="w-full" onClick={() => generateRun.mutate()}
                  disabled={!dryRunResult || dryRunResult.entries.length === 0 || !dryRunResult.periodEnded || generateRun.isPending
                    || (dryRunResult.overlappingRuns.length > 0 && !replaceDraft)}>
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

      <Tabs value={tab} onValueChange={(v) => { const p = new URLSearchParams(searchParams); p.set("tab", v); setSearchParams(p, { replace: true }); }}>
        <TabsList>
          <TabsTrigger value="payroll-runs">Payroll Runs</TabsTrigger>
          <TabsTrigger value="shift-pay">Shift Pay (SCHADS){shiftPayNeedsReview > 0 && <Badge variant="outline" className="ml-1.5 border-warning text-warning-emphasis">{shiftPayNeedsReview}</Badge>}</TabsTrigger>
          <TabsTrigger value="super">Superannuation</TabsTrigger>
          <TabsTrigger value="payslips">Payslips</TabsTrigger>
          <TabsTrigger value="bank-payments">Bank Payments</TabsTrigger>
          <TabsTrigger value="payroll-export">Export to Payroll System</TabsTrigger>
          <TabsTrigger value="schads-rates">SCHADS Rates</TabsTrigger>
          <TabsTrigger value="award-cutover">Award Cutover</TabsTrigger>
        </TabsList>

        {/* Payroll Runs Tab */}
        <TabsContent value="payroll-runs">
          {approvalPolicy && (
            <div className="mb-3 text-xs text-muted-foreground flex items-center gap-2">
              {approvalPolicy.canChange ? (
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={approvalPolicy.requiresSecondApprover} disabled={secondApproverMutation.isPending}
                    onChange={(e) => secondApproverMutation.mutate(e.target.checked)} />
                  A second person approves pay runs (untick for a one-person payroll: the person who generates a run may then approve it, and each such approval is recorded)
                </label>
              ) : null}
              {approvalPolicy.canChange && approvalPolicy.setting !== null && (
                <button type="button" className="underline" disabled={secondApproverMutation.isPending}
                  onClick={() => secondApproverMutation.mutate(null)}>
                  use the default (a second person when there are two or more managers or admins)
                </button>
              )}
              {!approvalPolicy.canChange && (
                <span>{approvalPolicy.requiresSecondApprover ? "Pay runs are approved by a second person (not the one who generated them)." : "The person who generates a pay run may approve it (each such approval is recorded)."}</span>
              )}
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Run List */}
            <Card className="lg:col-span-1">
              <CardHeader className="pb-2"><CardTitle className="text-base">Payroll Runs</CardTitle></CardHeader>
              <CardContent className="p-0">
                {payrollRunsError ? (
                  <div className="p-3"><QueryError compact what="payroll runs" error={payrollRunsError} onRetry={() => void refetch_payrollRuns()} /></div>
                ) : payrollRuns.length === 0 ? (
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
                        <CardDescription>
                          {(selectedRun as any).period_start} → {(selectedRun as any).period_end}
                          {" · "}
                          {(selectedRun as any).payment_date
                            ? ((selectedRun as any).status === "paid" ? `paid on ${(selectedRun as any).payment_date}` : `to be paid on ${(selectedRun as any).payment_date}`)
                            : `payment date not set: the period end (${(selectedRun as any).period_end}) chooses the withholding schedules until it is paid`}
                          {(selectedRun as any).status !== "draft" && (selectedRun as any).approved_by && (selectedRun as any).approved_by === (selectedRun as any).created_by && (
                            <span className="block">Approved by the person who generated it.</span>
                          )}
                        </CardDescription>
                      </div>
                      <div className="flex gap-2">
                        {(selectedRun as any).status === "draft" && canCorrect && (
                          <Button size="sm" variant="ghost" onClick={() => setDiscarding(true)}>
                            <Trash2 className="h-4 w-4 mr-1" />Discard draft
                          </Button>
                        )}
                        {(selectedRun as any).status === "draft" && (
                          <Button size="sm" onClick={() => setConfirmRun({ kind: "approve", run: selectedRun })}
                            disabled={approveMutation.isPending || unpricedEntries.length > 0
                              || (!!approvalPolicy?.requiresSecondApprover && (selectedRun as any).created_by === user?.id)}
                            title={unpricedEntries.length > 0 ? "Some hours could not be priced — fix them before approving"
                              : approvalPolicy?.requiresSecondApprover && (selectedRun as any).created_by === user?.id ? "You generated this run: another manager or admin approves it" : undefined}>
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
                    {taxTablesNotice && (
                      <div className="mt-3 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm flex gap-2" role="status">
                        <AlertTriangle className="h-4 w-4 text-warning-emphasis shrink-0 mt-0.5" />
                        <div>
                          <p className="font-medium">Tax tables out of date for this pay date</p>
                          <p className="text-xs text-muted-foreground">
                            The ATO's 2027-28 withholding schedules are not in the app yet, so this run used the 2026-27 schedules for every worker.
                            {" "}Check the tax withheld against the ATO's current tables before approving.
                          </p>
                        </div>
                      </div>
                    )}
                    {taxYtdEntries.length > 0 && (
                      <div className="mt-3 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm flex gap-2">
                        <AlertTriangle className="h-4 w-4 text-warning-emphasis shrink-0 mt-0.5" />
                        <div>
                          <p className="font-medium">{taxYtdEntries.length} working holiday maker(s) have pay in an earlier draft run</p>
                          <p className="text-xs text-muted-foreground">
                            {taxYtdEntries.map((e: any) => e.employees?.full_name || "worker").join(", ")}: an earlier pay run this year is still a draft, so its pay was not counted toward their working holiday maker rate.
                            {" "}Approve the earlier run first, then generate this run again.
                          </p>
                        </div>
                      </div>
                    )}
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
                    {unpricedEntries.length > 0 && (
                      <div className="mt-3 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm flex gap-2">
                        <AlertTriangle className="h-4 w-4 text-warning-emphasis shrink-0 mt-0.5" />
                        <div>
                          <p className="font-medium">{unpricedEntries.length} worker(s) have hours or leave that could not be paid</p>
                          <p className="text-xs text-muted-foreground">
                            {unpricedEntries.map((e: any) => `${e.employees?.full_name || "worker"} (${[...new Set((e.breakdown_json.pay_needs_review as any[]).map((x) => reviewReasonLabel(String(x.reason))))].join("; ")})`).join(", ")}.
                            {" "}No rate was guessed. Fix them (the classification, the award rate, the worker's weekly hours, the leave request, or the clock times on the shift's "Clock time differs" alert), then generate the run again. It can't be approved until then.
                          </p>
                        </div>
                      </div>
                    )}
                    {openFlagCountsError && (
                      <p className="mt-2 text-xs text-destructive">Mismatch flags could not be loaded: {(openFlagCountsError as Error).message}</p>
                    )}
                    {(selectedRun as any).status !== "draft" && (
                      <p className="mt-2 text-xs text-muted-foreground flex items-center gap-1">
                        <Lock className="h-3 w-3" />Locked — entries can only be changed by a manager or admin with “Correct”, which records who, when, why and the before/after values.
                      </p>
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
                          <TableHead>Payslip email</TableHead>
                          <TableHead></TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {runEntriesLoading ? (
                           <TableRow><TableCell colSpan={10} className="text-center py-8"><Loader2 className="h-5 w-5 animate-spin mx-auto text-muted-foreground" /></TableCell></TableRow>
                         ) : runEntriesError ? (
                           <TableRow><TableCell colSpan={10} className="text-center py-8 text-destructive">Entries could not be loaded: {(runEntriesError as Error).message}</TableCell></TableRow>
                         ) : runEntries.length === 0 ? (
                           <TableRow><TableCell colSpan={10} className="text-center py-8 text-muted-foreground">No entries</TableCell></TableRow>
                         ) : runEntries.map((e: any) => (
                           <TableRow key={e.id}>
                             <TableCell className="font-medium">
                               {e.employees?.full_name || "—"}
                               {(openFlagCounts?.get(e.id) ?? 0) > 0 && (
                                 <Badge variant="outline" className="ml-2 border-warning text-warning-emphasis text-[10px]"><Flag className="h-3 w-3 mr-0.5" />{openFlagCounts!.get(e.id)} flagged</Badge>
                               )}
                               {(e.breakdown_json as any)?.adjustment_only && <Badge variant="secondary" className="ml-2 text-[10px]">correction only</Badge>}
                             </TableCell>
                             <TableCell>
                               {(e.breakdown_json as any)?.schadsLevel ? <Badge variant="outline">L{(e.breakdown_json as any).schadsLevel}</Badge> : <span className="text-xs text-muted-foreground">—</span>}
                               {Array.isArray(e.breakdown_json?.pay_needs_review) && e.breakdown_json.pay_needs_review.length > 0 && (
                                 <Badge variant="outline" className="ml-1 border-warning text-warning-emphasis text-[10px]">hours not priced</Badge>
                               )}
                             </TableCell>
                             <TableCell>{Number(e.total_hours).toFixed(1)}h</TableCell>
                             <TableCell>{Number(e.overtime_hours) > 0 ? `${Number(e.overtime_hours).toFixed(1)}h` : "—"}</TableCell>
                             <TableCell className="text-right font-semibold">${Number(e.gross_pay).toFixed(2)}</TableCell>
                             <TableCell className="text-right text-muted-foreground">${Number(e.tax_amount).toFixed(2)}</TableCell>
                             <TableCell className="text-right text-muted-foreground">${Number(e.super_amount).toFixed(2)}</TableCell>
                             <TableCell className="text-right font-semibold">${Number(e.net_pay).toFixed(2)}</TableCell>
                             <TableCell>
                               <PayslipEmailCell
                                 runId={selectedRunId!}
                                 runStatus={String((selectedRun as any)?.status ?? "")}
                                 entryId={e.id}
                                 entryIds={runEntries.map((x: any) => x.id)}
                                 hasEmail={!!e.employees?.email}
                               />
                             </TableCell>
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
                               {canCorrect && (selectedRun as any).status !== "draft" && e.employees?.user_id !== user?.id && (
                                 <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setCorrecting({ entry: e, flagId: null })}>
                                   <PencilLine className="h-3 w-3 mr-1" />Correct
                                 </Button>
                               )}
                               <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setFlagging(e)} title="Flag a pay mismatch for review">
                                 <Flag className="h-3 w-3" />
                               </Button>
                             </TableCell>
                           </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                  <CardContent className="border-t pt-4">
                    <RunCorrectionsPanel
                      run={selectedRun as any}
                      entries={runEntries as PayrollEntryLike[]}
                      onCorrect={(entry, flagId) => setCorrecting({ entry, flagId })}
                    />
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
              <CardDescription>Calculated on the server from the SCHADS award data when a shift is completed. Shifts with no determinable rate are flagged for review — never priced at a guessed rate.</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <ShiftPayTable rows={shiftPayRecords as ShiftPayRow[]} isLoading={shiftPayLoading} error={(shiftPayError as Error | null) ?? null} />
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
                  {superRecordsError ? (
                    <TableRow><TableCell colSpan={7}><QueryError compact what="super records" error={superRecordsError} onRetry={() => void refetch_superRecords()} /></TableCell></TableRow>
                  ) : superRecords.length === 0 ? (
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
                {payslipsError ? (
                  <TableRow><TableCell colSpan={7}><QueryError compact what="payslips" error={payslipsError} onRetry={() => void refetch_payslips()} /></TableCell></TableRow>
                ) : payslips.length === 0 ? (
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

        <TabsContent value="payroll-export">
          <PayrollExportPanel />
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

      <CorrectEntryDialog
        open={!!correcting}
        onOpenChange={(o) => { if (!o) setCorrecting(null); }}
        entry={correcting?.entry ?? null}
        run={(selectedRun as any) ?? null}
        flagId={correcting?.flagId ?? null}
      />
      <FlagEntryDialog
        open={!!flagging}
        onOpenChange={(o) => { if (!o) setFlagging(null); }}
        entryId={flagging?.id ?? null}
        who={flagging?.employees?.full_name ?? null}
      />
      <DiscardDraftDialog
        open={discarding}
        onOpenChange={setDiscarding}
        run={(selectedRun as any) ?? null}
        onDiscarded={() => setSelectedRunId(null)}
      />

      <ConfirmActionDialog
        open={!!confirmRun}
        onOpenChange={(o) => { if (!o) { setConfirmRun(null); setPaidOn(""); } }}
        title={confirmRun?.kind === "pay" ? `Mark ${confirmRun?.run?.run_number} as paid?` : `Approve and lock ${confirmRun?.run?.run_number}?`}
        description={confirmRun ? (
          <>
            <p>Period {confirmRun.run.period_start} → {confirmRun.run.period_end}. Gross ${Number(confirmRun.run.total_gross).toFixed(2)} · PAYG ${Number(confirmRun.run.total_tax).toFixed(2)} · Super ${Number(confirmRun.run.total_super).toFixed(2)} · Net ${Number(confirmRun.run.total_net).toFixed(2)}.</p>
            {confirmRun.kind === "approve"
              ? <>
                  <p>Approving locks the run and books the wage, PAYG and super bills in Finance. The run is worked out again first, and it is refused if anything changed since you reviewed it. Nobody approves a run they are paid in. This can't be undone from here.</p>
                  {confirmRun.run.created_by === user?.id && !approvalPolicy?.requiresSecondApprover && (
                    <p className="mt-1">You generated this run. Your organisation allows a one-person payroll, so you may approve it yourself; this approval is recorded as such.</p>
                  )}
                </>
              : <>
                  <p>Only do this once the net pay has actually been transferred. Each worker is emailed their payslip, and super is due 7 business days after the payment date. This can't be undone from here.</p>
                  <div className="mt-2 space-y-1">
                    <Label>Paid on</Label>
                    <Input type="date" value={paidOn || orgToday()} onChange={(e) => setPaidOn(e.target.value)} />
                  </div>
                </>}
          </>
        ) : null}
        confirmLabel={confirmRun?.kind === "pay" ? "Yes, mark as paid" : "Yes, approve & lock"}
        onConfirm={() => {
          if (!confirmRun) return;
          if (confirmRun.kind === "approve") approveMutation.mutate(confirmRun.run);
          else processMutation.mutate(confirmRun.run.id);
          setConfirmRun(null);
        }}
      />
    </div>
  );
}
