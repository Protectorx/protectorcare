-- Data Migration → Shifts (20261002060300). CI, rolled back.
--   A  only the tenant's admins / managers import; an employee and an auditor cannot.
--   R  client and worker resolve inside the caller's tenant only (name, NDIS number, external ID,
--      email); ambiguous and unknown names, inactive workers are errors.
--   V  bad dates / times, equal start and end, past scheduled shifts, completed status are errors.
--   O  overlaps: inside the file (client and worker), the worker's existing shifts, and the client's
--      existing shifts (the table's own rule, via the trial insert).
--   D  a dry run writes nothing; a commit with any error writes nothing; a clean commit inserts all
--      rows (overnight shift included) in one go and writes one audit-log entry.
--   H  hygiene: SECURITY DEFINER with search_path, VOLATILE, not executable by anon.
\set ON_ERROR_STOP on
begin;

do $$
declare
  fails text := '';
  v_a uuid; v_b uuid;
  v_admin uuid := gen_random_uuid(); v_mgr uuid := gen_random_uuid(); v_emp_user uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid();
  v_jane uuid; v_tom uuid; v_alex uuid; v_sam uuid; v_old uuid; v_b_worker uuid;
  d1 date := current_date + 10; d2 date := current_date + 11;
  v_j jsonb; v_n int; v_s text; v_rows jsonb;
  function_errors text;
begin
  insert into public.tenants (name, slug, plan) values ('SHI A', 'shi-a-' || substr(md5(random()::text),1,8), 'business') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('SHI B', 'shi-b-' || substr(md5(random()::text),1,8), 'business') returning id into v_b;
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'shi-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_mgr, v_emp_user, v_aud]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_admin, v_a, 'SHI Admin'), (v_mgr, v_a, 'SHI Manager'), (v_emp_user, v_a, 'SHI Worker'), (v_aud, v_a, 'SHI Auditor')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_admin, 'company_admin'), (v_mgr, 'manager'), (v_emp_user, 'employee'), (v_aud, 'auditor')
  on conflict do nothing;

  insert into public.clients (tenant_id, name, ndis_number, external_id, status) values (v_a, 'Jane Import', '431234567', 'J-1', 'active') returning id into v_jane;
  insert into public.clients (tenant_id, name, status) values (v_a, 'Tom Import', 'active') returning id into v_tom;
  insert into public.clients (tenant_id, name, status) values (v_a, 'Twin Import', 'active'), (v_a, 'Twin Import', 'active');
  insert into public.clients (tenant_id, name, status) values (v_b, 'Other Tenant Client', 'active');
  insert into public.employees (tenant_id, full_name, email, is_active, compliance_grace_until) values (v_a, 'Alex Import', 'alex@shi.test', true, now() + interval '30 days') returning id into v_alex;
  insert into public.employees (tenant_id, full_name, email, external_id, is_active, compliance_grace_until) values (v_a, 'Sam Import', 'sam@shi.test', 'EMP-9', true, now() + interval '30 days') returning id into v_sam;
  insert into public.employees (tenant_id, full_name, email, is_active) values (v_a, 'Old Import', 'old@shi.test', false) returning id into v_old;
  insert into public.employees (tenant_id, full_name, email, is_active) values (v_b, 'B Worker', 'bworker@shi.test', true) returning id into v_b_worker;
  -- An existing shift: Tom with Sam on d1 13:00–15:00.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_a, v_tom, v_sam, d1, '13:00', '15:00', 'scheduled');

  v_rows := jsonb_build_array(
    jsonb_build_object('row', 2, 'client', 'Jane Import', 'worker', 'alex@shi.test', 'shift_date', d1::text, 'start_time', '09:00', 'end_time', '12:00'),
    jsonb_build_object('row', 3, 'client', '431 234 567', 'worker', 'Alex Import', 'shift_date', d2::text, 'start_time', '22:00', 'end_time', '06:00', 'notes', 'overnight'),
    jsonb_build_object('row', 4, 'client', 'J-1', 'worker', 'EMP-9', 'shift_date', d2::text, 'start_time', '07:00', 'end_time', '08:00', 'status', 'cancelled'));

  perform set_config('role', 'authenticated', true);
  -- A
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_user, 'role', 'authenticated')::text, true);
  begin perform public.migration_import_shifts(v_rows, false); fails := fails || '[A1 an employee ran the import] ';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin perform public.migration_import_shifts(v_rows, true); fails := fails || '[A2 an auditor ran the import] ';
  exception when insufficient_privilege then null; end;

  -- D: clean dry run then commit
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.migration_import_shifts(v_rows, false);
  if (v_j->>'valid')::int <> 3 or (v_j->>'committed')::boolean then fails := fails || '[D1 clean dry run: ' || (v_j->'rows')::text || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.client_shifts where tenant_id = v_a;
  if v_n <> 1 then fails := fails || '[D2 a dry run wrote shifts] '; end if;

  -- R / V / O: a file with problems
  perform set_config('role', 'authenticated', true);
  v_j := public.migration_import_shifts(jsonb_build_array(
    jsonb_build_object('row', 2, 'client', 'Twin Import', 'worker', 'alex@shi.test', 'shift_date', d1::text, 'start_time', '09:00', 'end_time', '10:00'),
    jsonb_build_object('row', 3, 'client', 'Other Tenant Client', 'worker', 'alex@shi.test', 'shift_date', d1::text, 'start_time', '09:00', 'end_time', '10:00'),
    jsonb_build_object('row', 4, 'client', 'Jane Import', 'worker', 'bworker@shi.test', 'shift_date', d1::text, 'start_time', '09:00', 'end_time', '10:00'),
    jsonb_build_object('row', 5, 'client', 'Jane Import', 'worker', 'old@shi.test', 'shift_date', d1::text, 'start_time', '09:00', 'end_time', '10:00'),
    jsonb_build_object('row', 6, 'client', 'Jane Import', 'worker', 'alex@shi.test', 'shift_date', '15/11/2026', 'start_time', '9am', 'end_time', '10:00'),
    jsonb_build_object('row', 7, 'client', 'Jane Import', 'worker', 'alex@shi.test', 'shift_date', d1::text, 'start_time', '10:00', 'end_time', '10:00'),
    jsonb_build_object('row', 8, 'client', 'Jane Import', 'worker', 'alex@shi.test', 'shift_date', (current_date - 3)::text, 'start_time', '09:00', 'end_time', '10:00'),
    jsonb_build_object('row', 9, 'client', 'Jane Import', 'worker', 'alex@shi.test', 'shift_date', (current_date - 3)::text, 'start_time', '09:00', 'end_time', '10:00', 'status', 'completed'),
    -- O: rows 10 and 11 overlap each other for the same client (Jane d2 09–11 / 10–12, different workers)
    jsonb_build_object('row', 10, 'client', 'Jane Import', 'worker', 'alex@shi.test', 'shift_date', d2::text, 'start_time', '09:00', 'end_time', '11:00'),
    jsonb_build_object('row', 11, 'client', 'Jane Import', 'worker', 'sam@shi.test', 'shift_date', d2::text, 'start_time', '10:00', 'end_time', '12:00'),
    -- O: Sam already works d1 13–15 (with Tom); Jane with Sam at 14:00 clashes for the worker
    jsonb_build_object('row', 12, 'client', 'Jane Import', 'worker', 'sam@shi.test', 'shift_date', d1::text, 'start_time', '14:00', 'end_time', '16:00'),
    -- O: Tom already has a shift d1 13–15; Tom with Alex at 14:00 clashes for the client (table rule)
    jsonb_build_object('row', 13, 'client', 'Tom Import', 'worker', 'alex@shi.test', 'shift_date', d1::text, 'start_time', '14:30', 'end_time', '16:00')
  ), true);
  if (v_j->>'committed')::boolean then fails := fails || '[D3 a file with errors committed] '; end if;
  select string_agg(format('%s:%s', e->>'row', jsonb_array_length(e->'errors')), ' ') into v_s
    from jsonb_array_elements(v_j->'rows') e where jsonb_array_length(e->'errors') = 0 and e->>'row' <> '10';
  if v_s is not null then fails := fails || '[V0 rows passed that should fail: ' || v_s || '] '; end if;
  select string_agg(e->>'row' || '=' || (e->'errors')::text, ' | ') into function_errors from jsonb_array_elements(v_j->'rows') e;
  if function_errors not like '%2=["2 clients match%' then fails := fails || '[R1 ambiguous client] '; end if;
  if function_errors not like '%3=["Client "Other Tenant Client" not found%' and function_errors not like '%3=["Client \"Other Tenant Client\" not found%' then fails := fails || '[R2 other tenant client resolved] '; end if;
  if function_errors not like '%4=[%Worker%bworker@shi.test%not found%' then fails := fails || '[R3 other tenant worker resolved] '; end if;
  if function_errors not like '%5=[%is inactive%' then fails := fails || '[R4 inactive worker] '; end if;
  if function_errors not like '%6=[%Date%isn''t valid%Start time%' then fails := fails || '[V1 unnormalised date/time accepted] '; end if;
  if function_errors not like '%7=[%Start and end time are the same%' then fails := fails || '[V2 equal times] '; end if;
  if function_errors not like '%8=[%can''t be in the past%' then fails := fails || '[V3 past scheduled shift] '; end if;
  if function_errors not like '%9=[%completed history is not importable%' then fails := fails || '[V4 completed status] '; end if;
  if function_errors not like '%11=[%Overlaps row 10 for the same client%' then fails := fails || '[O1 in-file overlap] '; end if;
  if function_errors not like '%12=[%Sam Import already has a shift then%' then fails := fails || '[O2 worker overlap with existing] '; end if;
  if function_errors not like '%13=[%This client already has a shift at that time%' then fails := fails || '[O3 client overlap with existing (table rule)] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.client_shifts where tenant_id = v_a;
  if v_n <> 1 then fails := fails || '[D4 a failed commit wrote shifts] '; end if;

  -- D: clean commit
  perform set_config('role', 'authenticated', true);
  v_j := public.migration_import_shifts(v_rows, true);
  if not (v_j->>'committed')::boolean or (v_j->>'created')::int <> 3 then fails := fails || '[D5 clean commit: ' || v_j::text || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.client_shifts where tenant_id = v_a and client_id = v_jane;
  if v_n <> 3 then fails := fails || format('[D6 expected 3 Jane shifts, got %s] ', v_n); end if;
  if not exists (select 1 from public.client_shifts where client_id = v_jane and shift_date = d2 and start_time = '22:00' and end_time = '06:00' and notes = 'overnight' and employee_id = v_alex) then
    fails := fails || '[D7 overnight row not stored as given] '; end if;
  if not exists (select 1 from public.client_shifts where client_id = v_jane and status = 'cancelled' and employee_id = v_sam) then
    fails := fails || '[D8 cancelled row not stored] '; end if;
  select count(*) into v_n from public.audit_logs where tenant_id = v_a and action = 'data_import' and entity_type = 'client_shifts' and user_id = v_mgr
     and (new_data->>'created')::int = 3 and jsonb_array_length(new_data->'shift_ids') = 3;
  if v_n <> 1 then fails := fails || '[D9 audit log entry missing] '; end if;
  -- Re-importing the same file now clashes with what was imported (nothing doubles up).
  perform set_config('role', 'authenticated', true);
  v_j := public.migration_import_shifts(v_rows, true);
  if (v_j->>'committed')::boolean then fails := fails || '[D10 the same file imported twice] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- H
  select string_agg(p.oid::regprocedure::text, ', ') into v_s from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'migration_import_shifts'
     and (not p.prosecdef or p.provolatile <> 'v' or not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%'));
  if v_s is not null then fails := fails || '[H1 ' || v_s || '] '; end if;
  if has_function_privilege('anon', 'public.migration_import_shifts(jsonb, boolean)', 'execute') then fails := fails || '[H2 anon can import] '; end if;

  if fails <> '' then raise exception 'SHIFT IMPORT REGRESSION FAILED: %', fails; end if;
  raise notice 'shift import regression: all checks passed';
end $$;

rollback;
