import { supabase } from "@/integrations/supabase/client";
import { logAutomation } from "@/lib/automation-logger";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Attendance → Payroll automation (trigger `payroll_generate_requested`).
 *
 * This used to price every attendance hour at a flat hourly rate ($30/h unless the payload said
 * otherwise), ignoring the SCHADS award, penalties, loadings and the worker's classification. It now
 * delegates to the SCHADS payroll engine — the same path as Payroll → Generate — so there is one way a
 * run is priced, and worked hours without a resolvable award rate are flagged for review (never paid
 * at an invented rate). The run is created as a DRAFT and still needs a manager's approval.
 */
export async function generatePayrollRun(
  tenantId: string,
  userId: string,
  periodStart: string,
  periodEnd: string,
) {
  const chainName = "attendance_to_payroll";
  try {
    // Duplicate prevention: one run per period.
    const { data: existingRuns, error: dupErr } = await supabase
      .from("payroll_runs")
      .select("id, run_number")
      .eq("tenant_id", tenantId)
      .lte("period_start", periodEnd)
      .gte("period_end", periodStart)
      .limit(1);
    if (dupErr) throw new Error(`Could not check for an existing pay run: ${dupErr.message}`);
    if (existingRuns && existingRuns.length > 0) {
      toast.warning(`Payroll run ${existingRuns[0].run_number} already covers this period`);
      return null;
    }

    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    const result = await generateSchadsPayrollRun(tenantId, userId, periodStart, periodEnd);
    const totalGross = result.entries.reduce((s, e) => s + e.grossPay, 0);
    const totalNet = result.entries.reduce((s, e) => s + e.netPay, 0);
    const unpriced = result.entries.filter((e) => e.payNeedsReview.length > 0).length;

    triggerWorkflow("payroll_run_created", tenantId, {
      id: result.runId,
      run_number: result.runNumber,
      total_gross: totalGross,
      total_net: totalNet,
      employee_count: result.entries.length,
    }, userId);

    logAutomation(tenantId, chainName, "success", { period_start: periodStart, period_end: periodEnd }, {
      run_id: result.runId,
      run_number: result.runNumber,
      employees: result.entries.length,
      total_gross: totalGross,
      workers_with_unpriced_hours: unpriced,
      adjustments_error: result.adjustmentsError ?? null,
    });

    if (result.adjustmentsError) {
      toast.error(`Payroll ${result.runNumber} created, but corrections from paid runs were not added: ${result.adjustmentsError}`);
    }
    if (unpriced > 0) {
      toast.warning(`Payroll ${result.runNumber} created (draft) — ${unpriced} worker(s) have hours with no SCHADS rate`, {
        description: "Those hours are not paid until the classification is fixed; the run cannot be approved until then.",
        action: { label: "View", onClick: () => (window.location.href = "/payroll") },
      });
    } else {
      toast.success(`Payroll ${result.runNumber} created (draft) with ${result.entries.length} employees`, {
        action: { label: "View", onClick: () => (window.location.href = "/payroll") },
      });
    }
    return result;
  } catch (err) {
    console.error("Attendance→Payroll automation failed:", err);
    logAutomation(tenantId, chainName, "failed", { period_start: periodStart, period_end: periodEnd },
      undefined, err instanceof Error ? err.message : String(err));
    throw err;
  }
}
