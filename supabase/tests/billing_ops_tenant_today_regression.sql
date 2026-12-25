-- 20261224141400_billing_ops_tenant_today: Billing Ops reads "today" in the organisation's timezone, not the UTC date.
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Two organisations sit either side of UTC (Pacific/Kiritimati, UTC+14, and Pacific/Pago_Pago, UTC-11): at every hour
-- of the day one of them is on a different calendar date from UTC, so a check against the UTC date fails here at any
-- hour.
--
-- Pins:
--   O  billing_ops_overview counts a delivered, unbilled shift dated the organisation's today, and not one dated its
--      tomorrow
--   R  create_billing_run accepts a period ending on the organisation's today, and refuses one ending on its tomorrow

\set ON_ERROR_STOP on
begin;

create temp table bt_ids (k text primary key, v uuid) on commit drop;
create function pg_temp.bt(k text) returns uuid language sql stable as $f$ select v from bt_ids where bt_ids.k = $1 $f$;

-- runs p_sql as a signed-in user: 'ok:<first column>' or 'err:<message>'
create function pg_temp.bt_as(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into v;
    v := 'ok:' || coalesce(v, '');
  exception when others then
    v := 'err:' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.bt_eq(p_label text, p_got text, p_expected text) returns text
language sql immutable as $f$
  select case when p_got is not distinct from p_expected then ''
              else format('[%s: got %s, expected %s] ', p_label, coalesce(p_got, '<null>'), coalesce(p_expected, '<null>')) end
$f$;

create function pg_temp.bt_re(p_label text, p_got text, p_re text) returns text
language sql immutable as $f$
  select case when coalesce(p_got, '') ~ p_re then ''
              else format('[%s: got %s, expected to match %s] ', p_label, coalesce(p_got, '<null>'), p_re) end
$f$;

-- fixtures, written as the owner with triggers off
do $$
declare k text; tz text; v_t uuid; v_m uuid; v_c uuid; v_today date;
begin
  set local session_replication_role = replica;
  foreach k in array array['ahead', 'behind'] loop
    tz := case k when 'ahead' then 'Pacific/Kiritimati' else 'Pacific/Pago_Pago' end;
    v_t := gen_random_uuid(); v_m := gen_random_uuid(); v_c := gen_random_uuid();
    insert into bt_ids values ('t_' || k, v_t), ('m_' || k, v_m), ('c_' || k, v_c);
    insert into public.tenants (id, name, slug, timezone)
    values (v_t, 'BT ' || k, 'bt-' || k || '-' || substr(md5(random()::text), 1, 10), tz);
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (v_m, 'authenticated', 'authenticated', 'bt-' || k || '-' || v_m || '@bt.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (v_m, v_t, 'Manager ' || k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
    insert into public.user_roles (user_id, role) values (v_m, 'manager');
    insert into public.clients (id, tenant_id, name, segment) values (v_c, v_t, 'Client ' || k, 'ndis');
    v_today := (now() at time zone tz)::date;
    -- delivered and unbilled: one dated the organisation's today, one dated its tomorrow
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment)
    values (v_t, v_c, v_today, '09:00', '11:00', 'completed', 'ndis'),
           (v_t, v_c, v_today + 1, '09:00', '12:00', 'completed', 'ndis');
  end loop;
  set local session_replication_role = origin;
end $$;

do $$
declare
  fails text := '';
  v text; k text; v_today date;
begin
  foreach k in array array['ahead', 'behind'] loop
    v_today := (now() at time zone public.tenant_tz(pg_temp.bt('t_' || k)))::date;

    -- O: the overview counts today's shift (2 hours) and not tomorrow's (3 hours)
    v := pg_temp.bt_as(pg_temp.bt('m_' || k),
      'select (select coalesce(sum((x.value->>''shifts'')::int), 0)::text || ''/'' || coalesce(sum((x.value->>''hours'')::numeric), 0)::text
                 from jsonb_each(public.billing_ops_overview()->''unbilled'') x)');
    fails := fails || coalesce(pg_temp.bt_eq('O1 ' || k || ': today''s delivered shift is counted, tomorrow''s is not', v, 'ok:1/2.0'), '[billing_ops_tenant_today_regression.sql O1 failure (message had a NULL part)]');

    -- R: a run may end on the organisation's today (refused only for having nothing to bill), not on its tomorrow
    v := pg_temp.bt_as(pg_temp.bt('m_' || k),
      format('select public.create_billing_run(%L, %L, %L)::text', 'ndia_claim', v_today - 7, v_today));
    fails := fails || coalesce(pg_temp.bt_re('R1 ' || k || ': a run up to today is not in the future', v, '^(ok:|err:(?!period_in_future))'), '[billing_ops_tenant_today_regression.sql R1 failure (message had a NULL part)]');
    v := pg_temp.bt_as(pg_temp.bt('m_' || k),
      format('select public.create_billing_run(%L, %L, %L)::text', 'ndia_claim', v_today - 7, v_today + 1));
    fails := fails || coalesce(pg_temp.bt_eq('R2 ' || k || ': a run up to tomorrow is', v, 'err:period_in_future'), '[billing_ops_tenant_today_regression.sql R2 failure (message had a NULL part)]');
  end loop;

  if fails is distinct from '' then
    raise exception 'billing ops tenant today regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'billing ops tenant today regression: all checks passed';
end $$;

rollback;
