// Worker design → Work › Pay slips: each pay, then its lines (from the pay run's own breakdown) and
// the full pay slip to save as PDF.
import { useState } from "react";
import { format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { usePayContext, usePayslipDetail, usePayslips, type PayslipListRow } from "@/hooks/use-worker-work";
import { money, payRows } from "@/lib/worker-work";
import { emptyText, LoadError } from "@/components/mobile/ds";
import { payslipTaxBasis } from "../../../../supabase/functions/_shared/payslip";

const rowStyle: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, width: "100%", padding: "13px 0", background: "none", border: 0, borderBottom: "1px solid var(--color-neutral-300)", cursor: "pointer", minHeight: 44, fontFamily: "var(--font-body)", color: "var(--color-text)" };
const payDate = (p: PayslipListRow) => format(parseISO((p.paid_at ?? p.period_end).slice(0, 10)), "EEE, d MMM yyyy");

export function PaySlips() {
  const { session } = useWorkerSession();
  const { data: slips = [], isLoading, isError, refetch, isFetching } = usePayslips();
  const { data: ctx } = usePayContext();
  const [sel, setSel] = useState<PayslipListRow | null>(null);
  const { data: detail, isLoading: loadingDetail, isError: detailError, refetch: refetchDetail, isFetching: fetchingDetail } = usePayslipDetail(sel?.kind === "entry" ? sel.id : null);
  const [busy, setBusy] = useState(false);

  const employerLine = ctx ? `${ctx.employer} · ${ctx.frequency}` : "";
  const employerLine2 = ctx ? `${ctx.employer}${ctx.account_mask ? ` · paid to account ${ctx.account_mask}` : ""}` : "";

  // The same full pay slip the web portal prints; the phone's print sheet saves it as a PDF.
  const download = async () => {
    if (!sel || !session) return;
    const w = window.open("", "_blank");
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("generate-payslip", { body: { payroll_entry_id: sel.id, worker_session_token: session.token } });
      const html = (data as { html?: string } | null)?.html;
      if (error || !html) throw new Error("unavailable");
      if (!w) { toast.error("Allow pop-ups to save your pay slip."); return; }
      w.document.write(html); w.document.close();
      setTimeout(() => { try { w.focus(); w.print(); } catch { /* the slip stays open to save */ } }, 400);
    } catch {
      w?.close();
      toast.error("Couldn’t open that pay slip — try again.");
    } finally {
      setBusy(false);
    }
  };

  if (isError) return <LoadError what="your pay slips" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Loader2 className="h-6 w-6 animate-spin" /></div>;

  if (!sel) {
    return (
      <div data-screen-label="Pay slips">
        {slips.length === 0 && <div style={emptyText}>No pay slips yet. They appear here after each pay run.</div>}
        {slips.map((p) => (
          <button key={p.id} type="button" onClick={() => setSel(p)} style={rowStyle}>
            <div style={{ textAlign: "left" }}><div style={{ fontSize: 14, fontWeight: 600 }}>{payDate(p)}</div><div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{employerLine}</div></div>
            <span style={{ fontFamily: "var(--font-heading)", fontWeight: 700, fontSize: 15, flex: "0 0 auto" }}>{money(p.net_salary)}</span>
          </button>
        ))}
      </div>
    );
  }

  const taxBasis = sel.kind === "entry" && detail ? payslipTaxBasis(detail.breakdown?.taxBasis) : null;
  const rows = sel.kind === "entry"
    ? (detail ? payRows(detail, ctx?.super_fund ?? null) : [])
    : [{ k: "Gross earnings", v: money(sel.gross_salary) }, { k: "Deductions", v: `−${money(sel.deductions)}` }];
  return (
    <div data-screen-label="Pay slips">
      <button type="button" className="btn btn-ghost" onClick={() => setSel(null)} style={{ minHeight: 40, marginBottom: 10 }}>← All pay slips</button>
      <div style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700 }}>{payDate(sel)}</div>
      <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{employerLine2}</div>
      <div style={{ marginTop: 14 }}>
        {sel.kind === "entry" && detailError && <LoadError what="this pay slip" onRetry={() => refetchDetail()} busy={fetchingDetail} />}
        {sel.kind === "entry" && loadingDetail && <div style={{ display: "flex", justifyContent: "center", padding: 16 }}><Loader2 className="h-5 w-5 animate-spin" /></div>}
        {rows.map((r) => (
          <div key={r.k} style={{ display: "flex", justifyContent: "space-between", padding: "9px 0", borderBottom: "1px solid var(--color-neutral-300)", fontSize: 13, gap: 12 }}>
            <span style={{ color: "var(--color-neutral-700)" }}>{r.k}</span><span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>{r.v}</span>
          </div>
        ))}
        <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 0", borderBottom: "2px solid var(--color-divider)", fontSize: 15 }}>
          <span style={{ fontWeight: 700 }}>Net pay</span><span style={{ fontFamily: "var(--font-heading)", fontWeight: 700 }}>{money(sel.net_salary)}</span>
        </div>
      </div>
      {taxBasis && (
        <div style={{ marginTop: 12, padding: "10px 12px", border: "2px solid var(--color-divider)", background: "var(--color-neutral-100)" }}>
          <div style={{ fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)" }}>Tax worked out as</div>
          <div style={{ fontSize: 13, fontWeight: 600, marginTop: 2 }}>{taxBasis.text}</div>
          {taxBasis.advice && <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 4, lineHeight: 1.5 }}>{taxBasis.advice}</div>}
        </div>
      )}
      {sel.kind === "entry" && (
        <button className="btn btn-primary btn-block" disabled={busy} onClick={download} style={{ marginTop: 16, minHeight: 48, display: "inline-flex", gap: 10, alignItems: "center" }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" x2="12" y1="3" y2="15" /></svg>
          {busy ? "Opening…" : "Download pay slip (PDF)"}
        </button>
      )}
    </div>
  );
}
