// "Plan & goals" — the active, approved care plan the requests are drawn from: its dates, the goals
// the care team works towards with the participant, and the service agreement's status. Not a
// screen in the Worker design (see the PR's deviations); reached from Home and Settings. Staged
// "suggested updates" never show here until a person on the care team has approved them. A sent
// agreement links to the Agreement screen, where the participant reads and signs it.
import { orgToday } from "@/lib/org-date";
import { Link } from "react-router-dom";
import { usePortal } from "@/components/mobile/PortalLayout";
import { usePortalHome, usePortalPlan } from "@/hooks/use-mobile-portal";
import { longDay, money } from "@/lib/mobile-portal";
import { agreementCopy, goalTag, goalTarget } from "@/lib/portal-plan";
import { Bar, LoadFail, Spinner, caps, h1, muted, ruled, sub } from "./ui";

export default function Plan() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const q = usePortalPlan();
  const home = usePortalHome();
  const today = home.data?.today ?? orgToday();
  const clientFirst = ctx.client?.first_name ?? "";
  const provider = ctx.brand?.provider_name ?? "your provider";
  const back = family ? "/m/f" : "/m/p";

  return (
    <div data-screen-label={family ? "Family plan" : "Participant plan"}>
      <Link to={back} style={{ fontSize: 13, color: "var(--color-accent-700)" }}>← Home</Link>
      <div style={{ ...h1, marginTop: 6 }}>Plan &amp; goals</div>
      <div style={sub}>{family ? `${clientFirst}’s care plan, as their nominated family contact.` : "Your care plan and the goals your care team is working on with you."}</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="the plan" retry={() => q.refetch()} />}
      {q.data && !q.data.shared && (
        <div style={{ ...muted, marginTop: 14 }}>The plan is shared once {clientFirst || "they"} has chosen what to share with you.</div>
      )}
      {q.data?.shared && (
        <>
          <div style={ruled}>
            <div style={{ ...caps, marginBottom: 6 }}>Current plan</div>
            {!q.data.plan
              ? <div style={muted}>No approved care plan is on record yet. Your coordinator will add it once it’s agreed.</div>
              : (
                <div style={{ fontSize: 13, lineHeight: 1.6 }}>
                  <div style={{ fontWeight: 600 }}>{q.data.plan.segment === "aged_care" ? `Support at Home${q.data.plan.level ? ` · classification ${q.data.plan.level}` : ""}` : "NDIS plan"}</div>
                  <div style={{ color: "var(--color-neutral-700)" }}>
                    {q.data.plan.start ? longDay(q.data.plan.start) : "—"} – {q.data.plan.end ? longDay(q.data.plan.end) : "no end date"}
                  </div>
                </div>
              )}
          </div>

          <div style={ruled}>
            <div style={{ ...caps, marginBottom: 6 }}>Goals</div>
            {(q.data.goals ?? []).length === 0 && <div style={muted}>No goals are recorded on the plan yet.</div>}
            {(q.data.goals ?? []).map((g) => {
              const t = goalTag(g.status);
              const target = goalTarget(g, today);
              return (
                <div key={g.id} style={{ padding: "12px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
                    <span style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.4 }}>{g.goal}</span>
                    <span className={`tag ${t.cls}`} style={{ flex: "0 0 auto" }}>{t.tag}</span>
                  </div>
                  {g.progress_pct != null && <Bar pct={g.progress_pct} height={6} />}
                  <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 4 }}>
                    {[g.progress_pct != null ? `${g.progress_pct}% of the way` : null, target].filter(Boolean).join(" · ") || (g.category ? g.category.replace(/_/g, " ") : "")}
                  </div>
                </div>
              );
            })}
          </div>

          <div style={ruled}>
            <div style={{ ...caps, marginBottom: 6 }}>Service agreement</div>
            {(() => {
              const a = agreementCopy(q.data.agreement, provider);
              if (!a) return <div style={muted}>No service agreement has been sent yet.</div>;
              return (
                <div className="card" style={{ padding: 14 }}>
                  <span className="card-kicker">{a.head}</span>
                  <div style={{ fontSize: 13, lineHeight: 1.55, marginTop: 6 }}>{a.body}</div>
                  {(q.data.agreement?.services ?? []).length > 0 && (
                    <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 6 }}>Covers: {q.data.agreement!.services.join(", ")}</div>
                  )}
                  {q.data.agreement?.value != null && (
                    <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 4 }}>Agreed value {money(q.data.agreement.value)}</div>
                  )}
                  {(!family || ctx.scope === "full") && (
                    <Link to={family ? "/m/f/agreement" : "/m/p/agreement"} className={!family && q.data.agreement?.status === "sent" ? "btn btn-primary btn-block" : undefined}
                      style={!family && q.data.agreement?.status === "sent"
                        ? { marginTop: 10, minHeight: 44, textDecoration: "none", display: "flex", alignItems: "center", justifyContent: "center" }
                        : { display: "inline-block", marginTop: 8, fontSize: 13, fontWeight: 600, color: "var(--color-accent-700)" }}>
                      {!family && q.data.agreement?.status === "sent" ? "Read and sign the agreement" : "Read the agreement ›"}
                    </Link>
                  )}
                </div>
              );
            })()}
          </div>
        </>
      )}
      {/* Aged Care Act 2024: the Statement of Rights is for every aged care client and everyone helping them. */}
      {ctx.funding === "aged_care" && (
        <div style={ruled}>
          <div style={{ ...caps, marginBottom: 6 }}>{family ? "Their rights" : "Your rights"}</div>
          <Link to={family ? "/m/f/rights" : "/m/p/rights"} style={{ fontSize: 13, fontWeight: 600, color: "var(--color-accent-700)" }}>
            Read the Statement of Rights ›
          </Link>
        </div>
      )}
    </div>
  );
}
