// Plan reviews — Desktop design → Provider → "Plan reviews": plans ending within 60 days trigger
// preparation automatically; plans spending too fast are flagged for an early review. Board and
// evidence pack are plan_review_board / start_plan_review (the Client Management tab's data).
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ModuleHeader } from "@/components/ModuleHeader";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { SectionState } from "@/components/provider/DesignTable";
import { EvidenceDialog } from "@/components/client-management/PlanReviewsTab";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { humanise } from "@/lib/display-format";
import { burnLine, kicker, primaryAction, STAGE_LABEL, STATUS_LABEL, type BoardRow } from "@/lib/plan-reviews";

const ORDER = { due: 0, early_review: 1, watching: 2 } as const;

export default function PlanReviews() {
  const { tenantId, isReadOnly } = useAuth();
  const qc = useQueryClient();
  const [viewing, setViewing] = useState<BoardRow | null>(null);

  const { data = [], isLoading, error } = useQuery({
    queryKey: ["plan_review_board", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbRpc("plan_review_board", {});
      if (error) throw new Error(error.message);
      return (data ?? []) as BoardRow[];
    },
  });
  const rows = [...data].sort((a, b) => ORDER[a.stage] - ORDER[b.stage] || a.days_left - b.days_left);

  const start = useMutation({
    mutationFn: async (r: BoardRow) => {
      const { error } = await dbRpc("start_plan_review", { _care_plan_id: r.care_plan_id });
      if (error) throw new Error(error.message === "read_only" ? "Your access is read-only." : error.message);
      return r;
    },
    onSuccess: async (r) => {
      toast.success("Evidence pack drafted from shift records, goals and notes");
      await qc.invalidateQueries({ queryKey: ["plan_review_board"] });
      qc.invalidateQueries({ queryKey: ["plan_review_evidence"] });
      qc.invalidateQueries({ queryKey: ["provider_nav_counts"] });
      setViewing(r);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-5">
      <Helmet><title>Plan reviews — ProtectorCare</title></Helmet>
      <ModuleHeader title="Plan reviews" description="Plans ending within 60 days trigger preparation automatically." />
      <SectionState loading={isLoading} error={error} empty={rows.length === 0 ? "No active plans with an end date." : null}>
        <div className="flex flex-col gap-3">
          {rows.map((r) => {
            const action = primaryAction(r);
            const tag = r.review_status && r.review_status !== "suggested" ? STATUS_LABEL[r.review_status] : STAGE_LABEL[r.stage];
            const evidence = r.evidence_built_at ? "evidence pack built from shift records" : r.stage === "watching" ? "No action yet · evidence pack builds automatically once the review opens" : "Evidence pack not built yet";
            return (
              <WorkspaceCard
                key={r.care_plan_id}
                className="border-2 border-border"
                kicker={kicker(r)}
                title={`${r.client_name}${r.segment ? ` — ${humanise(r.segment)}` : ""}`}
                meta={`${burnLine(r.burn)} · ${evidence}`}
                tag={tag}
                tone={r.stage === "watching" ? "neutral" : "accent"}
                actions={isReadOnly ? undefined : action === "start" ? (
                  <Button className="min-h-[42px]" disabled={start.isPending} onClick={() => start.mutate(r)}>Start evidence pack</Button>
                ) : action === "view" ? (
                  <Button variant="outline" className="min-h-[42px]" onClick={() => setViewing(r)}>Evidence pack</Button>
                ) : undefined}
              />
            );
          })}
        </div>
      </SectionState>
      {viewing && <EvidenceDialog row={viewing} onClose={() => setViewing(null)} onRebuild={() => start.mutate(viewing)} rebuilding={start.isPending} />}
    </div>
  );
}
