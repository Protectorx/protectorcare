-- E2E bug #15: payroll for tenants created after 24 Jul 2026
-- (20261019101000_schads_mapping_for_new_workers_and_award_rates). Runs in CI against a database built
-- from migrations; everything is rolled back.
--
-- The employee and tenant triggers are DEFERRED to commit. This file rolls back, so it fires the queued
-- trigger events explicitly with `set constraints all immediate` after each write under test.
--
-- Pins:
--   S0  after the migration's backfills: every tenant has award rates; every active worker outside a
--       subcontractor space has a classification row
--   S1  a new tenant ends up with ACTIVE, verified SCHADS award rates (seed path or provisioning)
--   S2  a new worker gets a PROVISIONAL row: level / pay point / employment type from the employee record,
--       the award stream left empty (never defaulted)
--   S3  a worker with no level on record gets NO invented level (and no employment type it doesn't hold)
--   S4  an inactive worker gets no row until reactivated; a subcontractor-space worker never gets one;
--       a soft-deleted worker gets none until restored
--   S5  a transaction that writes the worker's mapping itself is left alone (no duplicate, no error)
--   S6  an incomplete row can't be confirmed (named fields), and a confirmed row can't be incomplete
--   S7  completing the row lets a manager confirm it; the employee record never rewrites a confirmed row
--   S8  a level set later on the employee record fills a provisional row's empty level
--   S9  ensure_schads_worker_mappings: staff only, creates what is missing, idempotent
--   S10 award provisioning: a tenant with no award rows gets the consensus copy; a tenant with some is
--       untouched; with no other tenant holding award rows, the verified baseline (3 reconciled streams)
--   S12 provision_my_award_rates: staff only (worker refused), loads the caller's tenant only, no-op
--       (already_loaded) when the tenant has award rows
--   S11 hygiene: definer functions pin search_path, writers VOLATILE, internals not executable by app
--       roles, triggers DEFERRABLE INITIALLY DEFERRED, auditor write gate at 0

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_prt uuid; v_mgr uuid; v_emp_user uuid; v_sub uuid;
  e1 uuid; e2 uuid; e3 uuid; e4 uuid; e5 uuid; e6 uuid;
  m record; j jsonb; n int; n2 int; v_txt text;
  fails text := '';
begin
  -- ---- S0: backfills --------------------------------------------------------------------------------
  select count(*) into n from public.tenants t
   where not exists (select 1 from public.schads_pay_rates r where r.tenant_id = t.id and r.source = 'award_default');
  if n <> 0 then fails := fails || coalesce('[S0a ' || n || ' tenant(s) without award rates] ', '[schads_worker_mapping_regression.sql:42 failure (message had a NULL part)]'); end if;
  select count(*) into n from public.employees e
   where e.is_active and e.deleted_at is null and e.subcontractor_entity_id is null
     and not exists (select 1 from public.schads_worker_mapping x where x.employee_id = e.id);
  if n <> 0 then fails := fails || coalesce('[S0b ' || n || ' active worker(s) without a classification row] ', '[schads_worker_mapping_regression.sql:46 failure (message had a NULL part)]'); end if;

  -- ---- S1: a new tenant has active, verified award rates --------------------------------------------
  insert into public.tenants (name, slug, plan) values ('SWM Co', 'swm-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  set constraints all immediate; set constraints all deferred;
  select count(*) filter (where is_active), count(*) filter (where is_active and verified_at is not null)
    into n, n2 from public.schads_pay_rates where tenant_id = v_t and source = 'award_default';
  if n = 0 or n2 = 0 then fails := fails || coalesce('[S1 new tenant award rates active=' || n || ' verified=' || n2 || '] ', '[schads_worker_mapping_regression.sql:53 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.schads_pay_rates where tenant_id = v_t and source = 'award_default' and is_active
                  and stream = 'sacs' and employment_type = 'full_time_part_time' and classification_level = 2 and pay_point = 1
                  and verified_at is not null) then
    fails := fails || coalesce('[S1b no verified SACS FT/PT L2.1 rate] ', '[schads_worker_mapping_regression.sql:57 failure (message had a NULL part)]');
  end if;

  v_mgr := gen_random_uuid(); v_emp_user := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'swm-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_emp_user]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'SWM Manager'), (v_emp_user, v_t, 'SWM Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_emp_user, 'employee') on conflict do nothing;

  -- ---- S2 / S3 / S4: new workers --------------------------------------------------------------------
  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type)
  values (v_t, 'SWM Casual L2', true, 2, 1, 'casual') returning id into e1;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'SWM No Level', true) returning id into e2;
  insert into public.employees (tenant_id, full_name, is_active, schads_level) values (v_t, 'SWM Inactive', false, 3) returning id into e3;
  insert into public.employees (tenant_id, full_name, is_active, schads_level, deleted_at) values (v_t, 'SWM Deleted', true, 2, now()) returning id into e6;
  -- BR-1: a subcontractor's space lives in the PRTCAS (platform) tenant.
  v_prt := public._prtcas_tenant_id();
  if v_prt is null then
    insert into public.tenants (name, slug, plan) values ('SWM PRTCAS', 'swmp-' || substr(md5(random()::text),1,8), 'business') returning id into v_prt;
    update public.tenants set is_platform = true where id = v_prt;
  end if;
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_prt, 'provider', 'SWM Space Pty Ltd') returning id into v_sub;
  insert into public.employees (tenant_id, full_name, is_active, schads_level, subcontractor_entity_id)
  values (v_prt, 'SWM Space Worker', true, 2, v_sub) returning id into e4;
  set constraints all immediate; set constraints all deferred;

  select * into m from public.schads_worker_mapping where employee_id = e1;
  if m.id is null or m.status is distinct from 'provisional' or m.stream is not null or m.classification_level is distinct from 2
     or m.pay_point is distinct from 1 or m.employment_type is distinct from 'casual' or m.tenant_id is distinct from v_t
     or coalesce(m.basis, '') not ilike '%award stream%' then
    fails := fails || coalesce('[S2 ' || coalesce(row_to_json(m)::text, 'no row') || '] ', '[schads_worker_mapping_regression.sql:89 failure (message had a NULL part)]');
  end if;
  select * into m from public.schads_worker_mapping where employee_id = e2;
  if m.id is null or m.classification_level is not null or m.employment_type is not null or m.stream is not null
     or coalesce(m.basis, '') not ilike '%level%' then
    fails := fails || coalesce('[S3 invented values ' || coalesce(row_to_json(m)::text, 'no row') || '] ', '[schads_worker_mapping_regression.sql:94 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.schads_worker_mapping where employee_id = e3) then fails := fails || coalesce('[S4a inactive worker got a row] ', '[schads_worker_mapping_regression.sql:96 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.schads_worker_mapping where employee_id = e4) then fails := fails || coalesce('[S4b space worker got a row] ', '[schads_worker_mapping_regression.sql:97 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.schads_worker_mapping where employee_id = e6) then fails := fails || coalesce('[S4d deleted worker got a row] ', '[schads_worker_mapping_regression.sql:98 failure (message had a NULL part)]'); end if;
  update public.employees set deleted_at = null where id = e6;
  set constraints all immediate; set constraints all deferred;
  if not exists (select 1 from public.schads_worker_mapping where employee_id = e6 and status = 'provisional' and basis ilike '%restored%') then
    fails := fails || coalesce('[S4e restored worker has no provisional row] ', '[schads_worker_mapping_regression.sql:102 failure (message had a NULL part)]');
  end if;
  update public.employees set is_active = true where id = e3;
  set constraints all immediate; set constraints all deferred;
  if not exists (select 1 from public.schads_worker_mapping where employee_id = e3 and classification_level = 3
                  and status = 'provisional' and basis ilike '%reactivated%') then
    fails := fails || coalesce('[S4c reactivated worker has no provisional row] ', '[schads_worker_mapping_regression.sql:108 failure (message had a NULL part)]');
  end if;

  -- ---- S5: a mapping written in the same transaction stands --------------------------------------------
  insert into public.employees (tenant_id, full_name, is_active, schads_level) values (v_t, 'SWM Explicit', true, 4) returning id into e5;
  insert into public.schads_worker_mapping (tenant_id, employee_id, stream, classification_level, pay_point, employment_type, status)
  values (v_t, e5, 'home_care_disability', 3, 2, 'full_time_part_time', 'confirmed');
  begin
    set constraints all immediate; set constraints all deferred;
  exception when others then fails := fails || coalesce('[S5 explicit mapping raised: ' || sqlerrm || '] ', '[schads_worker_mapping_regression.sql:117 failure (message had a NULL part)]'); end;
  select count(*) into n from public.schads_worker_mapping where employee_id = e5;
  if n <> 1 or not exists (select 1 from public.schads_worker_mapping where employee_id = e5 and status = 'confirmed' and classification_level = 3) then
    fails := fails || coalesce('[S5 explicit mapping changed (' || n || ' rows)] ', '[schads_worker_mapping_regression.sql:120 failure (message had a NULL part)]');
  end if;

  -- ---- S6 / S7 / S8: confirming --------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.confirm_worker_mapping((select id from public.schads_worker_mapping where employee_id = e2), true);
    fails := fails || coalesce('[S6a incomplete row confirmed] ', '[schads_worker_mapping_regression.sql:128 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not ilike '%award stream, level%employment type%before confirming%' then fails := fails || coalesce('[S6a unexpected: ' || sqlerrm || '] ', '[schads_worker_mapping_regression.sql:130 failure (message had a NULL part)]'); end if;
  end;
  perform set_config('role', 'postgres', true); reset role;
  begin
    update public.schads_worker_mapping set status = 'confirmed' where employee_id = e2;
    fails := fails || coalesce('[S6b incomplete confirmed row accepted] ', '[schads_worker_mapping_regression.sql:135 failure (message had a NULL part)]');
  exception when check_violation then null; end;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  update public.schads_worker_mapping set stream = 'sacs', classification_level = 2, pay_point = 1, employment_type = 'full_time_part_time'
   where employee_id = e2;
  j := public.confirm_worker_mapping((select id from public.schads_worker_mapping where employee_id = e2), true);
  if j->>'status' is distinct from 'confirmed' then fails := fails || coalesce('[S7a confirm ' || coalesce(j::text, 'null') || '] ', '[schads_worker_mapping_regression.sql:143 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  update public.employees set schads_level = 5, schads_employment_type = 'casual' where id = e2;
  set constraints all immediate; set constraints all deferred;
  if not exists (select 1 from public.schads_worker_mapping where employee_id = e2 and status = 'confirmed'
                  and classification_level = 2 and employment_type = 'full_time_part_time') then
    fails := fails || coalesce('[S7b employee edit rewrote a confirmed row] ', '[schads_worker_mapping_regression.sql:149 failure (message had a NULL part)]');
  end if;

  -- S8: e1 is provisional with a level; give a new provisional row an empty level, then set it on the record.
  update public.schads_worker_mapping set classification_level = null where employee_id = e1;
  update public.employees set schads_level = 4 where id = e1;
  set constraints all immediate; set constraints all deferred;
  if not exists (select 1 from public.schads_worker_mapping where employee_id = e1 and status = 'provisional' and classification_level = 4) then
    fails := fails || coalesce('[S8 empty provisional level not filled from the employee record] ', '[schads_worker_mapping_regression.sql:157 failure (message had a NULL part)]');
  end if;

  -- ---- S9: ensure_schads_worker_mappings -------------------------------------------------------------
  delete from public.schads_worker_mapping where employee_id = e3;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_user, 'role', 'authenticated')::text, true);
  begin
    perform public.ensure_schads_worker_mappings();
    fails := fails || coalesce('[S9a worker created classification rows] ', '[schads_worker_mapping_regression.sql:166 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public.ensure_schads_worker_mappings();
  if (j->>'created')::int is distinct from 1 then fails := fails || coalesce('[S9b created ' || coalesce(j::text, 'null') || '] ', '[schads_worker_mapping_regression.sql:170 failure (message had a NULL part)]'); end if;
  j := public.ensure_schads_worker_mappings();
  if (j->>'created')::int is distinct from 0 then fails := fails || coalesce('[S9c not idempotent ' || coalesce(j::text, 'null') || '] ', '[schads_worker_mapping_regression.sql:172 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  if exists (select 1 from public.schads_worker_mapping where employee_id = e4) then fails := fails || coalesce('[S9d space worker got a row] ', '[schads_worker_mapping_regression.sql:174 failure (message had a NULL part)]'); end if;

  -- ---- S10: award provisioning -------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('SWM Two', 'swm2-' || substr(md5(random()::text),1,8), 'business') returning id into v_t2;
  delete from public.schads_pay_rates where tenant_id = v_t2;
  n := public._provision_award_rates(v_t2);
  select count(*) into n2 from public.schads_pay_rates where tenant_id = v_t2 and source = 'award_default' and is_active;
  if coalesce(n, 0) = 0 or n2 is distinct from n then fails := fails || coalesce('[S10a consensus copy n=' || n || ' active=' || n2 || '] ', '[schads_worker_mapping_regression.sql:181 failure (message had a NULL part)]'); end if;
  if public._provision_award_rates(v_t2) is distinct from 0 then fails := fails || coalesce('[S10b tenant with award rows re-provisioned] ', '[schads_worker_mapping_regression.sql:182 failure (message had a NULL part)]'); end if;
  -- No other tenant holds award rows (inside this rolled-back transaction): the verified baseline.
  delete from public.schads_pay_rates where source = 'award_default';
  n := public._provision_award_rates(v_t2);
  select count(*) filter (where is_active and verified_at is not null) into n2
    from public.schads_pay_rates where tenant_id = v_t2 and source = 'award_default';
  if n is distinct from 84 or n2 <> 84 then fails := fails || coalesce('[S10c baseline rows ' || n || ' (active+verified ' || n2 || ')] ', '[schads_worker_mapping_regression.sql:188 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.schads_pay_rates where tenant_id = v_t2 and source = 'award_default'
                  and stream = 'sacs' and employment_type = 'full_time_part_time' and classification_level = 2 and pay_point = 1
                  and base_hourly_rate = 36.22 and evening_loading = 0.125 and broken_shift_allowance_2br = 28.87
                  and effective_from = date '2026-07-01' and verified_at is not null) then
    fails := fails || coalesce('[S10d baseline SACS L2.1 values] ', '[schads_worker_mapping_regression.sql:193 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.schads_pay_rates where tenant_id = v_t2 and source = 'award_default'
              and stream not in ('sacs', 'home_care_disability', 'home_care_aged')) then
    fails := fails || coalesce('[S10e unreconciled stream provisioned] ', '[schads_worker_mapping_regression.sql:197 failure (message had a NULL part)]');
  end if;

  -- ---- S12: provision_my_award_rates ---------------------------------------------------------------------
  -- v_t (S1) has award rows; strip them (no other tenant holds any after S10's delete except v_t2).
  delete from public.schads_pay_rates where tenant_id = v_t;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_user, 'role', 'authenticated')::text, true);
  begin
    perform public.provision_my_award_rates();
    fails := fails || coalesce('[S12a worker loaded award rates] ', '[schads_worker_mapping_regression.sql:207 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public.provision_my_award_rates();
  if coalesce((j->>'provisioned')::int, 0) = 0 or not coalesce((j->>'active')::boolean, false) then
    fails := fails || coalesce('[S12b manager load ' || coalesce(j::text, 'null') || '] ', '[schads_worker_mapping_regression.sql:212 failure (message had a NULL part)]');
  end if;
  j := public.provision_my_award_rates();
  if (j->>'provisioned')::int is distinct from 0 or not coalesce((j->>'already_loaded')::boolean, false) then
    fails := fails || coalesce('[S12c second load not a no-op ' || coalesce(j::text, 'null') || '] ', '[schads_worker_mapping_regression.sql:216 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into n from public.schads_pay_rates where tenant_id = v_t and source = 'award_default' and is_active;
  select count(*) into n2 from public.schads_pay_rates where tenant_id = v_t2 and source = 'award_default';
  if n = 0 or n2 <> 84 then fails := fails || coalesce('[S12d rows: caller tenant ' || n || ', other tenant ' || n2 || '] ', '[schads_worker_mapping_regression.sql:221 failure (message had a NULL part)]'); end if;

  -- ---- S11: hygiene ---------------------------------------------------------------------------------
  for m in
    select p.proname as basis, p.prosecdef as status, p.provolatile::text as stream,
           coalesce(array_to_string(p.proconfig, ','), '') as employment_type,
           has_function_privilege('authenticated', p.oid, 'execute') as auth_exec,
           has_function_privilege('anon', p.oid, 'execute') as anon_exec
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public'
       and p.proname in ('_ensure_schads_worker_mapping', '_fill_schads_mapping_gaps', 'tg_employee_schads_mapping',
                         'ensure_schads_worker_mappings', 'confirm_worker_mapping', '_provision_award_rates', 'tg_tenants_award_rates',
                         'provision_my_award_rates')
  loop
    if not m.status or m.employment_type not like '%search_path%' then fails := fails || coalesce('[S11a ' || m.basis || ' definer/search_path] ', '[schads_worker_mapping_regression.sql:235 failure (message had a NULL part)]'); end if;
    if m.stream <> 'v' then fails := fails || coalesce('[S11b ' || m.basis || ' not volatile] ', '[schads_worker_mapping_regression.sql:236 failure (message had a NULL part)]'); end if;
    if m.anon_exec then fails := fails || coalesce('[S11c anon can execute ' || m.basis || '] ', '[schads_worker_mapping_regression.sql:237 failure (message had a NULL part)]'); end if;
    if m.basis in ('ensure_schads_worker_mappings', 'confirm_worker_mapping', 'provision_my_award_rates') then
      if not m.auth_exec then fails := fails || coalesce('[S11d authenticated cannot execute ' || m.basis || '] ', '[schads_worker_mapping_regression.sql:239 failure (message had a NULL part)]'); end if;
    elsif m.auth_exec then fails := fails || coalesce('[S11e authenticated can execute ' || m.basis || '] ', '[schads_worker_mapping_regression.sql:240 failure (message had a NULL part)]');
    end if;
  end loop;
  select count(*) into n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname in ('_schads_award_baseline', '_schads_mapping_employment_type')
     and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'));
  if n <> 0 then fails := fails || coalesce('[S11f internal helpers executable by app roles] ', '[schads_worker_mapping_regression.sql:246 failure (message had a NULL part)]'); end if;
  select count(*) into n from pg_trigger
   where tgname in ('trg_employee_schads_mapping', 'trg_tenants_award_rates') and tgdeferrable and tginitdeferred;
  if n <> 2 then fails := fails || coalesce('[S11g triggers missing or not deferred (' || n || ')] ', '[schads_worker_mapping_regression.sql:249 failure (message had a NULL part)]'); end if;
  select count(*) into n from public._tables_missing_auditor_write_trigger();
  if n <> 0 then fails := fails || coalesce('[S11h auditor write gate ' || n || '] ', '[schads_worker_mapping_regression.sql:251 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'schads worker mapping regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'schads worker mapping regression: all checks passed';
end $$;

rollback;
