import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Helmet } from "react-helmet-async";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Loader2, Timer, Check, X } from "lucide-react";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { ManualTimesheetReview } from "@/components/ManualTimesheetReview";

type Row = { id: string; employee_id: string; week_start: string; total_hours: number; line_count: number; submitted_at: string | null; status: string };

const fmtDay = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });

/** Manager review queue for submitted weekly timesheets. Approve/reject via the review_timesheet RPC
 *  (staff-gated, audit-logged). Workers cannot reach this — the RPC enforces staff-only. */
export default function TimesheetApprovals() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState<Row | null>(null);
  const [note, setNote] = useState("");

  const { data: pending = [], isLoading } = useQuery({
    queryKey: ["timesheet_approvals", tenant?.id],
    queryFn: async (): Promise<Row[]> => {
      const { data, error } = await dbUntyped.from("worker_timesheets")
        .select("id, employee_id, week_start, total_hours, line_count, submitted_at, status")
        .eq("status", "submitted").order("submitted_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Row[];
    },
    enabled: !!tenant,
  });

  const empIds = useMemo(() => Array.from(new Set(pending.map((p) => p.employee_id))), [pending]);
  const { data: empMap = {} } = useQuery({
    queryKey: ["timesheet_emp_names", empIds],
    queryFn: async (): Promise<Record<string, string>> => {
      const { data, error } = await dbUntyped.from("employees").select("id, full_name").in("id", empIds);
      if (error) throw error;
      return Object.fromEntries((data ?? []).map((e: any) => [e.id, e.full_name]));
    },
    enabled: empIds.length > 0,
  });

  const review = useMutation({
    mutationFn: async ({ id, approve, reviewNote }: { id: string; approve: boolean; reviewNote?: string | null }) => {
      const { error } = await dbRpc("review_timesheet", { _timesheet_id: id, _approve: approve, _note: reviewNote || null });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["timesheet_approvals"] });
      toast.success(v.approve ? "Timesheet approved." : "Timesheet rejected.");
      setRejecting(null); setNote("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <Helmet><title>Timesheet approvals — ProtectorCare</title></Helmet>
      <ModuleHeader
        icon={Timer}
        title="Timesheet approvals"
        description="Weekly timesheets submitted by your workers, awaiting approval."
      />
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Awaiting approval ({pending.length})</CardTitle>
          <CardDescription>Approving locks the week; rejecting returns it to the worker with your note.</CardDescription>
        </CardHeader>
        <CardContent className="p-0 divide-y">
          {isLoading ? <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : pending.length === 0 ? <div className="py-10 text-center text-sm text-muted-foreground">Nothing awaiting approval.</div>
          : pending.map((r) => (
            <div key={r.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{empMap[r.employee_id] ?? "Worker"}</p>
                <p className="text-[11px] text-muted-foreground">Week of {fmtDay(r.week_start)} · {Number(r.total_hours).toFixed(2)} h · {r.line_count} shift{r.line_count === 1 ? "" : "s"}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button size="sm" variant="outline" className="text-destructive" disabled={review.isPending} onClick={() => { setRejecting(r); setNote(""); }}><X className="h-4 w-4 mr-1" /> Reject</Button>
                <Button size="sm" disabled={review.isPending} onClick={() => review.mutate({ id: r.id, approve: true })}><Check className="h-4 w-4 mr-1" /> Approve</Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {tenant?.id && <ManualTimesheetReview tenantId={tenant.id} />}

      <Dialog open={!!rejecting} onOpenChange={(o) => { if (!o) setRejecting(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Reject timesheet — {rejecting ? (empMap[rejecting.employee_id] ?? "Worker") : ""}</DialogTitle></DialogHeader>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Reason (shown to the worker)…" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>Cancel</Button>
            <Button variant="destructive" disabled={review.isPending} onClick={() => rejecting && review.mutate({ id: rejecting.id, approve: false, reviewNote: note })}>
              {review.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
