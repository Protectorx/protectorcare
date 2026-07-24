import { useState } from "react";
import { Helmet } from "react-helmet-async";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Layers, Heart, ShieldCheck, AlertCircle } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { logAuditAction } from "@/lib/audit-log";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { dbUntyped } from "@/integrations/supabase/db";
import { useNavigate } from "react-router-dom";
import { CAPABILITY_LIMITS, type PlanCode } from "@/lib/plan-schemas";

type Capability = "care.ndis" | "care.aged_care" | "care.childcare";

interface CapabilityRow {
  capability: Capability;
  enabled: boolean;
  enabled_at: string | null;
  disabled_at: string | null;
}

interface CapabilityMeta {
  key: Capability;
  title: string;
  description: string;
  icon: typeof Layers;
}

const CAPABILITY_META: CapabilityMeta[] = [
  {
    key: "care.ndis",
    title: "NDIS",
    description: "Plan-managed and self-managed NDIS supports, claims, and price guide.",
    icon: ShieldCheck,
  },
  {
    key: "care.aged_care",
    title: "Aged Care",
    description: "Support at Home & residential (AN-ACC) funding, care minutes, SIRS, and service records.",
    icon: Heart,
  },
  // Childcare / Early Learning is dropped from the active product (2026-07) — not offered as an
  // enableable capability. Re-add this entry to bring the segment back.
];

export default function CareServices() {
  const { tenant, user, hasRole } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [pending, setPending] = useState<{ row: CapabilityMeta; nextEnabled: boolean } | null>(null);

  // Per-plan care-segment limit. Prefer the billing tier (subscriptions.plan_code)
  // because it distinguishes multi_segment (3) from professional (1). But when
  // there is NO subscription row, fall back to tenants.plan instead of assuming
  // starter — otherwise an enterprise tenant with no subscription row was wrongly
  // capped at 1 segment and could not enable Aged Care / Childcare.
  const { data: planCode } = useQuery({
    queryKey: ["subscription_plan_code", tenant?.id],
    queryFn: async () => {
      if (!tenant?.id) return null;
      const { data } = await dbUntyped
        .from("subscriptions")
        .select("plan_code")
        .eq("tenant_id", tenant.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return ((data?.plan_code as PlanCode | null) ?? null);
    },
    enabled: !!tenant?.id,
  });
  // tenants.plan is free | professional | enterprise → map to a billing PlanCode.
  const TENANT_PLAN_TO_CODE: Record<string, PlanCode> = {
    free: "starter",
    professional: "professional",
    enterprise: "enterprise",
  };
  const tenantPlanCode = TENANT_PLAN_TO_CODE[((tenant as any)?.plan as string) ?? "free"] ?? "starter";
  const effectivePlanCode = (planCode ?? tenantPlanCode) as PlanCode;
  const maxCaps = CAPABILITY_LIMITS[effectivePlanCode] ?? null;

  const isAdmin = hasRole("company_admin") || hasRole("platform_admin");

  // Fetch capability rows
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["tenant_capabilities", tenant?.id],
    queryFn: async () => {
      if (!tenant?.id) return [];
      const { data, error } = await supabase
        .from("tenant_capabilities")
        .select("capability, enabled, enabled_at, disabled_at")
        .eq("tenant_id", tenant.id);
      if (error) throw error;
      return (data ?? []) as unknown as CapabilityRow[];
    },
    enabled: !!tenant?.id,
  });

  // Detect whether the childcare module tables have been installed yet (Prompt 2 dependency)
  const { data: childcareInstalled = false } = useQuery({
    queryKey: ["childcare_module_installed"],
    queryFn: async () => {
      const { error } = await dbUntyped.from("childcare_centres").select("id").limit(1);
      // PGRST205 / 42P01 = relation does not exist → not installed
      if (error && (error.code === "42P01" || error.code === "PGRST205")) return false;
      return true;
    },
    staleTime: 5 * 60_000,
  });

  const rowMap = new Map(rows.map((r) => [r.capability, r]));
  const enabledCount = rows.filter((r) => r.enabled).length;

  const toggleMutation = useMutation({
    mutationFn: async ({ row, nextEnabled }: { row: CapabilityMeta; nextEnabled: boolean }) => {
      if (!tenant?.id || !user?.id) throw new Error("Not authenticated");
      const existing = rowMap.get(row.key);
      const payload: Record<string, unknown> = {
        tenant_id: tenant.id,
        capability: row.key,
        enabled: nextEnabled,
      };
      if (nextEnabled) {
        payload.enabled_at = new Date().toISOString();
        payload.enabled_by = user.id;
      } else {
        payload.disabled_at = new Date().toISOString();
        payload.disabled_by = user.id;
      }

      if (existing) {
        const { error } = await supabase
          .from("tenant_capabilities")
          .update(payload)
          .eq("tenant_id", tenant.id)
          .eq("capability", row.key);
        if (error) throw error;
      } else {
        const { error } = await dbUntyped.from("tenant_capabilities").insert(payload);
        if (error) throw error;
      }

      logAuditAction(
        tenant.id,
        user.id,
        nextEnabled ? "enable" : "disable",
        "tenant_capability",
        tenant.id,
        null,
        { capability: row.key }
      );
    },
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: ["tenant_capabilities", tenant?.id] });
      const verb = variables.nextEnabled ? "enabled" : "disabled";
      const suffix = variables.nextEnabled
        ? ""
        : " Existing data is preserved but hidden.";
      toast.success(`${variables.row.title} ${verb}.${suffix}`);
    },
    onError: (err) => {
      toast.error(`Failed to update capability: ${(err as Error).message}`);
    },
    onSettled: () => setPending(null),
  });

  const onToggleRequest = (row: CapabilityMeta, currentEnabled: boolean) => {
    const nextEnabled = !currentEnabled;
    // Block disabling the last remaining capability
    if (!nextEnabled && enabledCount <= 1) {
      toast.error("At least one care segment must remain active.");
      return;
    }
    // Enforce the plan's care-segment limit when enabling another segment.
    if (nextEnabled && maxCaps != null && enabledCount >= maxCaps) {
      toast.error(
        `Your plan includes ${maxCaps} care segment${maxCaps === 1 ? "" : "s"}. Upgrade to run more.`,
        { action: { label: "Upgrade", onClick: () => navigate("/settings/subscription") } },
      );
      return;
    }
    setPending({ row, nextEnabled });
  };

  const formatStatus = (row: CapabilityRow | undefined) => {
    if (!row || !row.enabled) return "Off";
    if (row.enabled_at) {
      const d = new Date(row.enabled_at);
      return `Active since ${d.toLocaleDateString("en-AU", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })}`;
    }
    return "Active";
  };

  return (
    <div className="container mx-auto p-6 max-w-4xl space-y-6">
      <Helmet>
        <title>Care Services | Settings</title>
        <meta
          name="description"
          content="Enable or disable NDIS, Aged Care, and Childcare capabilities for your workspace."
        />
      </Helmet>

      <div className="flex items-center gap-3">
        <Layers className="h-6 w-6 text-primary" />
        <div>
          <h1 className="text-2xl font-bold">Care Services</h1>
          <p className="text-muted-foreground text-sm">
            Switch care segments on or off for your workspace. Disabling a segment hides its UI and
            data; nothing is deleted.
          </p>
        </div>
      </div>

      {!isAdmin && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Read-only</AlertTitle>
          <AlertDescription>
            Only company admins can change care service capabilities.
          </AlertDescription>
        </Alert>
      )}

      {enabledCount <= 1 && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>One segment required</AlertTitle>
          <AlertDescription>
            At least one care segment must be active. The last remaining toggle cannot be turned
            off.
          </AlertDescription>
        </Alert>
      )}

      <div className="space-y-4">
        {CAPABILITY_META.map((meta) => {
          const row = rowMap.get(meta.key);
          const enabled = row?.enabled ?? false;
          const Icon = meta.icon;
          const isChildcare = meta.key === "care.childcare";
          const childcareDisabled = isChildcare && !childcareInstalled && !enabled;
          const lastOne = enabled && enabledCount <= 1;
          const switchDisabled =
            !isAdmin || isLoading || toggleMutation.isPending || childcareDisabled || lastOne;

          const switchEl = (
            <Switch
              checked={enabled}
              disabled={switchDisabled}
              onCheckedChange={() => onToggleRequest(meta, enabled)}
              aria-label={`Toggle ${meta.title}`}
            />
          );

          return (
            <Card key={meta.key}>
              <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
                <div className="flex items-start gap-3">
                  <div className="rounded-md bg-primary/10 p-2">
                    <Icon className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <CardTitle className="flex items-center gap-2 text-lg">
                      {meta.title}
                      {isChildcare && !childcareInstalled && (
                        <Badge variant="secondary" className="text-xs">
                          Coming soon
                        </Badge>
                      )}
                    </CardTitle>
                    <CardDescription className="mt-1">{meta.description}</CardDescription>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2">
                  {childcareDisabled ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span>{switchEl}</span>
                      </TooltipTrigger>
                      <TooltipContent>
                        Childcare module not yet installed. Contact support.
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    switchEl
                  )}
                  {isLoading ? (
                    <Skeleton className="h-4 w-24" />
                  ) : (
                    <Badge variant={enabled ? "default" : "outline"} className="text-xs">
                      {formatStatus(row)}
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent />
            </Card>
          );
        })}
      </div>

      <AlertDialog open={!!pending} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending?.nextEnabled ? "Enable" : "Disable"} {pending?.row.title} for your workspace?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.nextEnabled
                ? `This will make ${pending?.row.title} features visible to all members of your workspace.`
                : `${pending?.row.title} UI will be hidden for everyone in your workspace. Existing data is preserved and will reappear if you re-enable it later.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pending) toggleMutation.mutate(pending);
              }}
            >
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
