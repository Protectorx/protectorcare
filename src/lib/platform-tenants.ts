// Admin > Tenants for a platform admin (Q06): every organisation comes from platform_list_tenants, and a plan is set
// with platform_set_tenant_plan (20261225094900). The server re-checks platform_admin, refuses an organisation whose
// plan follows a Stripe subscription or one being deleted, and records each change in that organisation's audit log.
import { dbUntyped } from "@/integrations/supabase/db";
import type { PlanTier } from "@/lib/module-tiers";
import { fetchAllRows, LIST_MAX_ROWS } from "@/lib/paged-query";

/** One organisation as platform_list_tenants returns it. */
export interface PlatformTenantRow {
  id: string;
  name: string;
  slug: string;
  plan: PlanTier;
  is_active: boolean;
  is_platform: boolean;
  org_status: string;
  created_at: string;
  trial_ends_at: string | null;
  /** The plan follows a Stripe subscription (any status): billing sync would undo a change made here. */
  stripe_billed: boolean;
}

/** ok and changed only when the server confirms the plan; message says why not. */
/** Every organisation, read past the data API's row cap (newest first; the server orders by created date, then id). */
export async function listPlatformTenants(): Promise<PlatformTenantRow[]> {
  const { rows } = await fetchAllRows<PlatformTenantRow>(
    (from, to) => dbUntyped.rpc("platform_list_tenants").range(from, to),
    { max: LIST_MAX_ROWS, overMax: "truncate" },
  );
  return rows;
}

export interface SetPlanResult { ok: boolean; changed: boolean; message: string }

/** The server's refusals, in words. */
export function planErrorMessage(name: string, err: { message?: string } | null | undefined): string {
  switch (err?.message) {
    case "not_authorised": return "Only a platform admin can set an organisation's plan.";
    case "billed_through_stripe":
      return `${name} has a Stripe subscription on record, and its plan follows it: change the subscription in Stripe, then Resync from Stripe in Tenant billing.`;
    case "pending_deletion": return `${name} is being deleted: its plan is not changed.`;
    case "not_found": return "That organisation no longer exists.";
    case "invalid_plan": return "That is not a plan.";
    default: return err?.message || "Failed to set plan";
  }
}

/** Set an organisation's plan; ok only when the server confirms it. */
export async function setOrganisationPlan(org: { id: string; name: string }, plan: PlanTier): Promise<SetPlanResult> {
  try {
    const { data, error } = await dbUntyped.rpc("platform_set_tenant_plan", { _tenant_id: org.id, _plan: plan });
    if (error) return { ok: false, changed: false, message: planErrorMessage(org.name, error) };
    const res = (data ?? {}) as { changed?: boolean; plan?: string };
    if (res.plan !== plan) return { ok: false, changed: false, message: "The plan change was not confirmed. Reload and check." };
    return { ok: true, changed: res.changed === true, message: "" };
  } catch (err) {
    return { ok: false, changed: false, message: planErrorMessage(org.name, err as { message?: string }) };
  }
}

/**
 * What a plan change does beyond modules, for the confirmation. Enterprise has no trial end and no Stripe billing.
 * The trial's dates are not changed by a plan change: on any other plan, an organisation whose trial has ended stays
 * behind the trial paywall (and the trial check can move it to Free). One still in a trial carries on with the new
 * plan, since its trial billing row moves with it (Q47); once it subscribes, the plan follows Stripe.
 */
export function planChangeWarnings(
  org: Pick<PlatformTenantRow, "plan" | "is_platform" | "trial_ends_at">,
  plan: PlanTier,
  now: Date = new Date(),
): string[] {
  const out: string[] = [];
  if (plan === "enterprise" && org.plan !== "enterprise") {
    out.push("Enterprise has no trial end and is not billed through Stripe: they keep it until an operator changes it.");
  }
  if (plan !== "enterprise" && !org.is_platform && org.trial_ends_at) {
    const at = new Date(org.trial_ends_at);
    const day = at.toLocaleDateString("en-AU");
    if (at.getTime() < now.getTime()) {
      out.push(`Their trial ended on ${day} and this does not reopen it: until they subscribe they stay behind the trial paywall, and the next trial check can move them to Free.`);
    } else {
      out.push(`They are in a trial until ${day}: the trial carries on with this plan, and once they subscribe the plan follows Stripe.`);
    }
  }
  return out;
}
