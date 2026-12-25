// Employee file → Documents: the worker's other documents (document_compliance), including what they
// uploaded from the phone. A worker's upload is "Awaiting check" until office staff open it and record how they
// checked it (verify_document_compliance; participants see a credential as checked only after that, C19). Opening goes through print-document, which signs the stored file
// and logs the access. A load error is shown as an error, never as "no documents".
import { orgToday } from "@/lib/org-date";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePrintDocument } from "@/hooks/use-print-document";
import { docLabel } from "@/lib/compliance-docs";
import { CredentialCheckControl } from "@/components/employees/CredentialCheckControl";
import { credentialCheckError, type StaffCheckMethod } from "@/lib/credentials";
import { DOCUMENT_COMPLIANCE_BUCKETS, WORKER_DOCUMENT_TYPES } from "../../../supabase/functions/_shared/worker-document";
import { useLayaDecisions } from "@/hooks/use-laya";
import { decisionState, latestBySource, pct, type LayaDecision } from "@/lib/laya";

interface DocRow {
  id: string; document_type: string; document_name: string; expiry_date: string | null; issued_date: string | null;
  file_path: string | null; file_bucket: string | null; status: string | null; source: string | null; verified_at: string | null; verification_method: string | null; created_at: string; updated_at: string;
}
interface ScanRow { bucket: string; path: string; scan_status: string }
const scanKey = (bucket: string | null, path: string) => `${bucket || "compliance-docs"}|${path}`;

const localToday = () => {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
};
const fmt = (d: string | null) => (d ? new Date(d).toLocaleDateString("en-AU", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const typeLabel = (t: string) => WORKER_DOCUMENT_TYPES.find(([k]) => k === t)?.[1] ?? docLabel(t).replace(/_/g, " ");

/** Laya's document-type check (Suggest mode). A suggestion only — ticking off stays a manager's job. */
function LayaTypeHint({ d }: { d: LayaDecision | undefined }) {
  if (!d) return null;
  const st = decisionState(d);
  if (st.kind === "error" || st.kind === "lost") return <span className="block text-xs normal-case text-muted-foreground">Laya couldn’t check the type{st.kind === "error" ? ` (${st.message})` : ""}.</span>;
  if (st.kind === "pending") return <span className="block text-xs normal-case text-muted-foreground">Laya is checking the type…</span>;
  const s = d.suggestions.find((x) => x.kind === "document_type");
  if (!s || d.review_status) return null;
  return (
    <span className="block text-xs normal-case text-warning-emphasis">
      Laya: looks like {typeLabel(s.value)} ({pct(s.confidence)}). A machine suggestion — open the file to check.
    </span>
  );
}

export function EmployeeDocumentsTab({ employeeId }: { employeeId: string }) {
  const qc = useQueryClient();
  const { print, isPrinting } = usePrintDocument();
  const docs = useQuery({
    queryKey: ["employee-documents", employeeId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("document_compliance")
        .select("id, document_type, document_name, expiry_date, issued_date, file_path, file_bucket, status, source, verified_at, verification_method, created_at, updated_at")
        .eq("employee_id", employeeId).order("created_at", { ascending: false });
      if (error) throw error;
      const rows = (data ?? []) as DocRow[];
      const paths = rows.map((r) => r.file_path).filter((p): p is string => !!p);
      let scans: ScanRow[] = [];
      let scanError: string | null = null;
      if (paths.length) {
        // Staff uploads are in compliance-docs, the worker's phone uploads in worker-documents.
        const { data: s, error: sErr } = await dbUntyped.from("upload_scans").select("bucket, path, scan_status").in("bucket", [...DOCUMENT_COMPLIANCE_BUCKETS]).in("path", paths);
        if (sErr) scanError = sErr.message;
        scans = (s ?? []) as ScanRow[];
      }
      return { rows, scanError, scans: new Map(scans.map((s) => [scanKey(s.bucket, s.path), s.scan_status])) };
    },
  });
  const laya = useLayaDecisions("document_compliance", docs.data?.rows.map((r) => r.id) ?? []);
  const layaBy = latestBySource(laya.data ?? []);
  const verify = useMutation({
    mutationFn: async (v: { id: string; method: StaffCheckMethod; seen: string }) => {
      // _seen: the database refuses the check if the document changed after this screen read it
      const { error } = await supabase.rpc("verify_document_compliance" as never, { _document_id: v.id, _method: v.method, _seen: v.seen } as never);
      if (error) throw new Error(credentialCheckError(error.message));
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["employee-documents", employeeId] }); qc.invalidateQueries({ queryKey: ["document_compliance"] }); toast.success("Marked checked"); },
    onError: (e) => { qc.invalidateQueries({ queryKey: ["employee-documents", employeeId] }); toast.error(`Not marked checked: ${(e as Error).message}`); },
  });

  return (
    <Card>
      <CardHeader><CardTitle>Documents</CardTitle></CardHeader>
      <CardContent>
        {docs.isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : docs.isError ? (
          <Alert variant="destructive"><AlertDescription className="flex items-center justify-between gap-3">
            Couldn’t load this worker’s documents.
            <Button size="sm" variant="outline" onClick={() => docs.refetch()} disabled={docs.isFetching}>Retry</Button>
          </AlertDescription></Alert>
        ) : docs.data!.rows.length === 0 ? (
          <p className="text-center text-muted-foreground py-8">No documents on file for this worker.</p>
        ) : (
          <>
          {laya.error && <p role="alert" className="mb-2 text-xs text-destructive">Laya’s document-type checks couldn’t be loaded — none are shown below.</p>}
          {docs.data!.scanError && <p role="alert" className="mb-2 text-xs text-destructive">Virus-scan results couldn’t be loaded ({docs.data!.scanError}) — scan problems below may be missing.</p>}
          <Table>
            <TableHeader><TableRow>
              <TableHead>Document</TableHead><TableHead>Type</TableHead><TableHead>Expires</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Actions</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {docs.data!.rows.map((d) => {
                const scan = d.file_path ? docs.data!.scans.get(scanKey(d.file_bucket, d.file_path)) : undefined;
                const expired = !!d.expiry_date && d.expiry_date < orgToday();
                return (
                  <TableRow key={d.id}>
                    <TableCell className="font-medium">{d.document_name}{d.source === "worker_mobile" && <span className="block text-xs text-muted-foreground">Uploaded by the worker · {fmt(d.created_at)}</span>}</TableCell>
                    <TableCell className="capitalize">{typeLabel(d.document_type)}<LayaTypeHint d={layaBy.get(d.id)} /></TableCell>
                    <TableCell>{fmt(d.expiry_date)}</TableCell>
                    <TableCell className="space-x-1">
                      {expired ? <Badge variant="destructive">Expired</Badge> : d.verified_at ? <Badge variant="secondary">Checked</Badge> : d.status === "pending_review" ? <Badge variant="outline">Awaiting check</Badge> : null}
                      {scan === "infected" && <Badge variant="destructive">Failed virus scan</Badge>}
                      {scan === "error" && <Badge variant="outline">Scan couldn’t run</Badge>}
                    </TableCell>
                    <TableCell className="text-right space-x-1">
                      {d.file_path && (
                        <Button variant="ghost" size="sm" className="h-7 px-2" disabled={isPrinting || scan === "infected"} onClick={() => print("document_compliance", d.id)}>
                          <FileText className="h-3 w-3 mr-1" /> View
                        </Button>
                      )}
                      {scan !== "infected" && (
                        <CredentialCheckControl checkedAt={d.verified_at} method={d.verification_method} expired={expired}
                          pending={verify.isPending} onCheck={(method) => verify.mutate({ id: d.id, method, seen: d.updated_at })} />
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          </>
        )}
      </CardContent>
    </Card>
  );
}
