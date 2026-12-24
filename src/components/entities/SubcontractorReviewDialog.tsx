import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { QueryError } from "@/components/QueryError";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, FileText, ExternalLink, Check, X, Clock, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";

type Entity = { id: string; entity_type: string; legal_name: string | null; trading_name: string | null; abn: string | null; contact_email: string | null; ndis_registration_id: string | null; registered_address: string | null; bank_account_name: string | null; bank_bsb: string | null; bank_account_number: string | null; onboarding_status: string };
type Doc = { id: string; doc_type: string; file_path: string | null; reference_no: string | null; issued_at: string | null; expires_at: string | null; status: string; storage_bucket: string | null };
type Req = { doc_type: string; label: string; is_required: boolean; has_expiry: boolean; sort_order: number };

/** PRTCAS staff review of a submitted subcontractor application: business/bank details, per-document
 *  view (signed URL) + verify/reject, then Approve / Request changes / Reject. */
export default function SubcontractorReviewDialog({ entityId, open, onOpenChange }: { entityId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [notes, setNotes] = useState("");

  const { data: entity } = useQuery({
    queryKey: ["review_entity", entityId],
    queryFn: async (): Promise<Entity | null> => {
      const { data, error } = await dbUntyped.from("business_entities").select("id, entity_type, legal_name, trading_name, abn, contact_email, ndis_registration_id, registered_address, bank_account_name, bank_bsb, bank_account_number, onboarding_status").eq("id", entityId).maybeSingle();
      if (error) throw error;
      return (data as Entity | null) ?? null;
    },
    enabled: open,
  });
  const { data: docs = [], error: docsError, refetch: refetchDocs } = useQuery({
    queryKey: ["review_docs", entityId],
    queryFn: async () => { const { data, error } = await dbUntyped.from("business_entity_documents").select("id, doc_type, file_path, reference_no, issued_at, expires_at, status, storage_bucket").eq("entity_id", entityId); if (error) throw error; return (data ?? []) as Doc[]; },
    enabled: open,
  });
  const { data: reqs = [], error: reqsError, refetch: refetchReqs } = useQuery({
    queryKey: ["review_reqs", entity?.entity_type],
    queryFn: async () => { const { data, error } = await dbUntyped.from("subcontractor_requirements").select("doc_type, label, is_required, has_expiry, sort_order").eq("entity_type", entity!.entity_type).order("sort_order"); if (error) throw error; return (data ?? []) as Req[]; },
    enabled: open && !!entity?.entity_type,
  });
  // Bank account number is encrypted at rest — read via the gated, audit-logged decrypt RPC.
  const { data: bankNo } = useQuery({
    queryKey: ["review_bank", entityId],
    queryFn: async () => { const { data, error } = await dbRpc<string>("decrypt_entity_bank", { _entity_id: entityId }); if (error) throw error; return data ?? null; },
    enabled: open,
  });

  const docByType = useMemo(() => Object.fromEntries(docs.map((d) => [d.doc_type, d])), [docs]);
  const refetch = () => { qc.invalidateQueries({ queryKey: ["review_docs", entityId] }); qc.invalidateQueries({ queryKey: ["review_entity", entityId] }); };

  const view = async (path: string | null, bucket: string | null) => {
    if (!path) return;
    const { data, error } = await supabase.storage.from(bucket || "subcontractor-docs").createSignedUrl(path, 300);
    if (error || !data) { toast.error("Could not open document"); return; }
    window.open(data.signedUrl, "_blank", "noopener");
  };

  const setDoc = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      await dbUntyped.from("business_entity_documents").update({ status, verified_by: user?.id, verified_at: new Date().toISOString() }).eq("id", id);
    },
    onSuccess: refetch,
    onError: (e: Error) => toast.error(e.message),
  });

  const decide = useMutation({
    mutationFn: async (decision: "approve" | "request_changes" | "reject") => {
      const { error } = await dbRpc("record_onboarding_review", { _entity_id: entityId, _decision: decision, _notes: notes.trim() || null });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, decision) => {
      qc.invalidateQueries({ queryKey: ["prtcas_entities"] });
      toast.success(decision === "approve" ? "Approved — the subcontractor is now active." : decision === "request_changes" ? "Changes requested." : "Application declined.");
      onOpenChange(false); setNotes("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const today = orgToday();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Review application — {entity?.trading_name || entity?.legal_name || "…"}</DialogTitle></DialogHeader>
        {!entity ? <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
          <div className="space-y-5">
            {/* details */}
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
              <Detail k="Type" v={entity.entity_type.replace(/_/g, " ")} />
              <Detail k="Legal name" v={entity.legal_name} />
              <Detail k="ABN" v={entity.abn} />
              <Detail k={entity.entity_type === "provider" ? "Registration" : "NDIS reg"} v={entity.entity_type === "provider" ? "Not registered — under PRTCAS (BR-1)" : entity.ndis_registration_id} />
              <Detail k="Contact" v={entity.contact_email} />
              <Detail k="Address" v={entity.registered_address} />
              <Detail k="Bank" v={entity.bank_account_name ? `${entity.bank_account_name} · ${entity.bank_bsb} ${bankNo ?? "••••"}` : null} />
            </div>

            {/* documents */}
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Documents</p>
              {(docsError || reqsError) && (
                <QueryError compact what="the compliance documents" error={docsError ?? reqsError}
                  onRetry={() => { void refetchDocs(); void refetchReqs(); }} />
              )}
              <div className="rounded-md border divide-y">
                {!(docsError || reqsError) && reqs.map((r) => {
                  const d = docByType[r.doc_type];
                  const expired = d?.expires_at && d.expires_at < today;
                  return (
                    <div key={r.doc_type} className="flex items-center justify-between gap-3 px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{r.label} {!r.is_required && <Badge variant="outline" className="text-[10px] ml-1">optional</Badge>}</p>
                        <p className="text-[11px] text-muted-foreground">{d?.file_path ? <>ref {d.reference_no || "—"}{d.expires_at ? ` · expires ${d.expires_at}` : ""}</> : "Not provided"}
                          {expired && <span className="text-destructive"> · expired</span>}</p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {d?.status === "verified" && <Badge className="text-[10px] bg-success/15 text-success"><CheckCircle2 className="h-3 w-3 mr-0.5" />verified</Badge>}
                        {d?.status === "rejected" && <Badge className="text-[10px] bg-destructive/10 text-destructive">rejected</Badge>}
                        {d?.expires_at && !expired && d.status !== "verified" && <Clock className="h-3.5 w-3.5 text-muted-foreground" />}
                        {d?.file_path && <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => view(d.file_path, d.storage_bucket)}><ExternalLink className="h-3.5 w-3.5" /></Button>}
                        {d?.file_path && <Button size="sm" variant="ghost" className="h-7 text-xs text-success" onClick={() => setDoc.mutate({ id: d.id, status: "verified" })}><Check className="h-3.5 w-3.5" /></Button>}
                        {d?.file_path && <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive" onClick={() => setDoc.mutate({ id: d.id, status: "rejected" })}><X className="h-3.5 w-3.5" /></Button>}
                        {!d?.file_path && <FileText className="h-4 w-4 text-muted-foreground/40" />}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* decision */}
            <div className="space-y-2">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Notes to the subcontractor (required to request changes or reject)…" />
              <div className="flex gap-2 justify-end">
                <Button variant="outline" className="text-destructive" onClick={() => decide.mutate("reject")} disabled={decide.isPending || !!docsError || !!reqsError}>Reject</Button>
                <Button variant="outline" onClick={() => decide.mutate("request_changes")} disabled={decide.isPending || !!docsError || !!reqsError}>Request changes</Button>
                <Button onClick={() => decide.mutate("approve")} disabled={decide.isPending || !!docsError || !!reqsError}>{decide.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Approve</Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Detail({ k, v }: { k: string; v: string | null | undefined }) {
  return <><span className="text-muted-foreground">{k}</span><span className="font-medium truncate capitalize">{v || "—"}</span></>;
}
