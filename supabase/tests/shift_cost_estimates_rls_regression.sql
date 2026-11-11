-- shift_cost_estimates reads are staff-only (20261028090000_shift_cost_estimates_staff_read). sce_read used
-- to be tenant-wide, so a support worker could select colleagues' est_wage / pay_point / schads_level and
-- every shift's est_revenue / est_margin from the API. Runs in CI against a database built from
-- migrations; everything is rolled back.
--
-- Pins:
--   S  a manager and a company admin read every estimate in their tenant, wage and margin included;
--      the manager's upsert (the app's write path: insert ... on conflict do update) still works
--   W  a line worker reads ZERO rows — colleagues' and their own (no own-row clause; no worker screen
--      reads the table) — and cannot write one
--   V  a non-staff, non-worker tenant member (viewer) reads zero rows
--   A  the auditor stamped to the tenant reads them (Tier 1 "Financials: Read-only", like shift_pay);
--      an auditor whose stamp is cleared reads nothing
--   X  a manager of another tenant reads nothing
--   P  every permissive policy that grants SELECT on the table is staff-gated (a new tenant-wide read
--      policy would reopen the hole), and sce_read is still the one permissive SELECT policy, altered
--      in place
--   D  the in-database readers (tg_stage_subcontractor_claim, run_timesheet_automation) are SECURITY
--      DEFINER owned by a role RLS does not apply to, so a worker-fired completion still reads the estimate

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_c uuid; v_e1 uuid; v_e2 uuid; v_s1 uuid; v_s2 uuid; v_d date;
  v_mgr uuid := gen_random_uuid(); v_admin uuid := gen_random_uuid();
  v_w1 uuid := gen_random_uuid(); v_w2 uuid := gen_random_uuid(); v_viewer uuid := gen_random_uuid();
  v_aud uuid := gen_random_uuid(); v_aud_off uuid := gen_random_uuid(); v_mgr2 uuid := gen_random_uuid();
  v_n int; v_num numeric; v_txt text;
  fails text := '';
begin
  -- ---- fixtures -----------------------------------------------------------------------------
  insert into public.tenants (name, slug, timezone) values ('SCE', 'sce-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_t;
  insert into public.tenants (name, slug, timezone) values ('SCE Other', 'sceo-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_t2;
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'sce-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_admin, v_w1, v_w2, v_viewer, v_aud, v_aud_off, v_mgr2]) u;
  -- v_aud carries the tenant stamp auditor_begin_session() sets; v_aud_off's was cleared (assignment over).
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_t, 'SCE Manager'), (v_admin, v_t, 'SCE Admin'), (v_w1, v_t, 'SCE Worker'),
         (v_w2, v_t, 'SCE Worker Two'), (v_viewer, v_t, 'SCE Viewer'), (v_aud, v_t, 'SCE Auditor'),
         (v_aud_off, null, 'SCE Former Auditor'), (v_mgr2, v_t2, 'SCE Other Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_admin, 'company_admin'), (v_w1, 'employee'), (v_w2, 'employee'),
         (v_viewer, 'viewer'), (v_aud, 'auditor'), (v_aud_off, 'auditor'), (v_mgr2, 'manager')
  on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_w1, 'SCE Worker', true) returning id into v_e1;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_w2, 'SCE Worker Two', true) returning id into v_e2;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'SCE Participant', 'ndis') returning id into v_c;

  v_d := date_trunc('week', current_date)::date - 5;   -- last week's Wednesday (payroll_lock_regression pattern)
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e1, v_d, '09:00', '12:00', 'scheduled') returning id into v_s1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e2, v_d, '13:00', '15:00', 'scheduled') returning id into v_s2;
  insert into public.shift_cost_estimates (shift_id, tenant_id, employee_id, schads_level, pay_point, employment_type,
    billing_unit, est_hours, est_paid_hours, est_wage, est_revenue, est_margin)
  values (v_s1, v_t, v_e1, 2, 1, 'part_time', 'H', 3, 3, 120, 210, 90),
         (v_s2, v_t, v_e2, 3, 2, 'casual', 'H', 2, 3, 150, 140, -10);

  perform set_config('role', 'authenticated', true);

  -- ============================================================================================
  -- S: staff read everything in their tenant; the app's upsert still works
  -- ============================================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*), sum(est_wage) into v_n, v_num from public.shift_cost_estimates where shift_id in (v_s1, v_s2);
  if v_n <> 2 or v_num is distinct from 270 then fails := fails || coalesce('[S1 manager reads ' || v_n || ' estimates, wage total ' || coalesce(v_num::text, 'null') || ' (want 2, 270)] ', '[shift_cost_estimates_rls_regression.sql:70 failure (message had a NULL part)]'); end if;
  begin
    insert into public.shift_cost_estimates (shift_id, tenant_id, employee_id, est_wage, est_revenue, est_margin, computed_by)
    values (v_s1, v_t, v_e1, 125, 210, 85, v_mgr)
    on conflict (shift_id) do update set est_wage = excluded.est_wage, est_margin = excluded.est_margin, computed_by = excluded.computed_by;
    select est_wage into v_num from public.shift_cost_estimates where shift_id = v_s1;
    if v_num is distinct from 125 then fails := fails || coalesce('[S2 manager upsert did not land: est_wage ' || coalesce(v_num::text, 'null') || '] ', '[shift_cost_estimates_rls_regression.sql:76 failure (message had a NULL part)]'); end if;
  exception when others then
    fails := fails || coalesce('[S2 manager upsert failed: ' || sqlstate || ' ' || sqlerrm || '] ', '[shift_cost_estimates_rls_regression.sql:78 failure (message had a NULL part)]');
  end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select count(*), sum(est_margin) into v_n, v_num from public.shift_cost_estimates where shift_id in (v_s1, v_s2);
  if v_n <> 2 or v_num is distinct from 75 then fails := fails || coalesce('[S3 company admin reads ' || v_n || ' estimates, margin total ' || coalesce(v_num::text, 'null') || ' (want 2, 75)] ', '[shift_cost_estimates_rls_regression.sql:83 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- W: a line worker reads nothing — not a colleague's row, not their own — and writes nothing
  -- ============================================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  if public.my_employee_id() is distinct from v_e1 or public.is_tenant_staff(v_w1) then
    fails := fails || coalesce('[W0 fixture: v_w1 is not a non-staff worker] ', '[shift_cost_estimates_rls_regression.sql:90 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.shift_cost_estimates;
  if v_n <> 0 then fails := fails || coalesce('[W1 worker reads ' || v_n || ' estimates in an unfiltered select (want 0)] ', '[shift_cost_estimates_rls_regression.sql:93 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.shift_cost_estimates where shift_id = v_s2;
  if v_n <> 0 then fails := fails || coalesce('[W2 worker reads a colleague''s wage estimate] ', '[shift_cost_estimates_rls_regression.sql:95 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.shift_cost_estimates where employee_id = v_e1;
  if v_n <> 0 then fails := fails || coalesce('[W3 worker reads their own row (est_revenue / est_margin are the provider''s)] ', '[shift_cost_estimates_rls_regression.sql:97 failure (message had a NULL part)]'); end if;
  update public.shift_cost_estimates set est_wage = 9999 where shift_id = v_s1;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || coalesce('[W4 worker updated an estimate] ', '[shift_cost_estimates_rls_regression.sql:100 failure (message had a NULL part)]'); end if;
  begin
    insert into public.shift_cost_estimates (shift_id, tenant_id, employee_id, est_wage)
    values (v_s1, v_t, v_e1, 9999)
    on conflict (shift_id) do update set est_wage = excluded.est_wage;
    fails := fails || coalesce('[W5 worker upserted an estimate] ', '[shift_cost_estimates_rls_regression.sql:105 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;

  -- ============================================================================================
  -- V: a non-staff, non-worker tenant member reads nothing
  -- ============================================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_viewer, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.shift_cost_estimates;
  if v_n <> 0 then fails := fails || coalesce('[V1 viewer reads ' || v_n || ' estimates (want 0)] ', '[shift_cost_estimates_rls_regression.sql:114 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- A: the stamped auditor reads (read-only financials); an unstamped one reads nothing
  -- ============================================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.shift_cost_estimates where shift_id in (v_s1, v_s2);
  if v_n <> 2 then fails := fails || coalesce('[A1 stamped auditor reads ' || v_n || ' estimates (want 2)] ', '[shift_cost_estimates_rls_regression.sql:121 failure (message had a NULL part)]'); end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_aud_off, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.shift_cost_estimates;
  if v_n <> 0 then fails := fails || coalesce('[A2 auditor without a tenant stamp reads ' || v_n || ' estimates (want 0)] ', '[shift_cost_estimates_rls_regression.sql:125 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- X: another tenant's manager reads nothing
  -- ============================================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr2, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.shift_cost_estimates where shift_id in (v_s1, v_s2);
  if v_n <> 0 then fails := fails || coalesce('[X1 another tenant''s manager reads ' || v_n || ' estimates (want 0)] ', '[shift_cost_estimates_rls_regression.sql:132 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- P: policy shape
  -- ============================================================================================
  select string_agg(policyname, ', ') into v_txt from pg_policies
   where schemaname = 'public' and tablename = 'shift_cost_estimates'
     and permissive = 'PERMISSIVE' and cmd in ('SELECT', 'ALL')
     and coalesce(qual, '') not like '%is_tenant_staff%';
  if v_txt is not null then fails := fails || coalesce('[P1 permissive read policies not staff-gated: ' || v_txt || '] ', '[shift_cost_estimates_rls_regression.sql:143 failure (message had a NULL part)]'); end if;

  select count(*) into v_n from pg_policies
   where schemaname = 'public' and tablename = 'shift_cost_estimates' and policyname = 'sce_read'
     and permissive = 'PERMISSIVE' and cmd = 'SELECT' and roles = '{authenticated}'
     and qual like '%get_user_tenant_id%' and qual like '%current_user_is_auditor%';
  if v_n <> 1 then fails := fails || coalesce('[P2 sce_read is not the tenant-scoped staff/auditor SELECT policy] ', '[shift_cost_estimates_rls_regression.sql:149 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- D: the in-database readers bypass RLS, so tightening reads cannot null their est_* lookups
  -- ============================================================================================
  select string_agg(p.proname, ', ') into v_txt
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
    join pg_roles o on o.oid = p.proowner
    cross join (select relowner, relforcerowsecurity from pg_class where oid = 'public.shift_cost_estimates'::regclass) t
   where p.proname in ('tg_stage_subcontractor_claim', 'run_timesheet_automation')
     and not (p.prosecdef and not t.relforcerowsecurity
              and (p.proowner = t.relowner or o.rolbypassrls or o.rolsuper));
  if v_txt is not null then fails := fails || coalesce('[D1 in-database estimate readers subject to RLS: ' || v_txt || '] ', '[shift_cost_estimates_rls_regression.sql:162 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
   where p.proname in ('tg_stage_subcontractor_claim', 'run_timesheet_automation');
  if v_n <> 2 then fails := fails || coalesce('[D2 expected both in-database readers to exist, found ' || v_n || '] ', '[shift_cost_estimates_rls_regression.sql:165 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'shift_cost_estimates RLS regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'shift_cost_estimates RLS regression: PASS (S, W, V, A, X, P, D)';
end $$;

rollback;
