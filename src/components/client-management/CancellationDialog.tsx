// Cancellation dialog — both rule sets, both outcomes, at the moment of
// cancellation (addendum §5). Worker-pay follows tenant policy CANC-01;
// claimability follows the PAPL short-notice rules with three ATTESTED
// conditions. The gap (claimable but for the unpaid worker) is shown with its
// forgone revenue before the operator commits — never absorbed silently.
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { evaluateCancellation, type CancellationConditions } from "@/lib/cancellation-engine";
import { calculateShiftSchadsPayForEmployee } from "@/lib/schads-engine";
import { RATES } from "@/lib/rates-engine";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertTriangle, Scale } from "lucide-react";
import { toast } from "sonner";

interface ShiftRow {
  id: string;
  client_id: string;
  employee_id: string | null;
  shift_date: string;
  start_time: string;
  end_time: string;
  unit_price: number | null;
  ndis_support_item_number: string | null;
  is_sleepover: boolean | null;
}

interface Props {
  shiftId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCancelled?: () => void;
}

const BY_KINDS = ["participant", "family", "clinic", "provider", "worker"] as const;

const hoursBetween = (start: string, end: string): number => {
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  let h = (eh * 60 + em - sh * 60 - sm) / 60;
  // start == end is a zero-length shift, NOT a 24-hour one — it must never
  // become a 24h revenue basis or pay floor.
  if (h === 0) return 0;
  if (h < 0) h += 24;
  return Math.round(h * 100) / 100;
};

export default function CancellationDialog({ shiftId, open, onOpenChange, onCancelled }: Props) {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [byKind, setByKind] = useState<string>("participant");
  const [reason, setReason] = useState("");
  const [nsdCode, setNsdCode] = useState("NSDO");
  const [conditions, setConditions] = useState<CancellationConditions>({
    couldNotRefill: false, workerHadToBePaid: false, termInServiceAgreement: false,
  });

  const { data: shift } = useQuery({
    queryKey: ["cancel-shift", shiftId],
    queryFn: async (): Promise<ShiftRow> => {
      const { data, error } = await dbUntyped.from("client_shifts")
        .select("id, client_id, employee_id, shift_date, start_time, end_time, unit_price, ndis_support_item_number, is_sleepover")
        .eq("id", shiftId).single();
      if (error) throw new Error(error.message);
      return data as ShiftRow;
    },
    enabled: open,
  });

  // Unit of measure — hours × price is only right for HOURLY items. A cancelled
  // sleepover ($311.79 EACH) must claim ONE occurrence, never 8 × 311.79.
  // Same resolution seam as the billing door (ndis_item_unit + guide fallback).
  const { data: itemUnit = null } = useQuery({
    queryKey: ["cancel-shift-unit", shift?.ndis_support_item_number, shift?.shift_date],
    queryFn: async (): Promise<string | null> => {
      const item = shift!.ndis_support_item_number!;
      try {
        const { data: u } = await dbRpc<string>("ndis_item_unit", { _item: item, _on: shift!.shift_date });
        if (u) return u;
      } catch { /* fall through */ }
      const { data: pg } = await dbUntyped.from("ndis_price_guide")
        .select("unit").eq("tenant_id", tenant!.id).eq("support_item_number", item)
        .lte("effective_from", shift!.shift_date)
        .order("effective_from", { ascending: false }).limit(1).maybeSingle();
      return (pg as { unit?: string | null } | null)?.unit ?? null;
    },
    enabled: open && !!shift?.ndis_support_item_number && !!tenant,
  });
  const isHourlyItem = !itemUnit || itemUnit === "H" || itemUnit === "Hour";

  const { data: rule } = useQuery({
    queryKey: ["canc-rule", tenant?.id],
    queryFn: async () => {
      const { data } = await dbRpc<{ params: { worker_pay_window_hours?: number }; version: number }>(
        "ops_policy_rule_for", { _tenant: tenant!.id, _rule: "CANC-01" });
      return data;
    },
    enabled: !!tenant && open,
  });

  // NDIA fraud-signal awareness at the decision moment: this participant's
  // short-notice cancellation claiming over the last 90 days.
  const { data: pattern } = useQuery({
    queryKey: ["canc-pattern", shift?.client_id],
    queryFn: async () => {
      const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
      const { data } = await dbUntyped.from("ndis_claims")
        .select("total").eq("client_id", shift!.client_id).eq("claim_type", "CANC").gte("claim_date", since);
      const rows = data ?? [];
      return { count: rows.length, total: rows.reduce((a: number, r: { total: number }) => a + Number(r.total), 0) };
    },
    enabled: !!shift?.client_id && open,
  });

  // Worker paid ⇒ the attestation is implied; keep the checkbox honest by
  // syncing it to the pay outcome (the operator can still untick).
  const windowHours = Number(rule?.params?.worker_pay_window_hours ?? 48);
  const rosteredHours = shift ? hoursBetween(shift.start_time, shift.end_time) : 0;
  const deliveredByDsw = (shift?.ndis_support_item_number ?? "").startsWith("01_");

  const evaln = useMemo(() => {
    if (!shift) return null;
    return evaluateCancellation({
      cancelledAt: new Date().toISOString(),
      shiftDate: shift.shift_date,
      startTime: shift.start_time,
      deliveredByDsw,
      workerPayWindowHours: windowHours,
      conditions,
      rosteredHours,
      unitPrice: Number(shift.unit_price ?? 0),
    });
  }, [shift, conditions, windowHours, rosteredHours, deliveredByDsw]);

  // The CLAIM basis honours the item's unit: hourly items claim the rostered
  // hours; per-occurrence items claim ONE occurrence at the unit price.
  const claimQuantity = isHourlyItem ? rosteredHours : 1;
  const claimHours = isHourlyItem ? rosteredHours : null;
  const claimBasis = isHourlyItem
    ? (evaln?.revenueBasis ?? 0)
    : Math.round(Number(shift?.unit_price ?? 0) * 100) / 100;

  useEffect(() => {
    if (evaln && shift?.employee_id) {
      setConditions((c) => ({ ...c, workerHadToBePaid: evaln.workerPay.payable }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [evaln?.workerPay.payable, shift?.employee_id]);

  const confirm = useMutation({
    mutationFn: async () => {
      if (!tenant || !shift || !evaln) throw new Error("Not ready");

      // 1. The event record — both outcomes, attested conditions, forgone $.
      const { data: canc, error: cancErr } = await dbUntyped.from("shift_cancellations").insert({
        tenant_id: tenant.id, shift_id: shift.id,
        cancelled_by_kind: byKind, reason: reason || null,
        notice_hours: evaln.noticeHours, clear_days: evaln.clearDays,
        clear_business_days: evaln.clearBusinessDays,
        worker_pay_outcome: evaln.workerPay.payable && shift.employee_id ? "payable" : "not_payable",
        worker_pay_window_hours: windowHours,
        claim_rule: evaln.claim.rule, claim_outcome: evaln.outcome === "gap_absorbed" ? "gap_absorbed"
          : evaln.claim.claimable ? "claimable" : "not_claimable",
        could_not_refill: conditions.couldNotRefill,
        worker_had_to_be_paid: conditions.workerHadToBePaid,
        term_in_service_agreement: conditions.termInServiceAgreement,
        forgone_revenue: evaln.outcome === "gap_absorbed" ? claimBasis : null,
        created_by: user?.id ?? null,
      }).select("id").single();
      if (cancErr) throw new Error(cancErr.message);

      // 2. The pay item, carrying the SCHADS interpretation so the obligation
      //    survives to the payslip even though the shift is gone.
      if (evaln.workerPay.payable && shift.employee_id) {
        let amount: number | null = null;
        let snapshot: Record<string, unknown> = {};
        try {
          // isSleepover matters: a cancelled sleepover snapshots the sleepover
          // interpretation (allowance-based), not 8h of active night rates.
          const pay = await calculateShiftSchadsPayForEmployee({
            tenantId: tenant.id, employeeId: shift.employee_id,
            workedHours: evaln.payItemHours, shiftDate: shift.shift_date,
            startTime: shift.start_time, endTime: shift.end_time,
            isSleepover: Boolean(shift.is_sleepover), isBrokenShift: false, shiftId: shift.id,
          });
          if (pay) {
            amount = Math.round(pay.totalPay * 100) / 100;
            snapshot = {
              level: pay.schadsLevel, dayType: pay.dayType,
              baseRate: pay.baseRate, effectiveRate: pay.effectiveRate,
              hours: evaln.payItemHours, breakdown: pay.breakdown,
            };
          }
        } catch { /* estimate is best-effort; the item still queues */ }
        const { data: item, error: itemErr } = await dbUntyped.from("cancellation_pay_items").insert({
          tenant_id: tenant.id, employee_id: shift.employee_id, shift_id: shift.id,
          shift_date: shift.shift_date, window_start: shift.start_time, window_end: shift.end_time,
          hours: evaln.payItemHours, amount_estimate: amount, schads_snapshot: snapshot,
        }).select("id").single();
        if (itemErr) throw new Error(itemErr.message);
        await dbUntyped.from("shift_cancellations").update({ pay_item_id: item.id }).eq("id", canc.id);
        // The freed window enters the fill pool via the ops inbox.
        await dbRpc("emit_ops_exception", {
          _tenant: tenant.id, _type: "cancellation_payable", _severity: "money",
          _cause: `Cancelled at ${evaln.noticeHours}h notice — ${evaln.payItemHours}h pay item queued${amount ? ` ($${amount.toFixed(2)})` : ""}. Offering a fill shift supersedes it.`,
          _source_table: "cancellation_pay_items", _source_id: item.id,
          _entities: [{ kind: "employee", id: shift.employee_id }, { kind: "shift", id: shift.id }],
          _impact: amount ? { cost: amount, net: -amount } : {},
          _actions: [
            { key: "offer_fill", label: "Offer a fill shift for the freed window", suggested: true },
            { key: "accept_cost", label: "Accept the pay item", suggested: false },
          ],
          _rule_id: "CANC-01", _rule_version: 1,
        });
      }

      // 3. The CANC claim, when short notice + all three conditions attested.
      if (evaln.claim.claimable && Number(shift.unit_price ?? 0) > 0 && shift.ndis_support_item_number) {
        const { data: claim, error: claimErr } = await dbUntyped.from("ndis_claims").insert({
          tenant_id: tenant.id, client_id: shift.client_id,
          support_item_number: shift.ndis_support_item_number,
          quantity: claimQuantity, unit_price: Number(shift.unit_price),
          total: claimBasis,
          claim_date: shift.shift_date,
          supports_delivered_from: shift.shift_date, supports_delivered_to: shift.shift_date,
          hours: claimHours, gst_code: "P2", status: "draft",
          claim_type: "CANC", cancellation_reason: nsdCode,
          shift_id: shift.id,
          notes: `Short-notice cancellation (${evaln.claim.rule}, ${evaln.noticeHours}h notice); conditions attested`,
        }).select("id").single();
        if (claimErr) {
          toast.error(`Shift cancelled, but the CANC claim couldn't be drafted: ${claimErr.message}`);
        } else {
          await dbUntyped.from("shift_cancellations").update({ claim_id: claim.id }).eq("id", canc.id);
        }
      }

      // 4. The shift leaves the roster.
      const { error: stErr } = await dbUntyped.from("client_shifts")
        .update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", shift.id);
      if (stErr) throw new Error(stErr.message);

      // 5. The worker hears about it — a notification, not a ghost shift.
      //    Best-effort: a notify failure must not undo the cancellation.
      if (shift.employee_id) {
        try {
          const { data: emp } = await dbUntyped.from("employees")
            .select("user_id").eq("id", shift.employee_id).maybeSingle();
          if (emp?.user_id) {
            const payLine = evaln.outcome === "payable_and_claimable" || evaln.outcome === "payable_not_claimable"
              ? ` You will still be paid ${evaln.payItemHours}h for the cancelled time unless a replacement shift covering it is offered to you.`
              : "";
            await dbUntyped.from("notifications").insert({
              tenant_id: tenant!.id, user_id: emp.user_id,
              title: "Shift cancelled",
              message: `Your shift on ${shift.shift_date} (${shift.start_time}–${shift.end_time}) was cancelled.${payLine}`,
              type: "roster", is_read: false, link: "/worker",
            });
          }
        } catch { /* best-effort */ }
      }
      return evaln.outcome;
    },
    onSuccess: (outcome) => {
      qc.invalidateQueries({ queryKey: ["shifts"] });
      qc.invalidateQueries({ queryKey: ["ops-exceptions"] });
      const hasWorker = Boolean(shift?.employee_id);
      toast.success(
        outcome === "payable_and_claimable"
          ? (hasWorker ? "Cancelled — worker pay item queued and CANC claim drafted."
                       : "Cancelled — CANC claim drafted (no worker was assigned, so nothing to pay).")
        : outcome === "payable_not_claimable"
          ? (hasWorker ? "Cancelled — worker pay item queued; not claimable."
                       : "Cancelled — not claimable; no worker was assigned, nothing to pay.")
        : outcome === "gap_absorbed" ? "Cancelled — the claimable slot was absorbed (see the recorded forgone revenue)."
        : outcome === "claimable_not_payable" ? "Cancelled — CANC claim drafted; the worker is not payable under the notice policy."
        : "Cancelled — outside both windows; nothing payable, nothing claimable.",
      );
      onOpenChange(false);
      onCancelled?.();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const attest = (key: keyof CancellationConditions, label: string, disabled = false) => (
    <label className={`flex items-center gap-2 text-sm ${disabled ? "opacity-50" : ""}`}>
      <input type="checkbox" checked={conditions[key]} disabled={disabled}
        onChange={(e) => setConditions((c) => ({ ...c, [key]: e.target.checked }))} />
      {label}
    </label>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Scale className="h-4 w-4" /> Cancel shift — both rule sets</DialogTitle>
        </DialogHeader>
        {shift && evaln && (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              {shift.shift_date} · {shift.start_time.slice(0, 5)}–{shift.end_time.slice(0, 5)} ·
              notice {evaln.noticeHours}h · {evaln.clearDays} clear day(s), {evaln.clearBusinessDays} business
            </p>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Cancelled by</Label>
                <Select value={byKind} onValueChange={setByKind}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{BY_KINDS.map((k) => <SelectItem key={k} value={k}>{k}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Reason</Label><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="optional" /></div>
            </div>

            {/* Rule set 1: worker pay */}
            <div className="rounded-md border p-2.5 space-y-1">
              <p className="text-xs font-medium">Worker pay — policy CANC-01 ({windowHours}h window)</p>
              {shift.employee_id ? (
                <p className="text-sm">
                  {evaln.workerPay.payable
                    ? <><Badge>payable</Badge> {evaln.payItemHours}h pay item (SCHADS min-engagement{rosteredHours < evaln.payItemHours ? `, floored from ${rosteredHours}h` : ""}) will queue to payroll. A fill shift covering the window supersedes it.</>
                    : <><Badge variant="secondary">not payable</Badge> outside the {windowHours}h policy window.</>}
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">No worker assigned — nothing to pay.</p>
              )}
            </div>

            {/* Rule set 2: claimability */}
            <div className="rounded-md border p-2.5 space-y-1.5">
              <p className="text-xs font-medium">
                NDIS claimability — {evaln.claim.rule === "7_clear_days" ? "7 clear days (DSW)" : "2 clear business days"}
              </p>
              {evaln.claim.shortNotice ? (
                <>
                  <p className="text-sm">Short notice. Claimable up to 100% ONLY if all three hold:</p>
                  {attest("couldNotRefill", "The time could not be refilled with other billable work")}
                  {/* No worker in the system = nothing the system paid; the
                      attestation cannot be ticked over a payment that has no
                      record anywhere. */}
                  {attest("workerHadToBePaid",
                    shift.employee_id
                      ? "The worker had to be paid for the cancelled time"
                      : "The worker had to be paid — unavailable: no worker is assigned to this shift",
                    !shift.employee_id)}
                  {attest("termInServiceAgreement", "Short-notice cancellation is a term of the service agreement")}
                  {evaln.claim.claimable ? (
                    <p className="text-sm"><Badge>claimable</Badge> a CANC claim for ${claimBasis.toFixed(2)}{!isHourlyItem ? " (one occurrence)" : ""} will be drafted.</p>
                  ) : (
                    <p className="text-sm"><Badge variant="secondary">not claimable</Badge> missing: {evaln.claim.missingConditions.join(", ")}</p>
                  )}
                  {evaln.claim.claimable && (
                    <div>
                      <Label className="text-xs">Cancellation reason code</Label>
                      <Select value={nsdCode} onValueChange={setNsdCode}>
                        <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {RATES.ndis.cancellationReasons.map((r) => (
                            <SelectItem key={r} value={r}>
                              {r === "NSDH" ? "NSDH — no show, health" : r === "NSDF" ? "NSDF — no show, family" : r === "NSDT" ? "NSDT — no show, transport" : "NSDO — no show, other"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Outside the short-notice window — a normal cancellation, nothing claimable.
                </p>
              )}
            </div>

            {evaln.gap && (
              <div className="flex gap-2 rounded-md border border-destructive bg-destructive/15 dark:bg-destructive/15 p-2.5">
                <AlertTriangle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
                <p className="text-xs">
                  <strong>The gap:</strong> this slot IS inside the claiming window, but the claim fails
                  because the worker isn't being paid. Paying the worker would make a
                  ${claimBasis.toFixed(2)} claim stand — cancelling like this absorbs it as
                  pure loss, and the forgone revenue will be recorded.
                </p>
              </div>
            )}

            {pattern && pattern.count > 0 && (
              <p className="text-[11px] text-muted-foreground">
                Pattern: {pattern.count} short-notice cancellation claim(s) (${pattern.total.toFixed(2)}) for this
                participant in 90 days. The NDIA monitors short-notice cancellation claiming as a fraud signal.
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Keep the shift</Button>
          <Button variant="destructive" onClick={() => confirm.mutate()} disabled={confirm.isPending || !evaln}>
            Confirm cancellation
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
