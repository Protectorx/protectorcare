// Platform workers and the 1 January 2027 clearance rule (NDIS Commission, conditions for registration group 0137):
// a worker providing NDIS supports through the Protector & Care platform needs a current NDIS worker screening
// clearance; an application in process is not enough. The database holds them back from NDIS offers, rosters, starts
// and check-ins (_platform_clearance_gap); this card shows staff who is affected before it bites. Protector & Care staff
// also mark other workers of the platform organisation (employees.platform_worker); subcontractor and umbrella
// organisation workers count without a mark. Auditors do not get this card (the database refuses them the list).
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { PLATFORM_CLEARANCE_FROM, platformScreeningLabel, type PlatformWorkerRow } from "@/lib/platform-clearance";

export default function PlatformClearancePanel() {
  const { tenant, hasRole } = useAuth();
  const qc = useQueryClient();
  const isAuditor = hasRole("auditor");
  const canMark = !isAuditor && !!tenant?.is_platform && (hasRole("company_admin") || hasRole("manager") || hasRole("platform_admin"));
  const [toMark, setToMark] = useState("");

  const q = useQuery({
    queryKey: ["platform_worker_clearance", tenant?.id],
    enabled: !!tenant?.id && !isAuditor,
    queryFn: async () => {
      const { data, error } = await dbRpc<PlatformWorkerRow[]>("platform_worker_clearance", {});
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const others = useQuery({
    queryKey: ["platform_markable_workers", tenant?.id],
    enabled: !!tenant?.id && canMark,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("employees").select("id, full_name")
        .eq("tenant_id", tenant!.id).eq("is_active", true).is("deleted_at", null).is("subcontractor_entity_id", null).is("provider_id", null)
        .eq("platform_worker", false).order("full_name").limit(1000);
      if (error) throw new Error(error.message);
      return (data ?? []) as { id: string; full_name: string }[];
    },
  });

  const mark = useMutation({
    mutationFn: async ({ id, on }: { id: string; on: boolean }) => {
      const { data, error } = await dbUntyped.from("employees").update({ platform_worker: on }).eq("id", id).select("id");
      if (error) throw new Error(error.message);
      // Row-level security can update nothing without an error: say so rather than claim it worked.
      if (!data || (data as unknown[]).length === 0) throw new Error("That worker could not be changed. Refresh and try again.");
    },
    onSuccess: (_d, v) => {
      toast.success(v.on ? "Marked as a platform worker" : "No longer marked as a platform worker");
      setToMark("");
      qc.invalidateQueries({ queryKey: ["platform_worker_clearance"] });
      qc.invalidateQueries({ queryKey: ["platform_markable_workers"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const rows = useMemo(() => q.data ?? [], [q.data]);
  const notReady = useMemo(() => rows.filter((r) => !r.ready), [rows]);
  if (isAuditor) return null;
  if (!q.isLoading && !q.isError && rows.length === 0 && !canMark) return null;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2"><ShieldAlert className="h-4 w-4" /> Platform workers: full clearance from 1 January 2027</CardTitle>
        <p className="text-sm text-muted-foreground">
          From {PLATFORM_CLEARANCE_FROM.label}, anyone providing NDIS supports through the Protector &amp; Care platform needs a
          current NDIS worker screening clearance before they can be offered or rostered a support. An application in
          process is not enough. Subcontractor and umbrella organisation workers count automatically; Protector &amp; Care
          staff mark anyone else.
        </p>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {q.isLoading ? <Loader2 className="h-4 w-4 animate-spin" />
          : q.isError ? <p className="text-destructive">Couldn't load the platform workers. Refresh to retry.</p>
          : rows.length === 0 ? <p className="text-muted-foreground">No platform workers in this organisation.</p>
          : (
            <>
              <p>{notReady.length === 0 ? "Every platform worker has a current clearance." : `${notReady.length} of ${rows.length} can't be rostered from ${PLATFORM_CLEARANCE_FROM.label}.`}</p>
              <ul className="divide-y rounded-md border">
                {rows.map((r) => (
                  <li key={r.employee_id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <span className="font-medium">{r.full_name}</span>
                    <Badge variant="outline">{r.marked ? "Marked" : "Counts automatically"}</Badge>
                    <Badge variant="outline" className={r.ready ? "bg-success/10 text-success border-success/20" : "bg-destructive/10 text-destructive border-destructive/20"}>
                      {r.ready ? "Ready" : "Not ready"}
                    </Badge>
                    <span className="text-xs text-muted-foreground">{platformScreeningLabel(r)}</span>
                    {!r.ready && r.reason && <span className="basis-full text-xs text-destructive">{r.reason}</span>}
                    {canMark && r.marked && (
                      <Button size="sm" variant="ghost" className="ml-auto" disabled={mark.isPending}
                        onClick={() => mark.mutate({ id: r.employee_id, on: false })} aria-label={`Unmark ${r.full_name} as a platform worker`}>Unmark</Button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        {canMark && (
          <div className="flex flex-wrap gap-2 items-center pt-1">
            <Select value={toMark} onValueChange={setToMark}>
              <SelectTrigger className="w-[260px]" aria-label="Worker to mark as a platform worker"><SelectValue placeholder="Mark another worker" /></SelectTrigger>
              <SelectContent>{(others.data ?? []).map((w) => <SelectItem key={w.id} value={w.id}>{w.full_name}</SelectItem>)}</SelectContent>
            </Select>
            <Button size="sm" variant="outline" disabled={!toMark || mark.isPending} onClick={() => mark.mutate({ id: toMark, on: true })}>Mark as platform worker</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
