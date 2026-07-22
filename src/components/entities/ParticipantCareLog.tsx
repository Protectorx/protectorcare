import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Loader2, NotebookPen, CalendarClock } from "lucide-react";
import { toast } from "sonner";

type Note = { id: string; content: string; note_type: string; created_at: string };
type Shift = { id: string; shift_date: string; start_time: string | null; end_time: string | null; status: string; service_type: string | null; authorization_status: string | null };

/** Care log for a participant, for the ENGAGED subcontractor: log a delivered shift + progress notes,
 *  and see their own history. All via engagement-gated RPCs — records live in the participant's
 *  (umbrella) tenant, attributed to this subcontractor; only their own records come back (fairness
 *  firewall). A logged shift is pending umbrella authorisation/billing. Disengagement removes access. */
export default function ParticipantCareLog({ participantId }: { participantId: string }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");
  const [shift, setShift] = useState({ date: "", start: "", end: "", service: "" });

  const { data, isLoading } = useQuery({
    queryKey: ["participant_care_log", participantId],
    queryFn: async (): Promise<{ notes: Note[]; shifts: Shift[] }> => {
      const { data } = await dbRpc<{ notes: Note[]; shifts: Shift[] }>("get_participant_care_log", { _participant_id: participantId });
      return data ?? { notes: [], shifts: [] };
    },
    enabled: !!participantId,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: ["participant_care_log", participantId] });

  const addNote = useMutation({
    mutationFn: async () => { const { error } = await dbRpc("log_participant_note", { _participant_id: participantId, _content: draft.trim() }); if (error) throw new Error(error.message); },
    onSuccess: () => { invalidate(); setDraft(""); toast.success("Progress note added."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const logShift = useMutation({
    mutationFn: async () => {
      if (!shift.date) throw new Error("Pick the shift date");
      const { error } = await dbRpc("log_participant_shift", {
        _participant_id: participantId, _shift_date: shift.date,
        _start_time: shift.start || null, _end_time: shift.end || null, _service_type: shift.service || null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { invalidate(); setShift({ date: "", start: "", end: "", service: "" }); toast.success("Delivered shift logged — pending ProtectorCare authorisation."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const notes = data?.notes ?? [];
  const shifts = data?.shifts ?? [];
  const today = new Date().toISOString().slice(0, 10);
  const hhmm = (t: string | null) => (t ? t.slice(0, 5) : "");

  return (
    <div className="space-y-4">
      {/* Delivered shifts */}
      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1"><CalendarClock className="h-3.5 w-3.5" /> Log a delivered shift</p>
        <div className="grid grid-cols-2 gap-2">
          <Input type="date" value={shift.date} max={today} onChange={(e) => setShift((s) => ({ ...s, date: e.target.value }))} className="h-8 text-xs" />
          <Input placeholder="Service (e.g. Personal care)" value={shift.service} onChange={(e) => setShift((s) => ({ ...s, service: e.target.value }))} className="h-8 text-xs" />
          <Input type="time" value={shift.start} onChange={(e) => setShift((s) => ({ ...s, start: e.target.value }))} className="h-8 text-xs" />
          <Input type="time" value={shift.end} onChange={(e) => setShift((s) => ({ ...s, end: e.target.value }))} className="h-8 text-xs" />
        </div>
        <div className="flex justify-end">
          <Button size="sm" disabled={logShift.isPending || !shift.date} onClick={() => logShift.mutate()}>
            {logShift.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Log shift
          </Button>
        </div>
        {shifts.length > 0 && (
          <div className="space-y-1 max-h-40 overflow-y-auto">
            {shifts.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-2 text-xs border-b border-border/50 pb-1 last:border-0">
                <span className="min-w-0 truncate">{s.shift_date}{s.start_time ? ` · ${hhmm(s.start_time)}–${hhmm(s.end_time)}` : ""} <span className="text-muted-foreground">{s.service_type || ""}</span></span>
                <Badge variant="outline" className="text-[10px] shrink-0 capitalize">{s.authorization_status || "pending"}</Badge>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Progress notes */}
      <div className="space-y-2 pt-2 border-t">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1"><NotebookPen className="h-3.5 w-3.5" /> Progress notes</p>
        <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} placeholder="Record the care you delivered…" />
        <div className="flex justify-end">
          <Button size="sm" disabled={addNote.isPending || !draft.trim()} onClick={() => addNote.mutate()}>
            {addNote.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Add note
          </Button>
        </div>
        {isLoading ? (
          <div className="flex justify-center py-2"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
        ) : notes.length === 0 ? (
          <p className="text-xs text-muted-foreground">No progress notes yet.</p>
        ) : (
          <div className="space-y-1.5 max-h-40 overflow-y-auto">
            {notes.map((n) => (
              <div key={n.id} className="text-xs border-b border-border/50 pb-1.5 last:border-0">
                <p className="whitespace-pre-wrap">{n.content}</p>
                <p className="text-[10px] text-muted-foreground mt-0.5">{new Date(n.created_at).toLocaleString("en-AU")}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
