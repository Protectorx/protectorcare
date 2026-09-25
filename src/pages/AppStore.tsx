import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { MODULE_REGISTRY, CATEGORY_LABELS, APP_BUNDLES, resolveDependencies, type ERPModule, type ModuleCategory, type AppBundle } from "@/lib/modules";
import { getModuleDetails } from "@/lib/module-details";
import { PLATFORM_MODULES, getDefaultModulesForPlan, type PlanTier } from "@/lib/module-tiers";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Search, Download, Trash2, Crown, Loader2, Package, Info, Check, ShieldCheck, Zap, Lock, Boxes, GitBranch } from "lucide-react";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { ModuleHeader } from "@/components/ModuleHeader";

const ALL_CATEGORIES = Object.keys(CATEGORY_LABELS) as ModuleCategory[];

export default function AppStore() {
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<ModuleCategory | "all">("all");
  const [selectedModule, setSelectedModule] = useState<ERPModule | null>(null);
  const [selectedBundle, setSelectedBundle] = useState<AppBundle | null>(null);
  const { tenant, hasRole } = useAuth();
  const { canInstallMore, activeBusinessModules, maxModules, tenantPlan } = useTenantModules();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin");

  const { data: enabledModules = [] } = useQuery({
    queryKey: ["tenant_modules", tenant?.id],
    queryFn: async () => {
      if (!tenant?.id) return [];
      const { data, error } = await supabase
        .from("tenant_modules")
        .select("module_id, is_enabled")
        .eq("tenant_id", tenant.id) // defense-in-depth; RLS also scopes this
        .eq("is_enabled", true);
      if (error) throw error;
      return (data ?? []).map((m) => m.module_id);
    },
    enabled: !!tenant?.id,
  });

  const installMutation = useMutation({
    mutationFn: async (moduleIds: string[]) => {
      if (!tenant) throw new Error("No tenant");
      // Dedupe: resolveDependencies() includes the module itself, so a module +
      // its own id can appear twice — a duplicate (tenant_id, module_id) makes
      // the upsert fail with "ON CONFLICT DO UPDATE cannot affect row a second time".
      const rows = [...new Set(moduleIds)].map((id) => ({
        tenant_id: tenant.id,
        module_id: id,
        is_enabled: true,
      }));
      // onConflict on the UNIQUE(tenant_id, module_id) index: without it the
      // upsert defaults to the PK (id), so re-installing a previously
      // uninstalled module (row still present with is_enabled=false) threw a
      // 23505 unique violation instead of re-enabling it.
      await migrateMutation("tenant_modules", "upsert", rows, { onConflict: "tenant_id,module_id" });
    },
    onSuccess: (_, moduleIds) => {
      queryClient.invalidateQueries({ queryKey: ["tenant_modules"] });
      toast.success(moduleIds.length > 1
        ? `${moduleIds.length} modules installed successfully`
        : "Module installed — it's now available in the sidebar"
      );
    },
    onError: (e: Error) => toast.error(e.message || "Failed to install module"),
  });

  const uninstallMutation = useMutation({
    mutationFn: async (moduleId: string) => {
      if (!tenant) throw new Error("No tenant");
      // Check if other installed modules depend on this one
      const dependents = MODULE_REGISTRY.filter(
        (m) => m.dependencies?.includes(moduleId) && enabledModules.includes(m.id)
      );
      if (dependents.length > 0) {
        throw new Error(`Cannot uninstall: ${dependents.map((d) => d.name).join(", ")} depend on this module`);
      }
      const { error } = await supabase
        .from("tenant_modules")
        .update({ is_enabled: false })
        .eq("tenant_id", tenant.id)
        .eq("module_id", moduleId);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tenant_modules"] });
      toast.success("Module uninstalled — removed from sidebar");
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const isInstalled = (moduleId: string) => enabledModules.includes(moduleId);

  const handleInstall = (moduleId: string) => {
    const deps = resolveDependencies(moduleId);
    const missingDeps = deps.filter((d) => !isInstalled(d));
    const allToInstall = [...missingDeps, moduleId];
    if (missingDeps.length > 0) {
      const depNames = missingDeps.map((d) => MODULE_REGISTRY.find((m) => m.id === d)?.name || d).join(", ");
      toast.info(`Auto-installing dependencies: ${depNames}`);
    }
    installMutation.mutate(allToInstall);
  };

  const handleInstallBundle = (bundle: AppBundle) => {
    const toInstall = bundle.moduleIds.filter((id) => !isInstalled(id));
    // Also resolve all dependencies for bundle modules
    const allIds = new Set<string>();
    for (const id of toInstall) {
      const deps = resolveDependencies(id);
      deps.forEach((d) => allIds.add(d));
      allIds.add(id);
    }
    const finalList = Array.from(allIds).filter((id) => !isInstalled(id));
    if (finalList.length === 0) {
      toast.info("All modules in this bundle are already installed");
      return;
    }
    installMutation.mutate(finalList);
    setSelectedBundle(null);
  };

  const filtered = MODULE_REGISTRY.filter((m) => {
    const matchesSearch =
      m.name.toLowerCase().includes(search.toLowerCase()) ||
      m.description.toLowerCase().includes(search.toLowerCase());
    const matchesCategory = categoryFilter === "all" || m.category === categoryFilter;
    return matchesSearch && matchesCategory;
  });

  const renderActionButton = (mod: ERPModule, size: "sm" | "default" = "sm") => {
    const installed = isInstalled(mod.id);
    const isCore = mod.isCore;
    const isComingSoon = mod.status === "coming_soon";
    const isPlatform = PLATFORM_MODULES.includes(mod.id);
    const h = size === "sm" ? "h-7 text-xs" : "h-9 text-sm";

    if (isCore) return <Badge variant="secondary" className="text-[10px]">Core</Badge>;
    if (isComingSoon) return <Badge variant="secondary" className="text-[10px]">Coming Soon</Badge>;
    if (installed) {
      return (
        <Button
          size={size}
          variant="outline"
          className={`${h} text-destructive hover:text-destructive`}
          disabled={!isAdmin || isPlatform || uninstallMutation.isPending}
          onClick={() => uninstallMutation.mutate(mod.id)}
        >
          {uninstallMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <><Trash2 className="h-3 w-3 mr-1" /> Uninstall</>}
        </Button>
      );
    }
    // Gate on what the plan actually includes (the same list the DB enforces in
    // module_entitled_for_tenant). `isPaid` only meant "Enterprise add-on", so every module Starter,
    // Growth or Business includes but hadn't installed showed "Upgrade to Pro" — and modules the plan
    // excludes showed Install, then failed on the RLS check.
    if (!isPlatform && !getDefaultModulesForPlan(tenantPlan as PlanTier).includes(mod.id)) {
      return (
        <Button size={size} variant="outline" className={`${h}`} onClick={() => navigate("/apps")} title="Not included in your plan — see which plans include it">
          <Crown className="h-3 w-3 mr-1" /> Upgrade plan
        </Button>
      );
    }
    if (!canInstallMore && !isPlatform) {
      return (
        <Button size={size} variant="outline" className={`${h}`} onClick={() => navigate("/settings/subscription")} title={`All ${maxModules} module slots used on the ${tenantPlan} plan — upgrade for more`}>
          <Lock className="h-3 w-3 mr-1" /> Upgrade Plan
        </Button>
      );
    }
    return (
      <Button
        size={size}
        className={h}
        disabled={!isAdmin || installMutation.isPending}
        onClick={() => handleInstall(mod.id)}
      >
        {installMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <><Download className="h-3 w-3 mr-1" /> Install</>}
      </Button>
    );
  };

  const renderModuleCard = (mod: ERPModule) => {
    const deps = mod.dependencies || [];
    return (
      <Card key={mod.id} className="relative overflow-hidden group hover:shadow-md transition-shadow">
        <div className="absolute top-3 right-3 flex gap-1.5">
          {mod.isCore && <Badge variant="outline" className="text-[10px] border-primary/30 text-primary">Core</Badge>}
          {mod.isPaid && !mod.isCore && (
            <Badge variant="secondary" className="bg-warning/10 text-warning-emphasis border-warning/30 text-[10px]">
              <Crown className="h-3 w-3 mr-0.5" /> Premium
            </Badge>
          )}
        </div>
        <CardHeader className="pb-3">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0 group-hover:bg-primary/20 transition-colors">
              <mod.icon className="h-5 w-5 text-primary" />
            </div>
            <div className="min-w-0 pr-16">
              <CardTitle className="text-base truncate">{mod.name}</CardTitle>
              <CardDescription className="text-xs mt-0.5 line-clamp-2">{mod.description}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          {deps.length > 0 && (
            <div className="flex items-center gap-1 mb-2 text-[10px] text-muted-foreground">
              <GitBranch className="h-3 w-3" />
              Requires: {deps.map((d) => MODULE_REGISTRY.find((m) => m.id === d)?.name || d).join(", ")}
            </div>
          )}
          <div className="flex items-center justify-between">
            <Button
              variant="ghost"
              size="sm"
              className="h-6 text-[10px] px-2 text-primary hover:text-primary"
              onClick={() => setSelectedModule(mod)}
            >
              <Info className="h-3 w-3 mr-1" /> Learn More
            </Button>
            {renderActionButton(mod)}
          </div>
        </CardContent>
      </Card>
    );
  };

  const installedCount = enabledModules.length;
  const availableCount = MODULE_REGISTRY.filter((m) => m.status !== "coming_soon" && !isInstalled(m.id) && !m.isCore).length;
  const comingSoonCount = MODULE_REGISTRY.filter((m) => m.status === "coming_soon").length;
  const details = selectedModule ? getModuleDetails(selectedModule) : null;

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="app-store"
        title="App Store"
        description={`${MODULE_REGISTRY.length} apps available — browse, install, and configure business modules`}
        actions={
          <div className="relative w-72">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search modules..."
              className="pl-9 h-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        }
      />

      <div className="flex items-center gap-4 text-sm text-muted-foreground flex-wrap">
        <div className="flex items-center gap-1.5">
          <Package className="h-4 w-4" />
          <span>{installedCount} installed</span>
        </div>
        <span>•</span>
        <span>{availableCount} available</span>
        <span>•</span>
        <span>{comingSoonCount} coming soon</span>
        {maxModules > 0 && (
          <>
            <span>•</span>
            <Badge variant={canInstallMore ? "outline" : "destructive"} className="text-[10px]">
              {activeBusinessModules}/{maxModules} module slots used ({tenantPlan})
            </Badge>
          </>
        )}
        {maxModules === -1 && (
          <>
            <span>•</span>
            <Badge variant="outline" className="text-[10px] border-success text-success">Unlimited ({tenantPlan})</Badge>
          </>
        )}
      </div>

      {/* Category Filters */}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={categoryFilter === "all" ? "default" : "outline"}
          size="sm"
          className="h-7 text-xs rounded-full"
          onClick={() => setCategoryFilter("all")}
        >
          All
        </Button>
        {ALL_CATEGORIES.map((cat) => {
          const count = MODULE_REGISTRY.filter((m) => m.category === cat).length;
          return (
            <Button
              key={cat}
              variant={categoryFilter === cat ? "default" : "outline"}
              size="sm"
              className="h-7 text-xs rounded-full"
              onClick={() => setCategoryFilter(cat)}
            >
              {CATEGORY_LABELS[cat]} ({count})
            </Button>
          );
        })}
      </div>

      <Tabs defaultValue="all">
        <TabsList>
          <TabsTrigger value="all">All ({MODULE_REGISTRY.length})</TabsTrigger>
          <TabsTrigger value="installed">Installed ({installedCount})</TabsTrigger>
          <TabsTrigger value="available">Available ({availableCount})</TabsTrigger>
          <TabsTrigger value="bundles">Bundles ({APP_BUNDLES.length})</TabsTrigger>
          <TabsTrigger value="coming_soon">Coming Soon ({comingSoonCount})</TabsTrigger>
        </TabsList>

        {["all", "installed", "available", "coming_soon"].map((tab) => {
          const tabModules = filtered.filter((m) => {
            if (tab === "all") return true;
            if (tab === "installed") return isInstalled(m.id) || m.isCore;
            if (tab === "available") return m.status !== "coming_soon" && !isInstalled(m.id) && !m.isCore;
            return m.status === "coming_soon";
          });
          return (
            <TabsContent key={tab} value={tab} className="mt-4">
              {tabModules.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground">
                  <Package className="h-10 w-10 mb-3 opacity-40" />
                  <p>{search ? `No modules match "${search}".` : "No modules in this category."}</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                  {tabModules.map(renderModuleCard)}
                </div>
              )}
            </TabsContent>
          );
        })}

        {/* Bundles Tab */}
        <TabsContent value="bundles" className="mt-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {APP_BUNDLES.map((bundle) => {
              const installedInBundle = bundle.moduleIds.filter((id) => isInstalled(id)).length;
              const allInstalled = installedInBundle === bundle.moduleIds.length;
              return (
                <Card key={bundle.id} className="relative overflow-hidden hover:shadow-md transition-shadow">
                  <CardHeader>
                    <div className="flex items-start gap-3">
                      <div className="h-12 w-12 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                        <bundle.icon className="h-6 w-6 text-primary" />
                      </div>
                      <div>
                        <CardTitle className="text-lg">{bundle.name}</CardTitle>
                        <CardDescription className="text-xs mt-1">{bundle.description}</CardDescription>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-3">
                      <div className="flex flex-wrap gap-1.5">
                        {bundle.moduleIds.map((id) => {
                          const mod = MODULE_REGISTRY.find((m) => m.id === id);
                          const installed = isInstalled(id);
                          return (
                            <Badge
                              key={id}
                              variant={installed ? "default" : "outline"}
                              className="text-[10px]"
                            >
                              {installed && <Check className="h-2.5 w-2.5 mr-0.5" />}
                              {mod?.name || id}
                            </Badge>
                          );
                        })}
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-muted-foreground">
                          {installedInBundle}/{bundle.moduleIds.length} installed
                        </span>
                        {allInstalled ? (
                          <Badge variant="secondary" className="text-[10px]">
                            <Check className="h-3 w-3 mr-0.5" /> Complete
                          </Badge>
                        ) : (
                          <Button
                            size="sm"
                            className="h-7 text-xs"
                            disabled={!isAdmin || installMutation.isPending}
                            onClick={() => handleInstallBundle(bundle)}
                          >
                            {installMutation.isPending
                              ? <Loader2 className="h-3 w-3 animate-spin" />
                              : <><Boxes className="h-3 w-3 mr-1" /> Install Bundle</>
                            }
                          </Button>
                        )}
                      </div>
                      {bundle.pricing && (
                        <p className="text-[10px] text-muted-foreground">{bundle.pricing}</p>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </TabsContent>
      </Tabs>

      {/* Learn More Modal */}
      <Dialog open={!!selectedModule} onOpenChange={(open) => !open && setSelectedModule(null)}>
        {selectedModule && details && (
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <div className="flex items-center gap-3">
                <div className="h-12 w-12 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
                  <selectedModule.icon className="h-6 w-6 text-primary" />
                </div>
                <div>
                  <DialogTitle className="text-xl">{selectedModule.name}</DialogTitle>
                  <DialogDescription className="flex items-center gap-2 mt-0.5">
                    <Badge variant="outline" className="text-[10px]">{CATEGORY_LABELS[selectedModule.category]}</Badge>
                    <span className="text-xs">v{selectedModule.version}</span>
                    {selectedModule.isPaid && (
                      <Badge variant="secondary" className="bg-warning/10 text-warning-emphasis border-warning/30 text-[10px]">
                        <Crown className="h-3 w-3 mr-0.5" /> Premium
                      </Badge>
                    )}
                    {selectedModule.isCore && (
                      <Badge variant="outline" className="text-[10px] border-primary/30 text-primary">Core</Badge>
                    )}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <div className="space-y-5 mt-2">
              <p className="text-sm text-muted-foreground leading-relaxed">
                {details.longDescription}
              </p>

              <Separator />

              <div>
                <h4 className="text-sm font-semibold flex items-center gap-1.5 mb-3">
                  <Zap className="h-4 w-4 text-primary" /> Key Features
                </h4>
                <ul className="space-y-2">
                  {details.features.map((f, i) => (
                    <li key={i} className="flex items-start gap-2 text-sm text-muted-foreground">
                      <Check className="h-4 w-4 text-success shrink-0 mt-0.5" />
                      {f}
                    </li>
                  ))}
                </ul>
              </div>

              {selectedModule.dependencies && selectedModule.dependencies.length > 0 && (
                <>
                  <Separator />
                  <div>
                    <h4 className="text-sm font-semibold flex items-center gap-1.5 mb-2">
                      <GitBranch className="h-4 w-4 text-primary" /> Dependencies
                    </h4>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedModule.dependencies.map((depId) => {
                        const depMod = MODULE_REGISTRY.find((m) => m.id === depId);
                        return (
                          <Badge key={depId} variant={isInstalled(depId) ? "default" : "outline"} className="text-xs">
                            {isInstalled(depId) && <Check className="h-3 w-3 mr-0.5" />}
                            {depMod?.name || depId}
                          </Badge>
                        );
                      })}
                    </div>
                    <p className="text-[10px] text-muted-foreground mt-1.5">
                      Missing dependencies will be auto-installed
                    </p>
                  </div>
                </>
              )}

              <Separator />

              <div className="flex items-start gap-2">
                <ShieldCheck className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                <div>
                  <h4 className="text-sm font-semibold">Pricing</h4>
                  <p className="text-xs text-muted-foreground mt-0.5">{details.pricing}</p>
                </div>
              </div>

              {details.requirements && (
                <div className="rounded-lg bg-muted/50 p-3">
                  <p className="text-xs font-medium text-muted-foreground">Requirements</p>
                  <ul className="mt-1 space-y-1">
                    {details.requirements.map((r, i) => (
                      <li key={i} className="text-xs text-muted-foreground">• {r}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" size="sm" onClick={() => setSelectedModule(null)}>
                  Close
                </Button>
                {renderActionButton(selectedModule, "default")}
              </div>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
