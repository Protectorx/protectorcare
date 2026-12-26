-- Q59: a function's "not found" is HTTP 404, not a server crash (20261226174200_not_found_is_404). Runs in CI against
-- a database built from migrations; everything is rolled back.
--
-- PostgREST answers SQLSTATE class P0 other than P0001 with HTTP 500, and PTxyz with HTTP xyz.
--
-- Pins:
--   F1 a viewer who calls six app functions with an id that does not exist gets SQLSTATE PT404 (HTTP 404) and the
--      same message as before (callers match on it): complete_shift, generate_funding_periods, invite_tenant_to_group,
--      resolve_ops_exception, revoke_calendar_feed, rollover_funding_period
--   F2 no function in public raises P0002 / no_data_found (errcode = or := 'P0002' or 'no_data_found', RAISE no_data_found,
--      RAISE SQLSTATE 'P0002'). A new "not found" uses PT404.
--   F3 the 50 functions the migration patched raise PT404 (at least 50 do)

\set ON_ERROR_STOP on
begin;

create temp table nf_fail (msg text) on commit drop;
create temp table nf_res (probe text) on commit drop;
grant insert on nf_fail, nf_res to authenticated;

do $$
declare
  v_t uuid; v_view uuid := gen_random_uuid(); v_missing uuid := gen_random_uuid();
  r record; v_state text; v_msg text;
begin
  insert into public.tenants (name, slug, plan) values ('NF org', 'nf-' || substr(md5(random()::text), 1, 8), 'business')
  returning id into v_t;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_view, 'nf-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}',
          '{}', 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_view, v_t, 'NF Viewer')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_view, 'viewer') on conflict do nothing;

  perform set_config('request.jwt.claims', json_build_object('sub', v_view, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  for r in select * from (values
      ('complete_shift', format('select public.complete_shift(%L::uuid, null)', v_missing), 'shift_not_found: shift not found'),
      ('generate_funding_periods', format('select public.generate_funding_periods(%L::uuid, null)', v_missing), 'care plan not found'),
      ('invite_tenant_to_group', format('select public.invite_tenant_to_group(%L::uuid, %L)', v_missing, 'nf-other'), 'group not found'),
      ('resolve_ops_exception', format('select public.resolve_ops_exception(%L::uuid, null, null)', v_missing), 'exception not found'),
      ('revoke_calendar_feed', format('select public.revoke_calendar_feed(%L::uuid)', v_missing), 'calendar_feed_not_found'),
      ('rollover_funding_period', format('select public.rollover_funding_period(%L::uuid)', v_missing), 'funding period not found')
    ) t(fn, stmt, want)
  loop
    v_state := null; v_msg := null;
    begin
      execute r.stmt;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    end;
    insert into nf_res values ('F1 ' || r.fn);
    if v_state is distinct from 'PT404' or v_msg is distinct from r.want then
      insert into nf_fail values (coalesce(format('[F1 %s answered %s %s, wanted PT404 %s]', r.fn, coalesce(v_state, 'no error'),
                                                  coalesce(v_msg, '-'), r.want),
                                           '[not_found_is_404_regression.sql: the F1 message had a NULL part]'));
    end if;
  end loop;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end $$;

do $$
declare v_bad text; v_n int;
begin
  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into v_bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f'
     and replace(pg_get_functiondef(p.oid), E'\r\n', E'\n')
         ~* '(\merrcode\s*:?=\s*''(P0002|no_data_found)''|raise\s+no_data_found\M|raise\s+sqlstate\s+''P0002'')';
  insert into nf_res values ('F2');
  if v_bad is not null then
    insert into nf_fail values (coalesce(format('[F2 raises P0002 (HTTP 500), use PT404: %s]', v_bad),
                                         '[not_found_is_404_regression.sql: the F2 message had a NULL part]'));
  end if;
  select count(*) into v_n
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f'
     and replace(pg_get_functiondef(p.oid), E'\r\n', E'\n') ~* 'errcode\s*=\s*''PT404''';
  insert into nf_res values ('F3');
  if v_n is null or v_n < 50 then
    insert into nf_fail values (coalesce(format('[F3 only %s functions raise PT404]', v_n),
                                         '[not_found_is_404_regression.sql: the F3 message had a NULL part]'));
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from nf_res;
  for r in select msg from nf_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 8 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)),
                               '[not_found_is_404_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'not found is 404 regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'not found is 404 regression PASS (% probes: F1-F3)', v_n;
end $$;

rollback;
