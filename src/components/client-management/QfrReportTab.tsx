import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Loader2, FileSpreadsheet, Download, Send, Info, AlertCircle } from "lucide-react";
import { recentQuarters, buildQfrCsv, type QfrSnapshot } from "@/lib/qfr";
import { fetchAllById, REPORT_MAX_ROWS } from "@/lib/paged-query";

/** The advice when a quarter has more rows than the browser reads (the quarter is fixed, so no filter helps). */
const TOO_BIG = "this quarter has more records than the report can read in the browser; contact support";

// Quarterly Financial Report (QFR) builder for GPMS. Aggregates the quarter from real data
// (aged-care claims revenue, expenses, care hours by category, payroll labour cost), snapshots it,
// exports a DRAFT, and stages submission. Live GPMS lodgement + the exact QFR data spec are not
// wired — flagged in the UI. Fail-closed: empty sources show 0 with a provenance note.

const fmtMoney = (n: number | null | undefined) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 }).format(Number(n) || 0);
const fmtHrs = (n: number | null | undefined) => `${Math.round((Number(n) || 0) * 10) / 10} h`;

export function QfrReportTab() {
  const { tenant, hasRole } = useAuth();
  const tenantId = tenant?.id;
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin") || hasRole("manager");
  const qc = useQueryClient();
  const quarters = useMemo(() => recentQuarters(orgToday(), 6), []);
  // Default to the most recent COMPLETED quarter (index 1).
  const [quarterKey, setQuarterKey] = useState(quarters[1]?.key ?? quarters[0].key);
  const quarter = quarters.find((q) => q.key === quarterKey) ?? quarters[0];

  const { data: snapshot, isLoading } = useQuery({
    queryKey: ["qfr_agg", tenantId, quarterKey],
    queryFn: async (): Promise<QfrSnapshot> => {
      const { start, end } = quarter;
      // Every row of the quarter, a page at a time by id: the data API returns at most 1,000 rows a request, and a QFR
      // summed over the first 1,000 claims would under-report (SEC4). Over REPORT_MAX_ROWS it refuses, not guesses.
      const all = (q: () => any) => fetchAllById<any>(q, { max: REPORT_MAX_ROWS, hint: TOO_BIG })
        .then(({ rows }) => ({ data: rows }));
      const [claims, expenses, minutes, payroll] = await Promise.all([
        all(() => dbUntyped.from("aged_care_claims").select("id, total").eq("tenant_id", tenantId!).neq("status", "cancelled").gte("service_date_from", start).lte("service_date_from", end)),
        all(() => dbUntyped.from("expenses").select("id, amount").eq("tenant_id", tenantId!).gte("expense_date", start).lte("expense_date", end)),
        all(() => dbUntyped.from("care_minute_entries").select("id, rn_minutes, en_minutes, pcw_minutes").eq("tenant_id", tenantId!).gte("entry_date", start).lte("entry_date", end)),
        all(() => dbUntyped.from("payroll_runs").select("id, total_gross").eq("tenant_id", tenantId!).gte("period_start", start).lte("period_end", end)),
      ]);
      const sum = (arr: any[] | null, f: string) => (arr ?? []).reduce((s, r) => s + Number(r[f] || 0), 0);
      const rnMin = sum(minutes.data, "rn_minutes"), enMin = sum(minutes.data, "en_minutes"), pcwMin = sum(minutes.data, "pcw_minutes");
      const notes: string[] = [];
      if (!claims.data?.length) notes.push("No aged-care claims in this period — revenue shows 0.");
      if (!expenses.data?.length) notes.push("No expenses recorded in this period.");
      if (!minutes.data?.length) notes.push("No care-minute entries — care hours show 0.");
      if (!payroll.data?.length) notes.push("No payroll runs in this period — labour cost shows 0.");
      notes.push("Per-category labour COST (RN/EN/PCW split) isn't attributed yet — only total labour cost + care HOURS by category are computed.");
      return {
        quarterLabel: quarter.label, periodStart: start, periodEnd: end,
        revenueTotal: sum(claims.data, "total"), expensesTotal: sum(expenses.data, "amount"),
        rnHours: rnMin / 60, enHours: enMin / 60, pcwHours: pcwMin / 60, totalCareHours: (rnMin + enMin + pcwMin) / 60,
        totalLabourCost: sum(payroll.data, "total_gross"), notes,
      };
    },
    enabled: !!tenantId,
  });

  const { data: reports = [] } = useQuery({
    queryKey: ["qfr_reports", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("qfr_reports").select("id, quarter_label, status, total_revenue, total_expenses, submitted_at").eq("tenant_id", tenantId!).order("period_start", { ascending: false });
      if (error) throw error;
      return (data ?? []) as any[];
    },
    enabled: !!tenantId,
  });
  const existing = reports.find((r) => r.quarter_label === quarter.label);

  const logEvent = async (reportId: string | null, from: string | null, to: string, type: string) => {
    await dbUntyped.from("qfr_report_events").insert({ tenant_id: tenantId!, report_id: reportId, from_status: from, to_status: to, event_type: type });
  };

  const generate = useMutation({
    mutationFn: async () => {
      if (!snapshot) throw new Error("Nothing to snapshot yet");
      const row = {
        tenant_id: tenantId!, quarter_label: snapshot.quarterLabel, period_start: snapshot.periodStart, period_end: snapshot.periodEnd,
        status: "generated", total_revenue: snapshot.revenueTotal, total_expenses: snapshot.expensesTotal,
        rn_hours: snapshot.rnHours, en_hours: snapshot.enHours, pcw_hours: snapshot.pcwHours,
        total_labour_cost: snapshot.totalLabourCost, data: snapshot as any, updated_at: new Date().toISOString(),
      };
      const { data, error } = await dbUntyped.from("qfr_reports").upsert(row, { onConflict: "tenant_id,quarter_label" }).select("id").single();
      if (error) throw error;
      await logEvent((data as any)?.id ?? null, null, "generated", "generated");
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["qfr_reports"] }); toast.success("QFR snapshot generated"); },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't generate"),
  });

  const markSubmitted = useMutation({
    mutationFn: async () => {
      if (!existing) throw new Error("Generate the report first");
      const { error } = await dbUntyped.from("qfr_reports").update({ status: "submitted", submitted_at: new Date().toISOString() }).eq("id", existing.id);
      if (error) throw error;
      await logEvent(existing.id, existing.status, "submitted", "submitted_staged");
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["qfr_reports"] }); toast.success("Marked submitted (staged)"); },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't update"),
  });

  const exportCsv = async () => {
    if (!snapshot) return;
    const blob = new Blob([buildQfrCsv(snapshot)], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `QFR-${quarter.key}.csv`; a.click(); URL.revokeObjectURL(url);
    if (existing && existing.status === "generated") {
      await dbUntyped.from("qfr_reports").update({ status: "exported" }).eq("id", existing.id);
      await logEvent(existing.id, "generated", "exported", "exported");
      qc.invalidateQueries({ queryKey: ["qfr_reports"] });
    }
  };

  const net = (snapshot?.revenueTotal ?? 0) - (snapshot?.expensesTotal ?? 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><FileSpreadsheet className="h-5 w-5 text-primary" /> Quarterly Financial Report (QFR)</h2>
          <div className="text-sm text-muted-foreground">Aggregated for GPMS lodgement. {existing && <Badge variant="secondary" className="ml-1 capitalize">{existing.status}</Badge>}</div>
        </div>
        <Select value={quarterKey} onValueChange={setQuarterKey}>
          <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
          <SelectContent>{quarters.map((q) => <SelectItem key={q.key} value={q.key}>{q.label}</SelectItem>)}</SelectContent>
        </Select>
      </div>

      <div className="flex items-start gap-2 rounded-lg border border-warning/15 bg-warning/15 p-3 text-sm">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning-emphasis" />
        <span>Live GPMS lodgement is not wired. This builds + exports a <strong>draft</strong> return; the column set and quarter boundaries must be reconciled to the official Aged Care Financial Report / QFR data spec + reporting schedule before submission.</span>
      </div>

      {isLoading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div> : snapshot && (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">Revenue (aged-care claims)</div><div className="mt-1 text-2xl font-bold">{fmtMoney(snapshot.revenueTotal)}</div></CardContent></Card>
            <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">Expenses</div><div className="mt-1 text-2xl font-bold">{fmtMoney(snapshot.expensesTotal)}</div></CardContent></Card>
            <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">Net result</div><div className={`mt-1 text-2xl font-bold ${net < 0 ? "text-destructive" : "text-success"}`}>{fmtMoney(net)}</div></CardContent></Card>
          </div>

          <Card><CardHeader className="pb-2"><CardTitle className="text-sm">Care hours by staff category + labour cost</CardTitle></CardHeader>
            <CardContent>
              <div className="grid gap-4 sm:grid-cols-4">
                <div><div className="text-xs text-muted-foreground">RN</div><div className="text-lg font-semibold">{fmtHrs(snapshot.rnHours)}</div></div>
                <div><div className="text-xs text-muted-foreground">EN</div><div className="text-lg font-semibold">{fmtHrs(snapshot.enHours)}</div></div>
                <div><div className="text-xs text-muted-foreground">PCW</div><div className="text-lg font-semibold">{fmtHrs(snapshot.pcwHours)}</div></div>
                <div><div className="text-xs text-muted-foreground">Total care hours</div><div className="text-lg font-semibold">{fmtHrs(snapshot.totalCareHours)}</div></div>
              </div>
              <div className="mt-3 border-t pt-3"><span className="text-xs text-muted-foreground">Total labour cost (payroll gross): </span><span className="font-semibold">{fmtMoney(snapshot.totalLabourCost)}</span></div>
            </CardContent></Card>

          {snapshot.notes.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-border bg-secondary/40 p-3 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <ul className="space-y-0.5">{snapshot.notes.map((n, i) => <li key={i}>• {n}</li>)}</ul>
            </div>
          )}

          {isAdmin && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => generate.mutate()} disabled={generate.isPending}>{generate.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <FileSpreadsheet className="h-4 w-4 mr-1.5" />}{existing ? "Regenerate snapshot" : "Generate snapshot"}</Button>
              <Button variant="outline" onClick={exportCsv} disabled={!snapshot}><Download className="h-4 w-4 mr-1.5" /> Export draft CSV</Button>
              <Button variant="outline" onClick={() => markSubmitted.mutate()} disabled={!existing || markSubmitted.isPending || existing?.status === "submitted"}><Send className="h-4 w-4 mr-1.5" /> Mark submitted (staged)</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
