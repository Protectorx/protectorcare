import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Loader2, Link2, RefreshCw, Unplug, CheckCircle2 } from "lucide-react";

// Multi-provider accounting integration (Xero, QuickBooks Online, MYOB). Connect, two-way sync
// (push invoices as drafts + pull status), disconnect — one panel, one connection model.
// Staged: each provider needs its own registered app (client id/secret as Supabase secrets) + the
// `accounting` edge function (accounting/connect, accounting/sync, accounting/disconnect) and
// accounting-callback deployed. Until then Connect surfaces a clear "not configured" note.
const PROVIDERS = [
  { id: "xero", label: "Xero" },
  { id: "quickbooks", label: "QuickBooks Online" },
  { id: "myob", label: "MYOB" },
];

export function AccountingIntegrationDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  const { data: statuses = [], isLoading } = useQuery({
    queryKey: ["accounting_status"],
    queryFn: async () => {
      const { data, error } = await dbRpc("accounting_connection_status");
      if (error) throw error;
      return (Array.isArray(data) ? data : []) as any[];
    },
    enabled: open,
  });
  const byProvider = (p: string) => statuses.find((s) => s.provider === p);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const a = params.get("accounting"); // "<provider>:<status>"
    if (!a) return;
    const [prov, status] = a.split(":");
    const label = PROVIDERS.find((p) => p.id === prov)?.label ?? "Accounting";
    if (status === "connected") toast.success(`${label} connected`);
    else toast.error(`${label} connection failed — please try again`);
    params.delete("accounting");
    window.history.replaceState({}, "", `${window.location.pathname}${params.toString() ? `?${params}` : ""}`);
    qc.invalidateQueries({ queryKey: ["accounting_status"] });
  }, [qc]);

  const invoke = async (fn: string, provider: string) => {
    const { data, error } = await supabase.functions.invoke(fn, { body: { provider } });
    if (error) {
      const msg = (error as any)?.context?.status === 503 ? "not_configured" : (error.message || "error");
      throw new Error(msg);
    }
    return data as any;
  };

  const connect = useMutation({
    mutationFn: async (provider: string) => { setBusy(`connect:${provider}`); return await invoke("accounting/connect", provider); },
    onSuccess: (d) => { if (d?.authorizeUrl) window.location.href = d.authorizeUrl; },
    onError: (e: Error) => toast.error(e.message === "not_configured"
      ? "That provider isn't set up yet — an admin needs to register the app and set its client id/secret."
      : "Couldn't start the connection."),
    onSettled: () => setBusy(null),
  });
  const sync = useMutation({
    mutationFn: async (provider: string) => { setBusy(`sync:${provider}`); return await invoke("accounting/sync", provider); },
    onSuccess: (d) => { toast.success(`Synced — ${d?.pushed ?? 0} pushed, ${d?.pulled ?? 0} updated${d?.pushSkipped ? `, ${d.pushSkipped} skipped` : ""}${d?.billsLeftOut ? `, ${d.billsLeftOut} bill(s) left out (bills are not sales invoices: export them from Finance)` : ""}`); qc.invalidateQueries({ queryKey: ["accounting_status"] }); qc.invalidateQueries({ queryKey: ["invoices"] }); },
    onError: (e: Error) => toast.error(e.message === "not_connected" ? "Connect this provider first." : "Sync failed."),
    onSettled: () => setBusy(null),
  });
  const disconnect = useMutation({
    mutationFn: async (provider: string) => { setBusy(`disconnect:${provider}`); return await invoke("accounting/disconnect", provider); },
    onSuccess: () => { toast.success("Disconnected"); qc.invalidateQueries({ queryKey: ["accounting_status"] }); },
    onError: () => toast.error("Couldn't disconnect."),
    onSettled: () => setBusy(null),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Link2 className="h-5 w-5 text-primary" /> Accounting integrations</DialogTitle>
          <DialogDescription>Connect your accounting software to push invoices (as <strong>drafts</strong> you review and approve there) and sync their status back. Prefer a manual import? Use <strong>Export to Xero</strong> for a CSV.</DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="space-y-2.5">
            {PROVIDERS.map((p) => {
              const s = byProvider(p.id);
              const connected = !!s?.connected;
              return (
                <div key={p.id} className="rounded-lg border p-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      {connected && <CheckCircle2 className="h-4 w-4 text-success" />}
                      <div>
                        <div className="font-medium text-sm">{p.label}</div>
                        <div className="text-xs text-muted-foreground">
                          {connected ? (s?.org_name || "Connected") : "Not connected"}
                          {connected && s?.last_sync_at && ` · synced ${new Date(s.last_sync_at).toLocaleDateString("en-AU")}`}
                        </div>
                        {s?.last_error && <div className="text-xs text-destructive">{s.last_error}</div>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!connected ? (
                        <Button size="sm" className="h-8" onClick={() => connect.mutate(p.id)} disabled={busy !== null}>
                          {busy === `connect:${p.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <><Link2 className="h-3.5 w-3.5 mr-1" /> Connect</>}
                        </Button>
                      ) : (
                        <>
                          <Button size="sm" variant="outline" className="h-8" onClick={() => sync.mutate(p.id)} disabled={busy !== null} title="Push + pull now">
                            {busy === `sync:${p.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                          </Button>
                          <Button size="sm" variant="ghost" className="h-8" onClick={() => disconnect.mutate(p.id)} disabled={busy !== null} title="Disconnect">
                            <Unplug className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                  {connected && <Badge variant="secondary" className="mt-2 text-[10px]">Two-way sync active</Badge>}
                </div>
              );
            })}
            <p className="text-xs text-muted-foreground pt-1">Each provider requires its own registered app and the accounting functions deployed. Invoices are always created as drafts; confirm your account codes and tax mapping in the provider before your first real sync.</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
