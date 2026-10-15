// A month's statement, in the app: read it here, print it (the print sheet's "Save as PDF"),
// download it as CSV, or have it emailed to the login's address. Participant and full-access family
// (mportal_statement refuses care-updates-only contacts). Built from the same mportal_statement rows
// and print sheet as Budget → Statements, so plan-managed statements still carry no dollar figures.
import { useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { usePortal } from "@/components/mobile/PortalLayout";
import { portalFn, usePortalStatement } from "@/hooks/use-mobile-portal";
import { downloadText, money, monthName, portalError, shortDate, statementCsv } from "@/lib/mobile-portal";
import { statementHtml, statementKindLabel, statementMonthParam } from "@/lib/portal-plan";
import { statementResendMessage } from "@/lib/portal-docs";
import { printHtml } from "@/lib/print-html";
import { LoadFail, Spinner, caps, h1, muted, ruled, smallBtn, sub } from "./ui";

export default function Statement() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const allowed = !family || ctx.scope === "full";
  const month = statementMonthParam(useParams().month);
  const q = usePortalStatement(month, allowed);
  const [busy, setBusy] = useState<null | "print" | "email">(null);
  const budget = family ? "/m/f/budget" : "/m/p/budget";
  const provider = ctx.brand?.provider_name ?? "your provider";

  if (!allowed) return <Navigate to="/m/f" replace />;
  if (!month) return <Navigate to={budget} replace />;

  const s = q.data;
  const f = s?.funding ?? ctx.funding ?? "unknown";
  const aged = f === "aged_care";
  const withAmounts = f !== "plan_managed";
  const kindLabel = statementKindLabel(f);
  const total = (s?.rows ?? []).reduce((a, r) => a + Number(r.amount ?? 0), 0);

  const print = async () => {
    if (!s) return;
    setBusy("print");
    try {
      await printHtml(statementHtml({ rows: s.rows, withAmounts, monthLabel: monthName(month), provider, person: ctx.client?.name ?? "", kindLabel, agedCare: aged }));
    } catch (e) { toast.error(portalError(e)); } finally { setBusy(null); }
  };
  const csv = () => {
    if (!s) return;
    downloadText(`statement-${month.slice(0, 7)}.csv`, statementCsv(s.rows, f));
    toast(`${monthName(month)} statement downloaded`);
  };
  const email = async () => {
    setBusy("email");
    try {
      const r = await portalFn<{ ok?: boolean; delivery_configured?: boolean; emailed_to?: string; request_status?: string }>("mportal-statement-resend", { month });
      const said = statementResendMessage(r);
      if (said.ok) toast(said.text); else toast.error(said.text);
    } catch (e) { toast.error(portalError(e)); } finally { setBusy(null); }
  };

  return (
    <div data-screen-label={family ? "Family statement" : "Participant statement"}>
      <Link to={budget} style={{ fontSize: 13, color: "var(--color-accent-700)" }}>← {aged ? "Statements" : "Budget"}</Link>
      <div style={{ ...h1, marginTop: 6 }}>{monthName(month)} statement</div>
      <div style={sub}>{[ctx.client?.name, provider, kindLabel].filter(Boolean).join(" · ")}</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="the statement" retry={() => q.refetch()} />}
      {s && (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
            <button type="button" className="btn btn-primary" onClick={print} disabled={busy !== null} style={{ minHeight: 44 }}>
              {busy === "print" ? "Opening…" : "Print or save as PDF"}
            </button>
            <button type="button" onClick={csv} disabled={busy !== null} style={{ ...smallBtn, marginTop: 0 }}>Download CSV</button>
            <button type="button" onClick={email} disabled={busy !== null} style={{ ...smallBtn, marginTop: 0 }}>{busy === "email" ? "Sending…" : "Email it to me"}</button>
          </div>
          <div style={ruled}>
            <div style={{ ...caps, marginBottom: 6 }}>{kindLabel}</div>
            {s.rows.length === 0 && <div style={muted}>No completed services this month.</div>}
            {s.rows.map((r, i) => (
              <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "11px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{r.service}</div>
                  <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 2 }}>{[shortDate(r.date), r.worker, `${Number(r.hours).toFixed(2)} h`].filter(Boolean).join(" · ")}</div>
                </div>
                {withAmounts && (
                  <span style={{ fontSize: 13, fontWeight: 700, fontVariantNumeric: "tabular-nums", flex: "0 0 auto" }}>
                    {r.amount == null ? (aged ? "not yet charged" : "not yet invoiced") : money(r.amount)}
                  </span>
                )}
              </div>
            ))}
            {withAmounts && s.rows.length > 0 && (
              <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "2px solid var(--color-divider)", fontSize: 14 }}>
                <span style={{ fontWeight: 700 }}>{aged ? "Total charged" : "Total invoiced"}</span>
                <span style={{ fontFamily: "var(--font-heading)", fontWeight: 700 }}>{money(total)}</span>
              </div>
            )}
            {!withAmounts && <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 10 }}>Invoices for these services go to {family ? "the" : "your"} plan manager.</div>}
          </div>
        </>
      )}
    </div>
  );
}
