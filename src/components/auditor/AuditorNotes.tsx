import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { QueryError } from "@/components/QueryError";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Loader2, MessageSquare, CheckCircle2, Plus, Lock } from "lucide-react";
import { format } from "date-fns";
import { AUDIT_SECTIONS, SECTION_LABEL, FINDING_META, RESPONSE_META } from "@/lib/audit-sections";

export type AuditNote = {
  id: string; section_key: string; target_type: string | null; target_id: string | null; finding: string;
  auditor_note: string; created_at: string;
  provider_response: string | null; provider_response_status: string | null; provider_response_at: string | null;
  auditor_reviewed_at: string | null;
};

const toneClass: Record<string, string> = {
  good: "bg-success/10 text-success border-success/20",
  bad: "bg-destructive/10 text-destructive border-destructive/20",
  warn: "bg-warning/10 text-warning-emphasis border-warning/20",
};

export function useAuditNotes(assignmentId: string | undefined) {
  return useQuery({
    queryKey: ["auditor_notes", assignmentId],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("audit_notes")
        .select("id, section_key, target_type, target_id, finding, auditor_note, created_at, provider_response, provider_response_status, provider_response_at, auditor_reviewed_at")
        .eq("assignment_id", assignmentId!)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data || []) as AuditNote[];
    },
    enabled: !!assignmentId,
  });
}

// Shared display of a provider response + auditor "mark reviewed" control.
function ResponseBlock({ note, locked, onReviewed }: { note: AuditNote; locked: boolean; onReviewed: (id: string) => void }) {
  if (!note.provider_response) {
    return <p className="text-xs text-muted-foreground italic">Awaiting the provider's response.</p>;
  }
  const rm = RESPONSE_META[note.provider_response_status || ""] || RESPONSE_META.reflected;
  return (
    <div className="rounded-md bg-muted/50 p-2.5 text-sm space-y-1">
      <div className="flex items-center gap-2 flex-wrap">
        <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="font-medium text-xs">Provider response</span>
        <Badge variant="outline" className={`text-[10px] ${toneClass[rm.tone]}`}>{rm.label}</Badge>
        {note.auditor_reviewed_at ? (
          <Badge variant="outline" className={`text-[10px] ${toneClass.good}`}><CheckCircle2 className="h-3 w-3 mr-0.5" /> Reviewed</Badge>
        ) : !locked && (
          <Button size="sm" variant="ghost" className="h-6 text-[11px] ml-auto" onClick={() => onReviewed(note.id)}>Mark reviewed</Button>
        )}
      </div>
      <p className="text-muted-foreground">{note.provider_response}</p>
    </div>
  );
}

/** Section-by-section checklist. One note + finding per fixed audit section; locked once the result is submitted. */
export function AuditorSectionsTab({ assignmentId, locked }: { assignmentId: string; locked: boolean }) {
  const qc = useQueryClient();
  const { data: notes = [], isLoading, error: notesError, refetch, isFetching } = useAuditNotes(assignmentId);
  const [edit, setEdit] = useState<Record<string, { finding: string; text: string }>>({});

  const save = useMutation({
    mutationFn: async ({ key, noteId, finding, text }: { key: string; noteId: string | null; finding: string; text: string }) => {
      const { error } = await dbRpc("auditor_upsert_note", {
        _note_id: noteId, _section_key: key, _finding: finding, _auditor_note: text, _target_type: null, _target_id: null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["auditor_notes", assignmentId] });
      setEdit((e) => { const n = { ...e }; delete n[v.key]; return n; });
      toast.success("Section note saved");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const reviewed = useMutation({
    mutationFn: async (id: string) => { const { error } = await dbRpc("auditor_mark_note_reviewed", { _note_id: id }); if (error) throw new Error(error.message); },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["auditor_notes", assignmentId] }),
    onError: (e: any) => toast.error(e.message),
  });

  if (isLoading) return <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  // A failed read must not look like "no notes yet" — that invites duplicate section notes.
  if (notesError) return <QueryError what="your section notes" error={notesError} onRetry={() => void refetch()} retrying={isFetching} />;

  return (
    <div className="space-y-3">
      {locked && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground border rounded-md p-2.5 bg-muted/40">
          <Lock className="h-4 w-4" /> Result submitted — section notes are locked. You can still read provider responses below.
        </div>
      )}
      {AUDIT_SECTIONS.map((s) => {
        const note = notes.find((n) => n.section_key === s.key && !n.target_type);
        const draft = edit[s.key];
        const fm = note ? (FINDING_META[note.finding] || FINDING_META.observation) : null;
        return (
          <Card key={s.key}>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2 flex-wrap">
                {s.label}
                {note && fm && <Badge variant="outline" className={toneClass[fm.tone]}>{fm.label}</Badge>}
              </CardTitle>
              <p className="text-xs text-muted-foreground">{s.hint}</p>
            </CardHeader>
            <CardContent className="space-y-2">
              {note && !draft ? (
                <>
                  <p className="text-sm whitespace-pre-wrap">{note.auditor_note}</p>
                  <ResponseBlock note={note} locked={locked} onReviewed={(id) => reviewed.mutate(id)} />
                  {!locked && (
                    <Button size="sm" variant="outline" onClick={() => setEdit((e) => ({ ...e, [s.key]: { finding: note.finding, text: note.auditor_note } }))}>Edit note</Button>
                  )}
                </>
              ) : !locked ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <Select value={(draft?.finding) || note?.finding || "observation"}
                      onValueChange={(v) => setEdit((e) => ({ ...e, [s.key]: { finding: v, text: draft?.text ?? note?.auditor_note ?? "" } }))}>
                      <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="compliant">Compliant</SelectItem>
                        <SelectItem value="observation">Observation</SelectItem>
                        <SelectItem value="issue">Issue found</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <Textarea rows={3} placeholder={`Notes on ${s.label.toLowerCase()}…`}
                    value={draft?.text ?? note?.auditor_note ?? ""}
                    onChange={(ev) => setEdit((e) => ({ ...e, [s.key]: { finding: draft?.finding ?? note?.finding ?? "observation", text: ev.target.value } }))} />
                  <div className="flex gap-2">
                    <Button size="sm" disabled={save.isPending || !((draft?.text ?? "").trim())}
                      onClick={() => save.mutate({ key: s.key, noteId: note?.id ?? null, finding: draft?.finding ?? "observation", text: (draft?.text ?? "").trim() })}>
                      {save.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Save note
                    </Button>
                    {draft && note && <Button size="sm" variant="ghost" onClick={() => setEdit((e) => { const n = { ...e }; delete n[s.key]; return n; })}>Cancel</Button>}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground italic">No note recorded for this section.</p>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

/** Ad-hoc note button — attaches a note to an individual record (shift / employee / incident). */
export function AuditNoteButton({ assignmentId, targetType, targetId, label = "Audit note", disabled }:
  { assignmentId: string; targetType: string; targetId: string; label?: string; disabled?: boolean }) {
  const qc = useQueryClient();
  const { data: notes = [] } = useAuditNotes(assignmentId);
  const existing = notes.find((n) => n.target_type === targetType && n.target_id === targetId);
  const [open, setOpen] = useState(false);
  const [finding, setFinding] = useState("observation");
  const [text, setText] = useState("");

  const save = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("auditor_upsert_note", {
        _note_id: existing?.id ?? null, _section_key: "record", _finding: finding, _auditor_note: text.trim(),
        _target_type: targetType, _target_id: targetId,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["auditor_notes", assignmentId] }); setOpen(false); toast.success("Note saved"); },
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <>
      <Button size="sm" variant={existing ? "secondary" : "outline"} disabled={disabled}
        onClick={() => { setFinding(existing?.finding || "observation"); setText(existing?.auditor_note || ""); setOpen(true); }}>
        <Plus className="h-3 w-3 mr-1" /> {existing ? "Note ✓" : label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Audit note on this {targetType}</DialogTitle></DialogHeader>
          <div className="space-y-3 pt-1">
            <Select value={finding} onValueChange={setFinding}>
              <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="compliant">Compliant</SelectItem>
                <SelectItem value="observation">Observation</SelectItem>
                <SelectItem value="issue">Issue found</SelectItem>
              </SelectContent>
            </Select>
            <Textarea rows={3} placeholder="What did you find on this record?" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <DialogFooter>
            <Button disabled={!text.trim() || save.isPending} onClick={() => save.mutate()}>
              {save.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Save note
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Submit the overall pass/fail. Once submitted, shows the awaiting-confirmation state. */
export function AuditorResultPanel({ status, result, resultNotes }:
  { status: string; result: string | null; resultNotes: string | null }) {
  const qc = useQueryClient();
  const [choice, setChoice] = useState<string>("");
  const [notes, setNotes] = useState("");

  const submit = useMutation({
    mutationFn: async () => { const { error } = await dbRpc("auditor_submit_result", { _result: choice, _notes: notes.trim() }); if (error) throw new Error(error.message); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["auditor-assignment"] }); toast.success("Result submitted — awaiting Protector & Care confirmation"); },
    onError: (e: any) => toast.error(e.message),
  });

  if (status === "result_submitted") {
    return (
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Audit result</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <div className="flex items-center gap-2">
            <Badge variant={result === "pass" ? "default" : "destructive"}>{result === "pass" ? "✓ PASS" : "✗ FAIL"}</Badge>
            <span className="text-sm text-muted-foreground">Submitted — awaiting Protector & Care confirmation.</span>
          </div>
          {resultNotes && <p className="text-sm whitespace-pre-wrap">{resultNotes}</p>}
          <p className="text-xs text-muted-foreground">Once confirmed, your access to this audit ends. You can still review provider responses until then.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-sm">Submit audit result</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          When your review is complete, record the overall outcome. Submitting locks your notes and hands the result to
          Protector & Care to confirm — confirmation ends your access to this audit.
        </p>
        <div className="flex gap-2">
          <Button variant={choice === "pass" ? "default" : "outline"} onClick={() => setChoice("pass")}>✓ Pass</Button>
          <Button variant={choice === "fail" ? "destructive" : "outline"} onClick={() => setChoice("fail")}>✗ Fail</Button>
        </div>
        <Textarea rows={3} placeholder="Overall summary / rationale for the result…" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <Button disabled={!choice || !notes.trim() || submit.isPending} onClick={() => submit.mutate()}>
          {submit.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Submit {choice ? choice.toUpperCase() : "result"}
        </Button>
      </CardContent>
    </Card>
  );
}
