// SEC6 (owner decision 25 Dec 2026): once an organisation's subscription has ended it is read-only for 30 days, then
// closed. The database refuses every write by its signed-in logins (tg_tenant_read_only_guard), but a function that
// checks who is asking and then writes with the service role has no signed-in login in the database, so it asks
// here before it creates or changes anything for the organisation. Fails closed: a failed check refuses.
// deno-lint-ignore-file no-explicit-any

export type TenantWriteCheck =
  | { ok: true }
  | { ok: false; status: 403 | 500; body: { error: string; message: string } };

export const READ_ONLY_MESSAGE =
  "Your organisation's subscription has ended, so its records can be viewed and downloaded but not changed. Renew in Settings > Subscription.";

export async function checkTenantWritable(admin: any, tenantId: string | null | undefined): Promise<TenantWriteCheck> {
  if (!tenantId) return { ok: true };
  const { data, error } = await admin.rpc("tenant_access_open", { _tenant_id: tenantId });
  if (error) {
    return { ok: false, status: 500, body: { error: "entitlement_check_failed", message: "Could not check your organisation's subscription; try again." } };
  }
  if (data !== true) return { ok: false, status: 403, body: { error: "organisation_read_only", message: READ_ONLY_MESSAGE } };
  return { ok: true };
}
