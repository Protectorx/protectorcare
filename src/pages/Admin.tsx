import { useState, useMemo } from "react";
import { QueryError } from "@/components/QueryError";
import { useSearchParams, Link } from "react-router-dom";
import { Building2, Users, Package, Activity, Plus, UserPlus, Trash2, Loader2, ScrollText, ChevronLeft, ChevronRight, ShieldCheck } from "lucide-react";
import { AuditorAssignmentManager } from "@/components/admin/AuditorAssignmentManager";
import FairnessOverviewPanel from "@/components/admin/FairnessOverviewPanel";
import DisclosureRegisterPanel from "@/components/admin/DisclosureRegisterPanel";
import ScAuditQueuePanel from "@/components/admin/ScAuditQueuePanel";
import { TenantRegistrationPanel } from "@/components/admin/TenantRegistrationPanel";
import { ReferSubcontractorCard, SubcontractorTransitionPanel, SubcontractorTransitionsQueue } from "@/components/subcontractor/SubcontractorRulePanels";
import { RegistrationWorkflowPanel } from "@/components/admin/RegistrationWorkflowPanel";
import { ProdaSetupPanel } from "@/components/admin/ProdaSetupPanel";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { TIER_CONFIGS } from "@/lib/module-tiers";
import type { PlanTier } from "@/lib/module-tiers";
import { PermissionsMatrix } from "@/components/PermissionsMatrix";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { KpiCard } from "@/components/KpiCard";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MODULE_REGISTRY } from "@/lib/modules";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import type { Database } from "@/integrations/supabase/types";
import { dbUntyped } from "@/integrations/supabase/db";
import { grantUserRole, revokeUserRole } from "@/lib/user-roles";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import { type PlatformTenantRow, listPlatformTenants, setOrganisationPlan, planChangeWarnings } from "@/lib/platform-tenants";

type AppRole = Database["public"]["Enums"]["app_role"];

const ALL_ROLES: AppRole[] = ["platform_admin", "company_admin", "manager", "employee", "viewer"];
// A tenant admin can never grant platform_admin (RLS refuses it), so it is only offered to platform admins.
const TENANT_ASSIGNABLE_ROLES: AppRole[] = ALL_ROLES.filter((r) => r !== "platform_admin");

const planColors: Record<string, string> = {
  free: "bg-muted text-muted-foreground",
  starter: "bg-success/10 text-success border-success/20",
  professional: "bg-info/10 text-info border-info/20",
  business: "bg-warning/10 text-warning-emphasis border-warning/20",
  enterprise: "bg-primary/10 text-primary border-primary/20",
};

const roleColors: Record<string, string> = {
  platform_admin: "bg-destructive/10 text-destructive border-destructive/20",
  company_admin: "bg-primary/10 text-primary border-primary/20",
  manager: "bg-info/10 text-info border-info/20",
  employee: "bg-muted text-muted-foreground",
  viewer: "bg-muted text-muted-foreground",
};

export default function Admin() {
  const { tenant, hasRole, user } = useAuth();
  const isPlatformAdmin = hasRole("platform_admin");
  const assignableRoles = isPlatformAdmin ? ALL_ROLES : TENANT_ASSIGNABLE_ROLES;
  const [removingRole, setRemovingRole] = useState<{ id: string; role: AppRole; userId: string; name: string } | null>(null);
  const queryClient = useQueryClient();
  const [upgradingPlan, setUpgradingPlan] = useState<PlanTier | null>(null);
  // Deep-link support: /admin?tab=billing lands on the Plan tab (e.g. the
  // App Store "Upgrade" buttons route here). Falls back to the Users tab.
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get("tab") || "users";

  // Every organisation, for a platform admin (Q06): the tenants table lets a login read only its own, so the list
  // comes from platform_list_tenants (20261225094900), which re-checks platform_admin on the server.
  const { data: tenants, error: tenantsError } = useQuery({
    queryKey: ["admin-tenants"],
    queryFn: listPlatformTenants,
    enabled: isPlatformAdmin,
  });
  // Setting an organisation's plan from its row: the chosen plan waits in pendingPlan for the confirmation dialog;
  // platform_set_tenant_plan re-checks platform_admin, refuses an organisation billed through Stripe and audits it.
  const [pendingPlan, setPendingPlan] = useState<{ org: PlatformTenantRow; plan: PlanTier } | null>(null);
  const [settingPlanFor, setSettingPlanFor] = useState<string | null>(null);
  const confirmPlanChange = async (org: PlatformTenantRow, plan: PlanTier) => {
    setSettingPlanFor(org.id);
    const res = await setOrganisationPlan(org, plan);
    setSettingPlanFor(null);
    // The list may be stale (another operator, or a Stripe sync): refresh it whatever the answer.
    if (!res.ok) { toast.error(res.message); queryClient.invalidateQueries({ queryKey: ["admin-tenants"] }); return; }
    if (!res.changed) { toast.info(`${org.name} is already on ${TIER_CONFIGS[plan].name}`); queryClient.invalidateQueries({ queryKey: ["admin-tenants"] }); return; }
    toast.success(`${org.name} is now on ${TIER_CONFIGS[plan].name}`);
    // The signed-in organisation's plan lives in AuthContext state, which only a reload refreshes (as the Plan tab does).
    if (org.id === tenant?.id) { window.location.reload(); return; }
    queryClient.invalidateQueries({ queryKey: ["admin-tenants"] });
  };

  const { data: users, error: usersError } = useQuery({
    queryKey: ["admin-users", tenant?.id],
    queryFn: async () => {
      if (!tenant?.id) return [];
      const { data: profiles, error: profilesError } = await supabase.from("profiles").select("*").eq("tenant_id", tenant.id);
      if (profilesError) throw profilesError;
      if (!profiles) return [];
      const userIds = profiles.map((p) => p.id);
      const { data: roles, error: rolesError } = await supabase.from("user_roles").select("*").in("user_id", userIds);
      if (rolesError) throw rolesError;
      return profiles.map((p) => ({
        ...p,
        roles: (roles || []).filter((r) => r.user_id === p.id).map((r) => ({ id: r.id, role: r.role })),
      }));
    },
    enabled: !!tenant?.id,
  });

  const { data: enabledModules } = useQuery({
    queryKey: ["admin-modules", tenant?.id],
    queryFn: async () => {
      if (!tenant?.id) return [];
      const { data, error } = await supabase.from("tenant_modules").select("*").eq("tenant_id", tenant.id);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant?.id,
  });

  const { data: workflowCount } = useQuery({
    queryKey: ["admin-workflows", tenant?.id],
    queryFn: async () => {
      if (!tenant?.id) return 0;
      const { count, error } = await supabase.from("workflows").select("*", { count: "exact", head: true }).eq("tenant_id", tenant.id);
      if (error) throw error;
      return count || 0;
    },
    enabled: !!tenant?.id,
  });

  // Roles change only through the audited definer RPCs (20261029130000): signed-in users have no direct
  // write on user_roles any more. The server keeps the old policies' authority and also refuses an
  // auditor login (read-only for good), a staff role for a login with no organisation, and the last
  // company admin's removal; each refusal arrives as a code that user-roles.ts puts into words. A
  // change is reported only when the RPC confirms it (granted / revoked), or that it was already so.
  const addRoleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: AppRole }) => grantUserRole(userId, role),
    onSuccess: ({ already }, { role }) => {
      queryClient.invalidateQueries({ queryKey: ["admin-users"] });
      if (already) toast.info(`They already have the ${role} role.`);
      else toast.success("Role added");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const removeRoleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: AppRole }) => revokeUserRole(userId, role),
    onSuccess: ({ missing }, { role }) => {
      queryClient.invalidateQueries({ queryKey: ["admin-users"] });
      if (missing) toast.info(`They no longer had the ${role} role.`);
      else toast.success("Role removed");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const enabledModuleIds = new Set((enabledModules || []).filter((m) => m.is_enabled).map((m) => m.module_id));

const AUDIT_PAGE_SIZE = 15;

function AuditLogViewer({ tenantId }: { tenantId?: string }) {
  const [page, setPage] = useState(0);
  const [entityFilter, setEntityFilter] = useState<string>("all");

  const { data: auditLogs, isLoading, error: auditError } = useQuery({
    queryKey: ["admin-audit-logs", tenantId, page],
    queryFn: async () => {
      if (!tenantId) return [];
      const { data, error } = await dbUntyped
        .from("audit_logs")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .range(page * AUDIT_PAGE_SIZE, (page + 1) * AUDIT_PAGE_SIZE - 1);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  const filtered = useMemo(() => {
    if (!auditLogs) return [];
    if (entityFilter === "all") return auditLogs;
    return auditLogs.filter((l: any) => l.entity_type === entityFilter);
  }, [auditLogs, entityFilter]);

  const entityTypes = useMemo(() => {
    if (!auditLogs) return [];
    return [...new Set(auditLogs.map((l: any) => l.entity_type))];
  }, [auditLogs]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <ScrollText className="h-4 w-4" /> Audit Trail
          </CardTitle>
          <Select value={entityFilter} onValueChange={setEntityFilter}>
            <SelectTrigger className="h-8 w-40 text-xs">
              <SelectValue placeholder="All entities" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All entities</SelectItem>
              {entityTypes.map((t: string) => (
                <SelectItem key={t} value={t} className="text-xs">{t}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent>
        {auditError ? (
          <QueryError what="the audit trail" error={auditError} />
        ) : isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : filtered.length === 0 ? (
          <p className="text-center text-sm text-muted-foreground py-8">No audit entries found.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Action</TableHead>
                <TableHead>Entity</TableHead>
                <TableHead>Entity ID</TableHead>
                <TableHead>Time</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((log: any) => (
                <TableRow key={log.id}>
                  <TableCell><Badge variant="outline" className="text-[10px]">{log.action}</Badge></TableCell>
                  <TableCell className="text-sm font-medium">{log.entity_type}</TableCell>
                  <TableCell className="text-sm text-muted-foreground font-mono">{log.entity_id ? log.entity_id.slice(0, 8) : "—"}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{new Date(log.created_at).toLocaleString()}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <div className="flex items-center justify-between mt-4">
          <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
            <ChevronLeft className="h-4 w-4 mr-1" /> Previous
          </Button>
          <span className="text-xs text-muted-foreground">Page {page + 1}</span>
          <Button variant="outline" size="sm" disabled={(auditLogs?.length || 0) < AUDIT_PAGE_SIZE} onClick={() => setPage((p) => p + 1)}>
            Next <ChevronRight className="h-4 w-4 ml-1" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}



  return (
    <div className="space-y-6">
      <div className="module-header">
        <div>
          <h1 className="text-2xl font-bold">Platform Admin</h1>
          <p className="text-muted-foreground text-sm mt-1">Manage tenants, modules, users & roles</p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard title="Total Tenants" value={isPlatformAdmin ? (tenantsError ? "—" : String(tenants?.length || 0)) : "1"} icon={Building2} />
        <KpiCard title="Users" value={usersError ? "—" : String(users?.length || 0)} icon={Users} />
        <KpiCard title="Active Modules" value={String(enabledModuleIds.size)} icon={Package} />
        <KpiCard title="Workflows" value={String(workflowCount || 0)} icon={Activity} />
      </div>

      <Tabs defaultValue={initialTab}>
        <TabsList>
          {isPlatformAdmin && <TabsTrigger value="tenants">Tenants</TabsTrigger>}
          <TabsTrigger value="users">Users & Roles</TabsTrigger>
          <TabsTrigger value="permissions">Permissions</TabsTrigger>
          <TabsTrigger value="modules">Modules</TabsTrigger>
          <TabsTrigger value="audit">Audit Log</TabsTrigger>
          <TabsTrigger value="auditors">Auditors</TabsTrigger>
          <TabsTrigger value="fairness">Fairness</TabsTrigger>
          <TabsTrigger value="registration">Registration</TabsTrigger>
          <TabsTrigger value="billing">Plan</TabsTrigger>
          <TabsTrigger value="proda">PRODA</TabsTrigger>
          {isPlatformAdmin && <TabsTrigger value="launch">Launch Checklist</TabsTrigger>}
        </TabsList>

        {isPlatformAdmin && (
          <TabsContent value="tenants" className="mt-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-semibold">Company Tenants</CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Company</TableHead>
                      <TableHead>Slug</TableHead>
                      <TableHead>Plan</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Created</TableHead>
                      <TableHead>Set plan</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {tenantsError && (
                      <TableRow><TableCell colSpan={6}><QueryError compact what="tenants" error={tenantsError} /></TableCell></TableRow>
                    )}
                    {!tenantsError && tenants && tenants.length === 0 && (
                      <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">No tenants yet</TableCell></TableRow>
                    )}
                    {(tenants || []).map((t) => (
                      <TableRow key={t.id}>
                        <TableCell className="font-medium">{t.name}</TableCell>
                        <TableCell className="text-muted-foreground">{t.slug}</TableCell>
                        <TableCell><Badge variant="outline" className={planColors[t.plan]}>{TIER_CONFIGS[t.plan]?.name ?? t.plan}</Badge></TableCell>
                        <TableCell>
                          <Badge variant="outline" className={t.is_active ? "bg-success/10 text-success border-success/20" : "bg-destructive/10 text-destructive"}>
                            {t.org_status && t.org_status !== "active" ? t.org_status.replace(/_/g, " ") : t.is_active ? "Active" : "Inactive"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-muted-foreground text-sm">{new Date(t.created_at).toLocaleDateString()}</TableCell>
                        <TableCell>
                          {t.stripe_billed ? (
                            <span className="text-sm text-muted-foreground">
                              Plan follows Stripe: <Link className="underline" to="/admin/tenant-billing">Tenant billing</Link>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-2">
                              <select
                                aria-label={`Plan for ${t.name}`}
                                className="h-8 rounded-md border bg-background px-2 text-sm"
                                value={t.plan}
                                disabled={settingPlanFor === t.id}
                                onChange={(e) => { if (e.target.value !== t.plan) setPendingPlan({ org: t, plan: e.target.value as PlanTier }); }}
                              >
                                {(["free", "starter", "professional", "business", "enterprise"] as const).map((p) => (
                                  <option key={p} value={p}>{TIER_CONFIGS[p].name}</option>
                                ))}
                              </select>
                              {settingPlanFor === t.id && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Setting plan" />}
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>
        )}

        <TabsContent value="users" className="mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold">Users & Role Management</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Current Roles</TableHead>
                    <TableHead>Add Role</TableHead>
                    <TableHead>Joined</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {usersError && (
                    <TableRow><TableCell colSpan={4}><QueryError compact what="users" error={usersError} /></TableCell></TableRow>
                  )}
                  {!usersError && users && users.length === 0 && (
                    <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">No users yet</TableCell></TableRow>
                  )}
                  {(users || []).map((u) => {
                    const existingRoles = u.roles.map((r: { role: string }) => r.role);
                    // An auditor login can hold no other role (the server refuses it), so offer none. A
                    // login marked as an auditor whose role row is gone still shows the picker; the
                    // server's refusal is shown in words.
                    const isAuditorLogin = existingRoles.includes("auditor");
                    const availableRoles = isAuditorLogin ? [] : assignableRoles.filter((r) => !existingRoles.includes(r));
                    return (
                      <TableRow key={u.id}>
                        <TableCell className="font-medium">{u.full_name || "Unnamed"}</TableCell>
                        <TableCell>
                          <div className="flex gap-1 flex-wrap">
                            {u.roles.length > 0 ? u.roles.map((r: { id: string; role: string }) => (
                              <Badge key={r.id} variant="outline" className={`text-[10px] gap-1 ${roleColors[r.role] || ""}`}>
                                {r.role}
                                <button
                                  type="button"
                                  aria-label={`Remove ${r.role} role from ${u.full_name || "user"}`}
                                  disabled={removeRoleMutation.isPending || (r.role === "platform_admin" && !isPlatformAdmin)}
                                  onClick={() => {
                                    if (r.role === "company_admin") {
                                      const admins = (users || []).filter((x) => x.roles.some((xr: { role: string }) => xr.role === "company_admin")).length;
                                      if (admins <= 1) {
                                        toast.error("This is the organisation's only company admin. Make someone else a company admin first.");
                                        return;
                                      }
                                    }
                                    setRemovingRole({ id: r.id, role: r.role as AppRole, userId: u.id, name: u.full_name || "this user" });
                                  }}
                                  className="ml-0.5 hover:text-destructive disabled:opacity-40"
                                >
                                  ×
                                </button>
                              </Badge>
                            )) : (
                              <span className="text-xs text-muted-foreground">No roles</span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          {isAuditorLogin && (
                            <span className="text-xs text-muted-foreground">Auditor login — can't hold other roles</span>
                          )}
                          {availableRoles.length > 0 && (
                            // Controlled at "" so the picker goes back to its placeholder: a refused grant
                            // must not leave the role showing as if it had been added.
                            <Select
                              value=""
                              disabled={addRoleMutation.isPending}
                              onValueChange={(role) => addRoleMutation.mutate({ userId: u.id, role: role as AppRole })}
                            >
                              <SelectTrigger className="h-8 w-36 text-xs">
                                <SelectValue placeholder="Add role..." />
                              </SelectTrigger>
                              <SelectContent>
                                {availableRoles.map((r) => (
                                  <SelectItem key={r} value={r} className="text-xs">{r}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                        </TableCell>
                        <TableCell className="text-muted-foreground text-sm">{new Date(u.created_at).toLocaleDateString()}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="permissions" className="mt-4">
          <PermissionsMatrix tenantId={tenant?.id} />
        </TabsContent>

        <TabsContent value="modules" className="mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold">Module Registry</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {MODULE_REGISTRY.map((mod) => (
                  <div key={mod.id} className="flex items-center gap-3 p-3 rounded-lg border hover:bg-muted/50 transition-colors">
                    <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                      <mod.icon className="h-5 w-5 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium">{mod.name}</p>
                        {mod.isPaid && <Badge variant="outline" className="text-[10px] h-4 bg-warning/10 text-warning-emphasis border-warning/20">Paid</Badge>}
                      </div>
                      <p className="text-xs text-muted-foreground truncate">{mod.description}</p>
                    </div>
                    <Badge variant="outline" className={`text-[10px] shrink-0 ${enabledModuleIds.has(mod.id) ? "bg-success/10 text-success border-success/20" : "bg-muted text-muted-foreground"}`}>
                      {enabledModuleIds.has(mod.id) ? "Active" : "Off"}
                    </Badge>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="billing" className="mt-4">
          <div className="mb-4 space-y-1">
            <p className="text-sm text-muted-foreground">Current plan: <Badge variant="outline" className={planColors[tenant?.plan || "free"]}>{tenant?.plan || "free"}</Badge></p>
            {/* This tab used to write tenants.plan straight from the client, so a company admin
                could grant themselves Enterprise — and the plan→modules sync trigger would then
                enable every premium module — without paying. Plan changes now go through Stripe
                (the payments-webhook sets the plan server-side); platform staff can still override
                via platform_set_tenant_plan (audited; refused while Stripe bills the organisation). A DB trigger
                enforces this even if this UI regresses. */}
            <p className="text-sm text-muted-foreground">
              {isPlatformAdmin
                ? "Platform staff: you can set this tenant's plan directly. Customer-initiated changes go through Stripe checkout."
                : "Plans are changed through billing — subscribe or switch tiers in Settings → Subscription."}
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-6">
            {(["free", "starter", "professional", "business", "enterprise"] as const).map((planKey) => {
              const cfg = TIER_CONFIGS[planKey];
              const isCurrent = (tenant?.plan || "free") === planKey;
              return (
                <Card key={planKey} className={`relative ${cfg.highlighted ? "border-primary shadow-lg" : ""} ${isCurrent ? "ring-2 ring-primary" : ""}`}>
                  {isCurrent && <Badge className="absolute -top-2 left-4 bg-primary text-primary-foreground">Current</Badge>}
                  <CardHeader>
                    <CardTitle>{cfg.name}</CardTitle>
                    <CardDescription>{cfg.description}</CardDescription>
                    <div className="mt-2">
                      <span className="text-3xl font-bold">{cfg.price}</span>
                      <span className="text-muted-foreground">{cfg.price === "Custom" ? ` · ${cfg.period}` : `/${cfg.period}`}</span>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <ul className="space-y-2 text-sm">
                      {cfg.features.map((f) => (
                        <li key={f} className="flex items-start gap-2">
                          <span className="text-primary mt-0.5">✓</span>
                          <span>{f}</span>
                        </li>
                      ))}
                    </ul>
                    {/* Platform staff override — goes through the definer RPC, which re-checks
                        platform_admin server-side. The tenants UPDATE policy is own-tenant-only,
                        so the RPC is also what makes cross-tenant administration possible. */}
                    {!isCurrent && isPlatformAdmin && (
                      <Button
                        className="w-full"
                        variant={cfg.highlighted ? "default" : "outline"}
                        disabled={upgradingPlan !== null}
                        onClick={async () => {
                          if (!tenant?.id) return;
                          setUpgradingPlan(planKey);
                          const res = await setOrganisationPlan({ id: tenant.id, name: "This organisation" }, planKey);
                          setUpgradingPlan(null);
                          if (!res.ok) { toast.error(res.message); return; }
                          if (!res.changed) { toast.info(`Already on ${cfg.name}`); return; }
                          toast.success(`Plan set to ${cfg.name}`);
                          queryClient.invalidateQueries({ queryKey: ["tenant"] });
                          window.location.reload();
                        }}
                      >
                        {upgradingPlan === planKey ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                        Set to {cfg.name}
                      </Button>
                    )}
                    {/* Customers go to the real billing path. Enterprise is sales-gated. */}
                    {!isCurrent && !isPlatformAdmin && (
                      <Button className="w-full" variant={cfg.highlighted ? "default" : "outline"} asChild>
                        {planKey === "enterprise" ? (
                          <a href="mailto:hello@prtcas.com.au?subject=Enterprise%20plan%20enquiry">Contact sales</a>
                        ) : (
                          <Link to="/settings/subscription">
                            {planKey === "free" ? "Manage billing" : `Subscribe to ${cfg.name}`}
                          </Link>
                        )}
                      </Button>
                    )}
                    {isCurrent && (
                      <Button className="w-full" variant="outline" disabled>
                        Current Plan
                      </Button>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </TabsContent>

        <TabsContent value="audit" className="mt-4">
          <AuditLogViewer tenantId={tenant?.id} />
        </TabsContent>

        <TabsContent value="auditors" className="mt-4">
          <AuditorAssignmentManager />
        </TabsContent>

        <TabsContent value="fairness" className="mt-4 space-y-4">
          <FairnessOverviewPanel />
          <ScAuditQueuePanel />
          <DisclosureRegisterPanel />
        </TabsContent>

        <TabsContent value="registration" className="mt-4 space-y-4">
          {/* BR-1: a PRTCAS subcontractor's workspace leaves PRTCAS here (renders nothing elsewhere), and
              PRTCAS staff see the requests. */}
          <SubcontractorTransitionPanel />
          <SubcontractorTransitionsQueue />
          {/* Own-tenant declaration + (for platform staff) the pending-verification queue. */}
          <TenantRegistrationPanel />
          {/* BR-1: any organisation can add a care-provider subcontractor; PRTCAS holds and onboards it. */}
          <ReferSubcontractorCard />
          {/* Platform-only: register load state, the declaration funnel, and source configuration.
              Renders null for company admins. */}
          <RegistrationWorkflowPanel />
        </TabsContent>

        <TabsContent value="proda" className="mt-4">
          <ProdaSetupPanel />
        </TabsContent>

        <TabsContent value="launch" className="mt-4">
          <ProductionLaunchChecklist />
        </TabsContent>
      </Tabs>

      <ConfirmActionDialog
        open={!!pendingPlan}
        onOpenChange={(o) => { if (!o) setPendingPlan(null); }}
        title={pendingPlan ? `Set ${pendingPlan.org.name} to ${TIER_CONFIGS[pendingPlan.plan].name}?` : ""}
        description={pendingPlan ? (
          <>
            <p>
              {pendingPlan.org.name} moves from {TIER_CONFIGS[pendingPlan.org.plan]?.name ?? pendingPlan.org.plan} to{" "}
              {TIER_CONFIGS[pendingPlan.plan].name}: the modules they can use change with it. The change is recorded in
              their audit log.
            </p>
            {planChangeWarnings(pendingPlan.org, pendingPlan.plan).map((w) => <p key={w} className="text-warning-emphasis">{w}</p>)}
          </>
        ) : null}
        confirmLabel="Set plan"
        onConfirm={() => { if (pendingPlan) void confirmPlanChange(pendingPlan.org, pendingPlan.plan); setPendingPlan(null); }}
      />

      <ConfirmActionDialog
        open={!!removingRole}
        onOpenChange={(o) => { if (!o) setRemovingRole(null); }}
        title={`Remove the ${removingRole?.role ?? ""} role?`}
        description={removingRole ? (
          <>
            <p>{removingRole.userId === user?.id ? "You are removing your own" : `${removingRole.name} will lose the`} <strong>{removingRole.role}</strong> role.</p>
            {removingRole.userId === user?.id && ["company_admin", "platform_admin"].includes(removingRole.role) && (
              <p className="text-destructive">You will lose access to this Admin page immediately.</p>
            )}
          </>
        ) : null}
        confirmLabel="Remove role"
        destructive
        onConfirm={() => { if (removingRole) removeRoleMutation.mutate({ userId: removingRole.userId, role: removingRole.role }); setRemovingRole(null); }}
      />
    </div>
  );
}

function ProductionLaunchChecklist() {
  const appUrl = import.meta.env.VITE_APP_URL || "";
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || "";

  const checks = [
    {
      category: "Event Bus",
      items: [
        {
          label: "DB trigger reattached on system_events",
          detail: "Migration 20260428000001 adds system_events_dispatch_agent trigger. Verify by inserting a test event and checking status → 'processed' within 60s.",
          status: "verify",
        },
        {
          label: "Stale pending events archived",
          detail: "Migration backfills events older than 5 min to 'archived'. Check system health dashboard for pending_events_1h = 0.",
          status: "verify",
        },
      ],
    },
    {
      category: "Security",
      items: [
        {
          label: "Internal RPCs revoked from anon/authenticated",
          detail: "Migration revokes EXECUTE on ~25 internal SECURITY DEFINER functions. Run Supabase linter — target < 5 warnings.",
          status: "verify",
        },
        {
          label: "Avatars bucket restricted to authenticated users",
          detail: "Migration sets avatars bucket to private and adds authenticated-only SELECT policy.",
          status: "verify",
        },
        {
          label: "Rate limiting active on public edge functions",
          detail: "family-portal-data (20/min) and family-verify (10/min) now call check_public_rate_limit via service_role.",
          status: "verify",
        },
      ],
    },
    {
      category: "Auth Hardening",
      items: [
        {
          label: "HIBP (leaked password) check enabled",
          detail: "Go to Supabase Dashboard → Auth → Passwords → enable 'Check against HaveIBeenPwned database'.",
          status: appUrl ? "manual" : "action",
          action: `${supabaseUrl.replace("supabase.co", "supabase.com")}/project/_/auth/providers`,
          actionLabel: "Open Auth Settings",
        },
        {
          label: "Email confirmation enabled",
          detail: "Supabase Dashboard → Auth → Email → ensure 'Confirm email' is ON.",
          status: "manual",
        },
        {
          label: "VITE_APP_URL set to production domain",
          detail: `Current value: "${appUrl || "⚠ NOT SET — auth redirect emails will use localhost"}". Set in your deployment environment variables.`,
          status: appUrl.startsWith("https://") ? "done" : "action",
        },
        {
          label: "Google OAuth consent screen published",
          detail: "If using Google sign-in, ensure the OAuth consent screen is in 'Production' mode (not Testing). Testing mode limits to 100 users.",
          status: "manual",
        },
        {
          label: "Password reset flow tested end-to-end",
          detail: "Send a password reset email and verify the link lands on /reset-password (not localhost or a preview URL).",
          status: "manual",
        },
      ],
    },
    {
      category: "Billing Integrity",
      items: [
        {
          label: "Orphan invoices cancelled",
          detail: "Migration cancels invoices with source_id IS NULL and adds CHECK constraint for future rows. Verify in system health: orphan_invoices = 0.",
          status: "verify",
        },
      ],
    },
    {
      category: "Email Deliverability",
      items: [
        {
          label: "Custom SMTP domain DNS verified",
          detail: "Check notify.prtcas.com.au (or your sender domain) DNS status in Supabase Dashboard → Auth → SMTP.",
          status: "manual",
        },
        {
          label: "Test auth email sent and received in inbox",
          detail: "Send a password reset to a real mailbox. Verify it arrives (not spam) and the link works.",
          status: "manual",
        },
      ],
    },
    {
      category: "Smoke Test",
      items: [
        {
          label: "Cold onboarding: signup → confirm → dashboard",
          detail: "Sign up a fresh email, confirm via link, verify tenant + profile + modules provisioned.",
          status: "manual",
        },
        {
          label: "Worker: add client → roster shift → check-in → invoice",
          detail: "Full shift lifecycle: create client, assign worker, roster shift, worker checks in, completes wizard, invoice auto-generates.",
          status: "manual",
        },
        {
          label: "Payroll run: shifts → SCHADS rates → payslip",
          detail: "Run payroll for a period with at least one completed shift. Verify SCHADS rates applied and payslip generated.",
          status: "manual",
        },
        {
          label: "NDIS claim: shift → claim → Bulk Claim CSV",
          detail: "Verify a completed NDIS-funded shift produces a draft claim that exports in the Bulk Claim CSV (direct PRODA lodgement needs vendor registration and is not wired).",
          status: "manual",
        },
      ],
    },
  ];

  const statusConfig = {
    done: { label: "Done", color: "bg-success/15 text-success", dot: "bg-success" },
    verify: { label: "Verify in DB", color: "bg-info/15 text-info", dot: "bg-info" },
    manual: { label: "Manual step", color: "bg-warning/15 text-warning-emphasis", dot: "bg-warning" },
    action: { label: "Action needed", color: "bg-destructive/15 text-destructive", dot: "bg-destructive" },
  } as const;

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h2 className="text-lg font-semibold">Production Launch Checklist</h2>
        <p className="text-sm text-muted-foreground mt-1">Work through each item before going live. All "Verify in DB" items are handled by migration 20260428000001_protectorcare_production_hardening.</p>
      </div>
      {checks.map((section) => (
        <Card key={section.category}>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{section.category}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {section.items.map((item, i) => {
              const cfg = statusConfig[item.status as keyof typeof statusConfig] ?? statusConfig.manual;
              return (
                <div key={i} className="flex gap-3 p-3 rounded-lg border bg-muted/30">
                  <div className={`mt-1.5 h-2 w-2 rounded-full flex-shrink-0 ${cfg.dot}`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2 flex-wrap">
                      <p className="text-sm font-medium">{item.label}</p>
                      <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full flex-shrink-0 ${cfg.color}`}>{cfg.label}</span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{item.detail}</p>
                    {"action" in item && item.action && (
                      <a href={item.action} target="_blank" rel="noopener noreferrer"
                        className="mt-2 inline-flex items-center text-xs text-primary hover:underline font-medium">
                        {(item as any).actionLabel ?? "Open →"}
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
