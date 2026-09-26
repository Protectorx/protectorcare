// Audit log — Desktop design → PRTCAS platform admin only. Immutable, hash-chained audit entries for
// any tenant, with a chain verification on demand (verify_audit_chain walks the hashes).
import { useEffect, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, Loading, TableEmpty } from "@/components/admin/design";
import { TenantPicker } from "@/components/admin/TenantPicker";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { rpcMessage } from "@/lib/admin-design";

type Entry = { id: string; created_at: string; actor: string; action: string; entity_type: string | null; chain_seq: number | null; entry_hash: string | null };

const when = (iso: string) => new Date(iso).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const shortHash = (h: string | null) => (h && h.length > 8 ? `${h.slice(0, 4)}…${h.slice(-4)}` : h ?? "unhashed");
const humanise = (a: string) => a.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export default function AuditLog() {
  const { tenantId } = useAuth();
  const [tenant, setTenant] = useState("");
  useEffect(() => { if (!tenant && tenantId) setTenant(tenantId); }, [tenant, tenantId]);

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["prtcas_audit_log", tenant],
    queryFn: async () => {
      const { data, error } = await dbRpc<Entry[]>("prtcas_audit_log", { _tenant: tenant, _limit: 200 });
      if (error) throw new Error(rpcMessage(error.message));
      return data ?? [];
    },
    enabled: !!tenant,
  });

  const verify = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<{ ok: boolean; checked: number; first_break_seq?: number | null; note?: string }>("verify_audit_chain", { _tenant: tenant, _last_n: 1000 });
      if (error) throw new Error(error.message);
      return data!;
    },
    onSuccess: (d) => d.ok
      ? toast.success(d.checked ? `Chain intact — last ${d.checked} entries verified.` : (d.note ?? "No hashed entries yet."))
      : toast.error(`Chain break detected at entry ${d.first_break_seq ?? "?"} — investigate before any export.`),
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-5">
      <Helmet><title>Audit log — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Audit log"
        description="Immutable, hash-chained. Entries can never be edited or deleted."
        actions={<>
          <TenantPicker value={tenant} onChange={setTenant} />
          <Button variant="outline" disabled={!tenant || verify.isPending} onClick={() => verify.mutate()}>Verify chain</Button>
        </>}
      />
      {isLoading ? <Loading /> : (
        <DesignTable cols={["When", "Actor", "Event", "Hash"]} empty={rows.length === 0 ? <TableEmpty>No audit entries for this tenant.</TableEmpty> : null}>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="whitespace-nowrap tabular-nums">{when(r.created_at)}</td>
              <td>{r.actor}</td>
              <td>{humanise(r.action)}{r.entity_type ? <span className="text-foreground/50"> · {r.entity_type.replace(/_/g, " ")}</span> : null}</td>
              <td><Tag tone="outline">{shortHash(r.entry_hash)}</Tag></td>
            </tr>
          ))}
        </DesignTable>
      )}
    </div>
  );
}
