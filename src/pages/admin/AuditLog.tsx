// Audit log — Desktop design → PRTCAS platform admin only. Immutable, hash-chained audit entries for
// any tenant, with a chain verification on demand (verify_audit_chain walks the hashes).
import { orgDateOf, orgToday } from "@/lib/org-date";
import { useEffect, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, Loading, TableEmpty } from "@/components/admin/design";
import { TenantPicker, usePrtcasTenantList } from "@/components/admin/TenantPicker";
import { AuditExportButton, AuditExportStepUp } from "@/components/admin/AuditExportGate";
import { QueryError } from "@/components/QueryError";
import { Input } from "@/components/ui/input";
import { downloadCsv, toCsv } from "@/lib/csv";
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
  const { data: tenants = [] } = usePrtcasTenantList();
  const today = orgToday();
  const [from, setFrom] = useState(orgDateOf(Date.now() - 30 * 86400000));
  const [to, setTo] = useState(today);
  const slug = (tenants.find((t) => t.id === tenant)?.name ?? "tenant").toLowerCase().replace(/[^a-z0-9]+/g, "-");

  // Gated: consumes an approved audit export request (see AuditExportGate).
  const runExport = async (stamp: unknown[][]) => {
    type Row = { created_at: string; actor: string; action: string; entity_type: string | null; entity_id: string | null; chain_seq: number | null; entry_hash: string | null; prev_hash: string | null };
    const { data, error } = await dbRpc<Row[]>("prtcas_export_audit_log", { _tenant: tenant, _from: from, _to: to });
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    if (rows.length === 0) throw new Error("No audit entries in that period.");
    downloadCsv(`audit-log_${slug}_${from}_${to}.csv`, toCsv([
      ...stamp,
      ["When", "Actor", "Action", "Entity", "Entity id", "Chain seq", "Entry hash", "Previous hash"],
      ...rows.map((r) => [r.created_at, r.actor, r.action, r.entity_type ?? "", r.entity_id ?? "", r.chain_seq ?? "", r.entry_hash ?? "", r.prev_hash ?? ""]),
    ]));
  };

  const { data: rows = [], isLoading, error, refetch, isFetching } = useQuery({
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
      <AuditExportStepUp />
      <div className="flex flex-wrap items-end gap-3 border-2 border-border bg-card px-4 py-3">
        <div className="text-sm font-semibold">Export the log</div>
        <Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Export from" />
        <Input type="date" className="w-40" value={to} max={today} onChange={(e) => setTo(e.target.value)} aria-label="Export to" />
        {tenant && from && to && to >= from
          ? <AuditExportButton tenant={tenant} kind="audit_log" from={from} to={to} label="Export (CSV)" run={runExport} />
          : <span className="text-xs text-destructive">Choose a valid period.</span>}
        <span className="text-xs text-foreground/60">Includes every entry's hash and the previous hash, so the chain can be re-verified offline.</span>
      </div>
      {error ? <QueryError what="the audit log" error={error} onRetry={() => void refetch()} retrying={isFetching} /> : isLoading ? <Loading /> : (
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
