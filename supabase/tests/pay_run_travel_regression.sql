-- The pay-run preview, its digest and the approval include the travel claims the run pays (20261226151900_pay_run_preview_travel,
-- board task Q52). Runs in CI against a database built from migrations, in a rolled-back transaction, acting as real
-- logins (role authenticated + JWT claims). The fixture period is the fortnight that ended the Sunday before last.
--
-- Pins:
--   T1  the preview lists each worker's travel (km_travel, km_claim_ids) and adds it to their net and the totals' net;
--       a worker with no claim is worked out as before
--   T2  the digest covers the travel: a claim recorded after the preview changes that worker's digest, and nobody else's
--   T3  generate pays what the preview showed: each entry's net and travel, the run's net, exactly the claims the preview
--       named, the digest saved equal to the preview's, the audit row's travel
--   T4  a claim recorded after the run was generated is not in it: the preview of the same period shows it with the
--       claims the draft holds, and it does not hold up the approval; it stays unpaid
--   T5  the approval works the run out again with the claims it holds: a held claim whose amount changed makes the run
--       stale, naming the worker; restored, it approves
--   T6  a worker with a claim but nothing payable in the period gets no entry, and the claim stays unpaid
--   T7  the helpers are not SECURITY DEFINER and no client may call them
--   T8  generating again, replacing the draft, pays what the preview beside the draft showed: the draft's claims and the
--       one recorded since, the same nets, the same digest
--   T9  a draft saved before this migration (its digest without the travel it holds) is stale at approval
--   T10 the preview returns preview_digest, the digest of the run it showed (Q67)
--   T11 a claim filed between the preview and Create: generate given the preview's digest refuses, naming the worker,
--       and saves nothing; preview again and Create with the new digest pays it (Q67)
--   T12 an attendance change between the preview and Create is refused the same way, naming that worker (Q67)
--   T13 a caller that sends no digest keeps today's behaviour: Create pays what it works out (Q67)
--   T14 a digest from an earlier preview (before the claims) is refused (Q67)
-- Not pinned (one session cannot interleave with generate): the hold on unpaid claims while generate runs, and its
-- payroll_run_changed refusal when a claim it worked out changed before it was marked.

\set ON_ERROR_STOP on
begin;

create function pg_temp.as_login(p_uid uuid, p_aal text default 'aal2') returns void language plpgsql as $f$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', p_aal)::text, true);
end $f$;
create function pg_temp.as_owner() returns void language plpgsql as $f$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end $f$;
create function pg_temp.rpc_as(p_uid uuid, p_sql text) returns jsonb language plpgsql as $f$
declare r jsonb;
begin
  perform pg_temp.as_login(p_uid);
  execute p_sql into r;
  perform pg_temp.as_owner();
  return r;
exception when others then
  perform pg_temp.as_owner();
  return jsonb_build_object('error', coalesce(sqlerrm, '<null>'));
end $f$;
create function pg_temp.entry_of(p_run jsonb, p_emp uuid) returns jsonb language sql as $f$
  select x from jsonb_array_elements(coalesce(p_run->'entries', '[]'::jsonb)) x where x->>'employee_id' = p_emp::text
$f$;

do $suite$
declare
  v_t uuid; v_mgr1 uuid := gen_random_uuid(); v_mgr2 uuid := gen_random_uuid(); v_emp_u uuid := gen_random_uuid();
  v_e1 uuid; v_e2 uuid; v_e3 uuid; v_c uuid; v_s uuid; v_s1 uuid; v_tz text; v_d date; v_p0 date; v_p1 date; v_today date;
  v_k1 uuid; v_k2 uuid; v_k3 uuid; v_k4 uuid; v_k5 uuid; v_dg jsonb; v_a1 numeric; v_a2 numeric; v_a3 numeric; v_run uuid;
  base jsonb; pv jsonb; pv2 jsonb; pv3 jsonb; r jsonb; e jsonb; v_n int;
  fails text := '';
begin
  insert into public.tenants (name, slug, timezone) values ('TRV', 'trv-' || substr(md5(random()::text), 1, 8), 'Australia/Sydney') returning id into v_t;
  update public.tenants set plan = 'enterprise' where id = v_t;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select v_t, y.mid, true from unnest(public.plan_default_modules('enterprise')) as y(mid)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  v_tz := public.tenant_tz(v_t);
  v_today := (now() at time zone v_tz)::date;
  v_p0 := date_trunc('week', v_today)::date - 14;
  v_p1 := v_p0 + 13;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'trv-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_mgr1, v_mgr2, v_emp_u]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr1, v_t, 'TRV Manager One'), (v_mgr2, v_t, 'TRV Manager Two'), (v_emp_u, v_t, 'TRV Worker')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr1, 'manager'), (v_mgr2, 'manager'), (v_emp_u, 'employee')
  on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_t, v_emp_u, 'TRV Worker', true, 2, 1, 'part_time', 38) returning id into v_e1;
  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_t, 'TRV Second', true, 2, 1, 'part_time', 38) returning id into v_e2;
  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_t, 'TRV Idle', true, 2, 1, 'part_time', 38) returning id into v_e3;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'TRV Participant', 'ndis') returning id into v_c;
  delete from public.schads_pay_rates where tenant_id = v_t;
  insert into public.schads_pay_rates (tenant_id, classification_level, pay_point, description, base_hourly_rate,
    saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
    overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
    is_active, effective_from, stream, employment_type, source)
  values (v_t, 2, 1, 'TRV L2.1', 36.22, 1.5, 2, 2.5, 0.125, 0.15, 1.5, 2, 62.87, 21.81, true, '2025-01-01', 'sacs', 'full_time_part_time', 'award_default');
  delete from public.public_holidays where holiday_date between v_p0 and v_today + 30;
  foreach v_d in array array[v_p0 + 1, v_p0 + 2] loop
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_c, v_e1, v_d, '09:00', '17:00', 'scheduled') returning id into v_s;
    v_s1 := coalesce(v_s1, v_s);
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
    values (v_t, v_c, v_e1, v_s, (v_d + time '09:00') at time zone v_tz, (v_d + time '17:00') at time zone v_tz, 8);
  end loop;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e2, v_p0 + 3, '09:00', '17:00', 'scheduled') returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e2, v_s, ((v_p0 + 3) + time '09:00') at time zone v_tz, ((v_p0 + 3) + time '17:00') at time zone v_tz, 8);

  base := public._payroll_run_compute(v_t, v_p0, v_p1, '{}'::jsonb);
  if pg_temp.entry_of(base, v_e1) is null or pg_temp.entry_of(base, v_e2) is null or pg_temp.entry_of(base, v_e3) is not null then
    fails := fails || coalesce(format('[F0 the fixture run: %s] ', base->'entries'), '[F0 failure (message had a NULL part)]');
  end if;
  insert into public.km_reimbursements (tenant_id, employee_id, shift_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e1, v_s1, 12, 0.88, 10.56) returning id, total_amount into v_k1, v_a1;
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e1, 20, 0.88, 17.60) returning id, total_amount into v_k2, v_a2;
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e3, 5, 0.88, 4.40) returning id into v_k4;
  if coalesce(v_a1, 0) <= 0 or coalesce(v_a2, 0) <= 0 then
    fails := fails || coalesce(format('[F1 the claims have no amount: %s, %s] ', v_a1, v_a2), '[F1 failure (message had a NULL part)]');
  end if;

  -- T1
  pv := pg_temp.rpc_as(v_mgr1, format('select public.preview_payroll_run(%L, %L)', v_p0, v_p1));
  e := pg_temp.entry_of(pv, v_e1);
  if pv ? 'error' or e is null
     or (e->>'km_travel')::numeric is distinct from round(v_a1 + v_a2, 2)
     or (e->>'net_pay')::numeric is distinct from round((pg_temp.entry_of(base, v_e1)->>'net_pay')::numeric + v_a1 + v_a2, 2)
     or (e->'breakdown_json'->'reimbursements'->>'km_travel')::numeric is distinct from round(v_a1 + v_a2, 2)
     or e->'km_claim_ids' is distinct from (select jsonb_agg(x order by x) from unnest(array[v_k1, v_k2]) x)
     or (e->>'gross_pay')::numeric is distinct from (pg_temp.entry_of(base, v_e1)->>'gross_pay')::numeric
     or (e->>'tax_amount')::numeric is distinct from (pg_temp.entry_of(base, v_e1)->>'tax_amount')::numeric then
    fails := fails || coalesce(format('[T1 the worker''s travel in the preview: %s] ', coalesce(pv->>'error', e::text)), '[T1 failure (message had a NULL part)]');
  end if;
  if pg_temp.entry_of(pv, v_e2) is distinct from pg_temp.entry_of(base, v_e2) then
    fails := fails || coalesce(format('[T1b a worker with no claim: %s] ', pg_temp.entry_of(pv, v_e2)), '[T1b failure (message had a NULL part)]');
  end if;
  if (pv->'totals'->>'net')::numeric is distinct from (base->'totals'->>'net')::numeric + round(v_a1 + v_a2, 2)
     or (pv->'totals'->>'km_travel')::numeric is distinct from round(v_a1 + v_a2, 2) then
    fails := fails || coalesce(format('[T1c the totals: %s] ', pv->'totals'), '[T1c failure (message had a NULL part)]');
  end if;
  if pg_temp.entry_of(pv, v_e3) is not null then
    fails := fails || coalesce('[T6 a worker with nothing payable got an entry for travel] ', '[T6 failure (message had a NULL part)]');
  end if;

  -- T2
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e1, 3, 0.88, 2.64) returning id, total_amount into v_k3, v_a3;
  pv2 := pg_temp.rpc_as(v_mgr1, format('select public.preview_payroll_run(%L, %L)', v_p0, v_p1));
  if public._payroll_compute_digest(pv2)->>v_e1::text is not distinct from public._payroll_compute_digest(pv)->>v_e1::text
     or public._payroll_compute_digest(pv2)->>v_e2::text is distinct from public._payroll_compute_digest(pv)->>v_e2::text then
    fails := fails || coalesce('[T2 a claim recorded after the preview did not change only that worker''s digest] ', '[T2 failure (message had a NULL part)]');
  end if;
  delete from public.km_reimbursements where id = v_k3;
  pv := pg_temp.rpc_as(v_mgr1, format('select public.preview_payroll_run(%L, %L)', v_p0, v_p1));

  -- T3
  r := pg_temp.rpc_as(v_mgr1, format('select public.generate_payroll_run(%L, %L, %L)', v_p0, v_p1, v_p1));
  v_run := (r->>'run_id')::uuid;
  if r ? 'error' or v_run is null then
    fails := fails || coalesce(format('[T3 generate: %s] ', r), '[T3 failure (message had a NULL part)]');
  else
    select count(*) into v_n from public.payroll_entries pe
     where pe.payroll_run_id = v_run
       and pe.net_pay is not distinct from round((pg_temp.entry_of(pv, pe.employee_id)->>'net_pay')::numeric, 2)
       and (pe.breakdown_json->'reimbursements'->>'km_travel')::numeric is not distinct from (pg_temp.entry_of(pv, pe.employee_id)->'breakdown_json'->'reimbursements'->>'km_travel')::numeric;
    if v_n <> 2 or (select count(*) from public.payroll_entries where payroll_run_id = v_run) <> 2 then
      fails := fails || coalesce(format('[T3 the entries are not the preview''s: %s of 2] ', v_n), '[T3 failure (message had a NULL part)]');
    end if;
    if (select total_net from public.payroll_runs where id = v_run) is distinct from
       (select round(sum((x->>'net_pay')::numeric), 2) from jsonb_array_elements(pv->'entries') x) then
      fails := fails || coalesce('[T3b the run''s net is not the preview''s] ', '[T3b failure (message had a NULL part)]');
    end if;
    if (select array_agg(id order by id) from public.km_reimbursements where payroll_run_id = v_run and added_to_payroll)
         is distinct from (select array_agg(x order by x) from unnest(array[v_k1, v_k2]) x) then
      fails := fails || coalesce('[T3c the claims marked are not the ones the preview named] ', '[T3c failure (message had a NULL part)]');
    end if;
    if (select d.digest from public.payroll_run_digests d where d.payroll_run_id = v_run) is distinct from public._payroll_compute_digest(pv) then
      fails := fails || coalesce('[T3d the digest saved is not the preview''s] ', '[T3d failure (message had a NULL part)]');
    end if;
    if (select (a.new_data->>'km_travel')::numeric from public.audit_logs a where a.entity_id = v_run and a.action = 'created') is distinct from round(v_a1 + v_a2, 2) then
      fails := fails || coalesce('[T3e the audit row''s travel] ', '[T3e failure (message had a NULL part)]');
    end if;
  end if;
  if (select coalesce(added_to_payroll, false) or payroll_run_id is not null from public.km_reimbursements where id = v_k4) then
    fails := fails || coalesce('[T6b the claim of a worker with nothing payable was marked] ', '[T6b failure (message had a NULL part)]');
  end if;

  -- T4
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e1, 3, 0.88, 2.64) returning id, total_amount into v_k3, v_a3;
  pv3 := pg_temp.rpc_as(v_mgr1, format('select public.preview_payroll_run(%L, %L)', v_p0, v_p1));
  if (pg_temp.entry_of(pv3, v_e1)->>'km_travel')::numeric is distinct from round(v_a1 + v_a2 + v_a3, 2) then
    fails := fails || coalesce(format('[T4 the preview with a draft standing: %s] ', coalesce(pv3->>'error', pg_temp.entry_of(pv3, v_e1)::text)), '[T4 failure (message had a NULL part)]');
  end if;

  -- T8: generate again, replacing the draft
  r := pg_temp.rpc_as(v_mgr1, format('select public.generate_payroll_run(%L, %L, %L, %L)', v_p0, v_p1, v_p1, v_run));
  if r ? 'error' or (r->>'run_id')::uuid is null or exists (select 1 from public.payroll_runs where id = v_run) then
    fails := fails || coalesce(format('[T8 replacing the draft: %s] ', r), '[T8 failure (message had a NULL part)]');
  else
    v_run := (r->>'run_id')::uuid;
    select count(*) into v_n from public.payroll_entries pe
     where pe.payroll_run_id = v_run
       and pe.net_pay is not distinct from round((pg_temp.entry_of(pv3, pe.employee_id)->>'net_pay')::numeric, 2);
    if v_n <> 2
       or (select array_agg(id order by id) from public.km_reimbursements where payroll_run_id = v_run and added_to_payroll)
            is distinct from (select array_agg(x order by x) from unnest(array[v_k1, v_k2, v_k3]) x)
       or (select d.digest from public.payroll_run_digests d where d.payroll_run_id = v_run) is distinct from public._payroll_compute_digest(pv3) then
      fails := fails || coalesce(format('[T8 the replacement is not what the preview beside the draft showed: %s of 2 entries] ', v_n), '[T8 failure (message had a NULL part)]');
    end if;
  end if;
  -- a claim recorded after this run was generated
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e1, 4, 0.88, 3.52) returning id into v_k5;

  -- T9: a draft saved before this migration: its digest left the travel out
  select d.digest into v_dg from public.payroll_run_digests d where d.payroll_run_id = v_run;
  update public.payroll_run_digests set digest = public._payroll_compute_digest(public._payroll_run_compute(v_t, v_p0, v_p1, jsonb_build_object('payment_date', v_p1)))
   where payroll_run_id = v_run;
  r := pg_temp.rpc_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run));
  if coalesce(r->>'error', '') not like 'payroll_run_stale: run %(TRV Worker)%' then
    fails := fails || coalesce(format('[T9 a pre-migration draft with travel, the approval: %s] ', r), '[T9 failure (message had a NULL part)]');
  end if;
  update public.payroll_run_digests set digest = v_dg where payroll_run_id = v_run;

  -- T5
  update public.km_reimbursements set distance_km = distance_km + 1 where id = v_k1;
  r := pg_temp.rpc_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run));
  if coalesce(r->>'error', '') not like 'payroll_run_stale: run %travel claims (TRV Worker)%' then
    fails := fails || coalesce(format('[T5 a held claim changed, the approval: %s] ', r), '[T5 failure (message had a NULL part)]');
  end if;
  update public.km_reimbursements set distance_km = distance_km - 1 where id = v_k1;
  r := pg_temp.rpc_as(v_mgr2, format('select public.approve_payroll_run(%L, %L)', v_run, (select total_net from public.payroll_runs where id = v_run)));
  if r ? 'error' or (select status from public.payroll_runs where id = v_run) is distinct from 'approved' then
    fails := fails || coalesce(format('[T4b the approval with a later claim recorded: %s] ', r), '[T4b failure (message had a NULL part)]');
  end if;
  if (select coalesce(added_to_payroll, false) or payroll_run_id is not null from public.km_reimbursements where id = v_k5) then
    fails := fails || coalesce('[T4c the later claim was paid by the run] ', '[T4c failure (message had a NULL part)]');
  end if;

  -- T7
  select count(*) into v_n from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname in ('_payroll_travel_claims', '_payroll_with_travel')
     and not p.prosecdef
     and not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute');
  if v_n <> 2 then
    fails := fails || coalesce(format('[T7 the helpers: %s of 2] ', v_n), '[T7 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'pay_run_travel_regression FAILED: %', coalesce(fails, '(a failure message was NULL)');
  end if;
  raise notice 'pay_run_travel_regression: all pins hold';
end $suite$;

-- Q67: a travel claim (or any other pay input) filed between the preview and Create is no longer paid unseen. Own
-- tenant and fixture, so these pins stand independent of the block above.
do $suite$
declare
  v_t uuid; v_mgr1 uuid := gen_random_uuid(); v_emp_u uuid := gen_random_uuid();
  v_e1 uuid; v_e2 uuid; v_c uuid; v_s uuid; v_s2 uuid; v_tz text; v_d date; v_p0 date; v_p1 date; v_today date;
  v_k1 uuid; v_k2 uuid; v_run uuid; v_run2 uuid; v_paid uuid[]; v_n int;
  pv jsonb; pv2 jsonb; r jsonb;
  fails text := '';
begin
  insert into public.tenants (name, slug, timezone) values ('TRV2', 'trv2-' || substr(md5(random()::text), 1, 8), 'Australia/Sydney') returning id into v_t;
  update public.tenants set plan = 'enterprise' where id = v_t;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select v_t, y.mid, true from unnest(public.plan_default_modules('enterprise')) as y(mid)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  v_tz := public.tenant_tz(v_t);
  v_today := (now() at time zone v_tz)::date;
  v_p0 := date_trunc('week', v_today)::date - 14;
  v_p1 := v_p0 + 13;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'trv2-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_mgr1, v_emp_u]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr1, v_t, 'TRV2 Manager'), (v_emp_u, v_t, 'TRV2 Worker')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr1, 'manager'), (v_emp_u, 'employee')
  on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_t, v_emp_u, 'TRV2 One', true, 2, 1, 'part_time', 38) returning id into v_e1;
  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_t, 'TRV2 Two', true, 2, 1, 'part_time', 38) returning id into v_e2;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'TRV2 Participant', 'ndis') returning id into v_c;
  delete from public.schads_pay_rates where tenant_id = v_t;
  insert into public.schads_pay_rates (tenant_id, classification_level, pay_point, description, base_hourly_rate,
    saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
    overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
    is_active, effective_from, stream, employment_type, source)
  values (v_t, 2, 1, 'TRV2 L2.1', 36.22, 1.5, 2, 2.5, 0.125, 0.15, 1.5, 2, 62.87, 21.81, true, '2025-01-01', 'sacs', 'full_time_part_time', 'award_default');
  delete from public.public_holidays where holiday_date between v_p0 and v_today + 30;
  foreach v_d in array array[v_p0 + 1, v_p0 + 2] loop
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_c, v_e1, v_d, '09:00', '17:00', 'scheduled') returning id into v_s;
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
    values (v_t, v_c, v_e1, v_s, (v_d + time '09:00') at time zone v_tz, (v_d + time '17:00') at time zone v_tz, 8);
  end loop;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e2, v_p0 + 3, '09:00', '17:00', 'scheduled') returning id into v_s2;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e2, v_s2, ((v_p0 + 3) + time '09:00') at time zone v_tz, ((v_p0 + 3) + time '17:00') at time zone v_tz, 8);

  -- T10
  pv := pg_temp.rpc_as(v_mgr1, format('select public.preview_payroll_run(%L, %L)', v_p0, v_p1));
  if pv ? 'error' or pv -> 'preview_digest' is null
     or pv -> 'preview_digest' is distinct from public._payroll_compute_digest(pv) then
    fails := fails || coalesce(format('[T10 the preview''s digest: %s] ', coalesce(pv->>'error', pv->>'preview_digest')), '[T10 failure (message had a NULL part)]');
  end if;

  -- T13: a caller that sends no digest keeps today's behaviour
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e1, 12, 0.88, 10.56) returning id into v_k1;
  r := pg_temp.rpc_as(v_mgr1, format('select public.generate_payroll_run(%L, %L, %L)', v_p0, v_p1, v_p1));
  v_run := (r->>'run_id')::uuid;
  if r ? 'error' or v_run is null
     or (select coalesce(added_to_payroll, false) from public.km_reimbursements where id = v_k1) is not true then
    fails := fails || coalesce(format('[T13 generating with no digest: %s] ', r), '[T13 failure (message had a NULL part)]');
  end if;

  -- T11: a claim filed between the preview and Create
  pv2 := pg_temp.rpc_as(v_mgr1, format('select public.preview_payroll_run(%L, %L)', v_p0, v_p1));
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e1, 3, 0.88, 2.64) returning id into v_k2;
  -- the draft of this period is being replaced, as the page does when one stands
  r := pg_temp.rpc_as(v_mgr1, format('select public.generate_payroll_run(%L, %L, %L, %L, %L)', v_p0, v_p1, v_p1, v_run, pv2->'preview_digest'));
  if coalesce(r->>'error', '') not like 'payroll_run_changed: pay changed since it was previewed (TRV2 One):%' then
    fails := fails || coalesce(format('[T11 the claim between preview and Create: %s] ', r), '[T11 failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.payroll_runs where tenant_id = v_t) is distinct from 1
     or (select coalesce(added_to_payroll, false) or payroll_run_id is not null from public.km_reimbursements where id = v_k2) then
    fails := fails || coalesce('[T11b the refusal saved something: a run or the claim] ', '[T11b failure (message had a NULL part)]');
  end if;

  -- T12: an attendance change between the preview and Create
  update public.client_attendance set check_out = check_in + interval '4 hours', worked_hours = 4 where shift_id = v_s2;
  r := pg_temp.rpc_as(v_mgr1, format('select public.generate_payroll_run(%L, %L, %L, %L, %L)', v_p0, v_p1, v_p1, v_run, pv2->'preview_digest'));
  if coalesce(r->>'error', '') not like 'payroll_run_changed: pay changed since it was previewed (%TRV2 Two)%' then
    fails := fails || coalesce(format('[T12 the attendance change: %s] ', r), '[T12 failure (message had a NULL part)]');
  end if;
  update public.client_attendance set check_out = check_in + interval '8 hours', worked_hours = 8 where shift_id = v_s2;

  -- T14: the digest of an earlier preview (before the claims)
  r := pg_temp.rpc_as(v_mgr1, format('select public.generate_payroll_run(%L, %L, %L, %L, %L)', v_p0, v_p1, v_p1, v_run, pv->'preview_digest'));
  if coalesce(r->>'error', '') not like 'payroll_run_changed: pay changed since it was previewed%' then
    fails := fails || coalesce(format('[T14 the stale digest: %s] ', r), '[T14 failure (message had a NULL part)]');
  end if;

  -- T11c: preview again (the draft stands, the new claim is listed) and Create with that digest pays it
  pv2 := pg_temp.rpc_as(v_mgr1, format('select public.preview_payroll_run(%L, %L)', v_p0, v_p1));
  r := pg_temp.rpc_as(v_mgr1, format('select public.generate_payroll_run(%L, %L, %L, %L, %L)', v_p0, v_p1, v_p1, v_run, pv2->'preview_digest'));
  v_run2 := (r->>'run_id')::uuid;
  if r ? 'error' or v_run2 is null or v_run2 = v_run or exists (select 1 from public.payroll_runs where id = v_run) then
    fails := fails || coalesce(format('[T11c creating with the fresh digest: %s] ', r), '[T11c failure (message had a NULL part)]');
  else
    select d.digest into r from public.payroll_run_digests d where d.payroll_run_id = v_run2;
    if r is distinct from public._payroll_compute_digest(pv2) then
      fails := fails || coalesce('[T11d the saved digest is not the fresh preview''s] ', '[T11d failure (message had a NULL part)]');
    end if;
    select array_agg(id order by id) into v_paid from public.km_reimbursements where payroll_run_id = v_run2 and added_to_payroll;
    if v_paid is distinct from (select array_agg(x order by x) from unnest(array[v_k1, v_k2]) x) then
      fails := fails || coalesce('[T11e the claims the fresh preview listed are not the ones paid] ', '[T11e failure (message had a NULL part)]');
    end if;
  end if;

  if fails is distinct from '' then
    raise exception 'pay_run_travel_regression FAILED: %', coalesce(fails, '(a failure message was NULL)');
  end if;
  raise notice 'pay_run_travel_regression: Q67 pins hold';
end $suite$;

rollback;
