// Plan-manager email intake admin (PRTCAS). Server: 20261002060200_pm_inbound_email_admin.sql and
// pm-invoice-email-inbound's config_status (supabase/functions/_shared/pm-inbound-status.ts).
export type { InboundStatus } from "../../supabase/functions/_shared/pm-inbound-status";
import { DOMAIN_RE } from "../../supabase/functions/_shared/pm-inbound-status";

export interface InboundEmailState {
  configured: boolean;
  domain: string | null;
  enabled: boolean;
  updated_at: string | null;
  updated_by_name: string | null;
  firm_mailboxes: number;
}

const ERRORS: Record<string, string> = {
  not_authorised: "Only PRTCAS platform admins can change plan-manager email intake.",
  read_only: "Auditors can't change platform settings.",
  domain_required: "Save an inbound domain before switching intake on.",
  invalid_domain: "Enter a domain like invoices.example.com.au (no http://, no @).",
  unauthenticated: "Your session has ended — sign in again.",
};

export function inboundEmailError(message: string | null | undefined): string {
  const m = message ?? "";
  for (const k of Object.keys(ERRORS)) if (m.includes(k)) return ERRORS[k];
  return m || "Something went wrong — please try again.";
}

export function normaliseInboundDomain(input: string): { ok: true; domain: string } | { ok: false; error: string } {
  const d = input.trim().toLowerCase().replace(/\.$/, "");
  if (!d) return { ok: false, error: "Enter a domain." };
  if (/[@/:\s]/.test(d)) return { ok: false, error: ERRORS.invalid_domain };
  if (!DOMAIN_RE.test(d)) return { ok: false, error: ERRORS.invalid_domain };
  return { ok: true, domain: d };
}
