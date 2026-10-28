import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { dbUntyped } from "@/integrations/supabase/db";
import { orThrow, writeOrThrow } from "@/lib/db-result";

// ATO cents-per-km method, FY25-26: 88 cents/km.
// Historical retained for restating prior periods. Going forward this
// should move to a tenant_settings table with effective_from like
// payg-tax.ts so future ATO rate changes don't need a code release.
const ATO_KM_RATES: Array<{ from: string; rate: number }> = [
  { from: "2025-07-01", rate: 0.88 }, // FY25-26 onwards
  { from: "2024-07-01", rate: 0.88 }, // FY24-25
  { from: "2023-07-01", rate: 0.85 }, // FY23-24
  { from: "2022-07-01", rate: 0.78 }, // FY22-23
];

/** Resolve the ATO cents-per-km rate for a shift date. */
export function getKmRateForDate(shiftDate?: string): number {
  if (!shiftDate) return ATO_KM_RATES[0].rate;
  for (const tier of ATO_KM_RATES) {
    if (shiftDate >= tier.from) return tier.rate;
  }
  return ATO_KM_RATES[ATO_KM_RATES.length - 1].rate;
}

const DEFAULT_RATE_PER_KM = ATO_KM_RATES[0].rate;

/**
 * Record KM reimbursement for a completed shift.
 * Uses mileage_km from the shift record.
 * Idempotent — won't create duplicates for same shift.
 */
export async function recordKmReimbursement(
  tenantId: string,
  userId: string,
  shiftId: string,
  employeeId: string,
  clientId: string,
  distanceKm: number,
  ratePerKm: number = DEFAULT_RATE_PER_KM
) {
  const totalAmount = Math.round(distanceKm * ratePerKm * 100) / 100;
  const idempotencyKey = `km_${shiftId}`;

  // Check for existing record (idempotency)
  const { count } = await dbUntyped
    .from("km_reimbursements")
    .select("id", { count: "exact", head: true })
    .eq("idempotency_key", idempotencyKey);

  if ((count || 0) > 0) return null; // Already processed

  const { data, error } = await dbUntyped
    .from("km_reimbursements")
    .insert({
      tenant_id: tenantId,
      employee_id: employeeId,
      shift_id: shiftId,
      client_id: clientId,
      distance_km: distanceKm,
      rate_per_km: ratePerKm,
      total_amount: totalAmount,
      idempotency_key: idempotencyKey,
    })
    .select("id, total_amount")
    .single();

  if (error) {
    console.error("KM reimbursement failed:", error);
    return null;
  }

  logAuditAction(tenantId, userId, "created", "km_reimbursement", data.id, null, {
    shift_id: shiftId,
    distance_km: distanceKm,
    rate_per_km: ratePerKm,
    total: totalAmount,
  });

  return data;
}

/**
 * Add all unbilled KM reimbursements to a payroll run.
 */
export async function addKmToPayroll(
  tenantId: string,
  payrollRunId: string,
  employeeId: string
): Promise<number> {
  const pending = orThrow(await dbUntyped
    .from("km_reimbursements")
    .select("id, total_amount")
    .eq("tenant_id", tenantId)
    .eq("employee_id", employeeId)
    .eq("added_to_payroll", false), "the pending travel reimbursements");

  if (!pending?.length) return 0;

  const total = pending.reduce((s: number, r: any) => s + (r.total_amount || 0), 0);

  // Mark as added to payroll. If this fails the claims are still pending, so the total must NOT be
  // returned: it would be paid in this run and again in the next.
  writeOrThrow(await dbUntyped
    .from("km_reimbursements")
    .update({ added_to_payroll: true, payroll_run_id: payrollRunId })
    .in("id", pending.map((r: any) => r.id)), "link the travel reimbursements to this pay run");

  return total;
}
