/**
 * Live integration state (from the integration-health edge function) layered over the
 * integration_status rows. A row whose credentials are missing is shown as down, whatever its
 * hand-written text says — the page must never present an unconfigured integration as working.
 */
export interface IntegrationHealth {
  checked_at: string;
  email: { configured: boolean; stuck_pending: number | null; sent_last_7_days: number | null; backlog_error: string | null };
  sms: { configured: boolean };
  stripe: { configured: boolean; webhook_configured: boolean; plans_without_price?: string[] | null };
  bank_feeds: { configured: boolean };
  accounting: { xero: boolean; quickbooks: boolean; myob: boolean };
}

export interface LiveOverride {
  down: boolean;
  label: string;
  detail: string;
}

/** Live override for a row key, or null when the key has no live check. */
export function liveOverride(key: string, h: IntegrationHealth | null | undefined): LiveOverride | null {
  if (!h) return null;
  switch (key) {
    case "email": {
      if (!h.email.configured) {
        const stuck = h.email.stuck_pending ? ` ${h.email.stuck_pending} email${h.email.stuck_pending === 1 ? " is" : "s are"} waiting in the queue and will not be delivered until it is.` : "";
        return { down: true, label: "Not configured", detail: `Outbound email is not configured, so no email leaves the platform (invites, family-portal access, invoice and demo emails).${stuck}` };
      }
      if ((h.email.stuck_pending ?? 0) > 0) {
        return { down: true, label: "Degraded", detail: `${h.email.stuck_pending} email(s) have waited over an hour without being handed to the mail provider.` };
      }
      return { down: false, label: "Configured", detail: `Outbound email is configured${h.email.sent_last_7_days != null ? `; ${h.email.sent_last_7_days} sent in the last 7 days` : ""}.` };
    }
    case "sms":
      return h.sms.configured
        ? { down: false, label: "Configured", detail: "SMS sending credentials are present." }
        : { down: true, label: "Not configured", detail: "SMS is not configured, so no text messages are sent." };
    case "stripe": {
      if (!h.stripe.configured || !h.stripe.webhook_configured) {
        return { down: true, label: "Not configured", detail: `Stripe ${!h.stripe.configured ? "API key" : "webhook secret"} is missing, so subscription payments cannot be taken or recorded.` };
      }
      const missing = h.stripe.plans_without_price ?? [];
      return missing.length
        ? { down: true, label: "Partly configured", detail: `Online checkout cannot complete for ${missing.join(", ")}: no Stripe price is set for ${missing.length === 1 ? "that plan" : "those plans"}.` }
        : { down: false, label: "Configured", detail: "Stripe keys, webhook and plan prices are configured." };
    }
    case "bank_feeds":
      return h.bank_feeds.configured
        ? null
        : { down: true, label: "Not configured", detail: "Bank feeds are not configured, so no bank can be connected." };
    case "accounting": {
      const on = [h.accounting.xero && "Xero", h.accounting.quickbooks && "QuickBooks", h.accounting.myob && "MYOB"].filter(Boolean) as string[];
      return on.length
        ? { down: false, label: "Configured", detail: `Connection available for: ${on.join(", ")}.` }
        : { down: true, label: "Not configured", detail: "No accounting connection (Xero, QuickBooks, MYOB) is configured." };
    }
    default:
      return null;
  }
}
