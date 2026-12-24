// Q15: the client's current risk assessments in the web worker portal, under a shift. The worker reads them directly:
// client_risk_assessments_read lets a worker read the current approved version of a client they are rostered or
// assigned to, and its hazards.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ShieldAlert } from "lucide-react";
import { AT_RISK, RATING_CLASS, RATING_LABEL, ratingRank, type RiskAssessment, type RiskHazard } from "@/lib/risk-assessment";

const atRiskLabel = (v: string) => AT_RISK.find((a) => a.value === v)?.label.toLowerCase() ?? v;

export function ClientRiskSummary({ clientId, clientName }: { clientId: string; clientName: string }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const { data, isError, refetch } = useQuery({
    queryKey: ["worker-client-risks", clientId],
    enabled: !!clientId,
    // the panel shows its own error; no app-wide toast
    meta: { errorInline: true },
    queryFn: async () => {
      const { data: rows, error } = await dbUntyped.from("client_risk_assessments")
        .select("id, title, overall_rating, next_review_due").eq("client_id", clientId).eq("status", "approved");
      if (error) throw error;
      // the worst rated first, as on the phone
      const list = ((rows ?? []) as Pick<RiskAssessment, "id" | "title" | "overall_rating" | "next_review_due">[])
        .sort((x, y) => ratingRank(y.overall_rating) - ratingRank(x.overall_rating));
      let hazards: RiskHazard[] = [];
      if (list.length) {
        const { data: hz, error: he } = await dbUntyped.from("client_risk_hazards").select("*")
          .in("assessment_id", list.map((r) => r.id)).order("position").order("id");
        if (he) throw he;
        hazards = (hz ?? []) as RiskHazard[];
      }
      return { list, hazards };
    },
  });
  // a failed refresh keeps what was already loaded
  if (isError && !data) {
    return (
      <div role="alert" className="mt-2 rounded border p-2 text-sm">
        Couldn't load {clientName}'s risk assessment. Ask your coordinator about known risks.{" "}
        <Button variant="link" size="sm" className="h-auto p-0" onClick={() => refetch()}>Try again</Button>
      </div>
    );
  }
  if (!data?.list.length) return null;
  const worst = data.list[0].overall_rating;
  // a high or extreme assessment starts open
  const expanded = open ?? (worst === "high" || worst === "extreme");
  return (
    <div className="mt-2 rounded border p-2 text-sm">
      <Button variant="ghost" size="sm" className="h-auto p-0 font-medium" onClick={() => setOpen(!expanded)} aria-expanded={expanded}>
        <ShieldAlert className="mr-1 h-4 w-4" aria-hidden />
        Risks and controls for {clientName} ({data.hazards.length} {data.hazards.length === 1 ? "hazard" : "hazards"})
      </Button>
      {worst && <Badge variant="outline" className={`ml-2 ${RATING_CLASS[worst]}`}>{RATING_LABEL[worst]}</Badge>}
      {isError && <span className="ml-2 text-xs text-muted-foreground">Couldn't refresh: this may be out of date.</span>}
      {expanded && data.list.map((a) => (
        <div key={a.id} className="mt-2">
          <div className="flex items-center gap-2">
            <span className="font-medium">{a.title}</span>
            {a.overall_rating && <Badge variant="outline" className={RATING_CLASS[a.overall_rating]}>{RATING_LABEL[a.overall_rating]}</Badge>}
          </div>
          {a.next_review_due && a.next_review_due < new Date().toLocaleDateString("en-CA") && (
            <div className="text-xs text-muted-foreground">This review is overdue: check with your coordinator that it is still right.</div>
          )}
          <ul className="mt-1 space-y-1">
            {data.hazards.filter((h) => h.assessment_id === a.id).map((h) => (
              <li key={h.id}>
                <span className="font-medium">{h.hazard}</span>
                <span className="text-muted-foreground"> · {h.residual_rating ? `${RATING_LABEL[h.residual_rating]} after controls` : ""} · at risk: {h.at_risk.map(atRiskLabel).join(", ")}</span>
                {h.controls && <div>{h.controls}</div>}
                {h.responsible && <div className="text-xs text-muted-foreground">Responsible: {h.responsible}</div>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
