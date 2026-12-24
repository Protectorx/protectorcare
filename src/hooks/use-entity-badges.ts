// Sidebar badges for the Support Coordinator workspace (Desktop design: RFS inbox, Job board approvals,
// Plan & budgets). Shares query keys with the sections, so the badge and the page read one fetch.
import { orgToday } from "@/lib/org-date";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { useJobApprovals } from "@/hooks/use-job-board";
import { useScPortalRequests, useScRequests, useShiftReviews } from "@/hooks/use-sc-workspace";
import { approvalCounts, badge } from "@/lib/sc-approvals";
import { burnRows } from "@/lib/sc-burn-rate";
import type { FundingBucketInput } from "@/lib/sc-utilisation";
import type { EntitySectionId } from "@/lib/entity-sections";

type CaseloadRow = { participant_id: string; service_kind: string; plan_start_date: string | null; plan_end_date: string | null; buckets: FundingBucketInput[] | null };

/** Participants with at least one category burning ahead of plan pace. */
export function participantsWithAlerts(rows: CaseloadRow[], asOf: string): number {
  const ids = new Set<string>();
  for (const r of rows) {
    const hot = burnRows(Array.isArray(r.buckets) ? r.buckets : [], { planStartDate: r.plan_start_date, planEndDate: r.plan_end_date, asOf })
      .some((b) => b.alert);
    if (hot) ids.add(r.participant_id);
  }
  return ids.size;
}

export function useEntitySectionBadges(hasSC: boolean): Partial<Record<EntitySectionId, string>> {
  const rfs = useScRequests(hasSC);
  const jobs = useJobApprovals(hasSC);
  const portal = useScPortalRequests(hasSC);
  const shifts = useShiftReviews(hasSC);
  const caseload = useQuery({
    queryKey: ["entity_caseload_utilisation"],
    enabled: hasSC,
    queryFn: async () => {
      const { data, error } = await dbRpc<CaseloadRow[]>("get_entity_caseload_utilisation");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  return useMemo(() => {
    if (!hasSC) return {};
    const c = approvalCounts({ rfs: rfs.data ?? [], portal: portal.data ?? [], jobs: jobs.data ?? [], shifts: shifts.data ?? [] });
    return {
      rfs: badge(c.newRequests),
      "job-board": badge(c.jobs),
      approvals: badge(c.requests + c.shifts),
      budgets: badge(participantsWithAlerts(caseload.data ?? [], orgToday())),
    };
  }, [hasSC, rfs.data, portal.data, jobs.data, shifts.data, caseload.data]);
}
