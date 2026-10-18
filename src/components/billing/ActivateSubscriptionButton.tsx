import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button, type ButtonProps } from "@/components/ui/button";
import { useTenantSubscription } from "@/hooks/use-plan-switch";
import { startStripeCheckout } from "@/lib/stripe";
import type { PlanCode } from "@/lib/plan-schemas";

/**
 * "Activate your subscription": the one way out of the trial lock.
 *   pay_invoice → the subscription exists but its charge failed: open the invoice's Stripe payment page.
 *   checkout    → no live subscription: Stripe Checkout on the plan the workspace was trialling
 *                 (Starter if none was chosen). Stripe charges today and keeps the signup-day anchor.
 */
export function ActivateSubscriptionButton({
  activation, label = "Activate your subscription", ...buttonProps
}: { activation: "checkout" | "pay_invoice"; label?: string } & Omit<ButtonProps, "onClick">) {
  const sub = useTenantSubscription();
  const activate = useMutation({
    mutationFn: async () => {
      if (activation === "pay_invoice") {
        const { data, error } = await supabase.functions.invoke("billing/portal", { body: { flow: "pay_invoice" } });
        const url = (data as { url?: string } | null)?.url;
        if (error || !url) {
          let reason = "";
          try { reason = String((await (error as { context?: Response } | null)?.context?.clone().json())?.error ?? ""); } catch { /* no body */ }
          throw new Error(reason === "no_stripe_customer"
            ? "No billing account was found for this workspace. Choose a plan on the Subscription page."
            : "Couldn't open the payment page. Please try again.");
        }
        window.location.assign(url);
        return;
      }
      if (sub.isError) throw new Error("Couldn't load your subscription. Reload the page and try again.");
      const code = (sub.data?.plan_code as PlanCode | null) || "starter";
      const interval = sub.data?.billing_cycle === "annual" ? "year" : "month";
      await startStripeCheckout({ kind: "subscription", plan_code: code, interval });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Button
      {...buttonProps}
      onClick={() => activate.mutate()}
      disabled={activate.isPending || (activation === "checkout" && sub.isLoading) || buttonProps.disabled}
      data-testid="activate-subscription"
    >
      {activate.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
      {label}
    </Button>
  );
}
