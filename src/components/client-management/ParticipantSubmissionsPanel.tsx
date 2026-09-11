import { useQuery } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Loader2, Receipt, ClipboardList, Paperclip, ShieldAlert, ShieldCheck, Clock } from "lucide-react";
import { format } from "date-fns";

type Submission = {
  kind: "reimbursement" | "plan_review";
  id: string; status: string; amount_cents: number | null; created_at: string;
  doc_path: string | null; doc_name: string | null; scan_status: string | null; submitted_by: string | null;
};

const AUD = (c: number | null) => (c == null ? null : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(c / 100));

/**
 * A participant's own claims + plan-review/reassessment applications, shown to their provider. Documents
 * are released here ONLY once malware scanning clears them (scan_status='clean'); pending files show as
 * "scanning", infected/blocked files can't be opened.
 */
export function ParticipantSubmissionsPanel({ clientId }: { clientId: string }) {
  const { data: items = [], isLoading, error } = useQuery({
    queryKey: ["participant_submissions", clientId],
    queryFn: async () => {
      const { data, error } = await dbRpc<Submission[]>("get_participant_submissions", { _client_id: clientId });
      if (error) throw new Error(error.message);
      return (data ?? []) as Submission[];
    },
    enabled: !!clientId,
  });

  // Cleared documents only. A clean file is served via a short-lived signed URL (forced download); a
  // non-clean file is blocked here (matches the SubmissionsInbox quarantine gate).
  const openDoc = async (path: string, scan: string | null) => {
    if (scan !== "clean") {
      // Re-check live in case the scan finished since the list loaded.
      const { data: fresh } = await dbUntyped.from("upload_scans").select("scan_status").eq("bucket", "intake-uploads").eq("path", path).maybeSingle();
      const st = (fresh as { scan_status?: string } | null)?.scan_status ?? scan ?? "unscanned";
      if (st !== "clean") {
        toast.error(st === "infected" ? "This file was flagged by malware scanning and is blocked."
          : "This document hasn't cleared malware scanning yet — check back shortly.");
        return;
      }
    }
    const { data: signed, error } = await supabase.storage.from("intake-uploads").createSignedUrl(path, 600, { download: true });
    if (error || !signed?.signedUrl) { toast.error("Couldn't open the document."); return; }
    window.open(signed.signedUrl, "_blank", "noopener");
  };

  const scanBadge = (scan: string | null) => {
    if (scan === "clean") return <Badge variant="outline" className="bg-success/10 text-success border-success/20"><ShieldCheck className="h-3 w-3 mr-0.5" /> Cleared</Badge>;
    if (scan === "infected") return <Badge variant="outline" className="bg-destructive/10 text-destructive border-destructive/20"><ShieldAlert className="h-3 w-3 mr-0.5" /> Blocked</Badge>;
    if (scan === "pending" || scan == null) return <Badge variant="outline" className="bg-warning/10 text-warning-emphasis border-warning/20"><Clock className="h-3 w-3 mr-0.5" /> Scanning</Badge>;
    return <Badge variant="outline" className="text-muted-foreground">{scan}</Badge>;
  };

  if (isLoading) return <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="text-sm text-destructive py-4 text-center">Couldn't load this participant's claims. Refresh to retry.</p>;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <Receipt className="h-4 w-4" /> Claims &amp; plan reviews
          {items.length > 0 && <Badge variant="secondary">{items.length}</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0 divide-y">
        {items.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            No claims or plan-review requests from this participant yet. When they submit a reimbursement claim or apply
            for a reassessment, it appears here with any attached document (released once it clears malware scanning).
          </p>
        ) : items.map((it) => (
          <div key={`${it.kind}-${it.id}`} className="flex items-center justify-between gap-3 px-4 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-medium flex items-center gap-1.5">
                {it.kind === "reimbursement"
                  ? <><Receipt className="h-3.5 w-3.5 text-muted-foreground" /> Reimbursement claim{it.amount_cents != null ? ` · ${AUD(it.amount_cents)}` : ""}</>
                  : <><ClipboardList className="h-3.5 w-3.5 text-muted-foreground" /> Plan review / reassessment</>}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {format(new Date(it.created_at), "dd MMM yyyy")}
                {it.submitted_by ? ` · ${it.submitted_by}` : ""} · <span className="capitalize">{it.status}</span>
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {it.doc_path ? (
                <>
                  {scanBadge(it.scan_status)}
                  <Button size="sm" variant="outline" className="h-7 text-xs" disabled={it.scan_status !== "clean"}
                    onClick={() => openDoc(it.doc_path!, it.scan_status)}>
                    <Paperclip className="h-3.5 w-3.5 mr-1" /> Document
                  </Button>
                </>
              ) : <span className="text-[11px] text-muted-foreground">no attachment</span>}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
