import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Zap, Bot, Activity, CheckCircle2, XCircle, Clock } from "lucide-react";
import { format } from "date-fns";

interface AutomationVisibilityProps {
  entityType: string;
  entityId: string;
}

export default function AutomationVisibility({ entityType, entityId }: AutomationVisibilityProps) {
  const { tenantId } = useAuth();

  // Fetch events related to this entity
  const { data: events = [] } = useQuery({
    queryKey: ["entity_events", entityType, entityId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("system_events")
        .select("*")
        .eq("tenant_id", tenantId!)
        .or(`payload->>entity_id.eq.${entityId},payload->>entity_type.eq.${entityType}`)
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      return (data || []) as any[];
    },
    enabled: !!tenantId && !!entityId,
    staleTime: 15_000,
  });

  // Fetch automation logs for this entity
  const { data: automationLogs = [] } = useQuery({
    queryKey: ["entity_automations", entityType, entityId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("automation_logs")
        .select("*")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      return (data || []).filter((log: any) => {
        const triggerData = log.trigger_data as any;
        return triggerData?.entity_id === entityId || triggerData?.entity_type === entityType;
      });
    },
    enabled: !!tenantId && !!entityId,
    staleTime: 15_000,
  });

  // Fetch agent actions for this entity
  const { data: agentActions = [] } = useQuery({
    queryKey: ["entity_agent_actions", entityType, entityId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("agent_actions")
        .select("*, agents(name)")
        .eq("tenant_id", tenantId!)
        .eq("entity_type", entityType)
        .eq("entity_id", entityId)
        .order("created_at", { ascending: false })
        .limit(10);
      if (error) throw error;
      return (data || []) as any[];
    },
    enabled: !!tenantId && !!entityId,
    staleTime: 15_000,
  });

  const statusIcon = (status: string) => {
    if (status === "success" || status === "completed") return <CheckCircle2 className="h-3.5 w-3.5 text-success" />;
    if (status === "failed" || status === "error") return <XCircle className="h-3.5 w-3.5 text-destructive" />;
    return <Clock className="h-3.5 w-3.5 text-muted-foreground" />;
  };

  const totalItems = events.length + automationLogs.length + agentActions.length;

  if (totalItems === 0) return null;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <Activity className="h-4 w-4" />
          System Activity
          <Badge variant="outline" className="text-[10px] ml-auto">{totalItems}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ScrollArea className="h-[300px] pr-3">
          <div className="space-y-2">
            {/* Events */}
            {events.slice(0, 8).map((evt: any) => (
              <div key={evt.id} className="flex items-start gap-2 p-2 rounded-md bg-muted/50 text-xs">
                <Zap className="h-3.5 w-3.5 text-primary mt-0.5 shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-medium">{evt.event_name}</span>
                    <Badge variant="outline" className="text-[9px]">{evt.source_module || "system"}</Badge>
                  </div>
                  <span className="text-muted-foreground">{format(new Date(evt.created_at), "dd MMM HH:mm")}</span>
                </div>
                {statusIcon(evt.status || "processed")}
              </div>
            ))}

            {/* Automation Logs */}
            {automationLogs.slice(0, 5).map((log: any) => (
              <div key={log.id} className="flex items-start gap-2 p-2 rounded-md bg-primary/5 text-xs">
                <Zap className="h-3.5 w-3.5 text-accent mt-0.5 shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-medium">{log.chain_name}</span>
                    <Badge variant={log.status === "success" ? "outline" : "destructive"} className="text-[9px]">
                      {log.status}
                    </Badge>
                  </div>
                  <span className="text-muted-foreground">{format(new Date(log.created_at), "dd MMM HH:mm")}</span>
                </div>
                {statusIcon(log.status)}
              </div>
            ))}

            {/* Agent Actions */}
            {agentActions.slice(0, 5).map((action: any) => (
              <div key={action.id} className="flex items-start gap-2 p-2 rounded-md bg-accent/5 text-xs">
                <Bot className="h-3.5 w-3.5 text-accent mt-0.5 shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-medium">{action.agents?.name || "Agent"}</span>
                    <span className="text-muted-foreground">→ {action.action_type}</span>
                  </div>
                  <span className="text-muted-foreground">{format(new Date(action.created_at), "dd MMM HH:mm")}</span>
                </div>
                {statusIcon(action.status)}
              </div>
            ))}
          </div>
        </ScrollArea>
      </CardContent>
    </Card>
  );
}
