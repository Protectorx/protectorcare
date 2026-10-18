// Care-plan form → care_plans columns. Pure (no React / Supabase) so the mapping is unit-tested.
//
// Why it matters for billing (E2E #14): a live plan's billing classification is recorded from
// care_plans.segment + plan_type (the programme) and, for NDIS, care_plans.management_type
// (20261019100000_engagement_classification_on_plan_activation). The manual plan form used to write
// plan_type only, so an aged-care plan kept the column default segment 'ndis' (conflicting
// programmes → its shifts could not be invoiced), and nothing could set the management type.

export const UNSET_MANAGEMENT = "unset";

export type PlanManagementType = "ndia_managed" | "plan_managed" | "self_managed";

export const PLAN_MANAGEMENT_OPTIONS: ReadonlyArray<{ value: PlanManagementType; label: string }> = [
  { value: "ndia_managed", label: "NDIA-managed (agency)" },
  { value: "plan_managed", label: "Plan-managed" },
  { value: "self_managed", label: "Self-managed" },
];

const MANAGEMENT_VALUES = new Set<string>(PLAN_MANAGEMENT_OPTIONS.map((o) => o.value));

/** The programme + management columns a care-plan save writes. Never invents a management type. */
export function carePlanWriteFields(planType: string, managementType: string | null | undefined): {
  plan_type: string;
  segment?: "ndis" | "aged_care";
  management_type: PlanManagementType | null;
} {
  const out: { plan_type: string; segment?: "ndis" | "aged_care"; management_type: PlanManagementType | null } = {
    plan_type: planType,
    management_type: null,
  };
  // Only the two claimable programmes are segments; any other plan type (e.g. private) leaves the
  // segment as it is.
  if (planType === "ndis" || planType === "aged_care") out.segment = planType;
  if (planType === "ndis" && managementType && MANAGEMENT_VALUES.has(managementType)) {
    out.management_type = managementType as PlanManagementType;
  }
  return out;
}

/**
 * The NDIS plan management type a document states in so many words ("plan managed", "self-managed",
 * "NDIA / agency managed"), else UNSET_MANAGEMENT. Stricter than a guess from a plan manager's name
 * being present: the form pre-fills only what the plan says, and the person confirms it.
 */
export function statedManagementType(...texts: Array<string | null | undefined>): string {
  const hay = texts.filter(Boolean).join(" ").toLowerCase();
  const found = new Set<PlanManagementType>();
  if (/\bself[- ]?managed\b/.test(hay)) found.add("self_managed");
  if (/\b(ndia|agency)[- ]?managed\b/.test(hay)) found.add("ndia_managed");
  if (/\bplan[- ]?managed\b/.test(hay)) found.add("plan_managed");
  // A plan that mentions more than one (a "mixed" plan) is left for the person to choose.
  return found.size === 1 ? [...found][0] : UNSET_MANAGEMENT;
}
