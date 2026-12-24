import { orgToday } from "@/lib/org-date";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Loader2, Inbox, ChevronRight, CheckCircle2 } from "lucide-react";
import {
  summariseParticipantUtilisation,
  summariseCohort,
  formatRatio,
  BAND_LABELS,
  type FundingBucketInput,
  type UtilisationBand,
} from "@/lib/sc-utilisation";

/**
 * "What needs me today" for a plan manager / support coordinator.
 *
 * The portal previously showed a flat alphabetical participant list, which tells a coordinator
 * nothing about where to spend their time. This triages the same caseload by budget risk and plan
 * deadlines, so the participant about to run out of funding is at the top rather than buried under
 * whoever happens to be called "Aaron".
 *
 * Shares the `entity_caseload_utilisation` query key with CaseloadUtilisationPanel, so mounting both
 * costs one fetch.
 */

type CaseloadRow = {
  participant_id: string;
  participant_name: string | null;
  plan_start_date: string | null;
  plan_end_date: string | null;
  buckets: FundingBucketInput[] | null;
};

const BAND_STYLE: Record<UtilisationBand, string> = {
  under: "bg-info/15 text-info border-info/15",
  attention: "bg-warning/15 text-warning-emphasis border-warning/15",
  on_track: "bg-success/15 text-success border-success/15",
  over: "bg-destructive/15 text-destructive border-destructive/15",
  unknown: "bg-muted text-muted-foreground",
};

export default function EntityWorkQueue({
  limit = 6,
  onOpenParticipant,
  onViewAll,
}: {
  limit?: number;
  onOpenParticipant?: (id: string) => void;
  onViewAll?: () => void;
}) {
  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["entity_caseload_utilisation"],
    queryFn: async () => {
      const { data, error } = await dbRpc<CaseloadRow[]>("get_entity_caseload_utilisation");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const asOf = useMemo(() => orgToday(), []);

  const cohort = useMemo(
    () =>
      summariseCohort(
        rows.map((r) => ({
          participantId: r.participant_id,
          participantName: r.participant_name || "Participant",
          utilisation: summariseParticipantUtilisation(Array.isArray(r.buckets) ? r.buckets : [], {
            planStartDate: r.plan_start_date,
            planEndDate: r.plan_end_date,
            asOf,
          }),
        })),
      ),
    [rows, asOf],
  );

  // Nothing engaged yet — the participants card already explains that; stay quiet here.
  if (!isLoading && rows.length === 0) return null;

  const queue = cohort.needsAttention.slice(0, limit);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2">
          <Inbox className="h-4 w-4" /> Needs attention
          {cohort.needsAttention.length > 0 && (
            <Badge variant="secondary">{cohort.needsAttention.length}</Badge>
          )}
        </CardTitle>
        <CardDescription>
          Your caseload ranked by budget risk and plan deadlines.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {isLoading ? (
          <div className="py-8 flex justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : error ? (
          <p className="px-4 py-6 text-sm text-destructive">
            Couldn't load the work queue: {(error as Error).message}
          </p>
        ) : queue.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <CheckCircle2 className="h-5 w-5 text-success mx-auto mb-1.5" />
            <p className="text-sm text-muted-foreground">
              Nothing needs attention — every plan is tracking within range.
            </p>
          </div>
        ) : (
          <div className="divide-y">
            {queue.map((r) => (
              <button
                key={r.participantId}
                type="button"
                className="w-full flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-muted/50 text-left transition-colors"
                onClick={() => onOpenParticipant?.(r.participantId)}
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{r.participantName}</p>
                  <p className="text-[11px] text-warning-emphasis truncate">{r.utilisation.flags[0]}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge variant="outline" className={`text-[10px] ${BAND_STYLE[r.utilisation.band]}`}>
                    {formatRatio(r.utilisation.ratio)} · {BAND_LABELS[r.utilisation.band]}
                  </Badge>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </div>
              </button>
            ))}
          </div>
        )}
        {onViewAll && cohort.needsAttention.length > queue.length && (
          <div className="px-4 py-2 border-t">
            <Button variant="ghost" size="sm" className="text-xs" onClick={onViewAll}>
              View all {cohort.needsAttention.length} in Budgets
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
