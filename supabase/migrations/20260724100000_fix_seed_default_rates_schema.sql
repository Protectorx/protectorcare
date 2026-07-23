-- REGRESSION FIX: adding NOT NULL stream/employment_type to schads_pay_rates (migration
-- 20260724070000) broke seed_default_rates(), which fires on every new tenant via
-- tg_tenants_seed_default_rates — so tenant creation now fails. Patch the two SCHADS insert blocks to
-- supply the new columns. New tenants keep getting the (placeholder) legacy scale tagged
-- stream='legacy_placeholder' / source='legacy', consistent with the 37 existing tenants — they then go
-- through the same award cutover. (Seeding new tenants directly with the award set is a separate,
-- considered change; tracked in the SCHADS backlog.) CCS/activity-band seeding is unchanged.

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

  -- CCS rate table (FY26-27, effective 2026-07-06)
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
