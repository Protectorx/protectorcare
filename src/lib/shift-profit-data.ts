/* eslint-disable @typescript-eslint/no-explicit-any */
// Shift profitability data: the tenant's shifts in a period, costed with the SCHADS engine the same
// way payroll resolves award coordinates. Shared by Finance → Shift profitability and the provider
// workspace's Costing & invoicing.
import { dbUntyped } from "@/integrations/supabase/db";
import { computeRateReadiness } from "@/lib/schads-engine";
import { computeShiftProfit, type ProfitShiftInput, type ProfitRow } from "@/lib/profitability";
import { segmentOf, shiftBillingCode } from "@/lib/segment-config";

export async function fetchShiftProfit(tenantId: string, from: string, to: string): Promise<{
  rows: ProfitRow[];
  readiness: ReturnType<typeof computeRateReadiness>;
  names: Map<string, string>;
  statusById: Map<string, string>;
  /** Each worker's resolved SCHADS coordinates (confirmed mapping first, then the employee record). */
  levelById: Map<string, { level: number | null; payPoint: number | null }>;
}> {
  const [shiftsRes, ratesRes, holidaysRes, staffRes, clientsRes, mappingRes, unitsRes, sahUnitsRes] = await Promise.all([
    dbUntyped.from("client_shifts")
      .select("id, shift_date, start_time, end_time, employee_id, client_id, unit_price, schads_level, is_sleepover, is_broken_shift, service_type, segment, status, ndis_support_item_number")
      .eq("tenant_id", tenantId)
      .gte("shift_date", from).lte("shift_date", to)
      .order("shift_date", { ascending: false })
      .limit(2000),
    dbUntyped.from("schads_pay_rates")
      .select("classification_level, pay_point, stream, employment_type, base_hourly_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading, overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance, is_active, source, verified_at")
      .eq("tenant_id", tenantId),
    // The organisation's effective calendar in ITS state (shared + its own overrides). Reading the
    // raw table here counted every state's holidays (a WA-only day penalised an NSW shift).
    dbUntyped.rpc("effective_public_holidays", { _jurisdiction: null, _from: from, _to: to }),
    dbUntyped.from("employees").select("id, full_name, schads_level, schads_pay_point, schads_employment_type").eq("tenant_id", tenantId),
    dbUntyped.from("clients").select("id, name").eq("tenant_id", tenantId),
    dbUntyped.from("schads_worker_mapping")
      .select("employee_id, stream, classification_level, pay_point, employment_type")
      .eq("tenant_id", tenantId).eq("status", "confirmed"),
    dbUntyped.from("ndis_price_guide")
      .select("support_item_number, unit")
      .eq("tenant_id", tenantId),
    // Aged-care shifts bill a Support at Home service code, which lives in a
    // different table entirely. Reading only ndis_price_guide left every SaH
    // shift unit-less, so per-occurrence services were revenued as hours x price.
    dbUntyped.from("sah_price_guide")
      .select("service_code, unit")
      .eq("tenant_id", tenantId),
  ]);
  if (shiftsRes.error) throw new Error(shiftsRes.error.message);
  if (holidaysRes.error) throw new Error(`Couldn't load public holidays: ${holidaysRes.error.message}`);
  // A failed rate / classification read must not read as "no award rates" or "unmapped workers".
  if (ratesRes.error) throw new Error(`Couldn't load award rates: ${ratesRes.error.message}`);
  if (mappingRes.error) throw new Error(`Couldn't load worker classifications: ${mappingRes.error.message}`);

  const holidays = (holidaysRes.data ?? []).map((h: any) => String(h.holiday_date).slice(0, 10));
  const rates = (ratesRes.data ?? []) as any[];

  // Resolve each worker's award coordinates the way payroll does: confirmed
  // mapping first, employee record second. Without this, every shift costed
  // at whatever level happened to be cheapest — margins were fiction.
  const profiles = new Map<string, { level: number | null; payPoint: number | null; stream: string | null; employmentType: string; isCasual: boolean }>();
  for (const e of (staffRes.data ?? []) as any[]) {
    const et = String(e.schads_employment_type || "").toLowerCase() === "casual" ? "casual" : "full_time_part_time";
    profiles.set(e.id, { level: e.schads_level ?? null, payPoint: e.schads_pay_point ?? null, stream: null, employmentType: et, isCasual: et === "casual" });
  }
  for (const m of (mappingRes.data ?? []) as any[]) {
    const et = m.employment_type ?? "full_time_part_time";
    profiles.set(m.employee_id, { level: m.classification_level ?? null, payPoint: m.pay_point ?? null, stream: m.stream ?? null, employmentType: et, isCasual: et === "casual" });
  }

  // Catalogue units so per-occurrence items (sleepover Each) report their
  // price once as revenue, matching the billing fix — not hours x price.
  // Keyed per segment so an NDIS item number can never resolve a unit for an
  // aged-care service code (or the reverse).
  const unitByItem = new Map<string, string>();
  for (const u of (unitsRes.data ?? []) as any[]) {
    if (u.support_item_number && u.unit) unitByItem.set(`ndis:${u.support_item_number}`, u.unit);
  }
  for (const u of (sahUnitsRes.data ?? []) as any[]) {
    if (u.service_code && u.unit) unitByItem.set(`aged_care:${u.service_code}`, u.unit);
  }

  const rows: ProfitRow[] = (shiftsRes.data ?? []).map((s: any) => {
    const p = s.employee_id ? profiles.get(s.employee_id) : undefined;
    const seg = segmentOf(s);
    const code = shiftBillingCode(s);
    return computeShiftProfit({
      ...(s as ProfitShiftInput),
      schads_level: p?.level ?? s.schads_level ?? null,
      pay_point: p?.payPoint ?? null,
      stream: p?.stream ?? null,
      employment_type: p?.employmentType ?? null,
      is_casual: p?.isCasual ?? false,
      billing_unit: code ? unitByItem.get(`${seg}:${code}`) ?? null : null,
    }, rates, holidays);
  });
  const names = new Map<string, string>();
  for (const e of staffRes.data ?? []) names.set(e.id, e.full_name ?? e.id);
  for (const c of clientsRes.data ?? []) names.set(c.id, c.name ?? c.id);
  const statusById = new Map<string, string>();
  for (const s of (shiftsRes.data ?? []) as any[]) statusById.set(s.id, s.status);
  const levelById = new Map<string, { level: number | null; payPoint: number | null }>();
  for (const [id, p] of profiles) levelById.set(id, { level: p.level, payPoint: p.payPoint });
  return { rows, readiness: computeRateReadiness(rates), names, statusById, levelById };
}
