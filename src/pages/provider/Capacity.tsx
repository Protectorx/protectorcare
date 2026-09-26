// Capacity — Desktop design → Provider → "Capacity": each worker's rostered hours against what
// they're available for this week (worker_capacity_week). Open capacity feeds the shift matcher.
// Capacity hours are edited in Planning → Capacity.
import { useQuery } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import { Link } from "react-router-dom";
import { ModuleHeader } from "@/components/ModuleHeader";
import { BarRow } from "@/components/provider/BarRow";
import { SectionState } from "@/components/provider/DesignTable";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { capacityNote, hoursLine, type CapacityRow } from "@/lib/capacity";
import { mondayOf } from "@/lib/roster";

export default function Capacity() {
  const { tenantId } = useAuth();
  const week = mondayOf(new Date());
  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["worker_capacity_week", tenantId, week],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbRpc("worker_capacity_week", { _week_start: week });
      if (error) throw new Error(error.message);
      return (data ?? []) as CapacityRow[];
    },
  });

  return (
    <div className="space-y-5">
      <Helmet><title>Capacity — ProtectorCare</title></Helmet>
      <ModuleHeader title="Capacity" description="Worker utilisation this week — open capacity feeds the shift matcher." />
      <SectionState loading={isLoading} error={error} empty={rows.length === 0 ? "No active workers." : null}>
        <div>
          {rows.map((r) => (
            <BarRow
              key={r.employee_id}
              label={`${r.full_name} — ${hoursLine(r)}`}
              right={r.status === "blocked" ? `Blocked — ${(r.blocked_reason ?? "unavailable").replace(/^\w/, (x) => x.toLowerCase())}` : `${r.utilisation_pct ?? 0}% utilised`}
              pct={r.status === "blocked" ? 0 : Number(r.utilisation_pct ?? 0)}
              alert={capacityNote(r, rows)}
            />
          ))}
        </div>
      </SectionState>
      <p className="text-xs text-foreground/60">
        Hours available default by employment type; set a worker’s own in <Link to="/planning" className="underline">Rostering → Capacity</Link>.
      </p>
    </div>
  );
}
