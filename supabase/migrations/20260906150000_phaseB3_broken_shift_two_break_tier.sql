-- Phase B3 — the SCHADS two-break broken-shift tier, as data.
--
-- The FWO pay guide (MA000100, 1 Sep 2026) publishes TWO broken-shift
-- allowances: $21.81 for one unpaid break, $28.87 for two. The second cell
-- appeared nowhere in the codebase — schads_pay_rates carried only the
-- one-break value, so a day genuinely split into three engagements underpaid.
-- The tier cells live on the rate row like every other award cell (tenant
-- EBA overrides possible); the engine falls back to the canonical
-- rates-engine constants when the column is null (retired legacy rows).
--
-- Detection moves to the DAY level in the payroll run (an allowance is per
-- day, not per shift row — two flagged shifts must not pay it twice); the
-- per-shift is_broken_shift flag remains the operator's signal for a shift
-- that contains its own >60-minute unpaid break. Flag at most one shift per
-- worker-day — the completion-time record prices the flag per shift, and the
-- pay run reconciles at day level.

alter table public.schads_pay_rates
  add column if not exists broken_shift_allowance_2br numeric(8,2);

comment on column public.schads_pay_rates.broken_shift_allowance_2br is
  'SCHADS broken-shift allowance for a day with TWO unpaid breaks (three engagements). '
  'FWO pay guide 1 Sep 2026: $28.87. Null falls back to the rates-engine constant.';

-- Backfill the verified award rows. Legacy rows stay null (retired; fallback).
update public.schads_pay_rates
   set broken_shift_allowance_2br = 28.87
 where source = 'award_default' and broken_shift_allowance_2br is null;

-- ---------------------------------------------------------------------------
-- Annual refresh carries the second tier. New optional trailing param keeps
-- the existing caller (scripts/schads-annual-refresh.mjs) source-compatible.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.apply_award_rate_schedule(date, date, jsonb, numeric, numeric);
CREATE OR REPLACE FUNCTION public.apply_award_rate_schedule(
  p_effective_from date,
  p_effective_to  date,
  p_rates         jsonb,
  p_sleepover     numeric,
  p_broken_shift  numeric,
  p_broken_shift_2br numeric DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_inserted int; v_prior_closed int;
BEGIN
  UPDATE public.schads_pay_rates
     SET effective_to = p_effective_from - 1, updated_at = now()
   WHERE source = 'award_default'
     AND effective_from < p_effective_from
     AND (effective_to IS NULL OR effective_to >= p_effective_from);
  GET DIAGNOSTICS v_prior_closed = ROW_COUNT;

  INSERT INTO public.schads_pay_rates
    (tenant_id, stream, employment_type, classification_level, pay_point, description,
     base_hourly_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier,
     evening_loading, night_loading, overtime_first_2h_multiplier, overtime_after_2h_multiplier,
     sleepover_allowance, broken_shift_allowance, broken_shift_allowance_2br,
     is_active, source, effective_from, effective_to)
  SELECT t.tenant_id, v.stream, v.employment_type, v.level, v.pay_point, v.description, v.rate,
     CASE v.employment_type WHEN 'casual' THEN 1.40 ELSE 1.50 END,
     CASE v.employment_type WHEN 'casual' THEN 1.80 ELSE 2.00 END,
     CASE v.employment_type WHEN 'casual' THEN 2.20 ELSE 2.50 END,
     CASE v.employment_type WHEN 'casual' THEN 0.10 ELSE 0.125 END,
     CASE v.employment_type WHEN 'casual' THEN 0.12 ELSE 0.15 END,
     CASE v.employment_type WHEN 'casual' THEN 1.40 ELSE 1.50 END,
     CASE v.employment_type WHEN 'casual' THEN 1.80 ELSE 2.00 END,
     p_sleepover, p_broken_shift, p_broken_shift_2br,
     t.cut_over, 'award_default', p_effective_from, p_effective_to
  FROM (
    SELECT tenant_id, bool_or(is_active) AS cut_over
      FROM public.schads_pay_rates
     WHERE source = 'award_default'
     GROUP BY tenant_id
  ) t
  CROSS JOIN LATERAL jsonb_to_recordset(p_rates)
    AS v(stream text, employment_type text, level int, pay_point int, description text, rate numeric)
  ON CONFLICT ON CONSTRAINT schads_pay_rates_uniq DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  RETURN jsonb_build_object(
    'effective_from', p_effective_from,
    'tenants', (SELECT count(DISTINCT tenant_id) FROM public.schads_pay_rates
                 WHERE source='award_default' AND effective_from = p_effective_from),
    'rows_inserted', v_inserted,
    'prior_rows_closed', v_prior_closed
  );
END; $$;
REVOKE ALL ON FUNCTION public.apply_award_rate_schedule(date,date,jsonb,numeric,numeric,numeric) FROM public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- New-tenant seeding carries the second tier (same A3 body, + the column).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.seed_default_rates(_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  BEGIN
    INSERT INTO public.schads_pay_rates (
      tenant_id, classification_level, pay_point, description, base_hourly_rate,
      saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
      overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
      broken_shift_allowance_2br,
      is_active, effective_from, effective_to, stream, employment_type, source, verified_at, verified_source
    )
    SELECT
      _tenant_id, s.classification_level, s.pay_point, s.description, s.base_hourly_rate,
      s.saturday_multiplier, s.sunday_multiplier, s.public_holiday_multiplier, s.evening_loading, s.night_loading,
      s.overtime_first_2h_multiplier, s.overtime_after_2h_multiplier, s.sleepover_allowance, s.broken_shift_allowance,
      s.broken_shift_allowance_2br,
      true, s.effective_from, s.effective_to, s.stream, s.employment_type, s.source, s.verified_at, s.verified_source
    FROM (
      SELECT DISTINCT ON (stream, employment_type, classification_level, pay_point, effective_from) *
      FROM public.schads_pay_rates WHERE source = 'award_default'
      ORDER BY stream, employment_type, classification_level, pay_point, effective_from, tenant_id
    ) s
    ON CONFLICT DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'seed_default_rates: award provisioning skipped for %: %', _tenant_id, SQLERRM;
  END;

  BEGIN
    INSERT INTO public.ndis_price_guide
      (tenant_id, support_item_number, support_item_name, registration_group, unit,
       price_national, price_remote, price_very_remote, effective_from, effective_to,
       source, review_status)
    SELECT DISTINCT ON (pc.item_number)
      _tenant_id, pc.item_number, pc.item_name, pc.registration_group,
      CASE pc.unit WHEN 'H' THEN 'Hour' WHEN 'E' THEN 'Each' WHEN 'D' THEN 'Day'
                   WHEN 'WK' THEN 'Week' WHEN 'MON' THEN 'Month' WHEN 'YR' THEN 'Year'
                   ELSE pc.unit END,
      pc.price_national, pc.price_remote, pc.price_very_remote,
      pc.effective_from, pc.effective_to, 'papl_catalogue', 'active'
    FROM ndis.papl_catalogue pc
    WHERE pc.effective_from <= current_date
      AND (pc.effective_to IS NULL OR pc.effective_to >= current_date)
    ORDER BY pc.item_number, pc.effective_from DESC
    ON CONFLICT (tenant_id, support_item_number) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'seed_default_rates: price-guide provisioning skipped for %: %', _tenant_id, SQLERRM;
  END;

  INSERT INTO public.childcare_ccs_rate_table (
    service_type, effective_from, income_lower_cents, income_upper_cents,
    ccs_percent, hourly_cap_cents, notes
  )
  SELECT
    'CBC_BELOW_SCHOOL'::text, DATE '2026-07-06',
    (88520 + (s.step * 5000))::int * 100,
    CASE WHEN s.step >= 89 THEN NULL ELSE ((88520 + ((s.step + 1) * 5000))::int * 100) END,
    GREATEST(90 - s.step, 0)::int, 1519,
    'FY26-27 baseline (CPI-indexed). Confirm before claim submission.'
  FROM generate_series(0, 90) AS s(step)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.childcare_ccs_activity_bands
    (band_code, hours_lower, hours_upper, subsidised_hours_per_fortnight)
  VALUES
    ('LT8', 0, 8, 0), ('GE8', 8, 16, 36), ('GE16', 16, 48, 72), ('GE48', 48, 168, 100)
  ON CONFLICT DO NOTHING;
END;
$function$;

do $$
declare n int;
begin
  select count(*) into n from public.schads_pay_rates
   where source = 'award_default' and broken_shift_allowance_2br is null;
  if n > 0 then
    raise exception '% award rows missing the two-break broken-shift tier', n;
  end if;
  if position('broken_shift_allowance_2br' in
       lower(pg_get_functiondef('public.seed_default_rates(uuid)'::regprocedure))) = 0 then
    raise exception 'seed_default_rates does not carry the two-break tier';
  end if;
end $$;
