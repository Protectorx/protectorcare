-- Sleepover active periods a worker may log (20261224095600_sleepover_period_worker_guard, board task SEC2 fix F3).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins (every refusal is checked by its message):
--   S1  a worker logs active time on their own sleepover shift: start (open), then end
--   S2  a period cannot be inserted already finished
--   S3  only on a sleepover shift, or a SIL sleepover coverage shift, rostered to the worker, and logged as theirs
--   S4  a start before the shift is moved to its start; an end after the shift to its end; a start or end in the
--       future to now; a start after the shift is refused
--   S4b a start on a shift that has not begun is refused
--   S5  no overlap, open or closed, with any period on the shift: not starting inside another period, not starting
--       before one that ends later, only one open at a time, not closed across a period added meanwhile, and not over
--       a period logged for someone else on the shift
--   S6  staff corrections and owner-run calls are not limited
--   S7  hygiene: the triggers are in place at the right time; their functions are not callable by clients

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_w1 uuid; v_w2 uuid; v_e1 uuid; v_e2 uuid; v_p uuid; v_p2 uuid; v_p3 uuid; v_house uuid;
  s1 uuid; s2 uuid; s_other uuid; s_awake uuid; s_now uuid; s_later uuid; c1 uuid; c_eve uuid;
  p1 uuid; p2 uuid; p3 uuid; p4 uuid; p_now1 uuid; p_now2 uuid;
  -- the main sleepover ran from 22:00 two days ago to 07:00 yesterday (UTC), entirely in the past
  v_y date := (now() at time zone 'UTC')::date - 2;
  v_ts timestamptz;
  r record; v_err text;
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('SLG', 'slg-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  update public.tenants set timezone = 'UTC' where id = v_t;
  v_mgr := gen_random_uuid(); v_w1 := gen_random_uuid(); v_w2 := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'slg-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_w1, v_w2]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'SLG Manager'), (v_w1, v_t, 'SLG Worker One'), (v_w2, v_t, 'SLG Worker Two')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_w1, 'employee'), (v_w2, 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_w1, 'SLG Worker One', true) returning id into v_e1;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_w2, 'SLG Worker Two', true) returning id into v_e2;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'SLG Pat', 'ndis') returning id into v_p;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'SLG Sam', 'ndis') returning id into v_p2;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'SLG Lee', 'ndis') returning id into v_p3;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, is_sleepover)
  values (v_t, v_p, v_e1, v_y, '22:00', '07:00', 'scheduled', 'ndis', true) returning id into s1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, is_sleepover)
  values (v_t, v_p, v_e1, v_y - 3, '22:00', '07:00', 'scheduled', 'ndis', true) returning id into s2;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, is_sleepover)
  values (v_t, v_p2, v_e2, v_y, '22:00', '07:00', 'scheduled', 'ndis', true) returning id into s_other;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, is_sleepover)
  values (v_t, v_p, v_e1, v_y - 1, '09:00', '12:00', 'completed', 'ndis', false) returning id into s_awake;
  -- a sleepover going on now (from two hours ago to three hours from now)
  v_ts := now() at time zone 'UTC' - interval '2 hours';
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, is_sleepover)
  values (v_t, v_p3, v_e1, v_ts::date, v_ts::time(0), (v_ts + interval '5 hours')::time(0), 'scheduled', 'ndis', true) returning id into s_now;
  -- a sleepover that starts tomorrow
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, is_sleepover)
  values (v_t, v_p2, v_e1, (now() at time zone 'UTC')::date + 1, '22:00', '07:00', 'scheduled', 'ndis', true) returning id into s_later;
  insert into public.sil_houses (tenant_id, name) values (v_t, 'SLG House') returning id into v_house;
  insert into public.sil_coverage_shifts (tenant_id, house_id, employee_id, shift_date, start_time, end_time, coverage_type)
  values (v_t, v_house, v_e1, v_y, '22:00', '07:00', 'sleepover') returning id into c1;
  insert into public.sil_coverage_shifts (tenant_id, house_id, employee_id, shift_date, start_time, end_time, coverage_type)
  values (v_t, v_house, v_e1, v_y - 5, '18:00', '22:00', 'evening') returning id into c_eve;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);

  -- ---- S1 start, then end ------------------------------------------------------------------------------------
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, s1, v_e1, (v_y + time '23:00') at time zone 'UTC') returning id into p1;
  update public.sleepover_periods set end_ts = (v_y + time '23:20') at time zone 'UTC' where id = p1;

  -- ---- S2-S5 refusals on insert ------------------------------------------------------------------------------
  for r in
    select * from (values
      ('S2 a period inserted already finished', s1, null::uuid, v_e1, (v_y + time '23:30') at time zone 'UTC', (v_y + time '23:40') at time zone 'UTC', 'already finished'),
      ('S3 another worker''s shift', s_other, null::uuid, v_e1, (v_y + time '23:30') at time zone 'UTC', null::timestamptz, 'rostered to you'),
      ('S3 logged as another worker', s1, null::uuid, v_e2, (v_y + time '23:30') at time zone 'UTC', null::timestamptz, 'rostered to you|row-level security'),
      ('S3 a shift that is not a sleepover', s_awake, null::uuid, v_e1, ((v_y - 1) + time '10:00') at time zone 'UTC', null::timestamptz, 'rostered to you'),
      ('S3 a coverage shift that is not a sleepover', null::uuid, c_eve, v_e1, ((v_y - 5) + time '19:00') at time zone 'UTC', null::timestamptz, 'rostered to you'),
      ('S4 a start after the shift', s1, null::uuid, v_e1, ((v_y + 1) + time '08:00') at time zone 'UTC', null::timestamptz, 'within the shift'),
      ('S4b a start on a shift that has not begun', s_later, null::uuid, v_e1, now(), null::timestamptz, 'before the shift has begun'),
      ('S5 a start inside another period', s1, null::uuid, v_e1, (v_y + time '23:10') at time zone 'UTC', null::timestamptz, 'overlaps another period'),
      ('S5 a start before a period that ends later', s1, null::uuid, v_e1, (v_y + time '22:30') at time zone 'UTC', null::timestamptz, 'overlaps another period')
    ) as t(what, shift, cov, emp, st, en, expect)
  loop
    v_err := null;
    begin
      insert into public.sleepover_periods (tenant_id, shift_id, coverage_shift_id, employee_id, start_ts, end_ts)
      values (v_t, r.shift, r.cov, r.emp, r.st, r.en);
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or v_err !~ r.expect then
      fails := fails || coalesce('[' || r.what || ': ' || coalesce(v_err, 'accepted') || '] ', '[S2-S5 failure (message had a NULL part)]');
    end if;
  end loop;
  -- only one open at a time
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, s1, v_e1, (v_y + time '23:30') at time zone 'UTC') returning id into p2;
  v_err := null;
  begin
    insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
    values (v_t, s1, v_e1, (v_y + time '23:45') at time zone 'UTC');
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or v_err not like 'This active time overlaps another period%' then
    fails := fails || coalesce('[S5b a second open period: ' || coalesce(v_err, 'accepted') || '] ', '[S5b failure (message had a NULL part)]');
  end if;
  update public.sleepover_periods set end_ts = (v_y + time '23:50') at time zone 'UTC' where id = p2;
  -- closed across a period a manager added meanwhile
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, s1, v_e1, ((v_y + 1) + time '01:00') at time zone 'UTC') returning id into p3;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, end_ts, source)
  values (v_t, s1, v_e1, ((v_y + 1) + time '02:00') at time zone 'UTC', ((v_y + 1) + time '02:30') at time zone 'UTC', 'manual');
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_err := null;
  begin update public.sleepover_periods set end_ts = ((v_y + 1) + time '03:00') at time zone 'UTC' where id = p3; exception when others then v_err := sqlerrm; end;
  if v_err is null or v_err not like 'This active time overlaps another period%' then
    fails := fails || coalesce('[S5c closed across another period: ' || coalesce(v_err, 'accepted') || '] ', '[S5c failure (message had a NULL part)]');
  end if;
  update public.sleepover_periods set end_ts = ((v_y + 1) + time '01:30') at time zone 'UTC' where id = p3;
  -- a period a manager logged on the shift for someone else counts too (shift pay counts every period on the shift)
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, end_ts, source)
  values (v_t, s1, v_e2, ((v_y + 1) + time '04:00') at time zone 'UTC', ((v_y + 1) + time '04:30') at time zone 'UTC', 'manual');
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_err := null;
  begin
    insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
    values (v_t, s1, v_e1, ((v_y + 1) + time '04:10') at time zone 'UTC');
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or v_err not like 'This active time overlaps another period%' then
    fails := fails || coalesce('[S5d over a period logged for someone else: ' || coalesce(v_err, 'accepted') || '] ', '[S5d failure (message had a NULL part)]');
  end if;

  -- ---- S4 times moved into the shift and to no later than now ------------------------------------------------
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, s2, v_e1, ((v_y - 3) + time '20:30') at time zone 'UTC') returning id into p4;
  update public.sleepover_periods set end_ts = ((v_y - 2) + time '08:30') at time zone 'UTC' where id = p4;
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, s_now, v_e1, now() - interval '30 minutes') returning id into p_now1;
  update public.sleepover_periods set end_ts = now() + interval '1 hour' where id = p_now1;
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, s_now, v_e1, now() + interval '1 hour') returning id into p_now2;
  perform set_config('role', 'postgres', true); reset role;
  if (select (start_ts, end_ts) from public.sleepover_periods where id = p4)
     is distinct from (((v_y - 3) + time '22:00') at time zone 'UTC', ((v_y - 2) + time '07:00') at time zone 'UTC') then
    fails := fails || coalesce('[S4a an early start and a late end were not moved into the shift: ' || (select (start_ts, end_ts)::text from public.sleepover_periods where id = p4) || '] ', '[S4a failure (message had a NULL part)]');
  end if;
  if (select end_ts from public.sleepover_periods where id = p_now1) is distinct from now()
     or (select start_ts from public.sleepover_periods where id = p_now2) is distinct from now() then
    fails := fails || coalesce('[S4b a future end or start was not moved to now] ', '[S4b failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.sleepover_periods where shift_id = s1 and employee_id = v_e1 and end_ts is not null) <> 4 then
    fails := fails || coalesce('[S1 the worker''s periods were not all logged and closed] ', '[S1 failure (message had a NULL part)]');
  end if;

  -- ---- S3 a SIL sleepover coverage shift rostered to the worker ----------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  insert into public.sleepover_periods (tenant_id, coverage_shift_id, employee_id, start_ts)
  values (v_t, c1, v_e1, (v_y + time '23:00') at time zone 'UTC');
  perform set_config('request.jwt.claims', json_build_object('sub', v_w2, 'role', 'authenticated')::text, true);
  v_err := null;
  begin
    insert into public.sleepover_periods (tenant_id, coverage_shift_id, employee_id, start_ts)
    values (v_t, c1, v_e2, (v_y + time '23:30') at time zone 'UTC');
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or v_err not like '%rostered to you%' then
    fails := fails || coalesce('[S3d another worker logged on the coverage shift: ' || coalesce(v_err, 'accepted') || '] ', '[S3d failure (message had a NULL part)]');
  end if;

  -- ---- S6 staff and owner-run calls are not limited ----------------------------------------------------------
  v_err := null;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, end_ts, source)
    values (v_t, s_other, v_e2, (v_y + time '20:00') at time zone 'UTC', (v_y + time '23:30') at time zone 'UTC', 'manual');
    perform set_config('role', 'postgres', true); reset role;
    perform set_config('request.jwt.claims', '', true);
    insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, end_ts, source)
    values (v_t, s_other, v_e2, (v_y + time '23:00') at time zone 'UTC', ((v_y + 1) + time '08:00') at time zone 'UTC', 'manual');
  exception when others then v_err := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if v_err is not null then fails := fails || coalesce('[S6 a staff or owner-run period was refused: ' || v_err || '] ', '[S6 failure (message had a NULL part)]'); end if;
  if (select count(*) from public.sleepover_periods where shift_id = s_other and start_ts = (v_y + time '20:00') at time zone 'UTC') <> 1 then
    fails := fails || coalesce('[S6b a staff period was moved] ', '[S6b failure (message had a NULL part)]');
  end if;

  -- ---- S7 hygiene --------------------------------------------------------------------------------------------
  if not exists (select 1 from pg_trigger t where t.tgrelid = 'public.sleepover_periods'::regclass
                  and t.tgname = 'trg_sleepover_period_worker_guard' and not t.tgisinternal and t.tgenabled <> 'D'
                  and (t.tgtype & 2) = 0)   -- AFTER the write, so row level security refuses first
     or not exists (select 1 from pg_trigger t where t.tgrelid = 'public.sleepover_periods'::regclass
                  and t.tgname = 'trg_sleepover_period_clamp' and not t.tgisinternal and t.tgenabled <> 'D'
                  and (t.tgtype & 2) <> 0) then
    fails := fails || coalesce('[S7a a trigger is missing, disabled or at the wrong time] ', '[S7a failure (message had a NULL part)]');
  end if;
  if (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t
       where t.tgrelid = 'public.sleepover_periods'::regclass and not t.tgisinternal
         and t.tgname in ('trg_sleepover_period_clamp', 'trg_sleepover_period_close_only'))
     is distinct from 'trg_sleepover_period_clamp,trg_sleepover_period_close_only' then
    fails := fails || coalesce('[S7b the clamp must run before the close-only check] ', '[S7b failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public.tg_sleepover_period_worker_guard()', 'execute')
     or has_function_privilege('anon', 'public.tg_sleepover_period_worker_guard()', 'execute')
     or has_function_privilege('authenticated', 'public.tg_sleepover_period_clamp()', 'execute')
     or has_function_privilege('anon', 'public.tg_sleepover_period_clamp()', 'execute')
     or has_function_privilege('authenticated', 'public._sleepover_period_own_span(public.sleepover_periods, uuid)', 'execute')
     or has_function_privilege('anon', 'public._sleepover_period_own_span(public.sleepover_periods, uuid)', 'execute') then
    fails := fails || coalesce('[S7c a function is callable by clients] ', '[S7c failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'sleepover_period_guard_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'sleepover_period_guard_regression PASS';
end $$;

rollback;
