// Worker design → "Family access consent" (first sign-in, one-time setup): the participant chooses
// what each nominated contact can see and do. Recorded on the contact and as a consent record.
import { toast } from "sonner";
import { Navigate, useNavigate } from "react-router-dom";
import { usePortal } from "@/components/mobile/PortalLayout";
import { usePortalAction } from "@/hooks/use-mobile-portal";
import { firstName } from "@/lib/mobile-portal";

export default function Consent() {
  const ctx = usePortal();
  const navigate = useNavigate();
  const pending = ctx.consent_pending ?? [];
  const who = pending[0];
  const set = usePortalAction<{ _family_id: string; _scope: "full" | "care" }>("mportal_set_family_access", {
    keys: ["mp-context"],
    onDone: (_r, a) => {
      const n = firstName(who?.name) || "They";
      toast(a._scope === "full" ? `${n} now has full access — you can change this in Settings` : `${n} will see care updates only`);
      if (pending.length <= 1) navigate("/m/p", { replace: true });
    },
  });
  // Nothing left to decide (e.g. the context refetched after the last choice): straight home.
  if (!who) return <Navigate to="/m/p" replace />;
  return (
    <div data-screen-label="Family access consent" style={{ flex: 1, display: "flex", flexDirection: "column", padding: 24, paddingTop: "calc(24px + env(safe-area-inset-top))", paddingBottom: "calc(24px + env(safe-area-inset-bottom))", overflow: "auto" }}>
      <div style={{ borderTop: "2px solid var(--color-divider)", paddingTop: 14 }}>
        <div style={{ fontFamily: "var(--font-heading)", fontSize: 12, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--color-neutral-600)" }}>First sign-in · one-time setup{pending.length > 1 ? ` · ${pending.length} contacts` : ""}</div>
        <div style={{ fontFamily: "var(--font-heading)", fontSize: 26, fontWeight: 700, marginTop: 6 }}>Sharing with your family</div>
        <div style={{ fontSize: 13, color: "var(--color-neutral-700)", marginTop: 8, lineHeight: 1.55 }}>The person below is listed as your nominated contact. You choose what they can see and do in the app — and you can change this anytime in Settings.</div>
      </div>
      <div className="card" style={{ marginTop: 18, padding: 14 }}>
        <div className="card-title" style={{ fontSize: 17 }}>{who.name}</div>
        <div className="card-meta" style={{ marginTop: 2 }}>{[who.relationship, who.email].filter(Boolean).join(" · ")}</div>
      </div>
      <div style={{ marginTop: 18, fontSize: 12, lineHeight: 1.6, color: "var(--color-neutral-700)" }}>
        <div><strong>Full access</strong> — care notes and visits, plus budgets, invoices &amp; approvals, requesting extra services, and cancelling visits on your behalf.</div>
        <div style={{ marginTop: 6 }}><strong>Care updates only</strong> — visits, care notes and wellbeing. No money, approvals or changes.</div>
      </div>
      <div style={{ marginTop: "auto", paddingTop: 16, display: "flex", flexDirection: "column", gap: 10 }}>
        <button type="button" className="btn btn-primary btn-block" disabled={set.isPending} onClick={() => set.mutate({ _family_id: who.id, _scope: "full" })} style={{ minHeight: 48 }}>I consent — full access</button>
        <button type="button" className="btn btn-secondary btn-block" disabled={set.isPending} onClick={() => set.mutate({ _family_id: who.id, _scope: "care" })} style={{ minHeight: 48 }}>Care updates only</button>
      </div>
    </div>
  );
}
