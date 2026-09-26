// Costing & invoicing — Desktop design → Provider → "Costing & invoicing": each completed shift's
// bill against its SCHADS staff cost, and the invoice generated from it. Generated invoices wait as
// drafts until a provider manager approves them (approve_shift_invoices); billing runs pick them up.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag, WorkspaceCard } from "@/components/workspace/primitives";
import { DesignTable, SectionState, StatCards } from "@/components/provider/DesignTable";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { useApproveShiftInvoices } from "@/hooks/use-provider-workspace";
import { fetchShiftProfit } from "@/lib/shift-profit-data";
import { addDays, mondayOf } from "@/lib/roster";
import { costingTotals, invoiceCell, profitabilityInsight, type InvoiceState } from "@/lib/provider-workspace";

const aud = (n: number, dp = 2) => n.toLocaleString("en-AU", { style: "currency", currency: "AUD", minimumFractionDigits: dp, maximumFractionDigits: dp });
const hrs = (h: number) => { const whole = Math.floor(h); const m = Math.round((h - whole) * 60); return m ? `${whole} h ${String(m).padStart(2, "0")} m` : `${whole} h`; };

export default function Costing() {
  const { tenantId, isReadOnly } = useAuth();
  const [week, setWeek] = useState(() => mondayOf(new Date()));
  const end = addDays(week, 6);
  const approve = useApproveShiftInvoices();

  const profit = useQuery({
    queryKey: ["shift-profitability", tenantId, week, end],
    enabled: !!tenantId,
    queryFn: () => fetchShiftProfit(tenantId!, week, end),
  });
  const completed = useMemo(
    () => (profit.data?.rows ?? []).filter((r) => profit.data?.statusById.get(r.shiftId) === "completed"),
    [profit.data],
  );
  const ids = completed.map((r) => r.shiftId);
  const invoices = useQuery({
    queryKey: ["provider_shift_invoices", tenantId, ids.join(",")],
    enabled: !!tenantId && ids.length > 0,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("invoices").select("id, invoice_number, status, total, source_id")
        .eq("tenant_id", tenantId!).eq("source_type", "client_shift").is("deleted_at", null).in("source_id", ids);
      if (error) throw new Error(error.message);
      return new Map(((data ?? []) as Array<NonNullable<InvoiceState> & { source_id: string }>).map((i) => [i.source_id, i]));
    },
  });

  const t = costingTotals(completed);
  const names = profit.data?.names ?? new Map<string, string>();
  const insight = profitabilityInsight(completed, names);
  const drafts = [...(invoices.data?.values() ?? [])].filter((i) => i.status === "draft");
  const readiness = profit.data?.readiness;

  return (
    <div className="space-y-5">
      <Helmet><title>Costing & invoicing — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Costing & invoicing"
        description="Shift costing at SCHADS rates; invoices drafted from completed shifts wait for your approval."
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="icon" variant="outline" aria-label="Previous week" onClick={() => setWeek(addDays(week, -7))}><ChevronLeft className="h-4 w-4" /></Button>
        <Button size="icon" variant="outline" aria-label="Next week" onClick={() => setWeek(addDays(week, 7))}><ChevronRight className="h-4 w-4" /></Button>
        <span className="text-sm font-semibold">Week of {format(new Date(`${week}T00:00:00`), "EEE d")} – {format(new Date(`${end}T00:00:00`), "EEE d MMM")}</span>
      </div>

      <SectionState loading={profit.isLoading} error={profit.error} empty={null}>
        <StatCards cards={[
          { k: "Week revenue", v: aud(t.revenue, 0), sub: "billable services" },
          { k: "Direct cost", v: aud(t.cost, 0), sub: "award wages (SCHADS)" },
          { k: "Margin", v: t.marginPct == null ? "—" : `${t.marginPct}%`, sub: "revenue less direct cost" },
          { k: "Draft invoices", v: drafts.length, sub: "from completed shifts" },
        ]} />

        {readiness && !readiness.cutOver && (
          <WorkspaceCard className="border-2 border-border" kicker="Rates" title="These costs are provisional"
            meta={`${readiness.reason.replace(/^\w/, (x) => x.toUpperCase())}. Cost and margin are not award-accurate until verified SCHADS rates are set up in Settings.`}
            tag="Check rates" tone="accent" />
        )}
        {insight && (
          <WorkspaceCard className="border-2 border-border" kicker="Profitability insight" title={insight.title} meta={insight.meta} tag="This week" />
        )}

        {completed.length === 0 ? (
          <p className="border-2 border-dashed border-border p-6 text-center text-sm text-muted-foreground">No completed shifts this week.</p>
        ) : (
          <DesignTable cols={["Shift", "Bill", "Cost (SCHADS)", "Margin", ""]}>
            {completed.map((r) => {
              const inv = invoices.data?.get(r.shiftId);
              const cell = invoiceCell(inv);
              return (
                <tr key={r.shiftId}>
                  <td>
                    {names.get(r.clientId ?? "") ?? "Client"} · {format(new Date(`${r.date}T00:00:00`), "EEE")} {hrs(r.hours)} · {names.get(r.employeeId ?? "") ?? "Unassigned"}
                    {!r.rateVerified && <span className="ml-1 text-[11px] text-foreground/50">(unverified rate)</span>}
                  </td>
                  <td className="tabular-nums">{aud(r.revenue)}</td>
                  <td className="tabular-nums">{aud(r.cost)}</td>
                  <td className="tabular-nums">{r.marginPct == null ? "—" : `${Math.round(r.marginPct)}%`}</td>
                  <td className="text-right">
                    {cell.canApprove && !isReadOnly ? (
                      <Button size="sm" variant="outline" className="min-h-[34px] px-2.5 text-xs" disabled={approve.isPending} onClick={() => approve.mutate([inv!.id])}>
                        Approve {inv?.invoice_number ?? "invoice"}
                      </Button>
                    ) : <Tag tone={cell.tone}>{cell.label}</Tag>}
                  </td>
                </tr>
              );
            })}
          </DesignTable>
        )}
      </SectionState>
    </div>
  );
}
