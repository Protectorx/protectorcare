// Stage E — budget consumption. Wires the orphaned funding-engine into the pipeline:
// initialise per-category buckets from an extracted plan, gate AI allocation on available
// funds (commit at roster), and debit at invoice. NDIS budgets are category-scoped
// (Core / Capacity Building / Capital / Coordination), so a shift's support item must
// resolve to a category; unresolved → flag for support-coordinator review, never guess.
import { dbUntyped } from "@/integrations/supabase/db";
import { checkFunding, commitFunding, type FundingCheck } from "@/lib/funding-engine";
import { logAuditAction } from "@/lib/audit-log";

export type BucketCode = "core" | "capacity" | "capital" | "coordination";

// NDIS support-item numbers begin with a 2-digit support-category number.
const NDIS_PREFIX_TO_CODE: Record<string, BucketCode> = {
  "01": "core", "03": "core", "04": "core",          // daily life, consumables, social & community
  "05": "capital", "06": "capital",                  // assistive tech, home mods / SDA
  "07": "coordination",                              // support coordination
  "08": "capacity", "09": "capacity", "10": "capacity", "11": "capacity",
  "12": "capacity", "13": "capacity", "14": "capacity", "15": "capacity",
  "16": "capacity", "17": "capacity", "18": "capacity",
};

const CATEGORY_NAMES: Record<BucketCode, string> = {
  core: "Core Supports",
  capacity: "Capacity Building",
  capital: "Capital Supports",
  coordination: "Coordination of Supports",
};

/** Map a support's category text and/or NDIS item number to a budget bucket code.
 *  Returns null when it can't be resolved — callers must flag for review, not guess. */
export function normalizeCategory(raw: string | null | undefined, itemNumber: string | null | undefined): BucketCode | null {
  const m = (itemNumber || "").trim().match(/^(\d{2})/);
  if (m && NDIS_PREFIX_TO_CODE[m[1]]) return NDIS_PREFIX_TO_CODE[m[1]];
  const t = (raw || "").toLowerCase();
  if (!t) return null;
  if (/coordinat/.test(t)) return "coordination";
  if (/capital|assistive|equipment|home mod|sda|accommodation|vehicle/.test(t)) return "capital";
  if (/capacity|improved|build|skill|therap|employ|psycholog/.test(t)) return "capacity";
  if (/core|daily|consumable|community|social|transport|personal care|household/.test(t)) return "core";
  return null;
}

interface SupportRow {
  support_category?: string | null;
  category?: string | null;
  item_code?: string | null;
  support_item_number?: string | null;
  allocated_amount?: number | null;
}

/**
 * Create per-category funding buckets from the extracted supports (idempotent per plan).
 * NDIS: sizes each bucket from the summed extracted amounts by category. Non-NDIS (or no
 * supports): a single bucket for the plan total. Returns counts for reporting.
 */
export async function initFundingBucketsFromSupports(
  tenantId: string,
  userId: string,
  carePlanId: string,
  clientId: string,
  segment: string,
  supports: SupportRow[],
  totalBudget: number,
): Promise<{ created: number; unresolvedAmount: number }> {
  const { data: existing, error: existingError } = await dbUntyped
    .from("funding_buckets").select("id").eq("care_plan_id", carePlanId).limit(1);
  if (existingError) throw new Error(`Couldn't check the plan's funding buckets: ${existingError.message}`);
  if (existing?.length) return { created: 0, unresolvedAmount: 0 };

  if (segment === "ndis" && supports.length) {
    const sums: Record<BucketCode, number> = { core: 0, capacity: 0, capital: 0, coordination: 0 };
    let unresolvedAmount = 0;
    for (const s of supports) {
      const code = normalizeCategory(s.support_category ?? s.category, s.item_code ?? s.support_item_number);
      const amt = Number(s.allocated_amount) || 0;
      if (code) sums[code] += amt; else unresolvedAmount += amt;
    }
    const rows = (Object.keys(sums) as BucketCode[])
      .filter((c) => sums[c] > 0)
      .map((c) => ({
        tenant_id: tenantId, client_id: clientId, care_plan_id: carePlanId, segment,
        category_name: CATEGORY_NAMES[c], category_code: c,
        allocated_amount: Math.round(sums[c] * 100) / 100,
      }));
    if (rows.length) {
      // Funding buckets are staff-write-only (managers / company admins). A refused insert used to be
      // ignored, leaving the plan with no budget gate and nobody told.
      const { error } = await dbUntyped.from("funding_buckets").insert(rows);
      if (error) throw new Error(`Funding buckets were not created: ${error.message}`);
    }
    logAuditAction(tenantId, userId, "funding_initialized", "care_plans", carePlanId, null, {
      segment, buckets: rows.length, unresolved_amount: unresolvedAmount,
    });
    return { created: rows.length, unresolvedAmount };
  }

  if (totalBudget > 0) {
    const { error } = await dbUntyped.from("funding_buckets").insert({
      tenant_id: tenantId, client_id: clientId, care_plan_id: carePlanId, segment,
      category_name: "Care Services", category_code: "care", allocated_amount: totalBudget,
    });
    if (error) throw new Error(`Funding buckets were not created: ${error.message}`);
    logAuditAction(tenantId, userId, "funding_initialized", "care_plans", carePlanId, null, { segment, buckets: 1 });
    return { created: 1, unresolvedAmount: 0 };
  }
  return { created: 0, unresolvedAmount: 0 };
}

/** Hours between two "HH:MM" times (0 if unparseable). */
export function hoursBetween(start?: string | null, end?: string | null): number {
  if (!start || !end) return 0;
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  if ([sh, sm, eh, em].some((n) => Number.isNaN(n))) return 0;
  return Math.max(0, (eh * 60 + em - sh * 60 - sm) / 60);
}

export interface FundingGateResult {
  allowed: boolean;
  bucketId: string | null;
  cost: number;
  reason?: "insufficient_funding" | "unresolved_category";
  check?: FundingCheck;
}

/**
 * Gate a shift against its category budget (commit-at-roster). Blocks (allowed=false) when
 * a matching bucket exists but lacks funds, or — for NDIS — when the category can't be
 * resolved. Returns allowed=true (no reservation) when the shift is unpriced, or when the
 * client has no funding buckets configured (legacy clients are never blocked).
 */
export async function gateShiftFunding(shift: {
  clientId: string;
  segment: string;
  itemNumber?: string | null;
  supportCategory?: string | null;
  unitPrice?: number | null;
  hours: number;
}): Promise<FundingGateResult> {
  const cost = Math.round(shift.hours * (Number(shift.unitPrice) || 0) * 100) / 100;
  if (cost <= 0) return { allowed: true, bucketId: null, cost: 0 };

  const code = normalizeCategory(shift.supportCategory, shift.itemNumber);
  if (shift.segment === "ndis" && !code) {
    return { allowed: false, bucketId: null, cost, reason: "unresolved_category" };
  }

  const check = await checkFunding(shift.clientId, shift.segment, code, cost);
  return {
    allowed: check.allowed,
    bucketId: check.bucketId,
    cost,
    reason: check.allowed ? undefined : "insufficient_funding",
    check,
  };
}

/** Commit a reserved amount against the resolved bucket (call after a successful roster). */
/** True when the hold is recorded (or there is nothing to hold); false when the ledger write failed. */
export async function commitShiftFunding(
  bucketId: string, cost: number, tenantId: string, userId: string, shiftId: string,
): Promise<boolean> {
  if (!bucketId || cost <= 0) return true;
  return commitFunding(bucketId, cost, tenantId, userId, "shift", shiftId);
}
