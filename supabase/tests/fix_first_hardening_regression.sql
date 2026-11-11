-- Fix-first hardening (20260927100000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_c uuid; v_c2 uuid; v_emp uuid; v_mgr uuid; v_sh uuid; v_att uuid; v_local timestamp;
  v_n int; v_s text; v_h numeric; v_req uuid; v_other_client uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('FF Co', 'ff-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('FF Other', 'ffo-' || substr(md5(random()::text),1,8), 'business') returning id into v_t2;
  v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr, 'ff-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'FF Manager') on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'FF Client', 'ndis', 'active') returning id into v_c;
  insert into public.clients (tenant_id, name, segment, status) values (v_t2, 'FF Foreign', 'ndis', 'active') returning id into v_other_client;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'FF Worker', true) returning id into v_emp;
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, v_emp, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true);

  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type)
  values (v_t2, v_other_client, v_mgr, 'client', 'service') returning id into v_req;
  -- a 2-hour shift starting 30 minutes ago, tenant local time
  v_local := (now() at time zone public.tenant_tz(v_t)) - interval '30 minutes';
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_emp, v_local::date, v_local::time, (v_local + interval '2 hours')::time, 'scheduled') returning id into v_sh;

  -- H1a: check-in far from the shift is refused
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (v_t, v_c, v_emp, v_sh, now() + interval '3 days');
    fails := fails || coalesce('[H1a check-in days ahead accepted] ', '[fix_first_hardening_regression.sql:35 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'outside_shift_window' then fails := fails || coalesce('[H1a unexpected: ' || sqlerrm || '] ', '[fix_first_hardening_regression.sql:36 failure (message had a NULL part)]'); end if; end;

  -- H1b: an in-window check-in works; 5 hours recorded against a 2-hour roster is held at 2 and alerted
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (v_t, v_c, v_emp, v_sh, now()) returning id into v_att;
  update public.client_attendance set check_out = now(), worked_hours = 5 where id = v_att;
  select worked_hours, recorded_hours::text into v_h, v_s from public.client_attendance where id = v_att;
  if v_h is distinct from 2 or v_s is distinct from '5.00' then fails := fails || coalesce('[H1b cap ' || v_h || '/' || coalesce(v_s,'null') || '] ', '[fix_first_hardening_regression.sql:42 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.shift_alerts where shift_id = v_sh and alert_type = 'hours_over_roster' and status <> 'resolved';
  if v_n <> 1 then fails := fails || coalesce('[H1c no overrun alert] ', '[fix_first_hardening_regression.sql:44 failure (message had a NULL part)]'); end if;
  -- small overruns (<= 30 min) pass untouched
  update public.client_attendance set worked_hours = 2.4, recorded_hours = null where id = v_att;
  select worked_hours into v_h from public.client_attendance where id = v_att;
  if v_h is distinct from 2.4 then fails := fails || coalesce('[H1d small overrun changed to ' || v_h || '] ', '[fix_first_hardening_regression.sql:48 failure (message had a NULL part)]'); end if;
  update public.client_attendance set worked_hours = 5 where id = v_att;

  -- H1e: a manager approves the extra time
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.approve_hours_overrun(v_sh, null, 'Client needed extra help');
  perform set_config('role', 'postgres', true); reset role;
  select worked_hours into v_h from public.client_attendance where id = v_att;
  if v_h is distinct from 5 then fails := fails || coalesce('[H1e approval did not restore hours: ' || v_h || '] ', '[fix_first_hardening_regression.sql:57 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.shift_alerts where shift_id = v_sh and alert_type = 'hours_over_roster' and status <> 'resolved';
  if v_n <> 0 then fails := fails || coalesce('[H1f alert not resolved] ', '[fix_first_hardening_regression.sql:59 failure (message had a NULL part)]'); end if;

  -- H2: provider managers can no longer write plan-manager decisions
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, decision) values (v_t, gen_random_uuid(), v_c, 'approved');
    fails := fails || coalesce('[H2 provider manager wrote a PM decision] ', '[fix_first_hardening_regression.sql:66 failure (message had a NULL part)]');
  exception when others then null; end;

  -- M2: a listing can't point at another tenant's portal request
  begin
    perform public.raise_job_listing(v_c, 'Garden help', null, null, null, null, null, null, null, v_req);
    fails := fails || coalesce('[M2 foreign source request accepted] ', '[fix_first_hardening_regression.sql:72 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_source_request' then fails := fails || coalesce('[M2 unexpected: ' || sqlerrm || '] ', '[fix_first_hardening_regression.sql:73 failure (message had a NULL part)]'); end if; end;

  -- L: coordinator assignment to a client of another tenant is refused
  begin
    insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v_t, v_mgr, v_other_client, true);
    fails := fails || coalesce('[L coordinator on foreign client] ', '[fix_first_hardening_regression.sql:78 failure (message had a NULL part)]');
  exception when others then null; end;

  perform set_config('role', 'postgres', true); reset role;

  -- C1: a shift that started (tenant time) can be completed before its rostered end; one that
  -- starts tomorrow can't.
  begin
    update public.client_shifts set status = 'completed', completed_at = now() where id = v_sh;
  exception when others then fails := fails || coalesce('[C1a early finish refused: ' || sqlerrm || '] ', '[fix_first_hardening_regression.sql:87 failure (message had a NULL part)]'); end;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_c, v_emp, (now() at time zone public.tenant_tz(v_t))::date + 1, '09:00', '10:00', 'completed');
    fails := fails || coalesce('[C1b future shift completed] ', '[fix_first_hardening_regression.sql:91 failure (message had a NULL part)]');
  exception when others then null; end;

  if fails is distinct from '' then
    raise exception 'FIX-FIRST HARDENING REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'fix-first hardening regression: all checks passed';
end $$;

rollback;
