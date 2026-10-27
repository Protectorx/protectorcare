// Writes the Schedule makes on existing shifts — a drag, the panel's Approve, Bulk edit. One place, so
// every path runs the same pre-checks and reports per shift what happened. The database re-checks each
// write (overlap, screening, qualifications, subcontractor partition, pay lock).
import { updateMutation } from "@/lib/migrate-mutation";
import { gateShiftFunding, commitShiftFunding } from "@/lib/budget-consumption";
import { estimateAndStoreShiftCost } from "@/lib/shift-cost-estimate";
import { shiftHours } from "@/lib/roster";
import { approvalBlock, moveBlock, type MovePatch, type ScheduleShift } from "@/lib/schedule";
import { resolveShiftBilling, segmentConfig, segmentOf, shiftBillingCode, type BillingItem } from "@/lib/segment-config";

export interface ActionCtx { tenantId: string; userId: string | undefined }
// `reason` is set whenever ok is false (the project compiles without strictNullChecks, so a
// true|false discriminated union does not narrow).
export type Outcome = { id: string; label: string; ok: boolean; reason?: string };

export const shiftLabel = (s: ScheduleShift) =>
  `${s.clients?.name ?? "Client"} · ${s.shift_date} ${s.start_time?.slice(0, 5) ?? ""}`;

/** Postgres / PostgREST errors carry the trigger's own message — that is the reason shown. */
const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e));

/** Move (drag) or reassign a shift. Refreshes the roster-time cost snapshot for the new worker / day. */
export async function moveShift(s: ScheduleShift, patch: MovePatch, ctx: ActionCtx): Promise<Outcome> {
  const label = shiftLabel(s);
  const blocked = moveBlock(s);
  if (blocked) return { id: s.id, label, ok: false, reason: blocked };
  try {
    await updateMutation("client_shifts", s.id, { ...patch, updated_at: new Date().toISOString() }, { tenantId: ctx.tenantId, userId: ctx.userId });
  } catch (e) {
    return { id: s.id, label, ok: false, reason: reasonOf(e) };
  }
  const employeeId = patch.employee_id !== undefined ? patch.employee_id : s.employee_id;
  void estimateAndStoreShiftCost({
    tenantId: ctx.tenantId, shiftId: s.id, userId: ctx.userId, employeeId,
    shiftDate: patch.shift_date ?? s.shift_date, startTime: s.start_time ?? "", endTime: s.end_time ?? "",
    unitPrice: Number(s.unit_price) || null, supportItemNumber: s.ndis_support_item_number,
    serviceType: s.service_type, segment: s.segment, isSleepover: !!s.is_sleepover, isBrokenShift: !!s.is_broken_shift,
  });
  return { id: s.id, label, ok: true };
}

/** Approve (scheduled → approved) after the three pre-checks: worker, billing item, rate. */
export async function approveShift(s: ScheduleShift, ctx: ActionCtx): Promise<Outcome> {
  const label = shiftLabel(s);
  if (s.status !== "scheduled") return { id: s.id, label, ok: false, reason: `It is ${s.status.replace(/_/g, " ")}, not scheduled.` };
  const blocked = approvalBlock(s);
  if (blocked) return { id: s.id, label, ok: false, reason: blocked };
  try {
    await updateMutation("client_shifts", s.id, { status: "approved", approved_by: ctx.userId, updated_at: new Date().toISOString() },
      { tenantId: ctx.tenantId, userId: ctx.userId });
    return { id: s.id, label, ok: true };
  } catch (e) {
    return { id: s.id, label, ok: false, reason: reasonOf(e) };
  }
}

/**
 * Set the billing item of a shift that has none yet (template-generated shifts, vacant shifts added
 * without one). The commit-at-roster funding gate runs first, as it does when a shift is created. A
 * priced shift is refused: its budget commitment was made at that rate and would not follow a change.
 */
export async function setBillingItem(s: ScheduleShift, itemId: string, items: readonly BillingItem[], ctx: ActionCtx): Promise<Outcome> {
  const label = shiftLabel(s);
  const segment = segmentOf(s.segment ?? s.clients ?? null);
  const { t } = segmentConfig(segment);
  if (shiftBillingCode(s) && Number(s.unit_price) > 0) {
    return { id: s.id, label, ok: false, reason: `It already bills ${shiftBillingCode(s)} — cancel and re-roster it to bill a different ${t.billingItem}.` };
  }
  const blocked = moveBlock(s);
  if (blocked) return { id: s.id, label, ok: false, reason: blocked };
  const billing = resolveShiftBilling({ segment, itemId, items });
  if (billing.ok === false) return { id: s.id, label, ok: false, reason: billing.message };
  const { patch, item } = billing;
  try {
    const gate = await gateShiftFunding({
      clientId: s.client_id, segment: patch.segment, itemNumber: patch.ndis_support_item_number,
      supportCategory: patch.segment === "ndis" ? (item?.name ?? null) : null, unitPrice: patch.unit_price,
      hours: shiftHours(s.start_time, s.end_time),
    });
    if (!gate.allowed) {
      return { id: s.id, label, ok: false, reason: gate.reason === "unresolved_category"
        ? `This ${t.billingItem} can't be matched to a funding category.`
        : `Insufficient funding: $${gate.cost.toFixed(2)} exceeds the ${t.person}'s remaining ${t.budget} for this category.` };
    }
    await updateMutation("client_shifts", s.id, { ...patch, updated_at: new Date().toISOString() }, { tenantId: ctx.tenantId, userId: ctx.userId });
    if (gate.bucketId) await commitShiftFunding(gate.bucketId, gate.cost, ctx.tenantId, ctx.userId ?? "", s.id);
    void estimateAndStoreShiftCost({
      tenantId: ctx.tenantId, shiftId: s.id, userId: ctx.userId, employeeId: s.employee_id, shiftDate: s.shift_date,
      startTime: s.start_time ?? "", endTime: s.end_time ?? "", unitPrice: patch.unit_price,
      supportItemNumber: patch.ndis_support_item_number, serviceType: patch.service_type, segment: patch.segment,
      isSleepover: !!s.is_sleepover, isBrokenShift: !!s.is_broken_shift,
    });
    return { id: s.id, label, ok: true };
  } catch (e) {
    return { id: s.id, label, ok: false, reason: reasonOf(e) };
  }
}

/** Run one action over many shifts, one at a time (each write is its own check), collecting outcomes. */
export async function runEach<T>(items: T[], fn: (x: T) => Promise<Outcome>): Promise<Outcome[]> {
  const out: Outcome[] = [];
  for (const x of items) out.push(await fn(x));
  return out;
}

export function summarise(outcomes: Outcome[], verb: string): string {
  const ok = outcomes.filter((o) => o.ok).length;
  const failed = outcomes.length - ok;
  return failed === 0 ? `${ok} shift${ok === 1 ? "" : "s"} ${verb}.` : `${ok} ${verb}, ${failed} not — see why below.`;
}
