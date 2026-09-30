// Settings (the role tag in the header): family sharing for participants — the "change this anytime
// in Settings" the consent screen promises — and signing out. Not a screen in the design; the design
// has no way to sign out of these portals.
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { usePortal } from "@/components/mobile/PortalLayout";
import { usePortalAction } from "@/hooks/use-mobile-portal";
import { firstName } from "@/lib/mobile-portal";
import { caps, h1, muted, ruled, segStyle, sub } from "./ui";

export default function Settings() {
  const ctx = usePortal();
  const { signOut, user } = useAuth();
  const navigate = useNavigate();
  const set = usePortalAction<{ _family_id: string; _scope: "full" | "care" }>("mportal_set_family_access", {
    keys: ["mp-context"],
    onDone: (_r, a) => toast(a._scope === "full" ? "Full access saved" : "Care updates only saved"),
  });
  const out = async () => { await signOut(); navigate("/m/login", { replace: true }); };
  return (
    <div data-screen-label="Settings">
      <div style={h1}>Settings</div>
      <div style={sub}>{user?.email}</div>
      {ctx.role === "participant" && (
        <div style={ruled}>
          <div style={{ ...caps, marginBottom: 6 }}>Sharing with your family</div>
          {(ctx.family ?? []).length === 0 && <div style={muted}>No family contacts are nominated. Ask your coordinator to add one.</div>}
          {(ctx.family ?? []).map((f) => (
            <div key={f.id} style={{ padding: "12px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{f.name}</div>
              <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{[f.relationship, f.email].filter(Boolean).join(" · ")}</div>
              <div role="radiogroup" aria-label={`What ${firstName(f.name)} can see`} style={{ display: "flex", gap: 6, marginTop: 8 }}>
                <button type="button" role="radio" aria-checked={f.decided && f.scope === "full"} disabled={set.isPending} onClick={() => set.mutate({ _family_id: f.id, _scope: "full" })} style={segStyle(f.decided && f.scope === "full")}>Full access</button>
                <button type="button" role="radio" aria-checked={f.decided && f.scope === "care"} disabled={set.isPending} onClick={() => set.mutate({ _family_id: f.id, _scope: "care" })} style={segStyle(f.decided && f.scope === "care")}>Care updates only</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {ctx.role === "family" && (
        <div style={ruled}>
          <div style={{ ...caps, marginBottom: 6 }}>What’s shared with you</div>
          <div style={{ fontSize: 13, lineHeight: 1.55 }}>
            {ctx.scope === "full"
              ? `${ctx.client?.first_name} has given you full access: care notes and visits, budgets, invoices & approvals, requesting services and cancelling visits.`
              : `${ctx.client?.first_name} has shared care updates with you: visits, care notes and wellbeing.`}
          </div>
        </div>
      )}
      {(ctx.role === "participant" || ctx.role === "family") && (
        <div style={ruled}>
          <div style={{ ...caps, marginBottom: 6 }}>Help</div>
          <button type="button" className="btn btn-secondary btn-block" style={{ minHeight: 48 }}
            onClick={() => navigate(ctx.role === "family" ? "/m/f/help" : "/m/p/help")}>Get help from your care team</button>
        </div>
      )}
      <button type="button" className="btn btn-secondary btn-block" onClick={out} style={{ marginTop: 24, minHeight: 48 }}>Sign out</button>
    </div>
  );
}
