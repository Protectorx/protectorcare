import { orgToday } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { haversineDistance } from "@/lib/geofence-engine";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { gateShiftFunding, commitShiftFunding, hoursBetween } from "@/lib/budget-consumption";
import { logAuditAction } from "@/lib/audit-log";
import { segmentOf } from "@/lib/segment-config";
import { orThrow, writeOrThrow } from "@/lib/db-result";

export interface AllocationCandidate {
  employeeId: string;
  fullName: string;
  distanceKm: number | null;
  matchScore: number;
  schadsLevel: number | null;
  hasRequiredSkills: boolean;
  isAvailable: boolean;
  isExcluded: boolean;
}

interface AllocationCriteria {
  tenantId: string;
  clientId: string;
  shiftDate: string;
  startTime: string;
  endTime: string;
  requiredSkills?: string[];
  schadsLevel?: number;
  clientLat?: number | null;
  clientLng?: number | null;
  excludeEmployeeIds?: string[];
  // Umbrella restriction: when true, only consider workers belonging to `providerId`
  // (null = in-house PRTCAS pool). Used so a sick worker's shift is re-offered within
  // the SAME subcontractor umbrella, not across providers.
  restrictToProvider?: boolean;
  providerId?: string | null;
}

/**
 * Worker Allocation Engine — scores and ranks workers for shift assignment.
 *
 * Scoring weights:
 * - Distance (nearest first): 30 pts max
 * - Certifications match: 25 pts max
 * - Availability match: 20 pts max
 * - SCHADS level match: 15 pts max
 * - No exclusions: 10 pts (binary)
 */
export async function rankCandidates(criteria: AllocationCriteria): Promise<AllocationCandidate[]> {
  const {
    tenantId, clientId, shiftDate, startTime, endTime,
    requiredSkills = [], schadsLevel, clientLat, clientLng,
    excludeEmployeeIds = [], restrictToProvider = false, providerId = null,
  } = criteria;

  // 1. Fetch all active employees (dbUntyped — provider_id post-dates generated types).
  // Every read below throws on failure: an empty exclusion, leave or compliance list on an outage would
  // offer a client a worker they excluded, or a worker who is on leave or not cleared.
  const employeesRaw = orThrow(await dbUntyped
    .from("employees")
    .select("id, full_name, schads_level, provider_id")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .is("deleted_at", null), "the active workers");

  const allEmployees = (employeesRaw as Array<{ id: string; full_name: string; schads_level: number | null; provider_id: string | null }>) || [];
  if (!allEmployees.length) return [];

  // Umbrella restriction: keep only workers in the same provider (null = in-house).
  const employees = restrictToProvider
    ? allEmployees.filter((e) => (e.provider_id ?? null) === (providerId ?? null))
    : allEmployees;
  if (!employees.length) return [];

  // 2. Fetch exclusions for this client
  const exclusions = orThrow(await dbUntyped
    .from("worker_exclusions")
    .select("employee_id")
    .eq("tenant_id", tenantId)
    .eq("client_id", clientId), "the client's excluded workers");

  const excludedSet = new Set([
    ...(exclusions?.map((e: any) => e.employee_id) || []),
    ...excludeEmployeeIds,
  ]);

  // 3. Fetch availability for the shift day
  const dayOfWeek = new Date(shiftDate).getDay();
  const availabilities = orThrow(await dbUntyped
    .from("worker_availability")
    .select("employee_id, start_time, end_time")
    .eq("tenant_id", tenantId)
    .eq("day_of_week", dayOfWeek), "the workers' availability");

  const availMap = new Map<string, { start: string; end: string }[]>();
  for (const a of availabilities || []) {
    const list = availMap.get(a.employee_id) || [];
    list.push({ start: a.start_time, end: a.end_time });
    availMap.set(a.employee_id, list);
  }

  // 4. Fetch existing shifts on that date to check conflicts
  const existingShifts = orThrow(await supabase
    .from("client_shifts")
    .select("employee_id, start_time, end_time")
    .eq("tenant_id", tenantId)
    .eq("shift_date", shiftDate)
    .not("status", "in", "(cancelled,sick)"), "the day's existing shifts");

  const busyMap = new Map<string, { start: string; end: string }[]>();
  for (const s of existingShifts || []) {
    if (!s.employee_id) continue;
    const list = busyMap.get(s.employee_id) || [];
    list.push({ start: s.start_time, end: s.end_time });
    busyMap.set(s.employee_id, list);
  }

  // 4b. Workers who are unavailable (recurring/one-off) or on approved leave for this slot — exclude.
  const conflictedSet = new Set<string>();
  const unavail = orThrow(await dbUntyped
    .from("worker_unavailability")
    .select("employee_id, is_recurring, day_of_week, start_date, end_date, start_time, end_time")
    .eq("tenant_id", tenantId), "the workers' unavailability");
  for (const u of (unavail as any[]) || []) {
    const dayMatch = u.is_recurring
      ? u.day_of_week === dayOfWeek
      : !!u.start_date && shiftDate >= u.start_date && shiftDate <= (u.end_date || u.start_date);
    if (!dayMatch) continue;
    const timeMatch = !u.start_time || !u.end_time || (startTime < u.end_time && endTime > u.start_time);
    if (timeMatch) conflictedSet.add(u.employee_id);
  }
  const approvedLeave = orThrow(await dbUntyped
    .from("leave_requests")
    .select("employee_id")
    .eq("tenant_id", tenantId).eq("status", "approved")
    .lte("start_date", shiftDate).gte("end_date", shiftDate), "approved leave");
  for (const l of (approvedLeave as any[]) || []) conflictedSet.add(l.employee_id);

  // 4c. Screening/compliance HARD FILTER — ahead of availability (addendum §3:
  // "smart matching must treat screening state as a hard filter, ahead of
  // availability"). Same predicate as the DB gate (worker_compliance_gap /
  // trg_shift_screening_gate), evaluated against the SHIFT date: a
  // non-compliant worker is never a candidate, so ranking can no longer pick
  // one and leave the shift unassigned, and rebidding never offers one.
  const screeningBlockedSet = new Set<string>();
  const blockingDocs = orThrow(await dbUntyped
    .from("document_compliance")
    .select("employee_id, status, expiry_date")
    .eq("tenant_id", tenantId)
    .eq("blocks_shifts", true), "the workers' screening documents");
  for (const d of (blockingDocs as any[]) || []) {
    const badStatus = !d.status || !["valid", "verified", "approved"].includes(String(d.status));
    const expired = !!d.expiry_date && String(d.expiry_date) < shiftDate;
    if (badStatus || expired) screeningBlockedSet.add(d.employee_id);
  }

  // 5. Fetch skills for all employees if required
  const skillMap = new Map<string, Set<string>>();
  if (requiredSkills.length > 0) {
    const skills = orThrow(await supabase
      .from("carer_skills")
      .select("employee_id, skill_type")
      .eq("tenant_id", tenantId), "the workers' skills");

    for (const s of skills || []) {
      const set = skillMap.get(s.employee_id) || new Set();
      set.add(s.skill_type.toLowerCase());
      skillMap.set(s.employee_id, set);
    }
  }

  // 6. Score each employee
  const candidates: AllocationCandidate[] = [];

  for (const emp of employees) {
    if (screeningBlockedSet.has(emp.id)) continue; // screening gate — never a candidate
    const isExcluded = excludedSet.has(emp.id);

    // Check time conflicts
    const busy = busyMap.get(emp.id) || [];
    const hasConflict = busy.some(b => b.start < endTime && b.end > startTime);
    if (hasConflict) continue; // Skip entirely — can't work this shift
    if (conflictedSet.has(emp.id)) continue; // unavailable or on approved leave for this slot

    // Availability score (20 pts)
    const avail = availMap.get(emp.id);
    const isAvailable = !avail?.length || avail.some(a => a.start <= startTime && a.end >= endTime);
    const availScore = isAvailable ? 20 : 0;

    // Distance score (30 pts) — we'd need employee geocoding, approximate for now
    const distanceKm: number | null = null;
    let distScore = 15; // Default mid-score if no location data
    if (clientLat && clientLng) {
      // In production, we'd geocode employee addresses; for now use a placeholder
      distScore = 15;
    }

    // Skills score (25 pts)
    const empSkills = skillMap.get(emp.id) || new Set();
    const hasAllSkills = requiredSkills.every(s => empSkills.has(s.toLowerCase()));
    const skillScore = requiredSkills.length === 0 ? 25 : hasAllSkills ? 25 : 0;

    // SCHADS level score (15 pts)
    let schadsScore = 10;
    if (schadsLevel && emp.schads_level) {
      schadsScore = emp.schads_level >= schadsLevel ? 15 : Math.max(0, 15 - (schadsLevel - emp.schads_level) * 5);
    }

    // Exclusion score (10 pts)
    const exclusionScore = isExcluded ? 0 : 10;

    const totalScore = availScore + distScore + skillScore + schadsScore + exclusionScore;

    candidates.push({
      employeeId: emp.id,
      fullName: emp.full_name,
      distanceKm,
      matchScore: totalScore,
      schadsLevel: emp.schads_level,
      hasRequiredSkills: hasAllSkills,
      isAvailable,
      isExcluded,
    });
  }

  // Sort by score descending
  candidates.sort((a, b) => b.matchScore - a.matchScore);

  return candidates;
}

/**
 * Auto-assign the top-ranked candidate to a shift.
 */
export async function autoAssignShift(
  tenantId: string,
  shiftId: string,
  userId: string
): Promise<{ assigned: boolean; employeeId?: string; fullName?: string; reason?: string }> {
  // dbUntyped: is_sleepover/is_broken_shift postdate the generated client types.
  const shift = orThrow(await dbUntyped
    .from("client_shifts")
    .select("client_id, shift_date, start_time, end_time, schads_level, unit_price, segment, ndis_support_item_number, service_type, notes, is_sleepover, is_broken_shift")
    .eq("id", shiftId)
    .maybeSingle(), "the shift");

  if (!shift) return { assigned: false };

  // Which scheme this shift belongs to decides which billing column carries the
  // item. Passing ndis_support_item_number regardless of segment sent an aged-care
  // shift's (usually null, occasionally stale) NDIS item into the funding gate and
  // into the roster-time cost estimate.
  const shiftSegment = segmentOf(shift as { segment?: string | null });
  const shiftItemNumber = shiftSegment === "ndis"
    ? (shift as { ndis_support_item_number?: string | null }).ndis_support_item_number ?? null
    : null;
  const shiftServiceType = shiftSegment === "aged_care"
    ? (shift as { service_type?: string | null }).service_type ?? null
    : null;

  // Funding gate (commit-at-roster). Per operator rule: if the category budget can't
  // cover this shift — or an NDIS item can't be resolved to a category — the AI must NOT
  // auto-allocate. Leave the shift unassigned and flag it for support-coordinator review.
  const gate = await gateShiftFunding({
    clientId: (shift as { client_id: string }).client_id,
    segment: shiftSegment,
    itemNumber: shiftItemNumber,
    supportCategory: null,
    unitPrice: (shift as { unit_price?: number | null }).unit_price,
    hours: hoursBetween((shift as { start_time?: string }).start_time, (shift as { end_time?: string }).end_time),
  });
  if (!gate.allowed) {
    const prior = (shift as { notes?: string | null }).notes;
    writeOrThrow(await supabase.from("client_shifts").update({
      notes: `${prior ? prior + " " : ""}⚠ FUNDING REVIEW (${gate.reason}): not auto-allocated — needs support-coordinator review.`,
      updated_at: new Date().toISOString(),
    }).eq("id", shiftId), "flag the shift for funding review");
    logAuditAction(tenantId, userId, "shift_funding_blocked", "client_shift", shiftId, null, {
      reason: gate.reason, cost: gate.cost,
    });
    return { assigned: false };
  }

  // Get client location for distance scoring
  const client = orThrow(await supabase
    .from("clients")
    .select("latitude, longitude")
    .eq("id", shift.client_id)
    .maybeSingle(), "the client's location");

  const candidates = await rankCandidates({
    tenantId,
    clientId: shift.client_id,
    shiftDate: shift.shift_date,
    startTime: shift.start_time,
    endTime: shift.end_time,
    schadsLevel: shift.schads_level || undefined,
    clientLat: client?.latitude,
    clientLng: client?.longitude,
  });

  const best = candidates.find(c => !c.isExcluded && c.isAvailable && c.matchScore >= 50);
  if (!best) return { assigned: false };

  // #1 HARD BLOCK: a worker with an expired/invalid shift-blocking compliance document
  // (worker screening / police check, Cert III/IV, car/public-liability/professional-
  // indemnity/WorkCover insurance) cannot be rostered. For a subcontractor worker this is a
  // two-strike compliance fault.
  const today = orgToday();
  const docs = orThrow(await dbUntyped.from("document_compliance")
    .select("expiry_date, status")
    .eq("tenant_id", tenantId)
    .eq("employee_id", best.employeeId)
    .eq("blocks_shifts", true), "the worker's screening documents");
  const hasComplianceGap = ((docs as Array<{ expiry_date: string | null; status: string | null }> | null) || [])
    .some((d) => (d.expiry_date && d.expiry_date < today) || !["valid", "verified", "approved"].includes(String(d.status)));
  if (hasComplianceGap) {
    const prior = (shift as { notes?: string | null }).notes;
    writeOrThrow(await supabase.from("client_shifts").update({
      notes: `${prior ? prior + " " : ""}⚠ COMPLIANCE BLOCK: worker has an expired/invalid screening/insurance document — not auto-rostered. Needs review.`,
      updated_at: new Date().toISOString(),
    }).eq("id", shiftId), "flag the shift for compliance review");
    const emp = orThrow(await dbUntyped.from("employees").select("provider_id").eq("id", best.employeeId).maybeSingle(),
      "the worker's provider");
    const pid = (emp as { provider_id?: string | null } | null)?.provider_id ?? null;
    if (pid) {
      try {
        await (supabase.rpc as unknown as (fn: string, a: Record<string, unknown>) => Promise<unknown>)(
          "record_contractor_fault",
          { _tenant: tenantId, _provider: pid, _type: "worker_screening",
            _detail: "Worker blocked at rostering: expired/invalid compliance document",
            _shift: shiftId, _employee: best.employeeId });
      } catch { /* non-fatal */ }
    }
    logAuditAction(tenantId, userId, "shift_compliance_blocked", "client_shift", shiftId, null, { employee_id: best.employeeId });
    return { assigned: false };
  }

  // The database can still refuse (e.g. the worker is double-booked by an overnight shift the ranking
  // didn't see) — that is not an assignment.
  const { error: assignError } = await supabase
    .from("client_shifts")
    .update({ employee_id: best.employeeId, status: "scheduled", updated_at: new Date().toISOString() })
    .eq("id", shiftId);
  if (assignError) return { assigned: false, reason: assignError.message };

  // Persist the roster-time margin: what this assignment is expected to cost
  // and earn, under which award interpretation. Best-effort by contract.
  const { estimateAndStoreShiftCost } = await import("@/lib/shift-cost-estimate");
  void estimateAndStoreShiftCost({
    tenantId, shiftId, userId,
    employeeId: best.employeeId,
    shiftDate: shift.shift_date,
    startTime: shift.start_time || "09:00",
    endTime: shift.end_time || "17:00",
    unitPrice: (shift as { unit_price?: number | null }).unit_price ?? null,
    segment: shiftSegment,
    supportItemNumber: shiftItemNumber,
    serviceType: shiftServiceType,
    isSleepover: !!(shift as { is_sleepover?: boolean }).is_sleepover,
    isBrokenShift: !!(shift as { is_broken_shift?: boolean }).is_broken_shift,
  });

  // Reserve the shift's cost against the funding bucket (converts to a debit at invoice).
  if (gate.bucketId) await commitShiftFunding(gate.bucketId, gate.cost, tenantId, userId, shiftId);

  return { assigned: true, employeeId: best.employeeId, fullName: best.fullName };
}

/** A sick call: a worker could not work a rostered shift (shift_sick_calls). */
export type AbsenceKind = "sick" | "declined";

export interface SickCallCoverProposal {
  /** Replacements within the sick worker's provider, best first: never the sick worker or a worker the client
   *  excluded. Workers whose stated availability does not cover the shift are kept (isAvailable false). */
  candidates: AllocationCandidate[];
  /** The ones to tick for the manager to approve: the top five who are available. */
  proposedIds: string[];
}

/**
 * Sick-call cover, step 2 of 3 (work board P06).
 *
 * 1. The worker reports the call (worker app or worker portal), or the office records it: report_shift_absence /
 *    worker_mobile_report_absence. That releases the shift, raises a shift alert and tells the managers.
 * 2. This ranks the replacements and proposes the top five. Umbrella rule: only workers of the sick worker's
 *    provider (null = the in-house pool), so a subcontractor's shift stays with that subcontractor. It writes
 *    nothing, and a failed read throws rather than ranking on a partial picture (a provider read as null would
 *    re-offer the shift to the in-house pool).
 * 3. The manager approves who to offer it to: approveSickCallCover, which sends the offers through
 *    broadcast_shift_offer (first to accept wins; leave, double booking and compliance are checked at accept).
 */
export async function triggerSickLeaveReplacement(
  tenantId: string,
  shiftId: string,
  sickEmployeeId: string | null,
): Promise<SickCallCoverProposal> {
  // Without the sick worker there is no provider to keep the shift within; ranking the in-house pool instead could
  // hand a subcontractor's shift to PRTCAS.
  if (!sickEmployeeId) throw new Error("The worker who called in is no longer on file, so their provider is unknown. Broadcast from the shift instead.");
  const shift = orThrow(await supabase
    .from("client_shifts")
    .select("client_id, shift_date, start_time, end_time, schads_level")
    .eq("id", shiftId)
    .maybeSingle(), "the shift");
  if (!shift) return { candidates: [], proposedIds: [] };

  const client = orThrow(await supabase
    .from("clients")
    .select("latitude, longitude")
    .eq("id", shift.client_id)
    .maybeSingle(), "the client's location");

  const sickWorker = orThrow(await dbUntyped
    .from("employees").select("provider_id").eq("id", sickEmployeeId).maybeSingle(), "the sick worker's provider");
  const providerId = (sickWorker as { provider_id?: string | null } | null)?.provider_id ?? null;

  const ranked = await rankCandidates({
    tenantId,
    clientId: shift.client_id,
    shiftDate: shift.shift_date,
    startTime: shift.start_time,
    endTime: shift.end_time,
    schadsLevel: shift.schads_level || undefined,
    clientLat: client?.latitude,
    clientLng: client?.longitude,
    excludeEmployeeIds: [sickEmployeeId],
    restrictToProvider: true,
    providerId,
  });

  const candidates = ranked.filter((c) => !c.isExcluded && c.employeeId !== sickEmployeeId);
  const proposedIds = candidates.filter((c) => c.isAvailable).slice(0, 5).map((c) => c.employeeId);
  return { candidates, proposedIds };
}

/** Step 1 from the office or the signed-in worker portal: the shift's worker cannot work it. */
export async function reportShiftAbsence(shiftId: string, kind: AbsenceKind, reason?: string | null): Promise<{ sick_call_id: string }> {
  const { data, error } = await dbRpc<{ sick_call_id: string }>("report_shift_absence", {
    p_shift_id: shiftId, p_kind: kind, p_reason: reason?.trim() || null,
  });
  if (error) throw new Error(error.message);
  return data as { sick_call_id: string };
}

/** Step 3: the manager approves the workers to offer the shift to. Can be repeated to offer to more. */
export async function approveSickCallCover(sickCallId: string, employeeIds: string[], note?: string | null): Promise<{ offered: number }> {
  if (employeeIds.length === 0) throw new Error("Choose at least one worker to offer the shift to.");
  const { data, error } = await dbRpc<{ offered: number }>("approve_sick_call_cover", {
    p_sick_call_id: sickCallId, p_employee_ids: employeeIds, p_note: note?.trim() || null, p_expires_at: null,
  });
  if (error) throw new Error(error.message);
  return data as { offered: number };
}
