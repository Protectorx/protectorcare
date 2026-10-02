// BR-1 (docs/business-rules.md) — owner rule, no exceptions:
// a subcontractor can only sign up and operate under PRTCAS as a business that is NOT registered with
// the NDIS Quality and Safeguards Commission and is NOT an approved aged-care provider.
//
// This is the browser copy of the check. supabase/functions/register-business-entity/index.ts carries
// the same rule (Deno edge functions cannot import from src/), and the database refuses a registered
// subcontractor regardless (20261002020600_subcontractor_unregistered_prtcas_only.sql). Change one,
// change all three.

export type RegistrationStatus = "unregistered" | "registered";

/** Fields an applicant might send that would carry a registration. Any non-blank value disqualifies. */
export const REGISTRATION_FIELDS = [
  "ndis_registration_id",
  "ndis_registration_number",
  "aged_care_registration_id",
  "aged_care_provider_number",
  "registration_number",
] as const;

export const SUBCONTRACTOR_RULE_TITLE = "Subcontractors must be non-registered providers";

export const SUBCONTRACTOR_RULE_TEXT =
  "PRTCAS subcontractors operate only under PRTCAS as providers that are not registered with the NDIS Quality and " +
  "Safeguards Commission and are not approved aged care providers. There are no exceptions. PRTCAS is the registered " +
  "provider of record: it onboards you, holds the registration and claims for the supports you deliver. You can't " +
  "sign up as a subcontractor under any other organisation, and a subcontractor can't later switch to operating on its own.";

export const REGISTERED_PROVIDER_REFUSAL =
  "Registered NDIS and aged care providers can't join as PRTCAS subcontractors. Sign up for your own tenancy instead, " +
  "where you work under your own registration.";

export const DECLARATION_REQUIRED =
  "Tell us whether your business is registered with the NDIS Commission or as an aged care provider.";

/**
 * Why this application can't be accepted as a subcontractor, or null when it can. `registration_status`
 * must be stated explicitly as "unregistered"; a registered declaration or any registration number refuses.
 */
export function subcontractorRegistrationProblem(body: Record<string, unknown> | null | undefined): string | null {
  const b = body ?? {};
  const status = String(b.registration_status ?? "").trim().toLowerCase();
  if (status === "registered") return REGISTERED_PROVIDER_REFUSAL;
  const carriesNumber = REGISTRATION_FIELDS.some((k) => {
    const v = b[k];
    return v !== null && v !== undefined && String(v).trim() !== "";
  });
  if (carriesNumber) return REGISTERED_PROVIDER_REFUSAL;
  if (status !== "unregistered") return DECLARATION_REQUIRED;
  return null;
}
