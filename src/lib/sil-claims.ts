// SIL reconciliation persistence + 0138 claim generation.
//
// Data flow: loadReconInputs pulls the house's active RoC versions, completed
// coverage, absences, sleepover logs, tenant 0138 prices and public holidays;
// reconcileSil (pure) turns that into lines; saveReconciliation persists the
// run for review; generateSilClaims writes ndis_claims rows — through the
// A2-hardened gates (registration, claim window, price warn) — and only then
// marks the run claimed, freezing its lines.
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { fetchHolidayDates, jurisdictionFromTimezone } from "@/lib/holidays";
import { addDays } from "@/lib/sil-reconcile";
import { RATES } from "@/lib/rates-engine";
import {
  reconcileSil,
  type AbsenceInput,
  type CoverageInput,
  type ReconLine,
  type ReconResult,
  type RocBlockInput,
  type SleepoverPeriodInput,
} from "@/lib/sil-reconcile";

interface RocVersionRow {
  id: string;
  version_no: number;
  effective_from: string;
  effective_to: string | null;
  blocks: RocBlockInput[];
}

export interface SilReconInputs {
  highIntensity: boolean;
  versions: RocVersionRow[];
  coverage: CoverageInput[];
  absences: AbsenceInput[];
  sleepoverPeriods: SleepoverPeriodInput[];
  publicHolidays: string[];
  priceByItem: Record<string, number>;
}

const SIL_ITEM_NUMBERS = [
  ...Object.values(RATES.ndis.silItems.standard),
  ...Object.values(RATES.ndis.silItems.highIntensity),
  RATES.ndis.silItems.sleepover,
];

export async function loadReconInputs(
  tenantId: string,
  houseId: string,
  periodStart: string,
  periodEnd: string,
): Promise<SilReconInputs> {
  const [houseRes, versionsRes, coverageRes, absRes, tenantRes, priceRes] = await Promise.all([
    dbUntyped.from("sil_houses").select("high_intensity").eq("id", houseId).single(),
    // Mirrors roc_version_for(house, date): active versions whose effective
    // range covers the date; supersession keeps ranges non-overlapping.
    dbUntyped.from("sil_roc_versions")
      .select("id, version_no, effective_from, effective_to, sil_roc_blocks(day_of_week, start_time, end_time, coverage_type, shares)")
      .eq("house_id", houseId).eq("status", "active")
      .lte("effective_from", periodEnd)
      .or(`effective_to.is.null,effective_to.gte.${periodStart}`),
    dbUntyped.from("sil_coverage_shifts")
      .select("id, shift_date, start_time, end_time, coverage_type, status")
      .eq("house_id", houseId)
      .gte("shift_date", periodStart).lte("shift_date", periodEnd),
    dbUntyped.from("sil_absences")
      .select("client_id, from_date, to_date, treatment, agreement_permits_irss")
      .eq("house_id", houseId)
      .lte("from_date", periodEnd).gte("to_date", periodStart),
    supabase.from("tenants").select("timezone").eq("id", tenantId).maybeSingle(),
    dbUntyped.from("ndis_price_guide")
      .select("support_item_number, price_national")
      .eq("tenant_id", tenantId)
      .in("support_item_number", SIL_ITEM_NUMBERS)
      // Only guide rows effective ON OR BEFORE the period — a future-dated
      // price version must not price today's reconciliation.
      .lte("effective_from", periodEnd)
      .order("effective_from", { ascending: true }),
  ]);
  if (houseRes.error) throw new Error(houseRes.error.message);
  if (versionsRes.error) throw new Error(versionsRes.error.message);
  if (coverageRes.error) throw new Error(coverageRes.error.message);
  if (absRes.error) throw new Error(absRes.error.message);

  const hhmm = (t: string) => t.slice(0, 5);
  const versions: RocVersionRow[] = (versionsRes.data ?? []).map((v: {
    id: string; version_no: number; effective_from: string; effective_to: string | null;
    sil_roc_blocks: Array<{ day_of_week: number; start_time: string; end_time: string; coverage_type: string; shares: Record<string, number> }>;
  }) => ({
    id: v.id, version_no: v.version_no,
    effective_from: v.effective_from, effective_to: v.effective_to,
    blocks: (v.sil_roc_blocks ?? []).map((b) => ({
      day_of_week: b.day_of_week, start_time: hhmm(b.start_time), end_time: hhmm(b.end_time),
      coverage_type: b.coverage_type, shares: b.shares ?? {},
    })),
  }));

  const coverage: CoverageInput[] = (coverageRes.data ?? []).map((c: CoverageInput) => ({
    ...c, start_time: hhmm(c.start_time), end_time: hhmm(c.end_time),
  }));

  const coverIds = coverage.map((c) => c.id);
  let sleepoverPeriods: SleepoverPeriodInput[] = [];
  if (coverIds.length > 0) {
    const { data } = await dbUntyped.from("sleepover_periods")
      .select("coverage_shift_id, start_ts, end_ts")
      .in("coverage_shift_id", coverIds);
    sleepoverPeriods = (data ?? []).filter((p: SleepoverPeriodInput) => p.coverage_shift_id);
  }

  // One day past the period: the last night's coverage crosses midnight into
  // periodEnd+1, and that date's holiday status prices the spillover bands
  // (same fix as the payroll holiday window).
  const publicHolidays = await fetchHolidayDates(
    jurisdictionFromTimezone((tenantRes.data as { timezone?: string } | null)?.timezone),
    periodStart, addDays(periodEnd, 1),
  );

  const priceByItem: Record<string, number> = {};
  for (const row of priceRes.data ?? []) {
    const p = Number(row.price_national);
    if (p > 0) priceByItem[row.support_item_number] = p;
  }

  return {
    highIntensity: Boolean(houseRes.data?.high_intensity),
    versions, coverage,
    absences: absRes.data ?? [],
    sleepoverPeriods, publicHolidays, priceByItem,
  };
}

export interface SilReconRun extends ReconResult {
  rocVersionByDate: Record<string, string>;
  datesWithoutRoc: string[];
}

export function runReconcile(
  inputs: SilReconInputs,
  periodStart: string,
  periodEnd: string,
): SilReconRun {
  const rocVersionByDate: Record<string, string> = {};
  const datesWithoutRoc: string[] = [];
  const versionFor = (date: string): RocVersionRow | undefined => {
    const hits = inputs.versions
      .filter((v) => v.effective_from <= date && (!v.effective_to || v.effective_to >= date))
      .sort((a, b) => b.version_no - a.version_no);
    return hits[0];
  };
  const result = reconcileSil({
    periodStart, periodEnd,
    highIntensity: inputs.highIntensity,
    blocksForDate: (date) => {
      const v = versionFor(date);
      if (!v) { if (!datesWithoutRoc.includes(date)) datesWithoutRoc.push(date); return []; }
      rocVersionByDate[date] = v.id;
      return v.blocks;
    },
    coverage: inputs.coverage,
    absences: inputs.absences,
    sleepoverPeriods: inputs.sleepoverPeriods,
    publicHolidays: inputs.publicHolidays,
    priceFor: (item) => inputs.priceByItem[item] ?? null,
  });
  return { ...result, rocVersionByDate, datesWithoutRoc };
}

export async function saveReconciliation(
  tenantId: string,
  houseId: string,
  periodStart: string,
  periodEnd: string,
  run: SilReconRun,
  userId?: string,
): Promise<string> {
  const { data: recon, error } = await dbUntyped.from("sil_reconciliations")
    .insert({
      tenant_id: tenantId, house_id: houseId,
      period_start: periodStart, period_end: periodEnd,
      status: "review",
      summary: { ...run.summary, dates_without_roc: run.datesWithoutRoc },
      created_by: userId ?? null,
    })
    .select("id").single();
  if (error) throw new Error(error.message);

  if (run.lines.length > 0) {
    const rows = run.lines.map((l) => ({
      tenant_id: tenantId,
      reconciliation_id: recon.id,
      service_date: l.service_date,
      client_id: l.client_id,
      kind: l.kind,
      rate_window: l.rate_window,
      support_item_number: l.support_item_number,
      unit: l.unit,
      minutes: l.minutes,
      quantity: l.quantity,
      unit_price: l.unit_price,
      amount: l.amount,
      share_fraction: l.share_fraction,
      note: l.note ?? null,
    }));
    const { error: lineErr } = await dbUntyped.from("sil_reconciliation_lines").insert(rows);
    if (lineErr) {
      await dbUntyped.from("sil_reconciliations").delete().eq("id", recon.id);
      throw new Error(lineErr.message);
    }
  }
  return recon.id as string;
}

const CLAIMABLE_KINDS = new Set(["delivered", "sleepover", "sleepover_active", "absence_irss"]);

export interface ClaimGenerationResult {
  created: number;
  failed: number;
  totalClaimed: number;
  errors: string[];
}

/**
 * Group claimable lines by (resident, item, date, claim type) and write
 * ndis_claims rows. Inserts run BEFORE the run is marked claimed (the freeze
 * trigger allows claim_id back-fills afterwards but nothing else). Failures —
 * most commonly the registration gate on unverified tenants — are surfaced
 * per group, and the run is only marked claimed when every group landed.
 */
export async function generateSilClaims(
  reconciliationId: string,
  userId?: string,
): Promise<ClaimGenerationResult> {
  const { data: recon, error: reconErr } = await dbUntyped.from("sil_reconciliations")
    .select("id, tenant_id, house_id, period_start, period_end, status")
    .eq("id", reconciliationId).single();
  if (reconErr) throw new Error(reconErr.message);
  if (recon.status !== "review") throw new Error(`reconciliation is ${recon.status}, not review`);

  const { data: lines, error: lineErr } = await dbUntyped.from("sil_reconciliation_lines")
    .select("id, service_date, client_id, kind, support_item_number, unit, minutes, quantity, unit_price, amount, claim_id")
    .eq("reconciliation_id", reconciliationId);
  if (lineErr) throw new Error(lineErr.message);

  type Line = ReconLine & { id: string; claim_id: string | null };
  const claimable = (lines as Line[]).filter(
    (l) => CLAIMABLE_KINDS.has(l.kind) && !l.claim_id && l.client_id && l.support_item_number,
  );

  const groups = new Map<string, Line[]>();
  for (const l of claimable) {
    const claimType = l.kind === "absence_irss" ? "IRSS" : "";
    const key = [l.client_id, l.support_item_number, l.service_date, claimType, l.unit].join("|");
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }

  const result: ClaimGenerationResult = { created: 0, failed: 0, totalClaimed: 0, errors: [] };
  for (const [key, group] of groups) {
    const [clientId, item, serviceDate, claimType, unit] = key.split("|");
    const amount = Math.round(group.reduce((a, l) => a + Number(l.amount), 0) * 100) / 100;
    const minutes = group.reduce((a, l) => a + l.minutes, 0);
    const quantity = unit === "H"
      ? Math.round((minutes / 60) * 100) / 100
      : Math.round(group.reduce((a, l) => a + Number(l.quantity), 0) * 10000) / 10000;
    if (amount <= 0 || quantity <= 0) continue;
    const { data: claim, error } = await dbUntyped.from("ndis_claims")
      .insert({
        tenant_id: recon.tenant_id,
        client_id: clientId,
        support_item_number: item,
        quantity,
        unit_price: Number(group[0].unit_price),
        total: amount,
        claim_date: serviceDate,
        supports_delivered_from: serviceDate,
        supports_delivered_to: serviceDate,
        hours: unit === "H" ? quantity : null,
        gst_code: "P2",
        status: "draft",
        claim_type: claimType || null,
        notes: `SIL reconciliation ${recon.period_start}–${recon.period_end} (${reconciliationId})`,
      })
      .select("id").single();
    if (error) {
      result.failed += 1;
      result.errors.push(`${serviceDate} ${item}: ${error.message}`);
      continue;
    }
    result.created += 1;
    result.totalClaimed = Math.round((result.totalClaimed + amount) * 100) / 100;
    const { error: backfillErr } = await dbUntyped.from("sil_reconciliation_lines")
      .update({ claim_id: claim.id })
      .in("id", group.map((l) => l.id));
    if (backfillErr) {
      // An unmarked line would be re-claimed on the next run — that is a
      // duplicate government claim, so it must fail the run loudly.
      result.failed += 1;
      result.errors.push(`${serviceDate} ${item}: claim ${claim.id} created but its lines could not be marked — do NOT retry before fixing: ${backfillErr.message}`);
    }
  }

  if (result.failed === 0 && result.created > 0) {
    await dbUntyped.from("sil_reconciliations")
      .update({ status: "claimed", claimed_at: new Date().toISOString(), claimed_by: userId ?? null })
      .eq("id", reconciliationId);
  }
  return result;
}
