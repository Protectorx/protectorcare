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

  // Oldest first, as the server debits (bill_completed_shift).
  const { data: buckets } = await query.order("created_at");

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

  // Use the first matching bucket — except for an uncategorised aged-care check, where the
  // service-delivery bucket (sah_service) must win over care/package management: "first active
  // bucket" could otherwise reserve a support worker's shift against sah_care_management.
  const bucket = (!categoryCode && segment === "aged_care"
    ? buckets.find((b: { category_code?: string | null }) => b.category_code === "sah_service")
    : undefined) ?? buckets[0];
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
 * Commit an amount against a funding bucket (roster-time hold). Writes a `commit` entry to
 * budget_ledger — the single source of truth — and the recompute trigger derives the bucket's
 * committed_amount from it (a direct write would just be clobbered by that trigger). Idempotency-keyed
 * on the entity, so re-committing the same shift is a safe no-op.
 */
export async function commitFunding(
  bucketId: string,
  amount: number,
  tenantId: string,
  userId: string,
  entityType: string = "shift",
  entityId?: string
): Promise<boolean> {
  if (!bucketId || amount <= 0) return false;
  const { data: bucket } = await dbUntyped.from("funding_buckets").select("client_id").eq("id", bucketId).single();
  if (!bucket) return false;

  const idem = entityId ? `commit:${entityType}:${entityId}` : null;
  const { error } = await dbUntyped.from("budget_ledger").insert({
    tenant_id: tenantId, client_id: (bucket as { client_id: string }).client_id, funding_bucket_id: bucketId,
    entry_type: "commit", amount,
    source_type: entityType, source_id: entityId ?? null,
    shift_id: entityType === "shift" ? (entityId ?? null) : null,
    idempotency_key: idem, description: `Roster commit (${entityType})`, created_by: userId || null,
  });
  // 23505 = idempotency conflict → already committed, treat as success.
  if (error && (error as { code?: string }).code !== "23505") {
    console.warn("commitFunding ledger insert failed:", (error as { message?: string }).message);
    return false;
  }
  logAuditAction(tenantId, userId, "funding_committed", "funding_buckets", bucketId, null, { amount, entity_type: entityType, entity_id: entityId });
  return true;
}

/**
 * Spend an amount against a bucket (debit at invoice). Writes a `debit` entry to budget_ledger; the
 * recompute trigger moves it into spent_amount and RELEASES the matching roster commit (so a
 * committed→invoiced shift is counted once). Idempotency-keyed on the source (invoice/shift/claim), so
 * the SAME invoice can never debit twice — the structural fix for double-debit across billing paths.
 */
export async function spendFunding(
  bucketId: string,
  amount: number,
  tenantId: string,
  userId: string,
  source?: { type: "invoice" | "shift" | "claim"; id: string },
): Promise<boolean> {
  if (!bucketId || amount <= 0) return false;
  const { data: bucket } = await dbUntyped.from("funding_buckets").select("client_id").eq("id", bucketId).single();
  if (!bucket) return false;

  const idem = source?.id ? `debit:${source.type}:${source.id}` : null;
  const { error } = await dbUntyped.from("budget_ledger").insert({
    tenant_id: tenantId, client_id: (bucket as { client_id: string }).client_id, funding_bucket_id: bucketId,
    entry_type: "debit", amount,
    source_type: source?.type ?? "invoice", source_id: source?.id ?? null,
    invoice_id: source?.type === "invoice" ? (source?.id ?? null) : null,
    shift_id: source?.type === "shift" ? (source?.id ?? null) : null,
    idempotency_key: idem, description: `Invoice debit (${source?.type ?? "invoice"})`, created_by: userId || null,
  });
  if (error && (error as { code?: string }).code !== "23505") {
    console.warn("spendFunding ledger insert failed:", (error as { message?: string }).message);
    return false;
  }
  logAuditAction(tenantId, userId, "funding_spent", "funding_buckets", bucketId, null, { amount, source });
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

  // One insert for all categories, and the result is checked: funding buckets are staff-write-only,
  // and a refused insert used to be ignored (the plan then had no budget gate and nobody was told).
  const { error } = await dbUntyped.from("funding_buckets").insert(categories.map((cat) => ({
    tenant_id: tenantId,
    client_id: clientId,
    care_plan_id: carePlanId,
    segment,
    category_name: cat.name,
    category_code: cat.code,
    allocated_amount: Math.round(totalBudget * cat.pct * 100) / 100,
  })));
  if (error) throw new Error(`Funding buckets were not created: ${error.message}`);

  logAuditAction(tenantId, userId, "funding_initialized", "care_plans", carePlanId, null, {
    segment,
    total_budget: totalBudget,
    categories: categories.length,
  });
}
