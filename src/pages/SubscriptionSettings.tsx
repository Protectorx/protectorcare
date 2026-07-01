import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Helmet } from "react-helmet-async";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { AlertCircle, Check } from "lucide-react";
import { toast } from "sonner";
import { useSubscriptionPlans } from "@/hooks/use-subscription-plans";
import { formatAud, type PlanCode } from "@/lib/plan-schemas";
import { dbUntyped } from "@/integrations/supabase/db";

// Billing tiers (subscriptions.plan_code) map onto the three module tiers that
// tenants.plan / module-tiers.ts understand. multi_segment shares Professional's
// module set — its extra value is more care segments (capabilities), not modules.
const PLAN_CODE_TO_TENANT_PLAN: Record<PlanCode, "free" | "professional" | "enterprise"> = {
  starter: "free",
  professional: "professional",
  multi_segment: "professional",
  enterprise: "enterprise",
};

// Billing during beta: plan changes here are recorded in the database but no
// payment is processed automatically. We invoice beta customers monthly via
// email. Stripe automation, trial-expiry enforcement, and per-active-client
// overage billing are tracked on the v2 roadmap. See
// /settings/integrations for the canonical status surface.

export default function SubscriptionSettings() {
  const { tenantId, roles } = useAuth();
  const qc = useQueryClient();
  const isAdmin = roles.includes("platform_admin") || roles.includes("company_admin");
  const { data: plans = [] } = useSubscriptionPlans();
  const [cancelOpen, setCancelOpen] = useState(false);

  const { data: sub } = useQuery({
    queryKey: ["subscription", tenantId],
    queryFn: async () => {
      const { data } = await dbUntyped
        .from("subscriptions")
        .select("id, plan_code, billing_cycle, status, trial_ends_at, current_period_ends_at, created_at")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return data;
    },
    enabled: !!tenantId && isAdmin,
  });

  const currentPlan = useMemo(
    () => plans.find((p) => p.code === (sub?.plan_code as PlanCode)),
    [plans, sub?.plan_code],
  );

  const trialDaysLeft = useMemo(() => {
    if (!sub?.trial_ends_at) return null;
    const ms = new Date(sub.trial_ends_at).getTime() - Date.now();
    return Math.ceil(ms / (1000 * 60 * 60 * 24));
  }, [sub?.trial_ends_at]);

  const changePlan = useMutation({
    mutationFn: async (code: PlanCode) => {
      if (!sub?.id) throw new Error("No subscription record found");
      if (!tenantId) throw new Error("No tenant in context");
      // 1. Record the billing tier on the subscription.
      const { error: subErr } = await dbUntyped
        .from("subscriptions")
        .update({ plan_code: code, updated_at: new Date().toISOString() })
        .eq("id", sub.id);
      if (subErr) throw subErr;
      // 2. Apply it to the tenant. tenants.plan is what module gating reads, and
      //    the DB trigger on plan-change re-allocates tenant_modules + max_modules
      //    for the new tier. Without this, an "upgrade" never unlocked any modules.
      const { error: tenantErr } = await dbUntyped
        .from("tenants")
        .update({ plan: PLAN_CODE_TO_TENANT_PLAN[code] ?? "free", updated_at: new Date().toISOString() })
        .eq("id", tenantId);
      if (tenantErr) throw tenantErr;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["subscription"] });
      qc.invalidateQueries({ queryKey: ["tenant"] });
      qc.invalidateQueries({ queryKey: ["tenant_modules"] });
      toast.success("Plan updated");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancel = useMutation({
    mutationFn: async () => {
      if (!sub?.id) throw new Error("No subscription record found");
      const { error } = await dbUntyped
        .from("subscriptions")
        .update({ status: "cancelled", updated_at: new Date().toISOString() })
        .eq("id", sub.id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["subscription"] });
      toast.success("Subscription cancelled");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!isAdmin) {
    return (
      <div className="p-6 max-w-3xl mx-auto">
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Admin only</AlertTitle>
          <AlertDescription>You need to be a company admin to manage the subscription.</AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      <Helmet><title>Subscription — ProtectorCare</title></Helmet>
      <header>
        <h1 className="text-2xl font-bold">Subscription</h1>
        <p className="text-sm text-muted-foreground mt-1">Manage your plan and billing cycle.</p>
      </header>

      <Alert>
        <AlertCircle className="h-4 w-4" />
        <AlertTitle>Billing during beta</AlertTitle>
        <AlertDescription>
          Plan changes here are recorded but no payment is processed automatically.
          We invoice beta customers monthly by email — reply to your invoice to update
          or cancel. Stripe automation is on the v2 roadmap.{" "}
          <a href="/settings/integrations" className="underline font-medium">
            See integration status
          </a>
          .
        </AlertDescription>
      </Alert>

      {trialDaysLeft != null && trialDaysLeft <= 7 && trialDaysLeft >= 0 && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Your trial ends in {trialDaysLeft} day{trialDaysLeft === 1 ? "" : "s"}</AlertTitle>
          <AlertDescription>Pick a plan to continue using ProtectorCare without interruption.</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Current plan</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {!sub ? (
            <p className="text-sm text-muted-foreground">No subscription on file.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-2xl font-semibold">{currentPlan?.display_name ?? sub.plan_code ?? "—"}</span>
                <Badge variant={sub.status === "trialing" ? "secondary" : "default"}>{sub.status}</Badge>
                <Badge variant="outline">{sub.billing_cycle}</Badge>
              </div>
              <dl className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <dt className="text-muted-foreground">Monthly price</dt>
                  <dd className="font-medium">{formatAud(currentPlan?.monthly_price_cents ?? null)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Trial ends</dt>
                  <dd className="font-medium">
                    {sub.trial_ends_at ? new Date(sub.trial_ends_at).toLocaleDateString("en-AU") : "—"}
                  </dd>
                </div>
              </dl>
              <Dialog>
                <DialogTrigger asChild>
                  <Button>Change plan</Button>
                </DialogTrigger>
                <DialogContent className="max-w-3xl">
                  <DialogHeader>
                    <DialogTitle>Choose a plan</DialogTitle>
                  </DialogHeader>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {plans.filter((p) => p.is_public).map((p) => (
                      <Card key={p.code} className={p.code === sub.plan_code ? "border-primary" : ""}>
                        <CardContent className="p-4 space-y-3">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold">{p.display_name}</span>
                            <span className="text-lg font-bold">{formatAud(p.monthly_price_cents)}<span className="text-xs text-muted-foreground font-normal">/mo</span></span>
                          </div>
                          <ul className="text-xs text-muted-foreground space-y-1">
                            {p.features.slice(0, 4).map((f, i) => (
                              <li key={i} className="flex items-start gap-1.5"><Check className="h-3 w-3 text-primary mt-0.5 shrink-0" />{f}</li>
                            ))}
                          </ul>
                          <Button
                            size="sm"
                            className="w-full"
                            disabled={p.code === sub.plan_code || changePlan.isPending}
                            onClick={() => changePlan.mutate(p.code)}
                          >
                            {p.code === sub.plan_code ? "Current plan" : "Switch to this plan"}
                          </Button>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </DialogContent>
              </Dialog>

              <button
                type="button"
                onClick={() => setCancelOpen(true)}
                className="text-xs text-muted-foreground underline underline-offset-2 hover:text-destructive"
                disabled={sub.status === "cancelled" || cancel.isPending}
              >
                Cancel subscription
              </button>

              <AlertDialog open={cancelOpen} onOpenChange={setCancelOpen}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Cancel subscription?</AlertDialogTitle>
                    <AlertDialogDescription>You'll keep access until the end of your current period.</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep subscription</AlertDialogCancel>
                    <AlertDialogAction onClick={() => cancel.mutate()}>Cancel subscription</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
