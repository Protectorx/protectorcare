import { useMemo } from "react";
import { Link } from "react-router-dom";
import { CalendarClock } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ClaimDeadlineBadge } from "@/components/finance/ClaimDeadlineBadge";
import { AGEING_ROW_LIMIT, useClaimAgeing } from "@/hooks/use-claim-ageing";
import { visitDateText } from "@/lib/billing-week";
import { summariseAgeing, type ClaimDeadlineLevel } from "@/lib/claim-deadline";
import { NOT_COMPUTABLE, NOT_COMPUTABLE_TITLE } from "@/lib/metric-format";

const LINES: Array<{ level: ClaimDeadlineLevel; text: string }> = [
  { level: "final", text: "5 days or fewer left" },
  { level: "past_90_days", text: "over 90 days old" },
  { level: "urgent", text: "15 days or fewer left" },
  { level: "due_soon", text: "30 days or fewer left" },
  { level: "expired", text: "past the deadline" },
];

/** Dashboard: how many delivered NDIS supports are close to the 90-day claiming deadline. */
export function ClaimDeadlinesCard() {
  const ageing = useClaimAgeing();
  const summary = useMemo(() => summariseAgeing(ageing.data ?? []), [ageing.data]);
  const next = summary.nextDeadline;
  const atLeast = (ageing.data?.length ?? 0) >= AGEING_ROW_LIMIT ? "at least " : "";

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-warning-emphasis" /> NDIS claim deadlines
        </CardTitle>
        <CardDescription className="text-xs">
          {ageing.isLoading
            ? "Loading…"
            : ageing.isError
              ? "Claim deadlines could not be loaded"
              : summary.needsAction === 0
                ? "Nothing is within 30 days of the 90-day claiming deadline"
                : `${atLeast}${summary.needsAction} delivered support${summary.needsAction === 1 ? " needs" : "s need"} claiming soon`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {ageing.isLoading || ageing.isError ? (
          // Not "nothing due": we do not know yet, or the query failed.
          <p className="text-xs text-muted-foreground py-4 text-center" title={NOT_COMPUTABLE_TITLE}>
            {ageing.isError ? "Not computable: claim deadlines failed to load." : NOT_COMPUTABLE}
          </p>
        ) : (
          <div className="space-y-2">
            <ul className="space-y-1">
              {LINES.filter((l) => summary.counts[l.level] > 0).map((l) => (
                <li key={l.level} className="flex items-center justify-between text-xs">
                  <span>{l.text}</span>
                  <span className="font-semibold tabular-nums">{summary.counts[l.level]}</span>
                </li>
              ))}
            </ul>
            {next && (
              <p className="text-xs text-muted-foreground">
                Next: {next.client_name ?? "Participant"}, delivered {visitDateText(next.delivered_on)}{" "}
                <ClaimDeadlineBadge d={{ level: next.level, daysLeft: next.days_left, deadline: next.deadline, warnDeadline: next.warn_deadline }} />
              </p>
            )}
            <Link to="/admin/billing-ops#claim-deadlines" className="inline-block text-xs font-medium text-primary hover:underline">
              Open claim deadlines
            </Link>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
