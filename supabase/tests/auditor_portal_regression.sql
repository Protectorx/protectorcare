-- Auditor (Tier 1, read-only) portal (20260928160000). Runs in CI against a database built from migrations.
--
-- Pins: the module gate on auditor access, tenant isolation of every auditor read, DB-level read-only
-- enforcement (direct PostgREST-style writes AND writes that bypass RLS the way a SECURITY DEFINER RPC
-- does), logged consent bypass, logged + attributable exports, and the real seat count.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid; v_c uuid;           -- A: audited (module on), B: another tenant, C: module off
  v_admin uuid; v_aud uuid; v_aud2 uuid;
  v_client_a uuid; v_client_b uuid; v_shift_a uuid; v_emp_a uuid;
  v_n int; v_j jsonb; v_r record; v_ok boolean; v_t text;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('Aud A', 'aud-a-' || substr(md5(random()::text),1,8), 'enterprise') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('Aud B', 'aud-b-' || substr(md5(random()::text),1,8), 'enterprise') returning id into v_b;
  insert into public.tenants (name, slug, plan) values ('Aud C', 'aud-c-' || substr(md5(random()::text),1,8), 'business') returning id into v_c;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  values (v_a, 'auditor-portal', true), (v_a, 'compliance-docs', true),
         (v_b, 'auditor-portal', true), (v_b, 'compliance-docs', true),
         (v_c, 'compliance-docs', true), (v_c, 'auditor-portal', false)
  on conflict (tenant_id, module_id) do update set is_enabled = excluded.is_enabled;

  v_admin := gen_random_uuid(); v_aud := gen_random_uuid(); v_aud2 := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'aud-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_aud, v_aud2]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, v_a, 'Aud Admin'), (v_aud, null, 'Audrey Auditor'), (v_aud2, null, 'Second Auditor')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_admin, 'company_admin'), (v_aud, 'auditor'), (v_aud2, 'auditor') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'Aud Participant A', 'ndis', 'active') returning id into v_client_a;
  insert into public.clients (tenant_id, name, segment, status) values (v_b, 'Aud Participant B', 'ndis', 'active') returning id into v_client_b;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (v_a, v_client_a, current_date - 1, '09:00', '11:00', 'completed') returning id into v_shift_a;
  insert into public.employees (tenant_id, full_name, is_active) values (v_a, 'Aud Worker A', true) returning id into v_emp_a;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type) values (v_a, v_admin, 'aud_fixture_a', 'fixture');
  insert into public.audit_logs (tenant_id, user_id, action, entity_type) values (v_b, null, 'aud_fixture_b', 'fixture');

  -- ---- T: the write block covers every public table (not a hand-picked list) and storage -------------
  select string_agg(m.tablename, ', ') into v_t from public._tables_missing_auditor_write_trigger() m;
  if v_t is not null then fails := fails || coalesce('[T1 tables an auditor can write through a definer RPC: ' || v_t || '] ', '[auditor_portal_regression.sql:46 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from pg_policies p
   where p.schemaname = 'storage' and p.tablename = 'objects' and p.permissive = 'RESTRICTIVE'
     and p.policyname in ('auditor_no_insert', 'auditor_no_update', 'auditor_no_delete');
  if v_n is distinct from 3 then fails := fails || coalesce('[T2 storage.objects auditor write block missing (' || v_n || ')] ', '[auditor_portal_regression.sql:50 failure (message had a NULL part)]'); end if;

  -- ---- M: module gate on issuing access ----------------------------------------------------------
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at)
  values (v_aud, v_a, v_admin, 'active', v_admin, now());
  begin
    insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status)
    values (v_aud2, v_c, v_admin, 'active');
    fails := fails || coalesce('[M1 assignment issued on a tenant without the Auditor Portal module] ', '[auditor_portal_regression.sql:58 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'auditor_portal_not_enabled%' then fails := fails || coalesce('[M1 unexpected: ' || sqlerrm || '] ', '[auditor_portal_regression.sql:60 failure (message had a NULL part)]'); end if;
  end;

  -- ---- S: seat count is the real number of live auditor logins ------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select * into v_r from public.auditor_seat_summary();
  if v_r.active_seats is distinct from 1 or v_r.module_enabled is distinct from true then
    fails := fails || coalesce('[S1 seats ' || coalesce(v_r.active_seats::text, 'null') || '/' || coalesce(v_r.module_enabled::text, 'null') || '] ', '[auditor_portal_regression.sql:68 failure (message had a NULL part)]');
  end if;
  begin
    perform public.auditor_seat_summary(v_b);
    fails := fails || coalesce('[S2 company_admin read another tenant''s seats] ', '[auditor_portal_regression.sql:72 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ---- B: begin session stamps the audited tenant and logs the session ----------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  select * into v_r from public.auditor_begin_session();
  if v_r.assignment_id is null or v_r.module_enabled is distinct from true or v_r.expired is distinct from false then
    fails := fails || coalesce('[B1 begin_session ' || coalesce(row_to_json(v_r)::text, 'null') || '] ', '[auditor_portal_regression.sql:81 failure (message had a NULL part)]');
  end if;
  if public.get_user_tenant_id(v_aud) is distinct from v_a then fails := fails || coalesce('[B2 tenant stamp not set to audited tenant] ', '[auditor_portal_regression.sql:83 failure (message had a NULL part)]'); end if;

  -- ---- R: reads are tenant-isolated ---------------------------------------------------------------
  select count(*) into v_n from public.clients where id = v_client_a;
  if v_n is distinct from 1 then fails := fails || coalesce('[R1 auditor cannot read own-tenant participant] ', '[auditor_portal_regression.sql:87 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.clients where id = v_client_b;
  if v_n is distinct from 0 then fails := fails || coalesce('[R2 auditor reads another tenant''s participant] ', '[auditor_portal_regression.sql:89 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.auditor_list_audit_log(500, null) l where l.action = 'aud_fixture_a';
  if v_n is distinct from 1 then fails := fails || coalesce('[R3 audit log missing own-tenant entry] ', '[auditor_portal_regression.sql:91 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.auditor_list_audit_log(500, null) l where l.action = 'aud_fixture_b';
  if v_n is distinct from 0 then fails := fails || coalesce('[R4 audit log leaks another tenant''s entry] ', '[auditor_portal_regression.sql:93 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.auditor_list_audit_log(500, null) l where l.action = 'auditor_session_started';
  if v_n is distinct from 1 then fails := fails || coalesce('[R5 session start not logged exactly once (' || v_n || ')] ', '[auditor_portal_regression.sql:95 failure (message had a NULL part)]'); end if;
  perform public.auditor_begin_session();   -- the portal re-checks each minute: no duplicate entry
  select count(*) into v_n from public.auditor_list_audit_log(500, null) l where l.action = 'auditor_session_started';
  if v_n is distinct from 1 then fails := fails || coalesce('[R6 session start logged again within the window] ', '[auditor_portal_regression.sql:98 failure (message had a NULL part)]'); end if;
  begin
    perform public.auditor_open_participant(v_client_b);
    fails := fails || coalesce('[R7 auditor opened another tenant''s participant] ', '[auditor_portal_regression.sql:101 failure (message had a NULL part)]');
  exception when others then null; end;
  select count(*) into v_n from public.list_tenant_employees_for_auditor(v_a) e where e.id = v_emp_a;
  if v_n is distinct from 1 then fails := fails || coalesce('[R8 Employees tab cannot read own-tenant worker] ', '[auditor_portal_regression.sql:104 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.list_tenant_employees_for_auditor(v_b);
  if v_n is distinct from 0 then fails := fails || coalesce('[R9 Employees tab reads another tenant] ', '[auditor_portal_regression.sql:106 failure (message had a NULL part)]'); end if;

  -- ---- C: consent bypass is logged ----------------------------------------------------------------
  v_j := public.auditor_open_participant(v_client_a);
  if v_j->>'name' is distinct from 'Aud Participant A' then fails := fails || coalesce('[C1 participant record ' || coalesce(v_j::text, 'null') || '] ', '[auditor_portal_regression.sql:110 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.auditor_list_audit_log(500, null) l where l.action = 'auditor_consent_bypass' and l.entity_id = v_client_a;
  if v_n is distinct from 1 then fails := fails || coalesce('[C2 consent bypass not logged] ', '[auditor_portal_regression.sql:112 failure (message had a NULL part)]'); end if;

  -- ---- E: exports are logged and carry the server-side watermark identity -------------------------
  select * into v_r from public.auditor_record_export('shifts', 3);
  if v_r.auditor_name is distinct from 'Audrey Auditor' or v_r.tenant_name is distinct from 'Aud A' or v_r.export_ref is null or v_r.exported_at is null then
    fails := fails || coalesce('[E1 export identity ' || coalesce(row_to_json(v_r)::text, 'null') || '] ', '[auditor_portal_regression.sql:117 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.auditor_list_audit_log(500, null) l where l.action = 'auditor_export' and l.entity_id = v_r.export_ref;
  if v_n is distinct from 1 then fails := fails || coalesce('[E2 export not audit-logged] ', '[auditor_portal_regression.sql:120 failure (message had a NULL part)]'); end if;
  begin
    perform public.auditor_record_export('everything', 1);
    fails := fails || coalesce('[E3 unknown export kind accepted] ', '[auditor_portal_regression.sql:123 failure (message had a NULL part)]');
  exception when others then null; end;

  -- ---- W: writes fail — direct (RLS path) ---------------------------------------------------------
  begin
    update public.client_shifts set status = 'cancelled' where id = v_shift_a;
    fails := fails || coalesce('[W1 auditor edited a roster shift] ', '[auditor_portal_regression.sql:129 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    insert into public.invoices (tenant_id, invoice_number, status, total) values (v_a, 'AUD-1', 'draft', 10);
    fails := fails || coalesce('[W2 auditor created an invoice] ', '[auditor_portal_regression.sql:133 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    update public.clients set name = 'Changed by auditor' where id = v_client_a;
    fails := fails || coalesce('[W3 auditor altered a participant record] ', '[auditor_portal_regression.sql:137 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    delete from public.client_shifts where id = v_shift_a;
    fails := fails || coalesce('[W4 auditor deleted a roster shift] ', '[auditor_portal_regression.sql:141 failure (message had a NULL part)]');
  exception when others then null; end;

  -- The audit trail stays the auditor's own: no entries attributed to someone else, no forged server events.
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type) values (v_a, v_admin, 'forged_by_auditor', 'fixture');
    fails := fails || coalesce('[W5 auditor wrote an audit entry attributed to another user] ', '[auditor_portal_regression.sql:147 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type) values (v_a, v_aud, 'auditor_export', 'auditor_export');
    fails := fails || coalesce('[W6 auditor forged a server-only export entry] ', '[auditor_portal_regression.sql:151 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type) values (v_a, v_aud, 'viewed_report', 'report');
  exception when others then fails := fails || coalesce('[W7 auditor own view logging blocked: ' || sqlerrm || '] ', '[auditor_portal_regression.sql:155 failure (message had a NULL part)]'); end;
  -- A tenant-only definer RPC outside the old table list (the AI learning ledger): auditor views never
  -- become a training input (Tier 3 exclusion, "Tier 1 auditor views").
  begin
    perform public.record_ai_extraction_feedback('care_plan_extraction', 'rejected', null, 'auditor note', null);
    fails := fails || coalesce('[W8 auditor fed the AI learning ledger through a definer RPC] ', '[auditor_portal_regression.sql:160 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'auditor_read_only%' then fails := fails || coalesce('[W8 unexpected: ' || sqlerrm || '] ', '[auditor_portal_regression.sql:162 failure (message had a NULL part)]'); end if;
  end;

  -- ---- D: writes fail even when RLS is bypassed (how a SECURITY DEFINER RPC writes) ---------------
  perform set_config('role', 'postgres', true); reset role;   -- RLS bypassed; the JWT is still the auditor's
  begin
    update public.client_shifts set status = 'cancelled' where id = v_shift_a;
    fails := fails || coalesce('[D1 definer-path roster edit by auditor succeeded] ', '[auditor_portal_regression.sql:169 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'auditor_read_only%' then fails := fails || coalesce('[D1 unexpected: ' || sqlerrm || '] ', '[auditor_portal_regression.sql:171 failure (message had a NULL part)]'); end if;
  end;
  begin
    insert into public.invoices (tenant_id, invoice_number, status, total) values (v_a, 'AUD-2', 'draft', 10);
    fails := fails || coalesce('[D2 definer-path invoice write by auditor succeeded] ', '[auditor_portal_regression.sql:175 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'auditor_read_only%' then fails := fails || coalesce('[D2 unexpected: ' || sqlerrm || '] ', '[auditor_portal_regression.sql:177 failure (message had a NULL part)]'); end if;
  end;
  begin
    update public.tenants set name = 'Renamed by auditor' where id = v_a;
    fails := fails || coalesce('[D4 definer-path tenant settings write by auditor succeeded] ', '[auditor_portal_regression.sql:181 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'auditor_read_only%' then fails := fails || coalesce('[D4 unexpected: ' || sqlerrm || '] ', '[auditor_portal_regression.sql:183 failure (message had a NULL part)]'); end if;
  end;
  begin
    insert into public.user_roles (user_id, role) values (v_aud, 'company_admin');
    fails := fails || coalesce('[D5 auditor escalated own role] ', '[auditor_portal_regression.sql:187 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'auditor_read_only%' then fails := fails || coalesce('[D5 unexpected: ' || sqlerrm || '] ', '[auditor_portal_regression.sql:189 failure (message had a NULL part)]'); end if;
  end;
  begin
    update public.profiles set tenant_id = v_b where id = v_aud;
    fails := fails || coalesce('[D6 auditor re-stamped own tenant] ', '[auditor_portal_regression.sql:193 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'auditor_read_only%' then fails := fails || coalesce('[D6 unexpected: ' || sqlerrm || '] ', '[auditor_portal_regression.sql:195 failure (message had a NULL part)]'); end if;
  end;
  begin
    insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_c, 'auditor-portal', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;
    fails := fails || coalesce('[D7 auditor switched a module on] ', '[auditor_portal_regression.sql:200 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'auditor_read_only%' then fails := fails || coalesce('[D7 unexpected: ' || sqlerrm || '] ', '[auditor_portal_regression.sql:202 failure (message had a NULL part)]'); end if;
  end;
  select s.status = 'completed' into v_ok from public.client_shifts s where s.id = v_shift_a;
  if v_ok is distinct from true then fails := fails || coalesce('[D3 shift changed] ', '[auditor_portal_regression.sql:205 failure (message had a NULL part)]'); end if;

  -- Non-auditors are untouched by the block (manager/admin JWT, and service context with no JWT).
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    update public.clients set notes = 'admin note' where id = v_client_a;
  exception when others then fails := fails || coalesce('[N1 admin write blocked: ' || sqlerrm || '] ', '[auditor_portal_regression.sql:211 failure (message had a NULL part)]'); end;
  perform set_config('request.jwt.claims', '', true);
  begin
    update public.clients set notes = 'service note' where id = v_client_a;
  exception when others then fails := fails || coalesce('[N2 service write blocked: ' || sqlerrm || '] ', '[auditor_portal_regression.sql:215 failure (message had a NULL part)]'); end;

  -- ---- G: switching the module off ends tenant access ---------------------------------------------
  update public.tenant_modules set is_enabled = false where tenant_id = v_a and module_id = 'auditor-portal';
  -- Immediately, without the auditor's co-operation (no auditor_begin_session call yet).
  if public.get_user_tenant_id(v_aud) is not null then fails := fails || coalesce('[G0 tenant stamp kept after the module was switched off] ', '[auditor_portal_regression.sql:220 failure (message had a NULL part)]'); end if;
  if public.get_user_tenant_id(v_admin) is distinct from v_a then fails := fails || coalesce('[G0b admin lost their tenant] ', '[auditor_portal_regression.sql:221 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.list_tenant_employees_for_auditor(v_a);
  if v_n is distinct from 0 then fails := fails || coalesce('[G4 Employees tab readable with the module off] ', '[auditor_portal_regression.sql:225 failure (message had a NULL part)]'); end if;
  begin
    perform public.auditor_upsert_note(null, 'shifts', 'observation', 'note while module off', null, null);
    fails := fails || coalesce('[G5 auditor note written with the module off] ', '[auditor_portal_regression.sql:228 failure (message had a NULL part)]');
  exception when others then null; end;
  select * into v_r from public.auditor_begin_session();
  if v_r.module_enabled is distinct from false then fails := fails || coalesce('[G1 module-off session not flagged] ', '[auditor_portal_regression.sql:231 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.clients where id = v_client_a;
  if v_n is distinct from 0 then fails := fails || coalesce('[G2 auditor still reads tenant data with the module off] ', '[auditor_portal_regression.sql:233 failure (message had a NULL part)]'); end if;
  begin
    perform public.auditor_list_audit_log(10, null);
    fails := fails || coalesce('[G3 audit log readable with the module off] ', '[auditor_portal_regression.sql:236 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;

  if fails is distinct from '' then raise exception 'auditor_portal_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'auditor_portal_regression PASS';
end $$;

rollback;
