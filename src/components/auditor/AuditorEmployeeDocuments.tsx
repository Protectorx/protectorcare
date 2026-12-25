// Auditor portal → Employees → a worker: their documents (document_compliance), including what they
// uploaded from the phone. Read-only (owner decision on PR #44): no tick-off, no upload. The list comes
// from list_employee_documents_for_auditor (live assignment on this tenant only); "View" goes through
// print-document, which checks the assignment again, logs the open to the audit log and returns a
// short-lived signed URL. A load error is shown as an error, never as "no documents".
import { orgToday } from "@/lib/org-date";
import { useQuery } from "@tanstack/react-query";
import { FileText, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { dbRpc } from "@/integrations/supabase/db";
import { usePrintDocument } from "@/hooks/use-print-document";
import { docLabel } from "@/lib/compliance-docs";
import { auditorDocumentState, type AuditorDocument } from "@/lib/auditor-documents";
import { WORKER_DOCUMENT_TYPES } from "../../../supabase/functions/_shared/worker-document";

const fmt = (d: string | null) => (d ? new Date(d).toLocaleDateString("en-AU", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const typeLabel = (t: string) => WORKER_DOCUMENT_TYPES.find(([k]) => k === t)?.[1] ?? docLabel(t).replace(/_/g, " ");

export function AuditorEmployeeDocuments({ employeeId }: { employeeId: string }) {
  const { print, isPrinting } = usePrintDocument();
  const docs = useQuery({
    queryKey: ["auditor-employee-documents", employeeId],
    queryFn: async () => {
      const { data, error } = await dbRpc<AuditorDocument[]>("list_employee_documents_for_auditor", { _employee_id: employeeId });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  return (
    <div className="mt-6">
      <h3 className="text-sm font-semibold mb-2">Documents <span className="font-normal text-muted-foreground">(read-only)</span></h3>
      {docs.isLoading ? (
        <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : docs.isError ? (
        <div role="alert" className="text-sm text-destructive flex items-center justify-between gap-2 border rounded-md p-3">
          Couldn’t load this worker’s documents.
          <Button size="sm" variant="outline" onClick={() => docs.refetch()} disabled={docs.isFetching}>Retry</Button>
        </div>
      ) : docs.data!.length === 0 ? (
        <p className="text-sm text-muted-foreground text-center py-6">No documents on file for this worker.</p>
      ) : (
        <div className="space-y-2">
          {docs.data!.map((d) => {
            const st = auditorDocumentState(d, orgToday());
            return (
              <div key={d.id} className="border rounded-md p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-sm truncate">{d.document_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {typeLabel(d.document_type)} • Expires {fmt(d.expiry_date)}
                    {d.source === "worker_mobile" ? ` • Uploaded by the worker ${fmt(d.created_at)}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {st.badge && <Badge variant={st.badge.variant}>{st.badge.label}</Badge>}
                  {st.canView && (
                    <Button size="sm" variant="ghost" disabled={isPrinting} onClick={() => print("document_compliance", d.id)}>
                      <FileText className="h-3 w-3 mr-1" /> View
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
