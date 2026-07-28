-- Onboarding gap fix: new tenants (and 4 existing "stuck" tenants) had only the invented legacy
-- placeholder rates and NO real award rows, so they could never cut over to compliant SCHADS payroll.
-- This provisions the ALREADY-VERIFIED award set (dormant) to them. No rate is invented — every award
-- row is copied from the existing source='award_default' rows reconciled against the Fair Work
-- MA000100 pay guide (migration 20260726100000). Dormant (is_active=false) + the cutover verification
-- gate means nothing changes about live pay until a tenant explicitly, verifiably cuts over.

-- 1. Make seed_default_rates() (fires on every tenant create) also provision the award set.
--    The award copy is EXCEPTION-GUARDED: if it ever fails it logs a warning and tenant creation
--    still succeeds (never regress onboarding — the lesson from the earlier NOT NULL break).
CREATE OR REPLACE FUNCTION public.seed_default_rates(_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_rates_fy2526 jsonb := '[
    {"l":1,"p":1,"d":"Level 1 - Entry Level (Home Care Employee)","r":29.28},
    {"l":2,"p":1,"d":"Level 2.1 - Home Care Worker","r":30.58},
    {"l":2,"p":2,"d":"Level 2.2 - Home Care Worker","r":31.08},
    {"l":2,"p":3,"d":"Level 2.3 - Home Care Worker","r":31.37},
    {"l":3,"p":1,"d":"Level 3.1 - Senior Home Care Worker / Community Services","r":32.41},
    {"l":3,"p":2,"d":"Level 3.2 - Senior Home Care Worker / Community Services","r":32.90},
    {"l":4,"p":1,"d":"Level 4.1 - Coordinator / Team Leader","r":34.63},
    {"l":4,"p":2,"d":"Level 4.2 - Coordinator / Team Leader","r":35.48},
    {"l":5,"p":1,"d":"Level 5.1 - Specialist / Senior Coordinator","r":37.58},
    {"l":5,"p":2,"d":"Level 5.2 - Specialist / Senior Coordinator","r":38.21},
    {"l":6,"p":1,"d":"Level 6.1 - Manager / Program Lead","r":41.31},
    {"l":7,"p":1,"d":"Level 7.1 - Senior Manager / Director","r":43.50},
    {"l":8,"p":1,"d":"Level 8.1 - Executive / Organisational Lead","r":47.23}
  ]'::jsonb;
  v_row jsonb;
  v_fy2627_multiplier numeric := 1.0475;
BEGIN
  FOR v_row IN SELECT * FROM jsonb_array_elements(v_rates_fy2526)
  LOOP
    INSERT INTO public.schads_pay_rates (
      tenant_id, stream, employment_type, source, classification_level, pay_point, description,
      base_hourly_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier,
      evening_loading, night_loading, overtime_first_2h_multiplier, overtime_after_2h_multiplier,
      sleepover_allowance, broken_shift_allowance, is_active, effective_from, effective_to
    )
    VALUES (
      _tenant_id, 'legacy_placeholder', 'full_time_part_time', 'legacy',
      (v_row->>'l')::int, (v_row->>'p')::int, v_row->>'d', (v_row->>'r')::numeric,
      1.5, 2.0, 2.5, 0.15, 0.30, 1.5, 2.0, 58.71, 18.68,
      true, '2025-07-01', '2026-06-30'
    )
    ON CONFLICT DO NOTHING;
  END LOOP;

  FOR v_row IN SELECT * FROM jsonb_array_elements(v_rates_fy2526)
  LOOP
    INSERT INTO public.schads_pay_rates (
      tenant_id, stream, employment_type, source, classification_level, pay_point, description,
      base_hourly_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier,
      evening_loading, night_loading, overtime_first_2h_multiplier, overtime_after_2h_multiplier,
      sleepover_allowance, broken_shift_allowance, is_active, effective_from, effective_to
    )
    VALUES (
      _tenant_id, 'legacy_placeholder', 'full_time_part_time', 'legacy',
      (v_row->>'l')::int, (v_row->>'p')::int, v_row->>'d',
      round(((v_row->>'r')::numeric * v_fy2627_multiplier)::numeric, 2),
      1.5, 2.0, 2.5, 0.15, 0.30, 1.5, 2.0,
      round((58.71 * v_fy2627_multiplier)::numeric, 2),
      round((18.68 * v_fy2627_multiplier)::numeric, 2),
      true, '2026-07-01', '2027-06-30'
    )
    ON CONFLICT DO NOTHING;
  END LOOP;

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

  -- Provision the verified real award set (DORMANT) so this tenant can later cut over to compliant
  -- pay. Copied from the reconciled award_default rows; best-effort so it can never block a tenant
  -- create. Dormant + the cutover verification gate keep live pay unchanged until an explicit cutover.
  BEGIN
    INSERT INTO public.schads_pay_rates (
      tenant_id, classification_level, pay_point, description, base_hourly_rate,
      saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
      overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
      is_active, effective_from, effective_to, stream, employment_type, source, verified_at, verified_source
    )
    SELECT
      _tenant_id, s.classification_level, s.pay_point, s.description, s.base_hourly_rate,
      s.saturday_multiplier, s.sunday_multiplier, s.public_holiday_multiplier, s.evening_loading, s.night_loading,
      s.overtime_first_2h_multiplier, s.overtime_after_2h_multiplier, s.sleepover_allowance, s.broken_shift_allowance,
      false, s.effective_from, s.effective_to, s.stream, s.employment_type, s.source, s.verified_at, s.verified_source
    FROM (
      SELECT DISTINCT ON (stream, employment_type, classification_level, pay_point, effective_from) *
      FROM public.schads_pay_rates WHERE source = 'award_default'
      ORDER BY stream, employment_type, classification_level, pay_point, effective_from, tenant_id
    ) s
    ON CONFLICT DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'seed_default_rates: award provisioning skipped for %: %', _tenant_id, SQLERRM;
  END;
END;
$function$;

-- 2. Backfill the existing "stuck" tenants: legacy rates active but NO award rows to cut over to.
--    Only touches tenants that lack award rows; adds them DORMANT; never alters active/legacy rates.
INSERT INTO public.schads_pay_rates (
  tenant_id, classification_level, pay_point, description, base_hourly_rate,
  saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
  overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
  is_active, effective_from, effective_to, stream, employment_type, source, verified_at, verified_source
)
SELECT
  t.id, s.classification_level, s.pay_point, s.description, s.base_hourly_rate,
  s.saturday_multiplier, s.sunday_multiplier, s.public_holiday_multiplier, s.evening_loading, s.night_loading,
  s.overtime_first_2h_multiplier, s.overtime_after_2h_multiplier, s.sleepover_allowance, s.broken_shift_allowance,
  false, s.effective_from, s.effective_to, s.stream, s.employment_type, s.source, s.verified_at, s.verified_source
FROM public.tenants t
CROSS JOIN (
  SELECT DISTINCT ON (stream, employment_type, classification_level, pay_point, effective_from) *
  FROM public.schads_pay_rates WHERE source = 'award_default'
  ORDER BY stream, employment_type, classification_level, pay_point, effective_from, tenant_id
) s
WHERE t.id IN (SELECT DISTINCT tenant_id FROM public.schads_pay_rates WHERE source = 'legacy' AND is_active)
  AND NOT EXISTS (SELECT 1 FROM public.schads_pay_rates a WHERE a.tenant_id = t.id AND a.source = 'award_default')
ON CONFLICT DO NOTHING;
