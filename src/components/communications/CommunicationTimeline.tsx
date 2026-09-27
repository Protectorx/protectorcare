import { useEffect, useState } from "react";
import { commStatusLabel, fetchCommunications } from "@/lib/communication-service";
import { QueryError } from "@/components/QueryError";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SendEmailDialog } from "./SendEmailDialog";
import { Mail, MessageSquare, Bell, ArrowUpRight, ArrowDownLeft, Bot, Send, RefreshCw } from "lucide-react";
import { format } from "date-fns";

interface Props {
  entityType: string;
  entityId: string;
  entityEmail?: string;
  title?: string;
}

const STATUS_COLORS: Record<string, string> = {
  sent: "bg-success/15 text-success",
  delivered: "bg-info/15 text-info",
  queued: "bg-warning/15 text-warning-emphasis",
  failed: "bg-destructive/15 text-destructive",
  received: "bg-primary/15 text-primary",
  read: "bg-success/15 text-success",
};

const CHANNEL_ICONS: Record<string, React.ReactNode> = {
  email: <Mail className="h-4 w-4" />,
  sms: <MessageSquare className="h-4 w-4" />,
  notification: <Bell className="h-4 w-4" />,
};

const TRIGGER_LABELS: Record<string, { label: string; icon: React.ReactNode }> = {
  manual: { label: "Manual", icon: <Send className="h-3 w-3" /> },
  workflow: { label: "Workflow", icon: <RefreshCw className="h-3 w-3" /> },
  agent: { label: "AI Agent", icon: <Bot className="h-3 w-3" /> },
  automation: { label: "Automation", icon: <RefreshCw className="h-3 w-3" /> },
  system: { label: "System", icon: <Bell className="h-3 w-3" /> },
};

export function CommunicationTimeline({ entityType, entityId, entityEmail, title }: Props) {
  const [comms, setComms] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [sendOpen, setSendOpen] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await fetchCommunications({ entityType, entityId });
      setComms(data);
      setLoadError(null);
    } catch (e) {
      setLoadError(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [entityType, entityId]);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-base">{title || "Communications"}</CardTitle>
        <Button size="sm" onClick={() => setSendOpen(true)}>
          <Mail className="h-4 w-4 mr-1" /> Send Email
        </Button>
      </CardHeader>
      <CardContent>
        {loadError ? (
          <QueryError compact what="communications" error={loadError} onRetry={() => void load()} retrying={loading} />
        ) : loading ? (
          <p className="text-sm text-muted-foreground animate-pulse">Loading...</p>
        ) : comms.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center">No communications yet</p>
        ) : (
          <div className="relative space-y-0">
            <div className="absolute left-4 top-0 bottom-0 w-px bg-border" />
            {comms.map((comm) => (
              <div key={comm.id} className="relative pl-10 pb-4">
                <div className="absolute left-2.5 top-1 w-3 h-3 rounded-full border-2 border-primary bg-background" />
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      {comm.direction === "outbound" ? (
                        <ArrowUpRight className="h-3.5 w-3.5 text-info" />
                      ) : (
                        <ArrowDownLeft className="h-3.5 w-3.5 text-success" />
                      )}
                      {CHANNEL_ICONS[comm.channel] || <Mail className="h-4 w-4" />}
                      <span className="text-sm font-medium truncate">{comm.subject || "(no subject)"}</span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {comm.direction === "outbound" ? `To: ${comm.to_address}` : `From: ${comm.from_address}`}
                    </p>
                    {comm.body_preview && (
                      <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{comm.body_preview}</p>
                    )}
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <Badge variant="outline" className={STATUS_COLORS[comm.status] || ""} title={commStatusLabel(comm).detail ?? undefined}>
                      {commStatusLabel(comm).label}
                    </Badge>
                    {comm.status === "failed" && commStatusLabel(comm).detail && (
                      <span className="max-w-[16rem] text-right text-[10px] text-destructive">{commStatusLabel(comm).detail}</span>
                    )}
                    <span className="text-[10px] text-muted-foreground">
                      {format(new Date(comm.created_at), "MMM d, h:mm a")}
                    </span>
                    {TRIGGER_LABELS[comm.triggered_by] && (
                      <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                        {TRIGGER_LABELS[comm.triggered_by].icon}
                        {TRIGGER_LABELS[comm.triggered_by].label}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <SendEmailDialog
        open={sendOpen}
        onOpenChange={setSendOpen}
        entityType={entityType}
        entityId={entityId}
        defaultTo={entityEmail}
        onSent={load}
      />
    </Card>
  );
}
