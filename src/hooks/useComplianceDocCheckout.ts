import { useState } from "react";
import { initializePaddle, getPaddlePriceId, getPaddleEnvironment } from "@/lib/paddle";

type Scope = "bundle_both" | "bundle_core" | "bundle_sda" | "document";

const PRICE_BY_SCOPE: Record<Exclude<Scope, "document">, string> = {
  bundle_both: "compliance_bundle_both_price",
  bundle_core: "compliance_bundle_core_price",
  bundle_sda: "compliance_bundle_sda_price",
};

interface CheckoutOpts {
  prefill?: boolean;
  invoiceEmail?: string;
}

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
      await initializePaddle();
      const paddlePriceId = await getPaddlePriceId(PRICE_BY_SCOPE[scope]);
      window.Paddle.Checkout.open({
        items: [{ priceId: paddlePriceId, quantity: 1 }],
        customer: email ? { email } : undefined,
        customData: {
          email,
          userId: userId || "",
          tenantId: tenantId || "",
          scope,
          prefill: opts.prefill ? "1" : "",
          invoiceEmail: opts.invoiceEmail || email,
        },
        settings: {
          displayMode: "overlay",
          successUrl: `${window.location.origin}/compliance-docs/success?email=${encodeURIComponent(email)}`,
          allowLogout: false,
          variant: "one-page",
        },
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
      await initializePaddle();
      const paddlePriceId = await getPaddlePriceId("compliance_doc_single_price");
      window.Paddle.Checkout.open({
        items: [{ priceId: paddlePriceId, quantity: 1 }],
        customer: email ? { email } : undefined,
        customData: {
          email,
          userId: userId || "",
          tenantId: tenantId || "",
          scope: "document",
          documentIds: [documentId],
          prefill: opts.prefill ? "1" : "",
          invoiceEmail: opts.invoiceEmail || email,
        },
        settings: {
          displayMode: "overlay",
          successUrl: `${window.location.origin}/compliance-docs/success?email=${encodeURIComponent(email)}`,
          allowLogout: false,
          variant: "one-page",
        },
      });
    } finally {
      setLoading(false);
    }
  };

  return { checkoutBundle, checkoutDocument, loading, environment: getPaddleEnvironment() };
}
