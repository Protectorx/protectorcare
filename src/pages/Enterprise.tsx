import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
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

  const { data: dbDeletedCounts, isLoading } = useQuery({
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
  const totalArchived = deletedCounts ? Object.values(deletedCounts).reduce((a, b) => a + b, 0) : 0;

  if (!demo && isLoading) {
    return <div className="flex justify-center py-20"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>;
  }

  return (
    <div className="space-y-6">
      <div className="module-header">
        <div>
          <h1 className="text-2xl font-bold">Enterprise</h1>
          <p className="text-muted-foreground text-sm mt-1">Compliance, archival policies & field-level permissions</p>
        </div>
        <Badge variant="outline" className="bg-primary/10 text-primary border-primary/20">Enterprise Plan</Badge>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard title="Archived Records" value={String(totalArchived)} icon={Archive} />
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
              </Table>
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
                Indicative security-posture snapshot (platform-wide defaults), not a live per-tenant
                scan. Use Monitoring + the Supabase advisors for real-time status.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                {[
                  { label: "Row-Level Security", status: "enabled", ok: true },
                  { label: "Audit Logging", status: "active", ok: true },
                  { label: "Data Encryption at Rest", status: "enabled", ok: true },
                  { label: "MFA Enforcement", status: "not enforced", ok: false },
                  { label: "Soft-Delete Policy", status: "enabled", ok: true },
                  { label: "API Key Rotation", status: "manual", ok: false },
                  { label: "Webhook Signing", status: "enabled", ok: true },
                ].map((item) => (
                  <div key={item.label} className="flex items-center justify-between p-3 rounded-lg border">
                    <span className="text-sm font-medium">{item.label}</span>
                    <Badge variant="outline" className={item.ok ? "bg-success/10 text-success border-success/20" : "bg-warning/10 text-warning-emphasis border-warning/20"}>
                      {item.status}
                    </Badge>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
