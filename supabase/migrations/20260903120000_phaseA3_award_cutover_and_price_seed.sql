-- Phase A3 — activate the verified SCHADS award for every tenant, retire the
-- legacy placeholder rows, stop new tenants being born stale, and give every
-- tenant an NDIS price list.
--
-- EVIDENCE (prod audit, 2 Sep 2026): zero payroll_runs and zero attendance
-- rows exist platform-wide — no wages have ever been computed on the invented
-- legacy rates, so there is no back-pay exposure and this flip changes no
-- live pay. All 41 legacy-active tenants are test workspaces (junk names,
-- demo employees, no activity); PRTCAS — the only operating tenant — was cut
-- over in July via cutover_tenant_to_award(). The payroll guard
-- (computeRateReadiness) already refused pay runs for legacy-active tenants,
-- so this migration UNBLOCKS future payroll rather than altering past pay.
--
-- Why not the cutover_tenant_to_award() RPC: it is deliberately
-- tenant-staff-bound and requires confirmed worker classifications. The three
-- test tenants with (demo) employees have none confirmed and no staff to
-- confirm them; a platform migration with the evidence above is the honest
-- path. Pending mapping suggestions are left in place for staff to confirm —
-- unmapped workers resolve deterministically to the SACS disability stream
-- (see getSchadsRate) until then.
--
-- Also fixed at the SOURCE: seed_default_rates() — which fires on every
-- tenant create — seeded FY25 AND FY26 legacy placeholder rows BOTH
-- is_active=true (the dual-active nondeterminism), plus the award set
-- dormant. New tenants now get the verified award set ACTIVE from day one
-- (a new tenant has no workers, so nothing about live pay can change), no
-- legacy rows at all, and an NDIS price list copied from the global
-- catalogue (previously only PRTCAS had one; the other 41 tenants could not
-- price a shift at all — billing refused with no_unit_price).
--
-- support_category is left NULL on seeded price rows — matching the PRTCAS
-- convention (all 972 existing rows are null); the catalogue's category_name
-- is free text and does not map cleanly onto the ndis_support_category enum.

-- ---------------------------------------------------------------------------
-- 1. Cut over every legacy-active tenant: award rows active, legacy retired
--    (kept, not deleted — they are the record of what the resolver USED to
--    resolve, even though nothing was ever paid on them).
-- ---------------------------------------------------------------------------
do $$
declare r record; v_award int; v_legacy int;
begin
  for r in
    select distinct tenant_id from public.schads_pay_rates
     where source = 'legacy' and is_active
  loop
    update public.schads_pay_rates
       set is_active = true, updated_at = now()
     where tenant_id = r.tenant_id and source = 'award_default' and is_active = false;
    get diagnostics v_award = row_count;

    update public.schads_pay_rates
       set is_active = false, superseded_at = now(), updated_at = now()
     where tenant_id = r.tenant_id and source = 'legacy' and is_active = true;
    get diagnostics v_legacy = row_count;

    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (r.tenant_id, null, 'schads_award_cutover', 'tenant', r.tenant_id,
            jsonb_build_object(
              'award_activated', v_award, 'legacy_retired', v_legacy,
              'by', 'platform_migration_phaseA3',
              'evidence', 'zero payroll_runs and zero attendance rows platform-wide as of 2 Sep 2026; '
                          'all affected tenants are test workspaces; the payroll guard already blocked '
                          'legacy-rate pay runs, so no live pay changes'));
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 2. seed_default_rates(): new tenants start on the ACTIVE verified award set,
--    with no legacy rows and a full NDIS price list. CCS reference seeding is
--    unchanged. Every block stays exception-guarded — provisioning must never
--    block a tenant create (the lesson from the earlier NOT NULL break).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.seed_default_rates(_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  -- Verified award set, ACTIVE from day one. A brand-new tenant has no
  -- workers, so activating cannot change anyone's pay — it just means the
  -- tenant never exists in the invented-rates state and never needs a
  -- cutover ceremony. Template = the reconciled award_default rows
  -- (FWO MA000100, migration 20260726100000).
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

  -- NDIS price list from the global catalogue (current items only). Prices
  -- default to the published national limits; the per-tenant CRUD remains the
  -- override surface. Marked source='papl_catalogue' so a future move to a
  -- single global price table can identify unedited copies.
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

  -- CCS reference data (unchanged from the previous definition).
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

comment on function public.seed_default_rates(uuid) is
  'Fires on tenant create. Seeds the verified SCHADS award set ACTIVE (no legacy placeholder rows — '
  'those seeded invented rates as dual-active FY25+FY26 until phase A3), the NDIS price list from the '
  'global catalogue, and CCS reference data. Every block is exception-guarded so provisioning can '
  'never block a tenant create.';

-- ---------------------------------------------------------------------------
-- 3. Backfill: every existing tenant with no NDIS price list gets one.
-- ---------------------------------------------------------------------------
INSERT INTO public.ndis_price_guide
  (tenant_id, support_item_number, support_item_name, registration_group, unit,
   price_national, price_remote, price_very_remote, effective_from, effective_to,
   source, review_status)
SELECT t.id, s.item_number, s.item_name, s.registration_group, s.unit_long,
       s.price_national, s.price_remote, s.price_very_remote,
       s.effective_from, s.effective_to, 'papl_catalogue', 'active'
FROM public.tenants t
CROSS JOIN (
  SELECT DISTINCT ON (pc.item_number)
    pc.item_number, pc.item_name, pc.registration_group,
    CASE pc.unit WHEN 'H' THEN 'Hour' WHEN 'E' THEN 'Each' WHEN 'D' THEN 'Day'
                 WHEN 'WK' THEN 'Week' WHEN 'MON' THEN 'Month' WHEN 'YR' THEN 'Year'
                 ELSE pc.unit END AS unit_long,
    pc.price_national, pc.price_remote, pc.price_very_remote,
    pc.effective_from, pc.effective_to
  FROM ndis.papl_catalogue pc
  WHERE pc.effective_from <= current_date
    AND (pc.effective_to IS NULL OR pc.effective_to >= current_date)
  ORDER BY pc.item_number, pc.effective_from DESC
) s
WHERE NOT EXISTS (SELECT 1 FROM public.ndis_price_guide g WHERE g.tenant_id = t.id)
ON CONFLICT (tenant_id, support_item_number) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3b. Replay-safety backfill: any tenant with no ACTIVE award rates gets them.
--     Step 1 only cut over LEGACY-ACTIVE tenants, which is all prod had — but
--     on a pristine build-from-migrations the umbrella tenant is seeded AFTER
--     the award load (which targeted "tenants that already have SCHADS data"),
--     so it reaches this migration rate-less and the assert below broke every
--     CI replay from 3 Sep. Activate dormant award rows, seed from the global
--     template where none exist, retire any legacy stragglers.
-- ---------------------------------------------------------------------------
do $$
declare r record; v_has_template boolean;
begin
  select exists (select 1 from public.schads_pay_rates where source = 'award_default')
    into v_has_template;
  for r in
    select t.id from public.tenants t
     where not exists (select 1 from public.schads_pay_rates x
                        where x.tenant_id = t.id and x.source = 'award_default' and x.is_active)
  loop
    update public.schads_pay_rates
       set is_active = true, updated_at = now()
     where tenant_id = r.id and source = 'award_default' and is_active = false;
    if not found and v_has_template then
      perform public.seed_default_rates(r.id);
    end if;
    update public.schads_pay_rates
       set is_active = false, superseded_at = now(), updated_at = now()
     where tenant_id = r.id and source = 'legacy' and is_active;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 4. The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
declare n int;
begin
  select count(*) into n from public.schads_pay_rates where source = 'legacy' and is_active;
  if n > 0 then
    raise exception '% legacy rate row(s) are still active — the cutover did not complete', n;
  end if;

  -- Meaningful only where award data exists at all: on a pristine replay with
  -- zero award rows anywhere there is nothing any tenant COULD be cut over to,
  -- and later tenant creation seeds from the same (empty) template harmlessly.
  if exists (select 1 from public.schads_pay_rates where source = 'award_default') then
    select count(*) into n from public.tenants t
     where not exists (select 1 from public.schads_pay_rates r
                        where r.tenant_id = t.id and r.source = 'award_default' and r.is_active);
    if n > 0 then
      raise exception '% tenant(s) have no active award rates after cutover', n;
    end if;
  end if;

  -- Same replay-safety condition: only assert full price coverage while the
  -- catalogue actually has a currently-effective item to seed from (a replay
  -- after the 2026-27 window lapses has nothing to copy — not a defect).
  if exists (select 1 from ndis.papl_catalogue pc
              where pc.effective_from <= current_date
                and (pc.effective_to is null or pc.effective_to >= current_date)) then
    select count(*) into n from public.tenants t
     where not exists (select 1 from public.ndis_price_guide g where g.tenant_id = t.id);
    if n > 0 then
      raise exception '% tenant(s) still have no NDIS price list', n;
    end if;
  end if;

  if position('legacy_placeholder' in
       lower(pg_get_functiondef('public.seed_default_rates(uuid)'::regprocedure))) > 0 then
    raise exception 'seed_default_rates still seeds legacy placeholder rows';
  end if;
end $$;
