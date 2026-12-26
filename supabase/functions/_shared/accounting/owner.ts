// Who owns the accounting connection for this caller.
//   tenant — an organisation's staff (manager / company_admin / platform_admin): the tenant's connection, as before.
//   space  — BR-1 (owner decision 2): an approved PRTCAS subcontractor working in a PRTCAS-managed space has NO
//            tenant; its active owner/admin manages the subcontractor's own connection, keyed by the entity.
// The space owner id is what the service-role queue/recorder functions take as their owner argument.
// deno-lint-ignore-file no-explicit-any
import { checkTenantWritable } from "../tenant-access.ts";

export type AccountingOwner =
  | { kind: "tenant"; ownerId: string; tenantId: string }
  | { kind: "space"; ownerId: string; entityId: string };

/** `allowReadOnly`: disconnecting stays possible in the read-only window, so an organisation can revoke the
 *  provider's access before its data is purged; connecting and syncing do not. */
export async function resolveAccountingOwner(admin: any, userId: string, opts: { allowReadOnly?: boolean } = {}): Promise<AccountingOwner | { error: string; status: number }> {
  const { data: profile } = await admin.from("profiles").select("tenant_id").eq("id", userId).maybeSingle();
  const tenantId = profile?.tenant_id as string | undefined;
  if (tenantId) {
    const { data: roles } = await admin.from("user_roles").select("role").eq("user_id", userId);
    if (!(roles ?? []).some((r: { role: string }) => ["company_admin", "platform_admin", "manager"].includes(r.role))) {
      return { error: "forbidden", status: 403 };
    }
    // SEC6: connecting or syncing changes the organisation's records: not while its subscription has ended (read-only
    // or closed). Disconnecting is still allowed while read-only (not once closed).
    if (opts.allowReadOnly) {
      const { data: readable, error } = await admin.rpc("tenant_read_open", { _tenant_id: tenantId });
      if (error) return { error: "entitlement_check_failed", status: 500 };
      if (readable !== true) return { error: "organisation_closed", status: 403 };
    } else {
      const writable = await checkTenantWritable(admin, tenantId);
      if (!writable.ok) return { error: writable.body.error, status: writable.status };
    }
    return { kind: "tenant", ownerId: tenantId, tenantId };
  }
  const { data: mems } = await admin.from("business_entity_members").select("entity_id, role")
    .eq("user_id", userId).eq("active", true).in("role", ["owner", "admin"]);
  const ids = (mems ?? []).map((m: { entity_id: string }) => m.entity_id);
  if (ids.length) {
    const { data: ent } = await admin.from("business_entities").select("id")
      .in("id", ids).eq("entity_type", "provider").is("own_tenant_id", null).not("space_activated_at", "is", null)
      .is("exited_at", null).order("created_at", { ascending: true }).limit(1).maybeSingle();
    if (ent?.id) return { kind: "space", ownerId: ent.id as string, entityId: ent.id as string };
  }
  return { error: "no_tenant", status: 403 };
}

/** Narrow a query on accounting_connections / accounting_oauth_states to this owner. */
export function ownerFilter(q: any, owner: AccountingOwner) {
  return owner.kind === "tenant" ? q.eq("tenant_id", owner.tenantId).is("subcontractor_entity_id", null)
                                 : q.eq("subcontractor_entity_id", owner.entityId).is("tenant_id", null);
}

/** Owner columns for an insert into accounting_connections / accounting_oauth_states. */
export function ownerColumns(owner: AccountingOwner) {
  return owner.kind === "tenant" ? { tenant_id: owner.tenantId, subcontractor_entity_id: null }
                                 : { tenant_id: null, subcontractor_entity_id: owner.entityId };
}
