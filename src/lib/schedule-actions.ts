// Writes the Schedule makes on existing shifts — a drag, the panel's Approve, Bulk edit. One place, so
// every path runs the same pre-checks and reports per shift what happened. The database re-checks each
// write it guards (client overlap, screening on a worker change, qualifications, subcontractor
// partition, pay lock); the checks it does NOT make on these writes (the worker's other shifts, leave,
// screening on a new date for the same worker) are made here first.
import { format } from "date-fns";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { updateMutation } from "@/lib/migrate-mutation";
import { gateShiftFunding, commitShiftFunding } from "@/lib/budget-consumption";
import { estimateAndStoreShiftCost } from "@/lib/shift-cost-estimate";
import { addDays, shiftHours } from "@/lib/roster";
import { approvalBlock, firstClash, moveBlock, time12, timeLock, type MovePatch, type ScheduleShift } from "@/lib/schedule";
import { resolveShiftBilling, segmentConfig, segmentOf, shiftBillingCode, type BillingItem } from "@/lib/segment-config";

export interface ActionCtx { tenantId: string; userId: string | undefined }
// `reason` is set whenever ok is false; `warning` when it was done but a follow-on step failed (the
// project compiles without strictNullChecks, so a true|false discriminated union does not narrow).
export type Outcome = { id: string; label: string; ok: boolean; reason?: string; warning?: string };

export const shiftLabel = (s: ScheduleShift) =>
  `${s.clients?.name ?? "Client"} · ${s.shift_date} ${s.start_time?.slice(0, 5) ?? ""}`;

/** Postgres / PostgREST errors carry the trigger's own message — that is the reason shown. */
const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e));
const dayText = (iso: string) => format(new Date(`${iso}T00:00:00`), "EEE d MMM");

/**
 * Why this worker can't take these hours, or null. A failed check is a refusal, never "clear".
 * `sameWorker` = the worker isn't changing (only the date is), so the screening gate — which the
 * database runs only when the worker changes — is checked here for the new date.
 */
export async function workerBlock(
  employeeId: string, date: string, start: string | null, end: string | null, excludeShiftId: string | null, sameWorker: boolean,
): Promise<string | null> {
  if (sameWorker) {
    const { data, error } = await dbRpc<string | null>("worker_compliance_gap", { _employee: employeeId, _on: date });
    if (error) return `Couldn't check the worker's screening for ${dayText(date)}: ${error.message}`;
    if (data) return `Cannot roster this worker on ${dayText(date)}: ${data}.`;
  }
  const conflicts = await dbRpc<{ unavailable?: boolean; on_leave?: boolean }>("worker_roster_conflicts", {
    _employee_id: employeeId, _date: date, _start: start, _end: end,
  });
  if (conflicts.error) return `Couldn't check leave and availability: ${conflicts.error.message}`;
  if (conflicts.data?.on_leave) return `The worker is on approved leave on ${dayText(date)}. Open the shift and use Edit to roster them anyway.`;
  if (conflicts.data?.unavailable) return `The worker has marked themselves unavailable then. Open the shift and use Edit to roster them anyway.`;
  try {
    return await workerClash(employeeId, date, start, end, excludeShiftId);
  } catch (e) {
    return `Couldn't check the worker's other shifts: ${reasonOf(e)}`;
  }
}

/**
 * The worker's other live shift whose hours overlap these, described, or null. Throws when the check
 * can't run. The database doesn't stop a worker being double-booked (only a client), so every
 * Schedule write checks here; the worker's offer-accept path refuses it the same way.
 */
export async function workerClash(employeeId: string, date: string, start: string | null, end: string | null, excludeShiftId: string | null): Promise<string | null> {
  // Their other shifts from the day before (overnight) to the day after.
  let q = dbUntyped.from("client_shifts").select("id, shift_date, start_time, end_time, clients:client_id(name)")
    .eq("employee_id", employeeId).neq("status", "cancelled").gte("shift_date", addDays(date, -1)).lte("shift_date", addDays(date, 1));
  if (excludeShiftId) q = q.neq("id", excludeShiftId);
  const { data: others, error } = await q;
  if (error) throw error;
  type Other = { id: string; shift_date: string; start_time: string | null; end_time: string | null; clients: { name: string | null } | null };
  const clash = firstClash({ shift_date: date, start_time: start, end_time: end }, (others ?? []) as Other[]);
  return clash
    ? `The worker already has ${clash.clients?.name ?? "a shift"} ${time12(clash.start_time)}–${time12(clash.end_time)} on ${dayText(clash.shift_date)} — the hours overlap.`
    : null;
}

/** Pending offers for a shift that is now filled or on another day are withdrawn, so no worker accepts a stale one. */
export async function withdrawOffers(shiftId: string): Promise<string | undefined> {
  const { error } = await dbUntyped.from("shift_offers").update({ status: "expired", responded_at: new Date().toISOString() })
    .eq("shift_id", shiftId).eq("status", "pending");
  return error ? `Its pending offers couldn't be withdrawn (${error.message}) — workers may still see them.` : undefined;
}

/** Move (drag) or reassign a shift. Refreshes the roster-time cost snapshot for the new worker / day. */
export async function moveShift(s: ScheduleShift, patch: MovePatch, ctx: ActionCtx): Promise<Outcome> {
  const label = shiftLabel(s);
  const blocked = moveBlock(s) ?? (patch.shift_date && patch.shift_date !== s.shift_date ? timeLock(s) : null);
  if (blocked) return { id: s.id, label, ok: false, reason: blocked };
  const employeeId = patch.employee_id !== undefined ? patch.employee_id : s.employee_id;
  const date = patch.shift_date ?? s.shift_date;
  if (employeeId) {
    const why = await workerBlock(employeeId, date, s.start_time, s.end_time, s.id, patch.employee_id === undefined);
    if (why) return { id: s.id, label, ok: false, reason: why };
  }
  try {
    await updateMutation("client_shifts", s.id, { ...patch, updated_at: new Date().toISOString() }, { tenantId: ctx.tenantId, userId: ctx.userId });
  } catch (e) {
    return { id: s.id, label, ok: false, reason: reasonOf(e) };
  }
  const warning = !s.employee_id && (employeeId || patch.shift_date) ? await withdrawOffers(s.id) : undefined;
  await estimateAndStoreShiftCost({
    tenantId: ctx.tenantId, shiftId: s.id, userId: ctx.userId, employeeId,
    shiftDate: date, startTime: s.start_time ?? "", endTime: s.end_time ?? "",
    unitPrice: Number(s.unit_price) || null, supportItemNumber: s.ndis_support_item_number,
    serviceType: s.service_type, segment: s.segment, isSleepover: !!s.is_sleepover, isBrokenShift: !!s.is_broken_shift,
  });
  return { id: s.id, label, ok: true, warning };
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
  // The client's own program decides the price list (as the form does) — older template shifts were
  // sometimes filed under the wrong one; the patch below re-files them.
  const segment = segmentOf(s.clients?.segment ? s.clients : s.segment);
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
    const held = gate.bucketId ? await commitShiftFunding(gate.bucketId, gate.cost, ctx.tenantId, ctx.userId ?? "", s.id) : true;
    await estimateAndStoreShiftCost({
      tenantId: ctx.tenantId, shiftId: s.id, userId: ctx.userId, employeeId: s.employee_id, shiftDate: s.shift_date,
      startTime: s.start_time ?? "", endTime: s.end_time ?? "", unitPrice: patch.unit_price,
      supportItemNumber: patch.ndis_support_item_number, serviceType: patch.service_type, segment: patch.segment,
      isSleepover: !!s.is_sleepover, isBrokenShift: !!s.is_broken_shift,
    });
    return { id: s.id, label, ok: true, warning: held ? undefined : `The budget hold of $${gate.cost.toFixed(2)} wasn't recorded — the ${t.budget} still shows it as available.` };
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
  const warned = outcomes.filter((o) => o.ok && o.warning).length;
  const tail = warned ? `, ${warned} with a problem` : "";
  return failed === 0 ? `${ok} shift${ok === 1 ? "" : "s"} ${verb}${tail}.` : `${ok} ${verb}${tail}, ${failed} not — see why below.`;
}
