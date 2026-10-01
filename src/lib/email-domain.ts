// The tenant email-domain rules and DNS records are shared with the edge functions
// (supabase/functions/_shared/email-domain.ts) so the page shows exactly what the server enforces.
export * from "../../supabase/functions/_shared/email-domain";

/** The platform sender address used when a tenant's own domain is not in use. */
export const PLATFORM_SENDER_ADDRESS = "noreply@notify.prtcas.com.au";
