// Sidebar counts for the subcontractor workspace (Desktop design → Subcontractor sidebar badges).
// Reuses the section queries (shared cache keys), so opening a section never refetches twice.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import type { Onboarding } from "@/components/entities/OnboardingForm";
import { useMyJobOffers } from "@/hooks/use-job-board";
import {
  docHealth, subNavBadges, useMirrorClients, useSubInvoices, useSubShifts, useSubThreads, useSubWorkers,
} from "@/hooks/use-subcontractor-workspace";

export function useSubNavBadges(enabled: boolean): Record<string, number> {
  const clients = useMirrorClients(enabled);
  const ids = useMemo(() => (clients.data ?? []).map((c) => c.id), [clients.data]);
  const shifts = useSubShifts(ids, enabled);
  const offers = useMyJobOffers(enabled);
  const invoices = useSubInvoices(enabled);
  const workers = useSubWorkers(enabled);
  const threads = useSubThreads(enabled);
  const onboarding = useQuery({
    queryKey: ["my_onboarding"],
    enabled,
    queryFn: async () => {
      const { data, error } = await dbRpc<Onboarding | null>("get_my_onboarding");
      if (error) throw new Error(error.message);
      return data ?? null;
    },
  });

  return useMemo(() => {
    if (!enabled) return {};
    const ob = onboarding.data;
    const docs = (ob?.requirements ?? []).filter((r) => r.is_required)
      .map((r) => docHealth(ob!.documents.find((d) => d.doc_type === r.doc_type)));
    return subNavBadges({
      shifts: shifts.data, offers: offers.data, docs, invoices: invoices.data, workers: workers.data, threads: threads.data,
    });
  }, [enabled, onboarding.data, shifts.data, offers.data, invoices.data, workers.data, threads.data]);
}
