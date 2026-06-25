import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Activity, AlertTriangle, CheckCircle2, Clock } from "lucide-react";

interface HealthRow {
  pending_events_1h: number;
  processed_events_1h: number;
  failed_events_24h: number;
  archived_events_24h: number;
  dlq_unresolved: number;
  active_cron_jobs: number;
  orphan_invoices: number;
  checked_at: string;
}

export function SystemHealthCard() {
  const { data, isLoading } = useQuery({
    queryKey: ["system-health"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("v_system_health")
        .select("*")
        .single();
      if (error) throw error;
      return data as unknown as HealthRow;
    },
    refetchInterval: 30_000,
  });

  const eventBusOk = (data?.processed_events_1h ?? 0) > 0 || (data?.pending_events_1h ?? 0) === 0;
  const dlqOk = (data?.dlq_unresolved ?? 0) === 0;
  const failuresOk = (data?.failed_events_24h ?? 0) < 10;
  const cronOk = (data?.active_cron_jobs ?? 0) >= 5;
  const billingOk = (data?.orphan_invoices ?? 0) === 0;
  const allOk = eventBusOk && dlqOk && failuresOk && cronOk && billingOk;

  return (
    <Card>
      <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base flex items-center gap-2">
          <Activity className="h-4 w-4" /> Platform Health
        </CardTitle>
        <Badge variant={allOk ? "default" : "destructive"}>
          {allOk ? <><CheckCircle2 className="h-3 w-3 mr-1" /> All Systems Healthy</> : <><AlertTriangle className="h-3 w-3 mr-1" /> Needs Attention</>}
        </Badge>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            <Metric label="Event bus (1h)" value={data?.processed_events_1h ?? 0} ok={eventBusOk} suffix="processed" />
            <Metric label="Pending events" value={data?.pending_events_1h ?? 0} ok={eventBusOk} warnIfNonZero />
            <Metric label="Failed (24h)" value={data?.failed_events_24h ?? 0} ok={failuresOk} warnIfNonZero />
            <Metric label="DLQ unresolved" value={data?.dlq_unresolved ?? 0} ok={dlqOk} warnIfNonZero />
            <Metric label="Cron jobs active" value={data?.active_cron_jobs ?? 0} ok={cronOk} />
            <Metric label="Orphan invoices" value={data?.orphan_invoices ?? 0} ok={billingOk} warnIfNonZero />
          </div>
        )}
        <p className="text-xs text-muted-foreground mt-3 flex items-center gap-1">
          <Clock className="h-3 w-3" /> Auto-refreshes every 30s
          {data?.checked_at && <span className="ml-2 opacity-60">· Last checked {new Date(data.checked_at).toLocaleTimeString()}</span>}
        </p>
      </CardContent>
    </Card>
  );
}

function Metric({ label, value, ok, warnIfNonZero, suffix }: { label: string; value: number; ok: boolean; warnIfNonZero?: boolean; suffix?: string }) {
  const isWarning = warnIfNonZero && value > 0;
  return (
    <div>
      <p className={`text-2xl font-bold ${isWarning || !ok ? "text-destructive" : "text-foreground"}`}>{value}</p>
      {suffix && <p className="text-xs text-muted-foreground">{suffix}</p>}
      <p className="text-xs text-muted-foreground mt-1">{label}</p>
    </div>
  );
}
