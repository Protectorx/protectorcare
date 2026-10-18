// Tenant billing — PRTCAS platform admin. Every tenant's billing lifecycle in one place: trial days
// left, the 10-day payment grace, locked workspaces, scheduled plan changes and billable workers —
// read from tenant_trial_status(), the function that drives each tenant's own banners. A platform
// admin can re-read every live Stripe subscription (billing/resync) after missed webhooks.
import { useMemo, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, Loading, StatCard, StatGrid, TabStrip, TableEmpty } from "@/components/admin/design";
import { QueryError } from "@/components/QueryError";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { edgeFunctionMessage } from "@/lib/edge-function-error";
import { planLabel, rpcMessage } from "@/lib/admin-design";
import { LIFECYCLE_LABEL, lifecycle, lifecycleDetail, type Lifecycle, type TenantBillingRow } from "@/lib/tenant-billing";

type Filter = "all" | "attention" | "trial" | "paid";
type Resync = { dry_run: boolean; checked: number; results: Array<{ tenant_id: string; was?: string; stripe?: string; changed?: boolean; error?: string }> };

const ATTENTION: Lifecycle[] = ["grace", "locked", "trial_ended", "trial_ending"];

export default function TenantBilling() {
  const { hasRole } = useAuth();
  const isPlatformAdmin = hasRole("platform_admin");
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>("attention");
  const [preview, setPreview] = useState<Resync | null>(null);

  const q = useQuery({
    queryKey: ["prtcas_tenant_billing"],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbRpc<TenantBillingRow[]>("prtcas_tenant_billing");
      if (error) throw new Error(rpcMessage(error.message));
      return data ?? [];
    },
  });
  const rows = useMemo(() => (q.data ?? []).map((r) => ({ ...r, lc: lifecycle(r.billing) })), [q.data]);
  const counts = useMemo(() => {
    const c: Record<Lifecycle, number> = { trial: 0, trial_ending: 0, grace: 0, locked: 0, trial_ended: 0, paid: 0, exempt: 0 };
    rows.forEach((r) => { c[r.lc] += 1; });
    return c;
  }, [rows]);
  const shown = rows.filter((r) => filter === "all" || (filter === "attention" ? ATTENTION.includes(r.lc)
    : filter === "trial" ? r.lc === "trial" || r.lc === "trial_ending" : r.lc === "paid" || r.lc === "grace"));

  const resync = useMutation({
    mutationFn: async (dryRun: boolean) => {
      const { data, error } = await supabase.functions.invoke("billing/resync", { body: { dry_run: dryRun } });
      if (error || (data as { error?: string } | null)?.error) throw new Error(await edgeFunctionMessage(error, data, "Stripe resync failed"));
      return data as Resync;
    },
    onSuccess: (r) => {
      if (r.dry_run) { setPreview(r); return; }
      const failed = r.results.filter((x) => x.error).length;
      if (failed) toast.error(`Resynced ${r.checked - failed} of ${r.checked} subscriptions — ${failed} failed (see the list).`);
      else toast.success(`Resynced ${r.checked} subscription${r.checked === 1 ? "" : "s"} from Stripe — audit-logged.`);
      setPreview(r);
      void qc.invalidateQueries({ queryKey: ["prtcas_tenant_billing"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const nameOf = (id: string) => rows.find((r) => r.tenant_id === id)?.tenant_name ?? id.slice(0, 8);

  return (
    <div className="space-y-5">
      <Helmet><title>Tenant billing — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Tenant billing"
        description="Trials, payment grace and locked workspaces across every tenant — the same state each tenant sees in its own banners."
        actions={isPlatformAdmin ? <>
          <Button variant="outline" disabled={resync.isPending} onClick={() => resync.mutate(true)}>Check Stripe (dry run)</Button>
          <Button disabled={resync.isPending} onClick={() => { if (window.confirm("Re-read every live Stripe subscription and resync plans and billing state now?")) resync.mutate(false); }}>Resync from Stripe</Button>
        </> : undefined}
      />
      {q.error ? <QueryError what="tenant billing" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} /> : q.isLoading ? <Loading /> : (
        <>
          <StatGrid>
            <StatCard k="In trial" v={counts.trial + counts.trial_ending} sub={`${counts.trial_ending} ending within 7 days`} />
            <StatCard k="Paying" v={counts.paid + counts.grace} sub={`${counts.grace} in payment grace`} />
            <StatCard k="Locked" v={counts.locked} sub="payment failed after grace" />
            <StatCard k="Trial ended" v={counts.trial_ended} sub="not activated — on the free workspace" />
          </StatGrid>
          <TabStrip<Filter> value={filter} onChange={setFilter} tabs={[
            { key: "attention", label: `Needs attention (${rows.filter((r) => ATTENTION.includes(r.lc)).length})` },
            { key: "trial", label: "Trials" }, { key: "paid", label: "Paying" }, { key: "all", label: `All (${rows.length})` },
          ]} />
          <DesignTable cols={["Tenant", "Plan", "Billing state", "Stripe", "Billable workers", "Scheduled change"]}
            empty={shown.length === 0 ? <TableEmpty>No tenants in this view.</TableEmpty> : null}>
            {shown.map((r) => (
              <tr key={r.tenant_id}>
                <td className="font-semibold">{r.tenant_name}{r.is_platform && <span className="ml-1 text-xs font-normal text-foreground/50">(PRTCAS)</span>}</td>
                <td>{planLabel(r.plan)}{r.billing_cycle ? <span className="block text-xs text-foreground/60">{r.billing_cycle}</span> : null}</td>
                <td>
                  <Tag tone={r.lc === "locked" || r.lc === "grace" ? "accent" : r.lc === "trial_ending" || r.lc === "trial_ended" ? "outline" : "neutral"}>{LIFECYCLE_LABEL[r.lc]}</Tag>
                  <span className="block text-xs text-foreground/60">{lifecycleDetail(r.billing)}</span>
                </td>
                <td>{r.stripe_linked ? (r.subscription_status ?? "—") : <span className="text-foreground/50">no card on file</span>}</td>
                <td className="tabular-nums">{r.billable_workers}{r.seats_synced_at ? <span className="block text-xs text-foreground/60">synced {new Date(r.seats_synced_at).toLocaleDateString("en-AU")}</span> : null}</td>
                <td>{r.pending_plan_code ? `${planLabel(r.pending_plan_code)}${r.pending_plan_effective_at ? ` on ${new Date(r.pending_plan_effective_at).toLocaleDateString("en-AU")}` : ""}` : "—"}</td>
              </tr>
            ))}
          </DesignTable>
        </>
      )}
      {preview && (
        <div className="border-2 border-border bg-card p-4 text-sm">
          <div className="text-[10px] uppercase tracking-[0.1em] text-primary">{preview.dry_run ? "Dry run — nothing changed" : "Resync result"}</div>
          <p className="mt-1">{preview.checked} live Stripe subscription{preview.checked === 1 ? "" : "s"} checked · {preview.results.filter((x) => x.changed).length} differ from our records · {preview.results.filter((x) => x.error).length} could not be read.</p>
          <ul className="mt-2 list-disc pl-5 text-xs">
            {preview.results.filter((x) => x.changed || x.error).map((x) => (
              <li key={x.tenant_id}>{nameOf(x.tenant_id)}: {x.error ? `error — ${x.error}` : `ours ${x.was ?? "—"} → Stripe ${x.stripe ?? "—"}`}</li>
            ))}
          </ul>
          <button type="button" className="mt-2 text-xs underline" onClick={() => setPreview(null)}>Dismiss</button>
        </div>
      )}
      {!isPlatformAdmin && <p className="text-xs text-foreground/60">Resyncing from Stripe is limited to platform admins.</p>}
    </div>
  );
}
