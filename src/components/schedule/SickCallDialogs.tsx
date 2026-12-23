// Sick calls in the office (work board P06). A worker who can't work a rostered shift reports it from the worker
// app, or the office records it here (ReportAbsenceDialog); either way the shift is released. A manager then
// approves who to offer it to (SickCallCoverDialog): the ranking is triggerSickLeaveReplacement, within the sick
// worker's provider, and the offers go out through approve_sick_call_cover -> broadcast_shift_offer, so the first to
// accept wins and leave, double booking and compliance are checked when they accept.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import {
  approveSickCallCover, reportShiftAbsence, triggerSickLeaveReplacement, type AbsenceKind,
} from "@/lib/worker-allocation-engine";
import { SICK_CALL_QUERY_KEYS, sickCallLine, type OpenSickCall } from "@/hooks/use-sick-calls";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export interface AbsenceShift {
  id: string; shift_date: string; start_time: string | null; end_time: string | null;
  worker: string | null; client: string | null;
}

const hhmm = (t: string | null) => t?.slice(0, 5) ?? "";
const fmtDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** The office records that the shift's worker can't work it. The shift is released straight away. */
export function ReportAbsenceDialog({ shift, onClose, onReported }: {
  shift: AbsenceShift; onClose: () => void; onReported?: (sickCallId: string) => void;
}) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<AbsenceKind>("sick");
  const [reason, setReason] = useState("");
  const report = useMutation({
    mutationFn: () => reportShiftAbsence(shift.id, kind, reason),
    onSuccess: (r) => {
      for (const k of SICK_CALL_QUERY_KEYS) qc.invalidateQueries({ queryKey: [k] });
      toast.success("Recorded. The shift is vacant: approve who to offer it to.");
      onClose();
      onReported?.(r.sick_call_id);
    },
    onError: (e: Error) => toast.error(e.message === "already_checked_in"
      ? "The worker has already checked in to this shift."
      : e.message === "shift_ended" ? "This shift has already ended." : e.message),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{shift.worker ?? "The worker"} can't work this shift</DialogTitle>
          <DialogDescription>
            {shift.client ?? "Client"} · {fmtDate(shift.shift_date)} · {hhmm(shift.start_time)}–{hhmm(shift.end_time)}. The shift is
            released and left vacant, and you choose who to offer it to next.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="absence-kind">Why</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as AbsenceKind)}>
              <SelectTrigger id="absence-kind"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="sick">Called in sick</SelectItem>
                <SelectItem value="declined">Can't work it for another reason</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="absence-reason">Note (optional)</Label>
            <Textarea id="absence-reason" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. rang at 6:10am, gastro" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={report.isPending} onClick={() => report.mutate()}>
            {report.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Release the shift
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The manager approves who the released shift is offered to. */
export function SickCallCoverDialog({ sickCall, tenantId, onClose }: { sickCall: OpenSickCall; tenantId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [note, setNote] = useState("");
  const proposal = useQuery({
    queryKey: ["sick-call-cover", sickCall.id],
    queryFn: () => triggerSickLeaveReplacement(tenantId, sickCall.shift_id, sickCall.employee_id ?? ""),
  });
  const already = new Set(sickCall.offered_employee_ids ?? []);
  // Tick the proposed five once the ranking arrives (never ones already offered); the manager changes it from there.
  useEffect(() => {
    if (proposal.data && selected === null) setSelected(new Set(proposal.data.proposedIds.filter((id) => !already.has(id))));
  }, [proposal.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = selected ?? new Set<string>();
  const toggle = (id: string) => setSelected((prev) => {
    const n = new Set(prev ?? []);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  const approve = useMutation({
    mutationFn: () => approveSickCallCover(sickCall.id, Array.from(chosen), note),
    onSuccess: (d) => {
      for (const k of SICK_CALL_QUERY_KEYS) qc.invalidateQueries({ queryKey: [k] });
      toast.success(`Offer sent to ${d?.offered ?? 0} worker${d?.offered === 1 ? "" : "s"}. The first to accept gets the shift.`);
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const candidates = proposal.data?.candidates ?? [];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Approve cover</DialogTitle>
          <DialogDescription>
            {sickCallLine(sickCall)} Ranked within the same provider; the top five who are available are ticked. Leave,
            double booking and compliance are checked again when a worker accepts.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-72 space-y-1 overflow-y-auto pr-1" aria-label="Replacement workers">
          {proposal.isLoading ? <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : proposal.error ? <p role="alert" className="py-4 text-center text-sm text-destructive">Couldn't rank workers: {(proposal.error as Error).message}</p>
          : candidates.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">No free, cleared worker in this provider. Broadcast from the shift to offer it more widely.</p>
          : candidates.map((c) => (
            <label key={c.employeeId} className="flex cursor-pointer items-center gap-2 rounded-md p-2 hover:bg-accent">
              <Checkbox checked={chosen.has(c.employeeId)} onCheckedChange={() => toggle(c.employeeId)} aria-label={c.fullName} />
              <span className="flex-1 truncate text-sm">{c.fullName}</span>
              <span className="flex items-center gap-1">
                <Badge variant="outline" className="text-[10px]">score {c.matchScore}</Badge>
                {!c.isAvailable && <Badge variant="secondary" className="text-[10px]">outside availability</Badge>}
                {!c.hasRequiredSkills && <Badge variant="secondary" className="text-[10px]">skills gap</Badge>}
                {already.has(c.employeeId) && <Badge variant="secondary" className="text-[10px]">offered</Badge>}
              </span>
            </label>
          ))}
        </div>
        <div className="space-y-1">
          <Label htmlFor="cover-note" className="text-xs">Note to the workers (optional)</Label>
          <Input id="cover-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="e.g. urgent cover needed" />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button disabled={approve.isPending || chosen.size === 0} onClick={() => approve.mutate()}>
            {approve.isPending ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Send className="mr-1 h-4 w-4" />}
            {chosen.size === 0 ? "Approve and offer" : `Approve and offer to ${chosen.size}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
