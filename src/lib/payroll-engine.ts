import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { getSchadsRate, getDayType, calculateSchadsPay, type SchadsPayResult } from "@/lib/schads-engine";
import { calculatePAYGTax } from "@/lib/payg-tax";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

const DEFAULT_SUPER_RATE = 0.115; // 11.5% SG rate FY2024-25+

interface PayrollConfig {
  periodsPerYear?: number; // 26 fortnightly, 52 weekly, 12 monthly
  superRate?: number;
  defaultHourlyRate?: number;
}

interface EmployeePayBreakdown {
  employeeId: string;
  employeeName: string;
  totalHours: number;
  normalHours: number;
  overtimeHours: number;
  shifts: number;
  grossPay: number;
  taxAmount: number;
  superAmount: number;
  netPay: number;
  breakdownJson: Record<string, unknown>;
}

/**
 * Generate a comprehensive payroll run from attendance + SCHADS rates.
 * This REPLACES the simple flat-rate calculation with proper SCHADS award logic.
 */
export async function generateSchadsPayrollRun(
  tenantId: string,
  userId: string,
  periodStart: string,
  periodEnd: string,
  config: PayrollConfig = {}
): Promise<{ runId: string; runNumber: string; entries: EmployeePayBreakdown[] }> {
  const periodsPerYear = config.periodsPerYear ?? 26; // fortnightly default
  const superRate = config.superRate ?? DEFAULT_SUPER_RATE;
  const defaultRate = config.defaultHourlyRate ?? 30;

  // 1. Fetch attendance records
  const { data: attendances, error: attErr } = await supabase
    .from("attendances")
    .select("*, employees(full_name, department, schads_level, schads_pay_point)")
    .eq("tenant_id", tenantId)
    .gte("check_in", periodStart)
    .lte("check_in", periodEnd + "T23:59:59")
    .not("check_out", "is", null);
  if (!attendances || attendances.length === 0) throw new Error("No attendance records found for this period");

  // 2. Group by employee
  const byEmployee = new Map<string, {
    employeeId: string;
    name: string;
    schadsLevel: number;
    schadsPayPoint: number;
    records: typeof attendances;
  }>();

  for (const att of attendances) {
    const emp = (att as any).employees;
    const key = att.employee_id;
    if (!byEmployee.has(key)) {
      byEmployee.set(key, {
        employeeId: key,
        name: emp?.full_name || "Unknown",
        schadsLevel: emp?.schads_level || 0,
        schadsPayPoint: emp?.schads_pay_point || 1,
        records: [],
      });
    }
    byEmployee.get(key)!.records.push(att);
  }

  // 3. Calculate per employee
  const entries: EmployeePayBreakdown[] = [];

  for (const [, emp] of byEmployee) {
    let totalGross = 0;
    let totalNormal = 0;
    let totalOT = 0;
    let shiftCount = 0;
    const shiftBreakdowns: Record<string, unknown>[] = [];

    for (const att of emp.records) {
      const hours = Number(att.worked_hours || 0);
      if (hours <= 0) continue;
      shiftCount++;

      const checkInDate = att.check_in.split("T")[0];
      const checkInTime = att.check_in.includes("T") ? att.check_in.split("T")[1].slice(0, 5) : "09:00";
      const checkOutTime = att.check_out?.includes("T") ? att.check_out.split("T")[1].slice(0, 5) : "17:00";

      if (emp.schadsLevel > 0) {
        const rate = await getSchadsRate(tenantId, emp.schadsLevel, emp.schadsPayPoint);
        if (rate) {
          const dayType = getDayType(checkInDate);
          const result = calculateSchadsPay(rate, hours, dayType, checkInTime, checkOutTime);
          totalGross += result.totalPay;
          totalNormal += result.normalHours;
          totalOT += result.overtimeHours;
          shiftBreakdowns.push({
            date: checkInDate,
            hours,
            dayType,
            level: emp.schadsLevel,
            baseRate: result.baseRate,
            effectiveRate: result.effectiveRate,
            penalty: result.penaltyMultiplier,
            loading: result.loadingAmount,
            overtime: result.overtimeAmount,
            total: result.totalPay,
            breakdown: result.breakdown,
          });
          continue;
        }
      }

      // Fallback: flat rate
      const pay = hours * defaultRate;
      totalGross += pay;
      totalNormal += Math.min(hours, 7.6);
      totalOT += Math.max(0, hours - 7.6);
      shiftBreakdowns.push({
        date: checkInDate,
        hours,
        rate: defaultRate,
        total: pay,
        method: "flat_rate",
      });
    }

    totalGross = Math.round(totalGross * 100) / 100;
    const tax = calculatePAYGTax(totalGross, periodsPerYear);
    const superAmt = Math.round(totalGross * superRate * 100) / 100;
    const net = Math.round((totalGross - tax) * 100) / 100;

    entries.push({
      employeeId: emp.employeeId,
      employeeName: emp.name,
      totalHours: totalNormal + totalOT,
      normalHours: totalNormal,
      overtimeHours: totalOT,
      shifts: shiftCount,
      grossPay: totalGross,
      taxAmount: tax,
      superAmount: superAmt,
      netPay: net,
      breakdownJson: {
        schadsLevel: emp.schadsLevel,
        payPoint: emp.schadsPayPoint,
        taxMethod: "PAYG_FY2025-26",
        periodsPerYear,
        superRate,
        shifts: shiftBreakdowns,
      },
    });
  }

  // 4. Persist payroll run
  const totals = entries.reduce(
    (acc, e) => ({
      gross: acc.gross + e.grossPay,
      tax: acc.tax + e.taxAmount,
      super: acc.super + e.superAmount,
      net: acc.net + e.netPay,
    }),
    { gross: 0, tax: 0, super: 0, net: 0 }
  );

  const { count } = await supabase
    .from("payroll_runs")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId);

  const runNumber = `PAY-${String((count || 0) + 1).padStart(4, "0")}`;

  const { data: run, error: runErr } = await supabase
    .from("payroll_runs")
    .insert({
      tenant_id: tenantId,
      run_number: runNumber,
      period_start: periodStart,
      period_end: periodEnd,
      status: "draft",
      total_gross: totals.gross,
      total_tax: totals.tax,
      total_super: totals.super,
      total_net: totals.net,
      created_by: userId,
    } as any)
    .select("id, run_number")
    .single();
  // 5. Persist entries
  const entryRows = entries.map((e) => ({
    tenant_id: tenantId,
    payroll_run_id: run.id,
    employee_id: e.employeeId,
    total_hours: e.totalHours,
    shifts: e.shifts,
    hourly_rate: 0,
    gross_pay: e.grossPay,
    tax_amount: e.taxAmount,
    super_amount: e.superAmount,
    net_pay: e.netPay,
    leave_hours: 0,
    overtime_hours: e.overtimeHours,
    breakdown_json: e.breakdownJson,
  }));

  const { data: insertedEntries, error: entryErr } = await supabase
    .from("payroll_entries")
    .insert(entryRows as any)
    .select("id, employee_id");
  // 6. Create super records
  const superDueDate = getNextSuperDueDate();
  const superRows = entries.map((e) => {
    const entryId = (insertedEntries || []).find((ie: any) => ie.employee_id === e.employeeId)?.id;
    return {
      tenant_id: tenantId,
      employee_id: e.employeeId,
      payroll_entry_id: entryId || null,
      payroll_run_id: run.id,
      super_amount: e.superAmount,
      due_date: superDueDate,
    };
  });

  await insertMutation("super_records", superRows);

  // 7. Audit log
  logAuditAction(tenantId, userId, "created", "payroll_run", run.id, null, {
    source: "schads_payroll_engine",
    period: `${periodStart} to ${periodEnd}`,
    employees: entries.length,
    total_gross: totals.gross,
    total_super: totals.super,
  });

  return { runId: run.id, runNumber, entries };
}

/**
 * Approve a payroll run: locks entries, creates accounting entries.
 */
export async function approvePayrollRun(
  tenantId: string,
  userId: string,
  runId: string
) {
  // Update status
  const { error: updateErr } = await supabase
    .from("payroll_runs")
    .update({
      status: "approved",
      approved_at: new Date().toISOString(),
      approved_by: userId,
      updated_at: new Date().toISOString(),
    } as any)
    .eq("id", runId);
  // Get run details for accounting
  const { data: run } = await supabase
    .from("payroll_runs")
    .select("*")
    .eq("id", runId)
    .single();

  if (run) {
    // Create vendor bills for wages, tax, super
    const invoiceNumber = `WAGES-${(run as any).run_number}`;
    await insertMutation("invoices", {
      tenant_id: tenantId,
      invoice_number: invoiceNumber,
      subtotal: Number((run as any).total_gross),
      tax_amount: 0,
      total: Number((run as any).total_gross),
      due_date: new Date().toISOString().split("T")[0],
      status: "draft",
      invoice_type: "vendor_bill",
      source_type: "payroll_run",
      source_id: runId,
      created_by: userId,
      notes: `Wages expense for payroll ${(run as any).run_number}`,
    });

    // Trigger workflow
    triggerWorkflow("payroll_approved", tenantId, {
      id: runId,
      run_number: (run as any).run_number,
      total_gross: (run as any).total_gross,
      total_net: (run as any).total_net,
      total_super: (run as any).total_super,
    }, userId);
  }

  logAuditAction(tenantId, userId, "approved", "payroll_run", runId);
}

/**
 * Mark a payroll run as processed/paid.
 */
export async function processPayrollRun(
  tenantId: string,
  userId: string,
  runId: string
) {
  const { error } = await supabase
    .from("payroll_runs")
    .update({ status: "paid", updated_at: new Date().toISOString() } as any)
    .eq("id", runId);
  logAuditAction(tenantId, userId, "processed", "payroll_run", runId);
}

/**
 * Get next quarterly super due date per ATO rules.
 * Q1 (Jul-Sep) → 28 Oct, Q2 (Oct-Dec) → 28 Jan, Q3 (Jan-Mar) → 28 Apr, Q4 (Apr-Jun) → 28 Jul
 */
function getNextSuperDueDate(): string {
  const now = new Date();
  const month = now.getMonth(); // 0-11
  const year = now.getFullYear();

  if (month <= 2) return `${year}-04-28`; // Q3 due
  if (month <= 5) return `${year}-07-28`; // Q4 due
  if (month <= 8) return `${year}-10-28`; // Q1 due
  return `${year + 1}-01-28`; // Q2 due
}
