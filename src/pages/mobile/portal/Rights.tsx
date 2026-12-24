// "Your rights" — the aged care Statement of Rights (Aged Care Act 2024, s 23) in plain language, with a link to the
// legislation. The participant, or a family contact staff recorded as their legal nominee, can confirm in the app that
// they have read it; mportal_acknowledge_rights keeps who, for whom, which version and when, and tells the care team.
// Everyone in the portal can read the Statement; what was recorded is shown to the participant and full-access family.
import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { usePortal } from "@/components/mobile/PortalLayout";
import { usePortalAction, usePortalRights } from "@/hooks/use-mobile-portal";
import { shortDate } from "@/lib/mobile-portal";
import { PROVIDER_DUTY_NOTE, RIGHTS, STATEMENT_SOURCE, STATEMENT_VERSION, describeRecord } from "@/lib/aged-care-rights";
import { LoadFail, Spinner, caps, h1, muted, ruled, sub } from "./ui";

export default function Rights() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const q = usePortalRights();
  const [confirmed, setConfirmed] = useState(false);
  const ack = usePortalAction<{ _statement_version: string; _confirm: boolean }, { status?: string }>("mportal_acknowledge_rights", {
    keys: ["mp-rights"],
    onDone: (r) => {
      toast(r?.status === "already_acknowledged" ? "You had already confirmed this." : "Thank you. Your provider has been told.");
      setConfirmed(false);
    },
  });
  const plan = family ? "/m/f/plan" : "/m/p/plan";
  const d = q.data;
  const provider = d?.provider ?? ctx.brand?.provider_name ?? "your provider";
  const nominee = d?.signer?.role === "nominee";
  const forWhom = d?.client_name ?? ctx.client?.first_name ?? "the participant";
  // The text below is the version this app carries; confirming must name that version, and only while it is the one
  // in force (a newer app is needed once the Statement changes).
  const outdated = !!d && d.version !== STATEMENT_VERSION;

  return (
    <div data-screen-label={family ? "Family rights" : "Participant rights"}>
      <Link to={plan} style={{ fontSize: 13, color: "var(--color-accent-700)" }}>← Plan &amp; goals</Link>
      <div style={{ ...h1, marginTop: 6 }}>{family ? "Their rights in aged care" : "Your rights in aged care"}</div>
      <div style={sub}>The Statement of Rights in the Aged Care Act 2024, in plain language.</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="the Statement of Rights" retry={() => q.refetch()} />}
      {d && !d.applies && <div style={{ ...muted, marginTop: 14 }}>The Statement of Rights is for people receiving aged care. It doesn’t apply to this plan.</div>}
      {d?.applies && (
        <>
          {RIGHTS.map((g) => (
            <div key={g.heading} style={ruled}>
              <div style={{ ...caps, marginBottom: 6 }}>{g.heading}</div>
              {g.rights.map((r) => (
                <p key={r.ref} style={{ fontSize: 14, lineHeight: 1.55, margin: "6px 0" }}>{r.text}</p>
              ))}
            </div>
          ))}
          <div style={ruled}>
            <p style={{ fontSize: 13, lineHeight: 1.55, color: "var(--color-neutral-700)" }}>{PROVIDER_DUTY_NOTE}</p>
            <a href={STATEMENT_SOURCE.url} target="_blank" rel="noreferrer" style={{ fontSize: 13, fontWeight: 600, color: "var(--color-accent-700)" }}>
              Read the full Statement of Rights (section 23 of the Act) ›
            </a>
          </div>

          {d.allowed && (
            <div style={ruled}>
              <div style={{ ...caps, marginBottom: 6 }}>What {provider} has recorded</div>
              {(d.records ?? []).length === 0 && <div style={muted}>Nothing yet. {provider} should give you a copy and talk you through it when your services start.</div>}
              {(d.records ?? []).map((r, i) => (
                <div key={i} style={{ padding: "8px 0", borderBottom: "1px solid var(--color-neutral-300)", fontSize: 13, lineHeight: 1.5 }}>
                  <div style={{ fontWeight: 600 }}>{shortDate(r.given_on)}{r.source === "portal" ? " · in the app" : ""}</div>
                  <div style={{ color: "var(--color-neutral-700)" }}>{describeRecord(r)}</div>
                </div>
              ))}

              {d.acknowledged_by_me && (
                <div className="card" style={{ padding: 14, marginTop: 12 }}>
                  <span className="card-kicker">Acknowledged</span>
                  <div style={{ fontSize: 13, lineHeight: 1.55, marginTop: 6 }}>You have confirmed you read this version of the Statement of Rights. {provider} has a record of it.</div>
                </div>
              )}
              {!d.acknowledged_by_me && !d.can_acknowledge && (
                <div style={{ ...muted, marginTop: 10 }}>
                  {family ? `${forWhom}, or their recorded legal decision-maker, can confirm they have read this.` : "You can’t confirm this from here right now."}
                </div>
              )}
              {d.can_acknowledge && outdated && (
                <div style={{ ...muted, marginTop: 10 }}>The Statement of Rights has been updated. Refresh the app to read the new version before you confirm.</div>
              )}
              {d.can_acknowledge && !outdated && (
                <div className="card" style={{ padding: 14, marginTop: 12 }}>
                  <span className="card-kicker">{nominee ? `Confirm for ${forWhom}` : "Confirm you have read it"}</span>
                  {nominee && (
                    <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 6 }}>
                      {provider} has recorded you as {forWhom}’s {d.signer?.nominee_label ?? "legal nominee"}, so you can confirm this for them.
                    </div>
                  )}
                  <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 10, fontSize: 13, lineHeight: 1.45 }}>
                    <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} style={{ marginTop: 3 }} />
                    <span>{nominee ? `I have read the Statement of Rights on behalf of ${forWhom}.` : "I have read the Statement of Rights."}</span>
                  </label>
                  <div style={{ fontSize: 12, color: "var(--color-neutral-700)", lineHeight: 1.5, marginTop: 6 }}>
                    If anything is unclear, ask {provider} to go through it with you. That is part of their job.
                  </div>
                  <button type="button" className="btn btn-primary btn-block" style={{ marginTop: 12, minHeight: 48 }}
                    disabled={ack.isPending || !confirmed}
                    onClick={() => ack.mutate({ _statement_version: STATEMENT_VERSION, _confirm: true })}>
                    {ack.isPending ? "Saving…" : "Confirm"}
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
