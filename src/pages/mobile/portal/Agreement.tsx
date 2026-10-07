// Service agreement — read it and accept it: typed full LEGAL name + an explicit confirmation
// (mportal_accept_agreement keeps who, in what capacity, on whose behalf, when, the IP/browser where
// the gateway passes them, and a hash of exactly what was shown; the provider is told). Prices are
// shown to every signer, plan-managed included: what is signed shows what is agreed. Full-access
// family can read it; the participant signs, or a contact staff recorded as their legal nominee
// signs with their own legal name. Not a screen in the Worker design — reached from Plan & goals.
import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { usePortal } from "@/components/mobile/PortalLayout";
import { usePortalAction, usePortalAgreement } from "@/hooks/use-mobile-portal";
import { money, shortDate } from "@/lib/mobile-portal";
import { acceptanceLine, agreementTerm, lineDetail, validateAcceptance } from "@/lib/portal-docs";
import { LoadFail, Spinner, caps, h1, muted, ruled, sub } from "./ui";

export default function Agreement() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const q = usePortalAgreement();
  const [typed, setTyped] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const accept = usePortalAction<{ _agreement_id: string; _typed_name: string; _confirm: boolean }>("mportal_accept_agreement", {
    keys: ["mp-agreement", "mp-plan"],
    onDone: () => { toast("Signed — your provider has been told"); setTyped(""); setConfirmed(false); },
  });
  const plan = family ? "/m/f/plan" : "/m/p/plan";
  const d = q.data;
  const a = d?.agreement;
  const provider = d?.provider ?? ctx.brand?.provider_name ?? "your provider";
  const nominee = d?.signer?.role === "nominee";
  const legalName = d?.signer?.legal_name ?? d?.client_name ?? "";

  const submit = () => {
    if (!a || !legalName) return;
    const err = validateAcceptance(typed, legalName, confirmed, nominee);
    if (err) { toast.error(err); return; }
    accept.mutate({ _agreement_id: a.id, _typed_name: typed.trim(), _confirm: true });
  };

  return (
    <div data-screen-label={family ? "Family agreement" : "Participant agreement"}>
      <Link to={plan} style={{ fontSize: 13, color: "var(--color-accent-700)" }}>← Plan &amp; goals</Link>
      <div style={{ ...h1, marginTop: 6 }}>Service agreement</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="the agreement" retry={() => q.refetch()} />}
      {d && !d.allowed && <div style={{ ...muted, marginTop: 14 }}>The agreement is shared with family contacts who have full access.</div>}
      {d?.allowed && !a && <div style={{ ...muted, marginTop: 14 }}>No service agreement has been sent yet.</div>}
      {d?.allowed && a && (
        <>
          <div style={sub}>Between {d.client_name} and {provider} · version {a.version}{a.is_variation ? " (a change to your earlier agreement)" : ""}</div>
          <div style={ruled}>
            <div style={{ ...caps, marginBottom: 6 }}>Term</div>
            <div style={{ fontSize: 13 }}>{agreementTerm(a)}</div>
          </div>
          <div style={ruled}>
            <div style={{ ...caps, marginBottom: 6 }}>Supports {provider} will deliver</div>
            {a.lines.length === 0 && <div style={muted}>No supports are listed on this agreement. Ask {provider} before you sign.</div>}
            {a.lines.map((l, i) => (
              <div key={i} style={{ padding: "10px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{l.description}</div>
                <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 2 }}>
                  {[l.item_code, lineDetail(l)].filter(Boolean).join(" · ") || "—"}
                </div>
              </div>
            ))}
            {a.value != null && <div style={{ fontSize: 13, fontWeight: 600, marginTop: 10 }}>Total agreed value {money(a.value)}</div>}
            {d.money_shown && ctx.funding === "plan_managed" && <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 10 }}>Your plan manager pays {provider} for these supports at the prices above.</div>}
            {a.notes && <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 10, whiteSpace: "pre-wrap" }}>{a.notes}</div>}
          </div>

          <div style={ruled}>
            {a.status === "signed" && (
              <div className="card" style={{ padding: 14 }}>
                <span className="card-kicker">Signed</span>
                <div style={{ fontSize: 13, lineHeight: 1.55, marginTop: 6 }}>
                  {d.acceptance
                    ? acceptanceLine(d.acceptance, shortDate(d.acceptance.accepted_at.slice(0, 10)))
                    : `Signed${a.signed_at ? ` ${shortDate(a.signed_at.slice(0, 10))}` : ""}. ${provider} holds the signed copy.`}
                </div>
              </div>
            )}
            {a.status === "sent" && !d.can_sign && (
              <div style={muted}>Waiting for {ctx.client?.first_name ?? "the participant"} to sign it (or their legal nominee, if they have one).</div>
            )}
            {a.status === "sent" && d.can_sign && (
              <div className="card" style={{ padding: 14 }}>
                <span className="card-kicker">{nominee ? `Sign for ${d.signer?.on_behalf_of ?? d.client_name}` : "Sign the agreement"}</span>
                {nominee && (
                  <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 6 }}>
                    {provider} has recorded you as {d.signer?.on_behalf_of ?? d.client_name}’s {d.signer?.nominee_label ?? "legal nominee"}, so you can sign on their behalf.
                  </div>
                )}
                <div style={{ fontSize: 12, color: "var(--color-neutral-700)", lineHeight: 1.5, marginTop: 6 }}>
                  Read the supports and prices above. If anything is wrong, message the coordinator instead of signing. Signing in the app is the same as signing on paper; you can ask {provider} for a copy at any time.
                </div>
                <div className="field" style={{ marginTop: 10 }}>
                  <label htmlFor="sa-name">{nominee ? `Type your own full legal name (${legalName})` : `Type your full legal name (${legalName})`}</label>
                  <input id="sa-name" className="input" autoComplete="name" value={typed} maxLength={160} onChange={(e) => setTyped(e.target.value)} />
                </div>
                <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 10, fontSize: 13, lineHeight: 1.45 }}>
                  <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} style={{ marginTop: 3 }} />
                  <span>{nominee ? `I have read this service agreement and I agree to it on behalf of ${d.signer?.on_behalf_of ?? d.client_name}.` : "I have read this service agreement and I agree to it."}</span>
                </label>
                <button type="button" className="btn btn-primary btn-block" disabled={accept.isPending} onClick={submit} style={{ marginTop: 12, minHeight: 48 }}>
                  {accept.isPending ? "Signing…" : "Sign the agreement"}
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
