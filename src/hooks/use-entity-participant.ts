// Scoped participant data for partner (PM/SC) members. Every read is a SECURITY DEFINER RPC that
// returns only participants engaged with the caller's entity — the RPCs are the data firewall.
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import type { FundingBucketInput } from "@/lib/sc-utilisation";

export type EntityParticipantRow = {
  participant_id: string; participant_name: string | null; service_kind: string;
  entity_id: string; entity_name: string | null; engaged_since: string | null;
};
export type EntityParticipantDetail = {
  participant_id: string; participant_name: string | null; service_kind: string; plan_type: string | null;
  plan_status: string | null; plan_start: string | null; plan_end: string | null; total_budget: number | null;
  upcoming_shifts: number;
};
export type EntityBudgetRow = {
  category_name: string; category_code: string; allocated: number; spent: number; committed: number; remaining: number;
};

export function useEntityParticipants(enabled = true) {
  return useQuery({
    queryKey: ["entity_participants"],
    enabled,
    queryFn: async () => {
      const { data, error } = await dbRpc<EntityParticipantRow[]>("get_entity_participants");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
}

export function useEntityParticipantDetail(id: string | null) {
  return useQuery({
    queryKey: ["entity_participant_detail", id],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await dbRpc<EntityParticipantDetail[]>("get_entity_participant_detail", { _participant_id: id });
      if (error) throw new Error(error.message);
      return data?.[0] ?? null;
    },
  });
}

export function useEntityParticipantBudget(id: string | null) {
  return useQuery({
    queryKey: ["entity_participant_budget", id],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await dbRpc<EntityBudgetRow[]>("get_entity_participant_budget", { _participant_id: id });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
}

export const toFundingBucket = (b: EntityBudgetRow): FundingBucketInput => ({
  category_name: b.category_name,
  category_code: b.category_code,
  allocated_amount: b.allocated,
  spent_amount: b.spent,
  committed_amount: b.committed,
});

/** Distinct participants for a picker, optionally limited to one service kind. */
export function pickerParticipants(rows: EntityParticipantRow[], kind?: "sc" | "pm") {
  const seen = new Map<string, string>();
  for (const r of rows) {
    if (kind && r.service_kind !== kind) continue;
    if (!seen.has(r.participant_id)) seen.set(r.participant_id, r.participant_name ?? "Participant");
  }
  return [...seen.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}
