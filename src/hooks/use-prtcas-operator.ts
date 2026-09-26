import { useAuth } from "@/contexts/AuthContext";

/**
 * PRTCAS platform admin: a platform_admin, or a company_admin of the PRTCAS umbrella tenant.
 * Mirrors public.is_prtcas_operator() — the database is the boundary; this only decides what to
 * render and which routes to open.
 */
export function usePrtcasOperator(): boolean {
  const { hasRole, tenant } = useAuth();
  return hasRole("platform_admin") || (hasRole("company_admin") && !!tenant?.is_platform);
}
