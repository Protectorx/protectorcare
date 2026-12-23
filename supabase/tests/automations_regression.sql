-- Workflows, automations and scheduled jobs (audit batch 3: 20260929020000–020300). Runs in CI.
--   W*  save_workflow atomic save + validation, DB-emitted workflow events, outbox dispatch/settle
--   A*  approval_requests SLA + escalation to real approvers
--   Q*  qualification expiry reminders: range matching, sent-log, opt-in email via the queue
--   H*  plan-review alert de-dup, rp month label, cron prune job, provider-register no-op

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_mgr uuid; v_adm uuid; v_emp_user uuid; v_plat uuid; v_orphan_user uuid;
  v_wf uuid; v_task uuid; v_inv uuid; v_inv_old uuid; v_deal uuid; v_emp uuid; v_q1 uuid; v_q2 uuid; v_q3 uuid;
  v_req_w uuid; v_req_g uuid; v_req_o uuid; v_ob uuid; v_client uuid; v_plan uuid;
  v_n int; v_s text; v_j jsonb; v_def text;
  fails text := '';
begin
  -- ---------------------------------------------------------------- setup
  insert into public.tenants (name, slug, plan) values ('Auto Co', 'auto-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('Orphan Co', 'orph-' || substr(md5(random()::text),1,8), 'business') returning id into v_t2;
  v_mgr := gen_random_uuid(); v_adm := gen_random_uuid(); v_emp_user := gen_random_uuid(); v_plat := gen_random_uuid(); v_orphan_user := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'auto-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_adm, v_emp_user, v_plat, v_orphan_user]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_mgr, v_t, 'Auto Manager'), (v_adm, v_t, 'Auto Admin'), (v_emp_user, v_t, 'Auto Worker'),
    (v_plat, v_t, 'Platform Person'), (v_orphan_user, v_t2, 'Orphan Requester')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values
    (v_mgr, 'manager'), (v_adm, 'company_admin'), (v_emp_user, 'employee'), (v_plat, 'platform_admin')
  on conflict do nothing;

  -- ================================================================ W: workflows
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  v_wf := public.save_workflow('Task follow-up', null, 'task_created',
    jsonb_build_array(jsonb_build_object('type','send_notification'),
                      jsonb_build_object('type','send_email','config',jsonb_build_object('to','ops@example.test'))), true);
  select count(*) into v_n from public.workflow_actions where workflow_id = v_wf;
  if v_n <> 2 then fails := fails || coalesce('[W1 actions saved ' || v_n || '] ', '[automations_regression.sql:41 failure (message had a NULL part)]'); end if;
  select action_config->>'to' into v_s from public.workflow_actions where workflow_id = v_wf and action_type = 'send_email';
  if v_s is distinct from 'ops@example.test' then fails := fails || coalesce('[W1 email config ' || coalesce(v_s,'null') || '] ', '[automations_regression.sql:43 failure (message had a NULL part)]'); end if;

  -- an action the engine never ran is refused, and nothing is left behind
  begin
    perform public.save_workflow('Half written', null, 'invoice_created',
      jsonb_build_array(jsonb_build_object('type','send_notification'), jsonb_build_object('type','update_field')), true);
    fails := fails || coalesce('[W2 update_field accepted] ', '[automations_regression.sql:49 failure (message had a NULL part)]');
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_workflow('Care trigger', null, 'care_plan_created', jsonb_build_array(jsonb_build_object('type','create_task')), true);
    fails := fails || coalesce('[W3 unknown trigger accepted] ', '[automations_regression.sql:53 failure (message had a NULL part)]');
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_workflow('Bad email', null, 'task_created', jsonb_build_array(jsonb_build_object('type','send_email','config','{}'::jsonb)), true);
    fails := fails || coalesce('[W4 email without recipient accepted] ', '[automations_regression.sql:57 failure (message had a NULL part)]');
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_workflow('Plain hook', null, 'task_created', jsonb_build_array(jsonb_build_object('type','call_webhook','config',jsonb_build_object('url','http://x.test'))), true);
    fails := fails || coalesce('[W5 http webhook accepted] ', '[automations_regression.sql:61 failure (message had a NULL part)]');
  exception when invalid_parameter_value then null; end;
  select count(*) into v_n from public.workflows where tenant_id = v_t and name in ('Half written','Care trigger','Bad email','Plain hook');
  if v_n <> 0 then fails := fails || coalesce('[W6 orphan workflows ' || v_n || '] ', '[automations_regression.sql:64 failure (message had a NULL part)]'); end if;

  -- a worker cannot build workflows
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_user, 'role', 'authenticated')::text, true);
  begin
    perform public.save_workflow('Worker wf', null, 'task_created', jsonb_build_array(jsonb_build_object('type','create_task')), true);
    fails := fails || coalesce('[W7 worker saved workflow] ', '[automations_regression.sql:70 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  -- users can read their tenant's outbox only as staff admins and never write it
  begin
    insert into public.workflow_event_outbox (tenant_id, trigger_type) values (v_t, 'task_created');
    fails := fails || coalesce('[W8 client wrote outbox] ', '[automations_regression.sql:75 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- workflows for the other triggers under test
  insert into public.workflows (tenant_id, name, trigger_type, is_active, created_by) values
    (v_t, 'Invoices', 'invoice_created', true, v_mgr), (v_t, 'Overdue', 'invoice_overdue', true, v_mgr),
    (v_t, 'Done', 'task_completed', true, v_mgr), (v_t, 'Stages', 'deal_stage_changed', true, v_mgr);

  -- a server-side write (no JWT — e.g. the billing cron) emits the event
  perform set_config('request.jwt.claims', '', true);
  -- source_type/source_id satisfy invoices_source_required once the invoice leaves draft
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, status, due_date, source_type, source_id)
  values (v_t, 'AUTO-1', 100, 100, 'draft', current_date + 14, 'manual', gen_random_uuid()) returning id into v_inv;
  select count(*), max(actor_user_id::text) into v_n, v_s from public.workflow_event_outbox
   where tenant_id = v_t and trigger_type = 'invoice_created' and record->>'id' = v_inv::text;
  if v_n <> 1 or v_s is not null then fails := fails || coalesce('[E1 cron invoice event ' || v_n || '/' || coalesce(v_s,'null') || '] ', '[automations_regression.sql:91 failure (message had a NULL part)]'); end if;
  select record into v_j from public.workflow_event_outbox where tenant_id = v_t and trigger_type = 'invoice_created';
  if v_j ? 'notes' or not coalesce(v_j ? 'invoice_number', false) then fails := fails || coalesce('[E2 payload not curated ' || v_j::text || '] ', '[automations_regression.sql:93 failure (message had a NULL part)]'); end if;

  -- no active workflow for a trigger → nothing queued; demo rows never fire
  insert into public.sales_orders (tenant_id, order_number) values (v_t, 'SO-AUTO-1');
  select count(*) into v_n from public.workflow_event_outbox where tenant_id = v_t and trigger_type = 'order_created';
  if v_n <> 0 then fails := fails || coalesce('[E3 unlistened event queued] ', '[automations_regression.sql:98 failure (message had a NULL part)]'); end if;
  insert into public.tasks (tenant_id, title, is_demo_data) values (v_t, 'Demo task', true);
  select count(*) into v_n from public.workflow_event_outbox where tenant_id = v_t and trigger_type = 'task_created';
  if v_n <> 0 then fails := fails || coalesce('[E4 demo task queued] ', '[automations_regression.sql:101 failure (message had a NULL part)]'); end if;

  -- a browser write records the actor; completing a task emits task_completed once per transition
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  insert into public.tasks (tenant_id, title, status) values (v_t, 'Real task', 'todo') returning id into v_task;
  select count(*), max(actor_user_id::text) into v_n, v_s from public.workflow_event_outbox where tenant_id = v_t and trigger_type = 'task_created';
  if v_n <> 1 or v_s is distinct from v_mgr::text then fails := fails || coalesce('[E5 task_created ' || v_n || '/' || coalesce(v_s,'null') || '] ', '[automations_regression.sql:107 failure (message had a NULL part)]'); end if;
  update public.tasks set status = 'done' where id = v_task;
  update public.tasks set title = 'Real task (edited)' where id = v_task;
  select count(*) into v_n from public.workflow_event_outbox where tenant_id = v_t and trigger_type = 'task_completed';
  if v_n <> 1 then fails := fails || coalesce('[E6 task_completed ' || v_n || '] ', '[automations_regression.sql:111 failure (message had a NULL part)]'); end if;

  insert into public.crm_deals (tenant_id, title, stage) values (v_t, 'Deal', 'new') returning id into v_deal;
  update public.crm_deals set stage = 'qualified' where id = v_deal;
  select record->>'previous_stage' into v_s from public.workflow_event_outbox where tenant_id = v_t and trigger_type = 'deal_stage_changed';
  if v_s is distinct from 'new' then fails := fails || coalesce('[E7 deal stage ' || coalesce(v_s,'null') || '] ', '[automations_regression.sql:116 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);

  -- overdue sweep: an invoice that fell due after the workflow existed fires once; old history does not
  update public.invoices set status = 'sent', due_date = current_date - 1 where id = v_inv;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, status, due_date, source_type, source_id)
  values (v_t, 'AUTO-OLD', 50, 50, 'sent', current_date - 400, 'manual', gen_random_uuid()) returning id into v_inv_old;
  v_n := public._workflow_outbox_sweep_overdue();
  v_n := public._workflow_outbox_sweep_overdue();
  select count(*) into v_n from public.workflow_event_outbox where tenant_id = v_t and trigger_type = 'invoice_overdue' and record->>'id' = v_inv::text;
  if v_n <> 1 then fails := fails || coalesce('[E8 overdue swept ' || v_n || '] ', '[automations_regression.sql:126 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.workflow_event_outbox where tenant_id = v_t and trigger_type = 'invoice_overdue' and record->>'id' = v_inv_old::text;
  if v_n <> 0 then fails := fails || coalesce('[E9 history replayed] ', '[automations_regression.sql:128 failure (message had a NULL part)]'); end if;
  update public.invoices set status = 'overdue' where id = v_inv;   -- same dedupe key: no second event
  select count(*) into v_n from public.workflow_event_outbox where tenant_id = v_t and trigger_type = 'invoice_overdue';
  if v_n <> 1 then fails := fails || coalesce('[E10 overdue duplicated ' || v_n || '] ', '[automations_regression.sql:131 failure (message had a NULL part)]'); end if;

  -- dispatch (20261217160000): bookkeeping only. The service's job runner claims and runs the events
  -- (backend/src/workflows.rs); nothing is posted, whatever the vault holds, so no request carrying the
  -- service key is ever queued, and the events stay pending for the service.
  select count(*) into v_n from net.http_request_queue;
  v_j := public.dispatch_workflow_events(100);
  if v_j->>'status' is distinct from 'ran' then fails := fails || coalesce('[D3 dispatch status ' || coalesce(v_j->>'status','null') || '] ', '[automations_regression.sql:138 failure (message had a NULL part)]'); end if;
  if (select count(*) from net.http_request_queue) <> v_n then
    fails := fails || coalesce('[D2 dispatch posted] ', '[automations_regression.sql:140 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.workflow_event_outbox where tenant_id = v_t and status <> 'pending';
  if v_n <> 0 then fails := fails || coalesce('[D1 rows moved by the bookkeeping ' || v_n || '] ', '[automations_regression.sql:143 failure (message had a NULL part)]'); end if;

  -- settle: failures retry with backoff, then fail after 5 attempts; success is done
  select id into v_ob from public.workflow_event_outbox where tenant_id = v_t and trigger_type = 'task_created';
  update public.workflow_event_outbox set status = 'dispatched', attempts = 1, dispatched_at = now() where id = v_ob;
  perform public._workflow_outbox_settle(v_ob, false, 'HTTP 500: boom');
  select status || ':' || attempts into v_s from public.workflow_event_outbox where id = v_ob and next_attempt_at > now();
  if v_s is distinct from 'pending:1' then fails := fails || coalesce('[S1 retry ' || coalesce(v_s,'null') || '] ', '[automations_regression.sql:150 failure (message had a NULL part)]'); end if;
  update public.workflow_event_outbox set status = 'dispatched', attempts = 5 where id = v_ob;
  perform public._workflow_outbox_settle(v_ob, false, 'HTTP 500: boom');
  select status into v_s from public.workflow_event_outbox where id = v_ob;
  if v_s is distinct from 'failed' then fails := fails || coalesce('[S2 give up ' || coalesce(v_s,'null') || '] ', '[automations_regression.sql:154 failure (message had a NULL part)]'); end if;
  update public.workflow_event_outbox set status = 'dispatched', attempts = 1, dispatched_at = now() - interval '2 hours', request_id = null where id = v_ob;
  perform public._workflow_outbox_reconcile();
  select status into v_s from public.workflow_event_outbox where id = v_ob;
  if v_s is distinct from 'pending' then fails := fails || coalesce('[S3 stale dispatch ' || coalesce(v_s,'null') || '] ', '[automations_regression.sql:158 failure (message had a NULL part)]'); end if;
  perform public._workflow_outbox_settle(v_ob, true, null);
  select status into v_s from public.workflow_event_outbox where id = v_ob and completed_at is not null;
  if v_s is distinct from 'done' then fails := fails || coalesce('[S4 done ' || coalesce(v_s,'null') || '] ', '[automations_regression.sql:161 failure (message had a NULL part)]'); end if;

  -- permanent failure is reported to the workflow's author, not dropped
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Workflow did not run' and link = '/workflows';
  if v_n < 1 then fails := fails || coalesce('[S5 failure not reported ' || v_n || '] ', '[automations_regression.sql:165 failure (message had a NULL part)]'); end if;

  -- loop guard: a task made by a workflow raises task_created one level deeper; depth 3 stops
  v_task := public.workflow_create_task(v_t, 'Chained task', 'by workflow', v_mgr, v_mgr, 0);
  select count(*), max(depth) into v_n, v_s from public.workflow_event_outbox
   where tenant_id = v_t and trigger_type = 'task_created' and record->>'id' = v_task::text;
  if v_n <> 1 or v_s is distinct from '1' then fails := fails || coalesce('[L1 chained depth ' || v_n || '/' || coalesce(v_s,'null') || '] ', '[automations_regression.sql:171 failure (message had a NULL part)]'); end if;
  v_task := public.workflow_create_task(v_t, 'Deep task', 'by workflow', v_mgr, v_mgr, 2);
  select count(*) into v_n from public.workflow_event_outbox where tenant_id = v_t and record->>'id' = v_task::text;
  if v_n <> 0 then fails := fails || coalesce('[L2 depth limit not enforced ' || v_n || '] ', '[automations_regression.sql:174 failure (message had a NULL part)]'); end if;
  if coalesce(current_setting('app.workflow_depth', true), '') <> '' then fails := fails || coalesce('[L3 depth leaked into transaction] ', '[automations_regression.sql:175 failure (message had a NULL part)]'); end if;
  -- an assignee from another tenant is dropped
  v_task := public.workflow_create_task(v_t, 'Cross tenant', null, v_orphan_user, v_orphan_user, 0);
  select count(*) into v_n from public.tasks where id = v_task and assigned_to is null and created_by is null;
  if v_n <> 1 then fails := fails || coalesce('[L4 cross-tenant assignee kept] ', '[automations_regression.sql:179 failure (message had a NULL part)]'); end if;

  -- ================================================================ A: approvals
  insert into public.approval_requests (tenant_id, title, request_type, status, requested_by)
  values (v_t, 'Worker Portal Access Request', 'worker_access', 'pending', v_emp_user) returning id into v_req_w;
  insert into public.approval_requests (tenant_id, title, request_type, status, requested_by)
  values (v_t, 'New laptop', 'purchase', 'pending', v_mgr) returning id into v_req_g;
  select count(*) into v_n from public.approval_requests
   where id in (v_req_w, v_req_g) and due_at between now() + interval '47 hours' and now() + interval '49 hours';
  if v_n <> 2 then fails := fails || coalesce('[A1 default SLA ' || v_n || '] ', '[automations_regression.sql:188 failure (message had a NULL part)]'); end if;
  -- not yet due → nothing
  perform public.escalate_overdue_approvals();
  select count(*) into v_n from public.notifications where tenant_id = v_t and title in ('Approval overdue','Approval escalation');
  if v_n <> 0 then fails := fails || coalesce('[A2 early reminder ' || v_n || '] ', '[automations_regression.sql:192 failure (message had a NULL part)]'); end if;

  update public.approval_requests set due_at = now() - interval '3 hours' where id in (v_req_w, v_req_g);
  perform public.escalate_overdue_approvals();
  -- worker access → the company admin only (only they can grant the role)
  select string_agg(user_id::text, ',') into v_s from public.notifications where tenant_id = v_t and link = '/requests' and title = 'Approval overdue';
  if v_s is distinct from v_adm::text then fails := fails || coalesce('[A3 worker_access recipients ' || coalesce(v_s,'none') || '] ', '[automations_regression.sql:198 failure (message had a NULL part)]'); end if;
  -- general → managers and company admins, never the requester (the manager raised it)
  select count(*) into v_n from public.notifications where tenant_id = v_t and link = '/approvals' and title = 'Approval overdue';
  if v_n <> 1 or exists (select 1 from public.notifications where tenant_id = v_t and link = '/approvals' and user_id = v_mgr) then
    fails := fails || coalesce('[A4 general recipients ' || v_n || '] ', '[automations_regression.sql:202 failure (message had a NULL part)]');
  end if;
  -- once per 24h
  perform public.escalate_overdue_approvals();
  select count(*) into v_n from public.notifications where tenant_id = v_t and title in ('Approval overdue','Approval escalation');
  if v_n <> 2 then fails := fails || coalesce('[A5 repeated reminder ' || v_n || '] ', '[automations_regression.sql:207 failure (message had a NULL part)]'); end if;

  -- a tenant with nobody who can approve: platform admins told once, not silently "reminded"
  insert into public.approval_requests (tenant_id, title, request_type, status, requested_by, due_at)
  values (v_t2, 'Worker Portal Access Request', 'worker_access', 'pending', v_orphan_user, now() - interval '1 day') returning id into v_req_o;
  perform public.escalate_overdue_approvals();
  update public.approval_requests set last_reminder_at = now() - interval '2 days' where id = v_req_o;
  perform public.escalate_overdue_approvals();
  select count(*) into v_n from public.notifications where user_id = v_plat and title = 'Approval request has no approver';
  if v_n <> 1 then fails := fails || coalesce('[A6 unroutable to platform ' || v_n || '] ', '[automations_regression.sql:216 failure (message had a NULL part)]'); end if;

  -- ================================================================ Q: qualification reminders
  insert into public.employees (tenant_id, full_name, email, is_active, user_id)
  values (v_t, 'Quinn Worker', 'quinn@example.test', true, v_emp_user) returning id into v_emp;
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date)
  values (v_t, v_emp, 'first_aid', current_date + 29) returning id into v_q1;          -- a missed day: 29, not 30
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date)
  values (v_t, v_emp, 'cpr', current_date + 60) returning id into v_q2;                -- 90-day tier
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date)
  values (v_t, v_emp, 'manual_handling', current_date + 200) returning id into v_q3;   -- out of range

  v_j := public.run_qualification_expiry_reminders(current_date);
  select string_agg(tier::text || ':' || email_status, ',' order by tier) into v_s from public.qualification_reminder_log where qualification_id = v_q1;
  if v_s is distinct from '30:not_opted_in' then fails := fails || coalesce('[Q1 range match ' || coalesce(v_s,'null') || '] ', '[automations_regression.sql:230 failure (message had a NULL part)]'); end if;
  select tier into v_n from public.qualification_reminder_log where qualification_id = v_q2;
  if v_n is distinct from 90 then fails := fails || coalesce('[Q2 90 tier ' || coalesce(v_n::text,'null') || '] ', '[automations_regression.sql:232 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.qualification_reminder_log where qualification_id = v_q3) then fails := fails || coalesce('[Q3 out of range] ', '[automations_regression.sql:233 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_emp_user and title = 'Document expiring';
  if v_n <> 2 then fails := fails || coalesce('[Q4 worker in-app ' || v_n || '] ', '[automations_regression.sql:235 failure (message had a NULL part)]'); end if;
  -- managers from the 30-day tier only (q1), not for the 90-day one
  select count(*) into v_n from public.notifications where tenant_id = v_t and user_id in (v_mgr, v_adm) and title = 'Worker qualification expiring';
  if v_n <> 2 then fails := fails || coalesce('[Q5 managers ' || v_n || '] ', '[automations_regression.sql:238 failure (message had a NULL part)]'); end if;

  -- same day again → nothing new
  perform public.run_qualification_expiry_reminders(current_date);
  select count(*) into v_n from public.qualification_reminder_log where qualification_id in (v_q1, v_q2);
  if v_n <> 2 then fails := fails || coalesce('[Q6 duplicate ' || v_n || '] ', '[automations_regression.sql:243 failure (message had a NULL part)]'); end if;

  -- tenant opts in; skip ahead 25 days: q1 is 4 days out → the 7-day tier is EMAILED via the queue
  insert into public.tenant_settings (tenant_id, settings) values (v_t, jsonb_build_object('expiry_reminders_enabled', true))
  on conflict (tenant_id) do update set settings = public.tenant_settings.settings || jsonb_build_object('expiry_reminders_enabled', true);
  v_j := public.run_qualification_expiry_reminders(current_date + 25);
  select email_status || ':' || coalesce(email_message_id, '') into v_s from public.qualification_reminder_log where qualification_id = v_q1 and tier = 7;
  if v_s is distinct from 'queued:qual-expiry-' || v_q1 || '-7-' || (current_date + 29) then fails := fails || coalesce('[Q7 opt-in email ' || coalesce(v_s,'null') || '] ', '[automations_regression.sql:250 failure (message had a NULL part)]'); end if;
  if coalesce((v_j->>'emails_queued')::int, 0) < 1 then fails := fails || coalesce('[Q8 queued count ' || v_j::text || '] ', '[automations_regression.sql:251 failure (message had a NULL part)]'); end if;
  -- q2 at 35 days out is still the 90 tier (already sent) → nothing; at 30 → the 30 tier
  select count(*) into v_n from public.qualification_reminder_log where qualification_id = v_q2;
  if v_n <> 1 then fails := fails || coalesce('[Q9 q2 early ' || v_n || '] ', '[automations_regression.sql:254 failure (message had a NULL part)]'); end if;
  -- a more urgent tier already went out → the less urgent one is never sent late
  delete from public.qualification_reminder_log where qualification_id = v_q1 and tier = 30;
  perform public.run_qualification_expiry_reminders(current_date + 26);
  select count(*) into v_n from public.qualification_reminder_log where qualification_id = v_q1 and tier = 30;
  if v_n <> 0 then fails := fails || coalesce('[Q10 stale tier resent] ', '[automations_regression.sql:259 failure (message had a NULL part)]'); end if;
  -- renewal = new expiry date → reminders start fresh
  update public.employee_qualifications set expiry_date = current_date + 20 where id = v_q3;
  perform public.run_qualification_expiry_reminders(current_date);
  select count(*) into v_n from public.qualification_reminder_log where qualification_id = v_q3 and tier = 30;
  if v_n <> 1 then fails := fails || coalesce('[Q11 renewed qual ' || v_n || '] ', '[automations_regression.sql:264 failure (message had a NULL part)]'); end if;

  -- ================================================================ H: hygiene
  -- one manager alert per plan entering its review window (was two: care alerts + plan review)
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Plan Person', 'ndis', 'active') returning id into v_client;
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status, status)
  values (v_t, v_client, 'ndis', 'ndis', current_date - 300, current_date + 45, 5000, 'active', 'active') returning id into v_plan;
  perform public.generate_care_alerts();
  perform public.run_plan_review_triggers();
  select count(*) into v_n from public.notifications
   where user_id = v_mgr and title in ('Plan review due', 'Plan review due soon', 'Plan review overdue');
  if v_n <> 1 then fails := fails || coalesce('[H1 plan review alerts to one manager ' || v_n || '] ', '[automations_regression.sql:275 failure (message had a NULL part)]'); end if;

  v_def := pg_get_functiondef('public.run_rp_monthly_cycle()'::regprocedure);
  if position($q$'Month YYYY'$q$ in v_def) > 0 or position($q$'FMMonth YYYY'$q$ in v_def) = 0 then
    fails := fails || coalesce('[H2 rp month format] ', '[automations_regression.sql:279 failure (message had a NULL part)]');
  end if;
  if to_char(date '2026-08-01', 'FMMonth YYYY') <> 'August 2026' then fails := fails || coalesce('[H3 FMMonth] ', '[automations_regression.sql:281 failure (message had a NULL part)]'); end if;

  select count(*) into v_n from cron.job where jobname in ('prune-cron-run-details', 'dispatch-workflow-events');
  if v_n <> 2 then fails := fails || coalesce('[H4 cron jobs ' || v_n || '] ', '[automations_regression.sql:284 failure (message had a NULL part)]'); end if;
  perform public.prune_cron_run_details(14);

  delete from public.provider_register;
  v_j := public.auto_validate_provider_registrations();
  if v_j->>'status' is distinct from 'skipped' then fails := fails || coalesce('[H5 register no-op ' || v_j::text || '] ', '[automations_regression.sql:289 failure (message had a NULL part)]'); end if;

  -- cron-only functions are not callable by users
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.dispatch_workflow_events(1); fails := fails || coalesce('[X1 dispatch callable] ', '[automations_regression.sql:294 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin perform public.run_qualification_expiry_reminders(current_date); fails := fails || coalesce('[X2 reminders callable] ', '[automations_regression.sql:296 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin perform public.prune_cron_run_details(1); fails := fails || coalesce('[X3 prune callable] ', '[automations_regression.sql:298 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin perform public.workflow_create_task(v_t, 'x', null, null, null, 0); fails := fails || coalesce('[X4 workflow_create_task callable] ', '[automations_regression.sql:300 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  if fails is distinct from '' then raise exception 'automations regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'automations regression: all checks passed';
end $$;

rollback;
