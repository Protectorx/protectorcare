import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { WorkspaceCard, type TagTone } from "@/components/workspace/primitives";
import { RaiseListingDialog } from "@/components/job-board/RaiseListingDialog";
import { fmtDay, listingLine, useMyJobOffers, useRespondOffer, type JobOffer } from "@/hooks/use-job-board";
import { isBookable, useMirrorClients } from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";

function offerTag(o: JobOffer): { label: string; tone: TagTone } {
  switch (o.offer_status) {
    case "accepted": return { label: "Accepted — client added", tone: "neutral" };
    case "declined": return { label: "Declined", tone: "neutral" };
    case "withdrawn": return { label: "Taken by another subcontractor", tone: "neutral" };
    case "expired": return { label: "Expired", tone: "neutral" };
    default:
      return {
        label: o.respond_by ? `Offer · respond by ${fmtDay(o.respond_by)}` : `Offer · ${o.others_notified} others notified`,
        tone: "accent",
      };
  }
}

export default function SubJobs() {
  const offers = useMyJobOffers();
  const respond = useRespondOffer();
  const clients = useMirrorClients();
  const [raiseOpen, setRaiseOpen] = useState(false);
  // A subcontractor can only list services it can't deliver for its OWN clients.
  const raiseFor = useMemo(
    () => (clients.data ?? []).filter(isBookable).map((c) => ({ id: c.source_participant_id, name: c.name })),
    [clients.data],
  );
  const rows = offers.data ?? [];

  return (
    <SubcontractorShell
      title="Job board"
      description="Service requests from clients who consented to a different subcontractor — every listing is approved by the client’s support coordinator before it appears here, then offered to all eligible subcontractors. The first to accept takes it on."
      actions={<Button variant="outline" className="min-h-[42px]" disabled={raiseFor.length === 0} onClick={() => setRaiseOpen(true)}>List a service you can’t deliver</Button>}
    >
      <SectionState
        loading={offers.isLoading}
        error={offers.error}
        empty={rows.length === 0 ? "No offers right now. Approved listings in your area appear here." : null}
      >
        <div className="flex flex-col gap-3">
          {rows.map((o) => {
            const tag = offerTag(o);
            const open = o.offer_status === "offered";
            return (
              <WorkspaceCard
                key={o.offer_id}
                kicker={[o.service_summary, listingLine(o)].filter(Boolean).join(" · ")}
                title={o.participant_name ? `${o.participant_name} — ${o.service_summary}` : "Client requested support — identity shared on acceptance"}
                meta={[
                  o.approved_by_name ? `Approved by ${o.approved_by_name} (support coordinator) ${fmtDay(o.approved_at)}` : null,
                  o.starts_on ? `from ${fmtDay(o.starts_on)}` : null,
                  o.funding_note,
                  o.details,
                  open && o.others_notified > 0 ? `${o.others_notified} other subcontractor${o.others_notified === 1 ? "" : "s"} notified` : null,
                ].filter(Boolean).join(" · ")}
                tag={tag.label}
                tone={tag.tone}
                actions={open ? (
                  <>
                    <Button className="min-h-[42px]" disabled={respond.isPending} onClick={() => respond.mutate({ offerId: o.offer_id, accept: true })}>Accept offer</Button>
                    <Button variant="outline" className="min-h-[42px]" disabled={respond.isPending} onClick={() => respond.mutate({ offerId: o.offer_id, accept: false })}>Decline</Button>
                  </>
                ) : undefined}
              />
            );
          })}
        </div>
      </SectionState>

      <RaiseListingDialog
        open={raiseOpen}
        onOpenChange={setRaiseOpen}
        participants={raiseFor}
        description="For a service one of your clients needs that you can’t deliver. Their support coordinator approves it (with the client’s consent) before other subcontractors are offered it; you won’t be offered it back."
      />
    </SubcontractorShell>
  );
}
