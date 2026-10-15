// Regulatory Notices — Desktop design → PRTCAS platform admin only. Notices from regulators that
// affect the platform (NDIA pricing, Commission practice alerts, award determinations): record
// each one, then acknowledge it once the platform has actioned it. Acknowledgement is audit-logged.
// Tenants' own incident notices to regulators live under Reportable incidents.
import { QueryError } from "@/components/QueryError";
import { useState } from "react";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { Loading } from "@/components/admin/design";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { formatDate } from "@/lib/display-format";
import { rpcMessage } from "@/lib/admin-design";

type Notice = { id: string; source: string; effective_on: string | null; title: string; detail: string | null; status: "open" | "in_progress" | "acknowledged"; acknowledged_at: string | null };

export default function RegulatoryNotices() {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ source: "", effective: "", title: "", detail: "" });

  const { data: rows = [], isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["platform_regulatory_notices"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("platform_regulatory_notices")
        .select("id, source, effective_on, title, detail, status, acknowledged_at")
        .order("status", { ascending: true }).order("created_at", { ascending: false }).limit(100);
      if (error) throw error;
      return (data ?? []) as Notice[];
    },
  });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["platform_regulatory_notices"] }); qc.invalidateQueries({ queryKey: ["admin_nav_badges"] }); };

  const add = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("prtcas_add_regulatory_notice", { _source: f.source, _effective_on: f.effective || null, _title: f.title, _detail: f.detail || null });
      if (error) throw new Error(rpcMessage(error.message));
    },
    onSuccess: () => { toast.success("Notice recorded."); setAdding(false); setF({ source: "", effective: "", title: "", detail: "" }); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const setStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: "in_progress" | "acknowledged" }) => {
      const { error } = await dbRpc("prtcas_set_regulatory_notice_status", { _id: id, _status: status });
      if (error) throw new Error(rpcMessage(error.message));
      return status;
    },
    onSuccess: (s) => { toast.success(s === "acknowledged" ? "Acknowledged — recorded in the audit log" : "Marked in progress"); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const order = { open: 0, in_progress: 1, acknowledged: 2 } as const;
  const sorted = [...rows].sort((a, b) => order[a.status] - order[b.status]);

  return (
    <div className="space-y-5">
      <Helmet><title>Regulatory Notices — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Regulatory Notices"
        description="Notices affecting the platform — acknowledge to confirm they’ve been actioned."
        actions={<Button className="min-h-[42px]" onClick={() => setAdding(true)}>+ Record notice</Button>}
      />
      {error ? <QueryError what="regulatory notices" error={error} onRetry={() => void refetch()} retrying={isFetching} /> : isLoading ? <Loading /> : sorted.length === 0 ? (
        <p className="border-2 border-dashed border-border p-8 text-center text-sm text-muted-foreground">No regulatory notices recorded.</p>
      ) : (
        <div className="flex max-w-4xl flex-col gap-3">
          {sorted.map((n) => (
            <WorkspaceCard
              key={n.id}
              className="border-2 border-border"
              kicker={`${n.source}${n.effective_on ? ` · effective ${formatDate(n.effective_on)}` : ""}`}
              title={n.title}
              meta={n.detail ?? undefined}
              tag={n.status === "acknowledged" ? "Acknowledged" : n.status === "in_progress" ? "In progress" : "Open"}
              tone={n.status === "acknowledged" ? "neutral" : n.status === "in_progress" ? "outline" : "accent"}
              actions={n.status === "acknowledged" ? undefined : <>
                <Button className="min-h-[42px]" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: n.id, status: "acknowledged" })}>Acknowledge</Button>
                {n.status === "open" && <Button variant="outline" className="min-h-[42px]" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: n.id, status: "in_progress" })}>Mark in progress</Button>}
              </>}
            />
          ))}
        </div>
      )}

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record a regulatory notice</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label htmlFor="rn-src">Regulator</Label><Input id="rn-src" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} placeholder="NDIA, NDIS Commission, Fair Work…" /></div>
              <div><Label htmlFor="rn-eff">Effective</Label><Input id="rn-eff" type="date" value={f.effective} onChange={(e) => setF({ ...f, effective: e.target.value })} /></div>
            </div>
            <div><Label htmlFor="rn-title">Title</Label><Input id="rn-title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
            <div><Label htmlFor="rn-detail">What was done / what to do</Label><Textarea id="rn-detail" rows={3} value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdding(false)}>Cancel</Button>
            <Button disabled={add.isPending || !f.source.trim() || !f.title.trim()} onClick={() => add.mutate()}>Record</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
