-- Worker app to the design, part C (20260927200000): Messages (threads with name + role), Profile
-- (employee file), payment summaries, certificate reads from the phone and the manager tick-off.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_emp uuid; v_wu uuid; v_mgr uuid; v_tok text; v_th uuid; v_q uuid; v_run uuid; v_j jsonb; v_s text; v_n int;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('Harbour Care', 'wc-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_wu := gen_random_uuid(); v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_wu, 'wcw-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'),
         (v_mgr, 'wcm-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_wu, v_t, 'Alice Johnson'), (v_mgr, v_t, 'Grace Kim')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, email, phone, address, is_active, user_id, super_fund_name, voluntary_super_pct,
                                emergency_contact_name, emergency_contact_phone, emergency_contact_relationship)
  values (v_t, 'Alice Johnson', 'alice@example.test', '0412 336 902', '3/44 Marion St, Harris Park NSW 2150', true, v_wu, 'HESTA', 5,
          'Maya Johnson', '0401 882 145', 'Sister') returning id into v_emp;
  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);

  -- M1: thread shows the other person's name and role
  insert into public.message_threads (tenant_id, title, created_by) values (v_t, 'Shift note', v_mgr) returning id into v_th;
  insert into public.thread_participants (thread_id, user_id) values (v_th, v_wu), (v_th, v_mgr);
  insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content) values (v_t, v_th, v_mgr, public._msg_encode('Morning Alice'));
  select name || '|' || role || '|' || last_message || '|' || unread into v_s from public.worker_mobile_get_threads_detail(v_tok);
  if v_s is distinct from 'Grace Kim|Provider Manager|Morning Alice|1' then fails := fails || coalesce('[M1 ' || coalesce(v_s, 'null') || '] ', '[worker_mobile_design_c_regression.sql:31 failure (message had a NULL part)]'); end if;

  -- P1: employee file
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, document_url)
  -- expiry 20 days after the TENANT's today (the profile counts days in tenant time, not UTC)
  values (v_t, v_emp, 'first_aid', (now() at time zone public.tenant_tz(v_t))::date + 20, 'x/y.pdf') returning id into v_q;
  v_j := public.worker_mobile_get_profile(v_tok);
  if v_j->>'full_name' is distinct from 'Alice Johnson' or (v_j->'emergency'->>'relationship') is distinct from 'Sister'
     or (v_j->>'voluntary_super_pct')::int is distinct from 5 or jsonb_array_length(v_j->'qualifications') <> 1
     or (v_j->'qualifications'->0->>'days')::int is distinct from 20 or (v_j->>'employer_super')::numeric is distinct from 0.12 then
    fails := fails || coalesce('[P1 ' || v_j::text || '] ', '[worker_mobile_design_c_regression.sql:41 failure (message had a NULL part)]');
  end if;

  -- S1: payment summaries — three financial years, this one YTD
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status, approved_at)
  values (v_t, 'PR-C', current_date - 20, current_date - 7, 'draft', now()) returning id into v_run;
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, gross_pay, tax_amount, super_amount, net_pay)
  values (v_t, v_run, v_emp, 1000, 150, 120, 850);
  update public.payroll_runs set status = 'approved' where id = v_run;  -- runs are created draft, then approved (payroll lock)
  select count(*), max(gross) filter (where current_year) into v_n, v_s from public.worker_mobile_get_payment_summaries(v_tok);
  if v_n <> 3 or v_s::numeric is distinct from 1000 then fails := fails || coalesce('[S1 ' || v_n || ' ' || coalesce(v_s, 'null') || '] ', '[worker_mobile_design_c_regression.sql:51 failure (message had a NULL part)]'); end if;

  -- Q1: a read renews the expiry and waits for a tick; only staff can tick
  perform public.worker_mobile_set_qualification_ai_read(v_tok, v_q, jsonb_build_object('expiry_date', (current_date + 1100)::text, 'number', 'FA-1'));
  select expiry_date::text || '|' || coalesce(qualification_number, '') || '|' || (verified_at is null) into v_s from public.employee_qualifications where id = v_q;
  if v_s is distinct from (current_date + 1100)::text || '|FA-1|true' then fails := fails || coalesce('[Q1 ' || coalesce(v_s, 'null') || '] ', '[worker_mobile_design_c_regression.sql:56 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  begin
    perform public.verify_employee_qualification(v_q);
    if exists (select 1 from public.employee_qualifications where id = v_q and verified_at is not null) then fails := fails || coalesce('[Q2 worker ticked own] ', '[worker_mobile_design_c_regression.sql:60 failure (message had a NULL part)]'); end if;
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.verify_employee_qualification(v_q, 'sighted_original');   -- how it was checked is required (C19)
  perform set_config('request.jwt.claims', '', true);
  if not exists (select 1 from public.employee_qualifications where id = v_q and verified_by = v_mgr) then fails := fails || coalesce('[Q3 tick missing] ', '[worker_mobile_design_c_regression.sql:65 failure (message had a NULL part)]'); end if;
  if has_function_privilege('anon', 'public.worker_mobile_set_qualification_ai_read(text, uuid, jsonb)', 'execute') then fails := fails || coalesce('[Q4 anon can write reads] ', '[worker_mobile_design_c_regression.sql:66 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'worker mobile design C regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'worker mobile design C regression: all checks passed';
end $$;

rollback;
