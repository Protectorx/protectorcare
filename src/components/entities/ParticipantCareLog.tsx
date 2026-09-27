import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Loader2, NotebookPen } from "lucide-react";
import { toast } from "sonner";

type Note = { id: string; content: string; note_type: string; created_at: string };

/** Quick progress-note log for an engaged participant, for the ENGAGED subcontractor. Notes are stored
 *  in the participant's (umbrella) tenant, attributed to this subcontractor; only their own notes come
 *  back (fairness firewall). Disengagement removes access automatically. Delivered SHIFTS are rostered
 *  natively via Client Management (mirror client) → the shift/payroll pipeline, not here.
 *
 *  `canWrite=false` (plan managers) hides the composer: plan management administers the participant's
 *  FUNDING, not their care, so it does not author the clinical record. log_participant_note() refuses
 *  a plan_management entity server-side — this just stops us showing a control that would fail. */
export default function ParticipantCareLog({ participantId, canWrite = true }: { participantId: string; canWrite?: boolean }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");

  const { data, isLoading } = useQuery({
    queryKey: ["participant_care_log", participantId],
    queryFn: async (): Promise<{ notes: Note[] }> => {
      const { data, error } = await dbRpc<{ notes: Note[] }>("get_participant_care_log", { _participant_id: participantId });
      if (error) throw error;
      return data ?? { notes: [] };
    },
    enabled: !!participantId,
  });

  const addNote = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("log_participant_note", { _participant_id: participantId, _content: draft.trim() });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["participant_care_log", participantId] }); setDraft(""); toast.success("Progress note added."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const notes = data?.notes ?? [];

  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1"><NotebookPen className="h-3.5 w-3.5" /> Progress notes</p>
      {canWrite && (
        <>
          <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} placeholder="Record the care you delivered…" />
          <div className="flex justify-end">
            <Button size="sm" disabled={addNote.isPending || !draft.trim()} onClick={() => addNote.mutate()}>
              {addNote.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Add note
            </Button>
          </div>
        </>
      )}
      {isLoading ? (
        <div className="flex justify-center py-2"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
      ) : notes.length === 0 ? (
        <p className="text-xs text-muted-foreground">No progress notes yet.</p>
      ) : (
        <div className="space-y-1.5 max-h-52 overflow-y-auto">
          {notes.map((n) => (
            <div key={n.id} className="text-xs border-b border-border/50 pb-1.5 last:border-0">
              <p className="whitespace-pre-wrap">{n.content}</p>
              <p className="text-[10px] text-muted-foreground mt-0.5">{new Date(n.created_at).toLocaleString("en-AU")}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
