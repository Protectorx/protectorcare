-- Kilometre reimbursements on the server (20261224095300_km_reimbursement_server_side, board task SEC2 fix F2). Runs
-- in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   K1  the amount is the server's: rate = ato_km_rate(the shift's date), total = km x rate, whatever was sent
--   K2  a worker may claim only for a shift rostered to them, at the mileage recorded on it (at most 1000 km), not
--       marked paid or billed and not in a pay run, once per shift with the key km_<shift id>; each refusal is the
--       expected one. A mileage with more decimals than the claim column is matched at two places
--   K3  a worker cannot change or remove a row
--   K4  staff writes are priced the same way (by the shift's date, in another ATO rate year too); a change of km
--       re-prices the row; kilometres cannot be negative
--   K5  what a row in an approved pay run pays is final for everyone; a draft run's rows can be released (discarding a
--       run); its billing and shift links can still change
--   K6  a call with no signed-in user (the mobile app's owner-run RPCs) is still priced here
--   K7  hygiene: the trigger is in place; its function is not callable by clients

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_w1 uuid; v_w2 uuid; v_e1 uuid; v_e2 uuid; v_p uuid;
  s1 uuid; s2 uuid; s_nomiles uuid; s_big uuid; s_dec uuid; s_old uuid; s_staff uuid; k1 uuid; k2 uuid; k3 uuid; k4 uuid; v_run uuid; v_run0 uuid;
  v_today date := (now() at time zone 'UTC')::date;
  v_rate numeric;
  r record; v_err text; v_n int;
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('KMR', 'kmr-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  -- SEC6 (20261224154900_module_entitlement_on_data): a module's data needs the module switched on and in the
  -- plan; these fixtures use paid modules (payroll), so the organisation is on Enterprise with every module on.
  update public.tenants set plan = 'enterprise' where id in (v_t);
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select x.tid, y.mid, true from unnest(array[v_t]) as x(tid), unnest(public.plan_default_modules('enterprise')) as y(mid)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  v_mgr := gen_random_uuid(); v_w1 := gen_random_uuid(); v_w2 := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'kmr-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_w1, v_w2]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'KMR Manager'), (v_w1, v_t, 'KMR Worker One'), (v_w2, v_t, 'KMR Worker Two')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_w1, 'employee'), (v_w2, 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_w1, 'KMR Worker One', true) returning id into v_e1;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_w2, 'KMR Worker Two', true) returning id into v_e2;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'KMR Pat', 'ndis') returning id into v_p;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, mileage_km)
  values (v_t, v_p, v_e1, v_today - 2, '09:00', '11:00', 'completed', 'ndis', 23.5) returning id into s1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, mileage_km)
  values (v_t, v_p, v_e2, v_today - 2, '13:00', '15:00', 'completed', 'ndis', 40) returning id into s2;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment)
  values (v_t, v_p, v_e1, v_today - 1, '09:00', '10:00', 'completed', 'ndis') returning id into s_nomiles;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, mileage_km)
  values (v_t, v_p, v_e1, v_today - 3, '09:00', '10:00', 'completed', 'ndis', 1500) returning id into s_big;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, mileage_km)
  values (v_t, v_p, v_e1, v_today - 4, '09:00', '10:00', 'completed', 'ndis', 12.345) returning id into s_dec;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, mileage_km)
  values (v_t, v_p, v_e2, date '2023-10-02', '09:00', '10:00', 'completed', 'ndis', 30) returning id into s_old;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, mileage_km)
  values (v_t, v_p, v_e1, v_today - 5, '09:00', '10:00', 'completed', 'ndis', 7) returning id into s_staff;
  insert into public.km_reimbursements (tenant_id, employee_id, shift_id, client_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e1, s_staff, v_p, 7, 0, 0);   -- recorded by the office, with no key
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status)
  values (v_t, 'KMR-0', v_today - 14, v_today, 'draft') returning id into v_run0;
  v_rate := public.ato_km_rate(v_today - 2);
  if public.ato_km_rate(date '2023-10-02') = v_rate then
    fails := fails || coalesce('[K0 fixture: the 2023-24 ATO rate must differ from today''s for K4b to test anything] ', '[K0 failure (message had a NULL part)]');
  end if;

  -- ---- K1 / K2 a worker claims for their own shift ---------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  insert into public.km_reimbursements (tenant_id, employee_id, shift_id, client_id, distance_km, rate_per_km, total_amount,
                                        idempotency_key)
  values (v_t, v_e1, s1, v_p, 23.5, 9.99, 9999, 'km_' || s1::text) returning id into k1;
  for r in
    select * from (values
      ('another worker''s shift', s2, v_e1, 40::numeric, false, null::uuid, false, 'km_' || s2::text, 'shift rostered to you'),
      ('claimed as the other worker', s2, v_e2, 40::numeric, false, null::uuid, false, 'km_' || s2::text, 'row-level security'),
      ('more km than the shift recorded', s_dec, v_e1, 99::numeric, false, null::uuid, false, 'km_' || s_dec::text, 'must be the mileage recorded'),
      ('a shift a manager already claimed for', s_staff, v_e1, 7::numeric, false, null::uuid, false, 'km_' || s_staff::text, 'already been claimed'),
      ('a shift with no mileage', s_nomiles, v_e1, 5::numeric, false, null::uuid, false, 'km_' || s_nomiles::text, 'must be the mileage recorded'),
      ('zero km on a shift with no mileage', s_nomiles, v_e1, 0::numeric, false, null::uuid, false, 'km_' || s_nomiles::text, 'must be the mileage recorded'),
      ('more than 1000 km', s_big, v_e1, 1500::numeric, false, null::uuid, false, 'km_' || s_big::text, 'at most 1000'),
      ('no shift', null::uuid, v_e1, 5::numeric, false, null::uuid, false, 'km_x', 'shift rostered to you'),
      -- (SEC7 part d's km_reimbursements_pay_run_lock refuses these two first: it fires before this guard)
      ('a row already marked paid', s_dec, v_e1, 12.35::numeric, true, null::uuid, false, 'km_' || s_dec::text, 'pay_run_inputs_locked'),
      ('a row in a pay run', s_dec, v_e1, 12.35::numeric, false, v_run0, false, 'km_' || s_dec::text, 'pay_run_inputs_locked'),
      ('a row already billed', s_dec, v_e1, 12.35::numeric, false, null::uuid, true, 'km_' || s_dec::text, 'already paid or billed'),
      ('a claim without the shift''s key', s_dec, v_e1, 12.35::numeric, false, null::uuid, false, null::text, 'must carry the key'),
      ('a second claim for the shift', s1, v_e1, 23.5::numeric, false, null::uuid, false, 'km_' || s1::text, 'duplicate key'),
      ('a second claim under another key', s1, v_e1, 23.5::numeric, false, null::uuid, false, 'km_' || s1::text || '_2', 'must carry the key')
    ) as t(what, shift, emp, km, paid, run, billed, ikey, expect)
  loop
    v_err := null;
    begin
      insert into public.km_reimbursements (tenant_id, employee_id, shift_id, client_id, distance_km, rate_per_km, total_amount,
                                            added_to_payroll, payroll_run_id, added_to_client_billing, idempotency_key)
      values (v_t, r.emp, r.shift, v_p, r.km, 0.88, 1, r.paid, r.run, r.billed, r.ikey);
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or v_err not like '%' || r.expect || '%' then
      fails := fails || coalesce('[K2 a worker claimed ' || r.what || ': ' || coalesce(v_err, 'accepted') || '] ', '[K2 failure (message had a NULL part)]');
    end if;
  end loop;
  -- a mileage of 12.345 km is claimed as 12.35 (the claim column has two places)
  v_err := null;
  begin
    insert into public.km_reimbursements (tenant_id, employee_id, shift_id, client_id, distance_km, rate_per_km, total_amount, idempotency_key)
    values (v_t, v_e1, s_dec, v_p, 12.345, 9.99, 9999, 'km_' || s_dec::text) returning id into k4;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is not null then fails := fails || coalesce('[K2b a 12.345 km shift could not be claimed: ' || v_err || '] ', '[K2b failure (message had a NULL part)]'); end if;

  -- ---- K3 a worker cannot change or remove a row -----------------------------------------------------------
  for r in
    select * from (values
      ('the total', 'update public.km_reimbursements set total_amount = 1000 where id = $1'),
      ('the km', 'update public.km_reimbursements set distance_km = 23.5 where id = $1'),
      ('added_to_payroll', 'update public.km_reimbursements set added_to_payroll = false where id = $1'),
      ('the row (delete)', 'delete from public.km_reimbursements where id = $1')
    ) as t(what, stmt)
  loop
    v_err := null;
    begin
      execute r.stmt using k1;
      get diagnostics v_n = row_count;
      if v_n = 0 then v_err := 'blocked by row level security'; end if;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null then fails := fails || coalesce('[K3 a worker changed ' || r.what || '] ', '[K3 failure (message had a NULL part)]'); end if;
  end loop;
  perform set_config('role', 'postgres', true); reset role;
  select * into r from public.km_reimbursements where id = k1;
  if (r.rate_per_km, r.total_amount, r.added_to_payroll, r.added_to_client_billing, r.payroll_run_id)
     is distinct from (v_rate, round(23.5 * v_rate, 2), false, false, null::uuid) then
    fails := fails || coalesce(format('[K1 worker row: rate %s total %s paid %s billed %s run %s] ', r.rate_per_km, r.total_amount, r.added_to_payroll, r.added_to_client_billing, r.payroll_run_id), '[K1 failure (message had a NULL part)]');
  end if;

  -- ---- K4 staff writes are priced the same way ---------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  insert into public.km_reimbursements (tenant_id, employee_id, shift_id, client_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e2, s2, v_p, 40, 1.50, 60) returning id into k2;
  update public.km_reimbursements set distance_km = 10 where id = k2;
  perform set_config('role', 'postgres', true); reset role;
  if (select (rate_per_km, total_amount) from public.km_reimbursements where id = k2) is distinct from (v_rate, round(10 * v_rate, 2)) then
    fails := fails || coalesce('[K4 a staff row was not priced by the server] ', '[K4 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  insert into public.km_reimbursements (tenant_id, employee_id, shift_id, client_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e2, s_old, v_p, 30, v_rate, round(30 * v_rate, 2)) returning id into k3;
  v_err := null;
  begin
    insert into public.km_reimbursements (tenant_id, employee_id, shift_id, client_id, distance_km, rate_per_km, total_amount)
    values (v_t, v_e2, s2, v_p, -5, 0.88, -4.40);
  exception when others then v_err := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if (select (rate_per_km, total_amount) from public.km_reimbursements where id = k3)
     is distinct from (public.ato_km_rate(date '2023-10-02'), round(30 * public.ato_km_rate(date '2023-10-02'), 2)) then
    fails := fails || coalesce('[K4b a row was not priced at its shift''s date] ', '[K4b failure (message had a NULL part)]');
  end if;
  if v_err is null or v_err not like 'Kilometres must be zero or more%' then
    fails := fails || coalesce('[K4c negative km: ' || coalesce(v_err, 'accepted') || '] ', '[K4c failure (message had a NULL part)]');
  end if;
  delete from public.km_reimbursements where id = k3;

  -- ---- K5 pay runs -------------------------------------------------------------------------------------------
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status)
  values (v_t, 'KMR-1', v_today - 14, v_today, 'draft') returning id into v_run;
  update public.km_reimbursements set added_to_payroll = true, payroll_run_id = v_run where id in (k1, k2);
  -- a draft run's rows can be released (discard_payroll_run does this)
  update public.km_reimbursements set added_to_payroll = false, payroll_run_id = null where id = k2;
  if (select added_to_payroll from public.km_reimbursements where id = k2) then
    fails := fails || coalesce('[K5a a draft run''s row could not be released] ', '[K5a failure (message had a NULL part)]');
  end if;
  update public.payroll_runs set status = 'approved', approved_at = now(), approved_by = v_mgr where id = v_run;
  for r in
    select * from (values
      ('released after approval', 'update public.km_reimbursements set added_to_payroll = false, payroll_run_id = null where id = $1'),
      ('re-priced after approval', 'update public.km_reimbursements set distance_km = 1 where id = $1'),
      ('deleted after approval', 'delete from public.km_reimbursements where id = $1'),
      ('moved to another pay run', 'update public.km_reimbursements set payroll_run_id = $2 where id = $1'),
      ('given to another employee', 'update public.km_reimbursements set employee_id = $3 where id = $1')
    ) as t(what, stmt)
  loop
    v_err := null;
    begin execute r.stmt using k1, v_run0, v_e2; exception when others then v_err := sqlerrm; end;
    if v_err is null or v_err not like 'This travel reimbursement was paid in pay run%' then
      fails := fails || coalesce('[K5b ' || r.what || ': ' || coalesce(v_err, 'allowed') || '] ', '[K5b failure (message had a NULL part)]');
    end if;
  end loop;
  -- billing an approved run's row to the client, and a deleted shift clearing the link, still go through
  v_err := null;
  begin
    update public.km_reimbursements set added_to_client_billing = true where id = k1;
    update public.km_reimbursements set shift_id = null where id = k1;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is not null or (select (added_to_client_billing, shift_id) from public.km_reimbursements where id = k1) is distinct from (true, null::uuid) then
    fails := fails || coalesce('[K5c billing or unlinking an approved run''s row was refused: ' || coalesce(v_err, 'not applied') || '] ', '[K5c failure (message had a NULL part)]');
  end if;

  -- ---- K6 no signed-in user (owner-run RPCs) -----------------------------------------------------------------
  perform set_config('request.jwt.claims', '', true);
  insert into public.km_reimbursements (tenant_id, employee_id, shift_id, client_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e1, s_nomiles, v_p, 12, 0.10, 1.20) returning id into k3;
  if (select (rate_per_km, total_amount) from public.km_reimbursements where id = k3)
     is distinct from (public.ato_km_rate(v_today - 1), round(12 * public.ato_km_rate(v_today - 1), 2)) then
    fails := fails || coalesce('[K6 an owner-context row was not priced by the server] ', '[K6 failure (message had a NULL part)]');
  end if;

  -- ---- K7 hygiene --------------------------------------------------------------------------------------------
  -- the pricing runs BEFORE the write (tgtype bit 2), the guard AFTER it, so row level security refuses first
  if not exists (select 1 from pg_trigger t where t.tgrelid = 'public.km_reimbursements'::regclass
                  and t.tgname = 'trg_km_reimbursements_price' and not t.tgisinternal and t.tgenabled <> 'D'
                  and (t.tgtype & 2) <> 0)
     or not exists (select 1 from pg_trigger t where t.tgrelid = 'public.km_reimbursements'::regclass
                  and t.tgname = 'trg_km_reimbursements_guard' and not t.tgisinternal and t.tgenabled <> 'D'
                  and (t.tgtype & 2) = 0 and (t.tgtype & 8) <> 0) then
    fails := fails || coalesce('[K7a a trigger is missing, disabled or at the wrong time] ', '[K7a failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public.tg_km_reimbursements_price()', 'execute')
     or has_function_privilege('anon', 'public.tg_km_reimbursements_price()', 'execute')
     or has_function_privilege('authenticated', 'public.tg_km_reimbursements_guard()', 'execute')
     or has_function_privilege('anon', 'public.tg_km_reimbursements_guard()', 'execute') then
    fails := fails || coalesce('[K7b a trigger function is callable by clients] ', '[K7b failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'km_reimbursement_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'km_reimbursement_regression PASS';
end $$;

rollback;
