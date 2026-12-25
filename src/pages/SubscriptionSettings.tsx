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
import { usePlanSwitch } from "@/hooks/use-plan-switch";
import { formatAud, billableQuantity, cycleAvailable, estimateBillCents, type PlanCode } from "@/lib/plan-schemas";
import { dbUntyped } from "@/integrations/supabase/db";
import { startStripeCheckout } from "@/lib/stripe";
import { switchDirection } from "@/lib/plan-change";
import { ActivateSubscriptionButton } from "@/components/billing/ActivateSubscriptionButton";
import { closedWallText, graceBannerText, lapseLastDayText, lockedWallText } from "@/lib/trial";
import { DownloadAllData } from "@/components/billing/DownloadAllData";
import { useLapseStatus } from "@/components/TrialGate";
import { QueryError } from "@/components/QueryError";
import { BillingInvoicesCard } from "@/components/billing/BillingInvoicesCard";
import type { BillingCycle } from "@/lib/stripe";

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
  const [cancelOpen, setCancelOpen] = useState(false);
  // Plan switching (trial / in-place Stripe change / checkout) lives in usePlanSwitch so this page
  // and Apps & modules can't drift. Paying tenants used to be sent to a second Stripe Checkout here.
  const { plans, sub, workers: liveWorkers, trial, switchPlan, switching, hasLiveStripe, subError, plansError, subLoading, retry } = usePlanSwitch();
  const changePlan = { mutate: switchPlan, isPending: switching };
  // Monthly / annual (2 months free) — the cycle the next switch or checkout bills on.
  const [cycleChoice, setCycleChoice] = useState<BillingCycle | null>(null);

  const currentPlan = useMemo(
    () => plans.find((p) => p.code === (sub?.plan_code as PlanCode)),
    [plans, sub?.plan_code],
  );

  const inTrial = trial?.state === "trial";
  const expired = trial?.state === "expired";
  const lapse = useLapseStatus(expired);
  const trialEnds = trial?.endsAt ?? (sub?.trial_ends_at ? new Date(sub.trial_ends_at as string) : null);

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
      const { data, error } = await supabase.functions.invoke("billing/portal", {});
      if (error || !data?.url) throw new Error(error?.message || "Could not open the billing portal");
      window.location.assign(data.url as string);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const syncSeats = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("billing/sync-seats", {});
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
  const chosenCycle: BillingCycle = cycleChoice ?? cycle;
  const otherCycle: BillingCycle = cycle === "annual" ? "monthly" : "annual";
  const workers = liveWorkers ?? (sub?.seats as number | null | undefined) ?? 0;
  const billedQty = currentPlan ? billableQuantity(workers, currentPlan.min_seats) : workers;
  const estimate = currentPlan ? estimateBillCents(currentPlan, workers, cycle) : null;
  const unitCents = cycle === "annual"
    ? (currentPlan?.annual_price_cents ?? null)
    : (currentPlan?.monthly_price_cents ?? null);
  const hasStripe = !!sub?.stripe_subscription_id;

  const switchLabel = (code: PlanCode) => {
    if (code === sub?.plan_code && chosenCycle === cycle) return "Current plan";
    if (code === sub?.plan_code) return chosenCycle === "annual" ? "Switch to annual billing" : "Switch to monthly billing";
    if (code === "enterprise") return "Contact sales";
    if (hasLiveStripe) {
      if (code === sub?.pending_plan_code) return "Scheduled";
      return switchDirection(sub?.plan_code, code) === "upgrade" ? "Upgrade — pro-rata today" : "Downgrade — next cycle";
    }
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
          Per worker, minimum 5 workers, unlimited participants. Your workspace currently has {workers} active worker{workers === 1 ? "" : "s"}.
          {inTrial && trialEnds ? ` Switching is free until your trial ends on ${trialEnds.toLocaleDateString("en-AU")}.` : ""}
        </p>
        <div role="radiogroup" aria-label="Billing cycle" className="flex gap-0 border-2 border-border w-fit">
          {(["monthly", "annual"] as const).map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={chosenCycle === c}
              onClick={() => setCycleChoice(c)}
              className={`px-3 py-1.5 text-xs font-bold ${chosenCycle === c ? "bg-foreground text-background" : "bg-background"}`}
              data-testid={`cycle-${c}`}
            >
              {c === "monthly" ? "Monthly" : "Annual — 2 months free"}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {plans.filter((p) => p.is_public).map((p) => (
            <Card key={p.code} className={p.code === sub?.plan_code ? "border-primary" : ""}>
              <CardContent className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{p.display_name}</span>
                  <span className="text-lg font-bold">
                    {formatAud(chosenCycle === "annual" ? p.annual_price_cents : p.monthly_price_cents)}
                    {(chosenCycle === "annual" ? p.annual_price_cents : p.monthly_price_cents) != null && (
                      <span className="text-xs text-muted-foreground font-normal">
                        {p.billing_unit === "worker" ? (chosenCycle === "annual" ? "/worker/yr" : "/worker/mo") : chosenCycle === "annual" ? "/yr" : "/mo"}
                      </span>
                    )}
                  </span>
                </div>
                {p.billing_unit === "worker" && estimateBillCents(p, workers, chosenCycle) != null && (
                  <p className="text-xs text-muted-foreground">
                    ≈ {formatAud(estimateBillCents(p, workers, chosenCycle))}/{chosenCycle === "annual" ? "yr" : "mo"} for you ({billableQuantity(workers, p.min_seats)} billable workers)
                  </p>
                )}
                {chosenCycle === "annual" && p.monthly_price_cents != null && !cycleAvailable(p, "annual") && (
                  <p className="text-xs text-destructive">Annual billing isn't available for this plan yet.</p>
                )}
                <ul className="text-xs text-muted-foreground space-y-1">
                  {p.features.slice(0, 4).map((f, i) => (
                    <li key={i} className="flex items-start gap-1.5"><Check className="h-3 w-3 text-primary mt-0.5 shrink-0" />{f}</li>
                  ))}
                </ul>
                <Button
                  size="sm"
                  className="w-full"
                  disabled={(p.code === sub?.plan_code && chosenCycle === cycle) || (p.code === sub?.pending_plan_code && chosenCycle === cycle)
                    || changePlan.isPending || (chosenCycle === "annual" && !cycleAvailable(p, "annual") && p.code !== "enterprise")}
                  onClick={() => changePlan.mutate(p.code, cycleChoice ?? undefined)}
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
          <AlertTitle>Activate your subscription</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>
              {trial && (trial.paymentLocked || trial.lockReason === "payment_failed")
                ? `${lockedWallText(trial)}${trial.activation === "pay_invoice" ? "Pay the invoice to unlock your workspace." : "Activate to continue, or choose a plan below."}`
                : `Your 30-day free trial ended${trialEnds ? ` on ${trialEnds.toLocaleDateString("en-AU")}` : ""}. Activate to continue, or choose a different plan below.`}
              {" "}{lapse?.access === "closed"
                ? closedWallText(lapse, true)
                : `Nothing has been deleted yet: your records stay read-only${lapse && lapseLastDayText(lapse) ? ` until the end of ${lapseLastDayText(lapse)}` : " for 30 days"}, and are deleted after that unless you renew. Renewing picks up exactly where you left off.`}
            </span>
            <ActivateSubscriptionButton size="sm" activation={trial?.activation ?? "checkout"}
              label={trial?.activation === "pay_invoice" ? "Activate — pay now" : "Activate your subscription"} />
            {lapse?.access !== "closed" && <DownloadAllData />}
          </AlertDescription>
        </Alert>
      )}

      {graceBannerText(trial) && (
        <Alert variant="destructive" data-testid="payment-grace-alert">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Payment didn't go through</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>{graceBannerText(trial)}</span>
            <ActivateSubscriptionButton size="sm" activation={trial?.activation ?? "pay_invoice"} label="Pay now" />
          </AlertDescription>
        </Alert>
      )}

      {trial?.state === "paid" && trial.stripeTrialing && (
        <Alert data-testid="stripe-trial-alert">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>
            Free trial — {trial.daysLeft} day{trial.daysLeft === 1 ? "" : "s"} left
          </AlertTitle>
          <AlertDescription>
            Your payment details are on file. Your subscription starts
            {trial.firstChargeAt ? ` on ${trial.firstChargeAt.toLocaleDateString("en-AU")}` : " when the trial ends"}, when
            the first billing period is charged; it renews on the same date each period.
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
            {hasLiveStripe
              ? "Plan and billing-cycle changes apply to your existing Stripe subscription — upgrades and annual billing are charged pro-rata today, downgrades and monthly billing start at your next renewal. Update your payment method or cancel from the Stripe billing portal."
              : "Choosing a plan opens Stripe Checkout to add payment details."}{" "}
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
          {subError || plansError ? (
            <QueryError what="your subscription" error={subError ?? plansError} onRetry={retry} />
          ) : subLoading ? (
            <p className="text-sm text-muted-foreground">Loading your subscription…</p>
          ) : !sub || !sub.plan_code ? (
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
                      ? ((sub.next_invoice_date || sub.current_period_end)
                        ? new Date((sub.next_invoice_date || sub.current_period_end) as string).toLocaleDateString("en-AU")
                        : "—")
                      : (trialEnds ? trialEnds.toLocaleDateString("en-AU") : "—")}
                  </dd>
                </div>
              </dl>
              {sub.pending_plan_code && (
                <Alert data-testid="pending-plan-alert">
                  <AlertCircle className="h-4 w-4" />
                  <AlertTitle>
                    {sub.pending_plan_code === sub.plan_code
                      ? "Moving to monthly billing"
                      : `Moving to ${plans.find((p) => p.code === sub.pending_plan_code)?.display_name ?? sub.pending_plan_code}`}
                    {sub.pending_plan_effective_at ? ` on ${new Date(sub.pending_plan_effective_at).toLocaleDateString("en-AU")}` : " at the end of this cycle"}
                  </AlertTitle>
                  <AlertDescription className="flex flex-wrap items-center gap-3">
                    <span>You keep {currentPlan?.display_name ?? "your current plan"} until then.</span>
                    <Button size="sm" variant="outline" disabled={changePlan.isPending} onClick={() => sub.plan_code && changePlan.mutate(sub.plan_code)}>
                      Keep {currentPlan?.display_name ?? "current plan"}
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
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
                {currentPlan && currentPlan.code !== "enterprise" && cycleAvailable(currentPlan, otherCycle) && (
                  <Button
                    variant="outline"
                    disabled={changePlan.isPending || (!!sub.pending_plan_code && sub.pending_plan_code === sub.plan_code)}
                    onClick={() => changePlan.mutate(currentPlan.code, otherCycle)}
                    data-testid="switch-cycle"
                  >
                    {otherCycle === "annual"
                      ? `Switch to annual billing — 2 months free${hasLiveStripe ? " (pro-rata today)" : ""}`
                      : `Switch to monthly billing${hasLiveStripe ? " (from next renewal)" : ""}`}
                  </Button>
                )}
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
      {hasStripe && <BillingInvoicesCard tenantId={tenantId} />}
    </div>
  );
}
