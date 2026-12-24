// Costing & invoicing — Desktop design → Provider → "Costing & invoicing": each completed shift's
// bill against its SCHADS staff cost, and the invoice it is billed on. Shifts accumulate on their
// participant's weekly invoice; once the week closes a provider manager can issue it here
// (approve_shift_invoices), or the weekly finalisation issues it; billing runs pick it up.
import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag, WorkspaceCard } from "@/components/workspace/primitives";
import { DesignTable, SectionState, StatCards } from "@/components/provider/DesignTable";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { useApproveShiftInvoices } from "@/hooks/use-provider-workspace";
import { fetchShiftProfit } from "@/lib/shift-profit-data";
import { fetchShiftInvoiceMap, WEEKLY_SOURCE } from "@/lib/billing-week";
import { addDays, mondayOf } from "@/lib/roster";
import {
  costingTotals, fundingCard, invoiceCell, profitabilityInsight, schadsTag, shortName, type FundingRisk, type InvoiceState,
} from "@/lib/provider-workspace";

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
  // Delivered shifts: completed, or completed and already approved (both bill).
  const completed = useMemo(
    () => (profit.data?.rows ?? []).filter((r) => ["completed", "approved"].includes(profit.data?.statusById.get(r.shiftId) ?? "")),
    [profit.data],
  );
  // The design's "Funding period" card: current NDIS funding periods and the ones off pace.
  const { isModuleEnabled } = useTenantModules();
  const fundingOn = isModuleEnabled("funding-periods");
  const funding = useQuery({
    queryKey: ["provider_costing_funding", tenantId],
    enabled: !!tenantId && fundingOn,
    queryFn: async () => {
      const today = orgToday();
      const [risk, current] = await Promise.all([
        dbRpc<FundingRisk[]>("funding_periods_at_risk", { _on: null }),
        dbUntyped.from("funding_periods").select("care_plan_id").eq("tenant_id", tenantId!).lte("period_start", today).gte("period_end", today).limit(2000),
      ]);
      if (risk.error) throw new Error(risk.error.message);
      if (current.error) throw new Error(current.error.message);
      const atRisk = risk.data ?? [];
      const ids = [...new Set(atRisk.map((r) => r.client_id).filter((x): x is string => !!x))];
      const { data: cl } = ids.length ? await dbUntyped.from("clients").select("id, name").in("id", ids) : { data: [] };
      const names = new Map(((cl ?? []) as Array<{ id: string; name: string }>).map((c) => [c.id, c.name]));
      const tracked = new Set(((current.data ?? []) as Array<{ care_plan_id: string }>).map((p) => p.care_plan_id)).size;
      return fundingCard(atRisk, tracked, names);
    },
  });
  const ids = completed.map((r) => r.shiftId);
  // The live invoice for each shift: its participant's weekly invoice (or a legacy per-shift invoice).
  const invoices = useQuery({
    queryKey: ["provider_shift_invoices", tenantId, ids.join(",")],
    enabled: !!tenantId && ids.length > 0,
    queryFn: async () => {
      const [map, drafts] = await Promise.all([
        fetchShiftInvoiceMap(tenantId!, ids),
        dbRpc<Array<{ invoice_id: string; week_closed: boolean }>>("weekly_invoice_drafts"),
      ]);
      if (drafts.error) throw new Error(drafts.error.message);
      const closed = new Set((drafts.data ?? []).filter((d) => d.week_closed).map((d) => d.invoice_id));
      const out = new Map<string, NonNullable<InvoiceState>>();
      for (const [shiftId, r] of map) {
        const weekly = r.source_type === WEEKLY_SOURCE;
        out.set(shiftId, {
          id: r.invoice_id, invoice_number: r.invoice_number, status: r.status, total: r.total,
          weekly, weekClosed: weekly ? closed.has(r.invoice_id) : undefined,
        });
      }
      return out;
    },
  });

  const t = costingTotals(completed);
  const names = profit.data?.names ?? new Map<string, string>();
  const insight = profitabilityInsight(completed, names);
  // Several shifts share one weekly invoice: count invoices, not shifts.
  const drafts = [...new Map([...(invoices.data?.values() ?? [])].map((i) => [i.id, i])).values()].filter((i) => i.status === "draft");
  const readiness = profit.data?.readiness;
  // "Alice (L3.2)" — first name and the SCHADS coordinates the cost was worked out at.
  const worker = (id: string | null) => {
    if (!id) return "Unassigned";
    const first = (names.get(id) ?? "Worker").trim().split(/\s+/)[0];
    const lv = profit.data?.levelById.get(id);
    const tag = lv ? schadsTag(lv.level, lv.payPoint) : null;
    return tag ? `${first} (${tag})` : first;
  };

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
        {funding.data && (
          <WorkspaceCard className="border-2 border-border" kicker="Funding period" title={funding.data.title} meta={funding.data.meta} tag={funding.data.tag} tone={funding.data.tone} />
        )}

        {invoices.error && (
          <p className="border-2 border-destructive/40 p-3 text-sm text-destructive">
            Couldn't load the invoices for these shifts: {(invoices.error as Error).message}
          </p>
        )}
        {completed.length === 0 ? (
          <p className="border-2 border-dashed border-border p-6 text-center text-sm text-muted-foreground">No completed shifts this week.</p>
        ) : (
          <DesignTable cols={["Shift", "Bill", "Cost (SCHADS)", "Margin", ""]}>
            {completed.map((r) => {
              const inv = invoices.data?.get(r.shiftId);
              const cell = invoices.error
                ? { label: "Invoice status unavailable", tone: "outline" as const, canApprove: false, actionLabel: "" }
                : invoiceCell(inv);
              return (
                <tr key={r.shiftId}>
                  <td>
                    {shortName(names.get(r.clientId ?? "") ?? "Client")} · {format(new Date(`${r.date}T00:00:00`), "EEE")} {hrs(r.hours)} · {worker(r.employeeId)}
                    {!r.rateVerified && <span className="ml-1 text-[11px] text-foreground/50">(unverified rate)</span>}
                  </td>
                  <td className="tabular-nums">{aud(r.revenue)}</td>
                  <td className="tabular-nums">{aud(r.cost)}</td>
                  <td className="tabular-nums">{r.marginPct == null ? "—" : `${Math.round(r.marginPct)}%`}</td>
                  <td className="text-right">
                    {cell.canApprove && !isReadOnly ? (
                      <Button size="sm" variant="outline" className="min-h-[34px] px-2.5 text-xs" disabled={approve.isPending} onClick={() => approve.mutate([inv!.id])}>
                        {cell.actionLabel}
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
