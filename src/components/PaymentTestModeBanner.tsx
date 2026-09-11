import { getStripeEnvironment } from "@/lib/stripe";

export function PaymentTestModeBanner() {
  if (getStripeEnvironment() !== "sandbox") return null;
  return (
    <div className="w-full bg-warning/15 border-b border-warning px-4 py-2 text-center text-sm text-warning-emphasis">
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
