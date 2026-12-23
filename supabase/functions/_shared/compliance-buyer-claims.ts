// Which signed-in caller is a compliance-template buyer: the JWT half of resolveComplianceEmail
// (compliance-identity.ts), used by compliance-doc-download and compliance-business-profile. Kept free of npm imports
// so that vitest can pin it (src/test/compliance-buyer-claims.test.ts).
//
// A signed-in login (role 'authenticated', with an email) is a buyer by the email in its token, unless it is an
// auditor login. create-auditor makes those already confirmed, for any address a company administrator types and
// with a password the administrator chooses, so the email on one proves nothing about who holds the mailbox: an
// auditor login made for a buyer's address was served that buyer's purchases, and compliance-doc-download stamped
// the buyer's business profile and logo into the PDFs it returned to it. The rule is the Rust service's
// (backend/src/functions/compliance_identity.rs) and the data API's (migration
// 20261223181600_auditor_logins_do_not_read_buyer_profiles). An auditor login is one by any of:
//   * account_type 'external_auditor' in the token's user_metadata (what create-auditor writes on every login it
//     makes). A user can change their own metadata (auth.updateUser) and this arm only ever refuses, but the one
//     login only it catches (one whose role insert and clean-up delete both failed in create-auditor) can remove
//     it and is then a buyer: an owner question, with create-auditor's (migration 20261223181600's header);
//   * public._is_auditor_login(uid): the auditor role, any auditor_assignments row, or the auditor_accounts mark,
//     asked as the service (the function is closed to clients; that migration grants it to service_role by name).
// If the database cannot answer, the caller is refused (fail closed). An auditor who has bought templates proves the
// address with the emailed code (a compliance session), as a guest does.

/** The one call this needs of a service-role client. */
export interface AuditorCheck {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

/**
 * The lower-cased email of the buyer these verified JWT claims are, or null: not a signed-in user (the public anon
 * key is itself a valid JWT, role 'anon'), no email, or an auditor login.
 */
export async function buyerEmailFromClaims(admin: AuditorCheck, claims: unknown): Promise<string | null> {
  if (!claims || typeof claims !== 'object') return null;
  const c = claims as Record<string, unknown>;
  if (c.role !== 'authenticated' || !c.email) return null;
  const meta = c.user_metadata;
  if (meta && typeof meta === 'object' && (meta as Record<string, unknown>).account_type === 'external_auditor') {
    return null;
  }
  if (typeof c.sub !== 'string' || !c.sub) return null;
  try {
    const { data, error } = await admin.rpc('_is_auditor_login', { _uid: c.sub });
    if (error || data !== false) return null;
  } catch {
    return null;
  }
  return String(c.email).trim().toLowerCase();
}
