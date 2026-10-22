import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";

/**
 * Whether the current user may see/purchase the compliance ("legal") document store.
 * Access is locked to the admin of a registered NDIS/aged-care provider tenant
 * (PRTCAS platform admin, or a company_admin of a verified-registered tenant) — never
 * umbrella providers, subcontractors, plan managers, support coordinators, non-admins,
 * or the public. Server-side is enforced by RLS + the stripe-checkout gate; this hook
 * mirrors the same is_registered_provider_admin() check for UI gating.
 */
export function useComplianceDocsAccess() {
  const { user } = useAuth();
  const q = useQuery({
    queryKey: ["compliance_docs_access", user?.id],
    queryFn: async () => {
      const { data, error } = await dbRpc<boolean>("is_registered_provider_admin", {});
      if (error) throw new Error(error.message);
      return !!data;
    },
    enabled: !!user,
    staleTime: 5 * 60_000,
  });
  // isError/error/refetch let the store page show a failed check as an error with a retry — never as
  // "not available on your account" (an error is not an answer).
  return { eligible: !!q.data, isLoading: q.isLoading, isFetched: q.isFetched, isError: q.isError, error: q.error, refetch: q.refetch };
}
