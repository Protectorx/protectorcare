import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { dbUntyped } from "@/integrations/supabase/db";

export interface FundingCheck {
  allowed: boolean;
  remainingAmount: number;
  allocatedAmount: number;
  spentAmount: number;
  committedAmount: number;
  bucketId: string | null;
  warning?: string;
}

/**
 * Check if a client has sufficient funding for a given amount.
 * Returns budget status and whether the action should proceed.
 */
export async function checkFunding(
  clientId: string,
  segment: string,
  categoryCode: string | null,
  amount: number
): Promise<FundingCheck> {
  let query = dbUntyped
    .from("funding_buckets")
    .select("*")
    .eq("client_id", clientId)
    .eq("segment", segment)
    .eq("is_active", true);

  if (categoryCode) {
    query = query.eq("category_code", categoryCode);
  }

  const { data: buckets } = await query;

  if (!buckets?.length) {
    return {
      allowed: true, // No funding tracking = allow (but warn)
      remainingAmount: 0,
      allocatedAmount: 0,
      spentAmount: 0,
      committedAmount: 0,
      bucketId: null,
      warning: "No funding bucket configured for this client/category",
    };
  }

  // Use first matching bucket
  const bucket = buckets[0];
  const remaining = bucket.allocated_amount - bucket.spent_amount - bucket.committed_amount;
  const allowed = remaining >= amount;

  return {
    allowed,
    remainingAmount: remaining,
    allocatedAmount: bucket.allocated_amount,
    spentAmount: bucket.spent_amount,
    committedAmount: bucket.committed_amount,
    bucketId: bucket.id,
    warning: !allowed ? `Insufficient funding: $${remaining.toFixed(2)} remaining, $${amount.toFixed(2)} required` : undefined,
  };
}

/**
 * Commit an amount against a funding bucket (pre-billing hold).
 */
export async function commitFunding(
  bucketId: string,
  amount: number,
  tenantId: string,
  userId: string,
  entityType: string = "shift",
  entityId?: string
): Promise<boolean> {
  const { data: bucket } = await dbUntyped
    .from("funding_buckets")
    .select("committed_amount")
    .eq("id", bucketId)
    .single();

  if (!bucket) return false;

  await dbUntyped
    .from("funding_buckets")
    .update({
      committed_amount: (bucket.committed_amount || 0) + amount,
      updated_at: new Date().toISOString(),
    })
    .eq("id", bucketId);

  logAuditAction(tenantId, userId, "funding_committed", "funding_buckets", bucketId, null, {
    amount,
    entity_type: entityType,
    entity_id: entityId,
  });

  return true;
}

/**
 * Spend an amount (move from committed to spent). Called when invoice is finalized.
 */
export async function spendFunding(
  bucketId: string,
  amount: number,
  tenantId: string,
  userId: string
): Promise<boolean> {
  const { data: bucket } = await dbUntyped
    .from("funding_buckets")
    .select("spent_amount, committed_amount")
    .eq("id", bucketId)
    .single();

  if (!bucket) return false;

  await dbUntyped
    .from("funding_buckets")
    .update({
      spent_amount: (bucket.spent_amount || 0) + amount,
      committed_amount: Math.max(0, (bucket.committed_amount || 0) - amount),
      updated_at: new Date().toISOString(),
    })
    .eq("id", bucketId);

  logAuditAction(tenantId, userId, "funding_spent", "funding_buckets", bucketId, null, { amount });

  return true;
}

/**
 * Initialize funding buckets from a care plan.
 * Creates NDIS categories or HCP package levels.
 */
export async function initializeFundingFromCarePlan(
  tenantId: string,
  userId: string,
  carePlanId: string,
  clientId: string,
  segment: string,
  totalBudget: number
) {
  const categories = segment === "ndis"
    ? [
        { name: "Core Supports", code: "core", pct: 0.5 },
        { name: "Capacity Building", code: "capacity", pct: 0.3 },
        { name: "Capital Supports", code: "capital", pct: 0.15 },
        { name: "Coordination of Supports", code: "coordination", pct: 0.05 },
      ]
    : [
        { name: "Care Services", code: "care", pct: 0.6 },
        { name: "Package Management", code: "management", pct: 0.15 },
        { name: "Care Coordination", code: "coordination", pct: 0.15 },
        { name: "Consumables", code: "consumables", pct: 0.1 },
      ];

  for (const cat of categories) {
    await dbUntyped.from("funding_buckets").insert({
      tenant_id: tenantId,
      client_id: clientId,
      care_plan_id: carePlanId,
      segment,
      category_name: cat.name,
      category_code: cat.code,
      allocated_amount: Math.round(totalBudget * cat.pct * 100) / 100,
    });
  }

  logAuditAction(tenantId, userId, "funding_initialized", "care_plans", carePlanId, null, {
    segment,
    total_budget: totalBudget,
    categories: categories.length,
  });
}
