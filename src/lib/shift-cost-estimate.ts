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

    // Auto-detect a second engagement: another non-sleepover shift for this
    // worker on the same day, separated by a >60-min gap (a shorter gap is a
    // meal break), makes the day a broken shift. Tier-1 preview here; the pay
    // run computes the exact day-level tier from actual attendance.
    let isBrokenShift = !!input.isBrokenShift;
    if (!isBrokenShift && input.employeeId) {
      try {
        const { data: others } = await dbUntyped
          .from("client_shifts")
          .select("id, start_time, end_time, is_sleepover, status")
          .eq("tenant_id", input.tenantId)
          .eq("employee_id", input.employeeId)
          .eq("shift_date", input.shiftDate)
          .neq("id", input.shiftId)
          .limit(10);
        const toMin = (t?: string | null) => {
          const m = /^(\d{1,2}):(\d{2})/.exec(t ?? "");
          return m ? Number(m[1]) * 60 + Number(m[2]) : null;
        };
        const s = toMin(input.startTime);
        const e = toMin(input.endTime);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        isBrokenShift = (others ?? []).some((o: any) => {
          if (o.is_sleepover || o.status === "cancelled") return false;
          const os = toMin(o.start_time);
          const oe = toMin(o.end_time);
          if (s == null || e == null || os == null || oe == null) return false;
          const gap = os >= e ? os - e : s >= oe ? s - oe : 0; // overlap → one engagement
          return gap > 60;
        });
      } catch { /* best-effort */ }
    }

    const pay = await calculateShiftSchadsPayForEmployee({
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      workedHours: hours,
      shiftDate: input.shiftDate,
      startTime: input.startTime,
      endTime: input.endTime,
      isSleepover: !!input.isSleepover,
      isBrokenShift,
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
