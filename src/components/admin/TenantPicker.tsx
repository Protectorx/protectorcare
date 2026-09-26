// PRTCAS tenant picker (Audit log, Audit Reports). prtcas_tenants() refuses anyone else.
import { useQuery } from "@tanstack/react-query";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { dbRpc } from "@/integrations/supabase/db";
import { rpcMessage } from "@/lib/admin-design";

type TenantRow = { id: string; name: string; plan: string; is_platform: boolean };

// eslint-disable-next-line react-refresh/only-export-components
export function usePrtcasTenantList() {
  return useQuery({
    queryKey: ["prtcas_tenants"],
    queryFn: async () => {
      const { data, error } = await dbRpc<TenantRow[]>("prtcas_tenants");
      if (error) throw new Error(rpcMessage(error.message));
      return data ?? [];
    },
  });
}

export function TenantPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { data: tenants = [] } = usePrtcasTenantList();
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-64" aria-label="Tenant"><SelectValue placeholder="Choose a tenant" /></SelectTrigger>
      <SelectContent>
        {tenants.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}{t.is_platform ? " (PRTCAS)" : ""}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
