import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Loader2, Clock, MessageSquare, Phone, FileText, CheckCircle2, Edit, Plus, Trash2 } from "lucide-react";
import { formatDistanceToNow } from "date-fns";

interface EnhancedActivityFeedProps {
  entityType: string;
  entityId: string;
  maxHeight?: string;
}

const actionIcons: Record<string, any> = {
  note: FileText,
  message: MessageSquare,
  call: Phone,
  task: CheckCircle2,
  update: Edit,
  create: Plus,
  delete: Trash2,
};

const actionColors: Record<string, string> = {
  note: "bg-info/10 text-info",
  message: "bg-primary/10 text-primary",
  call: "bg-warning/10 text-warning-emphasis",
  task: "bg-success/10 text-success",
  update: "bg-muted text-muted-foreground",
  create: "bg-success/10 text-success",
  delete: "bg-destructive/10 text-destructive",
};

export function EnhancedActivityFeed({ entityType, entityId, maxHeight = "400px" }: EnhancedActivityFeedProps) {
  const { tenant } = useAuth();

  // Fetch activities
  const { data: activities = [], isLoading: loadingActivities } = useQuery({
    queryKey: ["enhanced_feed_activities", entityType, entityId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("activities")
        .select("*")
        .eq("entity_type", entityType)
        .eq("entity_id", entityId)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return (data || []).map((a: any) => ({ ...a, feed_type: "activity" }));
    },
    enabled: !!tenant,
  });

  // Fetch messages
  const { data: messages = [], isLoading: loadingMessages } = useQuery({
    queryKey: ["enhanced_feed_messages", entityType, entityId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("record_messages")
        .select("*")
        .eq("entity_type", entityType)
        .eq("entity_id", entityId)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return (data || []).map((m: any) => ({
        ...m,
        feed_type: "message",
        activity_type: "message",
        summary: m.body,
      }));
    },
    enabled: !!tenant,
  });

  // Fetch audit logs for this entity
  const { data: audits = [], isLoading: loadingAudits } = useQuery({
    queryKey: ["enhanced_feed_audits", entityType, entityId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("audit_logs")
        .select("*")
        .eq("entity_type", entityType)
        .eq("entity_id", entityId)
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      return (data || []).map((a: any) => ({
        ...a,
        feed_type: "audit",
        activity_type: a.action,
        summary: `${a.action} by user`,
      }));
    },
    enabled: !!tenant,
  });

  // Merge and sort all feed items
  const allItems = [...activities, ...messages, ...audits]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 100);

  const isLoading = loadingActivities || loadingMessages || loadingAudits;

  if (isLoading) {
    return (
      <div className="flex justify-center py-6">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (allItems.length === 0) {
    return (
      <div className="text-center py-6 text-sm text-muted-foreground">
        <Clock className="h-8 w-8 mx-auto mb-2 opacity-50" />
        <p>No activity yet. Actions on this record will appear here.</p>
      </div>
    );
  }

  return (
    <ScrollArea style={{ maxHeight }} className="pr-2">
      <div className="relative pl-6 space-y-0">
        {/* Timeline line */}
        <div className="absolute left-[11px] top-3 bottom-3 w-px bg-border" />

        {allItems.map((item: any, i: number) => {
          const Icon = actionIcons[item.activity_type] || Clock;
          const colorClass = actionColors[item.activity_type] || actionColors.update;

          return (
            <div key={`${item.feed_type}-${item.id}`} className="relative pb-4">
              {/* Timeline dot */}
              <div className={`absolute -left-6 mt-1 h-5 w-5 rounded-full flex items-center justify-center ${colorClass}`}>
                <Icon className="h-3 w-3" />
              </div>

              <div className="ml-2 p-2 rounded-md hover:bg-muted/30 transition-colors">
                <div className="flex items-center gap-2 mb-0.5">
                  <Badge variant="outline" className="text-[9px] h-4">
                    {item.feed_type === "message" ? "Message" : item.feed_type === "audit" ? "Audit" : item.activity_type}
                  </Badge>
                  <span className="text-[10px] text-muted-foreground">
                    {formatDistanceToNow(new Date(item.created_at), { addSuffix: true })}
                  </span>
                </div>
                <p className="text-sm">{item.summary}</p>
                {item.detail && (
                  <p className="text-xs text-muted-foreground mt-0.5">{item.detail}</p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </ScrollArea>
  );
}
