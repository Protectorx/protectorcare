-- Shift authorisation guard (20261028160000_shift_authorisation_guard). Runs in CI against a database built
-- from migrations; everything is rolled back.
--
-- Fixture: the PRTCAS tenant T (created as the platform tenant when there is none); mgr = manager, adm =
-- company_admin, op = platform_admin of T (the PRTCAS operator), out = a manager with no tenant; e_sub / e_sub_b
-- = two workers of subcontractor P1, e_sub2 = a worker of P2, e_in = an in-house worker; ent = an approved BR-1
-- subcontractor entity with space worker e_space.
--
-- Pins:
--   A1 the triggers are installed BEFORE INSERT OR UPDATE on every column; the trigger functions and the provider
--      helper are not executable by authenticated; authenticated lost INSERT/UPDATE/DELETE on provider_remittances
--      and subcontractor_shift_claims and kept SELECT
--   A2 mgr can't PATCH authorization_status ('authorized' or 'rejected')
--   A3 mgr can't write the provider leg's columns, nor the coordinator leg's, nor delivered_provider_id
--   A4 adm and op are refused the same direct write — op gives the PRTCAS leg through the queue too
--   A5 mgr can't clear a liability the billing recorded, nor set one
--   A6 mgr can't insert a shift already authorised or carrying a leg, a liability or a delivering provider; an
--      upsert onto an existing shift is refused
--   A7 mgr still edits the shift's other columns, and a PATCH that re-sends the unchanged authorisation values passes
--   A8 a plain insert by mgr works and starts unauthorised
--   A9 the queue still works: mgr gives the coordinator leg, op the provider leg, the shift is authorised and billed
--      (invoice line + provider remittance); on a shift whose billing recorded a liability, the queue clears it
--   A10 service_role (server code) can still write the columns
--   B1 an authorised shift whose times change goes back to pending with both legs cleared, audited
--   B2 moving it to another worker of the same subcontractor keeps the authorisation; B3 to another subcontractor's
--      worker resets it; B4 a price change resets it; B5 a note doesn't; B6 a time change by server code resets it too;
--      B7 a date-only move, B8 a support-item change and B9 a move to another client reset it, each audited
--   C0 a shift records its subcontractor when it completes; C11 when the visit starts (in progress)
--   C1 a completed subcontractor shift moved to an in-house worker still bills as the subcontractor's (refused
--      unauthorised); C2 the queue lists it under that subcontractor; C3 both legs bill it, paying that subcontractor
--   C4 completed -> scheduled -> in-house worker -> completed still bills as the subcontractor's
--   C5 an entity-delivered shift with delivered_by_entity_id cleared is still refused unauthorised; C6 a BR-1 space
--      shift moved out of the space to an in-house worker, and C7 a space shift with no worker, are not billed: their
--      staged claim waits for review (awaiting_claim_review, 20261029120000), so neither bills as in-house
--   C8 'approved' is before delivery: an approved shift handed to an in-house worker before the visit bills in-house
--   C9 a subcontractor's delivery recorded only by attendance (manual timesheet) is kept when the shift moves in-house
--   C10 on a billed shift a time change leaves the authorisation alone, and the delivering subcontractor can't change
--   D1 mgr can't unlink or relink a worker from a subcontractor, nor insert a worker carrying a link, and still edits
--      a worker's other fields; D2 adm can't unlink an entity from its provider
--   E1 mgr can't insert or update a provider remittance, nor insert or reopen a subcontractor claim, and still reads
--      remittances
--   F1 a manager with no tenant can't give (or reject) a leg on T's shift (also, 20261029120000 round 5: refused as
--      not authorised before any amount or (round 6) support item is asked for - these calls send neither)
--   (20261029120000 round 5, D12: every other sign-off here sends the amount the queue shows, sag_seen; round 6, D17:
--   and the support item it shows, sag_seen_item)

\set ON_ERROR_STOP on
begin;

-- From 1 January 2027 a platform worker needs a current clearance for NDIS supports (20261223235300). This suite's
-- own platform workers (names starting SAG) hold one, so what it tests holds whatever the date.
create or replace function pg_temp.clear_platform_workers() returns void language plpgsql as $f$
declare v_claims text := current_setting('request.jwt.claims', true);
begin
  perform set_config('request.jwt.claims', null, true);   -- a fixture write, not a client session
  insert into public.screening_records (tenant_id, employee_id, state, check_number, expiry_date)
  select e.tenant_id, e.id, 'cleared', 'FX-' || left(e.id::text, 8), current_date + 1800
    from public.employees e
   where e.full_name like 'SAG %' and public._works_through_platform(e.id)
     and not exists (select 1 from public.screening_records s where s.employee_id = e.id);
  perform set_config('request.jwt.claims', v_claims, true);
end $f$;

-- 20261029120000 (round 5, D12): authorize_shift takes the amount the caller was shown (_seen_total), and the app (a
-- client session) must send it. A faithful app sends what the Shift authorisations card shows: what the shift bills
-- now (_shift_billable_amount; 0 with no price), read here as postgres whoever is acting.
create or replace function pg_temp.sag_seen(_shift uuid) returns numeric language plpgsql as $f$
declare v_role text := current_setting('role'); v numeric;
begin
  perform set_config('role', 'postgres', true);
  select coalesce(b.total, 0) into v from public._shift_billable_amount(_shift) b;
  perform set_config('role', v_role, true);
  return v;
end $f$;
-- 20261029120000 (round 6, D17): ... and the support item it shows (support_item_number; '' when it has none), which
-- the app sends back as _seen_item
create or replace function pg_temp.sag_seen_item(_shift uuid) returns text language plpgsql as $f$
declare v_role text := current_setting('role'); v text;
begin
  perform set_config('role', 'postgres', true);
  select coalesce(b.item, '') into v from public._shift_billable_amount(_shift) b;
  perform set_config('role', v_role, true);
  return v;
end $f$;

do $$
declare
  v_t uuid; v_mgr uuid; v_adm uuid; v_op uuid; v_out uuid; v_b uuid; v_k text;
  v_prov uuid; v_prov2 uuid; v_ent uuid; v_ent_prov uuid;
  v_e_sub uuid; v_e_sub_b uuid; v_e_sub2 uuid; v_e_in uuid; v_e_space uuid;
  v_a uuid; v_pa uuid;
  v_item text := '01_011_0107_1_1'; w2 date;
  s1 uuid; s2 uuid; s3 uuid; s4 uuid; s5 uuid; s6 uuid; s7 uuid; s8 uuid; s9 uuid; s10 uuid; s11 uuid; s12 uuid;
  j jsonb; v_status text; v_liab boolean; v_n int; v_dp uuid; v_txt text;
  fails text := '';
begin
  -- ---- fixtures (as postgres) -----------------------------------------------------------------------------
  select id into v_t from public.tenants where is_platform;
  if v_t is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('SAG PRTCAS', 'sag-' || substr(md5(random()::text), 1, 8), 'enterprise', true)
      returning id into v_t;
  end if;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now())
    on conflict do nothing;
  v_mgr := gen_random_uuid(); v_adm := gen_random_uuid(); v_op := gen_random_uuid(); v_out := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'sag-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_mgr, v_adm, v_op, v_out]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_mgr, v_t, 'SAG Manager'), (v_adm, v_t, 'SAG Admin'), (v_op, v_t, 'SAG PRTCAS Operator'), (v_out, null, 'SAG Outsider')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_mgr, 'manager'), (v_adm, 'company_admin'), (v_op, 'platform_admin'), (v_out, 'manager')
    on conflict do nothing;

  w2 := public.billing_week_start(current_date) - 14;
  insert into ndis.providers (entity_name) values ('SAG Subcontractor') returning id into v_prov;
  insert into ndis.providers (entity_name) values ('SAG Other Subcontractor') returning id into v_prov2;
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'SAG Sub Worker', true, v_prov)
    returning id into v_e_sub;
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'SAG Sub Worker B', true, v_prov)
    returning id into v_e_sub_b;
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'SAG Other Sub Worker', true, v_prov2)
    returning id into v_e_sub2;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'SAG In-house Worker', true)
    returning id into v_e_in;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type) values (v_t, 'SAG Alice', 'ndis', 'active', 'ndia_managed')
    returning id into v_a;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_a, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_pa;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type) values (v_t, 'SAG Bob', 'ndis', 'active', 'ndia_managed')
    returning id into v_b;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_pa, v_a, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'regression fixture');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_a, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true);
  update public.claim_gate_config set require_funder_payment_before_remittance = false, remittance_days_after_funder_payment = 0 where tenant_id = v_t;
  if not found then
    insert into public.claim_gate_config (tenant_id, require_funder_payment_before_remittance, remittance_days_after_funder_payment) values (v_t, false, 0);
  end if;

  -- a BR-1 subcontractor, approved through onboarding (which links its provider), with Alice allocated and one space worker
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_t, 'provider', 'SAG Space Care Pty Ltd')
    returning id into v_ent;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.record_onboarding_review(v_ent, 'approve', null);
  perform set_config('role', 'postgres', true); reset role;
  select provider_id into v_ent_prov from public.business_entities where id = v_ent;
  if v_ent_prov is null then raise exception 'fixture: onboarding did not link the entity to a provider'; end if;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_ent_prov, v_a, 'active');
  insert into public.employees (tenant_id, full_name, is_active, provider_id, subcontractor_entity_id)
  values (v_t, 'SAG Space Worker', true, v_ent_prov, v_ent) returning id into v_e_space;
  perform pg_temp.clear_platform_workers();

  -- s1: completed, unauthorised, subcontractor-delivered. s2: the same on the next day, billed below so it carries
  -- the liability.
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_sub, w2, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into s1;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_sub, w2 + 1, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into s2;
  -- The billing (server code) refuses s2 and records the subcontractor's liability: the guard leaves it alone.
  j := public.bill_completed_shift(s2, null);
  if j->>'reason' is distinct from 'unauthorized_subcontractor' then raise exception 'fixture: s2 billing returned %', j; end if;
  select subcontractor_liability into v_liab from public.client_shifts where id = s2;
  if not coalesce(v_liab, false) then raise exception 'fixture: the billing did not record the liability on s2'; end if;
  -- s4: a future rostered shift (B). s5/s6: completed by P1's worker (C1-C4). s7: delivered by the entity with no
  -- worker (C5). s8: a completed space shift (C6). s9: a completed space shift with no worker (C7). s10: pending (F1).
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_sub, current_date + 3, '09:00', '11:00', 'scheduled', 100, 'ndis', v_item) returning id into s4;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_sub, w2 + 6, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into s5;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_sub, w2 + 7, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into s6;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, delivered_by_entity_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_ent, w2 + 8, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into s7;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, subcontractor_entity_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_space, v_ent, w2 + 9, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into s8;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, subcontractor_entity_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_ent, w2 + 10, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into s9;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_sub, current_date + 5, '09:00', '11:00', 'scheduled', 100, 'ndis', v_item) returning id into s10;
  -- s11 / s12: past, still rostered to P1's worker (C8 / C9). s12's visit is recorded only by attendance.
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_sub, w2 + 12, '09:00', '11:00', 'scheduled', 100, 'ndis', v_item) returning id into s11;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_sub, w2 + 13, '09:00', '11:00', 'scheduled', 100, 'ndis', v_item) returning id into s12;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_a, v_e_sub, s12, ((w2 + 13) + time '09:00') at time zone 'UTC', ((w2 + 13) + time '11:00') at time zone 'UTC', 2);

  -- ---- A1: catalog -------------------------------------------------------------------------------------------
  foreach v_txt in array array['public.client_shifts:trg_client_shift_authorization_guard:public.tg_client_shift_authorization_guard()',
                               'public.client_shifts:trg_client_shift_authorization_scope:public.tg_client_shift_authorization_scope()',
                               'public.employees:trg_employees_provider_link_guard:public.tg_provider_link_guard()',
                               'public.business_entities:trg_business_entities_provider_link_guard:public.tg_provider_link_guard()'] loop
    if not exists (
      select 1 from pg_trigger tg
       where tg.tgrelid = split_part(v_txt, ':', 1)::regclass and tg.tgname = split_part(v_txt, ':', 2)
         and tg.tgfoid = to_regprocedure(split_part(v_txt, ':', 3))
         and tg.tgenabled = 'O' and not tg.tgisinternal
         and (tg.tgtype & 1) = 1 and (tg.tgtype & 2) = 2 and (tg.tgtype & 4) = 4 and (tg.tgtype & 16) = 16
         and tg.tgattr = ''::int2vector) then
      fails := fails || coalesce('[A1 ' || split_part(v_txt, ':', 2) || ' is missing, disabled, or not BEFORE INSERT OR UPDATE on every column] ', '[shift_authorisation_guard_regression.sql:201 failure (message had a NULL part)]');
    end if;
    if to_regprocedure(split_part(v_txt, ':', 3)) is not null
       and has_function_privilege('authenticated', split_part(v_txt, ':', 3), 'execute') then
      fails := fails || coalesce('[A1 authenticated can execute ' || split_part(v_txt, ':', 3) || '] ', '[shift_authorisation_guard_regression.sql:205 failure (message had a NULL part)]');
    end if;
  end loop;
  if to_regprocedure('public._shift_live_provider(uuid,uuid,uuid)') is null
     or has_function_privilege('authenticated', 'public._shift_live_provider(uuid,uuid,uuid)', 'execute') then
    fails := fails || coalesce('[A1 _shift_live_provider is missing or executable by authenticated] ', '[shift_authorisation_guard_regression.sql:210 failure (message had a NULL part)]');
  end if;
  foreach v_txt in array array['public.provider_remittances', 'public.subcontractor_shift_claims'] loop
    if has_table_privilege('authenticated', v_txt, 'INSERT') or has_table_privilege('authenticated', v_txt, 'UPDATE')
       or has_table_privilege('authenticated', v_txt, 'DELETE') or has_table_privilege('anon', v_txt, 'INSERT') then
      fails := fails || coalesce('[A1 authenticated or anon can still write ' || v_txt || '] ', '[shift_authorisation_guard_regression.sql:215 failure (message had a NULL part)]');
    end if;
    if not has_table_privilege('authenticated', v_txt, 'SELECT') then fails := fails || coalesce('[A1 authenticated lost SELECT on ' || v_txt || '] ', '[shift_authorisation_guard_regression.sql:217 failure (message had a NULL part)]'); end if;
  end loop;

  -- ---- as the manager ----------------------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- A2
  begin
    update public.client_shifts set authorization_status = 'authorized' where id = s1;
    fails := fails || coalesce('[A2 manager set authorization_status = authorized directly] ', '[shift_authorisation_guard_regression.sql:227 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set authorization_status = 'rejected' where id = s1;
    fails := fails || coalesce('[A2b manager set authorization_status = rejected directly] ', '[shift_authorisation_guard_regression.sql:231 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- A3
  begin
    update public.client_shifts set provider_authorized_by = v_op, provider_authorized_at = now() where id = s1;
    fails := fails || coalesce('[A3 manager wrote the PRTCAS leg directly] ', '[shift_authorisation_guard_regression.sql:237 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set provider_authorized_at = now() where id = s1;
    fails := fails || coalesce('[A3b manager wrote provider_authorized_at alone] ', '[shift_authorisation_guard_regression.sql:241 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set coordinator_authorized_by = v_mgr, coordinator_authorized_at = now() where id = s1;
    fails := fails || coalesce('[A3c manager wrote the coordinator leg directly] ', '[shift_authorisation_guard_regression.sql:245 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set delivered_provider_id = null where id = s1;
    fails := fails || coalesce('[A3d manager cleared the recorded delivering subcontractor] ', '[shift_authorisation_guard_regression.sql:249 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- A5
  begin
    update public.client_shifts set subcontractor_liability = false where id = s2;
    fails := fails || coalesce('[A5 manager cleared the subcontractor liability] ', '[shift_authorisation_guard_regression.sql:255 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set subcontractor_liability = true where id = s1;
    fails := fails || coalesce('[A5b manager set a subcontractor liability] ', '[shift_authorisation_guard_regression.sql:259 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- A6 (each on its own day, so that without the guard every insert lands and is reported)
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status,
                                      unit_price, segment, ndis_support_item_number, authorization_status)
    values (v_t, v_a, v_e_sub, w2 + 2, '09:00', '11:00', 'completed', 100, 'ndis', v_item, 'authorized');
    fails := fails || coalesce('[A6 manager inserted a shift already authorised] ', '[shift_authorisation_guard_regression.sql:267 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status,
                                      provider_authorized_by, provider_authorized_at)
    values (v_t, v_a, v_e_sub, w2 + 4, '09:00', '11:00', 'scheduled', v_op, now());
    fails := fails || coalesce('[A6b manager inserted a shift carrying the PRTCAS leg] ', '[shift_authorisation_guard_regression.sql:273 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, subcontractor_liability)
    values (v_t, v_a, v_e_sub, w2 + 5, '09:00', '11:00', 'scheduled', true);
    fails := fails || coalesce('[A6c manager inserted a shift carrying a liability] ', '[shift_authorisation_guard_regression.sql:278 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, delivered_provider_id)
    values (v_t, v_a, v_e_in, w2 + 11, '09:00', '11:00', 'scheduled', v_prov);
    fails := fails || coalesce('[A6d manager inserted a shift carrying a delivering subcontractor] ', '[shift_authorisation_guard_regression.sql:283 failure (message had a NULL part)]');
  exception when insufficient_privilege or undefined_column then null; end;
  begin
    insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (s1, v_t, v_a, v_e_sub, w2, '09:00', '11:00', 'completed')
    on conflict (id) do update set authorization_status = 'authorized';
    fails := fails || coalesce('[A6e manager authorised a shift through an upsert] ', '[shift_authorisation_guard_regression.sql:289 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- A7: other columns stay editable; re-sending the unchanged values (a full-row PATCH) passes.
  begin
    update public.client_shifts set notes = 'office note' where id = s1;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || coalesce('[A7 manager''s note edit matched ' || v_n || ' rows] ', '[shift_authorisation_guard_regression.sql:296 failure (message had a NULL part)]'); end if;
    update public.client_shifts
       set notes = 'office note 2', authorization_status = 'pending', coordinator_authorized_by = null, coordinator_authorized_at = null,
           provider_authorized_by = null, provider_authorized_at = null, subcontractor_liability = false
     where id = s1;
  exception when others then fails := fails || coalesce('[A7 manager''s ordinary edit was refused: ' || sqlerrm || '] ', '[shift_authorisation_guard_regression.sql:301 failure (message had a NULL part)]'); end;

  -- A8: a plain insert works and starts unauthorised.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_a, v_e_sub, w2 + 3, '09:00', '11:00', 'scheduled') returning id into s3;
    select authorization_status into v_status from public.client_shifts where id = s3;
    if v_status is distinct from 'pending' then fails := fails || coalesce('[A8 a new shift started as ' || coalesce(v_status, 'null') || '] ', '[shift_authorisation_guard_regression.sql:308 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[A8 manager''s plain insert was refused: ' || sqlerrm || '] ', '[shift_authorisation_guard_regression.sql:309 failure (message had a NULL part)]'); end;

  -- ---- A4: company_admin and the PRTCAS operator are refused the direct write too ----------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  begin
    update public.client_shifts set authorization_status = 'authorized' where id = s1;
    fails := fails || coalesce('[A4 company_admin set authorization_status directly] ', '[shift_authorisation_guard_regression.sql:315 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  begin
    update public.client_shifts set provider_authorized_by = v_op, provider_authorized_at = now() where id = s1;
    fails := fails || coalesce('[A4b platform_admin wrote the PRTCAS leg directly] ', '[shift_authorisation_guard_regression.sql:320 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set authorization_status = 'authorized' where id = s1;
    fails := fails || coalesce('[A4c platform_admin set authorization_status directly] ', '[shift_authorisation_guard_regression.sql:324 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- ---- A9: the queue ------------------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public.authorize_shift(s1, 'coordinator', true, null, pg_temp.sag_seen(s1), pg_temp.sag_seen_item(s1));
  if j->>'status' is distinct from 'pending' or not coalesce((j->>'coordinator_done')::boolean, false) then
    fails := fails || coalesce('[A9 coordinator leg through the queue returned ' || j::text || '] ', '[shift_authorisation_guard_regression.sql:331 failure (message had a NULL part)]');
  end if;
  j := public.authorize_shift(s2, 'coordinator', true, null, pg_temp.sag_seen(s2), pg_temp.sag_seen_item(s2));
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  j := public.authorize_shift(s1, 'provider', true, null, pg_temp.sag_seen(s1), pg_temp.sag_seen_item(s1));
  if j->>'status' is distinct from 'authorized' then
    fails := fails || coalesce('[A9b provider leg through the queue returned ' || j::text || '] ', '[shift_authorisation_guard_regression.sql:337 failure (message had a NULL part)]');
  elsif not coalesce((j->'billing'->>'billed')::boolean, false) or not coalesce((j->'billing'->>'remittance_created')::boolean, false) then
    fails := fails || coalesce('[A9c the authorised shift was not billed with a remittance: ' || coalesce(j->>'billing', 'null') || '] ', '[shift_authorisation_guard_regression.sql:339 failure (message had a NULL part)]');
  end if;
  j := public.authorize_shift(s2, 'provider', true, null, pg_temp.sag_seen(s2), pg_temp.sag_seen_item(s2));
  perform set_config('role', 'postgres', true); reset role;

  select authorization_status into v_status from public.client_shifts where id = s1;
  if v_status is distinct from 'authorized' then fails := fails || coalesce('[A9d s1 ended ' || coalesce(v_status, 'null') || '] ', '[shift_authorisation_guard_regression.sql:345 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.client_shifts where id = s1 and coordinator_authorized_by = v_mgr and provider_authorized_by = v_op) then
    fails := fails || coalesce('[A9e s1''s legs were not recorded against the people who gave them] ', '[shift_authorisation_guard_regression.sql:347 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.provider_remittances where shift_id = s1 and provider_id = v_prov) then
    fails := fails || coalesce('[A9f s1 has no provider remittance] ', '[shift_authorisation_guard_regression.sql:350 failure (message had a NULL part)]');
  end if;
  select subcontractor_liability, authorization_status into v_liab, v_status from public.client_shifts where id = s2;
  if v_status is distinct from 'authorized' or coalesce(v_liab, true) then
    fails := fails || coalesce('[A9g the queue did not authorise s2 and clear its liability (' || coalesce(v_status, 'null') || ', ' || coalesce(v_liab::text, 'null') || ')] ', '[shift_authorisation_guard_regression.sql:354 failure (message had a NULL part)]');
  end if;

  -- ---- A10: server code ----------------------------------------------------------------------------------------
  perform set_config('role', 'service_role', true);
  begin
    update public.client_shifts set notes = 'server', authorization_status = 'rejected' where id = s3;
  exception when others then fails := fails || coalesce('[A10 service_role was refused: ' || sqlerrm || '] ', '[shift_authorisation_guard_regression.sql:361 failure (message had a NULL part)]'); end;
  perform set_config('role', 'postgres', true); reset role;
  select authorization_status into v_status from public.client_shifts where id = s3;
  if v_status is distinct from 'rejected' then fails := fails || coalesce('[A10b service_role''s write did not land] ', '[shift_authorisation_guard_regression.sql:364 failure (message had a NULL part)]'); end if;

  -- ---- B: an authorisation covers what was authorised (s4, a future rostered shift) ---------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.authorize_shift(s4, 'coordinator', true, null, pg_temp.sag_seen(s4), pg_temp.sag_seen_item(s4));
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  perform public.authorize_shift(s4, 'provider', true, null, pg_temp.sag_seen(s4), pg_temp.sag_seen_item(s4));
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select authorization_status into v_status from public.client_shifts where id = s4;
  if v_status is distinct from 'authorized' then raise exception 'fixture: s4 was not authorised (%)', v_status; end if;

  -- B1
  begin
    update public.client_shifts set end_time = '12:00' where id = s4;
  exception when others then fails := fails || coalesce('[B1 manager''s time change on an authorised shift was refused: ' || sqlerrm || '] ', '[shift_authorisation_guard_regression.sql:379 failure (message had a NULL part)]'); end;
  if not exists (select 1 from public.client_shifts where id = s4 and authorization_status = 'pending'
                  and coordinator_authorized_by is null and coordinator_authorized_at is null
                  and provider_authorized_by is null and provider_authorized_at is null) then
    fails := fails || coalesce('[B1 a time change kept the authorisation] ', '[shift_authorisation_guard_regression.sql:383 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.audit_logs where entity_id = s4 and action = 'shift_authorization_reset'
                  and new_data->'changed' ? 'time' and user_id = v_mgr) then
    fails := fails || coalesce('[B1b the reset was not audited against the manager] ', '[shift_authorisation_guard_regression.sql:388 failure (message had a NULL part)]');
  end if;

  -- B2 / B3
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.authorize_shift(s4, 'coordinator', true, null, pg_temp.sag_seen(s4), pg_temp.sag_seen_item(s4));
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  perform public.authorize_shift(s4, 'provider', true, null, pg_temp.sag_seen(s4), pg_temp.sag_seen_item(s4));
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  update public.client_shifts set employee_id = v_e_sub_b where id = s4;
  select authorization_status into v_status from public.client_shifts where id = s4;
  if v_status is distinct from 'authorized' then fails := fails || coalesce('[B2 another worker of the same subcontractor reset the authorisation] ', '[shift_authorisation_guard_regression.sql:400 failure (message had a NULL part)]'); end if;
  update public.client_shifts set employee_id = v_e_sub2 where id = s4;
  select authorization_status into v_status from public.client_shifts where id = s4;
  if v_status is distinct from 'pending' then fails := fails || coalesce('[B3 moving the shift to another subcontractor kept the authorisation] ', '[shift_authorisation_guard_regression.sql:403 failure (message had a NULL part)]'); end if;

  -- B4 / B5
  perform public.authorize_shift(s4, 'coordinator', true, null, pg_temp.sag_seen(s4), pg_temp.sag_seen_item(s4));
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  perform public.authorize_shift(s4, 'provider', true, null, pg_temp.sag_seen(s4), pg_temp.sag_seen_item(s4));
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  update public.client_shifts set notes = 'roster note' where id = s4;
  select authorization_status into v_status from public.client_shifts where id = s4;
  if v_status is distinct from 'authorized' then fails := fails || coalesce('[B5 a note reset the authorisation] ', '[shift_authorisation_guard_regression.sql:412 failure (message had a NULL part)]'); end if;
  update public.client_shifts set unit_price = 150 where id = s4;
  select authorization_status into v_status from public.client_shifts where id = s4;
  if v_status is distinct from 'pending' then fails := fails || coalesce('[B4 a price change kept the authorisation] ', '[shift_authorisation_guard_regression.sql:415 failure (message had a NULL part)]'); end if;

  -- B6: server code resets too
  perform public.authorize_shift(s4, 'coordinator', true, null, pg_temp.sag_seen(s4), pg_temp.sag_seen_item(s4));
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  perform public.authorize_shift(s4, 'provider', true, null, pg_temp.sag_seen(s4), pg_temp.sag_seen_item(s4));
  perform set_config('role', 'service_role', true);
  update public.client_shifts set end_time = '13:00' where id = s4;
  perform set_config('role', 'postgres', true); reset role;
  select authorization_status into v_status from public.client_shifts where id = s4;
  if v_status is distinct from 'pending' then fails := fails || coalesce('[B6 a server-side time change kept the authorisation] ', '[shift_authorisation_guard_regression.sql:425 failure (message had a NULL part)]'); end if;

  -- B7 / B8 / B9: each change on a freshly authorised s4 must reset it and say what changed
  foreach v_k in array array['time', 'support item', 'client'] loop
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    perform public.authorize_shift(s4, 'coordinator', true, null, pg_temp.sag_seen(s4), pg_temp.sag_seen_item(s4));
    perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
    perform public.authorize_shift(s4, 'provider', true, null, pg_temp.sag_seen(s4), pg_temp.sag_seen_item(s4));
    perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    select authorization_status into v_status from public.client_shifts where id = s4;
    if v_status is distinct from 'authorized' then raise exception 'fixture: s4 was not re-authorised before the % change (%)', v_k, v_status; end if;
    begin
      if v_k = 'time' then update public.client_shifts set shift_date = shift_date + 1 where id = s4;
      elsif v_k = 'support item' then update public.client_shifts set ndis_support_item_number = '01_015_0107_1_1' where id = s4;
      else update public.client_shifts set client_id = v_b, care_plan_id = null where id = s4;
      end if;
    exception when others then fails := fails || coalesce('[B7-9 the ' || v_k || ' change on an authorised shift was refused: ' || sqlerrm || '] ', '[shift_authorisation_guard_regression.sql:442 failure (message had a NULL part)]'); end;
    perform set_config('role', 'postgres', true); reset role;
    if not exists (select 1 from public.client_shifts where id = s4 and authorization_status = 'pending'
                    and coordinator_authorized_at is null and provider_authorized_at is null) then
      fails := fails || coalesce('[B7-9 a ' || v_k || ' change kept the authorisation] ', '[shift_authorisation_guard_regression.sql:446 failure (message had a NULL part)]');
    elsif (select count(*) from public.audit_logs where entity_id = s4 and action = 'shift_authorization_reset'
              and new_data->'changed' ? v_k) = 0 then
      fails := fails || coalesce('[B7-9 the ' || v_k || ' reset was not audited as ''' || v_k || '''] ', '[shift_authorisation_guard_regression.sql:449 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- C: the delivering subcontractor is kept ------------------------------------------------------------------
  select delivered_provider_id into v_dp from public.client_shifts where id = s5;
  if v_dp is distinct from v_prov then fails := fails || coalesce('[C0 the completed shift did not record its subcontractor] ', '[shift_authorisation_guard_regression.sql:455 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  -- C1
  update public.client_shifts set employee_id = v_e_in where id = s5;
  j := public.bill_selected_shifts(array[s5]);
  if j->'results'->0->>'reason' is distinct from 'unauthorized_subcontractor' then
    fails := fails || coalesce('[C1 a subcontractor shift moved to an in-house worker billed: ' || j::text || '] ', '[shift_authorisation_guard_regression.sql:462 failure (message had a NULL part)]');
  end if;
  -- C2
  select provider_name into v_txt from public.get_shifts_awaiting_authorization() where shift_id = s5;
  if v_txt is distinct from 'SAG Subcontractor' then
    fails := fails || coalesce('[C2 the queue does not list it under its subcontractor (' || coalesce(v_txt, 'not listed') || ')] ', '[shift_authorisation_guard_regression.sql:467 failure (message had a NULL part)]');
  end if;
  -- C3
  perform public.authorize_shift(s5, 'coordinator', true, null, pg_temp.sag_seen(s5), pg_temp.sag_seen_item(s5));
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  j := public.authorize_shift(s5, 'provider', true, null, pg_temp.sag_seen(s5), pg_temp.sag_seen_item(s5));
  if not coalesce((j->'billing'->>'billed')::boolean, false) or not coalesce((j->'billing'->>'remittance_created')::boolean, false) then
    fails := fails || coalesce('[C3 both legs did not bill it with a remittance: ' || coalesce(j->>'billing', j::text) || '] ', '[shift_authorisation_guard_regression.sql:474 failure (message had a NULL part)]');
  end if;
  -- C4
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  update public.client_shifts set status = 'scheduled' where id = s6;
  update public.client_shifts set employee_id = v_e_in where id = s6;
  update public.client_shifts set status = 'completed' where id = s6;
  j := public.bill_selected_shifts(array[s6]);
  if j->'results'->0->>'reason' is distinct from 'unauthorized_subcontractor' then
    fails := fails || coalesce('[C4 reopen, reassign and re-complete billed it as in-house: ' || j::text || '] ', '[shift_authorisation_guard_regression.sql:483 failure (message had a NULL part)]');
  end if;
  -- C5
  update public.client_shifts set delivered_by_entity_id = null where id = s7;
  j := public.bill_selected_shifts(array[s7]);
  if j->'results'->0->>'reason' is distinct from 'unauthorized_subcontractor' then
    fails := fails || coalesce('[C5 clearing delivered_by_entity_id billed it as in-house: ' || j::text || '] ', '[shift_authorisation_guard_regression.sql:489 failure (message had a NULL part)]');
  end if;
  -- C6
  begin
    update public.client_shifts set subcontractor_entity_id = null, employee_id = v_e_in where id = s8;
    j := public.bill_selected_shifts(array[s8]);
    if coalesce((j->'results'->0->>'billed')::boolean, true) or j->'results'->0->>'reason' is distinct from 'awaiting_claim_review' then
      fails := fails || coalesce('[C6 a space shift moved to an in-house worker billed: ' || j::text || '] ', '[shift_authorisation_guard_regression.sql:496 failure (message had a NULL part)]');
    end if;
  exception when check_violation then null; end;   -- refused outright is fine too
  -- C7
  j := public.bill_selected_shifts(array[s9]);
  if coalesce((j->'results'->0->>'billed')::boolean, true) or j->'results'->0->>'reason' is distinct from 'awaiting_claim_review' then
    fails := fails || coalesce('[C7 a space shift with no worker billed as in-house: ' || j::text || '] ', '[shift_authorisation_guard_regression.sql:502 failure (message had a NULL part)]');
  end if;

  -- C8
  update public.client_shifts set status = 'approved' where id = s11;
  select delivered_provider_id into v_dp from public.client_shifts where id = s11;
  if v_dp is not null then fails := fails || coalesce('[C8 an approved, undelivered shift recorded a delivering subcontractor] ', '[shift_authorisation_guard_regression.sql:508 failure (message had a NULL part)]'); end if;
  update public.client_shifts set employee_id = v_e_in where id = s11;
  update public.client_shifts set status = 'completed' where id = s11;
  j := public.bill_selected_shifts(array[s11]);
  if not coalesce((j->'results'->0->>'billed')::boolean, false) then
    fails := fails || coalesce('[C8b an approved shift handed in-house before the visit did not bill in-house: ' || j::text || '] ', '[shift_authorisation_guard_regression.sql:513 failure (message had a NULL part)]');
  end if;
  -- C9
  select delivered_provider_id into v_dp from public.client_shifts where id = s12;
  if v_dp is distinct from v_prov then fails := fails || coalesce('[C9 attendance by the subcontractor''s worker did not record the subcontractor] ', '[shift_authorisation_guard_regression.sql:517 failure (message had a NULL part)]'); end if;
  update public.client_shifts set employee_id = v_e_in where id = s12;
  update public.client_shifts set status = 'completed' where id = s12;
  j := public.bill_selected_shifts(array[s12]);
  if j->'results'->0->>'reason' is distinct from 'unauthorized_subcontractor' then
    fails := fails || coalesce('[C9b a timesheet-recorded subcontractor visit moved in-house billed: ' || j::text || '] ', '[shift_authorisation_guard_regression.sql:522 failure (message had a NULL part)]');
  end if;
  -- C10 (s1 was authorised and billed in A9)
  begin
    update public.client_shifts set end_time = '11:30' where id = s1;
    select authorization_status into v_status from public.client_shifts where id = s1;
    if v_status is distinct from 'authorized' then fails := fails || coalesce('[C10 a time change on a billed shift reset its authorisation] ', '[shift_authorisation_guard_regression.sql:528 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[C10 a time change on a billed shift was refused: ' || sqlerrm || '] ', '[shift_authorisation_guard_regression.sql:529 failure (message had a NULL part)]'); end;
  begin
    update public.client_shifts set employee_id = v_e_in where id = s1;
    fails := fails || coalesce('[C10b a billed shift was moved from its subcontractor to an in-house worker] ', '[shift_authorisation_guard_regression.sql:532 failure (message had a NULL part)]');
  exception when check_violation then null; end;

  -- ---- D: provider links -----------------------------------------------------------------------------------------
  begin
    update public.employees set provider_id = null where id = v_e_sub;
    fails := fails || coalesce('[D1 manager unlinked a worker from its subcontractor] ', '[shift_authorisation_guard_regression.sql:538 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.employees set provider_id = v_prov2 where id = v_e_sub;
    fails := fails || coalesce('[D1b manager moved a worker to another subcontractor] ', '[shift_authorisation_guard_regression.sql:542 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'SAG Forged Sub Worker', true, v_prov);
    fails := fails || coalesce('[D1c manager inserted a worker carrying a subcontractor link] ', '[shift_authorisation_guard_regression.sql:546 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.employees set phone = '0400000000' where id = v_e_sub;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || coalesce('[D1d manager''s phone edit matched ' || v_n || ' rows] ', '[shift_authorisation_guard_regression.sql:551 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[D1d manager''s ordinary worker edit was refused: ' || sqlerrm || '] ', '[shift_authorisation_guard_regression.sql:552 failure (message had a NULL part)]'); end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  begin
    update public.business_entities set provider_id = null where id = v_ent;
    get diagnostics v_n = row_count;
    if v_n > 0 then fails := fails || coalesce('[D2 company_admin unlinked an entity from its provider] ', '[shift_authorisation_guard_regression.sql:557 failure (message had a NULL part)]'); end if;
  exception when insufficient_privilege then null; end;

  -- ---- E: remittances and claims ---------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    insert into public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount, platform_fee_pct,
                                             platform_fee_amount, remittance_amount, status)
    values (v_t, v_prov, v_a, s6, 5000, 0, 0, 5000, 'pending');
    fails := fails || coalesce('[E1 manager inserted a provider remittance] ', '[shift_authorisation_guard_regression.sql:566 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.provider_remittances set remittance_amount = remittance_amount + 1 where shift_id = s1;
    fails := fails || coalesce('[E1b manager updated a provider remittance] ', '[shift_authorisation_guard_regression.sql:570 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.subcontractor_shift_claims (tenant_id, participant_id, entity_id, provider_id, shift_id, mirror_client_id,
                                                   shift_date, hours, status)
    values (v_t, v_a, v_ent, v_ent_prov, s6, v_a, w2 + 7, 2, 'pending_review');
    fails := fails || coalesce('[E1c manager inserted a subcontractor claim] ', '[shift_authorisation_guard_regression.sql:576 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.subcontractor_shift_claims set status = 'pending_review' where tenant_id = v_t;
    fails := fails || coalesce('[E1d manager reopened a subcontractor claim] ', '[shift_authorisation_guard_regression.sql:580 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    select count(*) into v_n from public.provider_remittances where tenant_id = v_t;
    if v_n < 1 then fails := fails || coalesce('[E1e manager reads no remittances] ', '[shift_authorisation_guard_regression.sql:584 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[E1e manager can''t read remittances: ' || sqlerrm || '] ', '[shift_authorisation_guard_regression.sql:585 failure (message had a NULL part)]'); end;

  -- C11: the visit starting records the subcontractor too
  update public.client_shifts set status = 'in_progress' where id = s10;
  select delivered_provider_id into v_dp from public.client_shifts where id = s10;
  if v_dp is distinct from v_prov then fails := fails || coalesce('[C11 a visit in progress did not record its subcontractor] ', '[shift_authorisation_guard_regression.sql:590 failure (message had a NULL part)]'); end if;

  -- ---- F: a caller with no tenant ----------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_out, 'role', 'authenticated')::text, true);
  begin
    j := public.authorize_shift(s10, 'coordinator', true, null);
    fails := fails || coalesce('[F1 a manager with no tenant gave the coordinator leg: ' || j::text || '] ', '[shift_authorisation_guard_regression.sql:596 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    j := public.authorize_shift(s10, 'coordinator', false, null);
    fails := fails || coalesce('[F1b a manager with no tenant rejected the shift: ' || j::text || '] ', '[shift_authorisation_guard_regression.sql:600 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  if fails is distinct from '' then raise exception 'shift authorisation guard regression: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'shift authorisation guard regression: all pins hold';
end $$;

rollback;
