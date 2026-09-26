import { Button } from "@/components/ui/button";
import { WorkspaceCard, type TagTone } from "@/components/workspace/primitives";
import { fmtDay, listingLine, useMyJobOffers, useRespondOffer, type JobOffer } from "@/hooks/use-job-board";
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
  const rows = offers.data ?? [];

  return (
    <SubcontractorShell
      title="Job board"
      description="Service requests from clients who consented to a different subcontractor — every listing is approved by the client’s support coordinator before it appears here, then offered to every eligible subcontractor — the first to accept takes it on."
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
    </SubcontractorShell>
  );
}
