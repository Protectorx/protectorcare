-- Owner decision 2026-10-21 (E2E #3 follow-on): "Clear demo data" really empties the demo workspace
-- (20261021100000_demo_data_clear_really_clears.sql). Runs in CI against a database built from migrations.
--
--   R1  a real incident is still refused by the retention guard (as the service role and as staff)
--   R2  a demo incident (is_demo_data = true) can be deleted
--   R3  is_demo_data cannot be changed on an incident (real -> demo, demo -> real)
--   R4  a signed-in user cannot create a demo-flagged incident; a real one still can be filed
--   C1  a real record linked to a demo row stops the clear; nothing is deleted
--   C2  a refusal on the way rolls the whole clear back and is reported (step + reason)
--   C3  the clear succeeds: no demo row left in any flagged table, the demo shift's shift_pay, the demo
--       worker's qualifications / SCHADS mapping and the demo plan's classification are gone, the seed's
--       notifications and recorded outcome are gone, an audit row is written; real rows of the tenant
--       and another tenant's demo rows are untouched
--   G   function properties and grants; the auditor-write gate stays at 0 rows

\set ON_ERROR_STOP on
begin;
-- The engagement-classification and SCHADS-mapping triggers are deferred to commit; this test rolls
-- back, so make them fire per statement to build the derived rows a real demo workspace has.
set constraints all immediate;

do $$
declare
  v_t uuid; v_t2 uuid; v_admin uuid;
  v_cd uuid; v_cr uuid; v_c2 uuid;      -- demo client, real client, other tenant's demo client
  v_ed uuid; v_er uuid;                 -- demo worker, real worker
  v_sd uuid; v_sr uuid; v_slink uuid;   -- demo completed shift, real completed shift, real shift on a demo client
  v_id uuid; v_ir uuid;                 -- demo incident, real incident
  v_pd uuid; v_res jsonb; v_n bigint; v_t_name text; v_err text; v_day date;
  fails text := '';
  v_titles text[] := array['Welcome to your demo workspace', 'Demo: 1 invoice overdue'];
begin
  -- ── fixtures ───────────────────────────────────────────────────────────────────────────────────
  insert into public.tenants (name, slug, timezone) values ('DDC A', 'ddc-a-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_t;
  insert into public.tenants (name, slug, timezone) values ('DDC B', 'ddc-b-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_t2;
  v_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_admin, 'ddc-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, v_t, 'DDC Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_admin, 'company_admin') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, is_demo_data) values (v_t, 'DDC Demo Participant', 'ndis', true) returning id into v_cd;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'DDC Real Participant', 'ndis') returning id into v_cr;
  insert into public.clients (tenant_id, name, segment, is_demo_data) values (v_t2, 'DDC Other Demo', 'ndis', true) returning id into v_c2;
  insert into public.client_contacts (tenant_id, client_id, name, relationship, is_demo_data) values (v_t, v_cd, 'Demo Contact', 'Sister', true);
  insert into public.client_consents (tenant_id, client_id, consent_type, granted_by, granted_at, is_demo_data)
  values (v_t, v_cd, 'service_delivery', 'Demo', now(), true);

  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, is_demo_data)
  values (v_t, 'DDC Demo Worker', true, 2, 1, 'part_time', true) returning id into v_ed;
  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type)
  values (v_t, 'DDC Real Worker', true, 2, 1, 'part_time') returning id into v_er;
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, qualification_number, expiry_date, notes)
  values (v_t, v_ed, 'first_aid', 'DEMO-SAMPLE-11', current_date + 300, 'Demo sample data'),
         (v_t, v_er, 'first_aid', 'REAL-1', current_date + 300, null);

  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date,
                                 management_type, is_demo_data)
  values (v_t, v_cd, 'ndis', 'ndis', 'active', current_date - 60, current_date + 300, 'self_managed', true) returning id into v_pd;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, allocated_amount, allocated_hours, unit_price, is_demo_data)
  values (v_t, v_pd, 'Core - Daily Activities', 1000, 10, 66.78, true);
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, allocated_amount, is_demo_data)
  values (v_t, v_cd, v_pd, 'ndis', 'Core - Daily Activities', 1000, true);
  insert into public.budget_ledger (tenant_id, client_id, entry_type, amount, balance_after, source_type, description, is_demo_data)
  values (v_t, v_cd, 'allocation', 1000, 1000, 'plan_start', 'Demo opening allocation', true);

  -- a completed demo shift (server-side shift pay writes its shift_pay row) and a completed real shift
  v_day := date_trunc('week', current_date)::date - 5;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_demo_data)
  values (v_t, v_cd, v_ed, v_day, '09:00', '12:00', 'scheduled', true) returning id into v_sd;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_cr, v_er, v_day, '09:00', '12:00', 'scheduled') returning id into v_sr;
  update public.client_shifts set status = 'completed', completed_at = now() where id in (v_sd, v_sr);
  insert into public.shift_completion_steps (tenant_id, shift_id, step_number, step_name, completed, is_demo_data)
  values (v_t, v_sd, 1, 'Pre-shift check-in', true, true);
  insert into public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, status, invoice_type, is_demo_data)
  values (v_t, 'INV-DDC-1', 100, 0, 100, 'draft', 'customer_invoice', true);

  insert into public.incidents (tenant_id, client_id, incident_type, description, severity, status, is_demo_data)
  values (v_t, v_cd, 'fall', 'Demo incident', 'low', 'resolved', true) returning id into v_id;
  insert into public.incidents (tenant_id, client_id, incident_type, description, severity, status)
  values (v_t, v_cr, 'fall', 'Real incident', 'low', 'resolved') returning id into v_ir;
  insert into public.incidents (tenant_id, client_id, incident_type, description, severity, status, is_demo_data)
  values (v_t2, v_c2, 'fall', 'Other tenant demo incident', 'low', 'resolved', true);

  insert into public.notifications (tenant_id, user_id, title, message, type)
  values (v_t, v_admin, 'Welcome to your demo workspace', 'demo', 'info'),
         (v_t, v_admin, 'Demo: 1 invoice overdue', 'demo', 'warning'),
         (v_t, v_admin, 'Roster published', 'a real notification', 'info');
  insert into public.tenant_settings (tenant_id, settings)
  values (v_t, jsonb_build_object('demo_seed', jsonb_build_object('status', 'complete'), 'locale', 'en-AU'))
  on conflict (tenant_id) do update set settings = excluded.settings;

  -- preconditions: the derived rows a real demo workspace has (otherwise this test proves nothing)
  if not exists (select 1 from public.shift_pay where shift_id = v_sd) then fails := fails || coalesce('[pre: no shift_pay for the demo shift] ', '[demo_data_clear_regression.sql:96 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.shift_pay where shift_id = v_sr) then fails := fails || coalesce('[pre: no shift_pay for the real shift] ', '[demo_data_clear_regression.sql:97 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.schads_worker_mapping where employee_id = v_ed) then fails := fails || coalesce('[pre: no SCHADS mapping for the demo worker] ', '[demo_data_clear_regression.sql:98 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.engagement_classifications where care_plan_id = v_pd) then fails := fails || coalesce('[pre: no classification for the demo plan] ', '[demo_data_clear_regression.sql:99 failure (message had a NULL part)]'); end if;

  -- ── R1: a real incident stays protected ─────────────────────────────────────────────────────────
  begin
    delete from public.incidents where id = v_ir;
    fails := fails || coalesce('[R1a real incident deleted] ', '[demo_data_clear_regression.sql:104 failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like '%statutory retention%' then fails := fails || coalesce('[R1a wrong refusal: ' || sqlerrm || '] ', '[demo_data_clear_regression.sql:106 failure (message had a NULL part)]'); end if;
  end;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    if not exists (select 1 from public.incidents where id = v_ir) then
      fails := fails || coalesce('[R1b setup: the admin cannot see the incident] ', '[demo_data_clear_regression.sql:112 failure (message had a NULL part)]');
    end if;
    delete from public.incidents where id = v_ir;
    execute 'reset role';
    fails := fails || coalesce('[R1b staff deleted a real incident] ', '[demo_data_clear_regression.sql:116 failure (message had a NULL part)]');
  exception when insufficient_privilege then
    execute 'reset role';
    if sqlerrm not like '%statutory retention%' then fails := fails || coalesce('[R1b wrong refusal: ' || sqlerrm || '] ', '[demo_data_clear_regression.sql:119 failure (message had a NULL part)]'); end if;
  end;

  -- ── R2: a demo incident can be deleted (undone afterwards) ──────────────────────────────────────
  begin
    delete from public.incidents where id = v_id;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || coalesce('[R2 demo incident not deleted] ', '[demo_data_clear_regression.sql:126 failure (message had a NULL part)]'); end if;
    raise exception 'undo' using errcode = 'P0002';
  exception
    when sqlstate 'P0002' then null;
    when others then fails := fails || coalesce('[R2 demo incident refused: ' || sqlerrm || '] ', '[demo_data_clear_regression.sql:130 failure (message had a NULL part)]');
  end;

  -- ── R3: the flag is fixed ───────────────────────────────────────────────────────────────────────
  begin
    update public.incidents set is_demo_data = true where id = v_ir;
    fails := fails || coalesce('[R3a real incident turned into demo data] ', '[demo_data_clear_regression.sql:136 failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like '%is_demo_data is fixed%' then fails := fails || coalesce('[R3a wrong refusal: ' || sqlerrm || '] ', '[demo_data_clear_regression.sql:138 failure (message had a NULL part)]'); end if;
  end;
  begin
    update public.incidents set is_demo_data = false where id = v_id;
    fails := fails || coalesce('[R3b demo incident turned into a real one] ', '[demo_data_clear_regression.sql:142 failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like '%is_demo_data is fixed%' then fails := fails || coalesce('[R3b wrong refusal: ' || sqlerrm || '] ', '[demo_data_clear_regression.sql:144 failure (message had a NULL part)]'); end if;
  end;
  begin
    update public.incidents set follow_up_notes = 'Reviewed' where id = v_ir;   -- other edits are unaffected
  exception when others then fails := fails || coalesce('[R3c ordinary edit refused: ' || sqlerrm || '] ', '[demo_data_clear_regression.sql:148 failure (message had a NULL part)]');
  end;

  -- ── R4: only the seed creates demo incidents ────────────────────────────────────────────────────
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    begin
      insert into public.incidents (tenant_id, client_id, incident_type, description, is_demo_data)
      values (v_t, v_cr, 'fall', 'Staff tries a demo flag', true);
      fails := fails || coalesce('[R4a staff created a demo-flagged incident] ', '[demo_data_clear_regression.sql:158 failure (message had a NULL part)]');
    exception when insufficient_privilege then
      if sqlerrm not like '%demo workspace seed%' then fails := fails || coalesce('[R4a wrong refusal: ' || sqlerrm || '] ', '[demo_data_clear_regression.sql:160 failure (message had a NULL part)]'); end if;
    end;
    begin
      insert into public.incidents (tenant_id, client_id, incident_type, description)
      values (v_t, v_cr, 'fall', 'Staff files a real incident');
      raise exception 'undo' using errcode = 'P0002';
    exception
      when sqlstate 'P0002' then null;
      when others then fails := fails || coalesce('[R4b staff could not file a real incident: ' || sqlerrm || '] ', '[demo_data_clear_regression.sql:168 failure (message had a NULL part)]');
    end;
    execute 'reset role';
  exception when others then
    execute 'reset role';
    fails := fails || coalesce('[R4 setup: ' || sqlerrm || '] ', '[demo_data_clear_regression.sql:173 failure (message had a NULL part)]');
  end;

  -- ── C1: a real record linked to demo data stops the clear ───────────────────────────────────────
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_cd, v_er, v_day + 1, '09:00', '11:00', 'scheduled') returning id into v_slink;
  v_res := public.clear_demo_data(v_t, v_admin, v_titles);
  if (v_res->>'success')::boolean is not false or v_res->>'reason' is distinct from 'real_records_linked'
     or not exists (select 1 from jsonb_array_elements(v_res->'links') l
                     where l->>'table' = 'client_shifts' and l->>'column' = 'client_id' and l->>'references' = 'clients') then
    fails := fails || coalesce('[C1 not refused for the real shift on a demo client: ' || coalesce(v_res::text, 'null') || '] ', '[demo_data_clear_regression.sql:183 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.clients where id = v_cd) or not exists (select 1 from public.shift_pay where shift_id = v_sd) then
    fails := fails || coalesce('[C1 something was deleted although the clear was refused] ', '[demo_data_clear_regression.sql:186 failure (message had a NULL part)]');
  end if;
  delete from public.client_shifts where id = v_slink;

  -- ── C2: a refusal on the way rolls everything back ──────────────────────────────────────────────
  -- An unflagged row that references a demo client and is not cascaded (NO ACTION): deleting the client
  -- fails, as an unforeseen reference in a real workspace would. (Dropped before G5; the test rolls back.)
  create table public.ddc_blocker (client_id uuid references public.clients(id));
  insert into public.ddc_blocker values (v_cd);
  v_res := public.clear_demo_data(v_t, v_admin, v_titles);
  if (v_res->>'success')::boolean is not false or v_res->>'reason' is distinct from 'delete_refused'
     or v_res->>'step' is distinct from 'clients' or coalesce(v_res->>'error', '') not like '%ddc_blocker%' then
    fails := fails || coalesce('[C2 refusal not reported with its step and reason: ' || coalesce(v_res::text, 'null') || '] ', '[demo_data_clear_regression.sql:198 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.incidents where id = v_id) or not exists (select 1 from public.shift_pay where shift_id = v_sd)
     or not exists (select 1 from public.employees where id = v_ed) or not exists (select 1 from public.notifications where tenant_id = v_t and title = v_titles[1])
     or not exists (select 1 from public.tenant_settings where tenant_id = v_t and settings ? 'demo_seed') then
    fails := fails || coalesce('[C2 a refused clear left the workspace half-cleared] ', '[demo_data_clear_regression.sql:203 failure (message had a NULL part)]');
  end if;
  drop table public.ddc_blocker;

  -- ── C3: the clear empties the demo workspace and nothing else ───────────────────────────────────
  v_res := public.clear_demo_data(v_t, v_admin, v_titles);
  if (v_res->>'success')::boolean is not true then
    fails := fails || coalesce('[C3 clear failed: ' || coalesce(v_res::text, 'null') || '] ', '[demo_data_clear_regression.sql:210 failure (message had a NULL part)]');
  end if;
  for v_t_name in
    select c.table_name from information_schema.columns c
     where c.table_schema = 'public' and c.column_name = 'is_demo_data'
       and exists (select 1 from information_schema.columns x where x.table_schema = 'public' and x.table_name = c.table_name and x.column_name = 'tenant_id')
  loop
    execute format('select count(*) from public.%I where tenant_id = $1 and is_demo_data', v_t_name) using v_t into v_n;
    if v_n > 0 then fails := fails || coalesce(format('[C3 %s demo rows left in %s] ', v_n, v_t_name), '[demo_data_clear_regression.sql:218 failure (message had a NULL part)]'); end if;
  end loop;
  if exists (select 1 from public.shift_pay where shift_id = v_sd) then fails := fails || coalesce('[C3 demo shift_pay left] ', '[demo_data_clear_regression.sql:220 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.employee_qualifications where employee_id = v_ed) then fails := fails || coalesce('[C3 demo qualifications left] ', '[demo_data_clear_regression.sql:221 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.schads_worker_mapping where employee_id = v_ed) then fails := fails || coalesce('[C3 demo SCHADS mapping left] ', '[demo_data_clear_regression.sql:222 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.engagement_classifications where care_plan_id = v_pd) then fails := fails || coalesce('[C3 demo classification left] ', '[demo_data_clear_regression.sql:223 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.notifications where tenant_id = v_t and title = any(v_titles)) then fails := fails || coalesce('[C3 demo notifications left] ', '[demo_data_clear_regression.sql:224 failure (message had a NULL part)]'); end if;
  if (select settings ? 'demo_seed' from public.tenant_settings where tenant_id = v_t) is not false
     or (select settings->>'locale' from public.tenant_settings where tenant_id = v_t) is distinct from 'en-AU' then
    fails := fails || coalesce('[C3 recorded seed outcome not removed, or other settings lost] ', '[demo_data_clear_regression.sql:227 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.audit_logs where tenant_id = v_t and action = 'demo_data_cleared' and user_id = v_admin) then
    fails := fails || coalesce('[C3 no audit row] ', '[demo_data_clear_regression.sql:230 failure (message had a NULL part)]');
  end if;
  -- real rows untouched
  if not exists (select 1 from public.clients where id = v_cr) or not exists (select 1 from public.employees where id = v_er)
     or not exists (select 1 from public.incidents where id = v_ir) or not exists (select 1 from public.client_shifts where id = v_sr)
     or not exists (select 1 from public.shift_pay where shift_id = v_sr)
     or not exists (select 1 from public.employee_qualifications where employee_id = v_er)
     or not exists (select 1 from public.notifications where tenant_id = v_t and title = 'Roster published') then
    fails := fails || coalesce('[C3 a real record was removed] ', '[demo_data_clear_regression.sql:238 failure (message had a NULL part)]');
  end if;
  -- another tenant's demo data untouched
  if not exists (select 1 from public.clients where id = v_c2) or not exists (select 1 from public.incidents where tenant_id = v_t2 and is_demo_data) then
    fails := fails || coalesce('[C3 another tenant''s demo rows were removed] ', '[demo_data_clear_regression.sql:242 failure (message had a NULL part)]');
  end if;
  -- the real incident is still protected after the clear
  begin
    delete from public.incidents where id = v_ir;
    fails := fails || coalesce('[C3 real incident deletable after the clear] ', '[demo_data_clear_regression.sql:247 failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like '%statutory retention%' then fails := fails || coalesce('[C3 wrong refusal: ' || sqlerrm || '] ', '[demo_data_clear_regression.sql:249 failure (message had a NULL part)]'); end if;
  end;

  -- ── G: properties, grants, gate ─────────────────────────────────────────────────────────────────
  if has_function_privilege('authenticated', 'public.clear_demo_data(uuid,uuid,text[])', 'EXECUTE')
     or has_function_privilege('anon', 'public.clear_demo_data(uuid,uuid,text[])', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.clear_demo_data(uuid,uuid,text[])', 'EXECUTE') then
    fails := fails || coalesce('[G1 clear_demo_data grants] ', '[demo_data_clear_regression.sql:256 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from pg_proc where oid = 'public.clear_demo_data(uuid,uuid,text[])'::regprocedure
                  and prosecdef and provolatile = 'v' and array_to_string(proconfig, ',') like 'search_path=%') then
    fails := fails || coalesce('[G2 clear_demo_data must be volatile security definer with a pinned search_path] ', '[demo_data_clear_regression.sql:260 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from pg_proc where oid = 'public.tg_retention_no_delete()'::regprocedure
                  and prosecdef and array_to_string(proconfig, ',') like 'search_path=%') then
    fails := fails || coalesce('[G3 tg_retention_no_delete properties] ', '[demo_data_clear_regression.sql:264 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'trg_demo_flag_fixed' and tgrelid = 'public.incidents'::regclass) then
    fails := fails || coalesce('[G4 trg_demo_flag_fixed missing on incidents] ', '[demo_data_clear_regression.sql:267 failure (message had a NULL part)]');
  end if;
  if (select count(*) from public._tables_missing_auditor_write_trigger()) <> 0 then
    fails := fails || coalesce('[G5 auditor write gate not empty] ', '[demo_data_clear_regression.sql:270 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'demo data clear regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'demo data clear regression: all checks passed';
end $$;

rollback;
