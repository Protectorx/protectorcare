import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Tag, WorkspaceCard, type TagTone } from "@/components/workspace/primitives";
import {
  SOURCE_LABEL, fmtDay, listingLine, useDecideListing, useJobApprovals, type JobListing,
} from "@/hooks/use-job-board";
import { RaiseListingDialog } from "./RaiseListingDialog";

const STATUS: Record<JobListing["status"], { label: string; tone: TagTone }> = {
  pending_approval: { label: "Awaiting your approval", tone: "accent" },
  open: { label: "On the job board", tone: "outline" },
  filled: { label: "Filled", tone: "neutral" },
  rejected: { label: "Declined", tone: "neutral" },
  withdrawn: { label: "Withdrawn", tone: "neutral" },
};

/**
 * Support coordinator's job-board queue (Desktop design → "Job board approvals"). Nothing reaches the
 * job board without the coordinator's approval, and approval needs the participant's consent to a
 * different subcontractor confirmed. Rows come from get_job_board_approvals, which returns only
 * participants the caller coordinates.
 */
export function JobBoardApprovalsPanel({ participants }: { participants: Array<{ id: string; name: string }> }) {
  const approvals = useJobApprovals();
  const decide = useDecideListing();
  const [raiseOpen, setRaiseOpen] = useState(false);
  const [deciding, setDeciding] = useState<{ listing: JobListing; approve: boolean } | null>(null);
  const [consent, setConsent] = useState(false);
  const [notes, setNotes] = useState("");

  const rows = approvals.data ?? [];
  const pending = rows.filter((r) => r.status === "pending_approval");
  const decided = rows.filter((r) => r.status !== "pending_approval");

  const openDecision = (listing: JobListing, approve: boolean) => { setDeciding({ listing, approve }); setConsent(false); setNotes(""); };
  const confirm = () => {
    if (!deciding) return;
    decide.mutate(
      { listingId: deciding.listing.id, approve: deciding.approve, consentConfirmed: consent, notes: notes.trim() || null },
      { onSuccess: () => setDeciding(null) },
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-[74ch] text-[13px] text-muted-foreground">
          Nothing reaches the job board without your approval — client and family service requests, and services the current provider or subcontractor can’t deliver.
        </p>
        <Button className="min-h-[42px]" disabled={participants.length === 0} onClick={() => setRaiseOpen(true)}>+ New listing</Button>
      </div>

      {approvals.isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : approvals.error ? (
        <p className="py-8 text-center text-sm text-destructive">Couldn’t load job board approvals.</p>
      ) : (
        <>
          {pending.length === 0 ? (
            <p className="text-sm text-muted-foreground">No listings waiting for your approval.</p>
          ) : (
            <div className="flex flex-col gap-3">
              {pending.map((l) => (
                <WorkspaceCard
                  key={l.id}
                  kicker={`${SOURCE_LABEL[l.source] ?? l.source}${l.raised_by_name ? ` · ${l.raised_by_name}` : ""} · ${fmtDay(l.raised_at)}`}
                  title={`${l.participant_name} — ${l.service_summary}`}
                  meta={[listingLine(l), l.starts_on ? `from ${fmtDay(l.starts_on)}` : null, l.funding_note, l.details].filter(Boolean).join(" · ")}
                  tag="Awaiting your approval"
                  tone="accent"
                  actions={
                    <>
                      <Button className="min-h-[42px]" onClick={() => openDecision(l, true)}>Approve listing</Button>
                      <Button variant="outline" className="min-h-[42px]" onClick={() => openDecision(l, false)}>Decline</Button>
                    </>
                  }
                />
              ))}
            </div>
          )}

          {decided.length > 0 && (
            <div>
              <h2 className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Approved & decided</h2>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Participant</TableHead>
                    <TableHead>Service</TableHead>
                    <TableHead>Decided</TableHead>
                    <TableHead>Outcome</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {decided.map((l) => {
                    const st = STATUS[l.status];
                    return (
                      <TableRow key={l.id}>
                        <TableCell className="text-[13px] font-semibold">{l.participant_name}</TableCell>
                        <TableCell className="text-[13px]">{l.service_summary}</TableCell>
                        <TableCell className="text-[13px]">{fmtDay(l.decided_at)}</TableCell>
                        <TableCell>
                          <Tag tone={st.tone}>
                            {l.status === "filled" && l.filled_by ? `Filled — ${l.filled_by}`
                              : l.status === "open" ? `${st.label} · ${l.offers} offered`
                              : st.label}
                          </Tag>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </>
      )}

      <RaiseListingDialog
        open={raiseOpen}
        onOpenChange={setRaiseOpen}
        participants={participants}
        description="As the participant’s coordinator you approve it next; approving offers it to every eligible subcontractor."
      />

      <Dialog open={!!deciding} onOpenChange={(o) => { if (!o) setDeciding(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{deciding?.approve ? "Approve listing" : "Decline listing"}</DialogTitle>
            <DialogDescription>
              {deciding?.listing.participant_name} — {deciding?.listing.service_summary}
            </DialogDescription>
          </DialogHeader>
          {deciding?.approve ? (
            <div className="space-y-3">
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={consent} onCheckedChange={(v) => setConsent(v === true)} className="mt-0.5" />
                <span>The participant (or their nominee) consented to this service being offered to a different subcontractor.</span>
              </label>
              <p className="text-xs text-muted-foreground">
                Approving offers the listing to every eligible PRTCAS subcontractor. They see the service and suburb only; the first to accept takes the participant on.
              </p>
              <div className="space-y-1">
                <Label htmlFor="jb-notes">Note (optional)</Label>
                <Textarea id="jb-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              <Label htmlFor="jb-reason">Reason</Label>
              <Textarea id="jb-reason" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeciding(null)}>Cancel</Button>
            <Button
              disabled={decide.isPending || (deciding?.approve ? !consent : !notes.trim())}
              onClick={confirm}
            >
              {decide.isPending ? "Saving…" : deciding?.approve ? "Approve and offer" : "Decline listing"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
