// ROI & telemetry — Desktop design → PRTCAS platform admin only. Network-wide measures the platform
// actually records: tenants and plans, billed workers, module adoption, connected AI, claims
// first-pass rate and the training register. Nothing here is estimated against a baseline.
import { Helmet } from "react-helmet-async";
import { useQuery } from "@tanstack/react-query";
import { ModuleHeader } from "@/components/ModuleHeader";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { BarRow, Loading, StatCard, StatGrid } from "@/components/admin/design";
import { dbRpc } from "@/integrations/supabase/db";
import { pct, planLabel, rpcMessage } from "@/lib/admin-design";
import { QueryError } from "@/components/QueryError";

type Telemetry = {
  tenants: number; tenants_by_plan: Record<string, number>; active_workers: number; modules_enabled: number;
  ai_connected_tenants: number; ai_usage_this_cycle: number; claims_90d: number; claims_first_pass: number;
  shifts_completed_30d: number; supervised_hours: number; automations_past_minimum: number; automations_trained: number;
  auto_act_mistakes: number;
};

export default function RoiTelemetry() {
  const { data: t, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["prtcas_roi_telemetry"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Telemetry>("prtcas_roi_telemetry");
      if (error) throw new Error(rpcMessage(error.message));
      return data!;
    },
  });

  const firstPass = t ? pct(t.claims_first_pass, t.claims_90d) : null;
  const plans = t ? Object.entries(t.tenants_by_plan).sort((a, b) => b[1] - a[1]) : [];
  return (
    <div className="space-y-5">
      <Helmet><title>ROI & telemetry — ProtectorCare</title></Helmet>
      <ModuleHeader title="ROI & telemetry" description="Network-wide value and automation telemetry, measured continuously across all tenants." />
      {error ? <QueryError what="telemetry" error={error} onRetry={() => void refetch()} retrying={isFetching} /> : isLoading || !t ? <Loading /> : (
        <>
          <StatGrid>
            <StatCard k="Provider tenants" v={t.tenants} sub={`${t.active_workers.toLocaleString("en-AU")} active workers billed`} />
            <StatCard k="Shifts completed" v={t.shifts_completed_30d.toLocaleString("en-AU")} sub="last 30 days · network" />
            <StatCard k="Claims first-pass rate" v={firstPass == null ? "—" : `${firstPass}%`} sub={`${t.claims_90d.toLocaleString("en-AU")} NDIS claims submitted · 90 days`} />
            <StatCard k="Auto-act incidents" v={t.auto_act_mistakes} sub={t.auto_act_mistakes === 0 ? "no resets — 10,000 h penalty never triggered" : "each reset to act-with-approval + 10,000 h"} />
          </StatGrid>

          <div className="max-w-[860px]">
            {plans.map(([plan, n]) => (
              <BarRow key={plan} label={`Tenants on ${planLabel(plan)}`} right={`${n} of ${t.tenants}`} pct={t.tenants ? (100 * n) / t.tenants : 0} />
            ))}
            <BarRow label="Tenants with their own API/MCP connected" right={`${t.ai_connected_tenants} of ${t.tenants}`} pct={t.tenants ? (100 * t.ai_connected_tenants) / t.tenants : 0} />
            <BarRow label="Claims accepted first time (90 days)" right={firstPass == null ? "No submitted claims yet" : `${t.claims_first_pass} of ${t.claims_90d}`} pct={firstPass ?? 0} />
            <BarRow label="Automations past the 5,000 h supervised minimum" right={`${t.automations_past_minimum} of ${t.automations_trained} · ${Number(t.supervised_hours).toLocaleString("en-AU")} h supervised`}
              pct={t.automations_trained ? (100 * t.automations_past_minimum) / t.automations_trained : 0} />
          </div>

          <WorkspaceCard
            className="border-2 border-border"
            kicker="Telemetry sources"
            title="Per-worker billing & module telemetry"
            meta={`Billed on active workers (minimum 5) across Starter, Growth, Business and Enterprise. ${t.modules_enabled.toLocaleString("en-AU")} module switches on across tenants; ${Number(t.ai_usage_this_cycle).toLocaleString("en-AU")} fair-use AI actions this cycle. Auto-act eligibility follows the 5,000 h supervised minimum with the 10,000 h mistake penalty (AI & automations).`}
            tag="Live"
          />
        </>
      )}
    </div>
  );
}
