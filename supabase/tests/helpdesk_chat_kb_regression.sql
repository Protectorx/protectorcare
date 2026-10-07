-- Helpdesk, Team Chat and Knowledge Base (20260930050000 / 050100 / 050200).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   H  helpdesk: module gate; a worker / participant / family member raises and sees only their own
--      requests; internal notes never reach the requester (RPC or direct select); only managers of the
--      tenant work the queue; assignees must be this tenant's managers; another tenant's manager and
--      auditors are refused; closed is final; the retired worker_support_tickets table takes no inserts;
--      staff-logged requests reach the person's login; no direct writes
--   C  team chat: module gate; participants / family / auditors / other tenants see no channel,
--      message or DM (RPC or direct select); private channels are members-only; messages are
--      authored as the caller; DMs only between team members of one tenant; no direct writes
--   K  knowledge base: module gate; only managers write; drafts and managers-only articles are hidden
--      from workers; confirmations are per version and a changed published article asks again;
--      participants and other tenants see nothing; no direct writes
--   V  hygiene: SECURITY DEFINER functions pin search_path; writers are VOLATILE; auditor write block
--      on the new tables; anon cannot execute the RPCs

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid;
  v_mgr uuid; v_mgr2 uuid; v_w1 uuid; v_w2 uuid; v_part uuid; v_fam uuid; v_aud uuid; v_mgr_b uuid; v_viewer uuid;
  v_e1 uuid; v_e2 uuid; v_c uuid; v_c_nologin uuid; v_cb uuid; v_fu uuid;
  v_t1 uuid; v_t2 uuid; v_t3 uuid; v_t4 uuid; v_ch_gen uuid; v_ch_priv uuid; v_art uuid; v_art_mgr uuid;
  v_j jsonb; v_n int; v_s text;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('HD A', 'hd-a-' || substr(md5(random()::text),1,8), 'business') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('HD B', 'hd-b-' || substr(md5(random()::text),1,8), 'business') returning id into v_b;
  -- Start with every module under test switched off.
  delete from public.tenant_modules where tenant_id in (v_a, v_b) and module_id in ('helpdesk','discuss','knowledge');

  v_mgr := gen_random_uuid(); v_mgr2 := gen_random_uuid(); v_w1 := gen_random_uuid(); v_w2 := gen_random_uuid();
  v_part := gen_random_uuid(); v_fam := gen_random_uuid(); v_aud := gen_random_uuid(); v_mgr_b := gen_random_uuid(); v_viewer := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'hd-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_mgr2, v_w1, v_w2, v_part, v_fam, v_aud, v_mgr_b, v_viewer]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_a, 'HD Manager'), (v_mgr2, v_a, 'HD Manager Two'), (v_w1, v_a, 'HD Worker One'), (v_w2, v_a, 'HD Worker Two'),
         (v_part, v_a, 'HD Participant'), (v_fam, v_a, 'HD Family'), (v_aud, v_a, 'HD Auditor'), (v_mgr_b, v_b, 'HD Manager B'),
         (v_viewer, v_a, 'HD Viewer')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_mgr2, 'company_admin'), (v_w1, 'employee'), (v_w2, 'employee'), (v_part, 'client'),
         (v_fam, 'family'), (v_aud, 'auditor'), (v_mgr_b, 'manager'), (v_viewer, 'viewer')
  on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_a, v_w1, 'HD Worker One', true) returning id into v_e1;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_a, v_w2, 'HD Worker Two', true) returning id into v_e2;
  insert into public.clients (tenant_id, name, segment, status, user_id) values (v_a, 'HD Client', 'ndis', 'active', v_part) returning id into v_c;
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'HD No Login', 'ndis', 'active') returning id into v_c_nologin;
  insert into public.clients (tenant_id, name, segment, status) values (v_b, 'HD Other Tenant Client', 'ndis', 'active') returning id into v_cb;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id, approval_status, access_scope)
  values (v_a, v_c, 'hd-fam@example.test', 'HD Family', 'Mother', true, v_fam, 'approved', 'care') returning id into v_fu;

  -- ============================================================================================
  -- H: helpdesk
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  -- (A worker's request with the module off goes to the admins/managers instead — owner decision
  -- 1 Oct, pinned in owner_decisions_regression.sql. A participant still needs the module.)
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  begin
    perform public.helpdesk_raise('Invoice question', null, 'billing', 'medium');
    fails := fails || '[H1 participant raised with the module off] ';
  exception when others then if sqlerrm <> 'helpdesk_not_enabled' then fails := fails || '[H1 unexpected: ' || sqlerrm || '] '; end if; end;
  v_j := public.helpdesk_my_tickets();
  if (v_j->>'enabled')::boolean or (v_j->>'can_raise')::boolean then fails := fails || '[H1b participant my_tickets says enabled / can raise while off] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_a, 'helpdesk', true), (v_b, 'helpdesk', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;

  -- H2 worker raises
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_raise('Payslip missing for last week', 'I can''t see it in the app.', 'pay', 'high');
  v_t1 := (v_j->>'id')::uuid;
  if v_j->>'ref' not like 'HD-%' then fails := fails || '[H2 no reference] '; end if;
  begin
    perform public.helpdesk_queue('active', false);
    fails := fails || '[H2b worker read the queue] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[H2b unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    insert into public.helpdesk_tickets (tenant_id, subject, requester_kind) values (v_a, 'Direct insert', 'worker');
    fails := fails || '[H2c direct insert allowed] ';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.worker_support_tickets (tenant_id, submitted_by, employee_id, subject) values (v_a, v_w1, v_e1, 'Old path');
    fails := fails || '[H2d retired worker_support_tickets accepted an insert] ';
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.helpdesk_tickets where id = v_t1 and employee_id = v_e1 and requester_kind = 'worker' and requester_user_id = v_w1;
  if v_n <> 1 then fails := fails || '[H2e ticket not linked to the worker] '; end if;
  select count(*) into v_n from public.notifications where user_id in (v_mgr, v_mgr2) and link = '/helpdesk?ticket=' || v_t1::text;
  if v_n <> 2 then fails := fails || '[H2f managers not notified: ' || v_n || '] '; end if;

  -- H3 participant and family raise (priority forced to medium)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_t2 := (public.helpdesk_raise('Invoice question', 'Why two invoices?', 'billing', 'urgent')->>'id')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  v_t3 := (public.helpdesk_raise('Can''t log in on my tablet', null, 'technical', 'medium')->>'id')::uuid;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.helpdesk_tickets where id = v_t2 and requester_kind = 'participant' and client_id = v_c and priority = 'medium') then
    fails := fails || '[H3 participant ticket wrong] ';
  end if;
  if not exists (select 1 from public.helpdesk_tickets where id = v_t3 and requester_kind = 'family' and client_id = v_c and family_user_id = v_fu) then
    fails := fails || '[H3b family ticket wrong] ';
  end if;

  -- H4 each requester sees only their own
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w2, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.helpdesk_my_tickets()->'tickets') <> 0 then fails := fails || '[H4 worker two sees others'' tickets] '; end if;
  select count(*) into v_n from public.helpdesk_tickets;
  if v_n <> 0 then fails := fails || '[H4b worker two direct-selects tickets: ' || v_n || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.helpdesk_my_tickets()->'tickets') <> 1 then fails := fails || '[H4c participant sees not exactly own] '; end if;

  -- H5 manager works the queue: internal note hidden from requester, public reply reaches them
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_queue('active', false);
  if jsonb_array_length(v_j->'tickets') <> 3 then fails := fails || '[H5 queue count ' || jsonb_array_length(v_j->'tickets') || '] '; end if;
  perform public.helpdesk_post(v_t1, 'Payroll ran late — checking with finance.', true);
  perform public.helpdesk_post(v_t1, 'It will be in the app by tomorrow.', false);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_my_tickets()->'tickets'->0;
  if (v_j->'messages')::text like '%checking with finance%' then fails := fails || '[H5b internal note reached the requester] '; end if;
  if (v_j->'messages')::text not like '%by tomorrow%' then fails := fails || '[H5c public reply missing for the requester] '; end if;
  select count(*) into v_n from public.helpdesk_ticket_messages where is_internal;
  if v_n <> 0 then fails := fails || '[H5d requester direct-selects internal notes] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.helpdesk_tickets where id = v_t1 and first_response_at is not null and assigned_to = v_mgr and status = 'in_progress') then
    fails := fails || '[H5e reply did not set first response / owner / status] ';
  end if;
  if not exists (select 1 from public.notifications where user_id = v_w1 and link = '/worker?tab=tickets') then
    fails := fails || '[H5f requester not notified of the reply] ';
  end if;

  -- H6 assignment rules
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.helpdesk_update(v_t2, null, null, v_w2, false, null);
    fails := fails || '[H6 assigned to a worker] ';
  exception when others then if sqlerrm <> 'invalid_assignee' then fails := fails || '[H6 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.helpdesk_update(v_t2, null, null, v_mgr_b, false, null);
    fails := fails || '[H6b assigned to another tenant''s manager] ';
  exception when others then if sqlerrm <> 'invalid_assignee' then fails := fails || '[H6b unexpected: ' || sqlerrm || '] '; end if; end;
  perform public.helpdesk_update(v_t2, null, null, v_mgr2, false, null);
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.notifications where user_id = v_mgr2 and title = 'Helpdesk request assigned to you') then
    fails := fails || '[H6c assignee not notified] ';
  end if;

  -- H7 other tenant and auditor refused
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin
    perform public.helpdesk_ticket(v_t1);
    fails := fails || '[H7 other tenant read a ticket] ';
  exception when others then if sqlerrm <> 'ticket_not_found' then fails := fails || '[H7 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.helpdesk_post(v_t1, 'hello', false);
    fails := fails || '[H7b other tenant replied] ';
  exception when others then null; end;
  select count(*) into v_n from public.helpdesk_tickets;
  if v_n <> 0 then fails := fails || '[H7c other tenant direct-selects tickets] '; end if;
  if jsonb_array_length(public.helpdesk_queue('all', false)->'tickets') <> 0 then fails := fails || '[H7d other tenant queue not empty] '; end if;
  begin
    perform public.helpdesk_log('Call', null, 'general', 'medium', 'participant', null, v_c, null, 'phone');
    fails := fails || '[H7e logged a ticket for another tenant''s client] ';
  exception when others then if sqlerrm <> 'requester_not_found' then fails := fails || '[H7e unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin
    perform public.helpdesk_queue('active', false);
    fails := fails || '[H7f auditor read the queue] ';
  exception when others then null; end;
  begin
    perform public.helpdesk_raise('Audit', null, 'general', 'medium');
    fails := fails || '[H7g auditor raised a ticket] ';
  exception when others then null; end;

  -- H8 resolve → notify; requester reply reopens; close is final
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.helpdesk_update(v_t1, 'resolved', null, null, false, null);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_reply(v_t1, 'Still not there.');
  if not (v_j->>'reopened')::boolean then fails := fails || '[H8 reply did not reopen] '; end if;
  begin
    perform public.helpdesk_reply(v_t2, 'Not my ticket');
    fails := fails || '[H8b replied to someone else''s ticket] ';
  exception when others then if sqlerrm <> 'ticket_not_found' then fails := fails || '[H8b unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.helpdesk_update(v_t1, 'closed', null, null, false, null);
  begin
    perform public.helpdesk_update(v_t1, 'open', null, null, false, null);
    fails := fails || '[H8c closed ticket reopened by staff] ';
  exception when others then if sqlerrm <> 'ticket_closed' then fails := fails || '[H8c unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  begin
    perform public.helpdesk_reply(v_t1, 'again');
    fails := fails || '[H8d reply on a closed ticket] ';
  exception when others then if sqlerrm <> 'ticket_closed' then fails := fails || '[H8d unexpected: ' || sqlerrm || '] '; end if; end;

  -- H9 staff log for a participant: the participant's login sees it; a client with no login is flagged
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_log('Called about Tuesday visit', 'Wants a later start.', 'care', 'low', 'participant', null, v_c, null, 'phone');
  v_t4 := (v_j->>'id')::uuid;
  if not (v_j->>'requester_can_see')::boolean then fails := fails || '[H9 logged ticket not visible to the participant] '; end if;
  v_j := public.helpdesk_log('Walk-in', null, 'general', 'low', 'participant', null, v_c_nologin, null, 'in_person');
  if (v_j->>'requester_can_see')::boolean then fails := fails || '[H9b no-login client reported as able to see] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.helpdesk_my_tickets()->'tickets') <> 2 then fails := fails || '[H9c participant does not see the logged ticket] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- H10 withdrawn family access cuts access to their requests too
  update public.family_portal_users set revoked_at = now(), is_active = false where id = v_fu;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.helpdesk_my_tickets()->'tickets') <> 0 then fails := fails || '[H10 revoked family still lists requests] '; end if;
  select count(*) into v_n from public.helpdesk_tickets;
  if v_n <> 0 then fails := fails || '[H10b revoked family direct-selects requests] '; end if;
  select count(*) into v_n from public.helpdesk_ticket_messages;
  if v_n <> 0 then fails := fails || '[H10c revoked family direct-selects replies] '; end if;
  begin
    perform public.helpdesk_reply(v_t3, 'still here');
    fails := fails || '[H10d revoked family replied] ';
  exception when others then if sqlerrm <> 'ticket_not_found' then fails := fails || '[H10d unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.helpdesk_raise('New one', null, 'general', 'medium');
    fails := fails || '[H10e revoked family raised a request] ';
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if (public.helpdesk_ticket(v_t3)->>'has_login')::boolean then fails := fails || '[H10f staff told a revoked contact can see replies] '; end if;
  if (public.helpdesk_post(v_t3, 'Following up', false)->>'requester_notified')::boolean then fails := fails || '[H10g revoked contact notified] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- C: team chat
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.chat_overview();
    fails := fails || '[C1 chat with the module off] ';
  exception when others then if sqlerrm <> 'chat_not_enabled' then fails := fails || '[C1 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_a, 'discuss', true), (v_b, 'discuss', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.chat_overview();
  select (c->>'id')::uuid into v_ch_gen from jsonb_array_elements(v_j->'channels') c where (c->>'is_default')::boolean;
  if v_ch_gen is null then fails := fails || '[C2 no #general] '; end if;
  if (v_j->'people')::text like '%HD Participant%' or (v_j->'people')::text like '%HD Family%' or (v_j->'people')::text like '%HD Auditor%'
     or (v_j->'people')::text like '%HD Viewer%' then
    fails := fails || '[C2b non-team people listed] ';
  end if;
  -- private channel: manager + worker one
  v_ch_priv := (public.chat_create_channel('Rostering Leads', 'Leads only', true, array[v_w1, v_part])->>'id')::uuid;
  perform public.chat_post(v_ch_priv, 'Private: roster for next week.');
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  perform public.chat_post(v_ch_gen, 'Hello team');
  if jsonb_array_length(public.chat_messages(v_ch_priv, null, 50)) <> 1 then fails := fails || '[C3 added member can''t read the private channel] '; end if;
  begin
    insert into public.channel_messages (channel_id, tenant_id, author_id, body) values (v_ch_gen, v_a, v_mgr, 'spoofed');
    fails := fails || '[C3b direct insert (spoofed author) allowed] ';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w2, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.channel_messages where channel_id = v_ch_priv;
  if v_n <> 0 then fails := fails || '[C4 non-member reads the private channel] '; end if;
  select count(*) into v_n from public.channels where id = v_ch_priv;
  if v_n <> 0 then fails := fails || '[C4b non-member sees the private channel] '; end if;
  begin
    perform public.chat_messages(v_ch_priv, null, 50);
    fails := fails || '[C4c non-member read private messages by RPC] ';
  exception when others then if sqlerrm <> 'channel_not_found' then fails := fails || '[C4c unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.chat_post(v_ch_priv, 'let me in');
    fails := fails || '[C4d non-member posted in a private channel] ';
  exception when others then null; end;
  begin
    perform public.chat_join(v_ch_priv);
    fails := fails || '[C4e non-member joined a private channel] ';
  exception when others then null; end;
  begin
    perform public.chat_add_members(v_ch_priv, array[v_w2]);
    fails := fails || '[C4f non-member added themselves to a private channel] ';
  exception when others then null; end;
  if jsonb_array_length(public.chat_messages(v_ch_gen, null, 50)) <> 1 then fails := fails || '[C4g team member can''t read #general] '; end if;

  -- participant / family / auditor / viewer see nothing
  foreach v_s in array array[v_part::text, v_fam::text, v_aud::text, v_viewer::text] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_s, 'role', 'authenticated')::text, true);
    begin
      perform public.chat_overview();
      fails := fails || '[C5 non-team ' || v_s || ' opened chat] ';
    exception when others then null; end;
    select count(*) into v_n from public.channel_messages;
    if v_n <> 0 then fails := fails || '[C5b non-team reads channel messages] '; end if;
    select count(*) into v_n from public.channels;
    if v_n <> 0 then fails := fails || '[C5c non-team sees channels] '; end if;
    select count(*) into v_n from public.channel_members;
    if v_n <> 0 then fails := fails || '[C5d non-team sees channel members] '; end if;
  end loop;
  perform set_config('role', 'postgres', true); reset role;
  if exists (select 1 from public.channel_members where channel_id = v_ch_priv and user_id = v_part) then
    fails := fails || '[C5e participant was added to a team channel] ';
  end if;

  -- DMs
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  perform public.chat_dm_send(v_mgr, 'Can I swap Friday?');
  begin
    perform public.chat_dm_send(v_part, 'hi');
    fails := fails || '[C6 DM to a participant] ';
  exception when others then if sqlerrm <> 'person_not_found' then fails := fails || '[C6 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.chat_dm_send(v_mgr_b, 'hi');
    fails := fails || '[C6b DM across tenants] ';
  exception when others then if sqlerrm <> 'person_not_found' then fails := fails || '[C6b unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    insert into public.direct_messages (tenant_id, sender_id, recipient_id, body) values (v_a, v_w1, v_mgr_b, 'direct');
    fails := fails || '[C6c direct DM insert allowed] ';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w2, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.direct_messages;
  if v_n <> 0 then fails := fails || '[C6d third party reads a DM] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.chat_dm_thread(v_w1, null, 50)) <> 1 then fails := fails || '[C6e recipient can''t read the DM] '; end if;
  if (public.chat_dm_mark_read(v_w1)->>'marked')::int <> 1 then fails := fails || '[C6f mark read] '; end if;

  -- other tenant
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.channels where tenant_id = v_a;
  if v_n <> 0 then fails := fails || '[C7 other tenant sees channels] '; end if;
  begin
    perform public.chat_messages(v_ch_gen, null, 50);
    fails := fails || '[C7b other tenant read #general] ';
  exception when others then null; end;
  begin
    perform public.chat_post(v_ch_gen, 'x');
    fails := fails || '[C7c other tenant posted] ';
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- K: knowledge base
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.kb_library();
    fails := fails || '[K1 KB with the module off] ';
  exception when others then if sqlerrm <> 'knowledge_not_enabled' then fails := fails || '[K1 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_a, 'knowledge', true), (v_b, 'knowledge', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  begin
    perform public.kb_save(null, 'Worker wrote this', 'body', 'General', 'team', false);
    fails := fails || '[K2 worker wrote an article] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[K2 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_art := (public.kb_save(null, 'Medication handling', 'Always check the chart first.', 'Medication', 'team', true)->>'id')::uuid;
  v_art_mgr := (public.kb_save(null, 'Disciplinary process', 'Managers only.', 'HR', 'managers', false)->>'id')::uuid;
  perform public.kb_set_status(v_art_mgr, 'published');
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.kb_library()->'articles') <> 0 then fails := fails || '[K3 worker sees a draft or a managers-only article] '; end if;
  select count(*) into v_n from public.kb_articles;
  if v_n <> 0 then fails := fails || '[K3b worker direct-selects hidden articles] '; end if;
  begin
    perform public.kb_acknowledge(v_art);
    fails := fails || '[K3c confirmed a draft] ';
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.kb_set_status(v_art, 'published');
  if (v_j->>'notified')::int < 2 then fails := fails || '[K4 readers not asked to confirm: ' || (v_j->>'notified') || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_j := public.kb_library();
  if jsonb_array_length(v_j->'articles') <> 1 then fails := fails || '[K4b worker does not see exactly the published team article] '; end if;
  perform public.kb_acknowledge(v_art);
  if (public.kb_library()->'articles'->0->>'my_ack_at') is null then fails := fails || '[K4c confirmation not recorded] '; end if;
  begin
    insert into public.kb_acknowledgements (tenant_id, article_id, version, user_id) values (v_a, v_art, 1, v_w2);
    fails := fails || '[K4d direct confirmation insert for someone else] ';
  exception when insufficient_privilege then null; end;
  begin
    perform public.kb_ack_report(v_art);
    fails := fails || '[K4e worker read the confirmation report] ';
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.kb_ack_report(v_art);
  select count(*) into v_n from jsonb_array_elements(v_j->'people') p where p->>'acknowledged_at' is not null;
  if v_n <> 1 then fails := fails || '[K5 report confirmations ' || v_n || '] '; end if;
  if (v_j->'people')::text like '%HD Participant%' then fails := fails || '[K5b participant counted as a reader] '; end if;
  -- K6 editing a published article asks again
  v_j := public.kb_save(v_art, 'Medication handling', 'Always check the chart first. Then sign.', 'Medication', 'team', true);
  if (v_j->>'version')::int <> 2 then fails := fails || '[K6 version not bumped] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  if (public.kb_library()->'articles'->0->>'my_ack_at') is not null then fails := fails || '[K6b old confirmation counted for the new version] '; end if;
  -- viewers read; participants, family, auditors and other tenants don't
  perform set_config('request.jwt.claims', json_build_object('sub', v_viewer, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.kb_library()->'articles') <> 1 then fails := fails || '[K7 viewer can''t read the published article] '; end if;
  foreach v_s in array array[v_part::text, v_fam::text, v_aud::text, v_mgr_b::text] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_s, 'role', 'authenticated')::text, true);
    select count(*) into v_n from public.kb_articles where tenant_id = v_a;
    if v_n <> 0 then fails := fails || '[K7b ' || v_s || ' reads tenant A articles] '; end if;
    if v_s <> v_mgr_b::text then
      begin
        perform public.kb_library();
        fails := fails || '[K7c ' || v_s || ' opened the library] ';
      exception when others then null; end;
    end if;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin
    perform public.kb_set_status(v_art, 'archived');
    fails := fails || '[K7d other tenant archived an article] ';
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- V: hygiene
  -- ============================================================================================
  select string_agg(p.proname, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and (p.proname like 'helpdesk\_%' or p.proname like '\_helpdesk\_%' or p.proname like 'chat\_%' or p.proname like '\_chat\_%'
          or p.proname like 'kb\_%' or p.proname like '\_kb\_%')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%');
  if v_s is not null then fails := fails || '[V1 search_path not pinned: ' || v_s || '] '; end if;
  select string_agg(p.proname, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('helpdesk_raise', 'helpdesk_reply', 'helpdesk_update', 'helpdesk_post', 'helpdesk_log',
                       'chat_overview', 'chat_create_channel', 'chat_join', 'chat_leave', 'chat_add_members', 'chat_archive_channel',
                       'chat_post', 'chat_mark_read', 'chat_dm_send', 'chat_dm_mark_read',
                       'kb_save', 'kb_set_status', 'kb_acknowledge', '_kb_notify_readers');
  if v_s is not null then fails := fails || '[V2 writer not VOLATILE: ' || v_s || '] '; end if;
  select string_agg(t, ', ') into v_s
    from unnest(array['helpdesk_tickets', 'helpdesk_ticket_messages', 'kb_articles', 'kb_acknowledgements']) t
   where not exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and tgname = 'trg_auditor_read_only');
  if v_s is not null then fails := fails || '[V3 missing auditor write block: ' || v_s || '] '; end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and (p.proname like 'helpdesk\_%' or p.proname like 'chat\_%' or p.proname like 'kb\_%' or p.proname like '\_helpdesk\_%'
          or p.proname like '\_chat\_%' or p.proname like '\_kb\_%')
     and has_function_privilege('anon', p.oid, 'execute');
  if v_s is not null then fails := fails || '[V4 anon can execute: ' || v_s || '] '; end if;

  if fails <> '' then
    raise exception 'HELPDESK / CHAT / KB REGRESSION FAILED: %', fails;
  end if;
  raise notice 'helpdesk / chat / kb regression: all checks passed';
end $$;

rollback;
