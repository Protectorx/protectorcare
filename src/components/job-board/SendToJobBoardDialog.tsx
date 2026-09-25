// Turn a client/family portal request into a job-board listing. It still needs the participant's
// support coordinator to approve it (with consent) before any subcontractor sees it.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FREQUENCY_LABEL, listingDraftFromRequest, useConvertRequestToListing, type Frequency } from "@/hooks/use-job-board";

export interface ConvertibleRequest {
  id: string; request_type: string; payload: Record<string, unknown> | null; message: string | null; clientName: string;
}

export function SendToJobBoardDialog({ request, onClose }: { request: ConvertibleRequest; onClose: () => void }) {
  const draft = listingDraftFromRequest(request);
  const convert = useConvertRequestToListing();
  const [summary, setSummary] = useState(draft.serviceSummary);
  const [frequency, setFrequency] = useState<Frequency | "">(draft.frequency ?? "");
  const [hours, setHours] = useState(draft.hoursPerVisit != null ? String(draft.hoursPerVisit) : "");
  const [startsOn, setStartsOn] = useState("");
  const [details, setDetails] = useState(request.message ?? "");
  const h = hours ? Number(hours) : null;
  const hoursBad = h != null && (!Number.isFinite(h) || h <= 0 || h > 24);
  const summaryBad = summary.trim().length < 3 || summary.trim().length > 200;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send to the job board — {request.clientName}</DialogTitle>
          <DialogDescription>The support coordinator approves it, with the client’s consent, before any subcontractor sees it. Subcontractors see the service and suburb only until they accept.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5"><Label htmlFor="jb-summary">Service</Label><Input id="jb-summary" value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={200} /></div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label>Frequency</Label>
              <Select value={frequency} onValueChange={(v) => setFrequency(v as Frequency)}>
                <SelectTrigger aria-label="Frequency"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{(Object.keys(FREQUENCY_LABEL) as Frequency[]).map((f) => <SelectItem key={f} value={f}>{FREQUENCY_LABEL[f]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5"><Label htmlFor="jb-hours">Hours per visit</Label><Input id="jb-hours" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} /></div>
            <div className="grid gap-1.5"><Label htmlFor="jb-start">Start</Label><Input id="jb-start" type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></div>
          </div>
          {hoursBad && <p className="text-xs text-destructive">Hours per visit must be between 0 and 24.</p>}
          <div className="grid gap-1.5"><Label htmlFor="jb-details">Details for the coordinator</Label><Textarea id="jb-details" value={details} onChange={(e) => setDetails(e.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={summaryBad || hoursBad || convert.isPending}
            onClick={() => convert.mutate(
              { requestId: request.id, serviceSummary: summary.trim(), frequency: frequency || null, hoursPerVisit: h, startsOn: startsOn || null, details: details.trim() || null },
              { onSuccess: onClose },
            )}
          >Send for approval</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
