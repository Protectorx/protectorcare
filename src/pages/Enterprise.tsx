import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { QueryError } from "@/components/QueryError";
import { dbRpc } from "@/integrations/supabase/db";
import { postureItems, type Posture } from "@/lib/security-posture";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { isDemo, DEMO_DELETED_COUNTS } from "@/lib/demo-data";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { KpiCard } from "@/components/KpiCard";
import { Shield, Archive, FileCheck, Users, Loader2 } from "lucide-react";
import { dbUntyped } from "@/integrations/supabase/db";
import { ModuleHeader } from "@/components/ModuleHeader";

const MODULE_PERMISSIONS = [
  { module: "CRM", fields: ["contact.email", "contact.phone", "deal.value"], roles: ["company_admin", "manager"] },
  { module: "Finance", fields: ["invoice.total", "payment.amount", "invoice.notes"], roles: ["company_admin"] },
  { module: "HR", fields: ["employee.salary", "employee.phone", "leave.reason"], roles: ["company_admin", "manager"] },
  { module: "Inventory", fields: ["product.cost", "product.price", "stock_qty"], roles: ["company_admin", "manager"] },
  { module: "Projects", fields: ["project.budget", "task.description"], roles: ["company_admin", "manager", "employee"] },
];

export default function Enterprise() {
  const { tenant } = useAuth();
  const demo = isDemo();

  const { data: dbDeletedCounts, isLoading, error: archivedError, refetch: refetchArchived, isFetching: archivedFetching } = useQuery({
    queryKey: ["enterprise-deleted", tenant?.id],
    queryFn: async () => {
      if (!tenant) return { contacts: 0, deals: 0, products: 0, projects: 0, employees: 0 };
      const [contacts, deals, products, projects, employees] = await Promise.all([
        dbUntyped.from("partners").select("*", { count: "exact", head: true }).not("deleted_at", "is", null),
        supabase.from("crm_deals").select("*", { count: "exact", head: true }).not("deleted_at", "is", null),
        supabase.from("products").select("*", { count: "exact", head: true }).not("deleted_at", "is", null),
        supabase.from("projects").select("*", { count: "exact", head: true }).not("deleted_at", "is", null),
        supabase.from("employees").select("*", { count: "exact", head: true }).not("deleted_at", "is", null),
      ]);
      for (const r of [contacts, deals, products, projects, employees]) if (r.error) throw r.error;
      return {
        contacts: contacts.count || 0,
        deals: deals.count || 0,
        products: products.count || 0,
        projects: projects.count || 0,
        employees: employees.count || 0,
      };
    },
    enabled: !!tenant && !demo,
  });

  const deletedCounts = demo ? DEMO_DELETED_COUNTS : dbDeletedCounts;
  // Real posture of this tenant (tenant_security_posture) — replaces a hard-coded checklist.
  const posture = useQuery({
    queryKey: ["tenant_security_posture", tenant?.id],
    enabled: !!tenant && !demo,
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbRpc<Posture>("tenant_security_posture");
      if (error) throw new Error(error.message);
      return data!;
    },
  });
  const totalArchived = deletedCounts ? Object.values(deletedCounts).reduce((a, b) => a + b, 0) : 0;

  if (!demo && isLoading) {
    return <div className="flex justify-center py-20"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>;
  }

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="enterprise"
        title="Enterprise"
        description="Compliance, archival policies & field-level permissions"
        actions={<Badge variant="outline" className="bg-primary/10 text-primary border-primary/20">Enterprise Plan</Badge>}
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard title="Archived Records" value={archivedError ? "—" : String(totalArchived)} icon={Archive} />
        <KpiCard title="Permission Rules" value={String(MODULE_PERMISSIONS.length)} icon={Shield} />
        <KpiCard title="Protected Fields" value={String(MODULE_PERMISSIONS.reduce((a, m) => a + m.fields.length, 0))} icon={FileCheck} />
        <KpiCard title="Tenant Plan" value={tenant?.plan || "free"} icon={Users} />
      </div>

      <Tabs defaultValue="archive">
        <TabsList>
          <TabsTrigger value="archive">Soft-Delete & Archive</TabsTrigger>
          <TabsTrigger value="permissions">Field Permissions</TabsTrigger>
          <TabsTrigger value="compliance">Compliance</TabsTrigger>
        </TabsList>

        <TabsContent value="archive" className="mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Archived Records</CardTitle>
              <CardDescription>Records soft-deleted across modules. These can be restored by admins.</CardDescription>
            </CardHeader>
            <CardContent>
              {archivedError ? <QueryError what="archived record counts" error={archivedError} onRetry={() => void refetchArchived()} retrying={archivedFetching} /> : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Module</TableHead>
                    <TableHead>Archived Count</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[
                    { module: "Contacts", count: deletedCounts?.contacts || 0 },
                    { module: "Deals", count: deletedCounts?.deals || 0 },
                    { module: "Products", count: deletedCounts?.products || 0 },
                    { module: "Projects", count: deletedCounts?.projects || 0 },
                    { module: "Employees", count: deletedCounts?.employees || 0 },
                  ].map((row) => (
                    <TableRow key={row.module}>
                      <TableCell className="font-medium">{row.module}</TableCell>
                      <TableCell>{row.count}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className={row.count > 0 ? "bg-warning/10 text-warning-emphasis border-warning/20" : "bg-success/10 text-success border-success/20"}>
                          {row.count > 0 ? `${row.count} archived` : "Clean"}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>)}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="permissions" className="mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Field-Level Access Control</CardTitle>
              <CardDescription>
                Reference matrix of role-based field visibility. Sensitive PII (NDIS numbers, bank
                details) is already masked/encrypted at the database layer via RLS + column policies;
                this in-app editor for adjusting the matrix is on the roadmap and does not change
                enforcement yet.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Module</TableHead>
                    <TableHead>Protected Fields</TableHead>
                    <TableHead>Allowed Roles</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {MODULE_PERMISSIONS.map((mp) => (
                    <TableRow key={mp.module}>
                      <TableCell className="font-medium">{mp.module}</TableCell>
                      <TableCell>
                        <div className="flex gap-1 flex-wrap">
                          {mp.fields.map((f) => (
                            <Badge key={f} variant="outline" className="text-[10px] font-mono">{f}</Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-1 flex-wrap">
                          {mp.roles.map((r) => (
                            <Badge key={r} variant="outline" className="text-[10px]">{r}</Badge>
                          ))}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="compliance" className="mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Tenant Compliance Report</CardTitle>
              <CardDescription>
                Read live from this workspace. IP allowlists are not built; SSO is configured under Settings → SSO.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {posture.error ? <QueryError what="the compliance report" error={posture.error} onRetry={() => void posture.refetch()} retrying={posture.isFetching} />
                : !posture.data ? <p className="text-sm text-muted-foreground">{demo ? "Not available in the demo view." : "Loading…"}</p> : (
                <div className="space-y-4">
                  {postureItems(posture.data).map((item) => (
                    <div key={item.label} className="flex items-center justify-between gap-3 p-3 rounded-lg border">
                      <span className="text-sm font-medium">{item.label}</span>
                      <Badge variant="outline" className={item.ok ? "bg-success/10 text-success border-success/20" : "bg-warning/10 text-warning-emphasis border-warning/20"}>
                        {item.status}
                      </Badge>
                    </div>
                  ))}
                  <p className="text-xs text-muted-foreground">Checked {new Date(posture.data.checked_at).toLocaleString("en-AU")}.</p>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
