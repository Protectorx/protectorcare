import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, ChevronRight, Loader2, ListChecks } from "lucide-react";
import { dbRpc } from "@/integrations/supabase/db";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { RegistrationGroupsCard } from "./RegistrationGroupsCard";
import type { TenantRegistrationGroup } from "@/lib/registration-groups";

interface Row {
  tenant_id: string;
  tenant_name: string;
  registration_number: string | null;
  verified_at: string;
  groups: TenantRegistrationGroup[];
}

/**
 * Protector & Care only: every organisation with a verified NDIS registration and the registration
 * groups on record for it (list_ndis_registration_groups), the ones with none first. From 1 Jan 2027 an
 * organisation is capped at the unregistered limits for any support whose group is not recorded, so
 * this is where they are recorded (from the NDIS Commission certificate) for any organisation.
 */
export function RegistrationGroupsAdmin() {
  const [open, setOpen] = useState<string | null>(null);
  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["tenant_registration_groups", "overview"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Row[]>("list_ndis_registration_groups");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const missing = rows.filter((r) => r.groups.length === 0).length;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <ListChecks className="h-4 w-4" /> NDIS registration groups by organisation
          {missing > 0 && <Badge variant="outline" className="bg-warning/10 text-warning-emphasis border-warning/20">{missing} with none recorded</Badge>}
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Every organisation with a verified NDIS registration. From 1 January 2027 a support whose registration group
          is not recorded here is capped at the unregistered price limit. Record each organisation&apos;s groups from
          its NDIS Commission certificate.
        </p>
      </CardHeader>
      <CardContent className="space-y-2">
        {isLoading ? (
          <div className="flex justify-center py-4"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : error ? (
          <p className="text-sm text-destructive">Couldn&apos;t load the organisations. Refresh to retry.</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No organisation has a verified NDIS registration.</p>
        ) : rows.map((r) => (
          <div key={r.tenant_id} className="rounded-md border">
            <Button variant="ghost" className="w-full justify-between h-auto px-3 py-2"
              aria-expanded={open === r.tenant_id}
              onClick={() => setOpen((o) => (o === r.tenant_id ? null : r.tenant_id))}>
              <span className="flex items-center gap-2 text-left">
                {open === r.tenant_id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                <span className="text-sm font-medium">{r.tenant_name}</span>
                {r.registration_number && <span className="text-xs text-muted-foreground font-mono">{r.registration_number}</span>}
              </span>
              {r.groups.length === 0 ? (
                <span className="flex items-center gap-1 text-xs text-warning-emphasis"><AlertTriangle className="h-3 w-3" /> No groups recorded</span>
              ) : (
                <span className="text-xs text-muted-foreground font-mono">{[...new Set(r.groups.map((g) => g.registration_group))].join(" ")}</span>
              )}
            </Button>
            {open === r.tenant_id && (
              <div className="border-t p-2">
                <RegistrationGroupsCard tenantId={r.tenant_id} canEdit />
              </div>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
