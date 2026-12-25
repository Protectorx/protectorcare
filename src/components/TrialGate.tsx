import { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Clock, Lock } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";
import { closedWallText, fromServerLapse, fromServerStatus, graceBannerText, isTrialPathAllowed, lockedWallText, readOnlyBannerText, trialBannerText, trialStatus, type LapseStatus, type ServerLapseStatus, type ServerTrialStatus, type TrialStatus } from "@/lib/trial";
import { ActivateSubscriptionButton } from "@/components/billing/ActivateSubscriptionButton";
import { DownloadAllData } from "@/components/billing/DownloadAllData";

/**
 * Enforces the 30-day trial in the back-office app.
 *
 *  - trial → a slim "N days left" bar on every page; from 7 days out it turns into a warning with
 *    "Add payment details". A Stripe trial (card on file) shows the days left and the first charge date.
 *  - a failed payment (the first charge after the trial or a renewal) → 10 days of grace with a red bar
 *    ("everything keeps working until …"); admins also get in-app / SMS / email notices
 *    (run_billing_grace_notices).
 *  - expired (trial over with no paid subscription, or a failed payment whose grace ran out) → for 30 days
 *    the records stay readable and downloadable but nothing can be changed (SEC6: the database enforces it):
 *    a red bar says so, with the last day and what happens after it. Once that window has ended
 *    (tenant_lapse_status access 'closed') the page is replaced by the renew wall, except on the
 *    subscription page itself. Activate goes straight to Stripe (Checkout, or the failed invoice's payment
 *    page). Server truth is tenant_trial_status() and tenant_lapse_status(); the tenant row is used until
 *    the first answers.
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

/** After expiry: read-only for 30 days, then closed (SEC6). Asked only while the organisation is expired. */
export function useLapseStatus(expired: boolean): LapseStatus | null {
  const { tenantId } = useAuth();
  const { data } = useQuery({
    queryKey: ["lapse-status", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.rpc("tenant_lapse_status", { _tenant_id: tenantId });
      if (error) throw error;
      return fromServerLapse(data as ServerLapseStatus | null);
    },
    enabled: !!tenantId && expired,
    staleTime: 60_000,
  });
  return expired ? data ?? null : null;
}

export function TrialGate({ children }: { children: ReactNode }) {
  const status = useTrialStatus();
  const lapse = useLapseStatus(status?.state === "expired");
  const { roles } = useAuth();
  const location = useLocation();
  const isAdmin = roles.includes("company_admin") || roles.includes("platform_admin");

  if (!status) return <>{children}</>;

  // An organisation the database keeps open whatever its billing (a subcontractor workspace): no banner, no wall.
  if (status.state === "expired" && lapse?.access === "open") return <>{children}</>;

  if (status.state === "expired" && lapse?.access !== "closed") {
    // The read-only window (or its answer still on the way): the records stay readable and downloadable.
    const readOnly = lapse ?? { access: "read_only" as const, closesAt: null, windowDays: 30 };
    return (
      <>
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-destructive bg-destructive/10 px-4 py-2 text-sm"
          role="alert"
          data-testid="read-only-banner"
        >
          <span className="inline-flex items-center gap-2">
            <Lock className="h-4 w-4 text-destructive" />
            {lockedWallText(status)}
            {readOnlyBannerText(readOnly, isAdmin)}
          </span>
          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2">
              <DownloadAllData />
              <ActivateSubscriptionButton size="sm" activation={status.activation ?? "checkout"}
                label={status.activation === "pay_invoice" ? "Renew: pay now" : "Renew"} />
            </div>
          )}
        </div>
        {children}
      </>
    );
  }

  if (status.state === "expired" && !isTrialPathAllowed(location.pathname)) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] text-center p-8" data-testid="trial-expired-wall">
        <Lock className="h-12 w-12 text-destructive mb-4" />
        <h2 className="text-2xl font-bold mb-2">Activate your subscription</h2>
        <p className="text-muted-foreground mb-6 max-w-md">
          {lockedWallText(status)}
          {lapse ? closedWallText(lapse, isAdmin) : null}
        </p>
        {isAdmin && (
          <div className="flex flex-col items-center gap-2">
            <ActivateSubscriptionButton size="lg" activation={status.activation ?? "checkout"}
              label={status.activation === "pay_invoice" ? "Activate — pay now" : "Activate your subscription"} />
            <Link to="/settings/subscription" className="text-sm text-muted-foreground underline underline-offset-2">
              Choose a different plan
            </Link>
          </div>
        )}
      </div>
    );
  }

  const bannerText = trialBannerText(status);
  const trialWarning = status.state === "trial" && status.daysLeft <= 7;

  return (
    <>
      {graceBannerText(status) && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-destructive bg-destructive/10 px-4 py-2 text-sm"
          role="alert"
          data-testid="payment-failed-banner"
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-destructive" />
            {graceBannerText(status)}
            {isAdmin ? " Update your card to avoid interruption." : " Let your admin know to update the card."}
          </span>
          {isAdmin && (
            <Button asChild size="sm" variant="outline">
              <Link to="/settings/subscription">Update payment details</Link>
            </Button>
          )}
        </div>
      )}
      {bannerText && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-sm ${
            trialWarning ? "border-warning bg-warning/10" : "border-border bg-muted/40"}`}
          role="status"
          data-testid={trialWarning ? "trial-ending-banner" : "trial-days-banner"}
        >
          <span className="inline-flex items-center gap-2">
            {trialWarning ? <AlertTriangle className="h-4 w-4 text-warning-emphasis" /> : <Clock className="h-4 w-4 text-muted-foreground" />}
            {bannerText}
            {status.state === "trial" && (isAdmin
              ? " Add payment details any time — you won't be charged until the trial ends."
              : " Your admin can add payment details to keep going after it.")}
          </span>
          {isAdmin && status.state === "trial" && (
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
