import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Activity, Shield, FileText, Workflow, Clock } from "lucide-react";
import { formatDistanceToNow } from "date-fns";

interface EntityTimelineProps {
  entityType: string;
  entityId: string;
  tenantId: string;
}

interface TimelineEntry {
  id: string;
  type: "session" | "audit" | "automation" | "task";
  action: string;
  detail?: string;
  created_at: string;
  user_id?: string;
}

export function EntityTimeline({ entityType, entityId, tenantId }: EntityTimelineProps) {
  const { data: entries = [], isLoading } = useQuery({
    queryKey: ["entity-timeline", entityType, entityId],
    queryFn: async () => {
      const results: TimelineEntry[] = [];

      // Sessions
      const { data: sessions } = await supabase
        .from("module_sessions")
        .select("id, action, data, created_at, user_id")
        .eq("tenant_id", tenantId)
        .eq("entity_type", entityType)
        .eq("entity_id", entityId)
        .order("created_at", { ascending: false })
        .limit(50);

      if (sessions) {
        for (const s of sessions as any[]) {
          results.push({
            id: s.id,
            type: "session",
            action: s.action,
            detail: typeof s.data === "object" ? JSON.stringify(s.data).slice(0, 100) : undefined,
            created_at: s.created_at,
            user_id: s.user_id,
          });
        }
      }

      // Audit logs
      const { data: audits } = await supabase
        .from("audit_logs")
        .select("id, action, new_data, created_at, user_id")
        .eq("tenant_id", tenantId)
        .eq("entity_type", entityType)
        .eq("entity_id", entityId)
        .order("created_at", { ascending: false })
        .limit(50);

      if (audits) {
        for (const a of audits) {
          results.push({
            id: a.id,
            type: "audit",
            action: a.action,
            detail: a.new_data ? JSON.stringify(a.new_data).slice(0, 100) : undefined,
            created_at: a.created_at,
            user_id: a.user_id || undefined,
          });
        }
      }

      // Automation logs
      const { data: autos } = await supabase
        .from("automation_logs")
        .select("id, chain_name, status, created_at")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(20);

      if (autos) {
        for (const a of autos) {
          results.push({
            id: a.id,
            type: "automation",
            action: a.chain_name,
            detail: a.status,
            created_at: a.created_at,
          });
        }
      }

      return results.sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );
    },
    enabled: !!tenantId && !!entityId,
  });

  const typeIcons = {
    session: <Activity className="h-4 w-4" />,
    audit: <Shield className="h-4 w-4" />,
    automation: <Workflow className="h-4 w-4" />,
    task: <FileText className="h-4 w-4" />,
  };

  const typeColors = {
    session: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
    audit: "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
    automation: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
    task: "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200",
  };

  const filterEntries = (type?: string) =>
    type ? entries.filter((e) => e.type === type) : entries;

  const renderList = (items: TimelineEntry[]) => (
    <ScrollArea className="h-[400px]">
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground p-4">No activity recorded.</p>
      ) : (
        <div className="space-y-3 p-1">
          {items.map((entry) => (
            <div key={entry.id} className="flex items-start gap-3 p-2 rounded-lg hover:bg-muted/50">
              <div className="mt-0.5">{typeIcons[entry.type]}</div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{entry.action}</span>
                  <Badge variant="outline" className={`text-xs ${typeColors[entry.type]}`}>
                    {entry.type}
                  </Badge>
                </div>
                {entry.detail && (
                  <p className="text-xs text-muted-foreground mt-0.5 truncate">{entry.detail}</p>
                )}
                <div className="flex items-center gap-1 mt-1">
                  <Clock className="h-3 w-3 text-muted-foreground" />
                  <span className="text-xs text-muted-foreground">
                    {formatDistanceToNow(new Date(entry.created_at), { addSuffix: true })}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </ScrollArea>
  );

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg flex items-center gap-2">
          <Activity className="h-5 w-5" />
          Activity Timeline
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="all">
          <TabsList className="mb-3">
            <TabsTrigger value="all">All ({entries.length})</TabsTrigger>
            <TabsTrigger value="session">Sessions</TabsTrigger>
            <TabsTrigger value="audit">Audit</TabsTrigger>
            <TabsTrigger value="automation">Workflows</TabsTrigger>
          </TabsList>
          <TabsContent value="all">{renderList(filterEntries())}</TabsContent>
          <TabsContent value="session">{renderList(filterEntries("session"))}</TabsContent>
          <TabsContent value="audit">{renderList(filterEntries("audit"))}</TabsContent>
          <TabsContent value="automation">{renderList(filterEntries("automation"))}</TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
