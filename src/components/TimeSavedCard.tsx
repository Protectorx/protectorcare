import { Clock, TrendingUp, Zap, FileText, DollarSign, CheckCircle2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { DEMO_TIME_SAVED } from "@/lib/demo-data";

interface TimeSavedCardProps {
  tenantId?: string;
  isDemo: boolean;
}

export function TimeSavedCard({ tenantId, isDemo }: TimeSavedCardProps) {
  // In production, calculate from automated actions
  const { data: timeSaved } = useQuery({
    queryKey: ["time_saved", tenantId],
    queryFn: async () => {
      // Count automated actions this week
      const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      
      const [shiftsRes, invoicesRes, complianceRes] = await Promise.all([
        supabase.from("client_shifts").select("id", { count: "exact", head: true })
          .eq("tenant_id", tenantId!).gte("created_at", weekAgo).eq("status", "completed"),
        supabase.from("invoices").select("id", { count: "exact", head: true })
          .eq("tenant_id", tenantId!).gte("created_at", weekAgo),
        supabase.from("agent_actions").select("id", { count: "exact", head: true })
          .eq("action_type", "compliance_check").gte("created_at", weekAgo),
      ]);
      
      const shifts = shiftsRes.count || 0;
      const invoices = invoicesRes.count || 0;
      const compliance = complianceRes.count || 0;
      const total = shifts + invoices + compliance;
      const avgMinutes = 8;
      
      return {
        shifts_auto_processed: shifts,
        invoices_auto_generated: invoices,
        compliance_checks_auto: compliance,
        total_tasks: total,
        hours_saved: Math.round((total * avgMinutes / 60) * 10) / 10,
      };
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 60_000,
  });

  const data = isDemo ? DEMO_TIME_SAVED.this_week : timeSaved;
  const hours = data?.hours_saved || 0;

  return (
    <Card className="relative overflow-hidden border-primary/20 bg-gradient-to-br from-primary/5 to-primary/10">
      <CardContent className="p-5">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Time Saved This Week</p>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-4xl font-bold text-primary">{hours}</span>
              <span className="text-lg font-semibold text-primary/70">hours</span>
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              {data?.total_tasks || 0} tasks automated
            </p>
          </div>
          <div className="h-12 w-12 rounded-xl bg-primary/10 flex items-center justify-center">
            <Clock className="h-6 w-6 text-primary" />
          </div>
        </div>
        {data && (
          <div className="grid grid-cols-3 gap-2 mt-4 pt-3 border-t border-primary/10">
            <div className="text-center">
              <p className="text-sm font-bold text-foreground">{data.shifts_auto_processed}</p>
              <p className="text-[10px] text-muted-foreground">Shifts</p>
            </div>
            <div className="text-center">
              <p className="text-sm font-bold text-foreground">{data.invoices_auto_generated}</p>
              <p className="text-[10px] text-muted-foreground">Invoices</p>
            </div>
            <div className="text-center">
              <p className="text-sm font-bold text-foreground">{data.compliance_checks_auto}</p>
              <p className="text-[10px] text-muted-foreground">Checks</p>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
