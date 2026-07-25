import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Loader2, Link2, RefreshCw, Unplug, CheckCircle2, AlertCircle } from "lucide-react";

// Xero OAuth two-way integration panel: connect, sync (push DRAFT invoices + pull status), disconnect.
// Staged: needs a registered Xero app (XERO_CLIENT_ID/SECRET as Supabase secrets) + the edge functions
// deployed. Until then the Connect button surfaces a clear "not configured" message.
export function XeroIntegrationDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  const { data: status, isLoading } = useQuery({
    queryKey: ["xero_status"],
    queryFn: async () => {
      const { data, error } = await dbRpc("xero_connection_status");
      if (error) throw error;
      return (data ?? { connected: false, status: "disconnected" }) as any;
    },
    enabled: open,
  });

  // Handle the OAuth callback redirect (?xero=connected|error) once on mount.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const x = p.get("xero");
    if (!x) return;
    if (x === "connected") toast.success("Xero connected");
    else toast.error("Xero connection failed — please try again");
    p.delete("xero");
    const url = `${window.location.pathname}${p.toString() ? `?${p}` : ""}`;
    window.history.replaceState({}, "", url);
    qc.invalidateQueries({ queryKey: ["xero_status"] });
  }, [qc]);

  const invoke = async (fn: string) => {
    const { data, error } = await supabase.functions.invoke(fn, { body: {} });
    if (error) {
      // Surface the staged "not configured" case cleanly.
      const msg = (error as any)?.context?.status === 503 ? "not_configured" : (error.message || "error");
      throw new Error(msg);
    }
    return data as any;
  };

  const connect = useMutation({
    mutationFn: async () => { setBusy("connect"); return await invoke("xero-connect"); },
    onSuccess: (d) => { if (d?.authorizeUrl) window.location.href = d.authorizeUrl; },
    onError: (e: Error) => toast.error(e.message === "not_configured"
      ? "Xero isn't set up yet — an admin needs to register a Xero app and set XERO_CLIENT_ID / XERO_CLIENT_SECRET."
      : "Couldn't start the Xero connection."),
    onSettled: () => setBusy(null),
  });

  const sync = useMutation({
    mutationFn: async () => { setBusy("sync"); return await invoke("xero-sync"); },
    onSuccess: (d) => { toast.success(`Synced — ${d?.pushed ?? 0} pushed, ${d?.pulled ?? 0} updated${d?.pushSkipped ? `, ${d.pushSkipped} skipped` : ""}`); qc.invalidateQueries({ queryKey: ["xero_status"] }); qc.invalidateQueries({ queryKey: ["invoices"] }); },
    onError: (e: Error) => toast.error(e.message === "not_connected" ? "Connect Xero first." : "Sync failed."),
    onSettled: () => setBusy(null),
  });

  const disconnect = useMutation({
    mutationFn: async () => { setBusy("disconnect"); return await invoke("xero-disconnect"); },
    onSuccess: () => { toast.success("Xero disconnected"); qc.invalidateQueries({ queryKey: ["xero_status"] }); },
    onError: () => toast.error("Couldn't disconnect."),
    onSettled: () => setBusy(null),
  });

  const connected = !!status?.connected;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Link2 className="h-5 w-5 text-primary" /> Xero integration</DialogTitle>
          <DialogDescription>Push invoices to Xero as drafts and sync their status back. Invoices are always created as <strong>drafts</strong> for you to review and approve inside Xero.</DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="flex items-center gap-2 text-sm">
                {connected ? <CheckCircle2 className="h-4 w-4 text-success" /> : <AlertCircle className="h-4 w-4 text-muted-foreground" />}
                <div>
                  <div className="font-medium">{connected ? (status?.org_name || "Connected") : "Not connected"}</div>
                  {connected && status?.last_sync_at && <div className="text-xs text-muted-foreground">Last sync {new Date(status.last_sync_at).toLocaleString("en-AU")}</div>}
                  {status?.last_error && <div className="text-xs text-destructive">{status.last_error}</div>}
                </div>
              </div>
              <Badge variant={connected ? "default" : "secondary"}>{connected ? "Connected" : "Offline"}</Badge>
            </div>

            <div className="flex flex-wrap gap-2">
              {!connected ? (
                <Button onClick={() => connect.mutate()} disabled={busy !== null}>{busy === "connect" ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Link2 className="h-4 w-4 mr-1.5" />} Connect Xero</Button>
              ) : (
                <>
                  <Button onClick={() => sync.mutate()} disabled={busy !== null}>{busy === "sync" ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-1.5" />} Sync now</Button>
                  <Button variant="outline" onClick={() => disconnect.mutate()} disabled={busy !== null}><Unplug className="h-4 w-4 mr-1.5" /> Disconnect</Button>
                </>
              )}
            </div>

            <p className="text-xs text-muted-foreground">Not seeing a connect option work? An admin must register a Xero app, deploy the Xero functions, and set the account code + tax mapping to your Xero chart of accounts. Until then, use <strong>Export to Xero</strong> for a manual CSV import.</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
