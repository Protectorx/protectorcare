import { supabase } from "@/integrations/supabase/client";
import { logAutomation } from "@/lib/automation-logger";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Attendance → Payroll automation (trigger `payroll_generate_requested`).
 *
 * The run is worked out and saved by the server (generate_payroll_run, SEC7 part d) — the same path as
 * Payroll → Generate — so there is one way a run is priced, and worked hours without a resolvable award
 * rate are flagged for review (never paid at an invented rate). The server refuses a period another run
 * covers. The run is created as a DRAFT and still needs approval by someone else.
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

    const { generatePayrollRunOnServer } = await import("@/lib/payroll-server");
    const result = await generatePayrollRunOnServer(periodStart, periodEnd);
    const unpriced = result.needsReview;

    triggerWorkflow("payroll_run_created", tenantId, {
      id: result.runId,
      run_number: result.runNumber,
      employee_count: result.entries,
    }, userId);

    logAutomation(tenantId, chainName, "success", { period_start: periodStart, period_end: periodEnd }, {
      run_id: result.runId,
      run_number: result.runNumber,
      employees: result.entries,
      workers_needing_review: unpriced,
    });

    if (unpriced > 0) {
      toast.warning(`Payroll ${result.runNumber} created (draft) — ${unpriced} worker(s) need review`, {
        description: "Hours or leave that could not be paid are listed on the run; it cannot be approved until they are fixed.",
        action: { label: "View", onClick: () => (window.location.href = "/payroll") },
      });
    } else {
      toast.success(`Payroll ${result.runNumber} created (draft) with ${result.entries} employees`, {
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
