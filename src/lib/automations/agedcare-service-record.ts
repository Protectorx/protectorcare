import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * Aged Care: Shift → Service Record → Invoice
 * Creates an intermediate service record with budget validation.
 * Only creates invoice when service record is approved.
 */
export async function createAgedCareServiceRecord(
  tenantId: string,
  userId: string,
  shift: {
    id: string;
    clientId: string;
    clientName: string;
    employeeId: string;
    workedHours: number;
    hourlyRate: number;
    shiftDate: string;
  }
) {
  // Check for existing service record
  const { data: existing } = await dbUntyped.from("service_records")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("shift_id", shift.id)
    .maybeSingle();

  if (existing) return existing;

  // Get shift details (client_shifts has segment + notes; it has no
  // unit_price/hcp_level — HCP level lives on the care plan below).
  const { data: shiftRecord } = await dbUntyped.from("client_shifts")
    .select("segment, notes")
    .eq("id", shift.id)
    .single();

  if (shiftRecord?.segment && shiftRecord.segment !== "aged_care") return null;

  // HCP level comes from the client's active aged-care care plan.
  const { data: hcpPlan } = await dbUntyped.from("care_plans")
    .select("hcp_level")
    .eq("tenant_id", tenantId)
    .eq("client_id", shift.clientId)
    .eq("segment", "aged_care")
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const hcpLevel = hcpPlan?.hcp_level ?? null;

  // Aged-care rate MUST come from the subsidy rate table (HCP legacy / Support
  // at Home). No fabricated hourly fallback — skip loudly if unpriced.
  let effectiveRate = 0;
  if (hcpLevel) {
    const { data: hcpRate } = await dbUntyped.from("hcp_price_guide")
      .select("government_subsidy_rate, client_contribution")
      .eq("hcp_level", hcpLevel)
      .maybeSingle();
    if (hcpRate) {
      effectiveRate = Number(hcpRate.government_subsidy_rate) + Number(hcpRate.client_contribution || 0);
    }
  }

  if (!(effectiveRate > 0)) {
    console.error(`[agedcare-service-record] No aged-care rate for shift ${shift.id} (hcp_level=${hcpLevel}); service record skipped (needs pricing).`);
    toast.error(`Service record not created for ${shift.clientName}: no aged-care rate configured.`, {
      description: "Support at Home / HCP subsidy rates are not loaded for this care level.",
    });
    return null;
  }

  const total = shift.workedHours * effectiveRate;
  if (total <= 0) return null;

  // Budget validation: get current care plan budget
  const { data: carePlan } = await dbUntyped.from("care_plans")
    .select("id, total_budget, segment")
    .eq("client_id", shift.clientId)
    .eq("segment", "aged_care")
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  let budgetBefore: number | null = null;
  let budgetAfter: number | null = null;

  if (carePlan) {
    // Calculate spent amount from existing service records
    const { data: spentData } = await dbUntyped.from("service_records")
      .select("total")
      .eq("tenant_id", tenantId)
      .eq("client_id", shift.clientId)
      .in("status", ["draft", "pending_validation", "approved", "invoiced"]);

    const spent = (spentData || []).reduce((sum: number, r: any) => sum + Number(r.total), 0);
    budgetBefore = Number(carePlan.total_budget) - spent;
    budgetAfter = budgetBefore - total;

    // Block if budget exceeded
    if (budgetAfter < 0) {
      toast.error(`Budget exceeded for ${shift.clientName}`, {
        description: `Remaining: $${budgetBefore.toFixed(2)}, Shift cost: $${total.toFixed(2)}`,
      });

      // Notify admin of budget warning
      try {
        await insertMutation("notifications", {
          tenant_id: tenantId,
          user_id: userId,
          title: "⚠️ Budget Exceeded",
          message: `Aged Care budget exceeded for ${shift.clientName}. Remaining: $${budgetBefore.toFixed(2)}, Shift: $${total.toFixed(2)}`,
          type: "warning",
          link: "/client-management",
        });
      } catch (e) {
        console.error("Failed to notify budget warning:", e);
      }

      triggerWorkflow("budget_warning", tenantId, {
        client_id: shift.clientId,
        client_name: shift.clientName,
        remaining: budgetBefore,
        shift_total: total,
      }, userId);

      return null;
    }
  }

  // Create service record
  const { data: record, error } = await dbUntyped.from("service_records")
    .insert({
      tenant_id: tenantId,
      client_id: shift.clientId,
      shift_id: shift.id,
      employee_id: shift.employeeId,
      service_date: shift.shiftDate,
      service_type: shiftRecord?.notes?.includes("community") ? "community_access" : "personal_care",
      hours: shift.workedHours,
      rate: effectiveRate,
      total,
      package_level: hcpLevel,
      budget_before: budgetBefore,
      budget_after: budgetAfter,
      status: "draft",
    })
    .select("id")
    .single();

  if (error || !record) {
    console.error("Failed to create service record:", error);
    return null;
  }

  logAuditAction(tenantId, userId, "created", "service_record", record.id, null, {
    shift_id: shift.id,
    total,
    budget_before: budgetBefore,
    budget_after: budgetAfter,
  });

  triggerWorkflow("service_record_created", tenantId, {
    id: record.id,
    client_name: shift.clientName,
    total,
  }, userId);

  toast.success(`Service record created for ${shift.clientName}`, {
    description: `$${total.toFixed(2)} — ${budgetAfter !== null ? `Budget remaining: $${budgetAfter.toFixed(2)}` : "No budget tracked"}`,
    action: { label: "View", onClick: () => window.location.assign("/client-management") },
  });

  return record;
}

/**
 * Approve a service record and trigger invoice creation
 */
export async function approveServiceRecord(
  tenantId: string,
  userId: string,
  recordId: string
) {
  const { data: record } = await dbUntyped.from("service_records")
    .select("*")
    .eq("id", recordId)
    .single();

  if (!record || record.status !== "draft") return;

  await dbUntyped.from("service_records")
    .update({ status: "approved" })
    .eq("id", recordId);

  logAuditAction(tenantId, userId, "approved", "service_record", recordId);

  return record;
}
