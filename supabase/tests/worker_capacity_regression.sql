-- Worker capacity + capacity-aware matcher (20260927160000). Runs in CI.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_c uuid; v_a uuid; v_b uuid; v_d uuid; v_wk date; v_s text; v_n int; v_msg text;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('WC Co', 'wc-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr, 'wc-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'WC Manager') on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'WC Client', 'ndis', 'active') returning id into v_c;
  insert into public.employees (tenant_id, full_name, is_active, onboarding_status, schads_employment_type, weekly_capacity_hours)
  values (v_t, 'Alice Near', true, 'approved', 'part_time', 10) returning id into v_a;
  insert into public.employees (tenant_id, full_name, is_active, onboarding_status, schads_employment_type)
  values (v_t, 'Bob Open', true, 'approved', 'full_time') returning id into v_b;
  insert into public.employees (tenant_id, full_name, is_active, onboarding_status, schads_employment_type)
  values (v_t, 'Dana Blocked', true, 'approved', 'casual') returning id into v_d;
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, v_d, 'police_check', 'Police check', 'expired', current_date - 1, true);

  v_wk := date_trunc('week', current_date + 7)::date;
  -- Alice: 9 of 10 h rostered next week (regulatory override: this test is about capacity)
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, regulatory_override)
  values (v_t, v_c, v_a, v_wk, '08:00', '17:00', 'scheduled', true);
  -- an unassigned 3 h shift the matcher must fill
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_wk + 2, '09:00', '12:00', 'scheduled');

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select string_agg(full_name || ':' || status || ':' || capacity_hours::int || ':' || rostered_hours::int, ',' order by full_name) into v_s
    from public.worker_capacity_week(v_wk);
  if v_s is distinct from 'Alice Near:near:10:9,Bob Open:idle:38:0,Dana Blocked:blocked:20:0' then fails := fails || coalesce('[C1 ' || coalesce(v_s, 'null') || '] ', '[worker_capacity_regression.sql:39 failure (message had a NULL part)]'); end if;

  perform public.set_worker_capacity(v_a, 8);
  select status into v_s from public.worker_capacity_week(v_wk) where employee_id = v_a;
  if v_s is distinct from 'over' then fails := fails || coalesce('[C2 over ' || coalesce(v_s, 'null') || '] ', '[worker_capacity_regression.sql:43 failure (message had a NULL part)]'); end if;
  begin
    perform public.set_worker_capacity(v_a, 200);
    fails := fails || coalesce('[C3 accepted 200 h] ', '[worker_capacity_regression.sql:46 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_hours' then fails := fails || coalesce('[C3 unexpected: ' || sqlerrm || '] ', '[worker_capacity_regression.sql:47 failure (message had a NULL part)]'); end if; end;

  -- matcher: only Bob has compliant open capacity
  perform set_config('role', 'postgres', true); reset role;
  perform public.suggest_roster_fills();
  select message into v_msg from public.notifications where user_id = v_mgr and title like 'Unfilled shift%' order by created_at desc limit 1;
  if v_msg is null or v_msg not like '%1 with open capacity: Bob Open.%' then fails := fails || coalesce('[M1 ' || coalesce(v_msg, 'null') || '] ', '[worker_capacity_regression.sql:53 failure (message had a NULL part)]'); end if;

  -- workers can't see capacity
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.worker_capacity_week(v_wk);
  if v_n <> 0 then fails := fails || coalesce('[X1 leaked] ', '[worker_capacity_regression.sql:59 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  if fails is distinct from '' then raise exception 'worker capacity regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'worker capacity regression: all checks passed';
end $$;

rollback;
