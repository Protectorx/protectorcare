// MFA policy (ISO 27001 A.8.5).
//
// MFA is OPTIONAL and user-chosen (owner decision, 1 Oct 2026): signing up never forces anyone to
// enrol an authenticator. Every user can turn TOTP on or off for themselves under
// Settings → Security. Three things still make the app ask for a code:
//
//   1. The user turned MFA on. Supabase then reports nextLevel = 'aal2' for a password-only session,
//      so the sign-in is challenged — otherwise switching MFA on would protect nothing.
//   2. Platform admins (PRTCAS operators with cross-tenant access). This requirement was already
//      enforced before the change and is kept: `platform_admin` is the only role that is forced.
//      (company_admin USED to be forced too; that is what forced MFA on every new signup, because
//      the person who signs an organisation up is its company_admin.)
//   3. The organisation's own policy (tenants.mfa_policy), which a company admin chooses explicitly
//      in Settings → Security. Default 'off'. 'admins' = company admins must use MFA; 'everyone' =
//      every staff login of the organisation must.
//
// Enforcement is applied in ProtectedRoute / PortalMfaGate against the session's Authenticator
// Assurance Level tracked in AuthContext, and server-side by the RPCs that check public._is_aal2()
// (payment releases, the dual-factor safeguard, changing the organisation MFA policy). Token-based
// portals (worker-mobile PIN, family magic-link) don't use Supabase Auth sessions and are out of
// scope for this control.

export const MFA_REQUIRED_ROLES = ["platform_admin"] as const;

export type TenantMfaPolicy = "off" | "admins" | "everyone";
export const TENANT_MFA_POLICIES: readonly TenantMfaPolicy[] = ["off", "admins", "everyone"];

export const TENANT_MFA_POLICY_LABELS: Record<TenantMfaPolicy, string> = {
  off: "Optional — each person chooses",
  admins: "Required for company admins",
  everyone: "Required for everyone in the organisation",
};

/** True when any of the user's roles is always required to use MFA (platform admins only). */
export function rolesRequireMfa(roles: readonly string[]): boolean {
  const required: readonly string[] = MFA_REQUIRED_ROLES;
  return roles.some((r) => required.includes(r));
}

/** Roles a tenant policy applies to. Auditors, participants, family and partners are never in scope:
 *  auditors are external, read-only and provisioned by the platform; the others use portals. */
export function tenantPolicyCovers(policy: TenantMfaPolicy | null | undefined, roles: readonly string[]): boolean {
  if (!policy || policy === "off") return false;
  if (policy === "admins") return roles.includes("company_admin");
  return roles.some((r) => r === "company_admin" || r === "manager" || r === "employee" || r === "viewer");
}

export function normaliseTenantMfaPolicy(v: unknown): TenantMfaPolicy {
  return v === "admins" || v === "everyone" ? v : "off";
}

export type Aal = { current: string | null; next: string | null } | null;
type MfaInput = { roles: readonly string[]; aal: Aal; tenantPolicy?: TenantMfaPolicy | null };

/**
 * Whether this session must complete an MFA step (enrol or enter a code) before using the app.
 *
 * Fail-open when the AAL is unknown (null) so a broken MFA subsystem never locks everyone out —
 * enforcement only applies when we can positively read a level below aal2. The server-side checks
 * (`_is_aal2()` in the sensitive RPCs) do NOT fail open.
 */
export function mfaStepRequired({ roles, aal, tenantPolicy }: MfaInput): boolean {
  if (!aal || aal.current === "aal2") return false;
  // The user has a verified factor: challenge them (they chose MFA; a password alone isn't enough).
  if (aal.next === "aal2") return true;
  return rolesRequireMfa(roles) || tenantPolicyCovers(tenantPolicy ?? "off", roles);
}

/** Why the /mfa page is being shown — drives its wording (enter your code vs. set up because required). */
export function mfaReason(input: MfaInput): "challenge" | "platform" | "tenant" | "none" {
  if (!mfaStepRequired(input)) return "none";
  if (input.aal?.next === "aal2") return "challenge";
  if (rolesRequireMfa(input.roles)) return "platform";
  return "tenant";
}
