// Q15: the client's current risk assessments on the phone (check-in and on-shift screens): each hazard with the risk
// left after controls, the controls, and who is responsible. Read through worker_mobile_get_client_risks.
import { useClientRisks } from "@/hooks/use-worker-mobile";
import { AT_RISK, RATING_LABEL } from "@/lib/risk-assessment";

const muted: React.CSSProperties = { fontSize: 12, color: "var(--color-neutral-700)", marginTop: 2 };
const atRiskLabel = (v: string) => AT_RISK.find((a) => a.value === v)?.label.toLowerCase() ?? v;
const localToday = () => new Date().toLocaleDateString("en-CA");

export function ClientRisksCard({ shiftId, first, stage }: { shiftId: string; first: string | null; stage: "before" | "during" }) {
  const { data, isLoading, isError, refetch, isFetching } = useClientRisks(shiftId);
  const risks = data ?? [];
  const who = first ?? "the client";
  if (isLoading) {
    return <div className="card" style={{ padding: "12px 14px", marginTop: 16, fontSize: 13 }} aria-busy="true">Loading {who}’s risks and controls…</div>;
  }
  // a failed refresh keeps what was already loaded (below, marked as possibly out of date)
  if (isError && !data) {
    return (
      <div className="card" role="alert" style={{ padding: "12px 14px", marginTop: 16, fontSize: 13 }}>
        Couldn’t load {who}’s risk assessment. {stage === "before" ? "Ask your coordinator about known risks before you start." : "Ask your coordinator about known risks."}
        <div style={{ marginTop: 8 }}>
          <button className="btn btn-secondary" onClick={() => refetch()} disabled={isFetching} style={{ minHeight: 40 }}>{isFetching ? "Trying…" : "Try again"}</button>
        </div>
      </div>
    );
  }
  if (!risks.length) return null;
  const today = localToday();
  return (
    <div className="card" style={{ padding: "12px 14px", marginTop: 16 }} data-testid="client-risks">
      <div className="card-kicker">Risks and controls for {who}</div>
      {isError && <div style={muted}>Couldn’t refresh: this may be out of date.</div>}
      {risks.map((a) => (
        <div key={a.id} style={{ marginTop: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
            <div style={{ fontSize: 14, fontWeight: 700 }}>{a.title}</div>
            {a.overall_rating && <span className={`tag ${a.overall_rating === "high" || a.overall_rating === "extreme" ? "tag-accent" : "tag-outline"}`}>{RATING_LABEL[a.overall_rating]} risk</span>}
          </div>
          {a.summary && <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 2 }}>{a.summary}</div>}
          {a.next_review_due && a.next_review_due < today && <div style={muted}>This review is overdue: check with your coordinator that it is still right.</div>}
          {a.hazards.map((h, i) => (
            <div key={i} style={{ padding: "8px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{h.hazard}</div>
              <div style={muted}>{RATING_LABEL[h.residual_rating]} after controls · at risk: {h.at_risk.map(atRiskLabel).join(", ")}</div>
              {h.controls && <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 4 }}>{h.controls}</div>}
              {h.responsible && <div style={muted}>Responsible: {h.responsible}</div>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
