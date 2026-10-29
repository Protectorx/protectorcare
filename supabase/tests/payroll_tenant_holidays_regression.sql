-- Server-side shift pay uses the shift's OWN tenant's effective holiday calendar
-- (20260929090000_payroll_tenant_holidays: _compute_shift_pay -> tenant_holiday_dates(s.tenant_id, ...)).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   T0  _compute_shift_pay calls tenant_holiday_dates(s.tenant_id, ...) and the tenant-blind
--       _schads_holidays lookup no longer exists
--   T1  an organisation-added holiday (tenant A) prices A's shift at public-holiday rates and leaves an
--       identical shift of tenant B (same state) at weekday rates
--   T2  a shared state holiday that tenant A marked "not observed" prices A's shift at weekday rates and
--       B's shift at public-holiday rates

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid; v_ea uuid; v_eb uuid; v_ca uuid; v_cb uuid; v_ua uuid; v_ub uuid;
  v_d date; v_d2 date; v_sa1 uuid; v_sb1 uuid; v_sa2 uuid; v_sb2 uuid;
  v_def text; r record;
  fails text := '';
begin
  -- ---- T0: static -------------------------------------------------------------------------------
  v_def := pg_get_functiondef('public._compute_shift_pay(uuid, uuid)'::regprocedure);
  if position('tenant_holiday_dates(s.tenant_id' in v_def) = 0 then
    fails := fails || coalesce('[T0a _compute_shift_pay does not use tenant_holiday_dates(s.tenant_id, ...)] ', '[payroll_tenant_holidays_regression.sql:26 failure (message had a NULL part)]');
  end if;
  if position('_schads_holidays' in v_def) > 0 or to_regprocedure('public._schads_holidays(text, date, date)') is not null then
    fails := fails || coalesce('[T0b tenant-blind _schads_holidays still used or present] ', '[payroll_tenant_holidays_regression.sql:29 failure (message had a NULL part)]');
  end if;

  -- ---- fixtures: two NSW tenants with identical award data and workers --------------------------
  insert into public.tenants (name, slug, timezone) values ('PTH A', 'pth-a-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_a;
  insert into public.tenants (name, slug, timezone) values ('PTH B', 'pth-b-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_b;
  v_ua := gen_random_uuid(); v_ub := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pth-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_ua, v_ub]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_ua, v_a, 'PTH Worker A'), (v_ub, v_b, 'PTH Worker B')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_ua, 'employee'), (v_ub, 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type)
  values (v_a, v_ua, 'PTH Worker A', true, 2, 1, 'part_time') returning id into v_ea;
  insert into public.employees (tenant_id, user_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type)
  values (v_b, v_ub, 'PTH Worker B', true, 2, 1, 'part_time') returning id into v_eb;
  insert into public.clients (tenant_id, name, segment) values (v_a, 'PTH Participant A', 'ndis') returning id into v_ca;
  insert into public.clients (tenant_id, name, segment) values (v_b, 'PTH Participant B', 'ndis') returning id into v_cb;

  delete from public.schads_pay_rates where tenant_id in (v_a, v_b);
  insert into public.schads_pay_rates (tenant_id, classification_level, pay_point, description, base_hourly_rate,
    saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
    overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
    is_active, effective_from, stream, employment_type, source)
  select t, 2, 1, 'PTH L2.1', 40, 1.5, 2, 2.5, 0.125, 0.15, 1.5, 2, 60, 20, true, current_date - 365, 'sacs', 'full_time_part_time', 'award_default'
    from unnest(array[v_a, v_b]) t;

  -- Two past Wednesdays. v_d: no shared holiday; tenant A adds its own. v_d2: a shared NSW holiday
  -- that tenant A marks as not observed.
  v_d := date_trunc('week', current_date)::date - 5;
  v_d2 := v_d - 7;
  delete from public.public_holidays where holiday_date in (v_d, v_d2);
  insert into public.public_holidays (jurisdiction, holiday_date, name) values ('NSW', v_d2, 'PTH shared NSW day');
  insert into public.tenant_public_holidays (tenant_id, jurisdiction, holiday_date, action, name)
  values (v_a, 'NSW', v_d, 'add', 'PTH organisation day'),
         (v_a, 'NSW', v_d2, 'remove', 'PTH not observed');

  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_a, v_ca, v_ea, v_d, '09:00', '12:00', 'scheduled') returning id into v_sa1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_b, v_cb, v_eb, v_d, '09:00', '12:00', 'scheduled') returning id into v_sb1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_a, v_ca, v_ea, v_d2, '09:00', '12:00', 'scheduled') returning id into v_sa2;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_b, v_cb, v_eb, v_d2, '09:00', '12:00', 'scheduled') returning id into v_sb2;

  update public.client_shifts set status = 'completed', completed_at = now() where id in (v_sa1, v_sb1, v_sa2, v_sb2);

  -- ---- T1 / T2 --------------------------------------------------------------------------------
  for r in
    select x.label, x.shift_id, x.expect, sp.pay_status, sp.pay_amount, sp.calc_detail->>'day_type' as day_type
      from (values ('T1 A org-added day', v_sa1, 'public_holiday'),
                   ('T1 B same day',      v_sb1, 'weekday'),
                   ('T2 A not observed',  v_sa2, 'weekday'),
                   ('T2 B shared holiday', v_sb2, 'public_holiday')) x(label, shift_id, expect)
      left join public.shift_pay sp on sp.shift_id = x.shift_id
  loop
    if r.pay_status is distinct from 'calculated' then
      fails := fails || coalesce(format('[%s: shift_pay not calculated (%s)] ', r.label, coalesce(r.pay_status, 'no row')), '[payroll_tenant_holidays_regression.sql:89 failure (message had a NULL part)]');
    elsif r.day_type is distinct from r.expect then
      fails := fails || coalesce(format('[%s: day_type %s, expected %s] ', r.label, coalesce(r.day_type, 'null'), r.expect), '[payroll_tenant_holidays_regression.sql:91 failure (message had a NULL part)]');
    end if;
  end loop;

  -- Weekday 3h x $40 = $120; the public-holiday shift must cost more than its weekday twin.
  if (select pay_amount from public.shift_pay where shift_id = v_sb1) is distinct from 120.00
     or (select pay_amount from public.shift_pay where shift_id = v_sa2) is distinct from 120.00 then
    fails := fails || coalesce('[T3 weekday-priced shifts are not 3h x $40 = $120] ', '[payroll_tenant_holidays_regression.sql:98 failure (message had a NULL part)]');
  end if;
  if coalesce((select pay_amount from public.shift_pay where shift_id = v_sa1), 0) <= 120
     or coalesce((select pay_amount from public.shift_pay where shift_id = v_sb2), 0) <= 120 then
    fails := fails || coalesce('[T3 public-holiday shifts not priced above the weekday rate] ', '[payroll_tenant_holidays_regression.sql:102 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'payroll_tenant_holidays_regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'payroll_tenant_holidays_regression: all checks passed';
end $$;

rollback;
