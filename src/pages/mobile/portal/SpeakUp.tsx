// "Feedback & complaints" for the participant / family login. Filed with the participant's own
// provider through mportal_speak_up (its feedback register, or its intake queue for incident
// reports) — not the PRTCAS public forms, which file everything under the platform and never
// reached the provider. Anonymous if wanted; complaints can be kept confidential (the provider's administrators only).
import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { usePortal } from "@/components/mobile/PortalLayout";
import { usePortalAction, usePortalHome } from "@/hooks/use-mobile-portal";
import { SPEAK_UP_KINDS, validateSpeakUp, type SpeakUpKind } from "@/lib/portal-plan";
import { h1, segStyle, sub } from "./ui";

export default function SpeakUp() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const home = usePortalHome();
  const today = home.data?.today ?? new Date().toLocaleDateString("en-CA");
  const provider = ctx.brand?.provider_name ?? "your provider";
  const [kind, setKind] = useState<SpeakUpKind>("feedback");
  const [body, setBody] = useState("");
  const [anon, setAnon] = useState(false);
  const [confidential, setConfidential] = useState(false);
  const [day, setDay] = useState("");
  const [sent, setSent] = useState<SpeakUpKind | null>(null);
  const send = usePortalAction<{ _kind: SpeakUpKind; _body: string; _anonymous: boolean; _confidential: boolean; _incident_date: string | null }>("mportal_speak_up", {
    keys: [],
    onDone: (_r, a) => { setSent(a._kind); setBody(""); setDay(""); toast("Sent to " + provider); },
  });
  const meta = SPEAK_UP_KINDS.find((k) => k.kind === kind)!;
  const submit = () => {
    const err = validateSpeakUp(kind, body, day, today);
    if (err) { toast.error(err); return; }
    send.mutate({ _kind: kind, _body: body.trim(), _anonymous: anon, _confidential: kind === "complaint" && confidential, _incident_date: kind === "incident" && day ? day : null });
  };

  return (
    <div data-screen-label="Feedback and complaints">
      <Link to="/m/me" style={{ fontSize: 13, color: "var(--color-accent-700)" }}>← Settings</Link>
      <div style={{ ...h1, marginTop: 6 }}>Feedback &amp; complaints</div>
      <div style={sub}>Goes straight to {provider}. Raising a concern never affects {family ? "the" : "your"} supports.</div>

      {sent && (
        <div className="card" role="status" style={{ marginTop: 14, padding: 14 }}>
          <div className="card-title">{sent === "incident" ? "Incident report sent" : sent === "complaint" ? "Complaint lodged" : "Thank you — sent"}</div>
          <div className="card-meta" style={{ marginTop: 4, lineHeight: 1.5 }}>
            {sent === "incident"
              ? `${provider}’s managers have been told. If anyone is in danger now, call 000.`
              : sent === "complaint"
                ? `${provider} will acknowledge it and work to resolve it. You can also contact the NDIS Quality and Safeguards Commission on 1800 035 544.`
                : `${provider}’s managers will read it.`}
          </div>
          <button type="button" className="btn btn-ghost" onClick={() => setSent(null)} style={{ marginTop: 8, minHeight: 40 }}>Send another</button>
        </div>
      )}

      {!sent && (
        <div style={{ marginTop: 14 }}>
          <div role="radiogroup" aria-label="What would you like to send" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {SPEAK_UP_KINDS.map((k) => (
              <button key={k.kind} type="button" role="radio" aria-checked={kind === k.kind} onClick={() => setKind(k.kind)} style={segStyle(kind === k.kind)}>{k.label}</button>
            ))}
          </div>
          {kind === "incident" && (
            <div style={{ fontSize: 12, color: "var(--color-accent-700)", marginTop: 10, lineHeight: 1.5 }}>If someone is in danger or hurt right now, call 000 first.</div>
          )}
          {kind === "incident" && (
            <div className="field" style={{ marginTop: 10 }}>
              <label htmlFor="su-day">Day it happened (optional)</label>
              <input id="su-day" className="input" type="date" max={today} value={day} onChange={(e) => setDay(e.target.value)} />
            </div>
          )}
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="su-body">{meta.lead}</label>
            <textarea id="su-body" className="input" rows={6} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--font-body)" }} />
          </div>
          <label style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 10, fontSize: 13, lineHeight: 1.45, minHeight: 44 }}>
            <input type="checkbox" checked={anon} onChange={(e) => setAnon(e.target.checked)} style={{ width: 20, height: 20, marginTop: 1 }} />
            <span>Send without my name or email{kind === "incident" ? ` (it stays linked to ${family ? (ctx.client?.first_name ?? "the participant") + "’s" : "your"} care record so it can be followed up)` : ""}</span>
          </label>
          {kind === "complaint" && (
            <label style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 4, fontSize: 13, lineHeight: 1.45, minHeight: 44 }}>
              <input type="checkbox" checked={confidential} onChange={(e) => setConfidential(e.target.checked)} style={{ width: 20, height: 20, marginTop: 1 }} />
              <span>Keep it confidential — only {provider}’s administrators can read it</span>
            </label>
          )}
          <button type="button" className="btn btn-primary btn-block" disabled={send.isPending} onClick={submit} style={{ marginTop: 12, minHeight: 48 }}>
            {send.isPending ? "Sending…" : "Send"}
          </button>
        </div>
      )}
    </div>
  );
}
