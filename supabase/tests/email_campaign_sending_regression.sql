-- Email Campaigns send (20261002060100). CI, rolled back.
--
-- Invariants:
--   A  access: only the tenant's company admins and managers read, create, schedule, test or send;
--      an employee and an auditor cannot; another tenant's admin sees nothing; send state cannot be
--      forged by a direct table write; a sent campaign cannot be edited.
--   U  audience: active clients, partners and leads of the SAME tenant with a valid address,
--      de-duplicated by address (case-insensitive), minus suppressed and unsubscribed addresses.
--   S  send now: each deliverable address is queued once on transactional_emails with
--      email_category 'crm', the tenant_id, an unsubscribe token (same as the per-address token) and
--      an unsubscribe link in the body; a 'pending' email_send_log row per message; suppressed
--      addresses are logged as skipped; counts are recorded; an audit row is written; a second send is
--      refused; an empty audience / missing subject is refused without sending anything.
--   D  delivery state is read from email_send_log (sent / held / failed / bounced via the SES id).
--   T  test send goes only to the caller's own login address, marked [Test], not counted.
--   C  schedule: must be ≥ 5 minutes ahead; dispatch_due_email_campaigns sends due campaigns as the
--      scheduler, and marks the campaign failed (no mail) when the scheduler can no longer send.
--   M  SMS drafts ("[SMS] …") are never sent as email and are not listed.
--   X  the unsubscribe link is the app's own page, from public.app_url_setting (board task CFG2); with no
--      setting a send, a test send or a schedule is refused and a due scheduled campaign is marked failed; nothing
--      is queued. A manager's refused send, test send or schedule is PT409 (HTTP 409, not a 5xx) with exactly the
--      plain message and no hint or detail, and the failed campaign's stored error is the same plain message (Q51).
--   V  hygiene: SECURITY DEFINER search_path pinned, writers VOLATILE, internals closed to users,
--      auditor write block on the new table.

\set ON_ERROR_STOP on
begin;

do $$
declare
  fails text := '';
  v_a uuid; v_b uuid;
  v_admin uuid := gen_random_uuid(); v_mgr uuid := gen_random_uuid(); v_emp uuid := gen_random_uuid();
  v_aud uuid := gen_random_uuid(); v_admin_b uuid := gen_random_uuid();
  v_admin_email text := 'ecs-admin-' || substr(md5(random()::text), 1, 8) || '@example.test';
  v_c1 uuid; v_c2 uuid; v_sms uuid; v_empty uuid; v_sched uuid; v_sched2 uuid; v_x uuid; v_x2 uuid; v_x3 uuid;
  v_j jsonb; v_n int; v_s text; v_raised boolean; v_msg text; v_tok text; v_row record;
  v_q51_state text; v_q51_hint text; v_q51_detail text;
begin
  -- The app's address for the unsubscribe link (20261225022500).
  delete from public.app_url_setting;
  insert into public.app_url_setting (app_url) values ('https://app.example.test');
  insert into public.tenants (name, slug, plan) values ('ECS <A> & Co', 'ecs-a-' || substr(md5(random()::text),1,8), 'starter') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('ECS B', 'ecs-b-' || substr(md5(random()::text),1,8), 'starter') returning id into v_b;
  -- SEC6 (20261226060300_module_entitlement_on_data): a module's data needs the module switched on and in the
  -- plan; these fixtures use paid modules, so their organisations are on Enterprise with every module on.
  update public.tenants set plan = 'enterprise' where id in (v_a, v_b);
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select x.tid, y.mid, true from unnest(array[v_a, v_b]) as x(tid), unnest(public.plan_default_modules('enterprise')) as y(mid)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, case when u = v_admin then v_admin_email else 'ecs-' || substr(md5(random()::text),1,10) || '@example.test' end,
         crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_mgr, v_emp, v_aud, v_admin_b]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_admin, v_a, 'ECS Admin'), (v_mgr, v_a, 'ECS Manager'), (v_emp, v_a, 'ECS Worker'), (v_aud, v_a, 'ECS Auditor'),
         (v_admin_b, v_b, 'ECS Admin B')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_admin, 'company_admin'), (v_mgr, 'manager'), (v_emp, 'employee'), (v_aud, 'auditor'), (v_admin_b, 'company_admin')
  on conflict do nothing;

  -- Audience fixtures (tenant A): 3 active clients (one shares an address with a partner, in another
  -- case), an inactive client, a client without email, a bad address, a deleted partner, 2 leads (one
  -- suppressed, one unsubscribed). Tenant B has a client that must never be reached.
  insert into public.clients (tenant_id, name, email, status) values
    (v_a, 'C One', 'one@ecs.test', 'active'), (v_a, 'C Two', ' Two@ECS.test ', 'active'), (v_a, 'C Shared', 'shared@ecs.test', 'active'),
    (v_a, 'C Inactive', 'inactive@ecs.test', 'inactive'), (v_a, 'C NoEmail', null, 'active'), (v_a, 'C Bad', 'not-an-email', 'active');
  insert into public.partners (tenant_id, name, email) values (v_a, 'P Shared', 'SHARED@ecs.test'), (v_a, 'P Three', 'three@ecs.test');
  insert into public.partners (tenant_id, name, email, deleted_at) values (v_a, 'P Deleted', 'deleted@ecs.test', now());
  insert into public.leads (tenant_id, name, email) values (v_a, 'L Supp', 'supp@ecs.test'), (v_a, 'L Unsub', 'unsub@ecs.test'), (v_a, 'L Four', 'four@ecs.test');
  insert into public.clients (tenant_id, name, email, status) values (v_b, 'B Client', 'b-client@ecs.test', 'active');
  insert into public.suppressed_emails (email, reason) values ('supp@ecs.test', 'bounce') on conflict (email) do nothing;
  insert into public.email_unsubscribe_tokens (token, email, used_at) values (md5(random()::text), 'unsub@ecs.test', now())
  on conflict (email) do update set used_at = now();

  -- ─── A: access ───
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.email_campaign_save(null, 'Worker campaign', 's', '<p>x</p>', array['clients']);
  exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[A1 an employee created a campaign] ', '[email_campaign_sending_regression.sql:75 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.email_campaign_audience(array['clients']); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[A2 an employee read the audience] ', '[email_campaign_sending_regression.sql:78 failure (message had a NULL part)]'); end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.email_campaign_save(null, 'Auditor campaign', 's', '<p>x</p>', array['clients']);
  exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[A3 an auditor created a campaign] ', '[email_campaign_sending_regression.sql:84 failure (message had a NULL part)]'); end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_c1 := public.email_campaign_save(null, 'Spring update', 'Spring news', '<p>Hello from us</p>', array['clients', 'partners', 'leads']);
  begin
    insert into public.email_campaigns (tenant_id, name, status, sent_count) values (v_a, 'Forged', 'sent', 99);
    fails := fails || coalesce('[A4 a direct insert forged a sent campaign] ', '[email_campaign_sending_regression.sql:90 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.email_campaigns set status = 'sent' where id = v_c1;
    fails := fails || coalesce('[A5 a direct update forged send state] ', '[email_campaign_sending_regression.sql:94 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  -- A plain draft (the SMS page's path) still works.
  insert into public.email_campaigns (tenant_id, name, subject, body_html) values (v_a, '[SMS] Reminder', 'all_participants', 'Hi') returning id into v_sms;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_b, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.email_campaigns where tenant_id = v_a;
  if v_n <> 0 then fails := fails || coalesce('[A6 another tenant''s admin read tenant A campaigns] ', '[email_campaign_sending_regression.sql:101 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.email_campaign_send_now(v_c1); exception when sqlstate 'PT404' then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[A7 another tenant''s admin could send tenant A''s campaign] ', '[email_campaign_sending_regression.sql:104 failure (message had a NULL part)]'); end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.email_campaigns where tenant_id = v_a;
  if v_n <> 0 then fails := fails || coalesce('[A8 an employee read campaigns] ', '[email_campaign_sending_regression.sql:108 failure (message had a NULL part)]'); end if;

  -- ─── U: audience ───
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.email_campaign_audience(array['clients', 'partners', 'leads']);
  -- unique: one, two, shared, three, supp, unsub, four = 7; suppressed: supp + unsub = 2; deliverable 5
  if (v_j->>'unique')::int is distinct from 7 then fails := fails || coalesce(format('[U1 unique audience should be 7: %s] ', v_j), '[email_campaign_sending_regression.sql:114 failure (message had a NULL part)]'); end if;
  if (v_j->>'suppressed')::int is distinct from 2 then fails := fails || coalesce(format('[U2 suppressed should be 2: %s] ', v_j), '[email_campaign_sending_regression.sql:115 failure (message had a NULL part)]'); end if;
  if (v_j->>'deliverable')::int is distinct from 5 then fails := fails || coalesce(format('[U3 deliverable should be 5: %s] ', v_j), '[email_campaign_sending_regression.sql:116 failure (message had a NULL part)]'); end if;
  v_j := public.email_campaign_audience(array['clients']);
  if (v_j->>'unique')::int is distinct from 3 then fails := fails || coalesce(format('[U4 active clients with valid email should be 3: %s] ', v_j), '[email_campaign_sending_regression.sql:118 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.email_campaign_audience(array['workers']); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[U5 an unknown audience was accepted] ', '[email_campaign_sending_regression.sql:121 failure (message had a NULL part)]'); end if;

  -- ─── S: send now (as the manager) ───
  v_empty := public.email_campaign_save(null, 'No subject', null, '<p>x</p>', array['clients']);
  v_raised := false;
  begin perform public.email_campaign_send_now(v_empty); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[S1 a campaign with no subject was sent] ', '[email_campaign_sending_regression.sql:127 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.email_campaign_recipients where campaign_id = v_empty;
  if v_n <> 0 then fails := fails || coalesce('[S2 a refused send left recipients] ', '[email_campaign_sending_regression.sql:130 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);

  v_j := public.email_campaign_send_now(v_c1);
  if (v_j->>'queued')::int is distinct from 5 or (v_j->>'suppressed')::int is distinct from 2 then fails := fails || coalesce(format('[S3 send result %s] ', v_j), '[email_campaign_sending_regression.sql:134 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from pgmq.q_transactional_emails where message->>'campaign_id' = v_c1::text;
  if v_n <> 5 then fails := fails || coalesce(format('[S4 expected 5 queued messages, got %s] ', v_n), '[email_campaign_sending_regression.sql:137 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from pgmq.q_transactional_emails
   where message->>'campaign_id' = v_c1::text
     and (message->>'email_category' is distinct from 'crm' or message->>'tenant_id' is distinct from v_a::text or message->>'unsubscribe_token' is null);
  if v_n <> 0 then fails := fails || coalesce('[S5 a queued message lacks crm category / tenant / unsubscribe token] ', '[email_campaign_sending_regression.sql:141 failure (message had a NULL part)]'); end if;
  select message->>'unsubscribe_token', message->>'html' into v_tok, v_s from pgmq.q_transactional_emails
   where message->>'campaign_id' = v_c1::text and message->>'to' = 'two@ecs.test';
  if v_tok is null then fails := fails || coalesce('[S6 the trimmed / lower-cased client address was not queued] ', '[email_campaign_sending_regression.sql:144 failure (message had a NULL part)]');
  else
    if v_tok is distinct from (select token from public.email_unsubscribe_tokens where email = 'two@ecs.test') then
      fails := fails || coalesce('[S7 queued token is not the address''s unsubscribe token] ', '[email_campaign_sending_regression.sql:147 failure (message had a NULL part)]'); end if;
    if coalesce(position('https://app.example.test/unsubscribe?token=' || v_tok in v_s), 0) = 0 then fails := fails || coalesce('[S8 no unsubscribe link in the body] ', '[email_campaign_sending_regression.sql:148 failure (message had a NULL part)]'); end if;
    if coalesce(position('ECS &lt;A&gt; &amp; Co' in v_s), 0) = 0 then fails := fails || coalesce('[S9 sender organisation not named (escaped) in the footer] ', '[email_campaign_sending_regression.sql:149 failure (message had a NULL part)]'); end if;
  end if;
  select count(*) into v_n from pgmq.q_transactional_emails
   where message->>'campaign_id' = v_c1::text and message->>'to' in ('supp@ecs.test', 'unsub@ecs.test', 'b-client@ecs.test', 'inactive@ecs.test', 'deleted@ecs.test');
  if v_n <> 0 then fails := fails || coalesce('[S10 a suppressed / other-tenant / inactive / deleted address was queued] ', '[email_campaign_sending_regression.sql:153 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.email_send_log l join public.email_campaign_recipients x on x.message_id = l.message_id
   where x.campaign_id = v_c1 and l.status = 'pending' and l.tenant_id = v_a;
  if v_n <> 5 then fails := fails || coalesce(format('[S11 expected 5 pending log rows, got %s] ', v_n), '[email_campaign_sending_regression.sql:156 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.email_campaign_recipients where campaign_id = v_c1 and outcome = 'suppressed';
  if v_n <> 2 then fails := fails || coalesce('[S12 suppressed addresses not logged as skipped] ', '[email_campaign_sending_regression.sql:158 failure (message had a NULL part)]'); end if;
  select * into v_row from public.email_campaigns where id = v_c1;
  if v_row.status is distinct from 'sent' or v_row.recipient_count is distinct from 5 or v_row.suppressed_count is distinct from 2 or v_row.sent_by is distinct from v_mgr then
    fails := fails || coalesce(format('[S13 campaign row not updated: %s %s %s] ', v_row.status, v_row.recipient_count, v_row.suppressed_count), '[email_campaign_sending_regression.sql:161 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.audit_logs where entity_id = v_c1 and action = 'email_campaign_sent' and user_id = v_mgr) then
    fails := fails || coalesce('[S14 no audit row for the send] ', '[email_campaign_sending_regression.sql:163 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.email_campaign_send_now(v_c1); exception when object_not_in_prerequisite_state then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[S15 a sent campaign was sent again] ', '[email_campaign_sending_regression.sql:169 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.email_campaign_save(v_c1, 'Edited', 'x', 'y', array['clients']); exception when object_not_in_prerequisite_state then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[S16 a sent campaign was edited] ', '[email_campaign_sending_regression.sql:172 failure (message had a NULL part)]'); end if;
  begin
    update public.email_campaigns set body_html = 'changed' where id = v_c1;
    fails := fails || coalesce('[S17 a sent campaign body was edited directly] ', '[email_campaign_sending_regression.sql:175 failure (message had a NULL part)]');
  exception when object_not_in_prerequisite_state then null; end;

  -- ─── D: delivery state ───
  perform set_config('role', 'postgres', true); reset role;
  select message_id into v_msg from public.email_campaign_recipients where campaign_id = v_c1 and email = 'one@ecs.test';
  insert into public.email_send_log (message_id, template_name, recipient_email, status, tenant_id, provider_message_id)
  values (v_msg, 'email_campaign', 'one@ecs.test', 'sent', v_a, 'ses-ecs-1');
  select message_id into v_msg from public.email_campaign_recipients where campaign_id = v_c1 and email = 'two@ecs.test';
  insert into public.email_send_log (message_id, template_name, recipient_email, status, tenant_id, provider_message_id)
  values (v_msg, 'email_campaign', 'two@ecs.test', 'sent', v_a, 'ses-ecs-2');
  perform public.record_email_feedback('ses-ecs-2', 'bounce', array['two@ecs.test'], '{}'::jsonb, null);
  select message_id into v_msg from public.email_campaign_recipients where campaign_id = v_c1 and email = 'three@ecs.test';
  insert into public.email_send_log (message_id, template_name, recipient_email, status, tenant_id)
  values (v_msg, 'email_campaign', 'three@ecs.test', 'held', v_a);
  select message_id into v_msg from public.email_campaign_recipients where campaign_id = v_c1 and email = 'four@ecs.test';
  insert into public.email_send_log (message_id, template_name, recipient_email, status, error_message)
  values (v_msg, 'email_campaign', 'four@ecs.test', 'dlq', 'Max retries');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_j := public.email_campaign_report(v_c1);
  if (v_j->'counts'->>'sent')::int is distinct from 1 or (v_j->'counts'->>'bounced')::int is distinct from 1 or (v_j->'counts'->>'held')::int is distinct from 1
     or (v_j->'counts'->>'failed')::int is distinct from 1 or (v_j->'counts'->>'pending')::int is distinct from 1 or (v_j->'counts'->>'skipped_suppressed')::int is distinct from 2 then
    fails := fails || coalesce(format('[D1 delivery counts wrong: %s] ', v_j->'counts'), '[email_campaign_sending_regression.sql:198 failure (message had a NULL part)]'); end if;
  if jsonb_array_length(v_j->'recipients') is distinct from 7 then fails := fails || coalesce('[D2 report should list 7 recipients] ', '[email_campaign_sending_regression.sql:199 failure (message had a NULL part)]'); end if;
  v_j := public.email_campaign_list();
  if jsonb_array_length(v_j) is distinct from 2 then fails := fails || coalesce(format('[M1 list should show 2 email campaigns (no SMS): %s] ', jsonb_array_length(v_j)), '[email_campaign_sending_regression.sql:201 failure (message had a NULL part)]'); end if;

  -- ─── M: SMS drafts never go out as email ───
  v_raised := false;
  begin perform public.email_campaign_send_now(v_sms); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[M2 an SMS draft was sent as email] ', '[email_campaign_sending_regression.sql:206 failure (message had a NULL part)]'); end if;

  -- ─── T: test send ───
  v_c2 := public.email_campaign_save(null, 'Test me', 'Winter', '<p>Brr</p>', array['partners']);
  v_j := public.email_campaign_send_test(v_c2);
  if v_j->>'to' is distinct from v_admin_email then fails := fails || coalesce(format('[T1 test went to %s, not the caller] ', v_j->>'to'), '[email_campaign_sending_regression.sql:211 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.email_campaign_send_test(v_c2); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[T2 test sends are not rate limited] ', '[email_campaign_sending_regression.sql:214 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from pgmq.q_transactional_emails where message->>'campaign_id' = v_c2::text and message->>'subject' = '[Test] Winter';
  if v_n <> 1 then fails := fails || coalesce('[T3 test message not queued with [Test] subject] ', '[email_campaign_sending_regression.sql:217 failure (message had a NULL part)]'); end if;
  select status into v_s from public.email_campaigns where id = v_c2;
  if v_s is distinct from 'draft' then fails := fails || coalesce('[T4 a test send changed the campaign status] ', '[email_campaign_sending_regression.sql:219 failure (message had a NULL part)]'); end if;

  -- ─── C: schedule ───
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.email_campaign_schedule(v_c2, now() + interval '1 minute'); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[C1 a schedule 1 minute ahead was accepted] ', '[email_campaign_sending_regression.sql:226 failure (message had a NULL part)]'); end if;
  perform public.email_campaign_schedule(v_c2, now() + interval '1 hour');
  v_sched2 := public.email_campaign_save(null, 'Sched lost', 'S', '<p>s</p>', array['partners']);
  perform public.email_campaign_schedule(v_sched2, now() + interval '1 hour');
  perform set_config('role', 'postgres', true); reset role;
  -- Make both due; the scheduler of v_sched2 then loses the manager role.
  perform set_config('app.email_campaign_rpc', 'on', true);
  update public.email_campaigns set scheduled_at = now() - interval '1 minute' where id in (v_c2, v_sched2);
  update public.email_campaigns set scheduled_by = v_emp where id = v_sched2;
  perform set_config('app.email_campaign_rpc', '', true);
  v_j := public.dispatch_due_email_campaigns();
  if (v_j->>'sent')::int is distinct from 1 or (v_j->>'failed')::int is distinct from 1 then fails := fails || coalesce(format('[C2 dispatch result %s] ', v_j), '[email_campaign_sending_regression.sql:237 failure (message had a NULL part)]'); end if;
  select status into v_s from public.email_campaigns where id = v_c2;
  if v_s is distinct from 'sent' then fails := fails || coalesce('[C3 due campaign not sent] ', '[email_campaign_sending_regression.sql:239 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.email_campaign_recipients where campaign_id = v_c2 and not is_test and outcome = 'queued';
  if v_n <> 2 then fails := fails || coalesce(format('[C4 scheduled campaign should reach 2 partners, reached %s] ', v_n), '[email_campaign_sending_regression.sql:241 failure (message had a NULL part)]'); end if;
  select status, last_error into v_row from public.email_campaigns where id = v_sched2;
  if v_row.status is distinct from 'failed' or v_row.last_error is null or v_row.last_error not like 'not_authorised%' then fails := fails || coalesce(format('[C5 lost-role schedule not failed: %s] ', v_row), '[email_campaign_sending_regression.sql:243 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.email_campaign_recipients where campaign_id = v_sched2;
  if v_n <> 0 then fails := fails || coalesce('[C6 a failed scheduled campaign queued mail] ', '[email_campaign_sending_regression.sql:245 failure (message had a NULL part)]'); end if;

  -- ─── X: no app address, no mail (board task CFG2) ───
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_x := public.email_campaign_save(null, 'No address', 'Subj', '<p>x</p>', array['partners']);
  v_x2 := public.email_campaign_save(null, 'No address later', 'Subj', '<p>x</p>', array['partners']);
  v_x3 := public.email_campaign_save(null, 'No address to schedule', 'Subj', '<p>x</p>', array['partners']);
  perform public.email_campaign_schedule(v_x2, now() + interval '1 hour');
  perform set_config('role', 'postgres', true); reset role;
  delete from public.app_url_setting;
  perform set_config('role', 'authenticated', true);
  v_raised := false;
  v_q51_state := null; v_msg := null; v_q51_hint := null; v_q51_detail := null;
  begin perform public.email_campaign_send_now(v_x);
  exception when others then
    v_raised := (sqlerrm like 'app_url_not_configured%');
    get stacked diagnostics v_q51_state = returned_sqlstate, v_msg = message_text, v_q51_hint = pg_exception_hint, v_q51_detail = pg_exception_detail;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if not v_raised then fails := fails || coalesce('[X1 a campaign was sent, or refused for another reason, with no app address] ', '[email_campaign_sending_regression.sql:260 failure (message had a NULL part)]'); end if;
  if v_q51_state is distinct from 'PT409' or coalesce(v_q51_hint, '') <> '' or coalesce(v_q51_detail, '') <> ''
     or coalesce(v_msg, '') is distinct from 'app_url_not_configured: email links can''t be built yet because the app''s address isn''t set up' then
    fails := fails || coalesce(format('[X1b a manager''s refused send now is not the plain PT409 refusal: %s, message %s, hint %s, detail %s] ', v_q51_state, v_msg, v_q51_hint, v_q51_detail), '[email_campaign_sending_regression.sql:270 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  v_raised := false;
  v_q51_state := null; v_msg := null; v_q51_hint := null; v_q51_detail := null;
  begin perform public.email_campaign_send_test(v_x);
  exception when others then
    v_raised := (sqlerrm like 'app_url_not_configured%');
    get stacked diagnostics v_q51_state = returned_sqlstate, v_msg = message_text, v_q51_hint = pg_exception_hint, v_q51_detail = pg_exception_detail;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if not v_raised then fails := fails || coalesce('[X6 a test send went out, or was refused for another reason, with no app address] ', '[email_campaign_sending_regression.sql:265 failure (message had a NULL part)]'); end if;
  if v_q51_state is distinct from 'PT409' or coalesce(v_q51_hint, '') <> '' or coalesce(v_q51_detail, '') <> ''
     or coalesce(v_msg, '') is distinct from 'app_url_not_configured: email links can''t be built yet because the app''s address isn''t set up' then
    fails := fails || coalesce(format('[X6b a manager''s refused test send is not the plain PT409 refusal: %s, message %s, hint %s, detail %s] ', v_q51_state, v_msg, v_q51_hint, v_q51_detail), '[email_campaign_sending_regression.sql:284 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  v_raised := false;
  v_q51_state := null; v_msg := null; v_q51_hint := null; v_q51_detail := null;
  begin perform public.email_campaign_schedule(v_x3, now() + interval '1 hour');
  exception when others then
    v_raised := (sqlerrm like 'app_url_not_configured%');
    get stacked diagnostics v_q51_state = returned_sqlstate, v_msg = message_text, v_q51_hint = pg_exception_hint, v_q51_detail = pg_exception_detail;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if not v_raised then fails := fails || coalesce('[X7 a campaign was scheduled, or refused for another reason, with no app address] ', '[email_campaign_sending_regression.sql:270 failure (message had a NULL part)]'); end if;
  if v_q51_state is distinct from 'PT409' or coalesce(v_q51_hint, '') <> '' or coalesce(v_q51_detail, '') <> ''
     or coalesce(v_msg, '') is distinct from 'app_url_not_configured: email links can''t be built yet because the app''s address isn''t set up' then
    fails := fails || coalesce(format('[X7b a manager''s refused schedule is not the plain PT409 refusal: %s, message %s, hint %s, detail %s] ', v_q51_state, v_msg, v_q51_hint, v_q51_detail), '[email_campaign_sending_regression.sql:298 failure (message had a NULL part)]');
  end if;
  select status into v_s from public.email_campaigns where id = v_x3;
  if v_s is distinct from 'draft' then fails := fails || coalesce(format('[X8 a refused schedule left the campaign %s] ', v_s), '[email_campaign_sending_regression.sql:272 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from pgmq.q_transactional_emails where message->>'campaign_id' in (v_x::text, v_x2::text);
  if v_n <> 0 then fails := fails || coalesce(format('[X2 %s messages queued with no app address] ', v_n), '[email_campaign_sending_regression.sql:274 failure (message had a NULL part)]'); end if;
  select status into v_s from public.email_campaigns where id = v_x;
  if v_s is distinct from 'draft' then fails := fails || coalesce(format('[X3 a refused send left the campaign %s] ', v_s), '[email_campaign_sending_regression.sql:276 failure (message had a NULL part)]'); end if;
  perform set_config('app.email_campaign_rpc', 'on', true);
  update public.email_campaigns set scheduled_at = now() - interval '1 minute' where id = v_x2;
  perform set_config('app.email_campaign_rpc', '', true);
  v_j := public.dispatch_due_email_campaigns();
  select status, last_error into v_row from public.email_campaigns where id = v_x2;
  if v_row.status is distinct from 'failed' or v_row.last_error is null or v_row.last_error not like 'app_url_not_configured%' then
    fails := fails || coalesce(format('[X4 a due campaign with no app address was not marked failed: %s] ', v_row), '[email_campaign_sending_regression.sql:283 failure (message had a NULL part)]'); end if;
  if coalesce(v_row.last_error, '') is distinct from 'app_url_not_configured: email links can''t be built yet because the app''s address isn''t set up' then
    fails := fails || coalesce(format('[X4b the failed campaign''s stored error is not the plain message: %s] ', v_row.last_error), '[email_campaign_sending_regression.sql:314 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.email_campaign_recipients where campaign_id in (v_x, v_x2);
  if v_n <> 0 then fails := fails || coalesce(format('[X5 %s recipients recorded with no app address] ', v_n), '[email_campaign_sending_regression.sql:285 failure (message had a NULL part)]'); end if;
  insert into public.app_url_setting (app_url) values ('https://app.example.test');

  -- ─── V: hygiene ───
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef and (p.proname like '%email_campaign%' or p.proname in ('_email_unsubscribe_token', '_email_message_state'))
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_s is not null then fails := fails || coalesce('[V1 definer without search_path: ' || v_s || '] ', '[email_campaign_sending_regression.sql:293 failure (message had a NULL part)]'); end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('email_campaign_save', 'email_campaign_delete', 'email_campaign_send_now', 'email_campaign_schedule',
                       'email_campaign_unschedule', 'email_campaign_send_test', '_email_campaign_dispatch', '_email_campaign_enqueue',
                       '_email_unsubscribe_token', 'dispatch_due_email_campaigns');
  if v_s is not null then fails := fails || coalesce('[V2 writer not VOLATILE: ' || v_s || '] ', '[email_campaign_sending_regression.sql:300 failure (message had a NULL part)]'); end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('_email_campaign_dispatch', '_email_campaign_enqueue', '_email_unsubscribe_token', 'dispatch_due_email_campaigns',
                       '_email_campaign_audience_rows', '_email_campaign_counts', '_email_message_state', '_email_campaign_can_manage')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if v_s is not null then fails := fails || coalesce('[V3 internal callable by users: ' || v_s || '] ', '[email_campaign_sending_regression.sql:307 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.email_campaign_recipients'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || coalesce('[V4 missing auditor write block] ', '[email_campaign_sending_regression.sql:309 failure (message had a NULL part)]'); end if;
  if has_table_privilege('authenticated', 'public.email_campaign_recipients', 'select') then
    fails := fails || coalesce('[V5 recipients table readable directly] ', '[email_campaign_sending_regression.sql:311 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'EMAIL CAMPAIGN SENDING REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'email campaign sending regression: all checks passed';
end $$;

rollback;
