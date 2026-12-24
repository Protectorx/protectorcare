import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { fetchAllById, REPORT_MAX_ROWS } from "@/lib/paged-query";

/** The advice when a period has more rows than the browser reads (DEX periods are fixed, so no filter helps). */
const TOO_BIG = "this period has more records than the report can read in the browser; contact support";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Loader2, Database, Download, Send, Info, AlertCircle } from "lucide-react";
import { recentQuarters, buildDexSnapshot, buildDexCsv, type DexSnapshot, type RawServiceRecord, type RawDexClient } from "@/lib/dex";
import { humanise } from "@/lib/display-format";

// DEX (DSS Data Exchange) report builder for aged-care / CHSP / Support at Home. Aggregates the
// period's service delivery into DEX's client / case / session shape from REAL data
// (service_records + client demographics), snapshots it, exports a DRAFT flat file, and stages
// submission. Live DEX bulk upload (SIF XML) + the Data Exchange web-service channel are NOT wired
// — flagged in the UI. Fail-closed: records missing a client or date are dropped and counted.

const fmtHrs = (n: number | null | undefined) => `${Math.round((Number(n) || 0) * 10) / 10} h`;

export function DexReportTab() {
  const { tenant, hasRole } = useAuth();
  const tenantId = tenant?.id;
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin") || hasRole("manager");
  const qc = useQueryClient();
  const quarters = useMemo(() => recentQuarters(orgToday(), 6), []);
  const [periodKey, setPeriodKey] = useState(quarters[1]?.key ?? quarters[0].key);
  const period = quarters.find((q) => q.key === periodKey) ?? quarters[0];

  const { data: snapshot, isLoading } = useQuery({
    queryKey: ["dex_agg", tenantId, periodKey],
    queryFn: async (): Promise<DexSnapshot> => {
      const { start, end } = period;
      // Every row, a page at a time by id (the data API returns at most 1,000 a request; a DEX report built from the
      // first 1,000 sessions or clients would be wrong). Over REPORT_MAX_ROWS it refuses (SEC4).
      const all = <T extends { id: string },>(q: () => any) => fetchAllById<T>(q, { max: REPORT_MAX_ROWS, hint: TOO_BIG }).then((r) => r.rows);
      const [records, clients] = await Promise.all([
        all<RawServiceRecord>(() => dbUntyped.from("service_records").select("id, client_id, service_date, service_type, hours").eq("tenant_id", tenantId!).gte("service_date", start).lte("service_date", end)),
        all<RawDexClient>(() => dbUntyped.from("clients").select("id, date_of_birth, city, state, zip_code, primary_disability").eq("tenant_id", tenantId!)),
      ]);
      return buildDexSnapshot(period, records, clients);
    },
    enabled: !!tenantId,
  });

  const { data: reports = [] } = useQuery({
    queryKey: ["dex_reports", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("dex_reports").select("id, period_label, status, client_count, session_count, submitted_at").eq("tenant_id", tenantId!).order("period_start", { ascending: false });
      if (error) throw error;
      return (data ?? []) as any[];
    },
    enabled: !!tenantId,
  });
  const existing = reports.find((r) => r.period_label === period.label);
  // A DEX period with no sessions has nothing to lodge — the actions are disabled, and the UI has
  // to say why (and why QFR, a financial return, happily generates a zero snapshot).
  const isEmptyPeriod = (snapshot?.sessionCount ?? 0) === 0;
  const emptyReasonShort = isEmptyPeriod
    ? `No sessions recorded in ${period.label} — a DEX extract with no sessions can't be lodged.`
    : null;

  const logEvent = async (reportId: string | null, from: string | null, to: string, type: string) => {
    await dbUntyped.from("dex_report_events").insert({ tenant_id: tenantId!, report_id: reportId, from_status: from, to_status: to, event_type: type });
  };

  const generate = useMutation({
    mutationFn: async () => {
      if (!snapshot) throw new Error("Nothing to snapshot yet");
      const row = {
        tenant_id: tenantId!, period_label: snapshot.periodLabel, period_start: snapshot.periodStart, period_end: snapshot.periodEnd,
        status: "generated", client_count: snapshot.clientCount, case_count: snapshot.caseCount,
        session_count: snapshot.sessionCount, session_hours: snapshot.totalHours, data: snapshot as any, updated_at: new Date().toISOString(),
      };
      const { data, error } = await dbUntyped.from("dex_reports").upsert(row, { onConflict: "tenant_id,period_label" }).select("id").single();
      if (error) throw error;
      await logEvent((data as any)?.id ?? null, null, "generated", "generated");
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["dex_reports"] }); toast.success("DEX snapshot generated"); },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't generate"),
  });

  const markSubmitted = useMutation({
    mutationFn: async () => {
      if (!existing) throw new Error("Generate the report first");
      const { error } = await dbUntyped.from("dex_reports").update({ status: "submitted", submitted_at: new Date().toISOString() }).eq("id", existing.id);
      if (error) throw error;
      await logEvent(existing.id, existing.status, "submitted", "submitted_staged");
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["dex_reports"] }); toast.success("Marked submitted (staged)"); },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't update"),
  });

  const exportCsv = async () => {
    if (!snapshot) return;
    const blob = new Blob([buildDexCsv(snapshot)], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `DEX-${period.key}.csv`; a.click(); URL.revokeObjectURL(url);
    if (existing && existing.status === "generated") {
      await dbUntyped.from("dex_reports").update({ status: "exported" }).eq("id", existing.id);
      await logEvent(existing.id, "generated", "exported", "exported");
      qc.invalidateQueries({ queryKey: ["dex_reports"] });
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><Database className="h-5 w-5 text-primary" /> DEX Reporting (Data Exchange)</h2>
          <p className="text-sm text-muted-foreground">Client / case / session extract for the DSS Data Exchange. {existing && <Badge variant="secondary" className="ml-1">{humanise(existing.status)}</Badge>}</p>
        </div>
        <Select value={periodKey} onValueChange={setPeriodKey}>
          <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
          <SelectContent>{quarters.map((q) => <SelectItem key={q.key} value={q.key}>{q.label}</SelectItem>)}</SelectContent>
        </Select>
      </div>

      <div className="flex items-start gap-2 rounded-lg border border-warning/15 bg-warning/15 p-3 text-sm">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning-emphasis" />
        <span>Live DEX lodgement is not wired. This builds + exports a <strong>draft</strong> extract; it must be transformed into the official DEX bulk-upload (SIF XML) format — with the current service-type codes and reference-data enums — and lodged via the Data Exchange portal or web service. Reporting periods here are calendar quarters and must be reconciled to your DEX reporting schedule.</span>
      </div>

      {isLoading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div> : snapshot && (
        <>
          <div className="grid gap-4 sm:grid-cols-4">
            <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">Clients</div><div className="mt-1 text-2xl font-bold">{snapshot.clientCount}</div></CardContent></Card>
            <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">Cases</div><div className="mt-1 text-2xl font-bold">{snapshot.caseCount}</div></CardContent></Card>
            <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">Sessions</div><div className="mt-1 text-2xl font-bold">{snapshot.sessionCount}</div></CardContent></Card>
            <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">Total hours</div><div className="mt-1 text-2xl font-bold">{fmtHrs(snapshot.totalHours)}</div></CardContent></Card>
          </div>

          <Card><CardHeader className="pb-2"><CardTitle className="text-sm">Sessions by service type</CardTitle></CardHeader>
            <CardContent>
              {snapshot.serviceTypeBreakdown.length === 0 ? (
                <p className="text-sm text-muted-foreground">No sessions in this period.</p>
              ) : (
                <div className="space-y-1.5">
                  {snapshot.serviceTypeBreakdown.map((b) => (
                    <div key={b.serviceType} className="flex items-center justify-between text-sm border-b border-border/50 pb-1.5 last:border-0">
                      <span>{b.serviceType}</span>
                      <span className="text-muted-foreground">{b.sessions} session{b.sessions === 1 ? "" : "s"} · {fmtHrs(b.hours)}</span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent></Card>

          {snapshot.notes.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-border bg-secondary/40 p-3 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <ul className="space-y-0.5">{snapshot.notes.map((n, i) => <li key={i}>• {n}</li>)}</ul>
            </div>
          )}

          {isAdmin && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                {/* Disabled buttons swallow hover, so the reason sits on the wrapper (and in full
                    below). QA 2026-09-24: "Generate snapshot" was dead with nothing said. */}
                <span title={emptyReasonShort ?? (existing ? "Rebuild the snapshot from current data" : "Snapshot this period's client / case / session rows")} className="inline-flex">
                  <Button onClick={() => generate.mutate()} disabled={generate.isPending || isEmptyPeriod}>{generate.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Database className="h-4 w-4 mr-1.5" />}{existing ? "Regenerate snapshot" : "Generate snapshot"}</Button>
                </span>
                <span title={emptyReasonShort ?? "Download the draft flat file for this period"} className="inline-flex">
                  <Button variant="outline" onClick={exportCsv} disabled={isEmptyPeriod}><Download className="h-4 w-4 mr-1.5" /> Export draft CSV</Button>
                </span>
                <span title={!existing ? "Generate the snapshot first — there is nothing to mark as lodged." : existing.status === "submitted" ? "Already marked as lodged." : "Record that you lodged this period in the DEX portal"} className="inline-flex">
                  <Button variant="outline" onClick={() => markSubmitted.mutate()} disabled={!existing || markSubmitted.isPending || existing?.status === "submitted"}><Send className="h-4 w-4 mr-1.5" /> Mark submitted (staged)</Button>
                </span>
              </div>
              {isEmptyPeriod && (
                <p className="text-sm text-muted-foreground">
                  <strong className="text-foreground">Nothing to snapshot for {period.label}.</strong>{" "}
                  A DEX return is a list of client, case and session rows, and this period has no sessions —
                  an empty file would be a false nil return. Sessions come from aged-care service records,
                  which are created when an aged-care shift is completed.{" "}
                  (QFR is different: it's a financial return, so a zero quarter is still a legitimate submission —
                  that's why it lets you generate one.)
                  {" "}Pick another quarter above, or{" "}
                  <Link to="/client-management?tab=schedule&period=list" reloadDocument className="underline underline-offset-2">
                    check this period's shifts
                  </Link>.
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
