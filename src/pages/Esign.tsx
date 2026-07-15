import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/EmptyState";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FileSignature, Plus, Send, Loader2, ShieldCheck, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import EsignPrepare from "@/components/esign/EsignPrepare";
import { USIGN_DOC_TYPES } from "@/lib/usign";

const STATUS_VARIANT: Record<string, string> = {
  draft: "secondary", sent: "default", in_progress: "default",
  completed: "default", declined: "destructive", voided: "secondary", expired: "secondary",
};
const docLabel = (v: string) => USIGN_DOC_TYPES.find((d) => d.value === v)?.label ?? v;

export default function Esign() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [mode, setMode] = useState<"list" | "prepare">("list");
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [codes, setCodes] = useState<Array<{ name: string; email: string; code: string }> | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<Record<string, any> | null>(null);

  const handleVerify = async (envelopeId: string) => {
    setVerifyingId(envelopeId);
    const { data, error } = await supabase.functions.invoke("usign-verify", { body: { envelope_id: envelopeId } });
    setVerifyingId(null);
    if (error || data?.error) { toast.error("Could not verify"); return; }
    setVerifyResult(data);
  };

  const handleSend = async (envelopeId: string) => {
    setSendingId(envelopeId);
    const { data, error } = await supabase.functions.invoke("usign-send", { body: { envelope_id: envelopeId } });
    setSendingId(null);
    if (error || data?.error) { toast.error(data?.error ? `Could not send: ${data.error}` : "Could not send"); return; }
    toast.success(`Sent to ${data.sent_to}`);
    if (Array.isArray(data.access_codes) && data.access_codes.length > 0) setCodes(data.access_codes);
    qc.invalidateQueries({ queryKey: ["usign_envelopes"] });
  };

  const { data: envelopes = [], isLoading } = useQuery({
    queryKey: ["usign_envelopes", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("usign_envelopes")
        .select("*, usign_recipients(id, status)")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenantId && mode === "list",
  });

  if (mode === "prepare") {
    return (
      <div className="space-y-4">
        <EsignPrepare onDone={() => { setMode("list"); qc.invalidateQueries({ queryKey: ["usign_envelopes"] }); }} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><FileSignature className="h-6 w-6 text-primary" /> E-Signatures</h1>
          <p className="text-muted-foreground text-sm mt-1">Prepare care documents for legally-binding electronic signing.</p>
        </div>
        <Button onClick={() => setMode("prepare")}><Plus className="h-4 w-4 mr-1" /> New envelope</Button>
      </div>

      {isLoading ? (
        <div className="py-16 text-center text-muted-foreground">Loading…</div>
      ) : envelopes.length === 0 ? (
        <EmptyState icon={FileSignature} title="No documents yet" description="Prepare a PDF, add signers and fields, then send for signature." actionLabel="New envelope" onAction={() => setMode("prepare")} />
      ) : (
        <Card>
          <CardContent className="p-0 divide-y">
            {envelopes.map((e: any) => {
              const recs = e.usign_recipients || [];
              const signed = recs.filter((r: any) => r.status === "signed").length;
              return (
                <div key={e.id} className="flex items-center justify-between gap-3 p-4">
                  <div className="min-w-0">
                    <p className="font-medium truncate">{e.title}</p>
                    <p className="text-xs text-muted-foreground">{docLabel(e.doc_type)} · {recs.length} signer(s){recs.length ? ` · ${signed}/${recs.length} signed` : ""} · {new Date(e.created_at).toLocaleDateString()}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {e.status === "draft" && (
                      <Button size="sm" variant="outline" onClick={() => handleSend(e.id)} disabled={sendingId === e.id}>
                        {sendingId === e.id ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Send className="h-4 w-4 mr-1" />}
                        Send
                      </Button>
                    )}
                    {e.status === "completed" && (
                      <Button size="sm" variant="outline" onClick={() => handleVerify(e.id)} disabled={verifyingId === e.id}>
                        {verifyingId === e.id ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <ShieldCheck className="h-4 w-4 mr-1" />}
                        Verify
                      </Button>
                    )}
                    <Badge variant={(STATUS_VARIANT[e.status] as any) || "secondary"}>{e.status}</Badge>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      <Dialog open={!!codes} onOpenChange={(o) => !o && setCodes(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Access codes to share</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">Send each signer their code by a separate channel (call/SMS) — not in the same email as the signing link.</p>
          <div className="divide-y border rounded-md">
            {(codes ?? []).map((c) => (
              <div key={c.email} className="flex items-center justify-between p-2 text-sm">
                <span className="truncate">{c.name} · {c.email}</span>
                <span className="font-mono font-semibold tracking-widest">{c.code}</span>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!verifyResult} onOpenChange={(o) => !o && setVerifyResult(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Integrity check</DialogTitle></DialogHeader>
          {verifyResult && (
            <div className="space-y-3 text-sm">
              <div className={`flex items-center gap-2 font-medium ${verifyResult.valid ? "text-emerald-600" : "text-destructive"}`}>
                {verifyResult.valid ? <ShieldCheck className="h-5 w-5" /> : <ShieldAlert className="h-5 w-5" />}
                {verifyResult.valid ? "Valid — signature intact, document unmodified" : "Invalid — the sealed document may have been altered"}
              </div>
              <p className="text-xs text-muted-foreground">Hash match: {String(verifyResult.hash_match)} · Signature valid: {String(verifyResult.signature_valid)}</p>
              {verifyResult.document_hash && <p className="text-xs break-all"><span className="text-muted-foreground">SHA-256:</span> {verifyResult.document_hash}</p>}
              <div className="flex gap-2 pt-2">
                {verifyResult.sealed_url && <Button asChild size="sm"><a href={verifyResult.sealed_url} target="_blank" rel="noreferrer">Download signed PDF</a></Button>}
                {verifyResult.certificate_url && <Button asChild size="sm" variant="outline"><a href={verifyResult.certificate_url} target="_blank" rel="noreferrer">Certificate</a></Button>}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
