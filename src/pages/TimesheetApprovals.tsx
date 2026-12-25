import { useMemo, useState } from "react";
import { RowCapNotice } from "@/components/RowCapNotice";
import { fetchAllRows, LIST_MAX_ROWS } from "@/lib/paged-query";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Helmet } from "react-helmet-async";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Loader2 } from "lucide-react";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, Loading, TableEmpty } from "@/components/admin/design";
import { fmtHours, schadsSummary, type RosterFlag } from "@/lib/admin-design";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { ManualTimesheetReview } from "@/components/ManualTimesheetReview";
import { QueryError } from "@/components/QueryError";

type Row = { id: string; employee_id: string; week_start: string; total_hours: number; line_count: number; submitted_at: string | null; status: string };

const fmtDay = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });

/** Manager review queue for submitted weekly timesheets. Approve/reject via the review_timesheet RPC
 *  (staff-gated, audit-logged). Workers cannot reach this — the RPC enforces staff-only. */
export default function TimesheetApprovals() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState<Row | null>(null);
  const [note, setNote] = useState("");

  const { data: listed, isLoading, error: pendingError, refetch, isFetching } = useQuery({
    queryKey: ["timesheet_approvals", tenant?.id],
    meta: { errorInline: true },
    queryFn: () =>
      // the oldest LIST_MAX_ROWS first, a page at a time: the data API returns at most 1,000 rows a request (SEC4)
      fetchAllRows<Row>((from, to) => dbUntyped.from("worker_timesheets")
        .select("id, employee_id, week_start, total_hours, line_count, submitted_at, status")
        .eq("tenant_id", tenant!.id)
        .eq("status", "submitted").order("submitted_at", { ascending: true }).order("id").range(from, to), { max: LIST_MAX_ROWS, overMax: "truncate" }),
    enabled: !!tenant,
  });
  const pending = useMemo(() => listed?.rows ?? [], [listed]);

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

  // SCHADS checks: the roster rules (rest breaks, broken shifts, overtime, minimum engagement) for
  // each submitted week, per worker — the same checks roster publishing runs.
  const weeks = useMemo(() => Array.from(new Set(pending.map((p) => p.week_start))), [pending]);
  const { data: flagsByWeek = {}, isError: flagsFailed } = useQuery({
    queryKey: ["timesheet_schads_flags", weeks],
    meta: { what: "SCHADS checks" },
    queryFn: async (): Promise<Record<string, RosterFlag[]>> => {
      const out: Record<string, RosterFlag[]> = {};
      await Promise.all(weeks.map(async (w) => {
        const { data, error } = await dbRpc<RosterFlag[]>("roster_week_flags", { _week_start: w });
        if (error) throw new Error(error.message); // a failed check must not read as "no SCHADS flags"
        out[w] = data ?? [];
      }));
      return out;
    },
    enabled: weeks.length > 0,
  });

  const review = useMutation({
    mutationFn: async ({ id, approve, reviewNote }: { id: string; approve: boolean; reviewNote?: string | null }) => {
      const { error } = await dbRpc("review_timesheet", { _timesheet_id: id, _approve: approve, _note: reviewNote || null });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["timesheet_approvals"] });
      qc.invalidateQueries({ queryKey: ["admin_nav_badges"] });
      toast.success(v.approve ? "Approved — ready for the next pay run." : "Timesheet rejected — returned to the worker.");
      setRejecting(null); setNote("");
    },
    onError: (e: Error) => toast.error(e.message === "clock_times_undecided"
      // SEC7A2: a record in the week reached the server late; its pay is held until its times are decided.
      ? "A check-in or check-out in this week differs from the worker's device by more than 10 minutes. Decide its times on the shift's \"Clock time differs\" alert (Shift alerts) first, then approve."
      : e.message),
  });

  return (
    <div className="space-y-4">
      <Helmet><title>Timesheet approvals — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Timesheet Approvals"
        description="Submitted timesheets pending sign-off — SCHADS checks already run. Approving locks the week for the next pay run; rejecting returns it to the worker with your note."
      />
      {pendingError ? (
        <QueryError what="submitted timesheets" error={pendingError} onRetry={() => void refetch()} retrying={isFetching} />
      ) : isLoading ? <Loading /> : (<>
        {listed?.truncated && (
          <RowCapNotice>Showing the {LIST_MAX_ROWS.toLocaleString("en-AU")} longest-waiting timesheets only; the rest appear as these are decided.</RowCapNotice>
        )}
        <DesignTable cols={["Worker", "Shift", "Hours", "SCHADS", ""]} empty={pending.length === 0 ? <TableEmpty>Nothing awaiting approval.</TableEmpty> : null}>
          {pending.map((r) => {
            const flags = flagsByWeek[r.week_start];
            const check = flags ? schadsSummary(flags, r.employee_id) : null;
            return (
              <tr key={r.id}>
                <td className="font-semibold">{empMap[r.employee_id] ?? "Worker"}</td>
                <td>Week of {fmtDay(r.week_start)} · {r.line_count} shift{r.line_count === 1 ? "" : "s"}</td>
                <td className="tabular-nums">{fmtHours(Number(r.total_hours))}</td>
                <td>{check == null ? <span className={flagsFailed ? "text-destructive" : "text-foreground/50"}>{flagsFailed ? "SCHADS check failed to load" : "Checking…"}</span> : <Tag tone={check.pass ? "neutral" : "accent"}>{check.label}</Tag>}</td>
                <td className="text-right">
                  <div className="flex justify-end gap-1.5">
                    <Button size="sm" variant="outline" disabled={review.isPending} onClick={() => { setRejecting(r); setNote(""); }}>Reject</Button>
                    <Button size="sm" disabled={review.isPending} onClick={() => review.mutate({ id: r.id, approve: true })}>Approve</Button>
                  </div>
                </td>
              </tr>
            );
          })}
        </DesignTable>
      </>)}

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
