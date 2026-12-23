import { Badge } from "@/components/ui/badge";
import { LEVEL_BADGE, LEVEL_LABEL, daysLeftText, type ClaimDeadline, type ClaimDeadlineLevel } from "@/lib/claim-deadline";

/** How long is left to claim a support: the level as a badge, and the days left beside it. */
export function ClaimDeadlineBadge({ d }: { d: Pick<ClaimDeadline, "daysLeft" | "deadline"> & { level: ClaimDeadlineLevel } }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap" title={`Last day the claim can be saved: ${d.deadline}`}>
      <Badge variant={LEVEL_BADGE[d.level]}>{LEVEL_LABEL[d.level]}</Badge>
      <span className="text-xs tabular-nums text-muted-foreground">{daysLeftText(d)}</span>
    </span>
  );
}
