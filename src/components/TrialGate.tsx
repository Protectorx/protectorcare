import { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Lock } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";
import { fromServerStatus, isTrialPathAllowed, trialStatus, type ServerTrialStatus, type TrialStatus } from "@/lib/trial";

/**
 * Enforces the 30-day trial in the back-office app.
 *
 *  - trial, ≤7 days left → banner above the page ("ends in N days, add payment details").
 *  - expired (no live Stripe subscription) → the page is replaced by the paywall, except on the
 *    subscription page itself so payment details can be added. Server truth is
 *    tenant_trial_status(); the tenant row is used until it answers so there is no flash of content.
 *  - paid / exempt (platform tenant, Enterprise) → nothing.
 */
export function useTrialStatus(): TrialStatus | null {
  const { tenant, tenantId } = useAuth();
  const { data: server } = useQuery({
    queryKey: ["trial-status", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.rpc("tenant_trial_status", { _tenant_id: tenantId });
      if (error) throw error;
      return fromServerStatus(data as ServerTrialStatus | null);
    },
    enabled: !!tenantId,
    staleTime: 60_000,
  });
  if (!tenant) return null;
  // Until the server answers, a tenant with a Stripe subscription cannot be known here, so assume
  // none: that only ever shows the wall to an expired-and-unpaid tenant, never hides it.
  return server ?? trialStatus(tenant as Parameters<typeof trialStatus>[0], false);
}

export function TrialGate({ children }: { children: ReactNode }) {
  const status = useTrialStatus();
  const { roles } = useAuth();
  const location = useLocation();
  const isAdmin = roles.includes("company_admin") || roles.includes("platform_admin");

  if (!status) return <>{children}</>;

  if (status.state === "expired" && !isTrialPathAllowed(location.pathname)) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] text-center p-8" data-testid="trial-expired-wall">
        <Lock className="h-12 w-12 text-destructive mb-4" />
        <h2 className="text-2xl font-bold mb-2">Your 30-day trial has ended</h2>
        <p className="text-muted-foreground mb-6 max-w-md">
          {status.endsAt ? `The trial ended on ${status.endsAt.toLocaleDateString("en-AU")}. ` : ""}
          {isAdmin
            ? "Choose a plan and add payment details to pick up exactly where you left off — nothing has been deleted."
            : "Ask your organisation's admin to add payment details. Nothing has been deleted."}
        </p>
        {isAdmin && (
          <Button asChild size="lg">
            <Link to="/settings/subscription">Choose a plan &amp; add payment details</Link>
          </Button>
        )}
      </div>
    );
  }

  return (
    <>
      {status.state === "paid" && status.graceEndsAt && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-destructive bg-destructive/10 px-4 py-2 text-sm"
          role="alert"
          data-testid="payment-failed-banner"
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-destructive" />
            Your last payment didn't go through. We'll retry automatically — everything keeps working until{" "}
            {status.graceEndsAt.toLocaleDateString("en-AU")}.
            {isAdmin ? " Update your card to avoid interruption." : " Let your admin know to update the card."}
          </span>
          {isAdmin && (
            <Button asChild size="sm" variant="outline">
              <Link to="/settings/subscription">Update payment details</Link>
            </Button>
          )}
        </div>
      )}
      {status.state === "trial" && status.daysLeft <= 7 && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-warning bg-warning/10 px-4 py-2 text-sm"
          role="status"
          data-testid="trial-ending-banner"
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-warning-emphasis" />
            Your free trial ends in {status.daysLeft} day{status.daysLeft === 1 ? "" : "s"}
            {status.endsAt ? ` (${status.endsAt.toLocaleDateString("en-AU")})` : ""}.
            {isAdmin ? " Add payment details to keep going without interruption." : " Your admin needs to add payment details."}
          </span>
          {isAdmin && (
            <Button asChild size="sm" variant="outline">
              <Link to="/settings/subscription">Add payment details</Link>
            </Button>
          )}
        </div>
      )}
      {children}
    </>
  );
}
