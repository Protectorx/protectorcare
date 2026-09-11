import { getStripeEnvironment } from "@/lib/stripe";

export function PaymentTestModeBanner() {
  if (getStripeEnvironment() !== "sandbox") return null;
  return (
    <div className="w-full bg-destructive/15 border-b border-destructive px-4 py-2 text-center text-sm text-destructive">
      Payments are in Stripe test mode — no real charges are made.{" "}
      <a
        href="https://stripe.com/docs/testing"
        target="_blank"
        rel="noopener noreferrer"
        className="underline font-medium"
      >
        Test cards
      </a>
    </div>
  );
}
