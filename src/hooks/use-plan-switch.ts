// One path for every plan switch in the app (Subscription settings, Apps & modules):
//   trial (no card)            → trial-set-plan, free and instant
//   live Stripe subscription   → billing/change-plan: upgrade now (pro-rata), downgrade next cycle
//   otherwise (expired / none) → Stripe Checkout
//   enterprise                 → contact sales
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { useSubscriptionPlans } from "@/hooks/use-subscription-plans";
import { useTrialStatus } from "@/components/TrialGate";
import { changeStripePlan, startStripeCheckout, type BillingCycle } from "@/lib/stripe";
import type { PlanCode } from "@/lib/plan-schemas";

export interface TenantSubscription {
  id: string;
  plan_code: PlanCode | null;
  billing_cycle: "monthly" | "annual" | null;
  status: string | null;
  trial_ends_at: string | null;
  next_invoice_date: string | null;
  current_period_end: string | null;
  created_at: string;
  seats: number | null;
  seats_synced_at: string | null;
  stripe_subscription_id: string | null;
  pending_plan_code: PlanCode | null;
  pending_plan_effective_at: string | null;
}

const LIVE = new Set(["active", "trialing", "past_due"]);
export const SALES_MAILTO = "mailto:hello@prtcas.com.au?subject=Enterprise%20plan%20enquiry";

export function useTenantSubscription() {
  const { tenantId, roles } = useAuth();
  const isAdmin = roles.includes("platform_admin") || roles.includes("company_admin");
  return useQuery({
    queryKey: ["subscription", tenantId],
    enabled: !!tenantId && isAdmin,
    queryFn: async (): Promise<TenantSubscription | null> => {
      const { data, error } = await dbUntyped
        .from("subscriptions")
        .select("*")
        .eq("tenant_id", tenantId)
        .eq("is_platform_billing", true) // not the tenant's customer contracts (same table)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return (data as TenantSubscription | null) ?? null;
    },
  });
}

export function useBillableWorkers() {
  const { tenantId, roles } = useAuth();
  const isAdmin = roles.includes("platform_admin") || roles.includes("company_admin");
  return useQuery({
    queryKey: ["billable-seats", tenantId],
    enabled: !!tenantId && isAdmin,
    queryFn: async () => {
      const { data, error } = await dbUntyped.rpc("tenant_billable_seats", { _tenant_id: tenantId });
      if (error) throw error;
      return Number(data ?? 0);
    },
  });
}

async function trialSetPlan(code: PlanCode, cycle?: BillingCycle) {
  const { data, error } = await supabase.functions.invoke("trial-set-plan", { body: cycle ? { plan_code: code, billing_cycle: cycle } : { plan_code: code } });
  if (error) {
    let detail = "";
    try { detail = String((await (error as { context?: Response }).context?.clone().json())?.detail ?? ""); } catch { /* no body */ }
    throw new Error(detail || error.message || "Could not switch plan");
  }
  const d = data as { error?: string; detail?: string } | null;
  if (d?.error) throw new Error(String(d.detail || d.error));
}

export type SwitchOutcome =
  | { mode: "sales" } | { mode: "checkout" } | { mode: "trial"; plan: PlanCode }
  | { mode: "upgraded"; plan: PlanCode } | { mode: "scheduled"; plan: PlanCode; effectiveAt?: string }
  | { mode: "unchanged" };

export function usePlanSwitch() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const trial = useTrialStatus();
  const plans = useSubscriptionPlans();
  const sub = useTenantSubscription();
  const workers = useBillableWorkers();

  const inTrial = trial?.state === "trial";
  const hasLiveStripe = !!sub.data?.stripe_subscription_id && LIVE.has(String(sub.data?.status));

  const mutation = useMutation({
    mutationFn: async ({ code, cycle }: { code: PlanCode; cycle?: BillingCycle }): Promise<SwitchOutcome> => {
      if (code === "enterprise") { window.location.href = SALES_MAILTO; return { mode: "sales" }; }
      // A live subscription always changes in place — even with trial days left — never a second checkout.
      if (hasLiveStripe) {
        const r = await changeStripePlan(code, cycle);
        if (r.mode === "upgraded") return { mode: "upgraded", plan: code };
        if (r.mode === "scheduled") return { mode: "scheduled", plan: code, effectiveAt: r.effective_at };
        return { mode: "unchanged" };
      }
      if (inTrial) { await trialSetPlan(code, cycle); return { mode: "trial", plan: code }; }
      const interval = (cycle ?? sub.data?.billing_cycle) === "annual" ? "year" : "month";
      await startStripeCheckout({ kind: "subscription", plan_code: code, interval });
      return { mode: "checkout" };
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["subscription", tenantId] });
      qc.invalidateQueries({ queryKey: ["trial-status", tenantId] });
      if (r.mode === "scheduled") {
        const when = r.effectiveAt ? new Date(r.effectiveAt).toLocaleDateString("en-AU") : "the end of this cycle";
        toast.success(r.plan === sub.data?.plan_code
          ? `Monthly billing starts ${when} — you keep annual billing until then`
          : `Downgrade scheduled for ${when} — you keep your current plan until then`);
      } else if (r.mode === "unchanged") {
        toast.success("Scheduled plan change cancelled");
      } else if (r.mode === "trial" || r.mode === "upgraded") {
        toast.success(r.mode === "trial"
          ? "Plan switched — free during your trial. Reloading your workspace…"
          : "Upgraded — the pro-rata difference has been invoiced. Reloading your workspace…");
        // tenants.plan changes server-side (the webhook, for Stripe) → modules re-allocated; the
        // auth context caches the tenant row, so a reload is the honest way to show the new sidebar.
        setTimeout(() => window.location.reload(), r.mode === "upgraded" ? 2500 : 700);
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return {
    plans: plans.data ?? [],
    plansLoading: plans.isLoading,
    /** A failed read is an error to show — never "no subscription" / "free workspace". */
    plansError: plans.error ?? null,
    subLoading: sub.isLoading,
    subError: sub.error ?? null,
    retry: () => { void plans.refetch(); void sub.refetch(); void workers.refetch(); },
    sub: sub.data ?? null,
    workers: workers.data ?? sub.data?.seats ?? 0,
    trial,
    inTrial,
    expired: trial?.state === "expired",
    hasLiveStripe,
    /** Switch plan and/or billing cycle (cycle defaults to the current one). */
    switchPlan: (code: PlanCode, cycle?: BillingCycle) => mutation.mutate({ code, cycle }),
    switching: mutation.isPending,
  };
}
