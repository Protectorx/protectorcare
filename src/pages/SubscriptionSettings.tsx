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
import { AlertCircle, Check, Lock } from "lucide-react";
import { toast } from "sonner";
import { useSubscriptionPlans } from "@/hooks/use-subscription-plans";
import { formatAud, billableQuantity, estimateBillCents, type PlanCode } from "@/lib/plan-schemas";
import { dbUntyped } from "@/integrations/supabase/db";
import { startStripeCheckout } from "@/lib/stripe";
import { useTrialStatus } from "@/components/TrialGate";

// Billing tiers (subscriptions.plan_code) map onto the module tiers via the server-side
// plan_code → tenants.plan mapping in payments-webhook (paid) and trial-set-plan (trial).
//
// 30-day trial (2026-09-23): while tenant_trial_status() says 'trial', plan switches are free and
// instant (trial-set-plan, no card). Once it says 'expired', every path leads to Stripe checkout.
// Checkout honours the remaining trial days, so adding a card early never charges early.

export default function SubscriptionSettings() {
  const { tenantId, roles } = useAuth();
  const qc = useQueryClient();
  const isAdmin = roles.includes("platform_admin") || roles.includes("company_admin");
  const { data: plans = [] } = useSubscriptionPlans();
  const [cancelOpen, setCancelOpen] = useState(false);
  const trial = useTrialStatus();

  const { data: sub } = useQuery({
    queryKey: ["subscription", tenantId],
    queryFn: async () => {
      const { data } = await dbUntyped
        .from("subscriptions")
        .select("id, plan_code, billing_cycle, status, trial_ends_at, next_invoice_date, created_at, seats, seats_synced_at, stripe_subscription_id")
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

  const inTrial = trial?.state === "trial";
  const expired = trial?.state === "expired";
  const trialEnds = trial?.endsAt ?? (sub?.trial_ends_at ? new Date(sub.trial_ends_at as string) : null);

  // Trial: switch instantly with no card. Otherwise: Stripe Checkout, after which the
  // payments-webhook sets subscriptions.plan_code + tenants.plan and the DB trigger re-allocates
  // the tenant's modules. Enterprise stays contact-sales.
  const changePlan = useMutation({
    mutationFn: async (code: PlanCode) => {
      if (code === "enterprise") {
        window.location.href = "mailto:hello@prtcas.com.au?subject=Enterprise%20plan%20enquiry";
        return { mode: "sales" as const };
      }
      if (inTrial) {
        const { data, error } = await supabase.functions.invoke("trial-set-plan", { body: { plan_code: code } });
        if (error) {
          let detail = "";
          try { detail = String((await (error as { context?: Response }).context?.clone().json())?.detail ?? ""); } catch { /* no body */ }
          throw new Error(detail || error.message || "Could not switch plan");
        }
        if ((data as { error?: string } | null)?.error) throw new Error(String((data as { detail?: string }).detail || (data as { error?: string }).error));
        return { mode: "trial" as const, plan: code };
      }
      const interval = sub?.billing_cycle === "annual" ? "year" : "month";
      await startStripeCheckout({ kind: "subscription", plan_code: code, interval });
      return { mode: "checkout" as const };
    },
    onSuccess: (r) => {
      if (r?.mode === "trial") {
        toast.success("Plan switched — free during your trial. Reloading your workspace…");
        qc.invalidateQueries({ queryKey: ["subscription", tenantId] });
        qc.invalidateQueries({ queryKey: ["trial-status", tenantId] });
        // tenants.plan changed server-side → modules re-allocated; the auth context caches the
        // tenant row, so a reload is the honest way to show the new sidebar.
        setTimeout(() => window.location.reload(), 700);
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // "Add payment details" during the trial: checkout on the current (or cheapest) plan. Stripe
  // gets trial_end = the tenant's clock, so nothing is charged until the trial actually ends.
  const addPaymentDetails = useMutation({
    mutationFn: async () => {
      const code = (sub?.plan_code as PlanCode | null) || "starter";
      const interval = sub?.billing_cycle === "annual" ? "year" : "month";
      await startStripeCheckout({ kind: "subscription", plan_code: code, interval });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Update payment method, switch, or cancel via the Stripe billing portal. The
  // resulting Stripe webhooks sync status/plan back automatically.
  const manageBilling = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("stripe-portal", {});
      if (error || !data?.url) throw new Error(error?.message || "Could not open the billing portal");
      window.location.assign(data.url as string);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Pricing v4: per-worker billing. The live count comes from the same DB function checkout and
  // the invoice.upcoming webhook use, so this page shows exactly what the next invoice will bill.
  const { data: liveWorkers } = useQuery({
    queryKey: ["billable-seats", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.rpc("tenant_billable_seats", { _tenant_id: tenantId });
      if (error) throw error;
      return Number(data ?? 0);
    },
    enabled: !!tenantId && isAdmin,
  });

  const syncSeats = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("billing-sync-seats", {});
      if (error) throw new Error(error.message || "Could not sync workers");
      return data as { seats: number; quantity: number; updated: boolean; previous: number | null };
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["subscription", tenantId] });
      qc.invalidateQueries({ queryKey: ["billable-seats", tenantId] });
      toast.success(
        r.updated
          ? `Stripe updated: ${r.quantity} billable workers from your next invoice`
          : `Up to date: ${r.quantity} billable workers`,
      );
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const isPerWorker = currentPlan?.billing_unit === "worker";
  const cycle = sub?.billing_cycle === "annual" ? "annual" : "monthly";
  const workers = liveWorkers ?? (sub?.seats as number | null | undefined) ?? 0;
  const billedQty = currentPlan ? billableQuantity(workers, currentPlan.min_seats) : workers;
  const estimate = currentPlan ? estimateBillCents(currentPlan, workers, cycle) : null;
  const unitCents = cycle === "annual"
    ? (currentPlan?.annual_price_cents ?? null)
    : (currentPlan?.monthly_price_cents ?? null);
  const hasStripe = !!sub?.stripe_subscription_id;

  const switchLabel = (code: PlanCode) => {
    if (code === sub?.plan_code) return "Current plan";
    if (code === "enterprise") return "Contact sales";
    if (inTrial) return "Switch now — free during trial";
    return expired ? "Choose & add payment details" : "Switch to this plan";
  };

  // The plan chooser must be reachable with OR without a subscriptions row: a fresh signup has
  // none (atomic-onboard creates the tenant only), and "No subscription on file" used to be a
  // dead end with no way to upgrade.
  const planChooser = (
    <Dialog>
      <DialogTrigger asChild>
        <Button>{sub?.plan_code ? "Change plan" : "Choose a plan"}</Button>
      </DialogTrigger>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Choose a plan</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">
          Per worker per month, minimum 5 workers, unlimited participants. Your workspace currently has {workers} active worker{workers === 1 ? "" : "s"}.
          {inTrial && trialEnds ? ` Switching is free until your trial ends on ${trialEnds.toLocaleDateString("en-AU")}.` : ""}
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {plans.filter((p) => p.is_public).map((p) => (
            <Card key={p.code} className={p.code === sub?.plan_code ? "border-primary" : ""}>
              <CardContent className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{p.display_name}</span>
                  <span className="text-lg font-bold">
                    {formatAud(p.monthly_price_cents)}
                    {p.monthly_price_cents != null && (
                      <span className="text-xs text-muted-foreground font-normal">
                        {p.billing_unit === "worker" ? "/worker/mo" : "/mo"}
                      </span>
                    )}
                  </span>
                </div>
                {p.billing_unit === "worker" && p.monthly_price_cents != null && (
                  <p className="text-xs text-muted-foreground">
                    ≈ {formatAud(estimateBillCents(p, workers, "monthly"))}/mo for you ({billableQuantity(workers, p.min_seats)} billable workers)
                  </p>
                )}
                <ul className="text-xs text-muted-foreground space-y-1">
                  {p.features.slice(0, 4).map((f, i) => (
                    <li key={i} className="flex items-start gap-1.5"><Check className="h-3 w-3 text-primary mt-0.5 shrink-0" />{f}</li>
                  ))}
                </ul>
                <Button
                  size="sm"
                  className="w-full"
                  disabled={p.code === sub?.plan_code || changePlan.isPending}
                  onClick={() => changePlan.mutate(p.code)}
                  data-testid={`switch-plan-${p.code}`}
                >
                  {switchLabel(p.code)}
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );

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

      {expired && (
        <Alert variant="destructive" data-testid="trial-expired-alert">
          <Lock className="h-4 w-4" />
          <AlertTitle>Your 30-day trial ended{trialEnds ? ` on ${trialEnds.toLocaleDateString("en-AU")}` : ""}</AlertTitle>
          <AlertDescription>
            Choose a plan and add payment details to continue. Nothing has been deleted — your workspace picks up exactly where it left off.
          </AlertDescription>
        </Alert>
      )}

      {inTrial && (
        <Alert data-testid="trial-active-alert">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>
            Free trial — {trial?.daysLeft} day{trial?.daysLeft === 1 ? "" : "s"} left{trialEnds ? ` (ends ${trialEnds.toLocaleDateString("en-AU")})` : ""}
          </AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>Switch plans freely until then. Add payment details any time — you won't be charged until the trial ends.</span>
            <Button size="sm" variant="outline" onClick={() => addPaymentDetails.mutate()} disabled={addPaymentDetails.isPending}>
              Add payment details
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {!inTrial && !expired && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Secure billing by Stripe</AlertTitle>
          <AlertDescription>
            Plan changes go through Stripe Checkout. Update your payment method, switch
            plans, or cancel any time from the Stripe billing portal.{" "}
            <a href="/settings/integrations" className="underline font-medium">
              See integration status
            </a>
            .
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Current plan</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {!sub || !sub.plan_code ? (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                {expired
                  ? "Pick a plan to continue — payment details are collected at checkout."
                  : "You're on the free workspace. Pick a paid plan to unlock its modules — free for the rest of your 30-day trial."}
              </p>
              {planChooser}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-2xl font-semibold">{currentPlan?.display_name ?? sub.plan_code ?? "—"}</span>
                <Badge variant={inTrial || sub.status === "trialing" ? "secondary" : expired ? "destructive" : "default"}>
                  {expired ? "trial ended" : inTrial ? "trial" : sub.status}
                </Badge>
                <Badge variant="outline">{sub.billing_cycle}</Badge>
              </div>
              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
                <div>
                  <dt className="text-muted-foreground">{isPerWorker ? "Price per worker" : "Monthly price"}</dt>
                  <dd className="font-medium">
                    {formatAud(unitCents)}
                    {isPerWorker && unitCents != null && (
                      <span className="text-xs text-muted-foreground font-normal"> /{cycle === "annual" ? "yr" : "mo"}</span>
                    )}
                  </dd>
                </div>
                {isPerWorker && (
                  <div>
                    <dt className="text-muted-foreground">Billable workers</dt>
                    <dd className="font-medium" data-testid="billable-workers">
                      {billedQty}
                      <span className="text-xs text-muted-foreground font-normal">
                        {" "}({workers} active · min {currentPlan?.min_seats})
                      </span>
                    </dd>
                  </div>
                )}
                {isPerWorker && (
                  <div>
                    <dt className="text-muted-foreground">Estimated {cycle === "annual" ? "annual" : "monthly"} bill</dt>
                    <dd className="font-medium" data-testid="estimated-bill">{formatAud(estimate)}</dd>
                  </div>
                )}
                <div>
                  <dt className="text-muted-foreground">{hasStripe ? "Next invoice" : "Trial ends"}</dt>
                  <dd className="font-medium">
                    {hasStripe
                      ? (sub.next_invoice_date ? new Date(sub.next_invoice_date as string).toLocaleDateString("en-AU") : "—")
                      : (trialEnds ? trialEnds.toLocaleDateString("en-AU") : "—")}
                  </dd>
                </div>
              </dl>
              {isPerWorker && hasStripe && (
                <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                  <span>
                    Billed per active worker before each invoice, never fewer than {currentPlan?.min_seats}.
                    {sub.seats_synced_at
                      ? ` Last synced to Stripe ${new Date(sub.seats_synced_at as string).toLocaleString("en-AU")}.`
                      : " Not yet synced to Stripe."}
                  </span>
                  <Button size="sm" variant="outline" onClick={() => syncSeats.mutate()} disabled={syncSeats.isPending}>
                    {syncSeats.isPending ? "Syncing…" : "Sync workers now"}
                  </Button>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3">
                {planChooser}
                {(inTrial || expired) && !hasStripe && (
                  <Button variant={expired ? "default" : "outline"} onClick={() => addPaymentDetails.mutate()} disabled={addPaymentDetails.isPending}>
                    {expired ? "Add payment details to continue" : "Add payment details"}
                  </Button>
                )}
              </div>

              {hasStripe && (
                <button
                  type="button"
                  onClick={() => setCancelOpen(true)}
                  className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  disabled={manageBilling.isPending}
                >
                  Manage billing &amp; cancel
                </button>
              )}

              <AlertDialog open={cancelOpen} onOpenChange={setCancelOpen}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Manage your subscription</AlertDialogTitle>
                    <AlertDialogDescription>You'll be taken to Stripe's secure billing portal to update your payment method, switch plans, or cancel. Cancelling keeps access until the end of your current period.</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Back</AlertDialogCancel>
                    <AlertDialogAction onClick={() => manageBilling.mutate()}>Open billing portal</AlertDialogAction>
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
