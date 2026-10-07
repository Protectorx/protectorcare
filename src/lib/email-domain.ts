// The tenant email-domain rules and DNS records are shared with the edge functions
// (supabase/functions/_shared/email-domain.ts) so the page shows exactly what the server enforces.
// PLATFORM_SENDER_ADDRESS (the platform sender used when a tenant's own domain is not) comes from there.
export * from "../../supabase/functions/_shared/email-domain";
export * from "../../supabase/functions/_shared/email-domain-expiry";
