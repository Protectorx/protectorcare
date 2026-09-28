import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { MODULE_REGISTRY, resolveDependencies } from "@/lib/modules";
import { PLATFORM_MODULES, isPremiumModule, canAccessPremium, type PlanTier } from "@/lib/module-tiers";

function isDevBypass(): boolean {
  if (typeof window === "undefined") return false;
  if (import.meta.env.PROD) return false;
  const params = new URLSearchParams(window.location.search);
  return params.get("dev_bypass") === "true";
}

export function useTenantModules() {
  const { tenant } = useAuth();
  const devBypass = isDevBypass();

  const { data: enabledModuleIds = [], isLoading, error, refetch } = useQuery({
    queryKey: ["tenant_modules", tenant?.id],
    meta: { what: "your organisation's modules" },
    queryFn: async () => {
      if (!tenant?.id) return [];
      const { data, error } = await supabase
        .from("tenant_modules")
        .select("module_id")
        .eq("tenant_id", tenant.id)
        .eq("is_enabled", true);
      // Throw: a failed read is not "no modules enabled". Route guards show a retryable error instead
      // of "module not switched on", and the app-wide toast says the page may be incomplete.
      if (error) throw error;
      return (data ?? []).map((m) => m.module_id);
    },
    enabled: !!tenant?.id && !devBypass,
    staleTime: 60_000,
  });

  // Fetch tenant plan info
  const tenantPlan = ((tenant as any)?.plan as PlanTier) || "free";
  const maxModules = (tenant as any)?.max_modules ?? 4;

  const isModuleEnabled = (moduleId: string): boolean => {
    if (devBypass) {
      const mod = MODULE_REGISTRY.find((m) => m.id === moduleId);
      return mod?.status === "installed" || false;
    }

    // Platform modules are always available
    if (PLATFORM_MODULES.includes(moduleId)) return true;

    // Premium modules require professional+ plan even if enabled in DB
    if (isPremiumModule(moduleId) && !canAccessPremium(tenantPlan)) return false;

    // A module is only usable when it AND all its transitive dependencies are
    // enabled (e.g. childcare-billing needs childcare, agents needs ai). Previously
    // deps were only enforced at App Store install, so a module could be enabled
    // in isolation and half-work.
    const required = resolveDependencies(moduleId); // includes moduleId itself
    return required.every((id) => PLATFORM_MODULES.includes(id) || enabledModuleIds.includes(id));
  };

  // Count non-platform modules
  const activeBusinessModules = enabledModuleIds.filter(
    (id) => !PLATFORM_MODULES.includes(id)
  ).length;

  const canInstallMore = maxModules === -1 || activeBusinessModules < maxModules;

  const effectiveModuleIds = devBypass
    ? MODULE_REGISTRY.filter((m) => m.status === "installed").map((m) => m.id)
    : enabledModuleIds;

  return {
    enabledModuleIds: effectiveModuleIds,
    isModuleEnabled,
    isLoading: devBypass ? false : isLoading,
    error: devBypass ? null : error,
    refetch,
    tenantPlan,
    maxModules,
    activeBusinessModules,
    canInstallMore,
  };
}
