import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Download, Loader2, ShieldCheck, ShieldAlert } from "lucide-react";
import { exportAuditorCsv } from "@/components/auditor/auditor-export";
import { shortHash } from "@/lib/auditor-watermark";

type LogRow = {
  log_id: string; created_at: string; actor_name: string; action: string; entity_type: string | null;
  entity_id: string | null; chain_seq: number | null; entry_hash: string | null;
};
type ChainStatus = { checked: number; ok: boolean; first_break_seq: number | null; unhashed_after_genesis: number | null; note?: string };


function eventLabel(r: LogRow): string {
  const action = r.action.replace(/_/g, " ");
  return r.entity_type ? `${action} — ${r.entity_type.replace(/_/g, " ")}` : action;
}

const PAGE = 200;

/** Audit: Full read — the tenant's immutable, hash-chained audit log, read-only. */
export function AuditorAuditLogTab() {
  const [limit, setLimit] = useState(PAGE);
  const [exporting, setExporting] = useState(false);

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["auditor-audit-log", limit],
    queryFn: async () => {
      const { data, error } = await dbRpc<LogRow[]>("auditor_list_audit_log", { _limit: limit, _before_seq: null });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const { data: chain, isLoading: chainLoading, error: chainError } = useQuery({
    queryKey: ["auditor-audit-chain"],
    queryFn: async () => {
      const { data, error } = await dbRpc<ChainStatus>("auditor_verify_audit_chain");
      if (error) throw new Error(error.message);
      return data;
    },
  });

  const onExport = async () => {
    setExporting(true);
    try {
      await exportAuditorCsv(
        "audit_log", "audit-log",
        ["When", "Actor", "Event", "Entity ID", "Chain seq", "Hash"],
        rows.map((r) => [r.created_at, r.actor_name, eventLabel(r), r.entity_id ?? "", r.chain_seq ?? "", r.entry_hash ?? ""]),
      );
      toast.success("Export prepared — watermarked and recorded in the audit log");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2 flex flex-row items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base">Audit log</CardTitle>
            <CardDescription>Immutable, hash-chained. Entries can never be edited or deleted.</CardDescription>
          </div>
          <Button size="sm" variant="outline" onClick={onExport} disabled={exporting || rows.length === 0}>
            {exporting ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Download className="h-3 w-3 mr-1" />}
            Export (watermarked CSV)
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="text-sm flex items-center gap-2">
            {chainLoading ? (
              <><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> Verifying hash chain…</>
            ) : chainError || !chain ? (
              <span className="text-destructive">Hash chain could not be verified — refresh to retry.</span>
            ) : chain.ok ? (
              <><ShieldCheck className="h-4 w-4 text-primary" />
                Chain verified — last {chain.checked} hashed {chain.checked === 1 ? "entry" : "entries"} intact
                {chain.unhashed_after_genesis ? ` · ${chain.unhashed_after_genesis} unhashed after genesis` : ""}</>
            ) : (
              <><ShieldAlert className="h-4 w-4 text-destructive" />
                <span className="text-destructive font-medium">Chain break detected at sequence {chain.first_break_seq}</span></>
            )}
          </div>

          {isLoading ? (
            <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : error ? (
            <p className="text-sm text-destructive py-6 text-center">Couldn't load the audit log. Refresh to retry.</p>
          ) : (
            <div className="overflow-x-auto border rounded-md">
              <table className="w-full text-sm">
                <thead className="border-b bg-muted/50">
                  <tr>
                    <th className="text-left p-3">When</th>
                    <th className="text-left p-3">Actor</th>
                    <th className="text-left p-3">Event</th>
                    <th className="text-left p-3">Hash</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.log_id} className="border-b">
                      <td className="p-3 whitespace-nowrap">
                        {new Date(r.created_at).toLocaleString("en-AU", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}
                      </td>
                      <td className="p-3">{r.actor_name}</td>
                      <td className="p-3">{eventLabel(r)}</td>
                      <td className="p-3"><Badge variant="outline" className="font-mono" title={r.entry_hash ?? undefined}>{shortHash(r.entry_hash)}</Badge></td>
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr><td colSpan={4} className="p-8 text-center text-muted-foreground">No audit entries for this organisation yet</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          {rows.length >= limit && limit < 1000 && (
            <div className="flex justify-center">
              <Button variant="ghost" size="sm" onClick={() => setLimit((l) => Math.min(l + PAGE, 1000))}>Load older entries</Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
