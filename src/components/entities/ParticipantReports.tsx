import { useState, useRef } from "react";
import { QueryError } from "@/components/QueryError";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, FileUp, FileText, ExternalLink } from "lucide-react";
import { toast } from "sonner";

const TYPES = [
  { v: "ot_report", l: "OT report" },
  { v: "physio_report", l: "Physio report" },
  { v: "doctor_report", l: "GP / doctor report" },
  { v: "specialist_report", l: "Specialist report" },
  { v: "external_report", l: "Other report" },
];
const typeLabel = (v: string) => TYPES.find((t) => t.v === v)?.l ?? v.replace(/_/g, " ");

type Report = { id: string; file_name: string; document_type: string; created_at: string; notes: string | null };

async function callReports(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke("participant-reports", { body });
  if (error) throw new Error(error.message || "Request failed");
  if ((data as { error?: string })?.error) throw new Error((data as { error: string }).error);
  return data as Record<string, unknown>;
}

/** Upload + list external reports (OT / physio / doctor …) for an ENGAGED participant. The file lands
 *  under the real participant in ProtectorCare's tenant (so it's in the participant's record), attributed
 *  to this subcontractor; only their own uploads are listed back. Engagement-gated server-side. */
export default function ParticipantReports({ participantId }: { participantId: string }) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [type, setType] = useState("ot_report");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const { data: reports = [], isLoading, error, refetch } = useQuery({
    queryKey: ["participant_reports", participantId],
    queryFn: async (): Promise<Report[]> => { const d = await callReports({ action: "list", participant_id: participantId }); return (d.reports as Report[]) ?? []; },
    enabled: !!participantId,
  });

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) { toast.error("File must be under 15 MB"); return; }
    setBusy(true);
    try {
      const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(file); });
      await callReports({ action: "upload", participant_id: participantId, file_base64: b64, file_name: file.name, mime_type: file.type || "application/octet-stream", report_type: type, title: title.trim() || null });
      qc.invalidateQueries({ queryKey: ["participant_reports", participantId] });
      setTitle(""); if (fileRef.current) fileRef.current.value = "";
      toast.success("Report uploaded to the participant's record.");
    } catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  };

  const view = useMutation({
    mutationFn: async (id: string) => { const d = await callReports({ action: "sign", participant_id: participantId, document_id: id }); return d.url as string; },
    onSuccess: (url) => window.open(url, "_blank", "noopener"),
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1"><FileUp className="h-3.5 w-3.5" /> External reports</p>
      <div className="flex gap-2">
        <Select value={type} onValueChange={setType}>
          <SelectTrigger className="h-8 text-xs w-40"><SelectValue /></SelectTrigger>
          <SelectContent>{TYPES.map((t) => <SelectItem key={t.v} value={t.v}>{t.l}</SelectItem>)}</SelectContent>
        </Select>
        <Input className="h-8 text-xs" placeholder="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div>
        <input ref={fileRef} type="file" className="hidden" onChange={onFile} accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" />
        <Button size="sm" variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <FileUp className="h-3.5 w-3.5 mr-1" />} Upload report
        </Button>
      </div>
      {isLoading ? (
        <div className="flex justify-center py-2"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
      ) : error ? (
        <QueryError compact what="reports" error={error} onRetry={() => refetch()} />
      ) : reports.length === 0 ? (
        <p className="text-xs text-muted-foreground">No reports uploaded yet.</p>
      ) : (
        <div className="space-y-1 max-h-40 overflow-y-auto">
          {reports.map((r) => (
            <div key={r.id} className="flex items-center justify-between gap-2 text-xs border-b border-border/50 pb-1 last:border-0">
              <span className="min-w-0 truncate"><FileText className="h-3 w-3 inline mr-1" />{r.notes || r.file_name} <span className="text-muted-foreground">· {typeLabel(r.document_type)}</span></span>
              <Button size="sm" variant="ghost" className="h-6 px-1.5 text-xs shrink-0" disabled={view.isPending} onClick={() => view.mutate(r.id)}><ExternalLink className="h-3 w-3" /></Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
