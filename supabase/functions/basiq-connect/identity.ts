// Whether basiq-connect may mint a Basiq CLIENT_ACCESS consent token for the caller's recorded Basiq user (task #12
// round 3, F1).
//
// profiles.basiq_user_id is server-only now (migration 20261029152000: only this function writes it, with the service
// role, when it creates the Basiq user for a login). As a second line, a Basiq user that is also recorded on a login
// of another tenant (or on a tenant-less login) is refused: that would be a value left from before the column was
// locked. The caller's own profile carries the id, so the list of logins it is recorded on is never empty; an empty
// list means the two reads disagree, and is refused too.
//
// Pure function (no Deno or network globals) so it can be checked outside the edge runtime.

export type BasiqConsentRefusal = "basiq_identity_conflict";

/** The profiles that carry this Basiq user id (as the service role reads them): their tenants. */
export interface RecordedBasiqOwner {
  tenant_id: string | null;
}

/** Null when every login the Basiq user is recorded on is in the caller's tenant; otherwise why not. */
export function basiqConsentRefusal(
  tenantId: string | null | undefined,
  owners: RecordedBasiqOwner[] | null | undefined,
): BasiqConsentRefusal | null {
  const list = owners ?? [];
  if (!tenantId || list.length === 0) return "basiq_identity_conflict";
  if (list.some((o) => o.tenant_id !== tenantId)) return "basiq_identity_conflict";
  return null;
}
