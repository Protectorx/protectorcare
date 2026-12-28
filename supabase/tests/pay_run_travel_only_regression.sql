-- A worker whose only money a period owes is a travel claim appears in the preview and the run, and the travel is
-- paid (20261228164400_pay-run-travel-only-worker, board task Q66). Runs in CI against a database built from
-- migrations, in a rolled-back transaction, acting as real logins (role authenticated + JWT claims). The fixture
-- period is the fortnight that ended the Sunday before last.
--
-- Pins:
--   T1  the preview gives a travel-only worker an entry: no hours, no gross, PAYG and super of 0, the travel as the
--       net (untaxed, not supered), the claims named; a worker with attendance is worked out as before; the totals
--       carry the travel; a casual whose only other item is unpaid leave gets an entry too, the leave still listed
--       as not paid
--   T2  the digest covers the travel-only workers: a claim recorded after the preview changes only that worker's
--       digest member
--   T3  generate saves what the preview showed: the zero-hour entries, zero-amount super rows, exactly the claims
--       named marked with the run, the digest equal to the preview's, the run's totals and the audit row's travel
--   T4  approval re-checks the travel it holds: a held claim whose amount changed makes the run stale naming the
--       worker; restored, a claim filed after the run was generated does not hold up the approval and stays unpaid
--   T5  a run whose only entries are travel does not raise 'Nothing payable this period'; a period with nothing at
--       all still raises it, with the same message as before
--   T6  an inactive (left) worker is still paid: their travel-only entry is in the preview, the run and the approval
--   T7  the compute helper is still not callable by a login
--   P   the migration's in-place patches apply to a function stored with CRLF line endings (as in production)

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
  v_t uuid; v_tb uuid; v_tc uuid;
  v_mgr1 uuid := gen_random_uuid(); v_mgr2 uuid := gen_random_uuid(); v_mgrb uuid := gen_random_uuid(); v_mgrc uuid := gen_random_uuid();
  v_e1 uuid; v_e2 uuid; v_e3 uuid; v_e4 uuid; v_eb uuid; v_c uuid; v_s uuid; v_tz text; v_d date; v_p0 date; v_p1 date; v_today date;
  v_lr uuid; v_k1 uuid; v_k2 uuid; v_k3 uuid; v_k4 uuid; v_k5 uuid; v_k6 uuid; v_kb uuid;
  v_a1 numeric; v_a2 numeric; v_a3 numeric; v_a4 numeric; v_ab numeric; v_run uuid; v_runb uuid;
  base jsonb; pv jsonb; pv2 jsonb; r jsonb; e jsonb; v_n int; v_msg text;
  fails text := '';
begin
  insert into public.tenants (name, slug, timezone) values ('TRO', 'tro-' || substr(md5(random()::text), 1, 8), 'Australia/Sydney') returning id into v_t;
  insert into public.tenants (name, slug, timezone) values ('TRO-B', 'trob-' || substr(md5(random()::text), 1, 8), 'Australia/Sydney') returning id into v_tb;
  insert into public.tenants (name, slug, timezone) values ('TRO-C', 'troc-' || substr(md5(random()::text), 1, 8), 'Australia/Sydney') returning id into v_tc;
  update public.tenants set plan = 'enterprise' where id in (v_t, v_tb, v_tc);
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select x.id, y.mid, true from (values (v_t), (v_tb), (v_tc)) as x(id), unnest(public.plan_default_modules('enterprise')) as y(mid)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  v_tz := public.tenant_tz(v_t);
  v_today := (now() at time zone v_tz)::date;
  v_p0 := date_trunc('week', v_today)::date - 14;
  v_p1 := v_p0 + 13;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'tro-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_mgr1, v_mgr2, v_mgrb, v_mgrc]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr1, v_t, 'TRO Manager One'), (v_mgr2, v_t, 'TRO Manager Two'), (v_mgrb, v_tb, 'TRO-B Manager'), (v_mgrc, v_tc, 'TRO-C Manager')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr1, 'manager'), (v_mgr2, 'manager'), (v_mgrb, 'manager'), (v_mgrc, 'manager')
  on conflict do nothing;
  -- e1 works the period; e2 owes travel only; e3 (inactive: left) owes travel only; e4 is a casual with only
  -- approved leave and a travel claim
  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_t, 'TRO Worker', true, 2, 1, 'part_time', 38) returning id into v_e1;
  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_t, 'TRO TravelOnly', true, 2, 1, 'part_time', 38) returning id into v_e2;
  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_t, 'TRO LeftWorker', false, 2, 1, 'part_time', 38) returning id into v_e3;
  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_t, 'TRO CasualLeave', true, 2, 1, 'casual', 38) returning id into v_e4;
  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_tb, 'TRO-B OnlyTravel', true, 2, 1, 'part_time', 38) returning id into v_eb;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'TRO Participant', 'ndis') returning id into v_c;
  delete from public.schads_pay_rates where tenant_id in (v_t, v_tb, v_tc);
  insert into public.schads_pay_rates (tenant_id, classification_level, pay_point, description, base_hourly_rate,
    saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
    overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
    is_active, effective_from, stream, employment_type, source)
  select x.id, 2, 1, 'TRO L2.1', 36.22, 1.5, 2, 2.5, 0.125, 0.15, 1.5, 2, 62.87, 21.81, true, '2025-01-01', 'sacs', 'full_time_part_time', 'award_default'
    from (values (v_t), (v_tb), (v_tc)) as x(id);
  delete from public.public_holidays where holiday_date between v_p0 and v_today + 30;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e1, v_p0 + 1, '09:00', '17:00', 'scheduled') returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, ((v_p0 + 1) + time '09:00') at time zone v_tz, ((v_p0 + 1) + time '17:00') at time zone v_tz, 8);
  insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date)
  values (v_t, v_e4, 'annual', 'approved', v_p0 + 2, v_p0 + 3) returning id into v_lr;

  base := public._payroll_run_compute(v_t, v_p0, v_p1, '{}'::jsonb);
  if pg_temp.entry_of(base, v_e1) is null or jsonb_array_length(base->'entries') <> 1 then
    fails := fails || coalesce(format('[F0 the fixture run: %s] ', base->'entries'), '[F0 failure (message had a NULL part)]');
  end if;
  insert into public.km_reimbursements (tenant_id, employee_id, shift_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e2, v_s, 12, 0.88, 10.56) returning id, total_amount into v_k1, v_a1;
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e2, 20, 0.88, 17.60) returning id, total_amount into v_k2, v_a2;
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e3, 5, 0.88, 4.40) returning id, total_amount into v_k3, v_a3;
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e4, 10, 0.88, 8.80) returning id, total_amount into v_k4, v_a4;
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_tb, v_eb, 14, 0.88, 12.34) returning id, total_amount into v_kb, v_ab;
  if coalesce(v_a1, 0) <= 0 or coalesce(v_a2, 0) <= 0 or coalesce(v_a3, 0) <= 0 or coalesce(v_a4, 0) <= 0 or coalesce(v_ab, 0) <= 0 then
    fails := fails || coalesce('[F1 the claims have no amount] ', '[F1 failure (message had a NULL part)]');
  end if;

  -- T1: the preview's travel-only entries
  pv := pg_temp.rpc_as(v_mgr1, format('select public.preview_payroll_run(%L, %L, %L)', v_p0, v_p1, v_p1));
  if pv ? 'error' or jsonb_array_length(pv->'entries') is distinct from 4 then
    fails := fails || coalesce(format('[T1 the preview: %s] ', pv->>'error'), '[T1 failure (message had a NULL part)]');
  else
    e := pg_temp.entry_of(pv, v_e2);
    if (e->>'total_hours')::numeric is distinct from 0
       or (e->>'gross_pay')::numeric is distinct from 0
       or (e->>'tax_amount')::numeric is distinct from 0
       or (e->>'super_amount')::numeric is distinct from 0
       or (e->>'net_pay')::numeric is distinct from round(v_a1 + v_a2, 2)
       or (e->>'km_travel')::numeric is distinct from round(v_a1 + v_a2, 2)
       or (e->'breakdown_json'->'reimbursements'->>'km_travel')::numeric is distinct from round(v_a1 + v_a2, 2)
       or e->'km_claim_ids' is distinct from (select jsonb_agg(x order by x) from unnest(array[v_k1, v_k2]) x)
       or jsonb_array_length(e->'pay_needs_review') is distinct from 0 then
      fails := fails || coalesce(format('[T1 the travel-only worker''s entry: %s] ', e), '[T1 failure (message had a NULL part)]');
    end if;
    if pg_temp.entry_of(pv, v_e1) is distinct from pg_temp.entry_of(base, v_e1) then
      fails := fails || coalesce('[T1b the worker with attendance changed] ', '[T1b failure (message had a NULL part)]');
    end if;
    e := pg_temp.entry_of(pv, v_e4);
    if e is null
       or (e->>'net_pay')::numeric is distinct from round(v_a4, 2)
       or (e->>'gross_pay')::numeric is distinct from 0
       or not exists (select 1 from jsonb_array_elements(e->'breakdown_json'->'leave_not_paid') x where x->>'reason' = 'casual') then
      fails := fails || coalesce(format('[T1c the casual with leave and travel: %s] ', e), '[T1c failure (message had a NULL part)]');
    end if;
    if (pv->'totals'->>'net')::numeric is distinct from (base->'totals'->>'net')::numeric + round(v_a1 + v_a2 + v_a3 + v_a4, 2)
       or (pv->'totals'->>'km_travel')::numeric is distinct from round(v_a1 + v_a2 + v_a3 + v_a4, 2)
       or (pv->'totals'->>'gross')::numeric is distinct from (base->'totals'->>'gross')::numeric then
      fails := fails || coalesce(format('[T1d the totals: %s] ', pv->'totals'), '[T1d failure (message had a NULL part)]');
    end if;
  end if;

  -- T2: the digest covers the travel-only workers
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e2, 3, 0.88, 2.64) returning id into v_k5;
  pv2 := pg_temp.rpc_as(v_mgr1, format('select public.preview_payroll_run(%L, %L, %L)', v_p0, v_p1, v_p1));
  if public._payroll_compute_digest(pv2)->>v_e2::text is not distinct from public._payroll_compute_digest(pv)->>v_e2::text
     or public._payroll_compute_digest(pv2)->>v_e3::text is distinct from public._payroll_compute_digest(pv)->>v_e3::text
     or public._payroll_compute_digest(pv2)->>v_e1::text is distinct from public._payroll_compute_digest(pv)->>v_e1::text then
    fails := fails || coalesce('[T2 a claim recorded after the preview did not change only that worker''s digest] ', '[T2 failure (message had a NULL part)]');
  end if;
  delete from public.km_reimbursements where id = v_k5;
  pv := pg_temp.rpc_as(v_mgr1, format('select public.preview_payroll_run(%L, %L, %L)', v_p0, v_p1, v_p1));

  -- T3: generate pays what the preview showed
  r := pg_temp.rpc_as(v_mgr1, format('select public.generate_payroll_run(%L, %L, %L)', v_p0, v_p1, v_p1));
  v_run := (r->>'run_id')::uuid;
  if r ? 'error' or v_run is null or (r->>'entries')::int is distinct from 4 then
    fails := fails || coalesce(format('[T3 generate: %s] ', r), '[T3 failure (message had a NULL part)]');
  else
    select count(*) into v_n from public.payroll_entries pe
     where pe.payroll_run_id = v_run
       and pe.net_pay is not distinct from round((pg_temp.entry_of(pv, pe.employee_id)->>'net_pay')::numeric, 2)
       and (pe.breakdown_json->'reimbursements'->>'km_travel')::numeric
             is not distinct from (pg_temp.entry_of(pv, pe.employee_id)->'breakdown_json'->'reimbursements'->>'km_travel')::numeric;
    if v_n <> 4 or (select count(*) from public.payroll_entries where payroll_run_id = v_run) <> 4 then
      fails := fails || coalesce(format('[T3b the entries are not the preview''s: %s of 4] ', v_n), '[T3b failure (message had a NULL part)]');
    end if;
    if (select count(*) from public.payroll_entries
         where payroll_run_id = v_run and employee_id = v_e2
           and total_hours is not distinct from 0 and gross_pay is not distinct from 0
           and tax_amount is not distinct from 0 and super_amount is not distinct from 0
           and net_pay is not distinct from round(v_a1 + v_a2, 2)) <> 1 then
      fails := fails || coalesce('[T3c the saved travel-only entry] ', '[T3c failure (message had a NULL part)]');
    end if;
    -- super and PAYG for the travel-only entries: zero amounts (the super row generate writes for every entry)
    if (select count(*) from public.super_records where payroll_run_id = v_run) <> 4
       or exists (select 1 from public.super_records
                   where payroll_run_id = v_run and employee_id in (v_e2, v_e3, v_e4)
                     and (super_amount is distinct from 0 or sg_amount is distinct from 0 or salary_sacrifice_amount is distinct from 0)) then
      fails := fails || coalesce('[T3d super for a travel-only entry is not zero] ', '[T3d failure (message had a NULL part)]');
    end if;
    if (select array_agg(id order by id) from public.km_reimbursements where payroll_run_id = v_run and added_to_payroll)
         is distinct from (select array_agg(x order by x) from unnest(array[v_k1, v_k2, v_k3, v_k4]) x) then
      fails := fails || coalesce('[T3e the claims marked are not the ones the preview named] ', '[T3e failure (message had a NULL part)]');
    end if;
    if (select d.digest from public.payroll_run_digests d where d.payroll_run_id = v_run) is distinct from public._payroll_compute_digest(pv) then
      fails := fails || coalesce('[T3f the digest saved is not the preview''s] ', '[T3f failure (message had a NULL part)]');
    end if;
    if (select total_net from public.payroll_runs where id = v_run) is distinct from (pv->'totals'->>'net')::numeric
       or (select total_gross from public.payroll_runs where id = v_run) is distinct from (pv->'totals'->>'gross')::numeric then
      fails := fails || coalesce('[T3g the run''s totals are not the preview''s] ', '[T3g failure (message had a NULL part)]');
    end if;
    if (select (a.new_data->>'km_travel')::numeric from public.audit_logs a where a.entity_id = v_run and a.action = 'created')
         is distinct from round(v_a1 + v_a2 + v_a3 + v_a4, 2) then
      fails := fails || coalesce('[T3h the audit row''s travel] ', '[T3h failure (message had a NULL part)]');
    end if;
  end if;

  -- T4: approval re-checks the travel it holds (total_amount follows distance_km, so move the km)
  update public.km_reimbursements set distance_km = distance_km + 1 where id = v_k1;
  r := pg_temp.rpc_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run));
  if position('payroll_run_stale' in coalesce(r->>'error', '')) = 0
     or position('TRO TravelOnly' in coalesce(r->>'error', '')) = 0 then
    fails := fails || coalesce(format('[T4 a held claim changed, the approval: %s] ', r), '[T4 failure (message had a NULL part)]');
  end if;
  update public.km_reimbursements set distance_km = distance_km - 1 where id = v_k1;
  -- a claim filed after the run was generated: not in the run, does not hold up the approval
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e3, 4, 0.88, 3.52) returning id into v_k6;
  r := pg_temp.rpc_as(v_mgr2, format('select public.approve_payroll_run(%L, %L)', v_run, (select total_net from public.payroll_runs where id = v_run)));
  if r ? 'error' or (select status from public.payroll_runs where id = v_run) is distinct from 'approved' then
    fails := fails || coalesce(format('[T4b the approval with a later claim recorded: %s] ', r), '[T4b failure (message had a NULL part)]');
  end if;
  if (select coalesce(added_to_payroll, false) or payroll_run_id is not null from public.km_reimbursements where id = v_k6) then
    fails := fails || coalesce('[T4c the later claim was paid by the run] ', '[T4c failure (message had a NULL part)]');
  end if;

  -- T5: a run whose only entries are travel; and an empty period still refuses
  pv2 := pg_temp.rpc_as(v_mgrb, format('select public.preview_payroll_run(%L, %L, %L)', v_p0, v_p1, v_p1));
  if pv2 ? 'error'
     or jsonb_array_length(pv2->'entries') is distinct from 1
     or (pg_temp.entry_of(pv2, v_eb)->>'net_pay')::numeric is distinct from round(v_ab, 2) then
    fails := fails || coalesce(format('[T5 the travel-only run''s preview: %s] ', pv2->>'error'), '[T5 failure (message had a NULL part)]');
  end if;
  r := pg_temp.rpc_as(v_mgrb, format('select public.generate_payroll_run(%L, %L, %L)', v_p0, v_p1, v_p1));
  v_runb := (r->>'run_id')::uuid;
  if r ? 'error' or v_runb is null or (r->>'entries')::int is distinct from 1 then
    fails := fails || coalesce(format('[T5b generate with only travel: %s] ', r), '[T5b failure (message had a NULL part)]');
  else
    r := pg_temp.rpc_as(v_mgrb, format('select public.approve_payroll_run(%L, %L)', v_runb, (select total_net from public.payroll_runs where id = v_runb)));
    if r ? 'error' or (select status from public.payroll_runs where id = v_runb) is distinct from 'approved' then
      fails := fails || coalesce(format('[T5c approve with only travel: %s] ', r), '[T5c failure (message had a NULL part)]');
    end if;
  end if;
  r := pg_temp.rpc_as(v_mgrc, format('select public.preview_payroll_run(%L, %L, %L)', v_p0, v_p1, v_p1));
  v_msg := coalesce(r->>'error', '');
  if position('Nothing payable this period' in v_msg) = 0
     or position('no attendance, no paid leave, and no pending cancellation pay' in v_msg) = 0 then
    fails := fails || coalesce(format('[T5d an empty period must still refuse: %s] ', r), '[T5d failure (message had a NULL part)]');
  end if;

  -- T6: the inactive (left) worker's travel was paid by run A: their entry is in the preview, the run and it approved
  if pg_temp.entry_of(pv, v_e3) is null
     or (select net_pay from public.payroll_entries where payroll_run_id = v_run and employee_id = v_e3)
          is distinct from round(v_a3, 2) then
    fails := fails || coalesce('[T6 the inactive worker''s travel was not paid] ', '[T6 failure (message had a NULL part)]');
  end if;

  -- T7: the compute helper is not callable by a login
  select count(*) into v_n from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = '_payroll_run_compute'
     and not p.prosecdef
     and not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute');
  if v_n <> 1 then
    fails := fails || coalesce(format('[T7 the compute helper: %s] ', v_n), '[T7 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'pay_run_travel_only_regression FAILED: %', coalesce(fails, '(a failure message was NULL)');
  end if;
  raise notice 'pay_run_travel_only_regression: all pins hold';
end $suite$;

-- ---- P: the migration's in-place patches also apply to a function stored with CRLF line endings ------------------
-- Production's copies of many functions carry CRLF; the migration normalises the fetched definition to LF before it
-- counts and applies its anchors. Here the patched _payroll_run_compute is put back as it was before the migration,
-- stored with CRLF, and the migration's patch rows are run on it again (copied from the migration: keep them in
-- step); each must apply and give back exactly the function the migration produced.
do $$
declare
  p record; d text; v_n int; v_def text;
  fails text := '';
begin
  select pg_get_functiondef('public._payroll_run_compute(uuid,date,date,jsonb)'::regprocedure) into v_def;
  create temp table q66_orig (def text) on commit drop;
  insert into q66_orig values (v_def);
  -- unapply each patch, in reverse order, and store the function with CRLF
  for p in select * from (values
    (4,
$a4$    -- a casual with nothing but leave this period: no entry (no $0 payslip); the leave is listed on the run instead.
    -- Q66: but one whose travel the run works out gets an entry, so the travel is paid
    IF w.grp = 1 AND w.emp_type = 'casual' AND NOT w.owed_cancellation AND NOT (v_travel_emp ? w.id::text) THEN
$a4$,
$b4$    -- a casual with nothing but leave this period: no entry (no $0 payslip); the leave is listed on the run instead
    IF w.grp = 1 AND w.emp_type = 'casual' AND NOT w.owed_cancellation THEN
$b4$),
    (3,
$a3$    ), tv AS (
      -- Q66: workers owed travel only (the claims a run pays)
      SELECT t.employee_id
        FROM public._payroll_travel_claims(_tenant, _period_start, _period_end, NULL) t
       GROUP BY 1
    ), who AS (
      SELECT employee_id, 0 AS grp, ord::numeric AS o, NULL::date AS d FROM att
      UNION ALL SELECT employee_id, 1, NULL, first_day FROM lv WHERE employee_id NOT IN (SELECT employee_id FROM att)
      UNION ALL SELECT employee_id, 2, NULL, first_day FROM cx
       WHERE employee_id NOT IN (SELECT employee_id FROM att) AND employee_id NOT IN (SELECT employee_id FROM lv)
      UNION ALL SELECT employee_id, 3, NULL, NULL FROM tv
       WHERE employee_id NOT IN (SELECT employee_id FROM att) AND employee_id NOT IN (SELECT employee_id FROM lv)
         AND employee_id NOT IN (SELECT employee_id FROM cx)
    )
$a3$,
$b3$    ), who AS (
      SELECT employee_id, 0 AS grp, ord::numeric AS o, NULL::date AS d FROM att
      UNION ALL SELECT employee_id, 1, NULL, first_day FROM lv WHERE employee_id NOT IN (SELECT employee_id FROM att)
      UNION ALL SELECT employee_id, 2, NULL, first_day FROM cx
       WHERE employee_id NOT IN (SELECT employee_id FROM att) AND employee_id NOT IN (SELECT employee_id FROM lv)
    )
$b3$),
    (2,
$a2$  -- Q66: the workers whose travel claims this run works out (every claim not yet paid, or held by a draft of this same
  -- period, as _payroll_travel_claims lists them). A worker whose only money this period is such a claim still gets an
  -- entry: left out, they were in no run at all and the travel was never paid.
  SELECT coalesce(jsonb_agg(employee_id), '[]'::jsonb) INTO v_travel_emp
    FROM public._payroll_travel_claims(_tenant, _period_start, _period_end, NULL);

  -- 3.5 and 3.6: the workers, in the order they first appear; then those on leave only, then those owed cancellation pay
  -- only; then those owed travel only; less those paid by their subcontractor. Their classification: a confirmed
  -- mapping, else the employee record.
  FOR w IN
$a2$,
$b2$  -- 3.5 and 3.6: the workers, in the order they first appear; then those on leave only, then those owed cancellation pay
  -- only; less those paid by their subcontractor. Their classification: a confirmed mapping, else the employee record.
  FOR w IN
$b2$),
    (1,
$a1$  v_bj jsonb; v_entry jsonb; v_entries jsonb := '[]'::jsonb;
  v_travel_emp jsonb := '[]'::jsonb;
$a1$,
$b1$  v_bj jsonb; v_entry jsonb; v_entries jsonb := '[]'::jsonb;
$b1$)
  ) as t(n, applied, original) order by n desc loop
    d := replace(pg_get_functiondef('public._payroll_run_compute(uuid,date,date,jsonb)'::regprocedure), E'\r\n', E'\n');
    if position(p.applied in d) = 0 then
      fails := fails || coalesce(format('[P1 patch %s is not in the function to take out] ', p.n), '[P1 failure (message had a NULL part)]');
      continue;
    end if;
    execute replace(replace(d, p.applied, p.original), E'\n', E'\r\n');
    if position(E'\r' in (select pr.prosrc from pg_proc pr
                            where pr.oid = 'public._payroll_run_compute(uuid,date,date,jsonb)'::regprocedure)) = 0 then
      fails := fails || coalesce(format('[P1 patch %s did not leave the function stored with CRLF] ', p.n), '[P1 failure (message had a NULL part)]');
    end if;
  end loop;
  -- the migration's patch rows, on the CRLF copy
  for p in select * from (values
    (1,
$o1$  v_bj jsonb; v_entry jsonb; v_entries jsonb := '[]'::jsonb;
$o1$,
$n1$  v_bj jsonb; v_entry jsonb; v_entries jsonb := '[]'::jsonb;
  v_travel_emp jsonb := '[]'::jsonb;
$n1$),
    (2,
$o2$  -- 3.5 and 3.6: the workers, in the order they first appear; then those on leave only, then those owed cancellation pay
  -- only; less those paid by their subcontractor. Their classification: a confirmed mapping, else the employee record.
  FOR w IN
$o2$,
$n2$  -- Q66: the workers whose travel claims this run works out (every claim not yet paid, or held by a draft of this same
  -- period, as _payroll_travel_claims lists them). A worker whose only money this period is such a claim still gets an
  -- entry: left out, they were in no run at all and the travel was never paid.
  SELECT coalesce(jsonb_agg(employee_id), '[]'::jsonb) INTO v_travel_emp
    FROM public._payroll_travel_claims(_tenant, _period_start, _period_end, NULL);

  -- 3.5 and 3.6: the workers, in the order they first appear; then those on leave only, then those owed cancellation pay
  -- only; then those owed travel only; less those paid by their subcontractor. Their classification: a confirmed
  -- mapping, else the employee record.
  FOR w IN
$n2$),
    (3,
$o3$    ), who AS (
      SELECT employee_id, 0 AS grp, ord::numeric AS o, NULL::date AS d FROM att
      UNION ALL SELECT employee_id, 1, NULL, first_day FROM lv WHERE employee_id NOT IN (SELECT employee_id FROM att)
      UNION ALL SELECT employee_id, 2, NULL, first_day FROM cx
       WHERE employee_id NOT IN (SELECT employee_id FROM att) AND employee_id NOT IN (SELECT employee_id FROM lv)
    )
$o3$,
$n3$    ), tv AS (
      -- Q66: workers owed travel only (the claims a run pays)
      SELECT t.employee_id
        FROM public._payroll_travel_claims(_tenant, _period_start, _period_end, NULL) t
       GROUP BY 1
    ), who AS (
      SELECT employee_id, 0 AS grp, ord::numeric AS o, NULL::date AS d FROM att
      UNION ALL SELECT employee_id, 1, NULL, first_day FROM lv WHERE employee_id NOT IN (SELECT employee_id FROM att)
      UNION ALL SELECT employee_id, 2, NULL, first_day FROM cx
       WHERE employee_id NOT IN (SELECT employee_id FROM att) AND employee_id NOT IN (SELECT employee_id FROM lv)
      UNION ALL SELECT employee_id, 3, NULL, NULL FROM tv
       WHERE employee_id NOT IN (SELECT employee_id FROM att) AND employee_id NOT IN (SELECT employee_id FROM lv)
         AND employee_id NOT IN (SELECT employee_id FROM cx)
    )
$n3$),
    (4,
$o4$    -- a casual with nothing but leave this period: no entry (no $0 payslip); the leave is listed on the run instead
    IF w.grp = 1 AND w.emp_type = 'casual' AND NOT w.owed_cancellation THEN
$o4$,
$n4$    -- a casual with nothing but leave this period: no entry (no $0 payslip); the leave is listed on the run instead.
    -- Q66: but one whose travel the run works out gets an entry, so the travel is paid
    IF w.grp = 1 AND w.emp_type = 'casual' AND NOT w.owed_cancellation AND NOT (v_travel_emp ? w.id::text) THEN
$n4$)
  ) as t(n, old, new) order by n loop
    d := replace(pg_get_functiondef('public._payroll_run_compute(uuid,date,date,jsonb)'::regprocedure), E'\r\n', E'\n');
    if position(p.new in d) > 0 then continue; end if;
    v_n := (length(d) - length(replace(d, p.old, ''))) / length(p.old);
    if v_n <> 1 then
      fails := fails || coalesce(format('[P2 patch %s matched %s time(s) on the CRLF copy, wanted 1] ', p.n, v_n), '[P2 failure (message had a NULL part)]');
      continue;
    end if;
    execute replace(d, p.old, p.new);
  end loop;
  -- the function is the migration's result again
  if pg_get_functiondef('public._payroll_run_compute(uuid,date,date,jsonb)'::regprocedure) is distinct from v_def then
    fails := fails || coalesce('[P3 the CRLF copy, patched again, differs from the migration''s result] ', '[P3 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'pay_run_travel_only_regression (P) FAILED: %', coalesce(fails, '(a failure message was NULL)');
  end if;
  raise notice 'pay_run_travel_only_regression (P): the patches apply to a CRLF copy';
end $$;

rollback;
