import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { approveCoordinationBilling, coordinationBillingError, listCoordinationDrafts, voidCoordinationDraft, type CoordinationDraft } from "@/lib/coordination-billing";
import { Button } from "@/components/ui/button";
import { Loader2, RefreshCw, ClipboardCheck, Banknote } from "lucide-react";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import BillingRuns from "@/components/finance/BillingOps";
import ClaimDeadlinesPanel from "@/components/finance/ClaimDeadlinesPanel";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import { Tier2StepUp, useTier2Policy } from "@/components/admin/Tier2StepUp";
import { remittancePayStep, rpcMessage } from "@/lib/admin-design";

/**
 * Staff billing operations (manager+):
 *  - F3.2: approve DRAFT coordination (0106) billing entries → invoice + Coordination-bucket debit.
 *  - F7.2: mark subcontractor remittances (82/18 — flat 18% platform fee) as paid. Paying always needs
 *    an MFA-verified session and a Tier 2 user of the remittance's own tenant (20261002050300). With the
 *    Tier 2 dual-factor override on (20261002050000) it is two steps: one Tier 2 user requests the
 *    payment, a DIFFERENT Tier 2 user pays it. The RPCs enforce it; this mirrors it.
 */
type CoordEntry = CoordinationDraft;
interface Remittance {
  id: string; tenant_id: string; provider_id: string; gross_amount: number; platform_fee_amount: number;
  remittance_amount: number; platform_fee_pct: number; status: string; created_at: string;
  /** original | reversal (negative: recover or net off) | rebill — see migration 20260929090200. */
  entry_kind?: string | null; adjustment_reason?: string | null; shift_id?: string | null;
  payment_requested_by?: string | null; payment_requested_by_name?: string | null; payment_requested_at?: string | null;
  clients?: { name: string } | null;
}

const money = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n));
const shortId = (id: string) => id.slice(0, 8);

export default function BillingOps() {
  const qc = useQueryClient();
  const { user, tenant, aal } = useAuth();
  const tenantId = tenant?.id;
  const userId = user?.id;
  const [confirm, setConfirm] = useState<
    | { kind: "bill"; entry: CoordEntry }
    | { kind: "release"; remit: Remittance }
    | { kind: "paid"; remit: Remittance }
    | { kind: "request"; remit: Remittance }
    | null
  >(null);

  const coord = useQuery({
    queryKey: ["coord-billing-drafts"],
    meta: { errorInline: true },
    // The server's quote for each draft (SEC11): what Approve bills, or why it cannot be billed.
    queryFn: listCoordinationDrafts,
  });

  const remit = useQuery({
    queryKey: ["provider-remittances"],
    meta: { errorInline: true },
    queryFn: async (): Promise<Remittance[]> => {
      const { data, error } = await dbUntyped
        .from("provider_remittances")
        .select("id, tenant_id, provider_id, shift_id, gross_amount, platform_fee_amount, remittance_amount, platform_fee_pct, status, created_at, entry_kind, adjustment_reason, payment_requested_by, payment_requested_by_name, payment_requested_at, clients(name)")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return (data ?? []) as Remittance[];
    },
  });

  // One server call (SEC11): it works the hours out again from the recorded time and writes the invoice, budget
  // debit and claim draft together, or nothing.
  const approve = useMutation({
    mutationFn: async (entry: CoordEntry) => {
      const res = await approveCoordinationBilling(entry.id, entry.total == null ? null : Number(entry.total));
      if (!res.ok || !res.result) throw new Error(res.error);
      return res.result;
    },
    onSuccess: (r) => {
      toast.success(`Coordination time billed: ${r.invoice_number}, ${money(r.total)}. ${
        r.claim_route === "ndia_claim" ? "An NDIS claim draft was made."
          : r.claim_route === "not_ndia_managed" ? "No NDIS claim: the participant's plan is not NDIA-managed, so the invoice is the bill."
            : "No NDIS claim was drafted: this organisation does not lodge its own NDIS claims."}${r.budget_debited ? "" : " The participant has no Coordination budget to debit."}`);
      qc.invalidateQueries({ queryKey: ["coord-billing-drafts"] });
    },
    onError: (e: unknown) => {
      toast.error(`Couldn't bill: ${(e as Error)?.message}`);
      qc.invalidateQueries({ queryKey: ["coord-billing-drafts"] });
    },
  });

  // Setting aside a draft that cannot or should not be billed (SEC11): a reason is required and audited.
  const [voiding, setVoiding] = useState<CoordEntry | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const voidDraft = useMutation({
    mutationFn: async ({ entry, reason }: { entry: CoordEntry; reason: string }) => {
      const res = await voidCoordinationDraft(entry.id, reason);
      if (!res.ok) throw new Error(res.error);
    },
    onSuccess: () => { toast.success("Draft set aside"); qc.invalidateQueries({ queryKey: ["coord-billing-drafts"] }); },
    onError: (e: unknown) => toast.error(`Couldn't void: ${(e as Error)?.message}`),
  });

  const policy = useTier2Policy();
  const dual = policy.data?.dual_factor === true;
  // Requesting and paying need MFA in both modes; the RPCs refuse an aal1 session (20261002050300).
  const mfaOk = aal?.current === "aal2";

  const markPaid = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await dbRpc<string>("mark_remittance_paid", { _remittance_id: id });
      if (error) throw new Error(rpcMessage(error.message));
      if (data !== "paid") throw new Error(`unexpected result: ${data ?? "none"}`);
    },
    onSuccess: () => { toast.success("Remittance marked paid"); qc.invalidateQueries({ queryKey: ["provider-remittances"] }); },
    onError: (e: unknown) => toast.error(`Couldn't mark paid: ${(e as { message?: string })?.message ?? "unknown error"}`),
  });

  const requestPay = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await dbRpc<string>("request_remittance_payment", { _remittance_id: id });
      if (error) throw new Error(rpcMessage(error.message));
      return data;
    },
    onSuccess: (st) => {
      toast.success(st === "paid" ? "Already paid." : "Payment requested — a second Tier 2 approver with MFA must now pay it.");
      qc.invalidateQueries({ queryKey: ["provider-remittances"] });
    },
    onError: (e: unknown) => toast.error(`Couldn't request payment: ${(e as { message?: string })?.message ?? "unknown error"}`),
  });

  const withdraw = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await dbRpc<string>("cancel_remittance_payment_request", { _remittance_id: id });
      if (error) throw new Error(rpcMessage(error.message));
      return data;
    },
    onSuccess: (st) => {
      toast.success(st === "cancelled" ? "Payment request withdrawn." : "There was no open request to withdraw.");
      qc.invalidateQueries({ queryKey: ["provider-remittances"] });
    },
    onError: (e: unknown) => toast.error(`Couldn't withdraw: ${(e as { message?: string })?.message ?? "unknown error"}`),
  });

  const release = useMutation({
    mutationFn: async (providerId: string) => {
      const { data, error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: number | null; error: unknown }>)(
        "release_contractor_faults", { _provider: providerId, _note: "released from Billing Ops" });
      if (error) throw error;
      return data ?? 0;
    },
    onSuccess: (n) => {
      toast.success(`Holds released (${n} compliance fault${n === 1 ? "" : "s"} resolved) — remittances returned to pending`);
      qc.invalidateQueries({ queryKey: ["provider-remittances"] });
    },
    onError: (e: unknown) => toast.error(`Couldn't release holds: ${(e as { message?: string })?.message ?? "unknown error"}`),
  });

  // 'superseded' rows were replaced by a later adjustment of the same shift before anything was paid:
  // nothing is payable or recoverable on them (see 20260929090600).
  const pendingRemit = useMemo(() => (remit.data ?? []).filter((r) => r.status !== "paid" && r.status !== "superseded"), [remit.data]);
  // A shift whose remittance was adjusted settles as ONE net amount across its open rows
  // (mark_remittance_paid, 20260929090600). Show that net, not the clicked row's amount.
  const adjustedNet = (r: Remittance): number | null => {
    if (!r.shift_id) return null;
    const open = pendingRemit.filter((x) => x.shift_id === r.shift_id && x.status !== "held");
    if (!open.some((x) => x.entry_kind && x.entry_kind !== "original")) return null;
    return Math.round(open.reduce((sum, x) => sum + Number(x.remittance_amount), 0) * 100) / 100;
  };

  return (
    <div className="space-y-10">
      {/* Desktop design → Billing Ops: runs across funding types */}
      <section className="space-y-4">
        <ModuleHeader title="Billing Ops" description="Billing runs across funding types — claims, statements and invoices." />
        <BillingRuns hideHeading />
      </section>

      {/* C03: NDIS supports delivered but not yet claimed, against the 90-day claiming timeframe */}
      <ClaimDeadlinesPanel />

      {/* F3.2 — coordination drafts */}
      <section>
        <ModuleHeader
          as="h2"
          icon={ClipboardCheck}
          title="Coordination billing"
          description={`Draft 0106 "Coordination of Supports" time, timed and priced by the server. Approve to invoice and debit the participant's Coordination budget.`}
          actions={
            <Button variant="outline" size="sm" onClick={() => coord.refetch()} disabled={coord.isFetching}>
              <RefreshCw className={`h-4 w-4 ${coord.isFetching ? "animate-spin" : ""}`} /> Refresh
            </Button>
          }
        />
        {coord.isLoading ? <div className="mt-8 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
          : coord.isError ? <p className="mt-6 rounded-lg border border-destructive/30 bg-destructive/10 p-6 text-center text-sm text-destructive">Couldn't load coordination billing: {(coord.error as Error)?.message}</p>
          : (coord.data ?? []).length === 0 ? <p className="mt-6 rounded-lg border border-border bg-secondary/30 p-8 text-center text-sm text-muted-foreground">No draft coordination time to bill.</p>
          : (
            <ul className="mt-6 space-y-3">
              {coord.data!.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-card p-4">
                  <span className="font-medium">{e.client_name ?? `Client ${shortId(e.client_id)}`}</span>
                  {e.billable ? (
                    <>
                      <span className="text-sm text-muted-foreground">{e.duration_minutes ?? 0} min ({e.hours} h) on {e.service_date}{e.recorded_by_name ? ` · ${e.recorded_by_name}` : ""}</span>
                      <span className="rounded bg-secondary px-2 py-0.5 text-xs font-medium">{money(e.total)}</span>
                    </>
                  ) : (
                    <span className="text-sm text-destructive">{coordinationBillingError(e.reason ?? undefined)}</span>
                  )}
                  <span className="ml-auto flex gap-2">
                    <Button size="sm" variant="outline" disabled={voidDraft.isPending} onClick={() => { setVoidReason(""); setVoiding(e); }}>Void</Button>
                    <Button size="sm" disabled={approve.isPending || !e.billable} onClick={() => setConfirm({ kind: "bill", entry: e })}>
                      {e.billable ? "Approve & bill" : "Cannot bill"}
                    </Button>
                  </span>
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
          : remit.isError ? <p className="mt-6 rounded-lg border border-destructive/30 bg-destructive/10 p-6 text-center text-sm text-destructive">Couldn't load remittances: {(remit.error as Error)?.message}</p>
          : policy.isError ? <p className="mt-6 rounded-lg border border-destructive/30 bg-destructive/10 p-6 text-center text-sm text-destructive">Couldn't load the payment approval policy, so payments are unavailable: {(policy.error as Error)?.message}</p>
          : policy.isLoading ? <div className="mt-8 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
          : pendingRemit.length === 0 ? <p className="mt-6 rounded-lg border border-border bg-secondary/30 p-8 text-center text-sm text-muted-foreground">No remittances awaiting payment.</p>
          : (
            <>
            <div className="mt-4 space-y-1">
              <p className="text-xs text-muted-foreground">
                {dual
                  ? "Tier 2 dual approval is on: one Tier 2 user requests each payment, a different Tier 2 user pays it — both with MFA."
                  : "Paying a remittance needs MFA. Tier 2 dual approval is off, so one Tier 2 user can pay it."}
              </p>
              <Tier2StepUp action={dual ? "Requesting or approving a remittance payment" : "Paying a remittance"} />
            </div>
            <ul className="mt-6 space-y-3">
              {pendingRemit.map((r) => {
                const step = remittancePayStep({ dual, requestedBy: r.payment_requested_by, me: userId });
                const verb = r.entry_kind === "reversal" ? "recovery" : "payment";
                // Only Tier 2 of the remittance's own tenant may request, pay or withdraw (20261002050300).
                // RLS already limits the list to this tenant; this keeps the buttons honest if that changes.
                const ownTenant = !!tenantId && r.tenant_id === tenantId;
                return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-card p-4">
                  <span className="font-medium">Provider {shortId(r.provider_id)}</span>
                  <span className="text-sm text-muted-foreground">{r.clients?.name ?? ""}</span>
                  <span className="text-xs text-muted-foreground">gross {money(r.gross_amount)} · fee {r.platform_fee_pct}% {money(r.platform_fee_amount)}</span>
                  {r.entry_kind === "reversal" ? (
                    <span className="rounded bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-emphasis" title={r.adjustment_reason ?? undefined}>
                      reversal {money(r.remittance_amount)}: recover from, or net off against, this provider{r.adjustment_reason ? ` (${r.adjustment_reason})` : ""}
                    </span>
                  ) : (
                    <span className="rounded bg-success/15 px-2 py-0.5 text-xs font-medium text-success">
                      remit {money(r.remittance_amount)}{r.entry_kind === "rebill" ? ` · re-posted${r.adjustment_reason ? ` (${r.adjustment_reason})` : ""}` : ""}
                    </span>
                  )}
                  {r.status === "held" && <span className="rounded bg-destructive/15 px-2 py-0.5 text-xs font-medium text-destructive">on hold</span>}
                  {r.status !== "held" && r.payment_requested_by && (
                    <span className="rounded bg-secondary px-2 py-0.5 text-xs">
                      {verb} requested by {step === "awaiting_other" ? "you" : (r.payment_requested_by_name ?? "a Tier 2 user")}
                      {r.payment_requested_at ? ` · ${new Date(r.payment_requested_at).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}
                      {" · awaiting second approver"}
                    </span>
                  )}
                  {!ownTenant ? (
                    <span className="ml-auto text-xs text-muted-foreground">Read-only: another tenant&apos;s remittance</span>
                  ) : r.status === "held" ? (
                    <Button className="ml-auto" size="sm" variant="outline" disabled={release.isPending} onClick={() => setConfirm({ kind: "release", remit: r })}>Release holds</Button>
                  ) : step === "request" ? (
                    <Button className="ml-auto" size="sm" variant="outline" disabled={requestPay.isPending || !mfaOk} title={mfaOk ? undefined : "Verify with MFA first"} onClick={() => setConfirm({ kind: "request", remit: r })}>{r.entry_kind === "reversal" ? "Request recovery sign-off" : "Request payment"}</Button>
                  ) : step === "awaiting_other" ? (
                    <div className="ml-auto flex items-center gap-2">
                      <Button size="sm" variant="outline" disabled title="A different Tier 2 approver must pay it">Waiting for a second approver</Button>
                      <Button size="sm" variant="ghost" disabled={withdraw.isPending} onClick={() => withdraw.mutate(r.id)}>Withdraw</Button>
                    </div>
                  ) : (
                    <Button className="ml-auto" size="sm" variant="outline" disabled={markPaid.isPending || !mfaOk} title={mfaOk ? undefined : "Verify with MFA first"} onClick={() => setConfirm({ kind: "paid", remit: r })}>
                      {step === "approve" ? (r.entry_kind === "reversal" ? "Approve & mark recovered" : "Approve & mark paid") : (r.entry_kind === "reversal" ? "Mark recovered" : "Mark paid")}
                    </Button>
                  )}
                </li>
                );
              })}
            </ul>
            </>
          )}
      </section>

      <ConfirmActionDialog
        open={!!voiding}
        onOpenChange={(o) => { if (!o) setVoiding(null); }}
        title="Void this coordination draft?"
        description={voiding ? (
          <>
            <p>{voiding.client_name ?? "Participant"}: this draft is set aside and never billed. The reason is kept in the audit log.</p>
            <label className="block text-sm font-medium text-foreground" htmlFor="coord-void-reason">Reason</label>
            <textarea id="coord-void-reason" className="w-full rounded-md border border-input bg-background p-2 text-sm"
              rows={2} value={voidReason} onChange={(ev) => setVoidReason(ev.target.value)} />
          </>
        ) : null}
        confirmLabel="Void draft"
        destructive
        onConfirm={() => { if (voiding) voidDraft.mutate({ entry: voiding, reason: voidReason }); setVoiding(null); }}
      />

      <ConfirmActionDialog
        open={!!confirm}
        onOpenChange={(o) => { if (!o) setConfirm(null); }}
        title={confirm?.kind === "bill" ? "Bill this coordination time?" : confirm?.kind === "release" ? "Release this provider's compliance holds?" : confirm?.kind === "request" ? "Request this payment?" : "Mark this remittance as paid?"}
        description={
          confirm?.kind === "bill" ? (
            <p>{confirm.entry.client_name ?? "Participant"}: {confirm.entry.hours} h of Support Coordination (07_002_0106_8_3) on {confirm.entry.service_date} for <strong>{money(confirm.entry.total)}</strong>. The server works the hours out again from the recorded time and prices them at the NDIS price limit on the day, then creates the invoice, debits the participant's Coordination budget and, for an NDIA-managed participant, drafts the NDIS claim, all together. If the amount differs from this one, nothing is billed.</p>
          ) : confirm?.kind === "release" ? (
            <p>Provider {shortId(confirm.remit.provider_id)}: all open compliance faults are marked resolved and every held remittance returns to pending, where it can be paid. Only do this once the faults have genuinely been dealt with.</p>
          ) : confirm?.kind === "request" ? (
            <p>
              {adjustedNet(confirm.remit) !== null
                ? <>This shift&apos;s remittance was adjusted; the request covers its net <strong>{money(adjustedNet(confirm.remit) ?? 0)}</strong> across all open rows.</>
                : <>Request {confirm.remit.entry_kind === "reversal" ? "sign-off of the recovery of" : "payment of"} <strong>{money(Math.abs(Number(confirm.remit.remittance_amount)))}</strong> to provider {shortId(confirm.remit.provider_id)}.</>}
              {" "}A different Tier 2 approver must then approve it with MFA before it is recorded as paid. If the shift is adjusted again, the request lapses and has to be made again.
            </p>
          ) : confirm?.kind === "paid" ? (
            adjustedNet(confirm.remit) !== null ? (
              (adjustedNet(confirm.remit) ?? 0) >= 0 ? (
                <p>This shift&apos;s remittance was adjusted, so all its open rows settle together. Record that the net <strong>{money(adjustedNet(confirm.remit) ?? 0)}</strong> has been transferred to provider {shortId(confirm.remit.provider_id)}. Only confirm after the transfer has been made.</p>
              ) : (
                <p>This shift&apos;s remittance was adjusted, so all its open rows settle together. Record that the net <strong>{money(Math.abs(adjustedNet(confirm.remit) ?? 0))}</strong> has been recovered from provider {shortId(confirm.remit.provider_id)}, or netted off against a payment to them. Only confirm once it has actually been recovered.</p>
              )
            ) : confirm.remit.entry_kind === "reversal" ? (
              <p>Record that <strong>{money(Math.abs(Number(confirm.remit.remittance_amount)))}</strong> has been recovered from provider {shortId(confirm.remit.provider_id)}, or netted off against a payment to them. Only confirm once it has actually been recovered.</p>
            ) : (
              <p>Record that <strong>{money(confirm.remit.remittance_amount)}</strong> has been transferred to provider {shortId(confirm.remit.provider_id)} (gross {money(confirm.remit.gross_amount)}, fee {money(confirm.remit.platform_fee_amount)}). Only confirm after the transfer has been made.</p>
            )
          ) : null
        }
        confirmLabel={confirm?.kind === "bill" ? "Yes, bill it" : confirm?.kind === "release" ? "Yes, release holds" : confirm?.kind === "request" ? "Yes, request it" : "Yes, mark paid"}
        onConfirm={() => {
          if (!confirm) return;
          if (confirm.kind === "bill") approve.mutate(confirm.entry);
          else if (confirm.kind === "release") release.mutate(confirm.remit.provider_id);
          else if (confirm.kind === "request") requestPay.mutate(confirm.remit.id);
          else markPaid.mutate(confirm.remit.id);
          setConfirm(null);
        }}
      />
    </div>
  );
}
