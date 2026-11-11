-- Roster flags + publish (20260927110000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_emp uuid; v_u uuid; v_mgr uuid; v_wk date; v_late uuid; v_n int; v_s text; v_j jsonb;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('RF Co', 'rf-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_u := gen_random_uuid(); v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'rf-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_u, v_mgr]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_u, v_t, 'RF Worker'), (v_mgr, v_t, 'RF Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_u, 'employee') on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'RF Client', 'ndis', 'active') returning id into v_c;
  insert into public.employees (tenant_id, full_name, is_active, user_id) values (v_t, 'RF Worker', true, v_u) returning id into v_emp;
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, v_emp, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true);

  v_wk := date_trunc('week', current_date + 14)::date;  -- a Monday two weeks out

  -- Monday: late shift to 23:00; Tuesday: 06:00 start → 7 h rest (block)
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_emp, v_wk, '17:00', '23:00', 'scheduled');
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_emp, v_wk + 1, '06:00', '07:30', 'scheduled') returning id into v_late;
  -- Wednesday: 4 engagements (block) that also span > 12 h (block)
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (v_t, v_c, v_emp, v_wk + 2, '06:00', '08:00', 'scheduled'),
    (v_t, v_c, v_emp, v_wk + 2, '10:00', '12:00', 'scheduled'),
    (v_t, v_c, v_emp, v_wk + 2, '14:00', '16:00', 'scheduled'),
    (v_t, v_c, v_emp, v_wk + 2, '18:00', '20:00', 'scheduled');
  -- Thursday: unassigned shift (warn)
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_wk + 3, '09:00', '11:00', 'scheduled');

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  select string_agg(distinct code || ':' || severity, ',' order by code || ':' || severity) into v_s from public.roster_week_flags(v_wk);
  if v_s is distinct from 'broken_breaks:block,broken_span:block,min_engagement:warn,rest_break:block,unassigned:warn' then
    fails := fails || coalesce('[F1 flags ' || coalesce(v_s, 'null') || '] ', '[roster_flags_regression.sql:46 failure (message had a NULL part)]');
  end if;

  -- P1: publish is refused while blocks remain
  begin
    perform public.publish_roster_week(v_wk);
    fails := fails || coalesce('[P1 published with blocking flags] ', '[roster_flags_regression.sql:52 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'roster_has_blocking_flags:%' then fails := fails || coalesce('[P1 unexpected: ' || sqlerrm || '] ', '[roster_flags_regression.sql:53 failure (message had a NULL part)]'); end if; end;

  -- fix the roster: move Tuesday later, drop one Wednesday engagement and the evening one
  perform set_config('role', 'postgres', true); reset role;
  update public.client_shifts set start_time = '10:00', end_time = '12:00' where id = v_late;
  update public.client_shifts set status = 'cancelled' where tenant_id = v_t and shift_date = v_wk + 2 and start_time in ('14:00', '18:00');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  select count(*) into v_n from public.roster_week_flags(v_wk) where severity = 'block';
  if v_n <> 0 then fails := fails || coalesce('[F2 blocks remain: ' || v_n || '] ', '[roster_flags_regression.sql:63 failure (message had a NULL part)]'); end if;

  -- P2: publish succeeds, records the week, notifies the worker
  v_j := public.publish_roster_week(v_wk, 'Week ready');
  if (v_j->>'workers_notified')::int is distinct from 1 then fails := fails || coalesce('[P2 notified ' || coalesce((v_j->>'workers_notified'), 'null') || '] ', '[roster_flags_regression.sql:67 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.roster_publications where tenant_id = v_t and week_start = v_wk;
  if v_n <> 1 then fails := fails || coalesce('[P3 publication not recorded] ', '[roster_flags_regression.sql:70 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_u and title = 'Your roster is published';
  if v_n <> 1 then fails := fails || coalesce('[P4 worker not notified] ', '[roster_flags_regression.sql:72 failure (message had a NULL part)]'); end if;

  -- P5: a worker can't publish
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_u, 'role', 'authenticated')::text, true);
  begin
    perform public.publish_roster_week(v_wk);
    fails := fails || coalesce('[P5 worker published] ', '[roster_flags_regression.sql:79 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[P5 unexpected: ' || sqlerrm || '] ', '[roster_flags_regression.sql:80 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;

  if fails is distinct from '' then
    raise exception 'ROSTER FLAGS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'roster flags regression: all checks passed';
end $$;

rollback;
