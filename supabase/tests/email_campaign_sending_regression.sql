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
  v_c1 uuid; v_c2 uuid; v_sms uuid; v_empty uuid; v_sched uuid; v_sched2 uuid;
  v_j jsonb; v_n int; v_s text; v_raised boolean; v_msg text; v_tok text; v_row record;
begin
  insert into public.tenants (name, slug, plan) values ('ECS <A> & Co', 'ecs-a-' || substr(md5(random()::text),1,8), 'starter') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('ECS B', 'ecs-b-' || substr(md5(random()::text),1,8), 'starter') returning id into v_b;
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
  if not v_raised then fails := fails || '[A1 an employee created a campaign] '; end if;
  v_raised := false;
  begin perform public.email_campaign_audience(array['clients']); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || '[A2 an employee read the audience] '; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.email_campaign_save(null, 'Auditor campaign', 's', '<p>x</p>', array['clients']);
  exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || '[A3 an auditor created a campaign] '; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_c1 := public.email_campaign_save(null, 'Spring update', 'Spring news', '<p>Hello from us</p>', array['clients', 'partners', 'leads']);
  begin
    insert into public.email_campaigns (tenant_id, name, status, sent_count) values (v_a, 'Forged', 'sent', 99);
    fails := fails || '[A4 a direct insert forged a sent campaign] ';
  exception when insufficient_privilege then null; end;
  begin
    update public.email_campaigns set status = 'sent' where id = v_c1;
    fails := fails || '[A5 a direct update forged send state] ';
  exception when insufficient_privilege then null; end;
  -- A plain draft (the SMS page's path) still works.
  insert into public.email_campaigns (tenant_id, name, subject, body_html) values (v_a, '[SMS] Reminder', 'all_participants', 'Hi') returning id into v_sms;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_b, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.email_campaigns where tenant_id = v_a;
  if v_n <> 0 then fails := fails || '[A6 another tenant''s admin read tenant A campaigns] '; end if;
  v_raised := false;
  begin perform public.email_campaign_send_now(v_c1); exception when no_data_found then v_raised := true; end;
  if not v_raised then fails := fails || '[A7 another tenant''s admin could send tenant A''s campaign] '; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.email_campaigns where tenant_id = v_a;
  if v_n <> 0 then fails := fails || '[A8 an employee read campaigns] '; end if;

  -- ─── U: audience ───
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.email_campaign_audience(array['clients', 'partners', 'leads']);
  -- unique: one, two, shared, three, supp, unsub, four = 7; suppressed: supp + unsub = 2; deliverable 5
  if (v_j->>'unique')::int <> 7 then fails := fails || format('[U1 unique audience should be 7: %s] ', v_j); end if;
  if (v_j->>'suppressed')::int <> 2 then fails := fails || format('[U2 suppressed should be 2: %s] ', v_j); end if;
  if (v_j->>'deliverable')::int <> 5 then fails := fails || format('[U3 deliverable should be 5: %s] ', v_j); end if;
  v_j := public.email_campaign_audience(array['clients']);
  if (v_j->>'unique')::int <> 3 then fails := fails || format('[U4 active clients with valid email should be 3: %s] ', v_j); end if;
  v_raised := false;
  begin perform public.email_campaign_audience(array['workers']); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || '[U5 an unknown audience was accepted] '; end if;

  -- ─── S: send now (as the manager) ───
  v_empty := public.email_campaign_save(null, 'No subject', null, '<p>x</p>', array['clients']);
  v_raised := false;
  begin perform public.email_campaign_send_now(v_empty); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || '[S1 a campaign with no subject was sent] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.email_campaign_recipients where campaign_id = v_empty;
  if v_n <> 0 then fails := fails || '[S2 a refused send left recipients] '; end if;
  perform set_config('role', 'authenticated', true);

  v_j := public.email_campaign_send_now(v_c1);
  if (v_j->>'queued')::int <> 5 or (v_j->>'suppressed')::int <> 2 then fails := fails || format('[S3 send result %s] ', v_j); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from pgmq.q_transactional_emails where message->>'campaign_id' = v_c1::text;
  if v_n <> 5 then fails := fails || format('[S4 expected 5 queued messages, got %s] ', v_n); end if;
  select count(*) into v_n from pgmq.q_transactional_emails
   where message->>'campaign_id' = v_c1::text
     and (message->>'email_category' <> 'crm' or message->>'tenant_id' <> v_a::text or message->>'unsubscribe_token' is null);
  if v_n <> 0 then fails := fails || '[S5 a queued message lacks crm category / tenant / unsubscribe token] '; end if;
  select message->>'unsubscribe_token', message->>'html' into v_tok, v_s from pgmq.q_transactional_emails
   where message->>'campaign_id' = v_c1::text and message->>'to' = 'two@ecs.test';
  if v_tok is null then fails := fails || '[S6 the trimmed / lower-cased client address was not queued] ';
  else
    if v_tok <> (select token from public.email_unsubscribe_tokens where email = 'two@ecs.test') then
      fails := fails || '[S7 queued token is not the address''s unsubscribe token] '; end if;
    if position('https://prtcas.com.au/unsubscribe?token=' || v_tok in v_s) = 0 then fails := fails || '[S8 no unsubscribe link in the body] '; end if;
    if position('ECS &lt;A&gt; &amp; Co' in v_s) = 0 then fails := fails || '[S9 sender organisation not named (escaped) in the footer] '; end if;
  end if;
  select count(*) into v_n from pgmq.q_transactional_emails
   where message->>'campaign_id' = v_c1::text and message->>'to' in ('supp@ecs.test', 'unsub@ecs.test', 'b-client@ecs.test', 'inactive@ecs.test', 'deleted@ecs.test');
  if v_n <> 0 then fails := fails || '[S10 a suppressed / other-tenant / inactive / deleted address was queued] '; end if;
  select count(*) into v_n from public.email_send_log l join public.email_campaign_recipients x on x.message_id = l.message_id
   where x.campaign_id = v_c1 and l.status = 'pending' and l.tenant_id = v_a;
  if v_n <> 5 then fails := fails || format('[S11 expected 5 pending log rows, got %s] ', v_n); end if;
  select count(*) into v_n from public.email_campaign_recipients where campaign_id = v_c1 and outcome = 'suppressed';
  if v_n <> 2 then fails := fails || '[S12 suppressed addresses not logged as skipped] '; end if;
  select * into v_row from public.email_campaigns where id = v_c1;
  if v_row.status <> 'sent' or v_row.recipient_count <> 5 or v_row.suppressed_count <> 2 or v_row.sent_by <> v_mgr then
    fails := fails || format('[S13 campaign row not updated: %s %s %s] ', v_row.status, v_row.recipient_count, v_row.suppressed_count); end if;
  if not exists (select 1 from public.audit_logs where entity_id = v_c1 and action = 'email_campaign_sent' and user_id = v_mgr) then
    fails := fails || '[S14 no audit row for the send] '; end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.email_campaign_send_now(v_c1); exception when object_not_in_prerequisite_state then v_raised := true; end;
  if not v_raised then fails := fails || '[S15 a sent campaign was sent again] '; end if;
  v_raised := false;
  begin perform public.email_campaign_save(v_c1, 'Edited', 'x', 'y', array['clients']); exception when object_not_in_prerequisite_state then v_raised := true; end;
  if not v_raised then fails := fails || '[S16 a sent campaign was edited] '; end if;
  begin
    update public.email_campaigns set body_html = 'changed' where id = v_c1;
    fails := fails || '[S17 a sent campaign body was edited directly] ';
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
  if (v_j->'counts'->>'sent')::int <> 1 or (v_j->'counts'->>'bounced')::int <> 1 or (v_j->'counts'->>'held')::int <> 1
     or (v_j->'counts'->>'failed')::int <> 1 or (v_j->'counts'->>'pending')::int <> 1 or (v_j->'counts'->>'skipped_suppressed')::int <> 2 then
    fails := fails || format('[D1 delivery counts wrong: %s] ', v_j->'counts'); end if;
  if jsonb_array_length(v_j->'recipients') <> 7 then fails := fails || '[D2 report should list 7 recipients] '; end if;
  v_j := public.email_campaign_list();
  if jsonb_array_length(v_j) <> 2 then fails := fails || format('[M1 list should show 2 email campaigns (no SMS): %s] ', jsonb_array_length(v_j)); end if;

  -- ─── M: SMS drafts never go out as email ───
  v_raised := false;
  begin perform public.email_campaign_send_now(v_sms); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || '[M2 an SMS draft was sent as email] '; end if;

  -- ─── T: test send ───
  v_c2 := public.email_campaign_save(null, 'Test me', 'Winter', '<p>Brr</p>', array['partners']);
  v_j := public.email_campaign_send_test(v_c2);
  if v_j->>'to' <> v_admin_email then fails := fails || format('[T1 test went to %s, not the caller] ', v_j->>'to'); end if;
  v_raised := false;
  begin perform public.email_campaign_send_test(v_c2); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || '[T2 test sends are not rate limited] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from pgmq.q_transactional_emails where message->>'campaign_id' = v_c2::text and message->>'subject' = '[Test] Winter';
  if v_n <> 1 then fails := fails || '[T3 test message not queued with [Test] subject] '; end if;
  select status into v_s from public.email_campaigns where id = v_c2;
  if v_s <> 'draft' then fails := fails || '[T4 a test send changed the campaign status] '; end if;

  -- ─── C: schedule ───
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.email_campaign_schedule(v_c2, now() + interval '1 minute'); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || '[C1 a schedule 1 minute ahead was accepted] '; end if;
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
  if (v_j->>'sent')::int <> 1 or (v_j->>'failed')::int <> 1 then fails := fails || format('[C2 dispatch result %s] ', v_j); end if;
  select status into v_s from public.email_campaigns where id = v_c2;
  if v_s <> 'sent' then fails := fails || '[C3 due campaign not sent] '; end if;
  select count(*) into v_n from public.email_campaign_recipients where campaign_id = v_c2 and not is_test and outcome = 'queued';
  if v_n <> 2 then fails := fails || format('[C4 scheduled campaign should reach 2 partners, reached %s] ', v_n); end if;
  select status, last_error into v_row from public.email_campaigns where id = v_sched2;
  if v_row.status <> 'failed' or v_row.last_error not like 'not_authorised%' then fails := fails || format('[C5 lost-role schedule not failed: %s] ', v_row); end if;
  select count(*) into v_n from public.email_campaign_recipients where campaign_id = v_sched2;
  if v_n <> 0 then fails := fails || '[C6 a failed scheduled campaign queued mail] '; end if;

  -- ─── V: hygiene ───
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef and (p.proname like '%email_campaign%' or p.proname in ('_email_unsubscribe_token', '_email_message_state'))
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_s is not null then fails := fails || '[V1 definer without search_path: ' || v_s || '] '; end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('email_campaign_save', 'email_campaign_delete', 'email_campaign_send_now', 'email_campaign_schedule',
                       'email_campaign_unschedule', 'email_campaign_send_test', '_email_campaign_dispatch', '_email_campaign_enqueue',
                       '_email_unsubscribe_token', 'dispatch_due_email_campaigns');
  if v_s is not null then fails := fails || '[V2 writer not VOLATILE: ' || v_s || '] '; end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('_email_campaign_dispatch', '_email_campaign_enqueue', '_email_unsubscribe_token', 'dispatch_due_email_campaigns',
                       '_email_campaign_audience_rows', '_email_campaign_counts', '_email_message_state', '_email_campaign_can_manage')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if v_s is not null then fails := fails || '[V3 internal callable by users: ' || v_s || '] '; end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.email_campaign_recipients'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || '[V4 missing auditor write block] '; end if;
  if has_table_privilege('authenticated', 'public.email_campaign_recipients', 'select') then
    fails := fails || '[V5 recipients table readable directly] '; end if;

  if fails <> '' then
    raise exception 'EMAIL CAMPAIGN SENDING REGRESSION FAILED: %', fails;
  end if;
  raise notice 'email campaign sending regression: all checks passed';
end $$;

rollback;
