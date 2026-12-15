-- E2E bug #14: approving (or otherwise activating) a care plan records its engagement classification,
-- so its completed shifts can be invoiced (20261019100000_engagement_classification_on_plan_activation).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- The classification trigger on care_plans is DEFERRED to commit. This file rolls back, so it fires the
-- queued trigger events explicitly with `set constraints all immediate` after each write under test.
--
-- Pins:
--   E0  after the migration's backfill no live, classifiable plan is left without a classification
--   E1  approve_pending_care_plan records the classification from the plan's own programme + management
--       type, from the plan start, and returns billing.ready; bill_selected_shifts then bills the shifts
--   E2  an approved NDIS plan WITHOUT a management type gets a PENDING classification (never a guessed
--       route): billing.ready=false names the management type; the refused shifts carry that blocker
--   E3  setting the management type on the plan completes the pending classification from the same date
--       and the same shifts then bill
--   E4  a manually entered live aged-care plan is classified at commit (aged_care.sah)
--   E5  conflicting programme columns record nothing and say "choose the programme"; fixing them classifies
--   E6  a private plan is reported as not invoiced from shifts (nothing recorded)
--   E7  an explicit set_engagement_classification is never overridden by missing plan data or a status flip
--   E8  a genuine change to the plan's management type opens version 2 from today; earlier shifts stay
--       billable under version 1 (classification at time of service)
--   E9  moving the plan start earlier extends the first version back (no new version)
--   E10 care_plan_billing_readiness: staff of the plan's tenant only; other tenants' plans are left out
--   E11 a plan awaiting approval reports "waiting for approval"
--   E12 a plan deleted in the same transaction records nothing (no error at commit)
--   E13 bill_selected_shifts returns exactly one result per shift (shift_id merged into the result), and a
--       shift with no plan carries a plain-language blocker
--   E14 hygiene: definer functions pin search_path, writers are VOLATILE, internals are not executable by
--       app roles, the trigger is DEFERRABLE INITIALLY DEFERRED, the auditor write gate stays at 0
--   E15 (20261019102000) a management-type change saved while the plan was NOT live (in the same save
--       that took it out of Active, or a later one) takes effect when the plan is made live again, from
--       today; the earlier version stays billable for its own dates. Readiness reports the new route.
--   E16 an explicit set_engagement_classification still stands over a status flip (E7 again, after the
--       resync rule)

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_mgr uuid; v_emp uuid; v_mgr2 uuid;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c6 uuid; c7 uuid; c8 uuid; c9 uuid; c_other uuid;
  p1 uuid; p2 uuid; p3 uuid; p4 uuid; p5 uuid; p6 uuid; p7 uuid; p9 uuid; p_other uuid;
  c10 uuid; c11 uuid; p10 uuid; p11 uuid;
  s1 uuid; s2 uuid; s3 uuid; s4 uuid; s5 uuid; s8 uuid;
  v_item text := '01_011_0107_1_1';
  v_start date := current_date - 30;
  j jsonb; r record; n int; v_txt text; v_d date;
  fails text := '';
begin
  -- ---- E0: backfill left nothing classifiable unclassified ------------------------------------------
  select count(*) into n
    from public.care_plans cp
   where cp.review_status = 'active' and cp.status = 'active'
     and coalesce((public._derive_engagement_classification(cp.id)->>'classifiable')::boolean, false)
     and not exists (select 1 from public.engagement_classifications ec where ec.care_plan_id = cp.id);
  if n <> 0 then fails := fails || coalesce('[E0 ' || n || ' live classifiable plan(s) without a classification] ', '[engagement_classification_activation_regression.sql:57 failure (message had a NULL part)]'); end if;

  -- ---- fixtures -------------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('ECA', 'eca-' || substr(md5(random()::text),1,8)) returning id into v_t;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  insert into public.tenants (name, slug) values ('ECA other', 'eca2-' || substr(md5(random()::text),1,8)) returning id into v_t2;
  v_mgr := gen_random_uuid(); v_emp := gen_random_uuid(); v_mgr2 := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'eca-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_emp, v_mgr2]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'ECA Manager'), (v_emp, v_t, 'ECA Worker'), (v_mgr2, v_t2, 'ECA Other Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_emp, 'employee'), (v_mgr2, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment) values (v_t, 'ECA One', 'ndis') returning id into c1;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'ECA Two', 'ndis') returning id into c2;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'ECA Three', 'aged_care') returning id into c3;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'ECA Four', 'aged_care') returning id into c4;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'ECA Five', 'ndis') returning id into c5;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'ECA Six', 'ndis') returning id into c6;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'ECA Seven', 'ndis') returning id into c7;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'ECA Eight', 'ndis') returning id into c8;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'ECA Nine', 'ndis') returning id into c9;
  insert into public.clients (tenant_id, name, segment) values (v_t2, 'ECA Other', 'ndis') returning id into c_other;

  -- Two AI-extracted plans awaiting approval: one states its management type, one does not.
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, management_type, plan_start_date, plan_end_date, total_budget)
  values (v_t, c1, 'ndis', 'ndis', 'active', 'pending_review', 'plan_managed', v_start, current_date + 300, 50000) returning id into p1;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, plan_start_date, plan_end_date, total_budget)
  values (v_t, c2, 'ndis', 'ndis', 'active', 'pending_review', v_start, current_date + 300, 50000) returning id into p2;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, plan_start_date, plan_end_date, total_budget)
  values (v_t2, c_other, 'ndis', 'ndis', 'active', 'active', v_start, current_date + 300, 1000) returning id into p_other;

  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, c1, p1, current_date - 20, '09:00', '11:00', 'completed', 60, 'ndis', v_item) returning id into s1;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, c1, p1, current_date - 15, '09:00', '11:00', 'completed', 60, 'ndis', v_item) returning id into s2;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, c1, p1, current_date - 10, '09:00', '11:00', 'completed', 60, 'ndis', v_item) returning id into s3;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, c2, p2, current_date - 20, '09:00', '11:00', 'completed', 60, 'ndis', v_item) returning id into s4;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, c2, p2, current_date - 12, '09:00', '11:00', 'completed', 60, 'ndis', v_item) returning id into s5;
  -- A participant with no plan at all.
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, c8, current_date - 5, '09:00', '10:00', 'completed', 60, 'ndis', v_item) returning id into s8;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- ---- E1: approval records the classification and the shifts bill ---------------------------------
  j := public.approve_pending_care_plan(p1);
  if coalesce((j->'billing'->>'ready')::boolean, false) is not true or j->'billing'->>'config_key' is distinct from 'ndis.plan_managed' then
    fails := fails || coalesce('[E1a approval billing ' || coalesce((j->'billing')::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:111 failure (message had a NULL part)]');
  end if;
  select ec.* into r from public.engagement_classifications ec where ec.care_plan_id = p1 and ec.effective_to is null;
  if r.id is null or r.status is distinct from 'active' or r.config_key is distinct from 'ndis.plan_managed' or r.effective_from is distinct from v_start
     or r.version is distinct from 1 or r.created_by is distinct from v_mgr then
    fails := fails || coalesce('[E1b classification ' || coalesce(row_to_json(r)::text, 'none') || '] ', '[engagement_classification_activation_regression.sql:116 failure (message had a NULL part)]');
  end if;
  j := public.bill_selected_shifts(array[s1, s2, s3]);
  if (j->>'billed')::int is distinct from 3 then fails := fails || coalesce('[E1c billed ' || coalesce(j::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:119 failure (message had a NULL part)]'); end if;

  -- ---- E2: no management type -> pending, honest blocker ------------------------------------------
  j := public.approve_pending_care_plan(p2);
  if coalesce((j->'billing'->>'ready')::boolean, true) is not false
     or not coalesce((j->'billing'->'missing') ? 'management_type', false)
     or coalesce(j->'billing'->>'message', '') not ilike '%plan management type%'
     or coalesce(j->'billing'->>'message', '') not ilike '%ECA Two%' then
    fails := fails || coalesce('[E2a approval billing ' || coalesce((j->'billing')::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:127 failure (message had a NULL part)]');
  end if;
  select ec.* into r from public.engagement_classifications ec where ec.care_plan_id = p2 and ec.effective_to is null;
  if r.id is null or r.status is distinct from 'pending' or r.effective_from is distinct from v_start then
    fails := fails || coalesce('[E2b pending classification ' || coalesce(row_to_json(r)::text, 'none') || '] ', '[engagement_classification_activation_regression.sql:131 failure (message had a NULL part)]');
  end if;
  j := public.bill_selected_shifts(array[s4, s5]);
  if (j->>'billed')::int is distinct from 0 or (j->>'not_billed')::int is distinct from 2 then
    fails := fails || coalesce('[E2c bill ' || coalesce(j::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:135 failure (message had a NULL part)]');
  end if;
  select count(*) into n from jsonb_array_elements(j->'results') x
   where x->>'shift_id' is not null and x->>'reason' = 'classification_pending'
     and x->>'blocker' ilike '%plan management type%' and x->>'care_plan_id' = p2::text;
  if n <> 2 then fails := fails || coalesce('[E2d blockers ' || coalesce((j->'results')::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:140 failure (message had a NULL part)]'); end if;

  -- ---- E3: set the management type on the plan -> completed from the same date, shifts bill --------
  update public.care_plans set management_type = 'ndia_managed' where id = p2;
  set constraints all immediate; set constraints all deferred;
  select ec.* into r from public.engagement_classifications ec where ec.care_plan_id = p2 and ec.effective_to is null;
  if r.id is null or r.status is distinct from 'active' or r.config_key is distinct from 'ndis.ndia_managed' or r.effective_from is distinct from v_start or r.version is distinct from 2 then
    fails := fails || coalesce('[E3a completed classification ' || coalesce(row_to_json(r)::text, 'none') || '] ', '[engagement_classification_activation_regression.sql:147 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.engagement_classifications where care_plan_id = p2 and version = 1
                  and status = 'superseded' and effective_to = v_start) then
    fails := fails || coalesce('[E3b pending version not superseded] ', '[engagement_classification_activation_regression.sql:151 failure (message had a NULL part)]');
  end if;
  j := public.bill_selected_shifts(array[s4, s5]);
  if (j->>'billed')::int is distinct from 2 then fails := fails || coalesce('[E3c billed ' || coalesce(j::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:154 failure (message had a NULL part)]'); end if;

  -- ---- E4: manual live aged-care plan -------------------------------------------------------------
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, c3, 'aged_care', 'aged_care', 'active', v_start, current_date + 300, 20000) returning id into p3;
  set constraints all immediate; set constraints all deferred;
  if not exists (select 1 from public.engagement_classifications where care_plan_id = p3 and effective_to is null
                  and status = 'active' and config_key = 'aged_care.sah' and effective_from = v_start) then
    fails := fails || coalesce('[E4 aged-care plan not classified] ', '[engagement_classification_activation_regression.sql:162 failure (message had a NULL part)]');
  end if;
  if coalesce((public.care_plan_billing_readiness(array[p3])->0->>'ready')::boolean, false) is not true then
    fails := fails || coalesce('[E4b readiness ' || coalesce(public.care_plan_billing_readiness(array[p3])::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:165 failure (message had a NULL part)]');
  end if;

  -- ---- E5: conflicting programme columns -----------------------------------------------------------
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, c4, 'aged_care', 'ndis', 'active', v_start, current_date + 300, 20000) returning id into p4;
  set constraints all immediate; set constraints all deferred;
  if exists (select 1 from public.engagement_classifications where care_plan_id = p4) then
    fails := fails || coalesce('[E5a conflicting plan was classified] ', '[engagement_classification_activation_regression.sql:173 failure (message had a NULL part)]');
  end if;
  j := public.care_plan_billing_readiness(array[p4])->0;
  if coalesce((j->>'ready')::boolean, true) or not coalesce((j->'missing') ? 'programme', false)
     or coalesce(j->>'message', '') not ilike '%conflicting programmes%' then
    fails := fails || coalesce('[E5b readiness ' || coalesce(j::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:178 failure (message had a NULL part)]');
  end if;
  update public.care_plans set segment = 'aged_care' where id = p4;
  set constraints all immediate; set constraints all deferred;
  if not exists (select 1 from public.engagement_classifications where care_plan_id = p4 and effective_to is null
                  and status = 'active' and config_key = 'aged_care.sah') then
    fails := fails || coalesce('[E5c fixed plan not classified] ', '[engagement_classification_activation_regression.sql:184 failure (message had a NULL part)]');
  end if;

  -- ---- E6: private plan -----------------------------------------------------------------------------
  insert into public.care_plans (tenant_id, client_id, plan_type, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, c5, 'private', 'active', v_start, current_date + 300, 1000) returning id into p5;
  set constraints all immediate; set constraints all deferred;
  j := public.care_plan_billing_readiness(array[p5])->0;
  if exists (select 1 from public.engagement_classifications where care_plan_id = p5)
     or coalesce((j->>'ready')::boolean, true) or coalesce(j->>'message', '') not ilike '%Only NDIS and aged-care plans%' then
    fails := fails || coalesce('[E6 private plan ' || coalesce(j::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:194 failure (message had a NULL part)]');
  end if;

  -- ---- E7: an explicit classification stands --------------------------------------------------------
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, c6, 'ndis', 'ndis', 'active', v_start, current_date + 300, 1000) returning id into p6;
  perform public.set_engagement_classification(p6, 'ndis', 'self_managed', null, null, null, 'active', v_start, 'confirmed by phone');
  set constraints all immediate; set constraints all deferred;
  update public.care_plans set status = 'under_review' where id = p6;
  set constraints all immediate; set constraints all deferred;
  update public.care_plans set status = 'active' where id = p6;
  set constraints all immediate; set constraints all deferred;
  select count(*) into n from public.engagement_classifications where care_plan_id = p6;
  if n <> 1 or not exists (select 1 from public.engagement_classifications where care_plan_id = p6 and effective_to is null
                            and status = 'active' and config_key = 'ndis.self_managed') then
    fails := fails || coalesce('[E7 explicit classification overridden (' || n || ' rows)] ', '[engagement_classification_activation_regression.sql:209 failure (message had a NULL part)]');
  end if;

  -- ---- E8: a genuine change opens version 2 from today; history stays billable ----------------------
  update public.care_plans set management_type = 'self_managed' where id = p1;
  set constraints all immediate; set constraints all deferred;
  select ec.* into r from public.engagement_classifications ec where ec.care_plan_id = p1 and ec.effective_to is null;
  if r.id is null or r.version is distinct from 2 or r.config_key is distinct from 'ndis.self_managed' or r.effective_from is distinct from current_date then
    fails := fails || coalesce('[E8a version 2 ' || coalesce(row_to_json(r)::text, 'none') || '] ', '[engagement_classification_activation_regression.sql:217 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.engagement_classifications where care_plan_id = p1 and version = 1
                  and status = 'active' and effective_to = current_date - 1) then
    fails := fails || coalesce('[E8b version 1 not closed as active history] ', '[engagement_classification_activation_regression.sql:221 failure (message had a NULL part)]');
  end if;
  -- resolve_engagement_config is server-only (20261212121420): read it as the owner, then go back to the manager.
  perform set_config('role', 'postgres', true);
  j := public.resolve_engagement_config(p1, current_date - 20);
  if coalesce((j->>'claimable')::boolean, false) is not true or j->>'config_key' is distinct from 'ndis.plan_managed' then
    fails := fails || coalesce('[E8c history ' || coalesce(j::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:225 failure (message had a NULL part)]');
  end if;
  if public.resolve_engagement_config(p1, current_date)->>'config_key' is distinct from 'ndis.self_managed' then
    fails := fails || coalesce('[E8d today not on version 2] ', '[engagement_classification_activation_regression.sql:228 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);

  -- ---- E9: plan start moved earlier -----------------------------------------------------------------
  update public.care_plans set plan_start_date = v_start - 60 where id = p3;
  set constraints all immediate; set constraints all deferred;
  select count(*), min(effective_from) into n, v_d from public.engagement_classifications where care_plan_id = p3;
  if n <> 1 or v_d is distinct from v_start - 60 then
    fails := fails || coalesce('[E9 start extension rows=' || n || ' from=' || coalesce(v_d::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:236 failure (message had a NULL part)]');
  end if;

  -- ---- E11: a plan awaiting approval ------------------------------------------------------------------
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, plan_start_date, plan_end_date, total_budget)
  values (v_t, c7, 'ndis', 'ndis', 'active', 'pending_review', v_start, current_date + 300, 1000) returning id into p7;
  set constraints all immediate; set constraints all deferred;
  j := public.care_plan_billing_readiness(array[p7])->0;
  if exists (select 1 from public.engagement_classifications where care_plan_id = p7)
     or coalesce(j->>'message', '') not ilike '%waiting for approval%' then
    fails := fails || coalesce('[E11 pending plan ' || coalesce(j::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:246 failure (message had a NULL part)]');
  end if;

  -- ---- E12: deleted in the same transaction ------------------------------------------------------------
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, management_type, plan_start_date, plan_end_date, total_budget)
  values (v_t, c9, 'ndis', 'ndis', 'active', 'plan_managed', v_start, current_date + 300, 1000) returning id into p9;
  delete from public.care_plans where id = p9;
  begin
    set constraints all immediate; set constraints all deferred;
  exception when others then fails := fails || coalesce('[E12 deleted plan raised: ' || sqlerrm || '] ', '[engagement_classification_activation_regression.sql:255 failure (message had a NULL part)]'); end;
  if exists (select 1 from public.engagement_classifications where care_plan_id = p9) then fails := fails || coalesce('[E12 deleted plan classified] ', '[engagement_classification_activation_regression.sql:256 failure (message had a NULL part)]'); end if;

  -- ---- E13: one result per shift; a shift with no plan says why --------------------------------------
  j := public.bill_selected_shifts(array[s8]);
  if jsonb_array_length(j->'results') is distinct from 1 or j->'results'->0->>'shift_id' is distinct from s8::text
     or j->'results'->0->>'reason' is distinct from 'no_engagement_for_service_date'
     or coalesce(j->'results'->0->>'blocker', '') not ilike '%ECA Eight has no NDIS care plan covering%' then
    fails := fails || coalesce('[E13 ' || coalesce(j::text, 'null') || '] ', '[engagement_classification_activation_regression.sql:263 failure (message had a NULL part)]');
  end if;

  -- ---- E15: a change saved while the plan was not live applies when it is live again ---------------------
  insert into public.clients (tenant_id, name, segment) values (v_t, 'ECA Ten', 'ndis') returning id into c10;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'ECA Eleven', 'ndis') returning id into c11;
  -- (a) status out of Active and the management type changed in ONE save, then Active again
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, management_type, plan_start_date, plan_end_date, total_budget)
  values (v_t, c10, 'ndis', 'ndis', 'active', 'plan_managed', v_start, current_date + 300, 1000) returning id into p10;
  set constraints all immediate; set constraints all deferred;
  update public.care_plans set status = 'under_review', management_type = 'self_managed' where id = p10;
  set constraints all immediate; set constraints all deferred;
  if exists (select 1 from public.engagement_classifications where care_plan_id = p10 and version > 1) then
    fails := fails || coalesce('[E15a a plan that is not live was re-classified] ', '[engagement_classification_activation_regression.sql:276 failure (message had a NULL part)]');
  end if;
  update public.care_plans set status = 'active' where id = p10;
  set constraints all immediate; set constraints all deferred;
  select ec.* into r from public.engagement_classifications ec where ec.care_plan_id = p10 and ec.effective_to is null;
  if r.id is null or r.config_key is distinct from 'ndis.self_managed' or r.status is distinct from 'active' or r.version is distinct from 2 or r.effective_from is distinct from current_date then
    fails := fails || coalesce('[E15b plan made live again kept its old route: ' || coalesce(row_to_json(r)::text, 'none') || '] ', '[engagement_classification_activation_regression.sql:282 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true);
  if public.resolve_engagement_config(p10, current_date - 5)->>'config_key' is distinct from 'ndis.plan_managed'
     or coalesce((public.resolve_engagement_config(p10, current_date - 5)->>'claimable')::boolean, false) is not true then
    fails := fails || coalesce('[E15c earlier dates lost their own classification] ', '[engagement_classification_activation_regression.sql:286 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  if public.care_plan_billing_readiness(array[p10])->0->>'config_key' is distinct from 'ndis.self_managed' then
    fails := fails || coalesce('[E15d readiness still reports the old route] ', '[engagement_classification_activation_regression.sql:289 failure (message had a NULL part)]');
  end if;
  -- (b) out of Active, then the management type changed in a separate save, then Active again
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, management_type, plan_start_date, plan_end_date, total_budget)
  values (v_t, c11, 'ndis', 'ndis', 'active', 'ndia_managed', v_start, current_date + 300, 1000) returning id into p11;
  set constraints all immediate; set constraints all deferred;
  update public.care_plans set status = 'expired' where id = p11;
  set constraints all immediate; set constraints all deferred;
  update public.care_plans set management_type = 'plan_managed' where id = p11;
  set constraints all immediate; set constraints all deferred;
  update public.care_plans set status = 'active' where id = p11;
  set constraints all immediate; set constraints all deferred;
  if (select config_key from public.engagement_classifications where care_plan_id = p11 and effective_to is null) is distinct from 'ndis.plan_managed' then
    fails := fails || coalesce('[E15e NDIA-managed route kept after the plan became plan-managed] ', '[engagement_classification_activation_regression.sql:302 failure (message had a NULL part)]');
  end if;
  -- (c) clearing the management type while not live never downgrades the active route
  update public.care_plans set status = 'expired', management_type = null where id = p11;
  set constraints all immediate; set constraints all deferred;
  update public.care_plans set status = 'active' where id = p11;
  set constraints all immediate; set constraints all deferred;
  if (select status || ':' || config_key from public.engagement_classifications where care_plan_id = p11 and effective_to is null)
     is distinct from 'active:ndis.plan_managed' then
    fails := fails || coalesce('[E15f missing data downgraded an active classification] ', '[engagement_classification_activation_regression.sql:311 failure (message had a NULL part)]');
  end if;

  -- ---- E16: an explicit classification still stands over a status flip (after the resync rule) ---------
  update public.care_plans set status = 'under_review' where id = p6;
  set constraints all immediate; set constraints all deferred;
  update public.care_plans set status = 'active' where id = p6;
  set constraints all immediate; set constraints all deferred;
  if (select count(*) from public.engagement_classifications where care_plan_id = p6) <> 1 then
    fails := fails || coalesce('[E16 explicit classification overridden by a status flip] ', '[engagement_classification_activation_regression.sql:320 failure (message had a NULL part)]');
  end if;

  -- ---- E10: readiness RPC scope ------------------------------------------------------------------------
  select count(*) into n from jsonb_array_elements(public.care_plan_billing_readiness(array[p1, p2, p_other])) x;
  if n <> 2 then fails := fails || coalesce('[E10a manager saw ' || n || ' plans (expected 2, other tenant omitted)] ', '[engagement_classification_activation_regression.sql:325 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.care_plan_billing_readiness(array[p1, p2])) is distinct from 0 then fails := fails || coalesce('[E10b worker saw readiness] ', '[engagement_classification_activation_regression.sql:327 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr2, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.care_plan_billing_readiness(array[p1, p_other])) is distinct from 1 then fails := fails || coalesce('[E10c other tenant scope] ', '[engagement_classification_activation_regression.sql:329 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'postgres', true); reset role;

  -- ---- E14: hygiene ---------------------------------------------------------------------------------
  for r in
    select p.proname, p.prosecdef, p.provolatile, coalesce(array_to_string(p.proconfig, ','), '') as cfg,
           has_function_privilege('authenticated', p.oid, 'execute') as auth_exec,
           has_function_privilege('anon', p.oid, 'execute') as anon_exec
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public'
       and p.proname in ('_derive_engagement_classification', '_care_plan_billing_readiness', 'care_plan_billing_readiness',
                         '_sync_engagement_classification', 'tg_care_plan_engagement_classification', 'approve_pending_care_plan',
                         '_shift_billing_blocker', 'bill_selected_shifts')
  loop
    if not r.prosecdef or r.cfg not like '%search_path%' then fails := fails || coalesce('[E14a ' || r.proname || ' definer/search_path] ', '[engagement_classification_activation_regression.sql:344 failure (message had a NULL part)]'); end if;
    if r.anon_exec then fails := fails || coalesce('[E14b anon can execute ' || r.proname || '] ', '[engagement_classification_activation_regression.sql:345 failure (message had a NULL part)]'); end if;
    if r.proname like '\_%' escape '\' or r.proname like 'tg\_%' escape '\' then
      if r.auth_exec then fails := fails || coalesce('[E14c authenticated can execute ' || r.proname || '] ', '[engagement_classification_activation_regression.sql:347 failure (message had a NULL part)]'); end if;
    elsif not r.auth_exec then fails := fails || coalesce('[E14d authenticated cannot execute ' || r.proname || '] ', '[engagement_classification_activation_regression.sql:348 failure (message had a NULL part)]');
    end if;
    if r.proname in ('_sync_engagement_classification', 'tg_care_plan_engagement_classification', 'approve_pending_care_plan', 'bill_selected_shifts')
       and r.provolatile <> 'v' then
      fails := fails || coalesce('[E14e ' || r.proname || ' not volatile] ', '[engagement_classification_activation_regression.sql:352 failure (message had a NULL part)]');
    end if;
  end loop;
  if not exists (select 1 from pg_trigger where tgname = 'trg_care_plan_engagement_classification'
                  and tgrelid = 'public.care_plans'::regclass and tgdeferrable and tginitdeferred) then
    fails := fails || coalesce('[E14f trigger missing or not deferred] ', '[engagement_classification_activation_regression.sql:357 failure (message had a NULL part)]');
  end if;
  select count(*) into n from public._tables_missing_auditor_write_trigger();
  if n <> 0 then fails := fails || coalesce('[E14g auditor write gate ' || n || '] ', '[engagement_classification_activation_regression.sql:360 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'engagement classification activation regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'engagement classification activation regression: all checks passed';
end $$;

rollback;
