-- SCHADS annual award refresh — apply a new financial year's award schedule to every tenant in one call
-- (instead of 37 hand-written migrations each July). Updates only source='award_default' rows; leaves
-- source='tenant_override' (above-award EBA rates) and source='legacy' untouched. Preserves each tenant's
-- cutover state: a tenant already on the award gets the new year's rows active; a not-yet-cut-over tenant
-- gets them dormant. Multiplier/loading columns are the legislated percentages (constant year-to-year;
-- casual de-rated because casual base embeds the 25%); only base rates + the two $ allowances change annually.
--
-- Cross-tenant + is_active mutation → NOT client-callable. Run via service role / SQL console with the
-- year's rates parsed from the FWO workbook (see scripts/schads-annual-refresh.mjs), which builds p_rates as
--   [{"stream":..,"employment_type":..,"level":..,"pay_point":..,"description":..,"rate":..}, ...].

CREATE OR REPLACE FUNCTION public.apply_award_rate_schedule(
  p_effective_from date,
  p_effective_to  date,
  p_rates         jsonb,
  p_sleepover     numeric,
  p_broken_shift  numeric
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_inserted int; v_prior_closed int;
BEGIN
  -- 1. Close the immediately-prior award period (effective_to = day before the new period).
  UPDATE public.schads_pay_rates
     SET effective_to = p_effective_from - 1, updated_at = now()
   WHERE source = 'award_default'
     AND effective_from < p_effective_from
     AND (effective_to IS NULL OR effective_to >= p_effective_from);
  GET DIAGNOSTICS v_prior_closed = ROW_COUNT;

  -- 2. Insert the new year's award rows for every tenant that already has an award set, preserving
  --    that tenant's cutover state (active iff it currently has any active award_default row).
  INSERT INTO public.schads_pay_rates
    (tenant_id, stream, employment_type, classification_level, pay_point, description,
     base_hourly_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier,
     evening_loading, night_loading, overtime_first_2h_multiplier, overtime_after_2h_multiplier,
     sleepover_allowance, broken_shift_allowance, is_active, source, effective_from, effective_to)
  SELECT t.tenant_id, v.stream, v.employment_type, v.level, v.pay_point, v.description, v.rate,
     CASE v.employment_type WHEN 'casual' THEN 1.40 ELSE 1.50 END,
     CASE v.employment_type WHEN 'casual' THEN 1.80 ELSE 2.00 END,
     CASE v.employment_type WHEN 'casual' THEN 2.20 ELSE 2.50 END,
     CASE v.employment_type WHEN 'casual' THEN 0.10 ELSE 0.125 END,
     CASE v.employment_type WHEN 'casual' THEN 0.12 ELSE 0.15 END,
     CASE v.employment_type WHEN 'casual' THEN 1.40 ELSE 1.50 END,
     CASE v.employment_type WHEN 'casual' THEN 1.80 ELSE 2.00 END,
     p_sleepover, p_broken_shift,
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
REVOKE ALL ON FUNCTION public.apply_award_rate_schedule(date,date,jsonb,numeric,numeric) FROM public, anon, authenticated;
