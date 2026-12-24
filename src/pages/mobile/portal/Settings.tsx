// Settings (the role tag in the header). Not a screen in the design — the design has no way to
// sign out of these portals — but the consent screen promises "you can change this anytime in
// Settings", so it carries:
//   · family sharing for participants: full / care updates only, stopping sharing altogether, and
//     nominating someone new (a pending contact staff approve; then the usual sharing choice)
//   · plan & goals, documents (participant and full-access family), forms the provider sent, and updates (the inbox)
//   · asking for a change (details or extra hours) and where those requests are up to
//   · feedback, complaints and incident reporting, filed with the participant's own provider
//     (mportal_speak_up; anonymous if wanted)
//   · signing out
import { CalendarFeedCard } from "@/components/calendar/CalendarFeedCard";
import { useState } from "react";
import { toast } from "sonner";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { usePortal } from "@/components/mobile/PortalLayout";
import { useChangeRequests, useFamilyNominations, usePortalAction } from "@/hooks/use-mobile-portal";
import { firstName, shortDate } from "@/lib/mobile-portal";
import { changeRequestTag, changeRequestTitle, validateChange, type ChangeRequest } from "@/lib/portal-plan";
import { nominationTag, validateNomination } from "@/lib/portal-docs";
import { LoadFail, caps, h1, muted, rowBtn, ruled, segStyle, smallBtn, sub } from "./ui";

export default function Settings() {
  const ctx = usePortal();
  const { signOut, user } = useAuth();
  const navigate = useNavigate();
  const [stopping, setStopping] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const set = usePortalAction<{ _family_id: string; _scope: "full" | "care" }>("mportal_set_family_access", {
    keys: ["mp-context"],
    onDone: (_r, a) => toast(a._scope === "full" ? "Full access saved" : "Care updates only saved"),
  });
  const revoke = usePortalAction<{ _family_id: string; _reason: string | null }>("mportal_revoke_family_access", {
    keys: ["mp-context"],
    onDone: () => { toast("Sharing stopped — they can no longer open your care in the app"); setStopping(null); setReason(""); },
  });
  const out = async () => { await signOut(); navigate("/m/login", { replace: true }); };
  const clientSide = ctx.role === "participant" || ctx.role === "family";
  const base = ctx.role === "family" ? "/m/f" : "/m/p";
  const canChange = ctx.role === "participant" || (ctx.role === "family" && ctx.scope === "full");

  return (
    <div data-screen-label="Settings">
      <div style={h1}>Settings</div>
      <div style={sub}>{user?.email}</div>

      {clientSide && (
        <div style={ruled}>
          <Link to={`${base}/plan`} style={{ ...rowBtn, textDecoration: "none" }}><span style={{ fontSize: 14, fontWeight: 600 }}>Plan &amp; goals</span><span aria-hidden>›</span></Link>
          {canChange && <Link to={`${base}/docs`} style={{ ...rowBtn, textDecoration: "none" }}><span style={{ fontSize: 14, fontWeight: 600 }}>Documents</span><span aria-hidden>›</span></Link>}
          <Link to={`${base}/forms`} style={{ ...rowBtn, textDecoration: "none" }}><span style={{ fontSize: 14, fontWeight: 600 }}>Forms</span><span aria-hidden>›</span></Link>
          <Link to="/m/inbox" style={{ ...rowBtn, textDecoration: "none" }}><span style={{ fontSize: 14, fontWeight: 600 }}>Updates</span><span aria-hidden>›</span></Link>
        </div>
      )}

      {clientSide && canChange && ctx.client?.id && (
        <div style={ruled}>
          <CalendarFeedCard kind="client" subjectId={ctx.client.id} />
        </div>
      )}

      {ctx.role === "participant" && (
        <div style={ruled}>
          <div style={{ ...caps, marginBottom: 6 }}>Sharing with your family</div>
          {(ctx.family ?? []).length === 0 && <div style={muted}>No family contacts are nominated yet. You can nominate someone below.</div>}
          {(ctx.family ?? []).map((f) => (
            <div key={f.id} style={{ padding: "12px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{f.name}</div>
              <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{[f.relationship, f.email].filter(Boolean).join(" · ")}</div>
              <div role="radiogroup" aria-label={`What ${firstName(f.name)} can see`} style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                <button type="button" role="radio" aria-checked={f.decided && f.scope === "full"} disabled={set.isPending} onClick={() => set.mutate({ _family_id: f.id, _scope: "full" })} style={segStyle(f.decided && f.scope === "full")}>Full access</button>
                <button type="button" role="radio" aria-checked={f.decided && f.scope === "care"} disabled={set.isPending} onClick={() => set.mutate({ _family_id: f.id, _scope: "care" })} style={segStyle(f.decided && f.scope === "care")}>Care updates only</button>
              </div>
              {stopping !== f.id && <button type="button" onClick={() => { setStopping(f.id); setReason(""); }} style={smallBtn}>Stop sharing with {firstName(f.name)}</button>}
              {stopping === f.id && (
                <div style={{ border: "2px solid var(--color-accent)", padding: "10px 12px", marginTop: 10 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "var(--color-accent-700)" }}>Stop sharing with {f.name}?</div>
                  <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 2, lineHeight: 1.5 }}>
                    They lose access to your care in the app straight away — visits, notes, budget and messages. They aren’t sent a message about it. To share again later, nominate them again below.
                  </div>
                  <div className="field" style={{ marginTop: 8 }}>
                    <label htmlFor={`stop-${f.id}`}>Reason (optional, kept on your record)</label>
                    <input id={`stop-${f.id}`} className="input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                    <button type="button" className="btn btn-primary" disabled={revoke.isPending} onClick={() => revoke.mutate({ _family_id: f.id, _reason: reason.trim() || null })} style={{ flex: 1, minHeight: 40 }}>{revoke.isPending ? "Stopping…" : "Stop sharing"}</button>
                    <button type="button" className="btn btn-ghost" onClick={() => { setStopping(null); setReason(""); }} style={{ minHeight: 40 }}>Keep</button>
                  </div>
                </div>
              )}
            </div>
          ))}
          <Nominate />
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

      {canChange && <ChangeRequests family={ctx.role === "family"} clientFirst={ctx.client?.first_name ?? ""} />}

      {clientSide && (
        <div style={ruled}>
          <div style={{ ...caps, marginBottom: 6 }}>Feedback &amp; complaints</div>
          <div style={{ fontSize: 12, color: "var(--color-neutral-700)", lineHeight: 1.5, marginBottom: 4 }}>Raising a concern never affects {ctx.role === "family" ? "the" : "your"} supports, and you can stay anonymous.</div>
          <Link to={`${base}/speak`} style={{ ...rowBtn, textDecoration: "none" }}><span style={{ fontSize: 14, fontWeight: 600 }}>Feedback, complaints or an incident</span><span aria-hidden>›</span></Link>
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

function ChangeRequests({ family, clientFirst }: { family: boolean; clientFirst: string }) {
  const q = useChangeRequests();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<ChangeRequest["kind"]>("update_details");
  const [details, setDetails] = useState("");
  const [hours, setHours] = useState("");
  const send = usePortalAction<{ _kind: string; _details: string | null; _hours: number | null }>("mportal_request_change", {
    keys: ["mp-changes"],
    onDone: () => { toast("Sent — the care team will review it"); setOpen(false); setDetails(""); setHours(""); },
  });
  const submit = () => {
    const err = validateChange(kind, details, hours);
    if (err) { toast.error(err); return; }
    send.mutate({ _kind: kind, _details: details.trim() || null, _hours: kind === "additional_hours" ? Number(hours) : null });
  };
  return (
    <div style={ruled}>
      <div style={{ ...caps, marginBottom: 6 }}>Ask for a change</div>
      {!open && (
        <button type="button" className="btn btn-secondary btn-block" onClick={() => setOpen(true)} style={{ minHeight: 44 }}>
          {family ? `Update ${clientFirst}’s details or ask for more hours` : "Update my details or ask for more hours"}
        </button>
      )}
      {open && (
        <div className="card" style={{ padding: 14 }}>
          <div role="radiogroup" aria-label="What to change" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" role="radio" aria-checked={kind === "update_details"} onClick={() => setKind("update_details")} style={segStyle(kind === "update_details")}>Update details</button>
            <button type="button" role="radio" aria-checked={kind === "additional_hours"} onClick={() => setKind("additional_hours")} style={segStyle(kind === "additional_hours")}>More hours each week</button>
          </div>
          {kind === "additional_hours" && (
            <div className="field" style={{ marginTop: 10 }}>
              <label htmlFor="chg-hours">Extra hours per week</label>
              <input id="chg-hours" className="input" type="number" min={1} max={80} inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} />
            </div>
          )}
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="chg-details">{kind === "update_details" ? "What should change?" : "Anything we should know? (optional)"}</label>
            <textarea id="chg-details" className="input" rows={3} maxLength={1000} value={details} onChange={(e) => setDetails(e.target.value)}
              placeholder={kind === "update_details" ? "e.g. new phone number, address, emergency contact" : "e.g. weekend support for community access"}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--font-body)" }} />
          </div>
          <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 6 }}>For a one-off extra visit, use Request extra support on Home — it only offers services the plan funds.</div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button type="button" className="btn btn-primary" disabled={send.isPending} onClick={submit} style={{ flex: 1, minHeight: 44 }}>{send.isPending ? "Sending…" : "Send"}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)} style={{ minHeight: 44 }}>Close</button>
          </div>
        </div>
      )}
      {q.isError && <LoadFail what="your change requests" retry={() => q.refetch()} />}
      {(q.data ?? []).map((r) => {
        const t = changeRequestTag(r);
        return (
          <div key={r.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{changeRequestTitle(r)}</span>
              <span className={`tag ${t.cls}`} style={{ flex: "0 0 auto" }}>{t.tag}</span>
            </div>
            {r.message && <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 2 }}>{r.message}</div>}
            {r.decision_note && <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 2 }}>Reply: {r.decision_note}</div>}
            <div style={{ fontSize: 11, color: "var(--color-neutral-500)", marginTop: 2 }}>Sent {shortDate(r.created_at.slice(0, 10))}{r.mine ? "" : " · by someone else on the record"}</div>
          </div>
        );
      })}
    </div>
  );
}

function Nominate() {
  const q = useFamilyNominations();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [rel, setRel] = useState("");
  const send = usePortalAction<{ _name: string; _email: string; _relationship: string | null; _note: string | null }>("mportal_nominate_family", {
    keys: ["mp-nominations"],
    onDone: () => { toast("Sent — your provider will check and approve them"); setOpen(false); setName(""); setEmail(""); setRel(""); },
  });
  const submit = () => {
    const err = validateNomination(name, email, rel);
    if (err) { toast.error(err); return; }
    send.mutate({ _name: name.trim(), _email: email.trim(), _relationship: rel.trim() || null, _note: null });
  };
  return (
    <div style={{ marginTop: 12 }}>
      {q.isError && <LoadFail what="your nominations" retry={() => q.refetch()} />}
      {(q.data ?? []).map((n) => {
        const t = nominationTag(n);
        return (
          <div key={n.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{n.name}</span>
              <span className={`tag ${t.cls}`} style={{ flex: "0 0 auto" }}>{t.tag}</span>
            </div>
            <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{[n.relationship, n.email].filter(Boolean).join(" · ")}</div>
          </div>
        );
      })}
      {!open && <button type="button" onClick={() => setOpen(true)} style={smallBtn}>Nominate a family member or carer</button>}
      {open && (
        <div className="card" style={{ padding: 14, marginTop: 10 }}>
          <div style={{ fontSize: 12, color: "var(--color-neutral-700)", lineHeight: 1.5 }}>
            Your provider checks every new contact first. Once they’re approved you choose what to share with them — nothing is shared before that.
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="nom-name">Their full name</label>
            <input id="nom-name" className="input" autoComplete="off" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="nom-email">Their email (they sign in with it)</label>
            <input id="nom-email" className="input" type="email" inputMode="email" autoComplete="off" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="nom-rel">How they’re related to you (optional)</label>
            <input id="nom-rel" className="input" maxLength={60} placeholder="e.g. Mother, carer, friend" value={rel} onChange={(e) => setRel(e.target.value)} />
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button type="button" className="btn btn-primary" disabled={send.isPending} onClick={submit} style={{ flex: 1, minHeight: 44 }}>{send.isPending ? "Sending…" : "Nominate"}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)} style={{ minHeight: 44 }}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
