import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { QueryError } from "@/components/QueryError";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { usePrtcasOperator } from "@/hooks/use-prtcas-operator";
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
import { Loader2, Check, X, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { buildFeeSchedule, resolveUmbrellaFee } from "@/lib/umbrella-fee";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, TableEmpty } from "@/components/admin/design";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import { Link } from "react-router-dom";
import { Tier2StepUp, useTier2Policy } from "@/components/admin/Tier2StepUp";
import { rpcMessage } from "@/lib/admin-design";
import {
  amountChangeWarning, amountClearsOtherSignOff, aud as AUD, authorizeShiftArgs, authShiftAmount, authShiftItem, claimAction, claimAmount,
  claimItem, feePreview, initialGross, itemChanged, itemChangeNotice, LEG_NAME, legChips, MODEL_HINT, MODEL_LABEL, modelOf,
  parseGross, reviewArgs, reviewErrorText, reviewMode, reviewToast, rosterText, shiftAuthErrorToast, shiftAuthToast, SIGN_LABEL,
  signingLeg, supportItemCode, visitDateText, type AuthShift, type ReviewClaim, type ReviewResult, type ShiftAuthResult,
  type ToastSpec,
} from "@/lib/subcontractor-claims";

// Rows come from the get_subcontractor_review_claims RPC (the PostgREST embed it replaced 400'd —
// subcontractor_shift_claims has no FKs to clients/business_entities). The RPC also says which sign-off the
// caller would record (next_leg_for_me); the page follows it rather than guessing from roles.
type Claim = ReviewClaim;

// Reviewer-selectable fee tiers (mirror-client delivery shifts carry no service_type, so the
// default would otherwise always resolve to "direct" 17% — under-charging SIL/sleepover/group).
const TIER_OPTIONS = ["direct", "sil", "sleepover", "group", "coordination"] as const;

function showToast(t: ToastSpec) {
  const opts = t.description ? { description: t.description } : undefined;
  if (t.tone === "success") toast.success(t.message, opts);
  else if (t.tone === "warning") toast.warning(t.message, opts);
  else if (t.tone === "error") { if (opts) toast.error(t.message, opts); else toast.error(t.message); }
  else toast.info(t.message, opts);
}

/** A refusal whose toast is already worked out (shiftAuthErrorToast). */
class ToastError extends Error {
  constructor(readonly spec: ToastSpec) { super(spec.message); }
}

/** PRTCAS review queue for subcontractor-delivered visits. PRTCAS is the registered provider of record. Every
 *  visit needs two sign-offs from two different people — a coordinator (any manager) and PRTCAS (a PRTCAS
 *  operator) — before PRTCAS bills it, creates the provider remittance (gross minus the umbrella fee) and claims
 *  the payer. A visit in a subcontractor's PRTCAS space is signed on its shift and priced from the shift; a visit
 *  from the subcontractor's own workspace carries both sign-offs and the approved amount on the claim. */
export default function SubcontractorClaims() {
  const { tenant, aal } = useAuth();
  const isPrtcasOperator = usePrtcasOperator();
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
  const feePct = fee ? fee.feeFraction * 100 : 0;
  const grossNum = parseGross(gross);
  const preview = grossNum !== null && fee ? feePreview(grossNum, fee.feeFraction) : null;

  const mode = reviewing ? reviewMode(reviewing) : null;
  const action = reviewing ? claimAction(reviewing) : null;
  const signing = action?.kind === "sign" ? action : null;
  const clearsOther = reviewing ? amountClearsOtherSignOff(reviewing, gross) : false;
  // The leg the server will record — after an amount change it re-picks the caller's leg with both legs open.
  const signLeg = reviewing ? signingLeg(reviewing, gross, isPrtcasOperator) : null;
  const canSign = !!signing && (mode?.kind === "space" || grossNum !== null);

  const openReview = (c: Claim) => {
    setReviewing(c); setGross(initialGross(c)); setNote("");
    setTier((TIER_OPTIONS as readonly string[]).includes(c.service_type ?? "") ? (c.service_type as string) : "direct");
  };

  const decide = useMutation({
    mutationFn: async ({ decision }: { decision: "authorize" | "reject" }) => {
      const args = reviewArgs(reviewing!, decision, {
        gross: grossNum, feePct: fee ? Number(feePct.toFixed(2)) : null, feeTier: fee?.tier ?? null, note,
      });
      const { data, error } = await dbRpc<ReviewResult>("review_subcontractor_claim", args);
      if (error) throw new Error(reviewErrorText(error.message));
      return data;
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["subcontractor_claims"] });
      qc.invalidateQueries({ queryKey: ["pending_remittances"] });
      qc.invalidateQueries({ queryKey: ["shifts_awaiting_authorization"] });
      showToast(reviewToast(res));
      setReviewing(null); setGross(""); setNote("");
    },
    onError: (e: Error) => {
      // Someone else may have signed or decided it meanwhile — show the list as it is now.
      qc.invalidateQueries({ queryKey: ["subcontractor_claims"] });
      toast.error(e.message);
    },
  });

  type Remit = { id: string; participant_name: string | null; subcontractor_name: string | null; gross_amount: number; platform_fee_amount: number; remittance_amount: number; fee_tier: string | null };
  const { data: remittances = [], error: remitError, refetch: refetchRemit, isFetching: remitFetching } = useQuery({
    queryKey: ["pending_remittances", tenant?.id],
    meta: { errorInline: true },
    queryFn: async (): Promise<Remit[]> => { const { data, error } = await dbRpc<Remit[]>("get_pending_remittances"); if (error) throw error; return data ?? []; },
    enabled: !!tenant,
  });

  // Shifts delivered by subcontractor WORKERS (employees.provider_id) blocked at the authorization gate.
  // A visit staged as a subcontractor claim is not listed here — it is signed from the claims list above —
  // and neither is a visit from a subcontractor's own workspace (billed only through its claim). Each row says what
  // the shift bills now — the support item and the amount — and a sign-off or rejection sends both back (FIXES5 D12,
  // FIXES6 D17).
  const { data: authQueue = [], error: authError, refetch: refetchAuth, isFetching: authFetching } = useQuery({
    queryKey: ["shifts_awaiting_authorization", tenant?.id],
    meta: { errorInline: true },
    queryFn: async (): Promise<AuthShift[]> => { const { data, error } = await dbRpc<AuthShift[]>("get_shifts_awaiting_authorization"); if (error) throw error; return data ?? []; },
    enabled: !!tenant,
  });

  const authorize = useMutation({
    mutationFn: async ({ shift, role, approve }: { shift: AuthShift; role: "coordinator" | "provider"; approve: boolean }) => {
      // The amount and the support item the row displayed go with the decision; the server refuses it if the shift now
      // bills another amount or on another item.
      const { data, error } = await dbRpc<ShiftAuthResult>("authorize_shift", authorizeShiftArgs(shift, role, approve));
      if (error) throw new ToastError(shiftAuthErrorToast(error));
      return data;
    },
    onSuccess: (res, v) => {
      qc.invalidateQueries({ queryKey: ["shifts_awaiting_authorization"] });
      qc.invalidateQueries({ queryKey: ["pending_remittances"] });
      // The row as shown: a sign-off the row showed as given that the result no longer has was cleared (FIXES6 D18).
      showToast(shiftAuthToast(res, v.role, v.shift));
    },
    onError: (e: Error) => {
      // The shift may have changed or been signed meanwhile — show the list as it is now.
      qc.invalidateQueries({ queryKey: ["shifts_awaiting_authorization"] });
      if (e instanceof ToastError) showToast(e.spec);
      else toast.error(e.message);
    },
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
  const { data: entityChecks = {}, error: checksError } = useQuery({
    queryKey: ["subclaim_entity_checks", entityIds],
    meta: { what: "subcontractor checks" },
    queryFn: async (): Promise<Record<string, EntityCheck>> => {
      const [ents, docs] = await Promise.all([
        dbUntyped.from("business_entities").select("id, abn").in("id", entityIds),
        dbUntyped.from("business_entity_documents").select("entity_id, doc_type, file_path, expires_at, status")
          .in("entity_id", entityIds).in("doc_type", ["public_liability_insurance", "subcontractor_agreement"]),
      ]);
      if (ents.error) throw ents.error;
      if (docs.error) throw docs.error;
      const today = orgToday();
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
    if (!e) return { ok: false, label: checksError ? "Checks didn't load" : "Checking…" };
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

  const reviewingModel = reviewing ? modelOf(reviewing) : null;
  const reviewingAmount = reviewing ? claimAmount(reviewing) : null;
  // The sign-off already given on a mirror claim at its second leg (whose amount the dialog shows).
  const givenLeg = reviewing?.coordinator_done ? "coordinator" : reviewing?.prtcas_done ? "prtcas" : null;
  // Mirror: the support item the sign-offs agree on (the server checks it against the price guide at the visit date).
  const reviewingItem = reviewingModel === "mirror" ? supportItemCode(reviewing?.approved_item) : undefined;
  // Mirror: the visit's item changed after a sign-off, so it no longer counts and this is a first sign-off again —
  // on the new item, in this one call when the list said so (item_changed).
  const reviewingNotice = reviewing ? itemChangeNotice(reviewing, !!signing) : null;
  const reviewingItemChanged = reviewing ? itemChanged(reviewing) : false;

  return (
    <div className="space-y-4">
      <Helmet><title>Subcontractor claims — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Subcontractor Claims"
        description="Visits delivered by PRTCAS-onboarded subcontractors, from their shifts, attendance and geofence records. Each visit needs two sign-offs from two different people: a coordinator (any manager) and PRTCAS (a PRTCAS operator). Once both are given, PRTCAS bills the payer, retains the umbrella fee (18%) and remits the balance."
      />
      {claimsError ? <QueryError what="subcontractor claims" error={claimsError} onRetry={() => void refetchClaims()} retrying={claimsFetching} />
      : isLoading ? <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
        <DesignTable cols={["Subcontractor", "Visit", "Amount", "Sign-offs", "Checks", ""]} empty={claims.length === 0 ? <TableEmpty>No delivery claims awaiting review.</TableEmpty> : null}>
          {claims.map((c) => {
            const chk = checksFor(c.entity_id);
            const model = modelOf(c);
            const amt = claimAmount(c);
            const act = claimAction(c);
            const item = claimItem(c);
            return (
              <tr key={c.id}>
                <td>
                  <div className="font-semibold">{entName(c)}</div>
                  {model && <span title={MODEL_HINT[model]}><Tag tone="outline" className="mt-1">{MODEL_LABEL[model]}</Tag></span>}
                </td>
                <td>
                  <div>{c.participant_name || "Participant"} · {c.shift_date || "—"}{c.hours ? ` · ${c.hours} h` : ""}{c.service_type ? ` · ${c.service_type}` : ""}</div>
                  {item && <div className="text-[11px] text-muted-foreground">{item}</div>}
                </td>
                <td>
                  <div className="font-medium tabular-nums">{amt.value !== null ? AUD(amt.value) : "—"}</div>
                  <div className="text-[11px] text-muted-foreground">{amt.note}</div>
                </td>
                <td>
                  <div className="flex flex-wrap gap-1">
                    {legChips(c).map((l) => <Tag key={l.leg} tone={l.done ? "neutral" : "outline"}>{l.label}</Tag>)}
                  </div>
                </td>
                <td><Tag tone={chk.ok ? "neutral" : "accent"}>{chk.label}</Tag></td>
                <td className="text-right">
                  {act.kind === "sign" ? (
                    <Button size="sm" onClick={() => openReview(c)}>{act.label}</Button>
                  ) : (
                    <div className="flex flex-col items-end gap-1">
                      <span className="max-w-[16rem] text-right text-[11px] text-muted-foreground">{act.reason}</span>
                      {act.canReject && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => openReview(c)}>Reject…</Button>}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </DesignTable>
      )}

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Shift authorisations ({authQueue.length})</CardTitle>
          <CardDescription>Shifts delivered by subcontractor workers that need two sign-offs: support coordinator (any manager) and PRTCAS (PRTCAS operator). Once both are recorded, a completed shift is billed automatically. Each row shows the rostered times, the NDIS support item, the hours and the amount the shift bills now: you sign for that item and amount, and if either changes before you click, nothing is recorded and the list is refreshed. Visits a subcontractor stages as claims are signed in the claims list above, not here.</CardDescription></CardHeader>
        <CardContent className="p-0 divide-y">
          {authError ? <div className="p-3"><QueryError compact what="shifts awaiting authorization" error={authError} onRetry={() => void refetchAuth()} retrying={authFetching} /></div>
          : authQueue.length === 0 ? <div className="py-8 text-center text-sm text-muted-foreground">No shifts awaiting authorisation.</div>
          : authQueue.map((s) => {
            const roster = rosterText(s.start_time, s.end_time);
            const amount = authShiftAmount(s);
            const item = authShiftItem(s);
            // No amount or item shown, nothing to sign: the server would refuse it, and the signer would be signing blind.
            const blocked = authorize.isPending || amount.kind === "missing" || item.kind === "missing";
            return (
            <div key={s.shift_id} data-testid="auth-shift" className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">
                  {s.client_name || "Participant"}
                  <span className="text-muted-foreground font-normal"> · {s.employee_name || s.provider_name || "Subcontractor"}</span>
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {visitDateText(s.shift_date)} · {roster ? `rostered ${roster}` : "no roster times"} · {s.status}
                  {s.authorization_status === "rejected" && <Badge variant="outline" className="ml-1 text-[10px] text-destructive border-destructive/40">Rejected</Badge>}
                  {s.subcontractor_liability && <Badge variant="outline" className="ml-1 text-[10px] border-warning text-warning-emphasis">Liability</Badge>}
                  {s.coordinator_done && <span className="ml-1">· SC ✓</span>}
                  {s.provider_done && <span className="ml-1">· PRTCAS ✓</span>}
                </p>
                <p className="text-[11px]">
                  <span className="font-medium tabular-nums">{amount.kind === "missing" ? "—" : AUD(amount.total)}</span>
                  <span className={amount.kind === "missing" ? "text-destructive" : "text-muted-foreground"}
                    title="The hours come from attendance, or the rostered time when none was recorded.">
                    {" "}· {amount.basis}
                  </span>
                </p>
                <p data-testid="auth-shift-item" className={`text-[11px] break-words ${item.kind === "missing" ? "text-destructive" : "text-muted-foreground"}`}
                  title="The NDIS support item the shift bills on. Your sign-off covers this item and the amount above.">
                  {item.text}
                </p>
              </div>
              <div className="flex gap-1 shrink-0">
                {!s.coordinator_done && (
                  <Button size="sm" variant="outline" className="h-7 text-xs" disabled={blocked}
                    onClick={() => authorize.mutate({ shift: s, role: "coordinator", approve: true })}>
                    Authorise (SC)
                  </Button>
                )}
                {!s.provider_done && isPrtcasOperator && (
                  <Button size="sm" className="h-7 text-xs" disabled={blocked}
                    onClick={() => authorize.mutate({ shift: s, role: "provider", approve: true })}>
                    Authorise (PRTCAS)
                  </Button>
                )}
                <Button size="sm" variant="outline" className="h-7 text-xs text-destructive" disabled={blocked}
                  onClick={() => authorize.mutate({ shift: s, role: isPrtcasOperator ? "provider" : "coordinator", approve: false })}>
                  Reject
                </Button>
              </div>
            </div>
            );
          })}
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
          <DialogHeader><DialogTitle>{signLeg ? `${SIGN_LABEL[signLeg]} — ` : "Reject delivery — "}{reviewing?.participant_name || "Participant"}</DialogTitle></DialogHeader>
          {reviewing && (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                <span className="text-muted-foreground">Subcontractor</span><span className="font-medium">{entName(reviewing)}</span>
                <span className="text-muted-foreground">Delivered in</span><span className="font-medium">{reviewingModel ? MODEL_LABEL[reviewingModel] : "—"}</span>
                <span className="text-muted-foreground">Date / hours</span><span className="font-medium">{reviewing.shift_date || "—"} · {reviewing.hours ?? "—"}h</span>
                <span className="text-muted-foreground">Staged service</span><span className="font-medium">{reviewing.service_type || "—"}</span>
                {reviewingItem !== undefined && (<>
                  <span className="text-muted-foreground">NDIS support item</span>
                  <span className="font-medium">{reviewingItem ?? "None"}{reviewingItemChanged ? " (changed since the earlier sign-off)" : reviewingItem && givenLeg ? ` (agreed at the ${LEG_NAME[givenLeg]} sign-off)` : ""}</span>
                </>)}
                <span className="text-muted-foreground">Sign-offs</span>
                <span className="flex flex-wrap gap-1">{legChips(reviewing).map((l) => <Tag key={l.leg} tone={l.done ? "neutral" : "outline"}>{l.label}</Tag>)}</span>
              </div>
              {reviewingModel && <p className="text-[11px] text-muted-foreground">{MODEL_HINT[reviewingModel]}</p>}
              {reviewingItem === null && (
                <p className="text-[11px] text-muted-foreground">The visit has no NDIS support item that is current in the price guide on its date. An NDIA-managed claim can't be billed without one.</p>
              )}
              {reviewingNotice && (
                <div className="flex gap-2 rounded-md border border-warning bg-warning/10 p-2 text-xs text-warning-emphasis">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{reviewingNotice}</span>
                </div>
              )}
              {reviewingItem && givenLeg && signing && (
                <p className="text-[11px] text-muted-foreground">If the visit's support item changes before you sign, the earlier sign-off is cleared and yours isn't recorded.</p>
              )}

              {signing && mode?.kind !== "space" && mode ? (
                <>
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
                    <Label className="text-xs" htmlFor="claim-gross">NDIS claimable amount (gross)</Label>
                    {mode.kind === "mirror_second" ? (
                      <p className="text-[11px] text-muted-foreground mb-1">
                        Approved at the {givenLeg ? LEG_NAME[givenLeg] : "first"} sign-off: <span className="font-medium text-foreground">{AUD(mode.approved)}</span>
                      </p>
                    ) : mode.earlier !== undefined ? (
                      <p className="text-[11px] text-muted-foreground mb-1">Approved at the earlier sign-off, before the item changed: {AUD(mode.earlier)}. Check it before you sign.</p>
                    ) : reviewingAmount?.value !== null && reviewingAmount?.value !== undefined ? (
                      <p className="text-[11px] text-muted-foreground mb-1">Suggested from the staged claim: {AUD(reviewingAmount.value)}. Check it before you sign.</p>
                    ) : null}
                    <Input id="claim-gross" type="number" min="0.01" step="0.01" value={gross} onChange={(e) => setGross(e.target.value)} placeholder="e.g. 300.00" />
                    {gross.trim() !== "" && grossNum === null && <p className="text-[11px] text-destructive mt-1">Enter an amount above $0.00.</p>}
                  </div>
                  {clearsOther && (
                    <div className="flex gap-2 rounded-md border border-warning bg-warning/10 p-2 text-xs text-warning-emphasis">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>{amountChangeWarning(signLeg ?? "coordinator", grossNum)}</span>
                    </div>
                  )}
                  {preview && (
                    <div className="rounded-md border bg-muted/40 p-2 text-xs space-y-0.5">
                      <div className="flex justify-between"><span>Umbrella fee ({feePct.toFixed(1)}%)</span><span>{AUD(preview.fee)}</span></div>
                      <div className="flex justify-between font-semibold"><span>Subcontractor remittance</span><span>{AUD(preview.remit)}</span></div>
                    </div>
                  )}
                </>
              ) : (
                <div className="rounded-md border bg-muted/40 p-2 text-xs">
                  <div className="flex justify-between font-semibold"><span>Amount</span><span>{reviewingAmount?.value !== null && reviewingAmount?.value !== undefined ? AUD(reviewingAmount.value) : "—"}</span></div>
                  <p className="text-muted-foreground mt-0.5">
                    {reviewingAmount?.note}.
                    {reviewingModel === "space" && reviewingAmount?.value !== null ? " The umbrella fee and the remittance are worked out when the shift is billed." : ""}
                  </p>
                </div>
              )}

              {action?.kind === "blocked" && <p className="text-xs text-muted-foreground">{action.reason}</p>}

              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Review note (optional)…" />
              <DialogFooter className="gap-2">
                <Button variant="outline" className="text-destructive" disabled={decide.isPending} onClick={() => decide.mutate({ decision: "reject" })}><X className="h-4 w-4 mr-1" /> Reject</Button>
                {signing && (
                  <Button disabled={decide.isPending || !canSign} onClick={() => decide.mutate({ decision: "authorize" })}>
                    {decide.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Check className="h-4 w-4 mr-1" />}{signLeg ? SIGN_LABEL[signLeg] : signing.label}
                  </Button>
                )}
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
