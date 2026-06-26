-- ─────────────────────────────────────────────────────────────────────
-- Seed default SCHADS + CCS rates per tenant (FY25-26 + FY26-27)
-- ─────────────────────────────────────────────────────────────────────
-- Live state today (2026-06-27): every rate table empty. Payroll won't
-- run, CCS claims can't price, NDIS billing can't quote. FY26-27 kicks
-- in 1 July (SCHADS) / 6 July (CCS) — four days away. This migration:
--
--   1. Defines a SECURITY DEFINER function seed_default_rates(tenant)
--      that idempotently inserts both FY25-26 and FY26-27 SCHADS rows
--      and the FY26-27 CCS rows.
--   2. Adds an AFTER-INSERT trigger on public.tenants so every new
--      tenant created by atomic-onboard gets rates automatically.
--   3. Back-fills existing tenants.
--
-- Source data:
--   SCHADS base rates from DEFAULT_SCHADS_RATES in
--     src/lib/schads-engine.ts (already audited as FY25-26).
--   FY26-27 = base * 1.0475 (Fair Work AWR 2026 decision, 4.75% rise
--     effective first full pay period on or after 1 July 2026).
--   CCS hourly cap $15.19 for CBC below-school-age (Services Australia
--     2026-27); income thresholds $88,520 lower → 90%, $538,520 cutoff
--     → 0%, 1% taper per $5,000.
--
-- Caveats the operator must verify before any real payslip ships:
--   - FY26-27 SCHADS Schedule E (home care + disability) gets an
--     ADDITIONAL interim pay rise effective 1 October 2026 under the
--     gender-based undervaluation reform. Not yet quantified in
--     public guidance; will need a third row set when announced.
--   - Penalty multipliers (Sat/Sun/PH/loadings/OT) carried from the
--     existing engine constants. Confirm against the FY26-27 award.
--   - CCS rates are CPI-indexed; the $15.19 figure is the published
--     starting cap. Confirm before claim submission.
-- ─────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.seed_default_rates(_tenant_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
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
      tenant_id, classification_level, pay_point, description,
      base_hourly_rate,
      saturday_multiplier, sunday_multiplier, public_holiday_multiplier,
      evening_loading, night_loading,
      overtime_first_2h_multiplier, overtime_after_2h_multiplier,
      sleepover_allowance, broken_shift_allowance,
      is_active, effective_from, effective_to
    )
    VALUES (
      _tenant_id, (v_row->>'l')::int, (v_row->>'p')::int, v_row->>'d',
      (v_row->>'r')::numeric,
      1.5, 2.0, 2.5,
      0.15, 0.30,
      1.5, 2.0,
      58.71, 18.68,
      true, '2025-07-01', '2026-06-30'
    )
    ON CONFLICT DO NOTHING;
  END LOOP;

  FOR v_row IN SELECT * FROM jsonb_array_elements(v_rates_fy2526)
  LOOP
    INSERT INTO public.schads_pay_rates (
      tenant_id, classification_level, pay_point, description,
      base_hourly_rate,
      saturday_multiplier, sunday_multiplier, public_holiday_multiplier,
      evening_loading, night_loading,
      overtime_first_2h_multiplier, overtime_after_2h_multiplier,
      sleepover_allowance, broken_shift_allowance,
      is_active, effective_from, effective_to
    )
    VALUES (
      _tenant_id, (v_row->>'l')::int, (v_row->>'p')::int, v_row->>'d',
      round(((v_row->>'r')::numeric * v_fy2627_multiplier)::numeric, 2),
      1.5, 2.0, 2.5,
      0.15, 0.30,
      1.5, 2.0,
      round((58.71 * v_fy2627_multiplier)::numeric, 2),
      round((18.68 * v_fy2627_multiplier)::numeric, 2),
      true, '2026-07-01', '2027-06-30'
    )
    ON CONFLICT DO NOTHING;
  END LOOP;

  INSERT INTO public.childcare_ccs_rate_table (
    service_type, effective_from,
    income_lower_cents, income_upper_cents,
    ccs_percent, hourly_cap_cents, notes
  )
  SELECT
    'CBC_BELOW_SCHOOL'::text,
    DATE '2026-07-06',
    (88520 + (s.step * 5000))::int * 100,
    CASE
      WHEN s.step >= 89 THEN NULL
      ELSE ((88520 + ((s.step + 1) * 5000))::int * 100)
    END,
    GREATEST(90 - s.step, 0)::int,
    1519,
    'FY26-27 baseline (CPI-indexed). Confirm before claim submission.'
  FROM generate_series(0, 90) AS s(step)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.childcare_ccs_activity_bands
    (band_code, hours_lower, hours_upper, subsidised_hours_per_fortnight)
  VALUES
    ('LT8',    0,    8,    0),
    ('GE8',    8,   16,   36),
    ('GE16',  16,   48,   72),
    ('GE48',  48,  168,  100)
  ON CONFLICT DO NOTHING;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.seed_default_rates(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.tg_tenants_seed_default_rates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
BEGIN
  PERFORM public.seed_default_rates(NEW.id);
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.tg_tenants_seed_default_rates() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_tenants_seed_default_rates ON public.tenants;
CREATE TRIGGER trg_tenants_seed_default_rates
  AFTER INSERT ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.tg_tenants_seed_default_rates();

DO $$
DECLARE
  _t record;
BEGIN
  FOR _t IN SELECT id FROM public.tenants LOOP
    PERFORM public.seed_default_rates(_t.id);
  END LOOP;
END $$;
