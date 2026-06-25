import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { dbUntyped } from "@/integrations/supabase/db";

const DEFAULT_RATE_PER_KM = 0.90;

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
  const { data: pending } = await dbUntyped
    .from("km_reimbursements")
    .select("id, total_amount")
    .eq("tenant_id", tenantId)
    .eq("employee_id", employeeId)
    .eq("added_to_payroll", false);

  if (!pending?.length) return 0;

  const total = pending.reduce((s: number, r: any) => s + (r.total_amount || 0), 0);

  // Mark as added to payroll
  await dbUntyped
    .from("km_reimbursements")
    .update({ added_to_payroll: true, payroll_run_id: payrollRunId })
    .in("id", pending.map((r: any) => r.id));

  return total;
}
