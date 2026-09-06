// Roster-time cost/margin snapshot — differentiator 1 of the handoff:
// "the SCHADS margin computed at rostering survives unchanged to the payslip
// and the claim." This module computes the estimate through the SAME entry
// points payroll and completion use (calculateShiftSchadsPayForEmployee for
// wage, the catalogue unit for revenue) and persists it to
// shift_cost_estimates. Completion later writes actuals to shift_pay;
// estimate-vs-actual drift is then a queryable fact.
//
// Best-effort by contract: an estimate failure must never block rostering.
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { calculateShiftSchadsPayForEmployee } from "@/lib/schads-engine";
import { shiftSpanHours } from "@/lib/profitability";

export interface ShiftCostEstimateInput {
  tenantId: string;
  shiftId: string;
  employeeId: string | null;
  shiftDate: string;
  startTime: string;
  endTime: string;
  unitPrice: number | null;
  supportItemNumber?: string | null;
  isSleepover?: boolean;
  isBrokenShift?: boolean;
  userId?: string | null;
}

/** Resolve the catalogue unit for an item ('H' when unknown — hourly billing). */
async function billingUnitFor(item: string | null | undefined, onDate: string): Promise<string> {
  if (!item) return "H";
  try {
    const { data } = await dbRpc("ndis_item_unit", { _item: item, _on: onDate });
    if (data) return String(data);
  } catch { /* fall through */ }
  return "H";
}

export async function estimateAndStoreShiftCost(input: ShiftCostEstimateInput): Promise<void> {
  try {
    const hours = shiftSpanHours(input.startTime, input.endTime);
    if (hours <= 0) return;

    const pay = await calculateShiftSchadsPayForEmployee({
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      workedHours: hours,
      shiftDate: input.shiftDate,
      startTime: input.startTime,
      endTime: input.endTime,
      isSleepover: !!input.isSleepover,
      isBrokenShift: !!input.isBrokenShift,
      // A sleepover estimate prices the logged active periods (none at roster
      // time → the allowance alone, the honest baseline).
      shiftId: input.shiftId,
    });

    const unit = await billingUnitFor(input.supportItemNumber, input.shiftDate);
    const hourly = unit === "H" || unit === "Hour";
    const unitPrice = Math.max(Number(input.unitPrice ?? 0), 0);
    const revenue = Math.round((hourly ? hours * unitPrice : unitPrice) * 100) / 100;
    const wage = pay ? pay.totalPay : null;

    await dbUntyped.from("shift_cost_estimates").upsert({
      shift_id: input.shiftId,
      tenant_id: input.tenantId,
      employee_id: input.employeeId,
      day_type: pay?.dayType ?? null,
      schads_level: pay?.schadsLevel ?? null,
      pay_point: pay?.profile.payPoint ?? null,
      stream: pay?.profile.stream ?? null,
      employment_type: pay?.profile.employmentType ?? null,
      is_casual: pay?.profile.isCasual ?? null,
      rate_verified: pay != null,
      billing_unit: unit,
      est_hours: hours,
      est_paid_hours: pay?.paidHours ?? hours,
      est_wage: wage,
      est_revenue: revenue,
      est_margin: wage != null ? Math.round((revenue - wage) * 100) / 100 : null,
      breakdown: pay?.breakdown ?? null,
      computed_at: new Date().toISOString(),
      computed_by: input.userId ?? null,
    }, { onConflict: "shift_id" });
  } catch (e) {
    console.warn("shift-cost-estimate: skipped —", e);
  }
}
