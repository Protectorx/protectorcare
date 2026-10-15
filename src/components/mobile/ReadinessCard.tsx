// Today → "Before your first shift": what a new worker still needs (details, emergency contact, bank,
// tax declaration, screening, manager approval), the manager's requested changes, and sending the
// onboarding for approval. Hidden once the worker is approved and nothing is outstanding.
import { useNavigate } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { useMobileReadiness, useMobileSubmitOnboarding } from "@/hooks/use-worker-readiness";
import { canSubmit, MOBILE_FIX, outstanding, readinessStatusLine } from "@/lib/worker-readiness";

export function ReadinessCard() {
  const navigate = useNavigate();
  const { data: r, isError, refetch, isFetching } = useMobileReadiness();
  const submit = useMobileSubmitOnboarding();

  if (isError) {
    return (
      <div className="card" style={{ marginTop: 16, padding: 14 }}>
        <span className="card-kicker">Onboarding</span>
        <div className="card-meta" style={{ marginTop: 4 }}>Couldn’t check your onboarding status.</div>
        <button type="button" className="btn btn-secondary" disabled={isFetching} onClick={() => refetch()} style={{ marginTop: 8, minHeight: 44 }}>{isFetching ? "Trying…" : "Try again"}</button>
      </div>
    );
  }
  if (!r) return null;
  const todo = outstanding(r);
  const optional = r.items.filter((i) => !i.required && !i.done && i.key !== "app");
  if (r.onboarding_status === "approved" && todo.length === 0) return null;

  return (
    <div className="card" data-testid="readiness-card" style={{ marginTop: 16, padding: 14, borderLeft: "4px solid var(--color-accent)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <span className="card-kicker" style={{ color: "var(--color-accent-700)" }}>Before your first shift</span>
        {r.next_shift && <span className="tag tag-outline">First shift {format(parseISO(r.next_shift.date), "EEE d MMM")}</span>}
      </div>
      <div style={{ fontSize: 14, fontWeight: 600, marginTop: 6 }}>{readinessStatusLine(r)}</div>
      {r.changes_requested && (
        <div style={{ border: "2px solid var(--color-divider)", background: "var(--color-neutral-100)", padding: "8px 10px", marginTop: 8, fontSize: 13, lineHeight: 1.5 }}>
          <strong>Your manager:</strong> {r.changes_requested}
        </div>
      )}
      {todo.length > 0 && (
        <div style={{ marginTop: 8 }}>
          {todo.map((i) => (
            <div key={i.key} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "8px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{i.label}</div>
                {(i.pending || i.detail) && <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>{i.pending ? "Sent — waiting for your manager" : i.key === "details" ? `Missing: ${i.detail}` : i.detail}</div>}
              </div>
              {MOBILE_FIX[i.key] && !i.pending && (
                <button type="button" className="btn btn-secondary" onClick={() => navigate(MOBILE_FIX[i.key]!)} style={{ minHeight: 40, flex: "0 0 auto" }}>{i.key === "screening" ? "Upload" : "Add"}</button>
              )}
            </div>
          ))}
        </div>
      )}
      {optional.length > 0 && todo.length > 0 && (
        <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 8 }}>Optional: {optional.map((i) => i.label).join(", ")}.</div>
      )}
      {canSubmit(r) && (
        <button type="button" className="btn btn-primary btn-block" disabled={submit.isPending} onClick={() => submit.mutate()} style={{ marginTop: 12, minHeight: 48 }}>
          {submit.isPending ? "Sending…" : r.onboarding_status === "rejected" ? "Send the changes to my manager" : "Send to my manager for approval"}
        </button>
      )}
    </div>
  );
}
