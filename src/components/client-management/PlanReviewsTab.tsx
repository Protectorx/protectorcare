// Plan reviews: every active plan with its end date and spending pace. Plans reach "Review due"
// 60 days out and their evidence pack builds automatically (daily); plans spending too fast are
// flagged for an early review. The evidence pack is printable for the review meeting / NDIA.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Loader2, Printer, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { formatDate, humanise } from "@/lib/display-format";
import {
  burnLine, kicker, primaryAction, STAGE_LABEL, STATUS_LABEL,
  type BoardRow, type Evidence, type ReviewStatus,
} from "@/lib/plan-reviews";

const money = (n: number | null | undefined) => `$${Number(n ?? 0).toLocaleString("en-AU", { maximumFractionDigits: 0 })}`;

const ERRORS: Record<string, string> = {
  evidence_missing: "Build the evidence pack first.",
  review_closed: "This review is closed.",
  read_only: "Your access is read-only.",
};
const errText = (m?: string) => ERRORS[(m ?? "").trim()] ?? (m || "Something went wrong.");

export default function PlanReviewsTab() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [viewing, setViewing] = useState<BoardRow | null>(null);

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["plan_review_board", tenantId],
    queryFn: async () => {
      const { data, error } = await dbRpc("plan_review_board", {});
      if (error) throw new Error(error.message);
      return (data ?? []) as BoardRow[];
    },
    enabled: !!tenantId,
  });

  const start = useMutation({
    mutationFn: async (r: BoardRow) => {
      const { error } = await dbRpc("start_plan_review", { _care_plan_id: r.care_plan_id });
      if (error) throw new Error(errText(error.message));
      return r;
    },
    onSuccess: async (r) => {
      toast.success("Evidence pack built from shift records, goals and notes.");
      await qc.invalidateQueries({ queryKey: ["plan_review_board"] });
      qc.invalidateQueries({ queryKey: ["plan_review_evidence"] });
      setViewing(r);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const groups: { title: string; rows: BoardRow[] }[] = [
    { title: "Review due", rows: rows.filter((r) => r.stage === "due") },
    { title: "Early review suggested", rows: rows.filter((r) => r.stage === "early_review") },
    { title: "Watching", rows: rows.filter((r) => r.stage === "watching") },
  ];

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Plan reviews</h2>
        <p className="text-sm text-muted-foreground">
          Plans ending within 60 days trigger preparation automatically. Plans spending faster than 1.25× plan pace are flagged for an early review.
        </p>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : rows.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">No active plans with an end date.</CardContent></Card>
      ) : groups.filter((g) => g.rows.length).map((g) => (
        <section key={g.title} className="space-y-2">
          <h3 className="text-sm font-medium text-muted-foreground">{g.title} ({g.rows.length})</h3>
          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {g.rows.map((r) => {
              const action = primaryAction(r);
              return (
                <Card key={r.care_plan_id}>
                  <CardHeader className="pb-2">
                    <div className="text-xs text-muted-foreground">{kicker(r)}</div>
                    <CardTitle className="text-base">{r.client_name}{r.segment ? ` — ${humanise(r.segment)}` : ""}</CardTitle>
                    <CardDescription>{burnLine(r.burn)}</CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-wrap items-center gap-2">
                    <Badge variant={r.stage === "watching" ? "outline" : "default"}>
                      {r.review_status && r.review_status !== "suggested" ? STATUS_LABEL[r.review_status] : STAGE_LABEL[r.stage]}
                    </Badge>
                    <div className="ml-auto flex gap-1">
                      {action === "start" && (
                        <Button size="sm" disabled={start.isPending} onClick={() => start.mutate(r)}>
                          {start.isPending && start.variables?.care_plan_id === r.care_plan_id && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
                          Start evidence pack
                        </Button>
                      )}
                      {action === "view" && <Button size="sm" variant="outline" onClick={() => setViewing(r)}>Evidence pack</Button>}
                      {action === null && (
                        <Button size="sm" variant="ghost" disabled={start.isPending} onClick={() => start.mutate(r)}>Start early</Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </section>
      ))}

      {viewing && (
        <EvidenceDialog row={viewing} onClose={() => setViewing(null)} onRebuild={() => start.mutate(viewing)} rebuilding={start.isPending} />
      )}
    </div>
  );
}

export function EvidenceDialog({ row, onClose, onRebuild, rebuilding }: { row: BoardRow; onClose: () => void; onRebuild: () => void; rebuilding: boolean }) {
  const qc = useQueryClient();
  const { data: review, isLoading } = useQuery({
    queryKey: ["plan_review_evidence", row.care_plan_id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("plan_reviews")
        .select("id, status, reason, evidence, evidence_built_at, notes")
        .eq("care_plan_id", row.care_plan_id).neq("status", "closed").maybeSingle();
      if (error) throw error;
      return data as { id: string; status: ReviewStatus; reason: string; evidence: Evidence | null; evidence_built_at: string | null } | null;
    },
  });

  const setStatus = useMutation({
    mutationFn: async (status: ReviewStatus) => {
      const { error } = await dbRpc("set_plan_review_status", { _review_id: review!.id, _status: status, _notes: null });
      if (error) throw new Error(errText(error.message));
      return status;
    },
    onSuccess: (s) => {
      toast.success(`Review marked ${STATUS_LABEL[s].toLowerCase()}.`);
      qc.invalidateQueries({ queryKey: ["plan_review_board"] });
      qc.invalidateQueries({ queryKey: ["plan_review_evidence"] });
      if (s === "closed") onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const ev = review?.evidence;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto print:max-h-none print:shadow-none">
        <DialogHeader>
          <DialogTitle>Plan review evidence — {row.client_name}</DialogTitle>
          <DialogDescription>
            {review ? `${STATUS_LABEL[review.status]}${review.evidence_built_at ? ` · built ${formatDate(review.evidence_built_at)}` : ""}` : ""}
          </DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : !ev ? (
          <p className="text-sm text-muted-foreground">No evidence built yet.</p>
        ) : (
          <div className="space-y-4 text-sm">
            <div className="grid gap-2 sm:grid-cols-4">
              <Fact label="Plan period" value={`${formatDate(ev.period.from)} – ${formatDate(ev.period.to)}`} />
              <Fact label="Supports delivered" value={`${ev.delivery.shifts} shifts · ${ev.delivery.hours} h`} />
              <Fact label="Funds used" value={ev.burn?.used_pct != null ? `${ev.burn.used_pct}% (${money(ev.burn.used)} of ${money(ev.burn.funds)})` : "—"} />
              <Fact label="Plan elapsed" value={ev.burn?.elapsed_pct != null ? `${ev.burn.elapsed_pct}%` : "—"} />
            </div>
            <p className="text-muted-foreground">{burnLine(ev.burn)}. {ev.delivery.cancelled} cancelled shift{ev.delivery.cancelled === 1 ? "" : "s"}.</p>

            <section>
              <h4 className="mb-1 font-medium">Spending by category</h4>
              {ev.spend_by_category.length === 0 ? <p className="text-muted-foreground">No funding categories.</p> : (
                <table className="w-full"><tbody className="divide-y">
                  {ev.spend_by_category.map((c) => (
                    <tr key={c.category}><td className="py-1">{c.category}</td>
                      <td className="py-1 text-right tabular-nums">{money(c.used)} of {money(c.allocated)}</td>
                      <td className="py-1 pl-3 text-right tabular-nums w-16">{c.used_pct != null ? `${c.used_pct}%` : "—"}</td></tr>
                  ))}
                </tbody></table>
              )}
            </section>

            <section>
              <h4 className="mb-1 font-medium">Goals</h4>
              {ev.goals.length === 0 ? <p className="text-muted-foreground">No goals recorded on this plan.</p> : (
                <ul className="space-y-2">
                  {ev.goals.map((g, i) => (
                    <li key={i} className="rounded border p-2">
                      <div className="flex justify-between gap-2"><span className="font-medium">{g.goal}</span><Badge variant="outline">{humanise(g.status)}</Badge></div>
                      <div className="text-xs text-muted-foreground">
                        {g.linked_notes} linked note{g.linked_notes === 1 ? "" : "s"}{g.last_note ? ` · last ${formatDate(g.last_note)}` : ""}{g.target_date ? ` · target ${formatDate(g.target_date)}` : ""}
                      </div>
                      {g.progress && <p className="mt-1">{g.progress}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <div className="grid gap-2 sm:grid-cols-3">
              <Fact label="Incidents" value={`${ev.incidents.total}${Object.keys(ev.incidents.by_severity).length ? ` (${Object.entries(ev.incidents.by_severity).map(([k, n]) => `${n} ${k}`).join(", ")})` : ""}`} />
              <Fact label="Shift notes" value={String(ev.notes.shift_notes)} />
              <Fact label="Case notes" value={String(ev.notes.case_notes)} />
            </div>
          </div>
        )}
        <DialogFooter className="flex-wrap gap-2 print:hidden">
          <Button variant="outline" onClick={onRebuild} disabled={rebuilding}><RefreshCw className="mr-1 h-4 w-4" />Rebuild</Button>
          <Button variant="outline" onClick={() => window.print()} disabled={!ev}><Printer className="mr-1 h-4 w-4" />Print</Button>
          {review && review.status === "preparing" && <Button onClick={() => setStatus.mutate("ready")} disabled={!ev || setStatus.isPending}>Mark ready</Button>}
          {review && review.status === "ready" && <Button onClick={() => setStatus.mutate("submitted")} disabled={setStatus.isPending}>Mark submitted</Button>}
          {review && <Button variant="ghost" onClick={() => { if (window.confirm("Close this review?")) setStatus.mutate("closed"); }}>Close review</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border p-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value}</div>
    </div>
  );
}
