// MFA policy (ISO 27001 A.8.5).
//
// MFA is the USER'S CHOICE (owner decisions, 1 Oct 2026, PR #47). Nobody is forced by role — not
// even platform admins. Two things make the app ask for a code at sign-in:
//
//   1. The user turned MFA on in Settings → Security. That choice is recorded explicitly in
//      public.user_mfa_settings (enabled = true) by set_my_mfa_enabled(). Having an authenticator
//      enrolled is NOT enough: people who were forced to enrol before this change have a verified
//      factor but never chose MFA, so they are not challenged until they turn it on ("An
//      authenticator is set up but MFA is off").
//   2. The organisation's own policy (tenants.mfa_policy), which a company admin chooses explicitly
//      in Settings → Security. Default 'off'. 'admins' = company admins must use MFA; 'everyone' =
//      every staff login. It applies regardless of the personal opt-in.
//
// Enforcement is applied in ProtectedRoute / PortalMfaGate against the session's Authenticator
// Assurance Level tracked in AuthContext, using the server's view (my_mfa_status()). The server-side
// _is_aal2() checks on specific sensitive actions (payment releases, the dual-factor safeguard,
// changing the organisation MFA policy, turning your own MFA on/off) are unchanged. Token-based
// portals (worker-mobile PIN, family magic-link) don't use Supabase Auth sessions and are out of
// scope for this control.

/** Roles that are always forced to use MFA. Empty by owner decision: MFA is never forced by role. */
export const MFA_REQUIRED_ROLES: readonly string[] = [];

export type TenantMfaPolicy = "off" | "admins" | "everyone";
export const TENANT_MFA_POLICIES: readonly TenantMfaPolicy[] = ["off", "admins", "everyone"];

export const TENANT_MFA_POLICY_LABELS: Record<TenantMfaPolicy, string> = {
  off: "Optional — each person chooses",
  admins: "Required for company admins",
  everyone: "Required for everyone in the organisation",
};

/** True when any of the user's roles is always required to use MFA. None are (MFA_REQUIRED_ROLES is empty). */
export function rolesRequireMfa(roles: readonly string[]): boolean {
  return roles.some((r) => MFA_REQUIRED_ROLES.includes(r));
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

/** The server's view of the user's MFA choice (my_mfa_status()). null = it could not be read. */
export type MfaOptIn = { enabled: boolean; orgRequires: boolean } | null;

type MfaInput = {
  roles: readonly string[];
  aal: Aal;
  tenantPolicy?: TenantMfaPolicy | null;
  /** undefined / null = unknown: then any enrolled authenticator is challenged (fail closed for people
   *  who did turn MFA on; a legacy authenticator is only challenged while the status can't be read). */
  optIn?: MfaOptIn;
};

export function normaliseMfaOptIn(raw: unknown): MfaOptIn {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.enabled !== "boolean") return null;
  return { enabled: r.enabled, orgRequires: r.org_requires === true };
}

/** Whether the organisation's policy requires MFA of this user (server answer OR the client's own reading). */
export function orgRequiresMfa({ roles, tenantPolicy, optIn }: Pick<MfaInput, "roles" | "tenantPolicy" | "optIn">): boolean {
  return rolesRequireMfa(roles) || optIn?.orgRequires === true || tenantPolicyCovers(tenantPolicy ?? "off", roles);
}

/**
 * Whether this session must complete an MFA step (enrol or enter a code) before using the app.
 *
 *   * the organisation requires it → yes (enter a code, or set one up if none is enrolled);
 *   * the user turned MFA on and has an authenticator (Supabase nextLevel = 'aal2') → enter a code;
 *   * an authenticator exists but the user never turned MFA on (e.g. forced to enrol before) → no.
 *
 * Fail-open when the AAL is unknown (null) so a broken MFA subsystem never locks everyone out —
 * enforcement only applies when we can positively read a level below aal2. The server-side checks
 * (`_is_aal2()` in the sensitive RPCs) do NOT fail open.
 */
export function mfaStepRequired({ roles, aal, tenantPolicy, optIn }: MfaInput): boolean {
  if (!aal || aal.current === "aal2") return false;
  if (orgRequiresMfa({ roles, tenantPolicy, optIn })) return true;
  const hasFactor = aal.next === "aal2";
  // Status unknown → challenge any enrolled authenticator rather than skip someone who chose MFA.
  const enabled = optIn ? optIn.enabled : hasFactor;
  return enabled && hasFactor;
}

/** Why the /mfa page is being shown — drives its wording (enter your code vs. set up because required). */
export function mfaReason(input: MfaInput): "challenge" | "tenant" | "none" {
  if (!mfaStepRequired(input)) return "none";
  if (input.aal?.next === "aal2") return "challenge";
  return "tenant";
}

/** Human wording for a set_my_mfa_enabled() refusal. */
export function mfaToggleErrorText(message: string): string {
  if (/mfa_required_by_organisation/.test(message)) return "Your organisation requires two-factor authentication for your account, so it can't be turned off.";
  if (/no_verified_factor/.test(message)) return "No confirmed authenticator was found on your account. Set one up first.";
  if (/mfa_required/.test(message)) return "This needs a session verified with your authenticator code. Sign out, sign back in with your code, then try again.";
  return message || "unknown error";
}
