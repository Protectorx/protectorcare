-- Provider workspace (20260928120000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_mgr uuid; v_admin uuid; v_emp_user uuid; v_other uuid; v_emp uuid;
  c_ref uuid; c_docs uuid; c_agr uuid; c_sched uuid; c_act uuid; c_old uuid; c_x uuid;
  v_plan uuid; v_s uuid; v_inv uuid; v_inv2 uuid; v_sr uuid; v_doc uuid; v_q uuid;
  v_j jsonb; v_n int; v_st text; v_b boolean;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('PW Co', 'pw-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('PW Other', 'pwo-' || substr(md5(random()::text),1,8), 'business') returning id into v_t2;
  v_mgr := gen_random_uuid(); v_admin := gen_random_uuid(); v_emp_user := gen_random_uuid(); v_other := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pw-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_admin, v_emp_user, v_other]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_t, 'PW Manager'), (v_admin, v_t, 'PW Admin'), (v_emp_user, v_t, 'PW Worker'), (v_other, v_t2, 'PW Outsider')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_admin, 'company_admin'), (v_emp_user, 'employee'), (v_other, 'manager') on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_emp_user, 'PW Worker', true) returning id into v_emp;

  -- one client per pipeline stage, plus an established client that has left the board
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PW Referral', 'ndis', 'active') returning id into c_ref;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PW Docs', 'ndis', 'active') returning id into c_docs;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PW Agreement', 'aged_care', 'active') returning id into c_agr;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PW Scheduled', 'ndis', 'active') returning id into c_sched;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PW Active', 'ndis', 'active') returning id into c_act;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PW Old', 'ndis', 'active') returning id into c_old;
  insert into public.clients (tenant_id, name, segment, status) values (v_t2, 'PW Foreign', 'ndis', 'active') returning id into c_x;

  insert into public.client_consents (tenant_id, client_id, consent_type, granted_by, granted_at, source) values (v_t, c_docs, 'data_sharing', 'PW Docs', now(), 'paper');
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, c_agr, 'aged_care', 'hcp', current_date, current_date + 365, 4000, 'active');
  insert into public.service_agreements (tenant_id, client_id, status, total_value) values (v_t, c_agr, 'signed', 4000);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c_sched, v_emp, current_date + 3, '09:00', '11:00', 'scheduled');
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c_act, v_emp, current_date - 2, '09:00', '11:00', 'completed') returning id into v_s;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c_old, v_emp, current_date - 90, '09:00', '11:00', 'completed');

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- P: derived stages
  select p.stage into v_st from public.provider_intake_pipeline() p where p.client_id = c_ref;
  if v_st is distinct from 'referral' then fails := fails || coalesce('[P1 referral ' || coalesce(v_st, 'null') || '] ', '[provider_workspace_regression.sql:52 failure (message had a NULL part)]'); end if;
  select p.stage into v_st from public.provider_intake_pipeline() p where p.client_id = c_docs;
  if v_st is distinct from 'docs' then fails := fails || coalesce('[P2 docs ' || coalesce(v_st, 'null') || '] ', '[provider_workspace_regression.sql:54 failure (message had a NULL part)]'); end if;
  select p.stage into v_st from public.provider_intake_pipeline() p where p.client_id = c_agr;
  if v_st is distinct from 'agreement' then fails := fails || coalesce('[P3 agreement ' || coalesce(v_st, 'null') || '] ', '[provider_workspace_regression.sql:56 failure (message had a NULL part)]'); end if;
  select p.stage into v_st from public.provider_intake_pipeline() p where p.client_id = c_sched;
  if v_st is distinct from 'scheduled' then fails := fails || coalesce('[P4 scheduled ' || coalesce(v_st, 'null') || '] ', '[provider_workspace_regression.sql:58 failure (message had a NULL part)]'); end if;
  select p.stage into v_st from public.provider_intake_pipeline() p where p.client_id = c_act;
  if v_st is distinct from 'active' then fails := fails || coalesce('[P5 active ' || coalesce(v_st, 'null') || '] ', '[provider_workspace_regression.sql:60 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.provider_intake_pipeline() p where p.client_id in (c_old, c_x);
  if v_n <> 0 then fails := fails || coalesce('[P6 old/foreign on board ' || v_n || '] ', '[provider_workspace_regression.sql:62 failure (message had a NULL part)]'); end if;

  -- M: manual move overrides the derived stage; bad input and other tenants are refused
  perform public.move_intake_stage(c_ref, 'agreement');
  select p.stage || '/' || p.auto_stage, p.manual into v_st, v_b from public.provider_intake_pipeline() p where p.client_id = c_ref;
  if v_st is distinct from 'agreement/referral' or v_b is not true then
    fails := fails || coalesce('[M1 manual ' || coalesce(v_st, 'null') || '] ', '[provider_workspace_regression.sql:68 failure (message had a NULL part)]');
  end if;
  begin perform public.move_intake_stage(c_ref, 'bogus'); fails := fails || coalesce('[M2 bad stage] ', '[provider_workspace_regression.sql:70 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_stage' then fails := fails || coalesce('[M2 unexpected: ' || sqlerrm || '] ', '[provider_workspace_regression.sql:71 failure (message had a NULL part)]'); end if; end;
  begin perform public.move_intake_stage(c_x, 'docs'); fails := fails || coalesce('[M3 cross tenant] ', '[provider_workspace_regression.sql:72 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_found' then fails := fails || coalesce('[M3 unexpected: ' || sqlerrm || '] ', '[provider_workspace_regression.sql:73 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true);
  select count(*) into v_n from public.audit_logs where entity_id = c_ref and action = 'intake_stage_moved';
  if v_n <> 1 then fails := fails || coalesce('[M4 audit ' || v_n || '] ', '[provider_workspace_regression.sql:76 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);

  -- C: intake chain describes a staged plan
  perform set_config('role', 'postgres', true);
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, c_docs, 'ndis', 'ndis', current_date, current_date + 365, 9000, 'pending_review') returning id into v_plan;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, item_code, description, allocated_hours, unit_price, allocated_amount, review_status)
  values (v_t, v_plan, 'Core', '01_011_0107_1_1', 'Self-care', 10, 70, 700, 'pending_review');
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, c_docs, v_plan, v_emp, current_date + 5, '09:00', '11:00', 'draft'),
         (v_t, c_docs, v_plan, null, current_date + 12, '09:00', '11:00', 'draft');
  perform set_config('role', 'authenticated', true);
  v_j := public.care_plan_intake_chain(v_plan);
  if (v_j->>'agreement_value')::numeric is distinct from 700 then fails := fails || coalesce('[C1 value ' || coalesce(v_j::text, 'null') || '] ', '[provider_workspace_regression.sql:90 failure (message had a NULL part)]'); end if;
  if (v_j->'shifts'->>'draft')::int is distinct from 2 or (v_j->'shifts'->>'assigned')::int is distinct from 1 then fails := fails || coalesce('[C2 shifts ' || coalesce((v_j->'shifts')::text, 'null') || '] ', '[provider_workspace_regression.sql:91 failure (message had a NULL part)]'); end if;
  if (v_j->'shifts'->'workers'->>0) is distinct from 'PW Worker' then fails := fails || coalesce('[C3 workers] ', '[provider_workspace_regression.sql:92 failure (message had a NULL part)]'); end if;
  if jsonb_array_length(v_j->'supports') is distinct from 1 or (v_j->>'consents')::int is distinct from 1 then fails := fails || coalesce('[C4 supports/consents] ', '[provider_workspace_regression.sql:93 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.provider_intake_pipeline() p where p.client_id = c_docs and p.care_plan_status = 'pending_review';
  if v_n <> 1 then fails := fails || coalesce('[C5 pipeline plan status] ', '[provider_workspace_regression.sql:95 failure (message had a NULL part)]'); end if;

  -- R: compliance register and chase / escalate (fixtures written outside a client session — the
  -- screening write guard only admits record_screening_verification from one)
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', null, true);
  insert into public.screening_records (tenant_id, employee_id, state, expiry_date) values (v_t, v_emp, 'cleared', current_date - 1) returning id into v_sr;
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, expiry_date, status, blocks_shifts)
  values (v_t, v_emp, 'first_aid', 'First Aid HLTAID011', current_date + 20, 'valid', false) returning id into v_doc;
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date)
  values (v_t, v_emp, 'cpr', current_date + 50) returning id into v_q;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.provider_compliance_register();
  if v_n <> 3 then fails := fails || coalesce('[R1 rows ' || v_n || '] ', '[provider_workspace_regression.sql:109 failure (message had a NULL part)]'); end if;
  select r.blocks_roster, r.days_left::text into v_b, v_st from public.provider_compliance_register() r where r.item_id = v_sr;
  if v_b is not true or v_st is distinct from '-1' then fails := fails || coalesce('[R2 screening ' || coalesce(v_st, 'null') || '] ', '[provider_workspace_regression.sql:111 failure (message had a NULL part)]'); end if;
  v_j := public.chase_compliance_item('document', v_doc, 'chase');
  if (v_j->>'worker_notified')::boolean is not true then fails := fails || coalesce('[R3 chase ' || coalesce(v_j::text, 'null') || '] ', '[provider_workspace_regression.sql:113 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);
  select count(*) into v_n from public.notifications where user_id = v_emp_user and title like 'First Aid%';
  if v_n <> 1 then fails := fails || coalesce('[R4 worker notification ' || v_n || '] ', '[provider_workspace_regression.sql:116 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.provider_compliance_register() r where r.item_id = v_doc and r.reminded_at is not null;
  if v_n <> 1 then fails := fails || coalesce('[R5 reminded_at] ', '[provider_workspace_regression.sql:119 failure (message had a NULL part)]'); end if;
  v_j := public.chase_compliance_item('screening', v_sr, 'escalate');
  if (v_j->>'admins_notified')::int is distinct from 1 then fails := fails || coalesce('[R6 escalate ' || coalesce(v_j::text, 'null') || '] ', '[provider_workspace_regression.sql:121 failure (message had a NULL part)]'); end if;
  begin perform public.chase_compliance_item('qualification', v_q, 'delete'); fails := fails || coalesce('[R7 bad action] ', '[provider_workspace_regression.sql:122 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_action' then fails := fails || coalesce('[R7 unexpected: ' || sqlerrm || '] ', '[provider_workspace_regression.sql:123 failure (message had a NULL part)]'); end if; end;

  -- I: manager approves generated shift invoices; other invoices and tenants are untouched
  perform set_config('role', 'postgres', true);
  insert into public.invoices (tenant_id, invoice_number, status, total, source_type, source_id)
  values (v_t, 'PW-1', 'draft', 140, 'client_shift', v_s) returning id into v_inv;
  insert into public.invoices (tenant_id, invoice_number, status, total) values (v_t, 'PW-2', 'draft', 10) returning id into v_inv2;
  perform set_config('role', 'authenticated', true);
  v_j := public.approve_shift_invoices(array[v_inv, v_inv2]);
  if (v_j->>'approved')::int is distinct from 1 then fails := fails || coalesce('[I1 approved ' || coalesce(v_j::text, 'null') || '] ', '[provider_workspace_regression.sql:132 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);
  select status::text into v_st from public.invoices where id = v_inv;
  if v_st is distinct from 'approved' then fails := fails || coalesce('[I2 status ' || coalesce(v_st, 'null') || '] ', '[provider_workspace_regression.sql:135 failure (message had a NULL part)]'); end if;
  select status::text into v_st from public.invoices where id = v_inv2;
  if v_st is distinct from 'draft' then fails := fails || coalesce('[I3 manual invoice changed ' || coalesce(v_st, 'null') || '] ', '[provider_workspace_regression.sql:137 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);

  -- N: sidebar counts (plus an agreement awaiting signature and a plan ending inside 60 days)
  perform set_config('role', 'postgres', true);
  insert into public.service_agreements (tenant_id, client_id, status, total_value) values (v_t, c_sched, 'sent', 1200);
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, c_sched, 'ndis', 'ndis', current_date - 300, current_date + 30, 3000, 'active');
  perform set_config('role', 'authenticated', true);
  v_j := public.provider_nav_counts();
  if (v_j->>'agreements')::int is distinct from 1 then fails := fails || coalesce('[N3 agreements ' || coalesce(v_j::text, 'null') || '] ', '[provider_workspace_regression.sql:147 failure (message had a NULL part)]'); end if;
  if (v_j->>'reviews')::int is distinct from 1 then fails := fails || coalesce('[N4 reviews ' || coalesce(v_j::text, 'null') || '] ', '[provider_workspace_regression.sql:148 failure (message had a NULL part)]'); end if;
  if (v_j->>'roster') is null or (v_j->>'portals') is null then fails := fails || coalesce('[N5 keys ' || coalesce(v_j::text, 'null') || '] ', '[provider_workspace_regression.sql:149 failure (message had a NULL part)]'); end if;
  if (v_j->>'careplan')::int is distinct from 1 then fails := fails || coalesce('[N1 careplan ' || coalesce(v_j::text, 'null') || '] ', '[provider_workspace_regression.sql:150 failure (message had a NULL part)]'); end if;
  if (v_j->>'compliance')::int is distinct from 2 then fails := fails || coalesce('[N2 compliance ' || coalesce(v_j::text, 'null') || '] ', '[provider_workspace_regression.sql:151 failure (message had a NULL part)]'); end if;

  -- V: a manager sees worker invite status (not the token table itself)
  perform set_config('role', 'postgres', true);
  insert into public.worker_mobile_invites (tenant_id, employee_id, invite_token, email_sent_to, created_by)
  values (v_t, v_emp, 'pw-token-' || substr(md5(random()::text), 1, 12), 'pw@example.test', v_admin);
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.portal_worker_invites() i where i.employee_id = v_emp and i.used_at is null;
  if v_n <> 1 then fails := fails || coalesce('[V1 manager invite status ' || v_n || '] ', '[provider_workspace_regression.sql:159 failure (message had a NULL part)]'); end if;

  -- X: another tenant's manager sees none of it and can't act on it
  perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.provider_intake_pipeline() p where p.client_id in (c_ref, c_docs, c_agr);
  if v_n <> 0 then fails := fails || coalesce('[X1 pipeline leak] ', '[provider_workspace_regression.sql:164 failure (message had a NULL part)]'); end if;
  if public.care_plan_intake_chain(v_plan) is not null then fails := fails || coalesce('[X2 chain leak] ', '[provider_workspace_regression.sql:165 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.provider_compliance_register();
  if v_n <> 0 then fails := fails || coalesce('[X3 register leak] ', '[provider_workspace_regression.sql:167 failure (message had a NULL part)]'); end if;
  begin perform public.chase_compliance_item('document', v_doc, 'chase'); fails := fails || coalesce('[X4 cross chase] ', '[provider_workspace_regression.sql:168 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_found' then fails := fails || coalesce('[X4 unexpected: ' || sqlerrm || '] ', '[provider_workspace_regression.sql:169 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.portal_worker_invites();
  if v_n <> 0 then fails := fails || coalesce('[X5 invite leak] ', '[provider_workspace_regression.sql:171 failure (message had a NULL part)]'); end if;

  -- W: a worker (employee only) can't use any of it
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_user, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.provider_intake_pipeline();
  if v_n <> 0 then fails := fails || coalesce('[W1 worker sees pipeline] ', '[provider_workspace_regression.sql:176 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.portal_worker_invites();
  if v_n <> 0 then fails := fails || coalesce('[W4 worker sees invites] ', '[provider_workspace_regression.sql:178 failure (message had a NULL part)]'); end if;
  begin perform public.move_intake_stage(c_ref, 'docs'); fails := fails || coalesce('[W2 worker moved] ', '[provider_workspace_regression.sql:179 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[W2 unexpected: ' || sqlerrm || '] ', '[provider_workspace_regression.sql:180 failure (message had a NULL part)]'); end if; end;
  begin perform public.approve_shift_invoices(array[v_inv]); fails := fails || coalesce('[W3 worker approved] ', '[provider_workspace_regression.sql:181 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[W3 unexpected: ' || sqlerrm || '] ', '[provider_workspace_regression.sql:182 failure (message had a NULL part)]'); end if; end;

  if fails is distinct from '' then raise exception 'provider workspace regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'PASS provider workspace regression';
end $$;

rollback;
