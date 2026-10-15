import { useMemo, useState } from "react";
import { QueryError } from "@/components/QueryError";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Helmet } from "react-helmet-async";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Check, X } from "lucide-react";
import { toast } from "sonner";
import { buildFeeSchedule, resolveUmbrellaFee } from "@/lib/umbrella-fee";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, TableEmpty } from "@/components/admin/design";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import { Link } from "react-router-dom";
import { Tier2StepUp, useTier2Policy } from "@/components/admin/Tier2StepUp";
import { rpcMessage } from "@/lib/admin-design";

// Flat shape returned by the get_subcontractor_review_claims RPC (the PostgREST embed it
// replaced 400'd — subcontractor_shift_claims has no FKs to clients/business_entities).
type Claim = {
  id: string; participant_id: string; entity_id: string; shift_date: string | null; hours: number | null;
  service_type: string | null; status: string; created_at: string;
  participant_name: string | null; is_complex: boolean | null;
  entity_legal_name: string | null; entity_trading_name: string | null;
};

// Reviewer-selectable fee tiers (mirror-client delivery shifts carry no service_type, so the
// default would otherwise always resolve to "direct" 17% — under-charging SIL/sleepover/group).
const TIER_OPTIONS = ["direct", "sil", "sleepover", "group", "coordination"] as const;

const AUD = (n: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(n || 0);

/** PRTCAS review queue for subcontractor-delivered shifts. PRTCAS is the registered provider of record:
 *  it reviews each staged delivery, authorises it (which creates the provider remittance at gross minus
 *  the tiered umbrella fee) and then claims NDIS, or rejects it. */
export default function SubcontractorClaims() {
  const { tenant, roles, aal } = useAuth();
  const qc = useQueryClient();
  const [reviewing, setReviewing] = useState<Claim | null>(null);
  const [gross, setGross] = useState("");
  const [note, setNote] = useState("");
  const [tier, setTier] = useState<string>("direct");
  const [payConfirm, setPayConfirm] = useState<{ id: string; name: string; amount: number } | null>(null);

  const { data: feeRaw } = useQuery({
    queryKey: ["umbrella_fee_schedule", tenant?.id],
    queryFn: async () => { const { data, error } = await dbUntyped.from("tenants").select("umbrella_fee_schedule, umbrella_fee_percent").eq("id", tenant!.id).maybeSingle(); if (error) throw error; return data as { umbrella_fee_schedule: unknown; umbrella_fee_percent: number | null } | null; },
    enabled: !!tenant,
  });
  const schedule = useMemo(() => buildFeeSchedule(feeRaw?.umbrella_fee_schedule, feeRaw?.umbrella_fee_percent ?? null), [feeRaw]);

  const { data: claims = [], isLoading, error: claimsError, refetch: refetchClaims, isFetching: claimsFetching } = useQuery({
    queryKey: ["subcontractor_claims", tenant?.id],
    meta: { errorInline: true },
    queryFn: async (): Promise<Claim[]> => {
      const { data, error } = await dbRpc<Claim[]>("get_subcontractor_review_claims");
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenant,
  });

  // The reviewer picks the tier (default the staged service_type when it's a known keyword, else
  // "direct"); mirror-client shifts carry no service_type so this override is the real control.
  const fee = useMemo(() => {
    return resolveUmbrellaFee({ explicitTier: tier, schedule, isComplex: !!reviewing?.is_complex });
  }, [tier, reviewing, schedule]);
  const grossNum = Number(gross) || 0;
  const feePct = fee ? fee.feeFraction * 100 : 0;
  const feeAmt = fee ? grossNum * fee.feeFraction : 0;
  const remit = grossNum - feeAmt;

  const decide = useMutation({
    mutationFn: async ({ decision }: { decision: "authorize" | "reject" }) => {
      const { error } = await dbRpc("review_subcontractor_claim", {
        _claim_id: reviewing!.id, _decision: decision,
        _gross: decision === "authorize" ? grossNum : null,
        _fee_pct: decision === "authorize" ? Number(feePct.toFixed(2)) : null,
        _fee_tier: decision === "authorize" ? fee?.tier : null,
        _note: note.trim() || null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["subcontractor_claims"] });
      qc.invalidateQueries({ queryKey: ["pending_remittances"] });
      toast.success(v.decision === "authorize" ? `Authorised — remittance of ${AUD(remit)} created.` : "Claim rejected.");
      setReviewing(null); setGross(""); setNote("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  type Remit = { id: string; participant_name: string | null; subcontractor_name: string | null; gross_amount: number; platform_fee_amount: number; remittance_amount: number; fee_tier: string | null };
  const { data: remittances = [], error: remitError, refetch: refetchRemit, isFetching: remitFetching } = useQuery({
    queryKey: ["pending_remittances", tenant?.id],
    meta: { errorInline: true },
    queryFn: async (): Promise<Remit[]> => { const { data, error } = await dbRpc<Remit[]>("get_pending_remittances"); if (error) throw error; return data ?? []; },
    enabled: !!tenant,
  });

  // Shifts delivered by subcontractor WORKERS (employees.provider_id) blocked at the
  // authorization gate. These have no staged claim to review — the wizard blocked them at
  // completion — so without this queue nothing could ever authorize them (the F2 gap).
  type AuthShift = {
    shift_id: string; shift_date: string; status: string; client_name: string | null;
    employee_name: string | null; provider_name: string | null; authorization_status: string;
    subcontractor_liability: boolean; coordinator_done: boolean; provider_done: boolean;
  };
  const { data: authQueue = [], error: authError, refetch: refetchAuth, isFetching: authFetching } = useQuery({
    queryKey: ["shifts_awaiting_authorization", tenant?.id],
    meta: { errorInline: true },
    queryFn: async (): Promise<AuthShift[]> => { const { data, error } = await dbRpc<AuthShift[]>("get_shifts_awaiting_authorization"); if (error) throw error; return data ?? []; },
    enabled: !!tenant,
  });
  const isPlatformAdmin = roles?.includes("platform_admin");

  const authorize = useMutation({
    mutationFn: async ({ shiftId, role, approve }: { shiftId: string; role: "coordinator" | "provider"; approve: boolean }) => {
      const { data, error } = await dbRpc<{ status: string; billing?: { billed?: boolean; invoice_number?: string } | null }>(
        "authorize_shift", { _shift_id: shiftId, _role: role, _approve: approve, _note: null });
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["shifts_awaiting_authorization"] });
      qc.invalidateQueries({ queryKey: ["pending_remittances"] });
      if (res?.status === "authorized") {
        toast.success(res.billing?.billed
          ? `Shift authorised and billed (${res.billing.invoice_number ?? "invoice created"}).`
          : "Shift authorised.");
      } else if (res?.status === "rejected") {
        toast.success("Shift authorization rejected.");
      } else {
        toast.success("Authorization recorded — awaiting the other leg.");
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const tier2 = useTier2Policy();
  const markPaid = useMutation({
    mutationFn: async (id: string) => { const { error } = await dbRpc("mark_remittance_paid", { _remittance_id: id }); if (error) throw new Error(rpcMessage(error.message)); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pending_remittances"] }); qc.invalidateQueries({ queryKey: ["subcontractor_claims"] }); toast.success("Remittance marked as paid."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const entName = (c: Claim) => c.entity_trading_name || c.entity_legal_name || "Subcontractor";

  // Checks column: the subcontractor's standing with PRTCAS — ABN on file, public liability
  // insurance current (from its onboarding documents) and the subcontractor agreement signed.
  const entityIds = useMemo(() => Array.from(new Set(claims.map((c) => c.entity_id))), [claims]);
  type EntityCheck = { abn: string | null; insurance: { expires_at: string | null; ok: boolean } | null; agreement: boolean };
  const { data: entityChecks = {} } = useQuery({
    queryKey: ["subclaim_entity_checks", entityIds],
    queryFn: async (): Promise<Record<string, EntityCheck>> => {
      const [ents, docs] = await Promise.all([
        dbUntyped.from("business_entities").select("id, abn").in("id", entityIds),
        dbUntyped.from("business_entity_documents").select("entity_id, doc_type, file_path, expires_at, status")
          .in("entity_id", entityIds).in("doc_type", ["public_liability_insurance", "subcontractor_agreement"]),
      ]);
      if (ents.error) throw ents.error;
      if (docs.error) throw docs.error;
      const today = new Date().toISOString().slice(0, 10);
      type DocRow = { entity_id: string; doc_type: string; file_path: string | null; expires_at: string | null; status: string };
      const docRows = (docs.data ?? []) as DocRow[];
      return Object.fromEntries((ents.data ?? []).map((e: { id: string; abn: string | null }) => {
        const mine = docRows.filter((d) => d.entity_id === e.id && d.status !== "rejected" && !!d.file_path);
        const ins = mine.filter((d) => d.doc_type === "public_liability_insurance")
          .sort((a, b) => (b.expires_at ?? "9999").localeCompare(a.expires_at ?? "9999"))[0];
        return [e.id, {
          abn: e.abn,
          insurance: ins ? { expires_at: ins.expires_at, ok: !ins.expires_at || ins.expires_at >= today } : null,
          agreement: mine.some((d) => d.doc_type === "subcontractor_agreement"),
        }];
      }));
    },
    enabled: entityIds.length > 0,
  });
  const checksFor = (id: string) => {
    const e = entityChecks[id];
    if (!e) return { ok: false, label: "Checking…" };
    const soon = e.insurance?.expires_at && e.insurance.ok
      && new Date(e.insurance.expires_at).getTime() - Date.now() < 60 * 86_400_000;
    const ins = !e.insurance ? "insurance missing"
      : !e.insurance.ok ? "insurance expired"
      : soon ? `insurance expires ${new Date(e.insurance.expires_at!).toLocaleDateString("en-AU", { day: "numeric", month: "short" })}`
      : "insurance ✓";
    return {
      ok: !!e.abn && !!e.insurance?.ok && e.agreement,
      label: `ABN ${e.abn ? "✓" : "missing"} · ${ins} · agreement ${e.agreement ? "✓" : "missing"}`,
    };
  };

  return (
    <div className="space-y-4">
      <Helmet><title>Subcontractor claims — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Subcontractor Claims"
        description="Invoices from PRTCAS-onboarded subcontractors, generated from shifts, attendance and geofence records. On approval PRTCAS submits to the appropriate payer, retains the umbrella fee (18%) and remits the balance."
      />
      {claimsError ? <QueryError what="subcontractor claims" error={claimsError} onRetry={() => void refetchClaims()} retrying={claimsFetching} />
      : isLoading ? <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
        <DesignTable cols={["Subcontractor", "Claim", "Checks", ""]} empty={claims.length === 0 ? <TableEmpty>No delivery claims awaiting review.</TableEmpty> : null}>
          {claims.map((c) => {
            const chk = checksFor(c.entity_id);
            return (
              <tr key={c.id}>
                <td className="font-semibold">{entName(c)}</td>
                <td>{c.participant_name || "Participant"} · {c.shift_date || "—"}{c.hours ? ` · ${c.hours} h` : ""}{c.service_type ? ` · ${c.service_type}` : ""}</td>
                <td><Tag tone={chk.ok ? "neutral" : "accent"}>{chk.label}</Tag></td>
                <td className="text-right">
                  <Button size="sm" variant="outline" onClick={() => { setReviewing(c); setGross(""); setNote(""); setTier((TIER_OPTIONS as readonly string[]).includes(c.service_type ?? "") ? (c.service_type as string) : "direct"); }}>Review</Button>
                </td>
              </tr>
            );
          })}
        </DesignTable>
      )}

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Shift authorizations ({authQueue.length})</CardTitle>
          <CardDescription>Subcontractor-delivered shifts needing the two authorization legs: support coordinator (any manager) and PRTCAS (platform admin). Once both are recorded, a completed shift is billed automatically.</CardDescription></CardHeader>
        <CardContent className="p-0 divide-y">
          {authError ? <div className="p-3"><QueryError compact what="shifts awaiting authorization" error={authError} onRetry={() => void refetchAuth()} retrying={authFetching} /></div>
          : authQueue.length === 0 ? <div className="py-8 text-center text-sm text-muted-foreground">No shifts awaiting authorization.</div>
          : authQueue.map((s) => (
            <div key={s.shift_id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">
                  {s.client_name || "Participant"}
                  <span className="text-muted-foreground font-normal"> · {s.employee_name || s.provider_name || "Subcontractor"}</span>
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {s.shift_date} · {s.status}
                  {s.authorization_status === "rejected" && <Badge variant="outline" className="ml-1 text-[10px] text-destructive border-destructive/40">Rejected</Badge>}
                  {s.subcontractor_liability && <Badge variant="outline" className="ml-1 text-[10px] border-warning text-warning-emphasis">Liability</Badge>}
                  {s.coordinator_done && <span className="ml-1">· SC ✓</span>}
                  {s.provider_done && <span className="ml-1">· PRTCAS ✓</span>}
                </p>
              </div>
              <div className="flex gap-1 shrink-0">
                {!s.coordinator_done && (
                  <Button size="sm" variant="outline" className="h-7 text-xs" disabled={authorize.isPending}
                    onClick={() => authorize.mutate({ shiftId: s.shift_id, role: "coordinator", approve: true })}>
                    Authorise (SC)
                  </Button>
                )}
                {!s.provider_done && isPlatformAdmin && (
                  <Button size="sm" className="h-7 text-xs" disabled={authorize.isPending}
                    onClick={() => authorize.mutate({ shiftId: s.shift_id, role: "provider", approve: true })}>
                    Authorise (PRTCAS)
                  </Button>
                )}
                <Button size="sm" variant="outline" className="h-7 text-xs text-destructive" disabled={authorize.isPending}
                  onClick={() => authorize.mutate({ shiftId: s.shift_id, role: isPlatformAdmin ? "provider" : "coordinator", approve: false })}>
                  Reject
                </Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Awaiting payment ({remittances.length})</CardTitle>
          <CardDescription>Authorised remittances not yet paid. Mark paid once you've transferred the subcontractor's share.</CardDescription>
          {remittances.length > 0 && !tier2.data?.dual_factor && <div className="pt-1"><Tier2StepUp action="Paying a remittance" /></div>}</CardHeader>
        <CardContent className="p-0 divide-y">
          {remitError ? <div className="p-3"><QueryError compact what="remittances awaiting payment" error={remitError} onRetry={() => void refetchRemit()} retrying={remitFetching} /></div>
          : remittances.length === 0 ? <div className="py-8 text-center text-sm text-muted-foreground">Nothing awaiting payment.</div>
          : remittances.map((r) => (
            <div key={r.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{r.subcontractor_name || "Subcontractor"} <span className="text-muted-foreground font-normal">· {r.participant_name || "participant"}</span></p>
                <p className="text-[11px] text-muted-foreground">Gross {AUD(r.gross_amount)} · fee {AUD(r.platform_fee_amount)}{r.fee_tier ? ` (${r.fee_tier})` : ""} · remit <span className="font-medium">{AUD(r.remittance_amount)}</span></p>
              </div>
              {tier2.isError ? <span className="text-xs text-destructive">Approval policy unavailable</span>
                : tier2.isLoading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                : tier2.data?.dual_factor ? (
                  // Tier 2 dual approval: request + second approver, both with MFA — handled in Billing Ops.
                  <Button size="sm" variant="outline" asChild><Link to="/admin/billing-ops">Pay in Billing Ops (2 approvers)</Link></Button>
                ) : (
                  <Button size="sm" variant="outline" disabled={markPaid.isPending || aal?.current !== "aal2"} title={aal?.current === "aal2" ? undefined : "Verify with MFA first"} onClick={() => setPayConfirm({ id: r.id, name: r.subcontractor_name || "the subcontractor", amount: r.remittance_amount })}><Check className="h-4 w-4 mr-1" /> Mark paid</Button>
                )}
            </div>
          ))}
        </CardContent>
      </Card>

      <Dialog open={!!reviewing} onOpenChange={(o) => { if (!o) setReviewing(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Review delivery — {reviewing?.participant_name}</DialogTitle></DialogHeader>
          {reviewing && (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                <span className="text-muted-foreground">Subcontractor</span><span className="font-medium">{entName(reviewing)}</span>
                <span className="text-muted-foreground">Date / hours</span><span className="font-medium">{reviewing.shift_date || "—"} · {reviewing.hours ?? "—"}h</span>
                <span className="text-muted-foreground">Staged service</span><span className="font-medium">{reviewing.service_type || "—"}</span>
              </div>
              <div>
                {/* The umbrella fee is a flat 18% for every service type — the tiered schedule and
                    the +2% complex levy were removed in the Phase 2 flat-fee change. is_complex is
                    still captured on the client for clinical / QA routing, but it no longer changes
                    the fee, so it must not be advertised here as if it did. */}
                <Label className="text-xs">Fee tier</Label>
                <Select value={tier} onValueChange={setTier}>
                  <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {TIER_OPTIONS.map((t) => <SelectItem key={t} value={t} className="capitalize">{t}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-muted-foreground mt-1 capitalize">{fee?.tier}{fee?.leviedComplex ? " + complex" : ""} — {feePct.toFixed(1)}% umbrella fee</p>
              </div>
              <div>
                <Label className="text-xs">NDIS claimable amount (gross)</Label>
                <Input type="number" min="0" step="0.01" value={gross} onChange={(e) => setGross(e.target.value)} placeholder="e.g. 300.00" />
              </div>
              {grossNum > 0 && (
                <div className="rounded-md border bg-muted/40 p-2 text-xs space-y-0.5">
                  <div className="flex justify-between"><span>Umbrella fee ({feePct.toFixed(1)}%)</span><span>{AUD(feeAmt)}</span></div>
                  <div className="flex justify-between font-semibold"><span>Subcontractor remittance</span><span>{AUD(remit)}</span></div>
                </div>
              )}
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Review note (optional)…" />
              <DialogFooter className="gap-2">
                <Button variant="outline" className="text-destructive" disabled={decide.isPending} onClick={() => decide.mutate({ decision: "reject" })}><X className="h-4 w-4 mr-1" /> Reject</Button>
                <Button disabled={decide.isPending || grossNum <= 0} onClick={() => decide.mutate({ decision: "authorize" })}>
                  {decide.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}<Check className="h-4 w-4 mr-1" /> Authorise
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmActionDialog
        open={!!payConfirm}
        onOpenChange={(o) => { if (!o) setPayConfirm(null); }}
        title="Mark this remittance as paid?"
        description={payConfirm ? <p>Record that <strong>{AUD(payConfirm.amount)}</strong> has been transferred to {payConfirm.name}. Only confirm after the transfer has been made.</p> : null}
        confirmLabel="Yes, mark paid"
        onConfirm={() => { if (payConfirm) markPaid.mutate(payConfirm.id); setPayConfirm(null); }}
      />
    </div>
  );
}
