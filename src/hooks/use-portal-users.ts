// Data for the Portals page. Every read is tenant-scoped by RLS; family rows select explicit
// columns because token material is column-revoked (20260925150000).
import { useQuery } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import {
  clientRows, coordinatorRows, entityRow, familyRows, workerRows,
  type ClientLike, type EmployeeLike, type EntityLike, type FamilyLike, type InviteLike, type PortalKey, type PortalUserRow, type WorkerAppStatus,
} from "@/lib/portal-users";

async function rows<T>(q: PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function engagedCounts(tenantId: string, kind: "sc" | "pm" | null): Promise<Map<string, number>> {
  let q = dbUntyped.from("participant_engagements").select("entity_id, service_kind").eq("tenant_id", tenantId).eq("status", "active");
  if (kind) q = q.eq("service_kind", kind);
  const list = await rows<{ entity_id: string }>(q);
  const m = new Map<string, number>();
  for (const r of list) m.set(r.entity_id, (m.get(r.entity_id) ?? 0) + 1);
  return m;
}

async function entities(tenantId: string, type: string, kind: "sc" | "pm" | null): Promise<EntityLike[]> {
  const [list, counts] = await Promise.all([
    rows<{ id: string; legal_name: string; trading_name: string | null; entity_type: string; status: string; onboarding_status: string | null; own_tenant_id: string | null; provider_id: string | null }>(
      dbUntyped.from("business_entities").select("id, legal_name, trading_name, entity_type, status, onboarding_status, own_tenant_id, provider_id")
        .eq("tenant_id", tenantId).eq("entity_type", type).order("legal_name")),
    kind ? engagedCounts(tenantId, kind) : Promise.resolve(new Map<string, number>()),
  ]);
  return list.map((e) => ({ id: e.id, name: e.trading_name || e.legal_name, entity_type: e.entity_type, status: e.status, onboarding_status: e.onboarding_status, own_tenant_id: e.own_tenant_id, engaged: kind ? counts.get(e.id) ?? 0 : -1 }));
}

async function load(tab: PortalKey, tenantId: string): Promise<PortalUserRow[]> {
  switch (tab) {
    case "worker": {
      const [emps, invites, app] = await Promise.all([
        rows<EmployeeLike>(dbUntyped.from("employees").select("id, full_name, position, schads_level, user_id, is_active, onboarding_status, email")
          .eq("tenant_id", tenantId).is("deleted_at", null).order("full_name")),
        // The invite table is admin-only (it holds the setup token); this returns status columns
        // to any tenant staff, so a manager sees who is invited too.
        dbRpc<InviteLike[]>("portal_worker_invites").then(({ data, error }) => { if (error) throw new Error(error.message); return data ?? []; }),
        dbRpc<WorkerAppStatus[]>("portal_worker_app_status").then(({ data, error }) => { if (error) throw new Error(error.message); return data ?? []; }),
      ]);
      return workerRows(emps, invites, new Date(), new Map(app.map((a) => [a.employee_id, a])));
    }
    case "client": {
      const [clients, fam, suspended] = await Promise.all([
        rows<ClientLike>(dbUntyped.from("clients").select("id, name, segment, plan_management_type, user_id, email, status")
          .eq("tenant_id", tenantId).is("deleted_at", null).order("name")),
        rows<{ client_id: string | null }>(dbUntyped.from("family_portal_users").select("client_id").eq("tenant_id", tenantId).eq("is_active", true).is("revoked_at", null)),
        rows<{ client_id: string | null }>(dbUntyped.from("portal_access_suspensions").select("client_id").eq("tenant_id", tenantId).eq("kind", "client_portal").is("lifted_at", null)),
      ]);
      const counts = new Map<string, number>();
      for (const f of fam) if (f.client_id) counts.set(f.client_id, (counts.get(f.client_id) ?? 0) + 1);
      return clientRows(clients, counts, new Set(suspended.map((x) => x.client_id).filter((x): x is string => !!x)));
    }
    case "family": {
      const [fam, clients] = await Promise.all([
        rows<FamilyLike>(dbUntyped.from("family_portal_users")
          .select("id, client_id, name, relationship, user_id, is_active, approval_status, revoked_at, verified_at, access_scope, access_scope_set_at")
          .eq("tenant_id", tenantId).order("created_at", { ascending: false })),
        rows<{ id: string; name: string }>(dbUntyped.from("clients").select("id, name").eq("tenant_id", tenantId)),
      ]);
      return familyRows(fam, new Map(clients.map((c) => [c.id, c.name])));
    }
    case "sc": {
      const [assign, firms] = await Promise.all([
        rows<{ user_id: string; client_id: string }>(dbUntyped.from("coordinator_assignments").select("user_id, client_id").eq("tenant_id", tenantId).eq("is_active", true)),
        entities(tenantId, "support_coordination", "sc"),
      ]);
      const byUser = new Map<string, Set<string>>();
      for (const a of assign) (byUser.get(a.user_id) ?? byUser.set(a.user_id, new Set()).get(a.user_id)!).add(a.client_id);
      const ids = [...byUser.keys()];
      const profiles = ids.length
        ? await rows<{ id: string; full_name: string | null }>(dbUntyped.from("profiles").select("id, full_name").in("id", ids))
        : [];
      const names = new Map(profiles.map((p) => [p.id, p.full_name]));
      return coordinatorRows(ids.map((u) => ({ user_id: u, full_name: names.get(u) ?? null, clients: byUser.get(u)!.size })), firms);
    }
    case "pm":
      return (await entities(tenantId, "plan_management", "pm")).map((e) => entityRow(e, "Plan management firm", "Invoice approval, claims and remittance"));
    case "sub":
      return (await entities(tenantId, "provider", null)).map((e) => {
        const row = entityRow(e, "Subcontractor", "Own clients only · claims, remittance, compliance docs");
        // Job-board offers need the subcontractor's own tenant (mirror clients live there).
        return row.status === "Active" && e.own_tenant_id ? { ...row, access: `${row.access} · job-board offers` } : row;
      });
  }
}

export function usePortalUsers(tab: PortalKey | null) {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["portal-users", tab, tenantId],
    enabled: !!tab && !!tenantId,
    queryFn: () => load(tab!, tenantId!),
  });
}
