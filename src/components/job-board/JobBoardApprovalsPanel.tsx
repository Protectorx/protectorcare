import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Tag, type TagTone } from "@/components/workspace/primitives";
import {
  SOURCE_LABEL, fmtDay, listingLine, useDecideListing, useJobApprovals, type JobListing,
} from "@/hooks/use-job-board";
import { RaiseListingDialog } from "./RaiseListingDialog";

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short" });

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

  const statusOf = (l: JobListing): { label: string; tone: TagTone } => {
    if (l.status === "pending_approval") return STATUS.pending_approval;
    if (l.status === "open") return { label: `Approved ${l.decided_at ? fmtDate(l.decided_at) : ""} — live on job board${l.offers ? ` · ${l.offers} offered` : ""}`.replace("  ", " "), tone: "neutral" };
    if (l.status === "filled") return { label: l.filled_by ? `Filled — ${l.filled_by}` : STATUS.filled.label, tone: "neutral" };
    return STATUS[l.status];
  };
  const sourceOf = (l: JobListing) =>
    `${SOURCE_LABEL[l.source] ?? l.source}${l.raised_by_name && l.source !== "coordinator" ? ` (${l.raised_by_name})` : ""}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-[74ch] text-[13px] text-muted-foreground">
          Approving needs the participant’s consent to a different provider. Eligible subcontractors see the service and suburb only; the first to accept takes the participant on.
        </p>
        <Button variant="outline" className="min-h-[42px]" disabled={participants.length === 0} onClick={() => setRaiseOpen(true)}>+ New listing</Button>
      </div>

      {approvals.isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : approvals.error ? (
        <p className="py-8 text-center text-sm text-destructive">Couldn’t load job board approvals.</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No listings waiting for your approval.</p>
      ) : (
        <Table className="mb-5">
          <TableHeader>
            <TableRow>
              <TableHead>Request</TableHead>
              <TableHead>Client</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Status</TableHead>
              <TableHead><span className="sr-only">Action</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {[...pending, ...decided].map((l) => {
              const st = statusOf(l);
              const line = [listingLine(l), l.starts_on ? `from ${fmtDay(l.starts_on)}` : null].filter(Boolean).join(" · ");
              return (
                <TableRow key={l.id}>
                  <TableCell className="text-[13px]">
                    {l.service_summary}
                    {line && <span className="block text-[11px] text-muted-foreground">{line}</span>}
                  </TableCell>
                  <TableCell className="text-[13px]">{l.participant_name}</TableCell>
                  <TableCell className="text-[13px]">{sourceOf(l)}</TableCell>
                  <TableCell><Tag tone={st.tone}>{st.label}</Tag></TableCell>
                  <TableCell className="text-right">
                    {l.status === "pending_approval" && (
                      <span className="inline-flex gap-1.5">
                        <Button variant="outline" className="h-[34px] px-2.5 text-xs" onClick={() => openDecision(l, true)}>Approve &amp; list</Button>
                        <Button variant="ghost" className="h-[34px] px-2 text-xs" onClick={() => openDecision(l, false)}>Decline</Button>
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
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
              {decide.isPending ? "Saving…" : deciding?.approve ? "Approve & list" : "Decline listing"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
