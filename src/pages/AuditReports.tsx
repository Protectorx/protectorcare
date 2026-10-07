import { useState } from "react";
import { QueryError } from "@/components/QueryError";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/EmptyState";
import { AuditNotesPanel } from "@/components/audit/AuditNotesPanel";
import { ClipboardCheck, CheckCircle2, AlertTriangle, ChevronRight, FileText } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";

const STATUS_LABEL: Record<string, string> = {
  compliant: "Compliant",
  non_compliant: "Non-compliant",
  not_applicable: "N/A",
  "": "—",
};
const STATUS_VARIANT: Record<string, string> = {
  compliant: "default",
  non_compliant: "destructive",
  not_applicable: "secondary",
};

export default function AuditReports() {
  const { tenantId } = useAuth();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { data: results = [], isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["audit-results", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("audit_results")
        .select("*, client_shifts(shift_date, clients(name))")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  const { data: sections = [], error: sectionsError } = useQuery({
    queryKey: ["audit-sections", selectedId],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("audit_section_reviews")
        .select("*")
        .eq("audit_result_id", selectedId!)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!selectedId,
  });

  const selected: any = results.find((r: any) => r.id === selectedId);

  return (
    <div className="space-y-6">
      <ModuleHeader
        icon={ClipboardCheck}
        title="Audit Reports"
        description="Compliance audits submitted by auditors. Non-compliant items and follow-ups are flagged."
      />

      {/* External auditor's section + record notes for this provider to action or reflect on. */}
      <AuditNotesPanel />

      {error ? (
        <QueryError what="audit results" error={error} onRetry={() => void refetch()} retrying={isFetching} />
      ) : isLoading ? (
        <div className="py-16 text-center text-muted-foreground">Loading…</div>
      ) : results.length === 0 ? (
        <EmptyState icon={ClipboardCheck} title="No audits yet" description="Completed auditor reviews will appear here." />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* List */}
          <Card className="lg:col-span-1 overflow-hidden">
            <CardHeader className="pb-2"><CardTitle className="text-sm">Submitted audits</CardTitle></CardHeader>
            <CardContent className="p-0 max-h-[70vh] overflow-auto">
              {results.map((r: any) => {
                const pass = r.result === "pass";
                return (
                  <button
                    key={r.id}
                    onClick={() => setSelectedId(r.id)}
                    className={`w-full text-left px-4 py-3 border-b hover:bg-muted/50 flex items-center gap-2 ${selectedId === r.id ? "bg-muted" : ""}`}
                  >
                    {pass ? <CheckCircle2 className="h-4 w-4 text-success shrink-0" /> : <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />}
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium truncate">{r.client_shifts?.clients?.name || "Shift"} · {r.client_shifts?.shift_date || ""}</p>
                      <p className="text-xs text-muted-foreground">
                        {new Date(r.created_at).toLocaleString()} {r.follow_up_required && "· follow-up"}
                      </p>
                    </div>
                    <Badge variant={pass ? "default" : "destructive"} className="shrink-0">{pass ? "Pass" : "Fail"}</Badge>
                    <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                  </button>
                );
              })}
            </CardContent>
          </Card>

          {/* Detail — the in-depth report */}
          <Card className="lg:col-span-2">
            {!selected ? (
              <CardContent className="py-16 text-center text-muted-foreground">
                <FileText className="h-10 w-10 mx-auto mb-3 opacity-30" />
                <p className="text-sm">Select an audit to view the full report.</p>
              </CardContent>
            ) : (
              <>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center justify-between gap-2 text-base">
                    <span>{selected.client_shifts?.clients?.name || "Shift"} — {selected.client_shifts?.shift_date || ""}</span>
                    <Badge variant={selected.result === "pass" ? "default" : "destructive"}>{selected.result === "pass" ? "PASSED" : "FAILED"}</Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  {selected.follow_up_required && (
                    <div className="rounded-md border border-warning/15 bg-warning/15 px-3 py-2 text-sm text-warning-emphasis">
                      Follow-up required{selected.follow_up_date ? ` by ${selected.follow_up_date}` : ""}.
                    </div>
                  )}

                  <div>
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Section findings</p>
                    <div className="space-y-2">
                      {sectionsError ? (
                        <QueryError compact what="section findings" error={sectionsError} />
                      ) : sections.length === 0 ? (
                        <p className="text-sm text-muted-foreground">No section detail.</p>
                      ) : sections.map((s: any) => (
                        <div key={s.id} className="rounded-md border p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium capitalize">{String(s.section_name).replace(/_/g, " ")}</span>
                            <Badge variant={(STATUS_VARIANT[s.compliance_status] as any) || "secondary"}>{STATUS_LABEL[s.compliance_status] ?? s.compliance_status}</Badge>
                          </div>
                          {s.auditor_notes && <p className="text-sm text-muted-foreground mt-1 whitespace-pre-wrap">{s.auditor_notes}</p>}
                        </div>
                      ))}
                    </div>
                  </div>

                  {selected.notes && (
                    <div>
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Auditor summary</p>
                      <p className="text-sm whitespace-pre-wrap">{selected.notes}</p>
                    </div>
                  )}
                </CardContent>
              </>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
