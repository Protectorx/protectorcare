--
-- The childcare (early learning) segment's database objects are dropped from production.
--
-- Read before applying:
--   * Production has NOT received 20261207090000_childcare_segment_removed (nor any repo migration after
--     20261112100000). Its two statements are repeated below so this file stands alone; they are idempotent.
--   * Safe with the edge functions as deployed today: the guardian_id columns are kept (see step 3). Delete the
--     childcare edge functions still deployed (ccss-set-key, enqueue-ccs-claims, record-dd-authorisation).
--   * None of the six repo migrations prod is missing (20261114100000 .. 20261207090000) touches an object changed
--     here, so applying this one ahead of them does not change what they do.
--   * In the same PR: delete supabase/functions/record-dd-authorisation, drop the create_shift_with_override test in
--     src/test/cross-tenant-rls.test.ts, drop is_childcare_manager and family_portal_update_health_record from the
--     allowlist in src/test/security-definer-guard.test.ts, and regenerate src/integrations/supabase/types.ts.
--   * No CASCADE anywhere: if something still depends on an object, the migration stops instead of silently
--     dropping a policy or view that NDIS or aged care relies on.
--
-- Data that goes with it (checked 12 Dec 2026): reference data only. childcare_ccs_rate_table (5,096 rows),
-- childcare_ccs_activity_bands (4), childcare_nqf_quality_areas (7) and one childcare_centres row for the tenant
-- "achh". Every table holding child, family, attendance or billing data is empty; step 0 re-checks that.

-- ---- 0. stop unless the person-data tables are still empty ---------------------------------------------------
do $$
declare
  t text;
  n bigint;
begin
  foreach t in array array[
    'childcare_acecqa_assessments','childcare_attendance','childcare_bookings','childcare_ccs_claim_queue',
    'childcare_child_health_records','childcare_daily_reports','childcare_educator_qualifications',
    'childcare_enrolments','childcare_family_ccs_profiles','childcare_guardians','childcare_kiosk_devices',
    'childcare_parent_dd_authorisations','childcare_qip_actions','childcare_rooms','childcare_rostering_overrides',
    'tenant_ccss_credentials'
  ] loop
    execute format('select count(*) from public.%I', t) into n;
    if n > 0 then
      raise exception 'childcare cleanup stopped: public.% has % row(s); export or decide on them first', t, n;
    end if;
  end loop;

  if exists (select 1 from public.invoices where guardian_id is not null)
     or exists (select 1 from public.family_portal_users where guardian_id is not null) then
    raise exception 'childcare cleanup stopped: an invoice or family portal user still names a childcare guardian';
  end if;
end $$;

-- ---- 1. what 20261207090000 does (prod never got it) ---------------------------------------------------------
do $$
begin
  if exists (select 1 from cron.job where jobname = 'childcare-compliance-daily-checks') then
    perform cron.unschedule('childcare-compliance-daily-checks');
  end if;
end $$;

update public.tenant_capabilities
   set enabled = false, disabled_at = now()
 where capability = 'care.childcare' and enabled;

-- ---- 2. shared functions that write to childcare tables -------------------------------------------------------
-- seed_default_rates runs for every new tenant. Body copied from production with the two childcare inserts removed;
-- the award and price-guide blocks are unchanged.
create or replace function public.seed_default_rates(_tenant_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
begin
  begin
    insert into public.schads_pay_rates (
      tenant_id, classification_level, pay_point, description, base_hourly_rate,
      saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
      overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
      broken_shift_allowance_2br,
      is_active, effective_from, effective_to, stream, employment_type, source, verified_at, verified_source
    )
    select
      _tenant_id, s.classification_level, s.pay_point, s.description, s.base_hourly_rate,
      s.saturday_multiplier, s.sunday_multiplier, s.public_holiday_multiplier, s.evening_loading, s.night_loading,
      s.overtime_first_2h_multiplier, s.overtime_after_2h_multiplier, s.sleepover_allowance, s.broken_shift_allowance,
      s.broken_shift_allowance_2br,
      true, s.effective_from, s.effective_to, s.stream, s.employment_type, s.source, s.verified_at, s.verified_source
    from (
      select distinct on (stream, employment_type, classification_level, pay_point, effective_from) *
      from public.schads_pay_rates where source = 'award_default'
      order by stream, employment_type, classification_level, pay_point, effective_from, tenant_id
    ) s
    on conflict do nothing;
  exception when others then
    raise warning 'seed_default_rates: award provisioning skipped for %: %', _tenant_id, sqlerrm;
  end;

  begin
    insert into public.ndis_price_guide
      (tenant_id, support_item_number, support_item_name, registration_group, unit,
       price_national, price_remote, price_very_remote, effective_from, effective_to,
       source, review_status)
    select distinct on (pc.item_number)
      _tenant_id, pc.item_number, pc.item_name, pc.registration_group,
      case pc.unit when 'H' then 'Hour' when 'E' then 'Each' when 'D' then 'Day'
                   when 'WK' then 'Week' when 'MON' then 'Month' when 'YR' then 'Year'
                   else pc.unit end,
      pc.price_national, pc.price_remote, pc.price_very_remote,
      pc.effective_from, pc.effective_to, 'papl_catalogue', 'active'
    from ndis.papl_catalogue pc
    where pc.effective_from <= current_date
      and (pc.effective_to is null or pc.effective_to >= current_date)
    order by pc.item_number, pc.effective_from desc
    on conflict (tenant_id, support_item_number) do nothing;
  exception when others then
    raise warning 'seed_default_rates: price-guide provisioning skipped for %: %', _tenant_id, sqlerrm;
  end;
end;
$function$;

-- tg_auto_subscribe_rate_sources: the care.childcare branch (ccs_caps) is removed; NDIS and aged care unchanged.
create or replace function public.tg_auto_subscribe_rate_sources()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
begin
  if new.enabled is not true then return new; end if;
  if new.capability = 'care.ndis' then
    insert into public.rate_update_subscriptions (tenant_id, source)
    values (new.tenant_id, 'ndis_papl')
    on conflict (tenant_id, source) do nothing;
  elsif new.capability = 'care.aged_care' then
    insert into public.rate_update_subscriptions (tenant_id, source)
    values (new.tenant_id, 'hcp_subsidy')
    on conflict (tenant_id, source) do nothing;
  end if;
  -- Every NDIS/aged-care provider is also a SCHADS employer.
  if new.capability in ('care.ndis','care.aged_care') then
    insert into public.rate_update_subscriptions (tenant_id, source)
    values (new.tenant_id, 'schads_award')
    on conflict (tenant_id, source) do nothing;
  end if;
  return new;
end;
$function$;

delete from public.rate_update_subscriptions where source = 'ccs_caps';

-- create_shift_with_override wrote the childcare rostering override. Nothing in the app calls it after #120
-- (only src/test/cross-tenant-rls.test.ts), so it goes rather than being rewritten.
drop function if exists public.create_shift_with_override(jsonb, text, jsonb);

-- ---- 3. guardian references on NDIS tables -------------------------------------------------------------------
-- The write-tie policies on invoices and family_portal_users name childcare_guardians; they are re-created with
-- that one clause removed, and the two foreign keys to childcare_guardians are dropped. The guardian_id COLUMNS stay
-- for now (all null): the deployed family-portal-data edge function selects family_portal_users.guardian_id on every
-- login, so the columns go in a follow-up once the edge functions from main are deployed.
drop policy if exists same_tenant_refs_insert on public.family_portal_users;
create policy same_tenant_refs_insert on public.family_portal_users
  as restrictive for insert to authenticated
  with check (
    person_in_tenant_scope(access_scope_set_by, tenant_id)
    and person_in_tenant_scope(approved_by, tenant_id)
    and ref_in_tenant('clients'::regclass, client_id, tenant_id)
    and person_in_tenant_scope(nominated_by, tenant_id)
    and person_in_tenant_scope(user_id, tenant_id)
  );

drop policy if exists same_tenant_refs_update on public.family_portal_users;
create policy same_tenant_refs_update on public.family_portal_users
  as restrictive for update to authenticated
  with check (ref_in_tenant('clients'::regclass, client_id, tenant_id));

drop policy if exists same_tenant_refs_insert on public.invoices;
create policy same_tenant_refs_insert on public.invoices
  as restrictive for insert to authenticated
  with check (
    person_in_tenant_scope(approved_by, tenant_id)
    and ref_in_tenant('care_plans'::regclass, billing_care_plan_id, tenant_id)
    and ref_in_tenant('clients'::regclass, billing_client_id, tenant_id)
    and ref_in_tenant('crm_contacts'::regclass, contact_id, tenant_id)
    and person_in_tenant_scope(created_by, tenant_id)
    and ref_in_tenant('engagement_classifications'::regclass, engagement_classification_id, tenant_id)
    and ref_in_tenant('sales_orders'::regclass, order_id, tenant_id)
    and ref_in_tenant('partners'::regclass, partner_id, tenant_id)
    and ref_in_tenant('business_entities'::regclass, pm_entity_id, tenant_id)
    and person_in_tenant_scope(reopened_by, tenant_id)
    and case source_type
          when 'client_shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          when 'expense' then ref_in_tenant('expenses'::regclass, source_id, tenant_id)
          when 'shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          else true
        end
  );

drop policy if exists same_tenant_refs_update on public.invoices;
create policy same_tenant_refs_update on public.invoices
  as restrictive for update to authenticated
  with check (
    ref_in_tenant('care_plans'::regclass, billing_care_plan_id, tenant_id)
    and ref_in_tenant('clients'::regclass, billing_client_id, tenant_id)
    and ref_in_tenant('crm_contacts'::regclass, contact_id, tenant_id)
    and ref_in_tenant('engagement_classifications'::regclass, engagement_classification_id, tenant_id)
    and ref_in_tenant('sales_orders'::regclass, order_id, tenant_id)
    and ref_in_tenant('partners'::regclass, partner_id, tenant_id)
    and case source_type
          when 'client_shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          when 'expense' then ref_in_tenant('expenses'::regclass, source_id, tenant_id)
          when 'shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          else true
        end
  );

alter table public.invoices drop constraint if exists invoices_guardian_id_fkey;
alter table public.family_portal_users drop constraint if exists family_portal_users_guardian_id_fkey;

-- ---- 4. the childcare tables (their policies and triggers go with them) -------------------------------------
drop table if exists
  public.childcare_ccs_claim_queue,
  public.childcare_daily_reports,
  public.childcare_family_ccs_profiles,
  public.childcare_parent_dd_authorisations,
  public.childcare_child_health_records,
  public.childcare_attendance,
  public.childcare_bookings,
  public.childcare_enrolments,
  public.childcare_guardians,
  public.childcare_kiosk_devices,
  public.childcare_rooms,
  public.childcare_qip_actions,
  public.childcare_nqf_quality_areas,
  public.childcare_acecqa_assessments,
  public.childcare_educator_qualifications,
  public.childcare_rostering_overrides,
  public.childcare_centres,
  public.childcare_ccs_rate_table,
  public.childcare_ccs_activity_bands,
  public.tenant_ccss_credentials;

-- ---- 5. the childcare functions ------------------------------------------------------------------------------
drop function if exists public.family_portal_update_health_record(text, uuid, jsonb);
drop function if exists public.childcare_room_ratio_status(uuid, date);
drop function if exists public.can_roster_educator(uuid, timestamptz);
drop function if exists public.ccss_get_decrypted_private_key(uuid);
drop function if exists public.ccss_set_private_key(uuid, text, jsonb, text);
drop function if exists public.ccs_profile_set_band();
drop function if exists public.compute_ccs_activity_band(numeric);
drop function if exists public.auto_expire_educator_qualification();
drop function if exists public.process_childcare_attendance_billing();
drop function if exists public.seed_nqf_areas_for_centre();
drop function if exists public.enforce_childcare_capability();
drop function if exists public.is_childcare_manager(uuid);

-- ---- 6. self-check -------------------------------------------------------------------------------------------
do $$
declare
  leftover text;
begin
  select string_agg(c.relname, ', ') into leftover
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v','m','p')
     and (c.relname like 'childcare\_%' or c.relname = 'tenant_ccss_credentials');
  if leftover is not null then raise exception 'childcare tables still present: %', leftover; end if;

  select string_agg(p.proname, ', ') into leftover
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.prosrc ~ '(childcare_[a-z_]+|tenant_ccss_credentials|is_childcare_manager)'
     and p.proname not in ('_tie_reference_map', '_tie_parent_ok');   -- name lists only; see the end of this file
  if leftover is not null then raise exception 'functions still naming childcare objects: %', leftover; end if;

  if exists (select 1 from cron.job where jobname = 'childcare-compliance-daily-checks') then
    raise exception 'childcare cron job still scheduled';
  end if;
end $$;

-- ---- Not in this draft (deliberately) -----------------------------------------------------------------------
-- * tenant_capabilities rows for care.childcare (19, all disabled after step 1) and the 'care.childcare' /
--   'childcare' values in the CHECK constraints on tenant_capabilities, incidents, regulatory_notifications,
--   regulator_rules (2 rows), incident_categories and qualification_type_segments (16 rows). Removing them loses the
--   record of who had the segment and needs client_shifts_regulatory_check and route_incident_to_regulator
--   rewritten; both only test the (now always off) capability, so they are harmless as they stand.
-- * _tie_reference_map() and _tie_parent_ok() still list the dropped tables as text; the write-tie gate resolves
--   every map entry with to_regclass(), so missing tables are skipped. Tidy both when the map is next regenerated.
-- * qualification_type_enum values child_protection / identifying_children_at_risk: NDIS worker screening uses them.
