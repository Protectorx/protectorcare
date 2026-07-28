// MFA enforcement policy (ISO 27001 A.8.5). Privileged roles must reach AAL2 (password + TOTP) before
// they can use the app; other roles may enrol but are not forced (extend MFA_REQUIRED_ROLES to widen).
// Enforcement is applied in ProtectedRoute against the session's Authenticator Assurance Level (AAL)
// tracked in AuthContext. Token-based portals (worker-mobile PIN, family magic-link) don't use Supabase
// Auth sessions and are out of scope for this control.

export const MFA_REQUIRED_ROLES = ["platform_admin", "company_admin"] as const;

/** True when any of the user's roles requires MFA (AAL2) to use the app. */
export function rolesRequireMfa(roles: readonly string[]): boolean {
  const required: readonly string[] = MFA_REQUIRED_ROLES;
  return roles.some((r) => required.includes(r));
}
