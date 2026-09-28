import { useState } from "react";
import { RefreshCw, Link2, Unlink, Loader2, Wifi, WifiOff, Clock, ArrowDownToLine, ExternalLink } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { triggerBasiqSync, disconnectBasiq } from "@/lib/basiq-sync";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";

export default function BankFeedManager() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const { data: connections = [], isLoading } = useQuery({
    queryKey: ["basiq_connections"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("basiq_connections")
        .select("*")
        .eq("tenant_id", tenant!.id)
        .order("created_at", { ascending: false });
      if (error) throw error;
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
      if (error) throw error;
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
        <Button size="sm" variant="outline" disabled title="Bank feed connections are not available yet">
          <Link2 className="h-4 w-4 mr-1" />
          Connect Bank — not available yet
        </Button>
      </div>

      {/* Audit 2026-09: Basiq consent could start but never finish — nothing records the connection
          after the user consents, so a "connected" bank never appeared and sync could never run. Until
          that completion step exists, say so instead of offering a button that cannot work. */}
      <Card className="border-warning/40 bg-warning/5">
        <CardContent className="py-3 text-sm">
          <p className="font-medium">Automatic bank feeds are not available yet.</p>
          <p className="text-muted-foreground">
            Connecting a bank through Basiq cannot be completed in ProtectorCare yet. Import your bank
            statement as a CSV in Reconciliation to match payments in the meantime.
          </p>
        </CardContent>
      </Card>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading connections…</p>
      ) : connections.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-muted-foreground">
            <ArrowDownToLine className="h-8 w-8 mx-auto mb-2 opacity-50" />
            No bank feeds connected.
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
