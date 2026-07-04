import { useState } from "react";
import { startStripeCheckout, getStripeEnvironment } from "@/lib/stripe";

type Scope = "bundle_both" | "bundle_core" | "bundle_sda" | "document";

interface CheckoutOpts {
  prefill?: boolean;
  invoiceEmail?: string;
}

// Redirects to Stripe hosted Checkout. Fulfilment (compliance_doc_entitlements)
// is granted server-side by the payments-webhook on checkout.session.completed.
export function useComplianceDocCheckout() {
  const [loading, setLoading] = useState(false);

  const checkoutBundle = async (
    scope: Exclude<Scope, "document">,
    email: string,
    userId?: string,
    tenantId?: string,
    opts: CheckoutOpts = {},
  ) => {
    setLoading(true);
    try {
      await startStripeCheckout({
        kind: "doc", scope, email,
        userId: userId || "", tenantId: tenantId || "",
        prefill: !!opts.prefill, invoiceEmail: opts.invoiceEmail || email,
      });
    } finally {
      setLoading(false);
    }
  };

  const checkoutDocument = async (
    documentId: string,
    email: string,
    userId?: string,
    tenantId?: string,
    opts: CheckoutOpts = {},
  ) => {
    setLoading(true);
    try {
      await startStripeCheckout({
        kind: "doc", scope: "document", documentId, email,
        userId: userId || "", tenantId: tenantId || "",
        prefill: !!opts.prefill, invoiceEmail: opts.invoiceEmail || email,
      });
    } finally {
      setLoading(false);
    }
  };

  return { checkoutBundle, checkoutDocument, loading, environment: getStripeEnvironment() };
}
