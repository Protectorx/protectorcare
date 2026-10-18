import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { supabase } from "@/integrations/supabase/client";
import {
  ACCOUNTING_PROVIDERS, accountingItemLabel, useAccountingStatus, useAccountingSyncItems, useAccountMapping, useSaveAccountMapping,
} from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";
import { AUD, syncOutcome, type SyncResult } from "./format";

// Accounting integrations for the subcontractor's own books, through the same connect / sync /
// disconnect routes of the `accounting` edge function every tenant uses (one connection per
// provider, tokens server-side).
async function invoke(fn: string, provider: string) {
  const { data, error } = await supabase.functions.invoke(fn, { body: { provider } });
  if (error) {
    const status = (error as { context?: { status?: number } }).context?.status;
    throw new Error(status === 503 ? "not_configured" : error.message || "error");
  }
  return data as SyncResult | null;
}

const PROVIDER_ACCOUNT_HINT: Record<string, string> = {
  xero: "Xero account code (e.g. 090) or AccountID. The bank account needs a code in Xero, or use its AccountID.",
  quickbooks: "QuickBooks account number or exact account name.",
  myob: "MYOB account ID as shown in your chart of accounts (e.g. 1-1110).",
};

function MappingForm({ provider }: { provider: string }) {
  const mapping = useAccountMapping(provider, true);
  const save = useSaveAccountMapping();
  const [bank, setBank] = useState("");
  const [retention, setRetention] = useState("");
  useEffect(() => {
    setBank(mapping.data?.bank_account ?? "");
    setRetention(mapping.data?.retention_account ?? "");
  }, [mapping.data]);
  if (mapping.isLoading) return <p className="text-sm text-muted-foreground">Loading accounts…</p>;
  if (mapping.error) return <p className="text-sm text-destructive">Couldn’t load your account choices. Please try again shortly.</p>;
  return (
    <form
      className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
      onSubmit={(e) => { e.preventDefault(); save.mutate({ provider, bank, retention }); }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={`bank-${provider}`}>Bank account PRTCAS pays into</Label>
        <Input id={`bank-${provider}`} value={bank} maxLength={80} onChange={(e) => setBank(e.target.value)} placeholder="e.g. 090" />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`ret-${provider}`}>Expense account for the 18% retention</Label>
        <Input id={`ret-${provider}`} value={retention} maxLength={80} onChange={(e) => setRetention(e.target.value)} placeholder="e.g. 404" />
      </div>
      <Button type="submit" variant="outline" className="min-h-[42px]" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save accounts"}</Button>
      <p className="text-xs text-muted-foreground sm:col-span-3">{PROVIDER_ACCOUNT_HINT[provider]} Nothing is posted until both are set.</p>
    </form>
  );
}

function SyncItems({ provider }: { provider: string }) {
  const items = useAccountingSyncItems(provider, true);
  const rows = items.data ?? [];
  return (
    <SectionState loading={items.isLoading} error={items.error} empty={rows.length === 0 ? "Nothing to sync yet. Submitted invoices and PRTCAS remittances appear here." : null}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Item</TableHead>
            <TableHead>Date</TableHead>
            <TableHead>Amount</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const st = accountingItemLabel(r.status);
            return (
              <TableRow key={`${r.kind}:${r.item_id}`}>
                <TableCell className="text-[13px]">{r.kind === "invoice" ? `Invoice ${r.reference}` : `Remittance · ${r.reference}`}</TableCell>
                <TableCell className="text-[13px]">{r.item_date ? new Date(r.item_date).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "—"}</TableCell>
                <TableCell className="text-[13px] tabular-nums">
                  {r.amount == null ? "—" : AUD(r.amount)}
                  {r.kind === "remittance" && r.retention != null ? <span className="text-muted-foreground"> + {AUD(r.retention)} retained</span> : null}
                </TableCell>
                <TableCell className="text-[13px]">
                  <span className={st.tone === "ok" ? "text-emerald-700 dark:text-emerald-400" : st.tone === "bad" ? "text-destructive" : "text-muted-foreground"}>{st.label}</span>
                  {r.detail ? <span className="block text-xs text-muted-foreground">{r.detail}</span> : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </SectionState>
  );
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
    mutationFn: async ({ fn, provider }: { fn: "accounting/connect" | "accounting/sync" | "accounting/disconnect"; provider: string }) => {
      setBusy(`${fn}:${provider}`);
      return { fn, provider, data: await invoke(fn, provider) };
    },
    onSuccess: ({ fn, data, provider }) => {
      if (fn === "accounting/connect" && data?.authorizeUrl) { window.location.href = data.authorizeUrl; return; }
      if (fn === "accounting/sync") {
        const o = syncOutcome(data);
        if (o.kind === "success") toast.success(o.text); else toast.warning(o.text);
        qc.invalidateQueries({ queryKey: ["accounting_sync_items", provider] });
      }
      if (fn === "accounting/disconnect") toast.success("Disconnected — posting stops; history kept");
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
              <div key={p.id} className="flex flex-col gap-3">
              <WorkspaceCard
                kicker={p.kicker}
                title={p.title}
                meta={[
                  "Your invoices to PRTCAS post as sales invoices (customer: PRTCAS) once PRTCAS has priced every visit on them. When PRTCAS pays, the payment posts against the invoice and the 18% retention posts as a credit to your fee account, so the invoice closes at its full value.",
                  connected && s?.org_name ? `Organisation: ${s.org_name}.` : null,
                  connected && s?.last_sync_at ? `Last synced ${new Date(s.last_sync_at).toLocaleDateString("en-AU")}.` : null,
                  s?.last_error ? `Last error: ${s.last_error}` : null,
                ].filter(Boolean).join(" ")}
                tag={connected ? "Connected" : "Not connected"}
                tone={connected ? "accent" : "neutral"}
                actions={connected ? (
                  <>
                    <Button variant="outline" className="min-h-[42px]" disabled={busy !== null} onClick={() => run.mutate({ fn: "accounting/sync", provider: p.id })}>
                      {busy === `accounting/sync:${p.id}` ? "Syncing…" : "Sync now"}
                    </Button>
                    <Button variant="outline" className="min-h-[42px]" disabled={busy !== null} onClick={() => run.mutate({ fn: "accounting/disconnect", provider: p.id })}>Disconnect</Button>
                  </>
                ) : (
                  <Button className="min-h-[42px]" disabled={busy !== null} onClick={() => run.mutate({ fn: "accounting/connect", provider: p.id })}>
                    {busy === `accounting/connect:${p.id}` ? "Connecting…" : "Connect"}
                  </Button>
                )}
              />
              {connected ? (
                <div className="flex flex-col gap-4 rounded-md border p-4">
                  <MappingForm provider={p.id} />
                  <SyncItems provider={p.id} />
                </div>
              ) : null}
              </div>
            );
          })}
        </div>
      </SectionState>
    </SubcontractorShell>
  );
}
