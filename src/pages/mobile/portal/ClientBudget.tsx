// Worker design → "Participant budget" / "Family budget" (ptabs|ftabs/budget). What shows depends on
// how the plan is funded:
//   self-managed  → funding lanes, invoices to approve or query, statements, recent activity
//   plan-managed  → lanes as proportions only; "invoices go to your plan manager" — no dollar figures
//   NDIA-managed  → lanes, and the provider's PRODA bulk-claim status
//   aged care     → "Statements": itemised service charges, and the provider's issued Support at Home monthly
//                   statements (with the participant contribution invoice), from mportal_sah_statements
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Link, Navigate } from "react-router-dom";
import { usePortal } from "@/components/mobile/PortalLayout";
import { mcall, portalFn, usePortalAction, usePortalBudget, usePortalHome } from "@/hooks/use-mobile-portal";
import { budgetSub, dayLabel, downloadText, firstName, groupNote, money, monthName, monthOnly, paceNote, planGroups, portalError, shortDate, statementCsv, type Funding } from "@/lib/mobile-portal";
import { Bar, LoadFail, Spinner, caps, h1, muted, ruled, rowBtn, smallBtn, sub } from "./ui";
import { statementHtml, statementKindLabel, type StatementRow } from "@/lib/portal-plan";
import { printHtml } from "@/lib/print-html";
import { statementResendMessage } from "@/lib/portal-docs";

interface SahPortalStatement {
  id: string;
  period_month: string;
  is_final: boolean;
  contribution_total: number | string;
  adjustments_total: number | string;
  invoice_number: string | null;
  invoice_total: number | string | null;
  invoice_status: string | null;
  invoice_due: string | null;
}

export default function ClientBudget() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const allowed = !family || ctx.scope === "full";
  const q = usePortalBudget(allowed);
  const home = usePortalHome();
  // The provider's issued Support at Home statements (program manual ch. 17), each with the HTML exactly as issued.
  const sahStatements = useQuery({
    queryKey: ["mp-sah-statements", ctx.client?.id],
    queryFn: () => mcall<SahPortalStatement[]>("mportal_sah_statements"),
    enabled: allowed && q.data?.funding === "aged_care",
  });
  const today = home.data?.today ?? new Date().toISOString().slice(0, 10);
  const [busyMonth, setBusyMonth] = useState<string | null>(null);
  const coordFirst = firstName(ctx.coordinator?.split(",")[0]) || "your coordinator";
  const provider = ctx.brand?.provider_name ?? "your provider";
  const act = usePortalAction<{ _invoice_id: string; _action: "approve" | "query" }>("mportal_invoice_action", {
    onDone: (_r, a) => toast(a._action === "approve" ? `Approved — ${provider} has been told it’s OK to be paid` : `Query sent to ${coordFirst} — the invoice is on hold`),
  });

  if (!allowed) return <Navigate to="/m/f" replace />;
  if (q.isLoading) return <Spinner />;
  if (q.isError || !q.data) return <LoadFail what="your budget" retry={() => q.refetch()} />;
  const b = q.data;
  const f: Funding = b.funding;
  const aged = f === "aged_care";
  const clientFirst = family ? ctx.client?.first_name ?? null : null;

  // Design: "Spend by category & provider · PDF". The PDF is the statement page through the print
  // sheet (Save as PDF); the CSV stays for spreadsheets. Both come from mportal_statement.
  const fetchStatement = (m: string) => mcall<{ rows: StatementRow[] }>("mportal_statement", { _month: m });
  const download = async (m: string) => {
    setBusyMonth(m);
    try {
      const st = await fetchStatement(m);
      downloadText(`statement-${m.slice(0, 7)}.csv`, statementCsv(st.rows, f));
      toast(`${monthName(m)} statement downloaded`);
    } catch (e) { toast.error(portalError(e)); } finally { setBusyMonth(null); }
  };
  // Printed from a hidden frame (no pop-up for blockers to refuse); the print sheet saves the PDF.
  const openPdf = async (m: string) => {
    setBusyMonth(m);
    try {
      const st = await fetchStatement(m);
      await printHtml(statementHtml({
        rows: st.rows, withAmounts: f !== "plan_managed", monthLabel: monthName(m), provider,
        person: ctx.client?.name ?? "", kindLabel: statementKindLabel(f), agedCare: aged,
      }));
    } catch (e) { toast.error(portalError(e)); } finally { setBusyMonth(null); }
  };

  // Desktop design → Portal Requests "Statement re-send — July": emailed to the login's address by
  // mportal-statement-resend, which files the request and auto-completes it once queued.
  const emailStatement = async (m: string) => {
    setBusyMonth(m);
    try {
      const r = await portalFn<{ ok?: boolean; delivery_configured?: boolean; emailed_to?: string; request_status?: string }>("mportal-statement-resend", { month: m });
      const said = statementResendMessage(r);
      if (said.ok) toast(said.text); else toast.error(said.text);
    } catch (e) { toast.error(portalError(e)); } finally { setBusyMonth(null); }
  };

  const awaiting = b.invoices.filter((i) => (i.status === "sent" || i.status === "overdue") && !i.approved_at);
  const settled = b.invoices.filter((i) => !awaiting.includes(i));
  const chargesTotal = b.charges.reduce((a, c) => a + Number(c.amt ?? 0), 0);

  return (
    <div data-screen-label={family ? "Family budget" : "Participant budget"}>
      <div style={h1}>{aged ? "Statements" : "Budget"}</div>
      <div style={sub}>{budgetSub(f, ctx.plan, clientFirst)}</div>
      {family && <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 4 }}>Shared with you as {ctx.client?.first_name}’s authorised contact.</div>}

      {!aged && (
        <>
          {b.buckets.length === 0 && <div style={{ ...muted, marginTop: 14 }}>No funding categories are recorded for this plan yet.</div>}
          <div style={{ marginTop: 14, display: "flex", gap: 10, overflowX: "auto", paddingBottom: 8 }}>
            {b.buckets.map((ln) => (
              <div key={ln.name} style={{ flex: "0 0 132px", minWidth: 132, border: "2px solid var(--color-divider)", padding: "10px 12px" }}>
                <div style={{ fontSize: 10, letterSpacing: ".1em", textTransform: "uppercase", fontWeight: 700, lineHeight: 1.4 }}>{ln.name}</div>
                <Bar pct={ln.pct} height={6} accentOver={65} />
                <div style={{ fontFamily: "var(--font-heading)", fontSize: 15, fontWeight: 700, marginTop: 8 }}>{ln.total != null ? `${money((ln.total ?? 0) - (ln.used ?? 0), false)} left` : `${ln.pct ?? 0}% used`}</div>
                <div style={{ fontSize: 10, color: "var(--color-neutral-600)", marginTop: 2 }}>{paceNote(ln, today)}</div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 8 }}>
            {planGroups(b.buckets).map((g) => (
              <div key={g.name} style={{ padding: "10px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, gap: 8 }}>
                  <span style={{ fontWeight: 600 }}>{g.name}</span>
                  <span style={{ fontVariantNumeric: "tabular-nums" }}>{g.total != null ? `${money((g.total ?? 0) - (g.used ?? 0), false)} left of ${money(g.total, false)}` : `${g.pct ?? 0}% used`}</span>
                </div>
                <Bar pct={g.pct} />
                {!family && <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 4 }}>{groupNote(g, today)}</div>}
              </div>
            ))}
          </div>
        </>
      )}

      {/* Design: the family budget has the lanes, invoices and statements only — no funding-route cards. */}
      {!family && f === "plan_managed" && (
        <div className="card" style={{ marginTop: 18, padding: 14 }}>
          <span className="card-kicker">Plan-managed</span>
          <div style={{ fontSize: 13, lineHeight: 1.55, marginTop: 6 }}>
            Invoices go straight to {family ? "the" : "your"} plan manager{b.plan_managed?.plan_manager ? <>, <strong>{b.plan_managed.plan_manager}</strong>,</> : ""} for approval — nothing for you to action.
            {b.plan_managed?.latest && <> {b.plan_managed.latest.number} was sent {shortDate(b.plan_managed.latest.issued)} and {b.plan_managed.latest.decision === "approved" ? "has been approved" : b.plan_managed.latest.decision === "rejected" ? "was queried by them" : "is awaiting their approval"}.</>}
          </div>
        </div>
      )}
      {!family && f === "ndia_managed" && (
        <div className="card" style={{ marginTop: 18, padding: 14 }}>
          <span className="card-kicker">NDIA-managed</span>
          <div style={{ fontSize: 13, lineHeight: 1.55, marginTop: 6 }}>
            Claims are submitted directly to the NDIA through PRODA (bulk claim file).
            {b.ndia?.lines ? <> Last batch: {b.ndia.lines} line {b.ndia.lines === 1 ? "item" : "items"}, submitted {shortDate(b.ndia.submitted)} — {(b.ndia.statuses ?? []).join(", ").replace(/_/g, " ") || "processing"}.</> : " Nothing has been claimed yet."}
          </div>
        </div>
      )}
      {aged && (
        <>
          {!family && <div className="card" style={{ marginTop: 18, padding: 14 }}>
            <span className="card-kicker">Support at Home</span>
            <div style={{ fontSize: 13, lineHeight: 1.55, marginTop: 6 }}>{family ? `${ctx.client?.first_name}’s` : "Your"} provider manages the package funding. Each month {family ? "they get" : "you get"} a statement of the services, the government’s subsidy and {family ? "their" : "your"} contribution; any contribution is invoiced with it. Clinical care, including personal care from 1 October 2026, has no contribution. Below are this month’s itemised service charges.</div>
          </div>}
          <div style={family ? { ...ruled, marginTop: 14 } : ruled}>
            <div style={{ ...caps, marginBottom: 6 }}>Itemised services · {monthOnly(b.month)}</div>
            {b.charges.length === 0 && <div style={muted}>No charges yet this month.</div>}
            {b.charges.map((c, i) => (
              <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "11px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
                <div style={{ minWidth: 0 }}><div style={{ fontSize: 13, fontWeight: 600 }}>{c.what}</div><div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 2 }}>{[dayLabel(c.date, today), c.who].filter(Boolean).join(" · ")}</div></div>
                <span style={{ fontSize: 13, fontWeight: 700, fontVariantNumeric: "tabular-nums", flex: "0 0 auto" }}>{money(c.amt)}</span>
              </div>
            ))}
            {!family && (
              <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "2px solid var(--color-divider)", fontSize: 14 }}>
                <span style={{ fontWeight: 700 }}>{monthOnly(b.month)} to date</span><span style={{ fontFamily: "var(--font-heading)", fontWeight: 700 }}>{money(chargesTotal)}</span>
              </div>
            )}
          </div>
        </>
      )}

      {aged && (
        <div style={ruled}>
          <div style={{ ...caps, marginBottom: 6 }}>Support at Home statements</div>
          {sahStatements.isLoading && <div style={muted}>Loading…</div>}
          {sahStatements.isError && <div style={muted}>Couldn’t load the statements.</div>}
          {sahStatements.data && sahStatements.data.length === 0 && <div style={muted}>Your provider hasn’t issued a monthly statement yet.</div>}
          {(sahStatements.data ?? []).map((st) => (
            <div key={st.id} style={{ ...rowBtn, cursor: "default" }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{monthName(st.period_month)} {st.is_final ? "final statement" : "statement"}</div>
                <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 2 }}>
                  {st.invoice_number
                    ? `Contribution invoice ${st.invoice_number}: ${money(Number(st.invoice_total ?? 0))}${st.invoice_due ? `, due ${shortDate(st.invoice_due)}` : ""}${st.invoice_status === "paid" ? " (paid)" : ""}`
                    : "No contribution to pay"}
                </div>
              </div>
              <button type="button" disabled={busyMonth === st.id} style={{ ...smallBtn, marginTop: 0 }}
                aria-label={`View the ${monthName(st.period_month)} Support at Home statement`}
                onClick={async () => {
                  setBusyMonth(st.id);
                  try { await printHtml(await mcall<string>("mportal_sah_statement_html", { _statement_id: st.id })); }
                  catch (e) { toast.error(portalError(e)); } finally { setBusyMonth(null); }
                }}>View / PDF</button>
            </div>
          ))}
        </div>
      )}

      {f === "self_managed" && awaiting.map((i) => (
        <div key={i.id} className="card elev-sm" style={{ marginTop: 18, padding: 14, borderLeft: "4px solid var(--color-accent)" }}>
          <span className="card-kicker" style={{ color: "var(--color-accent-700)" }}>{family ? "Awaiting approval · you’re authorised" : "Awaiting your approval"}</span>
          <div className="card-title" style={{ marginTop: 6, fontSize: 16 }}>Invoice {i.number} · {money(i.total)}</div>
          <div className="card-meta" style={{ marginTop: 2 }}>{[i.service, i.date ? shortDate(i.date) : null, `${i.lines || 1} ${i.lines === 1 ? "service" : "services"} from ${provider}`].filter(Boolean).join(" · ")}</div>
          <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
            <button type="button" className="btn btn-primary" disabled={act.isPending} onClick={() => act.mutate({ _invoice_id: i.id, _action: "approve" })} style={{ flex: 1, minHeight: 44 }}>Approve</button>
            <button type="button" className="btn btn-ghost" disabled={act.isPending} onClick={() => act.mutate({ _invoice_id: i.id, _action: "query" })} style={{ minHeight: 44 }}>Query</button>
          </div>
        </div>
      ))}
      {f === "self_managed" && settled.slice(0, 4).map((i) => (
        <div key={i.id} className="card" style={{ marginTop: 12, padding: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
            <span className="card-kicker">Invoice {i.number} · {money(i.total)}</span>
            <span className={`tag ${i.status === "disputed" ? "tag-outline" : "tag-accent"}`}>{i.status === "disputed" ? `Queried — ${coordFirst} notified` : i.status === "paid" ? "Paid" : "Approved"}</span>
          </div>
        </div>
      ))}

      <div style={ruled}>
        <div style={{ ...caps, marginBottom: 6 }}>Statements</div>
        {b.statement_months.length === 0 && <div style={muted}>Monthly statements appear here after the first month of services.</div>}
        {b.statement_months.map((m) => (
          <div key={m} style={{ ...rowBtn, cursor: "default" }}>
            <div><div style={{ fontSize: 13, fontWeight: 600 }}>{monthName(m)} statement</div><div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 2 }}>{statementKindLabel(f)}</div></div>
            <div style={{ display: "flex", gap: 6, flex: "0 0 auto" }}>
              <Link to={`${family ? "/m/f" : "/m/p"}/statement/${m.slice(0, 7)}`} style={{ ...smallBtn, marginTop: 0, textDecoration: "none", display: "inline-flex", alignItems: "center" }} aria-label={`View the ${monthName(m)} statement`}>View</Link>
              <button type="button" onClick={() => openPdf(m)} disabled={busyMonth === m} style={{ ...smallBtn, marginTop: 0 }} aria-label={`${monthName(m)} statement as PDF`}>PDF</button>
              <button type="button" onClick={() => download(m)} disabled={busyMonth === m} style={{ ...smallBtn, marginTop: 0 }} aria-label={`${monthName(m)} statement as CSV`}>CSV</button>
              <button type="button" onClick={() => emailStatement(m)} disabled={busyMonth === m} style={{ ...smallBtn, marginTop: 0 }} aria-label={`Email me the ${monthName(m)} statement`}>Email</button>
            </div>
          </div>
        ))}
      </div>

      {!aged && !family && (
        <div style={ruled}>
          <div style={{ ...caps, marginBottom: 6 }}>Recent activity</div>
          {b.activity.length === 0 && <div style={muted}>No spending recorded yet.</div>}
          {b.activity.map((t, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "11px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
              <div style={{ minWidth: 0 }}><div style={{ fontSize: 13, fontWeight: 600 }}>{t.what ?? "Budget update"}</div><div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 2 }}>{dayLabel(t.at.slice(0, 10), today)}</div></div>
              <div style={{ textAlign: "right", flex: "0 0 auto" }}>
                {t.amt != null && <div style={{ fontSize: 13, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{money(t.amt)}</div>}
                {t.new && <span className="tag tag-accent">New</span>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
