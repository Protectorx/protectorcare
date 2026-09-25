import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { FREQUENCY_LABEL, useRaiseListing, type Frequency } from "@/hooks/use-job-board";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Participants the caller may raise for — ids are the PRTCAS participant (clients) ids. */
  participants: Array<{ id: string; name: string }>;
  description: string;
}

/** Raise a job-board listing. Raising never offers anything: the support coordinator approves first. */
export function RaiseListingDialog({ open, onOpenChange, participants, description }: Props) {
  const raise = useRaiseListing();
  const [participantId, setParticipantId] = useState("");
  const [summary, setSummary] = useState("");
  const [frequency, setFrequency] = useState<Frequency | "">("");
  const [hours, setHours] = useState("");
  const [startsOn, setStartsOn] = useState("");
  const [details, setDetails] = useState("");

  const reset = () => { setParticipantId(""); setSummary(""); setFrequency(""); setHours(""); setStartsOn(""); setDetails(""); };
  const hoursNum = hours ? Number(hours) : null;
  const valid = !!participantId && summary.trim().length >= 3 && (hoursNum == null || (hoursNum > 0 && hoursNum <= 24));

  const submit = () =>
    raise.mutate(
      {
        participantId,
        serviceSummary: summary.trim(),
        frequency: frequency || null,
        hoursPerVisit: hoursNum,
        startsOn: startsOn || null,
        details: details.trim() || null,
      },
      { onSuccess: () => { reset(); onOpenChange(false); } },
    );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New job board listing</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label>Participant</Label>
            <Select value={participantId} onValueChange={setParticipantId}>
              <SelectTrigger><SelectValue placeholder={participants.length ? "Choose a participant" : "No participants"} /></SelectTrigger>
              <SelectContent>{participants.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="jb-summary">Service needed</Label>
            <Input id="jb-summary" maxLength={200} placeholder="e.g. Garden maintenance" value={summary} onChange={(e) => setSummary(e.target.value)} />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label>Frequency</Label>
              <Select value={frequency} onValueChange={(v) => setFrequency(v as Frequency)}>
                <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(FREQUENCY_LABEL) as Frequency[]).map((f) => <SelectItem key={f} value={f}>{FREQUENCY_LABEL[f]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="jb-hours">Hours per visit</Label>
              <Input id="jb-hours" type="number" min={0.5} max={24} step={0.5} value={hours} onChange={(e) => setHours(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="jb-start">From</Label>
              <Input id="jb-start" type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="jb-details">Details for subcontractors</Label>
            <Textarea id="jb-details" rows={3} placeholder="What the visit involves. Don’t include the participant’s name or address — subcontractors see the suburb only until they accept." value={details} onChange={(e) => setDetails(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!valid || raise.isPending} onClick={submit}>{raise.isPending ? "Raising…" : "Raise listing"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
