// Pure mapping for billing/invoices (unit-tested in src/test/billing-invoices.test.ts). No Deno or
// Stripe imports so the browser test suite can load it.

/** The subset of a Stripe invoice the tenant's invoice history shows. */
export interface StripeInvoiceLike {
  id: string;
  number?: string | null;
  status?: string | null;
  created: number;
  period_start?: number | null;
  period_end?: number | null;
  total?: number | null;
  amount_due?: number | null;
  amount_paid?: number | null;
  amount_remaining?: number | null;
  currency?: string | null;
  hosted_invoice_url?: string | null;
  invoice_pdf?: string | null;
  billing_reason?: string | null;
  due_date?: number | null;
}

export interface BillingInvoiceRow {
  id: string;
  number: string | null;
  status: "draft" | "open" | "paid" | "void" | "uncollectible" | "unknown";
  issued_at: string;
  period_start: string | null;
  period_end: string | null;
  due_at: string | null;
  total_cents: number;
  paid_cents: number;
  remaining_cents: number;
  currency: string;
  reason: string | null;
  hosted_url: string | null;
  pdf_url: string | null;
}

const STATUSES = new Set(["draft", "open", "paid", "void", "uncollectible"]);
const iso = (s: number | null | undefined) => (typeof s === "number" && s > 0 ? new Date(s * 1000).toISOString() : null);

// Stripe's billing_reason in words a tenant admin recognises.
const REASONS: Record<string, string> = {
  subscription_create: "First invoice",
  subscription_cycle: "Renewal",
  subscription_update: "Plan change (pro-rata)",
  subscription_threshold: "Usage threshold",
  manual: "Manual invoice",
  upcoming: "Upcoming",
};

export function mapStripeInvoice(inv: StripeInvoiceLike): BillingInvoiceRow {
  const status = inv.status && STATUSES.has(inv.status) ? (inv.status as BillingInvoiceRow["status"]) : "unknown";
  const total = inv.total ?? inv.amount_due ?? 0;
  return {
    id: inv.id,
    number: inv.number ?? null,
    status,
    issued_at: iso(inv.created) ?? new Date(0).toISOString(),
    period_start: iso(inv.period_start),
    period_end: iso(inv.period_end),
    due_at: iso(inv.due_date),
    total_cents: total,
    paid_cents: inv.amount_paid ?? 0,
    remaining_cents: inv.amount_remaining ?? Math.max(0, total - (inv.amount_paid ?? 0)),
    currency: (inv.currency ?? "aud").toUpperCase(),
    reason: inv.billing_reason ? (REASONS[inv.billing_reason] ?? inv.billing_reason.replace(/_/g, " ")) : null,
    // Drafts have no customer-facing page yet; never hand out a link that 404s.
    hosted_url: status === "draft" ? null : inv.hosted_invoice_url ?? null,
    pdf_url: status === "draft" ? null : inv.invoice_pdf ?? null,
  };
}
