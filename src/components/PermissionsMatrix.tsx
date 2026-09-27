import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2, ShieldCheck } from "lucide-react";
import { reportSaveError, reportSaveSuccess } from "@/lib/form-feedback";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

const ALL_ROLES = ["platform_admin", "company_admin", "manager", "employee", "viewer"] as const;
const ROLE_LABELS: Record<string, string> = {
  platform_admin: "Platform Admin",
  company_admin: "Company Admin",
  manager: "Manager",
  employee: "Employee",
  viewer: "Viewer",
};

interface Permission { id: string; module: string; action: string; description: string | null; }
interface RolePermission { id: string; role: string; permission_id: string; }

export function PermissionsMatrix({ tenantId }: { tenantId?: string }) {
  const queryClient = useQueryClient();

  const { data: permissions = [], isLoading: loadingPerms } = useQuery({
    queryKey: ["permissions"],
    queryFn: async () => {
      const { data, error } = await supabase.from("permissions").select("*").order("module").order("action");
      if (error) throw error;
      return data as Permission[];
    },
  });

  const { data: rolePerms = [], isLoading: loadingRP } = useQuery({
    queryKey: ["role_permissions", tenantId],
    queryFn: async () => {
      if (!tenantId) return [];
      const { data, error } = await supabase.from("role_permissions").select("*").eq("tenant_id", tenantId);
      if (error) throw error;
      return data as RolePermission[];
    },
    enabled: !!tenantId,
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ role, permissionId, enabled }: { role: string; permissionId: string; enabled: boolean }) => {
      if (!tenantId) throw new Error("No tenant");
      if (enabled) {
        await insertMutation("role_permissions", {
          tenant_id: tenantId, role: role as any, permission_id: permissionId,
        });
      } else {
        const existing = rolePerms.find(rp => rp.role === role && rp.permission_id === permissionId);
        if (existing) {
          await migrateMutation("role_permissions", "delete", {}, { id: existing.id });
        }
      }
    },
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["role_permissions"] });
      reportSaveSuccess("Permission", vars.enabled ? "granted" : "revoked");
    },
    onError: (e, vars) => reportSaveError(e, { entity: "permission", verb: vars.enabled ? "grant" : "revoke" }),
  });

  const modules = [...new Set(permissions.map(p => p.module))];
  const hasPermission = (role: string, permId: string) => rolePerms.some(rp => rp.role === role && rp.permission_id === permId);

  if (loadingPerms || loadingRP) return <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <ShieldCheck className="h-4 w-4" /> Permissions Matrix
        </CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {modules.map(mod => {
          const modPerms = permissions.filter(p => p.module === mod);
          return (
            <div key={mod} className="mb-6">
              <h4 className="text-sm font-semibold capitalize mb-2">{mod}</h4>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="text-left py-1.5 pr-4 text-muted-foreground font-medium">Action</th>
                    {ALL_ROLES.map(r => (
                      <th key={r} className="text-center py-1.5 px-2 text-muted-foreground font-medium text-xs">{ROLE_LABELS[r]}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {modPerms.map(perm => (
                    <tr key={perm.id} className="border-b border-dashed">
                      <td className="py-1.5 pr-4 capitalize">{perm.action}</td>
                      {ALL_ROLES.map(role => (
                        <td key={role} className="text-center py-1.5 px-2">
                          <Checkbox
                            checked={hasPermission(role, perm.id)}
                            onCheckedChange={(checked) => toggleMutation.mutate({ role, permissionId: perm.id, enabled: !!checked })}
                            disabled={toggleMutation.isPending}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
