/**
 * Consent vocabulary, shared between the consent screen, the intake conversion and any future
 * disclosure check.
 *
 * The scope values here MUST match what `has_active_consent()` is asked for on the server. That
 * function treats an unnamed category as not consented, so a typo on this side does not fail loudly —
 * it silently produces a consent that authorises nothing. The constants exist so there is one place
 * the two sides agree, and `src/test/consent-vocabulary.test.ts` pins them.
 */

export const CONSENT_TYPES = [
  { value: "share_information", label: "Share my information" },
  { value: "service_agreement", label: "Service agreement" },
  { value: "photos_media", label: "Photos and media" },
  { value: "research", label: "Research and quality improvement" },
  { value: "emergency_contact", label: "Contact my emergency contacts" },
] as const;

/**
 * Categories of information, deliberately coarse. A person consents to "my health information", not
 * to a list of columns — and a field-path list would silently narrow every time someone adds a column.
 */
export const CONSENT_SCOPES = [
  { value: "personal_details", label: "Personal details" },
  { value: "health_information", label: "Health information" },
  { value: "plan_and_funding", label: "Plan and funding" },
  { value: "incidents", label: "Incidents" },
  { value: "progress_notes", label: "Progress notes" },
  { value: "financial", label: "Financial" },
  { value: "photos_media", label: "Photos and media" },
] as const;

export const SHARE_WITH_KINDS = [
  { value: "provider", label: "Another provider" },
  { value: "subcontractor", label: "A subcontractor" },
  { value: "plan_manager", label: "Plan manager" },
  { value: "support_coordinator", label: "Support coordinator" },
  { value: "family", label: "Family or nominee" },
  { value: "advocate", label: "Advocate" },
  { value: "health_service", label: "Health service" },
  { value: "government", label: "Government body" },
  { value: "other", label: "Someone else" },
] as const;

export const CONSENT_SOURCES = [
  { value: "portal", label: "In the portal" },
  { value: "paper", label: "Signed on paper" },
  { value: "verbal", label: "Given verbally" },
  { value: "imported", label: "Imported" },
] as const;

export type ConsentScope = (typeof CONSENT_SCOPES)[number]["value"];
export type ShareWithKind = (typeof SHARE_WITH_KINDS)[number]["value"];

export interface ConsentRow {
  id: string;
  tenant_id: string;
  client_id: string;
  consent_type: string;
  scope: string[] | null;
  share_with_kind: string | null;
  share_with_entity_id: string | null;
  share_with_name: string | null;
  purpose: string | null;
  granted_by: string | null;
  granted_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  revocation_reason: string | null;
  source: string | null;
  evidence_ref: string | null;
  supersedes: string | null;
}

export const scopeLabel = (v: string) =>
  CONSENT_SCOPES.find((s) => s.value === v)?.label ?? v;

export const shareWithLabel = (v: string | null | undefined) =>
  v ? (SHARE_WITH_KINDS.find((s) => s.value === v)?.label ?? v) : "—";

/** A plain-English restatement, shown before recording so the operator can see what they are storing. */
export function describeConsent(
  person: string, consentType: string, scopes: string[], shareKind: string, shareName?: string,
): string {
  const what = scopes.map(scopeLabel).join(", ").toLowerCase();
  const who = shareName?.trim() || shareWithLabel(shareKind).toLowerCase();
  const type = CONSENT_TYPES.find((t) => t.value === consentType)?.label ?? consentType;
  return `${person} consents to “${type}”: ${what} may be shared with ${who}. Nothing outside those categories is covered.`;
}

/** Active = granted, not withdrawn, not past its expiry. Mirrors has_active_consent() on the server. */
export function isConsentActive(c: Pick<ConsentRow, "revoked_at" | "expires_at">, now = new Date()): boolean {
  if (c.revoked_at) return false;
  if (c.expires_at && new Date(c.expires_at) <= now) return false;
  return true;
}
