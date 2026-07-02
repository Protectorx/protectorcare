import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { calculatePAYGTax } from "@/lib/payg-tax";
import { logAutomation } from "@/lib/automation-logger";
import { retryWithBackoff } from "@/lib/retry-queue";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Attendance → Payroll: Generate a payroll run from attendance records for a period.
 * Uses the proper PAYG tax calculator instead of a flat rate.
 * Includes duplicate prevention and automation logging.
 *
 * NOTE: For SCHADS Award-based payroll, prefer `generateSchadsPayrollRun`
 * from `src/lib/payroll-engine.ts` which includes penalty rates and loadings.
 */
export async function generatePayrollRun(
  tenantId: string,
  userId: string,
  periodStart: string,
  periodEnd: string,
  hourlyRate: number = 30,
  periodsPerYear: number = 26,
  // Australian Superannuation Guarantee: 12.0% from FY2025-26 (legislated
  // final step). Was 0.115 here — a 0.5% SG shortfall on this legacy path.
  superRate: number = 0.12
) {
  const chainName = "attendance_to_payroll";

  try {
    // ── Duplicate prevention ──
    const { data: existingRuns } = await supabase
      .from("payroll_runs")
      .select("id, run_number")
      .eq("tenant_id", tenantId)
      .lte("period_start", periodEnd)
      .gte("period_end", periodStart)
      .limit(1);

    if (existingRuns && existingRuns.length > 0) {
      toast.warning(`Payroll run ${existingRuns[0].run_number} already covers this period`);
      return null;
    }

    // Fetch attendance records for the period
    const { data: records, error } = await supabase
      .from("attendances")
      .select("*, employees(full_name, department)")
      .eq("tenant_id", tenantId)
      .gte("check_in", periodStart)
      .lte("check_in", periodEnd)
      .not("check_out", "is", null);
    if (!records || records.length === 0) {
      toast.info("No attendance records found for this period");
      return null;
    }

    // Group by employee
    const byEmployee: Record<string, {
      employeeId: string;
      name: string;
      department: string;
      totalHours: number;
      shifts: number;
    }> = {};

    for (const r of records) {
      const key = r.employee_id;
      if (!byEmployee[key]) {
        byEmployee[key] = {
          employeeId: key,
          name: (r as any).employees?.full_name || "Unknown",
          department: (r as any).employees?.department || "—",
          totalHours: 0,
          shifts: 0,
        };
      }
      byEmployee[key].totalHours += Number(r.worked_hours || 0);
      byEmployee[key].shifts += 1;
    }

    const entries = Object.values(byEmployee).map(e => {
      const gross = Math.round(e.totalHours * hourlyRate * 100) / 100;
      // Use proper PAYG calculator instead of flat rate
      const periodGross = gross; // gross for this pay period
      const tax = calculatePAYGTax(periodGross, periodsPerYear);
      const superAmt = Math.round(gross * superRate * 100) / 100;
      const net = Math.round((gross - tax) * 100) / 100;
      return { ...e, grossPay: gross, tax, superAmt, netPay: net };
    });

    const totalGross = entries.reduce((s, e) => s + e.grossPay, 0);
    const totalTax = entries.reduce((s, e) => s + e.tax, 0);
    const totalSuper = entries.reduce((s, e) => s + e.superAmt, 0);
    const totalNet = entries.reduce((s, e) => s + e.netPay, 0);

    // Generate run number
    const { count } = await supabase
      .from("payroll_runs")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId);

    const runNumber = `PAY-${String((count || 0) + 1).padStart(4, "0")}`;

    // Create payroll run with retry
    const run = await retryWithBackoff(async () => {
      const { data: run, error: runError } = await supabase
        .from("payroll_runs")
        .insert({
          tenant_id: tenantId,
          run_number: runNumber,
          period_start: periodStart,
          period_end: periodEnd,
          status: "draft",
          total_gross: totalGross,
          total_tax: totalTax,
          total_super: totalSuper,
          total_net: totalNet,
          created_by: userId,
        } as any)
        .select("id, run_number")
        .single();
      return run;
    }, { maxRetries: 3 });

    // Create payroll entries
    const entryRows = entries.map(e => ({
      tenant_id: tenantId,
      payroll_run_id: run.id,
      employee_id: e.employeeId,
      total_hours: e.totalHours,
      shifts: e.shifts,
      hourly_rate: hourlyRate,
      gross_pay: e.grossPay,
      tax_amount: e.tax,
      super_amount: e.superAmt,
      net_pay: e.netPay,
      leave_hours: 0,
      overtime_hours: Math.max(0, e.totalHours - (e.shifts * 8)),
    }));

    await insertMutation("payroll_entries", entryRows);

    logAuditAction(tenantId, userId, "created", "payroll_run", run.id, null, {
      source: "attendance_payroll_automation",
      period: `${periodStart} to ${periodEnd}`,
      employees: entries.length,
      total_gross: totalGross,
    });

    triggerWorkflow("payroll_run_created", tenantId, {
      id: run.id,
      run_number: runNumber,
      total_gross: totalGross,
      total_net: totalNet,
      employee_count: entries.length,
    }, userId);

    // Log success
    logAutomation(tenantId, chainName, "success", {
      period_start: periodStart,
      period_end: periodEnd,
    }, {
      run_id: run.id,
      run_number: runNumber,
      employees: entries.length,
      total_gross: totalGross,
    });

    toast.success(`Payroll ${runNumber} created with ${entries.length} employees`, {
      action: { label: "View", onClick: () => (window.location.href = "/payroll") },
    });

    return { run, entries };
  } catch (err) {
    console.error("Attendance→Payroll automation failed:", err);

    // Log failure
    logAutomation(tenantId, chainName, "failed", {
      period_start: periodStart,
      period_end: periodEnd,
    }, undefined, err instanceof Error ? err.message : String(err));

    throw err;
  }
}
