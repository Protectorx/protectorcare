// Incident register for the Tier 1 auditor: every incident of the audited organisation with its
// statutory notification timeline (due / notified / Commission reference). Read-only; export is
// watermarked and logged.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QueryError } from "@/components/QueryError";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllRows } from "@/lib/paged-query";
import { exportAuditorCsv } from "@/components/auditor/auditor-export";
import { INCIDENT_HEADER, incidentRows, notificationStanding, type AuditorIncident } from "@/lib/audit-evidence";

/** The most incidents auditor_list_incidents returns (its own cap). */
const REGISTER_MAX = 2000;

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-AU", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

export function AuditorIncidentsTab() {
  const [filter, setFilter] = useState("");
  const [onlyReportable, setOnlyReportable] = useState(false);
  const q = useQuery({
    queryKey: ["auditor-incidents-register"],
    meta: { errorInline: true },
    queryFn: async () => {
      // The function returns the latest REGISTER_MAX; the data API returns at most 1,000 rows a request, so it is read
      // a page at a time (it used to stop at 1,000 without a word: SEC4).
      const { rows } = await fetchAllRows<AuditorIncident>(
        (from, to) => (supabase.rpc as any)("auditor_list_incidents", { _limit: REGISTER_MAX })
          .order("occurred_at", { ascending: false }).order("incident_id").range(from, to),
        { max: REGISTER_MAX, overMax: "truncate" },
      );
      return rows;
    },
  });
  const rows = useMemo(() => (q.data ?? []).filter((i) =>
    (!onlyReportable || !!i.reportable_category)
    && (!filter || `${i.client_name ?? ""} ${i.incident_type ?? ""} ${i.description}`.toLowerCase().includes(filter.toLowerCase()))), [q.data, filter, onlyReportable]);

  const exportCsv = async () => {
    try {
      await exportAuditorCsv("incidents", "incident-register", INCIDENT_HEADER, incidentRows(rows));
      toast.success("Incident register exported — watermarked and recorded in the audit log");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    }
  };

  if (q.isLoading) return <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (q.error) return <QueryError what="the incident register" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by participant, type or text" aria-label="Filter incidents" className="w-full sm:w-64" />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={onlyReportable} onChange={(e) => setOnlyReportable(e.target.checked)} /> Reportable only
        </label>
        {(q.data?.length ?? 0) >= REGISTER_MAX && (
          <span className="text-xs text-muted-foreground" data-testid="register-cap-note">
            Showing the latest {REGISTER_MAX.toLocaleString("en-AU")} incidents.
          </span>
        )}
        <Button variant="outline" size="sm" className="ml-auto" onClick={exportCsv} disabled={rows.length === 0}>
          <Download className="h-3 w-3 mr-1" /> Export (watermarked CSV)
        </Button>
      </div>
      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b bg-muted/50">
                <tr>
                  <th className="text-left p-3">Occurred</th><th className="text-left p-3">Participant</th><th className="text-left p-3">Type</th>
                  <th className="text-left p-3">Severity</th><th className="text-left p-3">Status</th><th className="text-left p-3">Notification</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => {
                  const st = notificationStanding(i);
                  return (
                    <tr key={i.incident_id} className="border-b align-top">
                      <td className="p-3 whitespace-nowrap">{fmt(i.occurred_at)}</td>
                      <td className="p-3">{i.client_name ?? "—"}</td>
                      <td className="p-3">
                        {(i.incident_type ?? "—").replace(/_/g, " ")}
                        {i.reportable_category && <Badge variant="outline" className="ml-1">Reportable · {i.reportable_category.replace(/_/g, " ")}</Badge>}
                        <p className="text-xs text-muted-foreground mt-0.5">{i.description.slice(0, 140)}{i.description.length > 140 ? "…" : ""}</p>
                      </td>
                      <td className="p-3">{i.severity ?? "—"}</td>
                      <td className="p-3"><Badge variant="secondary">{i.status}</Badge></td>
                      <td className="p-3 text-xs">
                        {st === "n/a" ? "—" : (
                          <>
                            <Badge variant={st === "overdue" ? "destructive" : st === "notified" ? "default" : "outline"}>
                              {st === "notified" ? "Notified" : st === "overdue" ? "Overdue" : "Due"}
                            </Badge>
                            <div className="mt-1 text-muted-foreground">Due {fmt(i.notification_due_at)}{i.notified_at ? ` · sent ${fmt(i.notified_at)}` : ""}</div>
                            {i.commission_reference && <div className="text-muted-foreground">Ref {i.commission_reference}</div>}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {rows.length === 0 && (
                  <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">{(q.data ?? []).length === 0 ? "This organisation has recorded no incidents." : "No incidents match the filter."}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
      {(q.data ?? []).length >= 2000 && <p className="text-xs text-muted-foreground">Showing the latest 2,000 incidents.</p>}
    </div>
  );
}
