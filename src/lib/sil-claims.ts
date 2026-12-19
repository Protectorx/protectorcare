// SIL reconciliation persistence + 0138 claim generation.
//
// Data flow: loadReconInputs pulls the house's active RoC versions, completed
// coverage, absences, sleepover logs, tenant 0138 prices, the house's NDIS price
// region (national / remote / very remote, from its postcode) and public holidays;
// reconcileSil (pure) turns that into lines; saveReconciliation persists the
// run for review; generateSilClaims writes ndis_claims rows — through the
// A2-hardened gates (registration, claim window, price warn) — and only then
// marks the run claimed, freezing its lines.
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { fetchHolidayDates, jurisdictionFromTimezone } from "@/lib/holidays";
import { addDays } from "@/lib/sil-reconcile";
import { RATES } from "@/lib/rates-engine";
import { lookupNdisRemoteness } from "@/lib/ndis-claim-repo";
import {
  parseAuPostcode, priceForRegion, type NdisRegion, type RegionalPrices,
} from "@/lib/ndis-remoteness";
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
  /** The tenant's price-guide row for each 0138 item (national, remote and very remote prices). */
  pricesByItem: Record<string, RegionalPrices>;
  /** Where the house is and the NDIS price region on each day of the period. */
  pricing: SilPricingRegion;
}

/** Where a SIL house is, for NDIS remoteness pricing: its own postcode and suburb, else a postcode
 *  at the end of its free-text address. */
export interface SilHouseLocation {
  postcode: string | null;
  locality: string | null;
  source: "house" | "address_text" | "none";
}

export function silHouseLocation(house: { postcode?: string | null; suburb?: string | null; address?: string | null }): SilHouseLocation {
  const own = String(house.postcode ?? "").trim();
  if (/^\d{4}$/.test(own)) {
    return { postcode: own, locality: String(house.suburb ?? "").trim() || null, source: "house" };
  }
  const parsed = parseAuPostcode(house.address);
  if (parsed) return { postcode: parsed, locality: String(house.suburb ?? "").trim() || null, source: "address_text" };
  return { postcode: null, locality: null, source: "none" };
}

export interface SilPricingRegion extends SilHouseLocation {
  /** Region by service date (YYYY-MM-DD) across the period. */
  byDate: Record<string, NdisRegion>;
  /** Region at the period's first and last day (used for dates outside the map, e.g. the last
   *  night's spill into the next morning). */
  start: NdisRegion;
  end: NdisRegion;
  ambiguous: boolean;
  basis: string;
  ndisMmm: number | null;
}

function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** The house's price region for every day of the period. The classification only changes on
 *  fixed dates (a new MMM release or isolated-town list), so the ends are looked up first and the
 *  days in between only when the ends differ. */
export async function loadSilPricingRegion(
  location: SilHouseLocation,
  periodStart: string,
  periodEnd: string,
): Promise<SilPricingRegion> {
  const [first, last] = await Promise.all([
    lookupNdisRemoteness(location.postcode, location.locality, periodStart),
    lookupNdisRemoteness(location.postcode, location.locality, periodEnd),
  ]);
  const dates = datesBetween(periodStart, periodEnd);
  const byDate: Record<string, NdisRegion> = {};
  let ambiguous = first.ambiguous || last.ambiguous;
  if (first.region === last.region) {
    for (const d of dates) byDate[d] = first.region;
  } else {
    const each = await Promise.all(dates.map((d) => lookupNdisRemoteness(location.postcode, location.locality, d)));
    dates.forEach((d, i) => { byDate[d] = each[i].region; ambiguous = ambiguous || each[i].ambiguous; });
  }
  return {
    ...location, byDate, start: first.region, end: last.region, ambiguous,
    basis: first.basis, ndisMmm: first.ndis_mmm,
  };
}

/** Unit price for an item on a date: the tenant's price-guide price for the house's region that
 *  day (no remote amount on the item means no loading: the national price). */
export function silPriceFor(
  pricesByItem: Record<string, RegionalPrices>,
  pricing: Pick<SilPricingRegion, "byDate" | "start" | "end">,
  periodEnd: string,
): (item: string, date: string) => number | null {
  return (item, date) => {
    const row = pricesByItem[item];
    if (!row) return null;
    const region = pricing.byDate[date] ?? (date > periodEnd ? pricing.end : pricing.start);
    return priceForRegion(row, region);
  };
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
    dbUntyped.from("sil_houses").select("high_intensity, postcode, suburb, address").eq("id", houseId).single(),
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
      .select("support_item_number, price_national, price_remote, price_very_remote")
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

  // Latest guide row effective by the period end wins (rows arrive oldest first).
  const pricesByItem: Record<string, RegionalPrices> = {};
  for (const row of priceRes.data ?? []) {
    if (Number(row.price_national) > 0) pricesByItem[row.support_item_number] = row;
  }

  const pricing = await loadSilPricingRegion(silHouseLocation(houseRes.data ?? {}), periodStart, periodEnd);

  return {
    highIntensity: Boolean(houseRes.data?.high_intensity),
    versions, coverage,
    absences: absRes.data ?? [],
    sleepoverPeriods, publicHolidays, pricesByItem, pricing,
  };
}

export interface SilReconRun extends ReconResult {
  rocVersionByDate: Record<string, string>;
  datesWithoutRoc: string[];
  pricing: SilPricingRegion;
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
    priceFor: silPriceFor(inputs.pricesByItem, inputs.pricing, periodEnd),
  });
  return { ...result, rocVersionByDate, datesWithoutRoc, pricing: inputs.pricing };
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
      // The location the run was priced at: claims are generated from it, not from whatever the
      // house's address says by then.
      summary: {
        ...run.summary, dates_without_roc: run.datesWithoutRoc,
        pricing_location: { postcode: run.pricing.postcode, locality: run.pricing.locality, source: run.pricing.source },
      },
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
    .select("id, tenant_id, house_id, period_start, period_end, status, summary")
    .eq("id", reconciliationId).single();
  if (reconErr) throw new Error(reconErr.message);
  if (recon.status !== "review") throw new Error(`reconciliation is ${recon.status}, not review`);

  const { data: lines, error: lineErr } = await dbUntyped.from("sil_reconciliation_lines")
    .select("id, service_date, client_id, kind, support_item_number, unit, minutes, quantity, unit_price, amount, claim_id")
    .eq("reconciliation_id", reconciliationId);
  if (lineErr) throw new Error(lineErr.message);

  // The house is where SIL is delivered, so the claims carry it as the service address: the claim
  // trigger then caps them at the house's region, not the resident's recorded home address.
  const { data: house, error: houseErr } = await dbUntyped.from("sil_houses")
    .select("name, postcode, suburb, address").eq("id", recon.house_id).maybeSingle();
  if (houseErr) throw new Error(`Couldn't read the house's address for pricing: ${houseErr.message}`);
  const priced = (recon.summary as { pricing_location?: { postcode?: string | null; locality?: string | null } } | null)?.pricing_location;
  const houseLoc = priced
    ? { postcode: priced.postcode ?? null, locality: priced.locality ?? null }
    : silHouseLocation(house ?? {});
  // The claim gate asks for a reason when this address prices a claim above the resident's own.
  const locationReason = houseLoc.postcode
    ? `SIL delivered at ${house?.name ?? "the house"} (${[houseLoc.locality, houseLoc.postcode].filter(Boolean).join(" ")})`
    : null;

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
        delivery_mode: "in_person",
        service_postcode: houseLoc.postcode,
        service_locality: houseLoc.postcode ? houseLoc.locality : null,
        pricing_region_reason: locationReason,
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
