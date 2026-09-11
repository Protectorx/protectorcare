import { useState } from "react";
import { RefreshCw, Link2, Unlink, Loader2, Wifi, WifiOff, Clock, ArrowDownToLine, ExternalLink } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { triggerBasiqSync, disconnectBasiq, connectBankViaBasiq } from "@/lib/basiq-sync";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";

export default function BankFeedManager() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const { data: connections = [], isLoading } = useQuery({
    queryKey: ["basiq_connections"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("basiq_connections")
        .select("*")
        .eq("tenant_id", tenant!.id)
        .order("created_at", { ascending: false });
      return data as any[];
    },
    enabled: !!tenant,
  });

  const { data: syncLogs = [] } = useQuery({
    queryKey: ["bank_sync_logs"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("bank_sync_logs")
        .select("*")
        .eq("tenant_id", tenant!.id)
        .order("started_at", { ascending: false })
        .limit(20);
      return data as any[];
    },
    enabled: !!tenant,
  });

  const syncMutation = useMutation({
    mutationFn: async (connectionId: string) => {
      setSyncingId(connectionId);
      return triggerBasiqSync(tenant!.id, user!.id, connectionId, "manual");
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["basiq_connections"] });
      qc.invalidateQueries({ queryKey: ["bank_sync_logs"] });
      qc.invalidateQueries({ queryKey: ["bank_transactions"] });
      toast.success(`Synced: ${result.imported} new transactions (${result.duplicated} duplicates skipped)`);
      setSyncingId(null);
    },
    onError: (err: any) => {
      toast.error(err.message || "Sync failed");
      setSyncingId(null);
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: async (connectionId: string) => {
      return disconnectBasiq(tenant!.id, user!.id, connectionId);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["basiq_connections"] });
      toast.success("Connection disconnected");
    },
    onError: (err: any) => toast.error(err.message),
  });

  const handleConnectBank = async () => {
    if (!tenant || !user) return;
    setConnecting(true);
    try {
      const { consentUrl } = await connectBankViaBasiq(tenant.id, user.id);
      // Open Basiq consent UI in new window
      const popup = window.open(consentUrl, "_blank", "width=600,height=700");
      if (!popup) {
        toast.info("Please allow popups to connect your bank account");
      } else {
        toast.success("Complete the bank connection in the new window, then return here and refresh.");
      }
      // Poll for new connections after a delay
      setTimeout(() => {
        qc.invalidateQueries({ queryKey: ["basiq_connections"] });
      }, 10000);
    } catch (err: any) {
      toast.error(err.message || "Failed to start bank connection");
    } finally {
      setConnecting(false);
    }
  };

  const statusIcon = (status: string) => {
    switch (status) {
      case "active": return <Wifi className="h-4 w-4 text-primary" />;
      case "disconnected": return <WifiOff className="h-4 w-4 text-destructive" />;
      default: return <Clock className="h-4 w-4 text-muted-foreground" />;
    }
  };

  const statusBadge = (status: string) => {
    const colors: Record<string, string> = {
      active: "bg-primary/10 text-primary",
      disconnected: "bg-destructive/10 text-destructive",
      expired: "bg-warning/10 text-warning-emphasis",
    };
    return <Badge className={colors[status] || "bg-muted text-muted-foreground"}>{status}</Badge>;
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Bank Feeds (Basiq)</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={connecting}
          onClick={handleConnectBank}
        >
          {connecting ? (
            <Loader2 className="h-4 w-4 animate-spin mr-1" />
          ) : (
            <Link2 className="h-4 w-4 mr-1" />
          )}
          Connect Bank
        </Button>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading connections…</p>
      ) : connections.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-muted-foreground">
            <ArrowDownToLine className="h-8 w-8 mx-auto mb-2 opacity-50" />
            No bank feeds connected. Connect your bank to auto-import transactions.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {connections.map((conn: any) => (
            <Card key={conn.id}>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {statusIcon(conn.status)}
                    <CardTitle className="text-base">{conn.institution_name || "Bank Account"}</CardTitle>
                  </div>
                  {statusBadge(conn.status)}
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                {conn.last_synced_at && (
                  <p className="text-xs text-muted-foreground">
                    Last synced: {new Date(conn.last_synced_at).toLocaleString()}
                  </p>
                )}
                {conn.sync_error && (
                  <p className="text-xs text-destructive">{conn.sync_error}</p>
                )}
                <div className="flex gap-1">
                  {conn.status === "active" && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={syncingId === conn.id}
                      onClick={() => syncMutation.mutate(conn.id)}
                    >
                      {syncingId === conn.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5 mr-1" />
                      )}
                      Sync Now
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive"
                    onClick={() => disconnectMutation.mutate(conn.id)}
                  >
                    <Unlink className="h-3.5 w-3.5 mr-1" /> Disconnect
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {syncLogs.length > 0 && (
        <div className="mt-4">
          <h4 className="text-sm font-medium mb-2">Recent Sync Activity</h4>
          <div className="space-y-1">
            {syncLogs.slice(0, 5).map((log: any) => (
              <div key={log.id} className="flex items-center justify-between text-xs p-2 bg-muted/50 rounded">
                <span className="text-muted-foreground">
                  {new Date(log.started_at).toLocaleString()} · {log.sync_type}
                </span>
                <span>
                  {log.status === "success" ? (
                    <span className="text-primary">
                      {log.transactions_imported} imported, {log.transactions_duplicated} skipped
                    </span>
                  ) : (
                    <span className="text-destructive">{log.error_message || "Failed"}</span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
