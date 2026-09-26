import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { supabase } from "@/integrations/supabase/client";
import { ACCOUNTING_PROVIDERS, useAccountingStatus } from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";

// Accounting integrations for the subcontractor's own books, through the same connect / sync /
// disconnect edge functions every tenant uses (one connection per provider, tokens server-side).
async function invoke(fn: string, provider: string) {
  const { data, error } = await supabase.functions.invoke(fn, { body: { provider } });
  if (error) {
    const status = (error as { context?: { status?: number } }).context?.status;
    throw new Error(status === 503 ? "not_configured" : error.message || "error");
  }
  return data as { authorizeUrl?: string; pushed?: number; pulled?: number } | null;
}

export default function SubAccounting() {
  const qc = useQueryClient();
  const status = useAccountingStatus();
  const [busy, setBusy] = useState<string | null>(null);
  const byProvider = (p: string) => (status.data ?? []).find((s) => s.provider === p);

  // Back from the provider's consent screen: ?accounting=<provider>:<connected|error>.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const a = params.get("accounting");
    if (!a) return;
    const [prov, result] = a.split(":");
    const label = ACCOUNTING_PROVIDERS.find((p) => p.id === prov)?.title ?? "Accounting";
    if (result === "connected") toast.success(`${label} connected`); else toast.error(`${label} connection failed — please try again`);
    params.delete("accounting");
    window.history.replaceState({}, "", `${window.location.pathname}${params.toString() ? `?${params}` : ""}`);
    qc.invalidateQueries({ queryKey: ["accounting_status"] });
  }, [qc]);

  const run = useMutation({
    mutationFn: async ({ fn, provider }: { fn: "accounting-connect" | "accounting-sync" | "accounting-disconnect"; provider: string }) => {
      setBusy(`${fn}:${provider}`);
      return { fn, data: await invoke(fn, provider) };
    },
    onSuccess: ({ fn, data }) => {
      if (fn === "accounting-connect" && data?.authorizeUrl) { window.location.href = data.authorizeUrl; return; }
      if (fn === "accounting-sync") toast.success(`Synced — ${data?.pushed ?? 0} pushed, ${data?.pulled ?? 0} updated`);
      if (fn === "accounting-disconnect") toast.success("Disconnected — posting stops; history kept");
      qc.invalidateQueries({ queryKey: ["accounting_status"] });
    },
    onError: (e: Error) => toast.error(e.message === "not_configured"
      ? "That provider isn’t available yet — PRTCAS is still registering the app with them."
      : "Couldn’t reach the accounting provider — please try again."),
    onSettled: () => setBusy(null),
  });

  return (
    <SubcontractorShell
      title="Accounting integrations"
      description="Sync your invoices to PRTCAS to your own accounting software — free for subcontractors."
    >
      <SectionState loading={status.isLoading} error={status.error} empty={null}>
        <div className="flex flex-col gap-3">
          {ACCOUNTING_PROVIDERS.map((p) => {
            const s = byProvider(p.id);
            const connected = !!s?.connected;
            return (
              <WorkspaceCard
                key={p.id}
                kicker={p.kicker}
                title={p.title}
                meta={[
                  "Your invoices to PRTCAS post as draft sales invoices (customer: PRTCAS) once PRTCAS has priced every visit on them. Remittances and the 18% retention aren’t posted — record them from your bank feed.",
                  connected && s?.org_name ? `Organisation: ${s.org_name}.` : null,
                  connected && s?.last_sync_at ? `Last synced ${new Date(s.last_sync_at).toLocaleDateString("en-AU")}.` : null,
                  s?.last_error ? `Last error: ${s.last_error}` : null,
                ].filter(Boolean).join(" ")}
                tag={connected ? "Connected" : "Not connected"}
                tone={connected ? "accent" : "neutral"}
                actions={connected ? (
                  <>
                    <Button variant="outline" className="min-h-[42px]" disabled={busy !== null} onClick={() => run.mutate({ fn: "accounting-sync", provider: p.id })}>
                      {busy === `accounting-sync:${p.id}` ? "Syncing…" : "Sync now"}
                    </Button>
                    <Button variant="outline" className="min-h-[42px]" disabled={busy !== null} onClick={() => run.mutate({ fn: "accounting-disconnect", provider: p.id })}>Disconnect</Button>
                  </>
                ) : (
                  <Button className="min-h-[42px]" disabled={busy !== null} onClick={() => run.mutate({ fn: "accounting-connect", provider: p.id })}>
                    {busy === `accounting-connect:${p.id}` ? "Connecting…" : "Connect"}
                  </Button>
                )}
              />
            );
          })}
        </div>
      </SectionState>
    </SubcontractorShell>
  );
}
