-- Q42: worker_credentials and worker_banning_order_checks answer one 'not found or not authorised' for a caller who
-- may not see the shift, whether or not the id exists (20261227212200_worker-shift-rpc-no-existence-probe).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Two organisations (NP One, NP Elsewhere). NP One has a manager, a worker and a client whose own login is a portal
-- participant; NP Elsewhere has a company admin; there is also a login with no organisation at all.
-- Pins, for both functions:
--   S1 the no-organisation login gets 'not authorised' for a real shift and a made-up id alike — and is refused
--      before the shift is read
--   S2 another organisation's admin gets one 'not found or not authorised' for a real shift and a made-up id alike
--      (before the fix: 403 for the real shift, 400 'not found' for the made-up one)
--   S3 the shift's own staff still get the rows, and a made-up id answers 'not found or not authorised' (42501)
--   S4 the client's own participant login still gets the rows; a made-up id is refused like any outsider
--   S5 anon is unauthenticated

\set ON_ERROR_STOP on
begin;

create temp table np_ids (k text primary key, v uuid not null) on commit drop;
create temp table np_fail (msg text not null) on commit drop;
create temp table np_res (probe text not null) on commit drop;

create function pg_temp.np(p_k text) returns uuid language sql stable as $$ select v from np_ids where k = p_k $$;

-- run one statement as the user; 'ok:<scalar>', 'rows:<n>' or 'err:<sqlstate>:<message>'
create function pg_temp.np_run(p_who text, p_sql text) returns text language plpgsql as $f$
declare v text; n bigint; v_state text; v_msg text;
begin
  perform set_config('request.jwt.claims',
    case when p_who is null then null
         else json_build_object('sub', pg_temp.np(p_who), 'role', 'authenticated')::text end, true);
  perform set_config('role', 'authenticated', true);
  begin
    if lower(ltrim(p_sql)) like 'select%' then
      execute p_sql into v;
      v := 'ok:' || coalesce(v, '');
    else
      execute p_sql;
      get diagnostics n = row_count;
      v := 'rows:' || n;
    end if;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    v := 'err:' || v_state || ':' || v_msg;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- call one of the two functions as the user, against a shift id or a literal (for the made-up ids)
create function pg_temp.np_call(p_who text, p_fn text, p_shift text) returns text language sql as $f$
  select pg_temp.np_run(p_who, format('select count(*)::text from public.%s(%L::uuid)', p_fn, p_shift));
$f$;

create function pg_temp.np_expect(p_label text, p_got text, p_want text) returns void language plpgsql as $f$
begin
  insert into np_res values (p_label);
  if p_got is null or p_got is distinct from p_want then
    insert into np_fail values (coalesce('[' || p_label || ' expected ' || p_want || ', got ' || p_got || ']',
                                         '[worker_shift_rpc_no_probe_regression.sql: expect failure (message had a NULL part)]'));
  end if;
end $f$;

-- ---- fixtures, written as the owner with triggers off ------------------------------------------------------------
do $$
declare k text; t uuid := gen_random_uuid(); o uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into np_ids values ('t', t), ('o', o);
  insert into public.tenants (id, name, slug) values (t, 'NP One', 'np-' || substr(md5(random()::text), 1, 10)),
                                                      (o, 'NP Elsewhere', 'np-o-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['mgr', 'w', 'part', 'admin_o', 'noorg']
  loop
    insert into np_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.np(k), 'authenticated', 'authenticated', k || '-' || pg_temp.np(k) || '@np.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.np(k), case when k = 'admin_o' then o when k = 'noorg' then null else t end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.np('mgr'), 'manager'), (pg_temp.np('part'), 'client'), (pg_temp.np('admin_o'), 'company_admin');
  insert into public.employees (id, tenant_id, full_name, is_active) values (pg_temp.np('w'), t, 'Wes Worker', true);
  insert into np_ids values ('c', gen_random_uuid()), ('s', gen_random_uuid());
  insert into public.clients (id, tenant_id, name, segment, status, user_id)
  values (pg_temp.np('c'), t, 'Pat Participant', 'ndis', 'active', pg_temp.np('part'));
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.np('s'), t, pg_temp.np('c'), pg_temp.np('w'), current_date + 10, '09:00', '11:00', 'scheduled');
  set local session_replication_role = origin;
end $$;

-- ---- S1: the no-organisation login gets the same refusal for a real shift and a made-up id ----------------------
do $$
declare v_random text := gen_random_uuid()::text;
begin
  perform pg_temp.np_expect('S1 no-org, banning, real shift',
    pg_temp.np_call('noorg', 'worker_banning_order_checks', pg_temp.np('s')::text), 'err:42501:not authorised');
  perform pg_temp.np_expect('S1 no-org, banning, made-up id',
    pg_temp.np_call('noorg', 'worker_banning_order_checks', v_random), 'err:42501:not authorised');
  perform pg_temp.np_expect('S1 no-org, credentials, real shift',
    pg_temp.np_call('noorg', 'worker_credentials', pg_temp.np('s')::text), 'err:42501:not authorised');
  perform pg_temp.np_expect('S1 no-org, credentials, made-up id',
    pg_temp.np_call('noorg', 'worker_credentials', v_random), 'err:42501:not authorised');
end $$;

-- ---- S2: another organisation's admin gets one answer whether or not the shift exists ----------------------------
do $$
declare v_random text := gen_random_uuid()::text;
begin
  perform pg_temp.np_expect('S2 other tenant admin, banning, real shift',
    pg_temp.np_call('admin_o', 'worker_banning_order_checks', pg_temp.np('s')::text), 'err:42501:not found or not authorised');
  perform pg_temp.np_expect('S2 other tenant admin, banning, made-up id',
    pg_temp.np_call('admin_o', 'worker_banning_order_checks', v_random), 'err:42501:not found or not authorised');
  perform pg_temp.np_expect('S2 other tenant admin, credentials, real shift',
    pg_temp.np_call('admin_o', 'worker_credentials', pg_temp.np('s')::text), 'err:42501:not found or not authorised');
  perform pg_temp.np_expect('S2 other tenant admin, credentials, made-up id',
    pg_temp.np_call('admin_o', 'worker_credentials', v_random), 'err:42501:not found or not authorised');
end $$;

-- ---- S3: the shift's own staff still get the rows; a made-up id is 'not found or not authorised' -----------------
do $$
declare v_random text := gen_random_uuid()::text; v_got text;
begin
  insert into np_res values ('S3 mgr, banning, real shift');
  v_got := pg_temp.np_call('mgr', 'worker_banning_order_checks', pg_temp.np('s')::text);
  if v_got is null or left(v_got, 3) is distinct from 'ok:' then
    insert into np_fail values (coalesce('[S3 the manager no longer reads the banning checks: ' || v_got || ']',
                                         '[worker_shift_rpc_no_probe_regression.sql: S3 message had a NULL part]'));
  end if;
  perform pg_temp.np_expect('S3 mgr, banning, made-up id',
    pg_temp.np_call('mgr', 'worker_banning_order_checks', v_random), 'err:42501:not found or not authorised');
  insert into np_res values ('S3 mgr, credentials, real shift');
  v_got := pg_temp.np_call('mgr', 'worker_credentials', pg_temp.np('s')::text);
  if v_got is null or left(v_got, 3) is distinct from 'ok:' then
    insert into np_fail values (coalesce('[S3 the manager no longer reads the credentials: ' || v_got || ']',
                                         '[worker_shift_rpc_no_probe_regression.sql: S3 message had a NULL part]'));
  end if;
  perform pg_temp.np_expect('S3 mgr, credentials, made-up id',
    pg_temp.np_call('mgr', 'worker_credentials', v_random), 'err:42501:not found or not authorised');
end $$;

-- ---- S4: the client's own participant still gets the rows; a made-up id is refused like any outsider --------------
do $$
declare v_random text := gen_random_uuid()::text; v_got text;
begin
  insert into np_res values ('S4 participant, banning, real shift');
  v_got := pg_temp.np_call('part', 'worker_banning_order_checks', pg_temp.np('s')::text);
  if v_got is null or left(v_got, 3) is distinct from 'ok:' then
    insert into np_fail values (coalesce('[S4 the participant no longer reads the banning checks: ' || v_got || ']',
                                         '[worker_shift_rpc_no_probe_regression.sql: S4 message had a NULL part]'));
  end if;
  perform pg_temp.np_expect('S4 participant, banning, made-up id',
    pg_temp.np_call('part', 'worker_banning_order_checks', v_random), 'err:42501:not found or not authorised');
end $$;

-- ---- S5: anon is unauthenticated ---------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.np_expect('S5 anon, banning',
    pg_temp.np_call(null, 'worker_banning_order_checks', pg_temp.np('s')::text), 'err:42501:unauthenticated');
  perform pg_temp.np_expect('S5 anon, credentials',
    pg_temp.np_call(null, 'worker_credentials', pg_temp.np('s')::text), 'err:42501:unauthenticated');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from np_res;
  for r in select msg from np_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 15 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)),
                               '[worker_shift_rpc_no_probe_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'worker shift rpc no-probe regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'worker shift rpc no-probe regression PASS (% probes: S1-S5)', v_n;
end $$;

rollback;
