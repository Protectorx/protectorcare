import { ShieldAlert, ShieldCheck, FileWarning, AlertTriangle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { DEMO_RISKS_PREVENTED } from "@/lib/demo-data";

interface RiskPreventedCardProps {
  tenantId?: string;
  isDemo: boolean;
}

export function RiskPreventedCard({ tenantId, isDemo }: RiskPreventedCardProps) {
  const { data: risks } = useQuery({
    queryKey: ["risks_prevented", tenantId],
    queryFn: async () => {
      const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      
      const [docsRes, certsRes, incidentsRes] = await Promise.all([
        // Agent compliance actions (docs caught)
        supabase.from("agent_actions").select("id", { count: "exact", head: true })
          .eq("action_type", "document_expiry_alert").gte("created_at", weekAgo),
        // Expired certs flagged
        supabase.from("agent_actions").select("id", { count: "exact", head: true })
          .eq("action_type", "compliance_check").gte("created_at", weekAgo),
        // Incidents auto-flagged
        supabase.from("agent_actions").select("id", { count: "exact", head: true })
          .eq("action_type", "incident_flag").gte("created_at", weekAgo),
      ]);
      
      const docs = docsRes.count || 0;
      const certs = certsRes.count || 0;
      const incidents = incidentsRes.count || 0;
      
      return {
        missing_docs_caught: docs,
        expired_certs_flagged: certs,
        incidents_auto_flagged: incidents,
        total: docs + certs + incidents,
      };
    },
    enabled: !!tenantId && !isDemo,
    staleTime: 60_000,
  });

  const data = isDemo ? DEMO_RISKS_PREVENTED.this_week : risks;
  const total = data?.total || 0;

  return (
    <Card className="relative overflow-hidden border-destructive/20 bg-gradient-to-br from-destructive/5 to-destructive/10">
      <CardContent className="p-5">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Risks Prevented This Week</p>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-4xl font-bold text-destructive">{total}</span>
              <span className="text-lg font-semibold text-destructive/70">caught</span>
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              Compliance issues detected &amp; resolved
            </p>
          </div>
          <div className="h-12 w-12 rounded-xl bg-destructive/10 flex items-center justify-center">
            <ShieldCheck className="h-6 w-6 text-destructive" />
          </div>
        </div>
        {data && (
          <div className="grid grid-cols-3 gap-2 mt-4 pt-3 border-t border-destructive/10">
            <div className="text-center">
              <p className="text-sm font-bold text-foreground">{data.missing_docs_caught}</p>
              <p className="text-[10px] text-muted-foreground">Docs</p>
            </div>
            <div className="text-center">
              <p className="text-sm font-bold text-foreground">{data.expired_certs_flagged}</p>
              <p className="text-[10px] text-muted-foreground">Certs</p>
            </div>
            <div className="text-center">
              <p className="text-sm font-bold text-foreground">{data.incidents_auto_flagged}</p>
              <p className="text-[10px] text-muted-foreground">Incidents</p>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
