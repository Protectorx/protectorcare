import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, ClipboardCheck, MessageSquare, CheckCircle2 } from "lucide-react";
import { format } from "date-fns";
import { SECTION_LABEL, FINDING_META, RESPONSE_META } from "@/lib/audit-sections";

type Note = {
  id: string; section_key: string; target_type: string | null; finding: string;
  auditor_note: string; created_at: string;
  provider_response: string | null; provider_response_status: string | null; provider_response_at: string | null;
  auditor_reviewed_at: string | null;
};

const toneClass: Record<string, string> = {
  good: "bg-success/10 text-success border-success/20",
  bad: "bg-destructive/10 text-destructive border-destructive/20",
  warn: "bg-warning/10 text-warning-emphasis border-warning/20",
};

/**
 * Provider-facing view of the external auditor's notes. Managers/admins of the audited tenant read
 * each note and respond (action / reflect / dispute); the auditor then reviews the response. Reads via
 * the tenant RLS SELECT policy on audit_notes; responds via the provider_respond_audit_note RPC.
 */
export function AuditNotesPanel() {
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, { text: string; status: string }>>({});

  const { data: notes = [], isLoading, error } = useQuery({
    queryKey: ["provider_audit_notes"],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("audit_notes")
        .select("id, section_key, target_type, finding, auditor_note, created_at, provider_response, provider_response_status, provider_response_at, auditor_reviewed_at")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data || []) as Note[];
    },
  });

  const respond = useMutation({
    mutationFn: async ({ id, text, status }: { id: string; text: string; status: string }) => {
      const { error } = await dbRpc("provider_respond_audit_note", { _note_id: id, _response: text, _response_status: status });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      queryClient.invalidateQueries({ queryKey: ["provider_audit_notes"] });
      setDrafts((d) => { const n = { ...d }; delete n[v.id]; return n; });
      toast.success("Response sent to the auditor");
    },
    onError: (e: any) => toast.error(e.message),
  });

  if (isLoading) return <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="text-sm text-destructive py-6 text-center">Couldn't load audit notes. Refresh to retry.</p>;

  const openCount = notes.filter((n) => !n.provider_response).length;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <ClipboardCheck className="h-4 w-4" /> Auditor notes
          {openCount > 0 && <Badge variant="secondary">{openCount} awaiting your response</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {notes.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-8">
            No auditor notes yet. When an external auditor reviews your service, their section-by-section notes appear
            here for you to action or reflect on.
          </p>
        ) : notes.map((n) => {
          const fm = FINDING_META[n.finding] || FINDING_META.observation;
          const draft = drafts[n.id] || { text: "", status: "actioned" };
          return (
            <div key={n.id} className="rounded-md border p-3 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <Badge variant="outline" className={toneClass[fm.tone]}>{fm.label}</Badge>
                <span className="text-sm font-medium">{SECTION_LABEL[n.section_key] || n.section_key}</span>
                {n.target_type && <Badge variant="secondary" className="text-[10px]">on a {n.target_type}</Badge>}
                <span className="text-xs text-muted-foreground ml-auto">{format(new Date(n.created_at), "dd MMM yyyy")}</span>
              </div>
              <p className="text-sm">{n.auditor_note}</p>

              {n.provider_response ? (
                <div className="rounded-md bg-muted/50 p-2.5 text-sm space-y-1">
                  <div className="flex items-center gap-2">
                    <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="font-medium text-xs">Your response</span>
                    {n.provider_response_status && (
                      <Badge variant="outline" className={`text-[10px] ${toneClass[RESPONSE_META[n.provider_response_status]?.tone || "warn"]}`}>
                        {RESPONSE_META[n.provider_response_status]?.label || n.provider_response_status}
                      </Badge>
                    )}
                    {n.auditor_reviewed_at
                      ? <Badge variant="outline" className={`text-[10px] ${toneClass.good}`}><CheckCircle2 className="h-3 w-3 mr-0.5" /> Reviewed by auditor</Badge>
                      : <span className="text-[10px] text-muted-foreground ml-auto">Awaiting auditor review</span>}
                  </div>
                  <p className="text-muted-foreground">{n.provider_response}</p>
                </div>
              ) : (
                <div className="space-y-2 pt-1">
                  <Textarea rows={2} placeholder="Describe the action you've taken, or your reflection on this note…"
                    value={draft.text}
                    onChange={(e) => setDrafts((d) => ({ ...d, [n.id]: { ...draft, text: e.target.value } }))} />
                  <div className="flex items-center gap-2">
                    <Select value={draft.status} onValueChange={(v) => setDrafts((d) => ({ ...d, [n.id]: { ...draft, status: v } }))}>
                      <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="actioned">Actioned</SelectItem>
                        <SelectItem value="reflected">Reflected</SelectItem>
                        <SelectItem value="disputed">Disputed</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button size="sm" disabled={!draft.text.trim() || respond.isPending}
                      onClick={() => respond.mutate({ id: n.id, text: draft.text.trim(), status: draft.status })}>
                      {respond.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Send response
                    </Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
