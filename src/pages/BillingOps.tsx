import { useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { approveCoordinationBilling } from "@/lib/coordination-billing";
import { Button } from "@/components/ui/button";
import { Loader2, RefreshCw, ClipboardCheck, Banknote } from "lucide-react";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import BillingRuns from "@/components/finance/BillingOps";

/**
 * Staff billing operations (manager+):
 *  - F3.2: approve DRAFT coordination (0106) billing entries → invoice + Coordination-bucket debit.
 *  - F7.2: mark subcontractor remittances (82/18 — flat 18% platform fee) as paid.
 */
interface CoordEntry {
  id: string; client_id: string; duration_minutes: number | null; unit_price: number | null;
  total_amount: number | null; support_item_number: string | null; status: string; created_at: string;
  clients?: { name: string } | null;
}
interface Remittance {
  id: string; provider_id: string; gross_amount: number; platform_fee_amount: number;
  remittance_amount: number; platform_fee_pct: number; status: string; created_at: string;
  clients?: { name: string } | null;
}

const money = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n));
const shortId = (id: string) => id.slice(0, 8);

export default function BillingOps() {
  const qc = useQueryClient();
  const { user, tenant } = useAuth();
  const tenantId = tenant?.id;
  const userId = user?.id;

  const coord = useQuery({
    queryKey: ["coord-billing-drafts"],
    queryFn: async (): Promise<CoordEntry[]> => {
      const { data, error } = await dbUntyped
        .from("coordinator_billing_entries")
        .select("id, client_id, duration_minutes, unit_price, total_amount, support_item_number, status, created_at, clients(name)")
        .eq("status", "draft")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return (data ?? []) as CoordEntry[];
    },
  });

  const remit = useQuery({
    queryKey: ["provider-remittances"],
    queryFn: async (): Promise<Remittance[]> => {
      const { data, error } = await dbUntyped
        .from("provider_remittances")
        .select("id, provider_id, gross_amount, platform_fee_amount, remittance_amount, platform_fee_pct, status, created_at, clients(name)")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return (data ?? []) as Remittance[];
    },
  });

  const approve = useMutation({
    mutationFn: async (id: string) => {
      if (!tenantId || !userId) throw new Error("no session");
      const res = await approveCoordinationBilling(id, tenantId, userId);
      if (!res.ok) throw new Error(res.error || "failed");
    },
    onSuccess: () => { toast.success("Coordination time billed"); qc.invalidateQueries({ queryKey: ["coord-billing-drafts"] }); },
    onError: (e: unknown) => toast.error(`Couldn't bill: ${(e as Error)?.message === "unpriced" ? "no rate on entry" : (e as Error)?.message}`),
  });

  const markPaid = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ error: unknown }>)(
        "mark_remittance_paid", { _remittance_id: id });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Remittance marked paid"); qc.invalidateQueries({ queryKey: ["provider-remittances"] }); },
    onError: () => toast.error("Couldn't mark paid — check permissions."),
  });

  const release = useMutation({
    mutationFn: async (providerId: string) => {
      const { error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ error: unknown }>)(
        "release_contractor_faults", { _provider: providerId, _note: "released from Billing Ops" });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Holds released — remittances returned to pending"); qc.invalidateQueries({ queryKey: ["provider-remittances"] }); },
    onError: () => toast.error("Couldn't release holds — check permissions."),
  });

  const pendingRemit = useMemo(() => (remit.data ?? []).filter((r) => r.status !== "paid"), [remit.data]);

  return (
    <div className="space-y-10">
      {/* Desktop design → Billing Ops: runs across funding types */}
      <section className="space-y-4">
        <ModuleHeader title="Billing Ops" description="Billing runs across funding types — claims, statements and invoices." />
        <BillingRuns hideHeading />
      </section>

      {/* F3.2 — coordination drafts */}
      <section>
        <ModuleHeader
          as="h2"
          icon={ClipboardCheck}
          title="Coordination billing"
          description={`Draft 0106 "Coordination of Supports" time. Approve to invoice + debit the participant's Coordination budget.`}
          actions={
            <Button variant="outline" size="sm" onClick={() => coord.refetch()} disabled={coord.isFetching}>
              <RefreshCw className={`h-4 w-4 ${coord.isFetching ? "animate-spin" : ""}`} /> Refresh
            </Button>
          }
        />
        {coord.isLoading ? <div className="mt-8 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
          : (coord.data ?? []).length === 0 ? <p className="mt-6 rounded-lg border border-border bg-secondary/30 p-8 text-center text-sm text-muted-foreground">No draft coordination time to bill.</p>
          : (
            <ul className="mt-6 space-y-3">
              {coord.data!.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-card p-4">
                  <span className="font-medium">{e.clients?.name ?? `Client ${shortId(e.client_id)}`}</span>
                  <span className="text-sm text-muted-foreground">{e.duration_minutes ?? 0} min · {e.support_item_number}</span>
                  <span className="rounded bg-secondary px-2 py-0.5 text-xs font-medium">{money(e.total_amount)}</span>
                  <Button className="ml-auto" size="sm" disabled={approve.isPending || !(Number(e.total_amount) > 0)} onClick={() => approve.mutate(e.id)}>
                    {Number(e.total_amount) > 0 ? "Approve & bill" : "No rate"}
                  </Button>
                </li>
              ))}
            </ul>
          )}
      </section>

      {/* F7.2 — subcontractor remittances */}
      <section>
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-2xl font-bold tracking-tight"><Banknote className="h-6 w-6 text-primary" /> Subcontractor remittances</h2>
            <p className="mt-1 text-sm text-muted-foreground">Umbrella split: PRTCAS retains the platform fee, remits the balance to the subcontractor (fee % shown per row). Mark paid once remitted.</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => remit.refetch()} disabled={remit.isFetching}>
            <RefreshCw className={`h-4 w-4 ${remit.isFetching ? "animate-spin" : ""}`} /> Refresh
          </Button>
        </div>
        {remit.isLoading ? <div className="mt-8 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
          : pendingRemit.length === 0 ? <p className="mt-6 rounded-lg border border-border bg-secondary/30 p-8 text-center text-sm text-muted-foreground">No remittances awaiting payment.</p>
          : (
            <ul className="mt-6 space-y-3">
              {pendingRemit.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-card p-4">
                  <span className="font-medium">Provider {shortId(r.provider_id)}</span>
                  <span className="text-sm text-muted-foreground">{r.clients?.name ?? ""}</span>
                  <span className="text-xs text-muted-foreground">gross {money(r.gross_amount)} · fee {r.platform_fee_pct}% {money(r.platform_fee_amount)}</span>
                  <span className="rounded bg-success/15 px-2 py-0.5 text-xs font-medium text-success">remit {money(r.remittance_amount)}</span>
                  {r.status === "held" && <span className="rounded bg-destructive/15 px-2 py-0.5 text-xs font-medium text-destructive">on hold</span>}
                  {r.status === "held" ? (
                    <Button className="ml-auto" size="sm" variant="outline" disabled={release.isPending} onClick={() => release.mutate(r.provider_id)}>Release holds</Button>
                  ) : (
                    <Button className="ml-auto" size="sm" variant="outline" disabled={markPaid.isPending} onClick={() => markPaid.mutate(r.id)}>Mark paid</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
      </section>
    </div>
  );
}
