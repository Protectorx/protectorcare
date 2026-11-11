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
    fails := fails || coalesce('[H1 participant raised with the module off] ', '[helpdesk_chat_kb_regression.sql:67 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'helpdesk_not_enabled' then fails := fails || coalesce('[H1 unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:68 failure (message had a NULL part)]'); end if; end;
  v_j := public.helpdesk_my_tickets();
  if coalesce((v_j->>'enabled')::boolean, true) or coalesce((v_j->>'can_raise')::boolean, true) then fails := fails || coalesce('[H1b participant my_tickets says enabled / can raise while off] ', '[helpdesk_chat_kb_regression.sql:70 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_a, 'helpdesk', true), (v_b, 'helpdesk', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;

  -- H2 worker raises
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_raise('Payslip missing for last week', 'I can''t see it in the app.', 'pay', 'high');
  v_t1 := (v_j->>'id')::uuid;
  if coalesce(v_j->>'ref', '') not like 'HD-%' then fails := fails || coalesce('[H2 no reference] ', '[helpdesk_chat_kb_regression.sql:80 failure (message had a NULL part)]'); end if;
  begin
    perform public.helpdesk_queue('active', false);
    fails := fails || coalesce('[H2b worker read the queue] ', '[helpdesk_chat_kb_regression.sql:83 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[H2b unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:84 failure (message had a NULL part)]'); end if; end;
  begin
    insert into public.helpdesk_tickets (tenant_id, subject, requester_kind) values (v_a, 'Direct insert', 'worker');
    fails := fails || coalesce('[H2c direct insert allowed] ', '[helpdesk_chat_kb_regression.sql:87 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.worker_support_tickets (tenant_id, submitted_by, employee_id, subject) values (v_a, v_w1, v_e1, 'Old path');
    fails := fails || coalesce('[H2d retired worker_support_tickets accepted an insert] ', '[helpdesk_chat_kb_regression.sql:91 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.helpdesk_tickets where id = v_t1 and employee_id = v_e1 and requester_kind = 'worker' and requester_user_id = v_w1;
  if v_n <> 1 then fails := fails || coalesce('[H2e ticket not linked to the worker] ', '[helpdesk_chat_kb_regression.sql:95 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id in (v_mgr, v_mgr2) and link = '/helpdesk?ticket=' || v_t1::text;
  if v_n <> 2 then fails := fails || coalesce('[H2f managers not notified: ' || v_n || '] ', '[helpdesk_chat_kb_regression.sql:97 failure (message had a NULL part)]'); end if;

  -- H3 participant and family raise (priority forced to medium)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_t2 := (public.helpdesk_raise('Invoice question', 'Why two invoices?', 'billing', 'urgent')->>'id')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  v_t3 := (public.helpdesk_raise('Can''t log in on my tablet', null, 'technical', 'medium')->>'id')::uuid;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.helpdesk_tickets where id = v_t2 and requester_kind = 'participant' and client_id = v_c and priority = 'medium') then
    fails := fails || coalesce('[H3 participant ticket wrong] ', '[helpdesk_chat_kb_regression.sql:107 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.helpdesk_tickets where id = v_t3 and requester_kind = 'family' and client_id = v_c and family_user_id = v_fu) then
    fails := fails || coalesce('[H3b family ticket wrong] ', '[helpdesk_chat_kb_regression.sql:110 failure (message had a NULL part)]');
  end if;

  -- H4 each requester sees only their own
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w2, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.helpdesk_my_tickets()->'tickets') is distinct from 0 then fails := fails || coalesce('[H4 worker two sees others'' tickets] ', '[helpdesk_chat_kb_regression.sql:116 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.helpdesk_tickets;
  if v_n <> 0 then fails := fails || coalesce('[H4b worker two direct-selects tickets: ' || v_n || '] ', '[helpdesk_chat_kb_regression.sql:118 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.helpdesk_my_tickets()->'tickets') is distinct from 1 then fails := fails || coalesce('[H4c participant sees not exactly own] ', '[helpdesk_chat_kb_regression.sql:120 failure (message had a NULL part)]'); end if;

  -- H5 manager works the queue: internal note hidden from requester, public reply reaches them
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_queue('active', false);
  if jsonb_array_length(v_j->'tickets') is distinct from 3 then fails := fails || coalesce('[H5 queue count ' || jsonb_array_length(v_j->'tickets') || '] ', '[helpdesk_chat_kb_regression.sql:125 failure (message had a NULL part)]'); end if;
  perform public.helpdesk_post(v_t1, 'Payroll ran late — checking with finance.', true);
  perform public.helpdesk_post(v_t1, 'It will be in the app by tomorrow.', false);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_my_tickets()->'tickets'->0;
  if (v_j->'messages')::text like '%checking with finance%' then fails := fails || coalesce('[H5b internal note reached the requester] ', '[helpdesk_chat_kb_regression.sql:130 failure (message had a NULL part)]'); end if;
  if coalesce((v_j->'messages')::text, '') not like '%by tomorrow%' then fails := fails || coalesce('[H5c public reply missing for the requester] ', '[helpdesk_chat_kb_regression.sql:131 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.helpdesk_ticket_messages where is_internal;
  if v_n <> 0 then fails := fails || coalesce('[H5d requester direct-selects internal notes] ', '[helpdesk_chat_kb_regression.sql:133 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.helpdesk_tickets where id = v_t1 and first_response_at is not null and assigned_to = v_mgr and status = 'in_progress') then
    fails := fails || coalesce('[H5e reply did not set first response / owner / status] ', '[helpdesk_chat_kb_regression.sql:136 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.notifications where user_id = v_w1 and link = '/worker?tab=tickets') then
    fails := fails || coalesce('[H5f requester not notified of the reply] ', '[helpdesk_chat_kb_regression.sql:139 failure (message had a NULL part)]');
  end if;

  -- H6 assignment rules
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.helpdesk_update(v_t2, null, null, v_w2, false, null);
    fails := fails || coalesce('[H6 assigned to a worker] ', '[helpdesk_chat_kb_regression.sql:147 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_assignee' then fails := fails || coalesce('[H6 unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:148 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.helpdesk_update(v_t2, null, null, v_mgr_b, false, null);
    fails := fails || coalesce('[H6b assigned to another tenant''s manager] ', '[helpdesk_chat_kb_regression.sql:151 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_assignee' then fails := fails || coalesce('[H6b unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:152 failure (message had a NULL part)]'); end if; end;
  perform public.helpdesk_update(v_t2, null, null, v_mgr2, false, null);
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.notifications where user_id = v_mgr2 and title = 'Helpdesk request assigned to you') then
    fails := fails || coalesce('[H6c assignee not notified] ', '[helpdesk_chat_kb_regression.sql:156 failure (message had a NULL part)]');
  end if;

  -- H7 other tenant and auditor refused
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin
    perform public.helpdesk_ticket(v_t1);
    fails := fails || coalesce('[H7 other tenant read a ticket] ', '[helpdesk_chat_kb_regression.sql:164 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'ticket_not_found' then fails := fails || coalesce('[H7 unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:165 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.helpdesk_post(v_t1, 'hello', false);
    fails := fails || coalesce('[H7b other tenant replied] ', '[helpdesk_chat_kb_regression.sql:168 failure (message had a NULL part)]');
  exception when others then null; end;
  select count(*) into v_n from public.helpdesk_tickets;
  if v_n <> 0 then fails := fails || coalesce('[H7c other tenant direct-selects tickets] ', '[helpdesk_chat_kb_regression.sql:171 failure (message had a NULL part)]'); end if;
  if jsonb_array_length(public.helpdesk_queue('all', false)->'tickets') is distinct from 0 then fails := fails || coalesce('[H7d other tenant queue not empty] ', '[helpdesk_chat_kb_regression.sql:172 failure (message had a NULL part)]'); end if;
  begin
    perform public.helpdesk_log('Call', null, 'general', 'medium', 'participant', null, v_c, null, 'phone');
    fails := fails || coalesce('[H7e logged a ticket for another tenant''s client] ', '[helpdesk_chat_kb_regression.sql:175 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'requester_not_found' then fails := fails || coalesce('[H7e unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:176 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin
    perform public.helpdesk_queue('active', false);
    fails := fails || coalesce('[H7f auditor read the queue] ', '[helpdesk_chat_kb_regression.sql:180 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    perform public.helpdesk_raise('Audit', null, 'general', 'medium');
    fails := fails || coalesce('[H7g auditor raised a ticket] ', '[helpdesk_chat_kb_regression.sql:184 failure (message had a NULL part)]');
  exception when others then null; end;

  -- H8 resolve → notify; requester reply reopens; close is final
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.helpdesk_update(v_t1, 'resolved', null, null, false, null);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_reply(v_t1, 'Still not there.');
  if not coalesce((v_j->>'reopened')::boolean, false) then fails := fails || coalesce('[H8 reply did not reopen] ', '[helpdesk_chat_kb_regression.sql:192 failure (message had a NULL part)]'); end if;
  begin
    perform public.helpdesk_reply(v_t2, 'Not my ticket');
    fails := fails || coalesce('[H8b replied to someone else''s ticket] ', '[helpdesk_chat_kb_regression.sql:195 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'ticket_not_found' then fails := fails || coalesce('[H8b unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:196 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.helpdesk_update(v_t1, 'closed', null, null, false, null);
  begin
    perform public.helpdesk_update(v_t1, 'open', null, null, false, null);
    fails := fails || coalesce('[H8c closed ticket reopened by staff] ', '[helpdesk_chat_kb_regression.sql:201 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'ticket_closed' then fails := fails || coalesce('[H8c unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:202 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  begin
    perform public.helpdesk_reply(v_t1, 'again');
    fails := fails || coalesce('[H8d reply on a closed ticket] ', '[helpdesk_chat_kb_regression.sql:206 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'ticket_closed' then fails := fails || coalesce('[H8d unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:207 failure (message had a NULL part)]'); end if; end;

  -- H9 staff log for a participant: the participant's login sees it; a client with no login is flagged
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_log('Called about Tuesday visit', 'Wants a later start.', 'care', 'low', 'participant', null, v_c, null, 'phone');
  v_t4 := (v_j->>'id')::uuid;
  if not coalesce((v_j->>'requester_can_see')::boolean, false) then fails := fails || coalesce('[H9 logged ticket not visible to the participant] ', '[helpdesk_chat_kb_regression.sql:213 failure (message had a NULL part)]'); end if;
  v_j := public.helpdesk_log('Walk-in', null, 'general', 'low', 'participant', null, v_c_nologin, null, 'in_person');
  if coalesce((v_j->>'requester_can_see')::boolean, true) then fails := fails || coalesce('[H9b no-login client reported as able to see] ', '[helpdesk_chat_kb_regression.sql:215 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.helpdesk_my_tickets()->'tickets') is distinct from 2 then fails := fails || coalesce('[H9c participant does not see the logged ticket] ', '[helpdesk_chat_kb_regression.sql:217 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- H10 withdrawn family access cuts access to their requests too
  update public.family_portal_users set revoked_at = now(), is_active = false where id = v_fu;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.helpdesk_my_tickets()->'tickets') is distinct from 0 then fails := fails || coalesce('[H10 revoked family still lists requests] ', '[helpdesk_chat_kb_regression.sql:224 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.helpdesk_tickets;
  if v_n <> 0 then fails := fails || coalesce('[H10b revoked family direct-selects requests] ', '[helpdesk_chat_kb_regression.sql:226 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.helpdesk_ticket_messages;
  if v_n <> 0 then fails := fails || coalesce('[H10c revoked family direct-selects replies] ', '[helpdesk_chat_kb_regression.sql:228 failure (message had a NULL part)]'); end if;
  begin
    perform public.helpdesk_reply(v_t3, 'still here');
    fails := fails || coalesce('[H10d revoked family replied] ', '[helpdesk_chat_kb_regression.sql:231 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'ticket_not_found' then fails := fails || coalesce('[H10d unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:232 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.helpdesk_raise('New one', null, 'general', 'medium');
    fails := fails || coalesce('[H10e revoked family raised a request] ', '[helpdesk_chat_kb_regression.sql:235 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if coalesce((public.helpdesk_ticket(v_t3)->>'has_login')::boolean, true) then fails := fails || coalesce('[H10f staff told a revoked contact can see replies] ', '[helpdesk_chat_kb_regression.sql:238 failure (message had a NULL part)]'); end if;
  if coalesce((public.helpdesk_post(v_t3, 'Following up', false)->>'requester_notified')::boolean, true) then fails := fails || coalesce('[H10g revoked contact notified] ', '[helpdesk_chat_kb_regression.sql:239 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- C: team chat
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.chat_overview();
    fails := fails || coalesce('[C1 chat with the module off] ', '[helpdesk_chat_kb_regression.sql:249 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'chat_not_enabled' then fails := fails || coalesce('[C1 unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:250 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_a, 'discuss', true), (v_b, 'discuss', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.chat_overview();
  select (c->>'id')::uuid into v_ch_gen from jsonb_array_elements(v_j->'channels') c where (c->>'is_default')::boolean;
  if v_ch_gen is null then fails := fails || coalesce('[C2 no #general] ', '[helpdesk_chat_kb_regression.sql:259 failure (message had a NULL part)]'); end if;
  if (v_j->'people')::text like '%HD Participant%' or (v_j->'people')::text like '%HD Family%' or (v_j->'people')::text like '%HD Auditor%'
     or (v_j->'people')::text like '%HD Viewer%' then
    fails := fails || coalesce('[C2b non-team people listed] ', '[helpdesk_chat_kb_regression.sql:262 failure (message had a NULL part)]');
  end if;
  -- private channel: manager + worker one
  v_ch_priv := (public.chat_create_channel('Rostering Leads', 'Leads only', true, array[v_w1, v_part])->>'id')::uuid;
  perform public.chat_post(v_ch_priv, 'Private: roster for next week.');
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  perform public.chat_post(v_ch_gen, 'Hello team');
  if jsonb_array_length(public.chat_messages(v_ch_priv, null, 50)) is distinct from 1 then fails := fails || coalesce('[C3 added member can''t read the private channel] ', '[helpdesk_chat_kb_regression.sql:269 failure (message had a NULL part)]'); end if;
  begin
    insert into public.channel_messages (channel_id, tenant_id, author_id, body) values (v_ch_gen, v_a, v_mgr, 'spoofed');
    fails := fails || coalesce('[C3b direct insert (spoofed author) allowed] ', '[helpdesk_chat_kb_regression.sql:272 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w2, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.channel_messages where channel_id = v_ch_priv;
  if v_n <> 0 then fails := fails || coalesce('[C4 non-member reads the private channel] ', '[helpdesk_chat_kb_regression.sql:276 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.channels where id = v_ch_priv;
  if v_n <> 0 then fails := fails || coalesce('[C4b non-member sees the private channel] ', '[helpdesk_chat_kb_regression.sql:278 failure (message had a NULL part)]'); end if;
  begin
    perform public.chat_messages(v_ch_priv, null, 50);
    fails := fails || coalesce('[C4c non-member read private messages by RPC] ', '[helpdesk_chat_kb_regression.sql:281 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'channel_not_found' then fails := fails || coalesce('[C4c unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:282 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.chat_post(v_ch_priv, 'let me in');
    fails := fails || coalesce('[C4d non-member posted in a private channel] ', '[helpdesk_chat_kb_regression.sql:285 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    perform public.chat_join(v_ch_priv);
    fails := fails || coalesce('[C4e non-member joined a private channel] ', '[helpdesk_chat_kb_regression.sql:289 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    perform public.chat_add_members(v_ch_priv, array[v_w2]);
    fails := fails || coalesce('[C4f non-member added themselves to a private channel] ', '[helpdesk_chat_kb_regression.sql:293 failure (message had a NULL part)]');
  exception when others then null; end;
  if jsonb_array_length(public.chat_messages(v_ch_gen, null, 50)) is distinct from 1 then fails := fails || coalesce('[C4g team member can''t read #general] ', '[helpdesk_chat_kb_regression.sql:295 failure (message had a NULL part)]'); end if;

  -- participant / family / auditor / viewer see nothing
  foreach v_s in array array[v_part::text, v_fam::text, v_aud::text, v_viewer::text] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_s, 'role', 'authenticated')::text, true);
    begin
      perform public.chat_overview();
      fails := fails || coalesce('[C5 non-team ' || v_s || ' opened chat] ', '[helpdesk_chat_kb_regression.sql:302 failure (message had a NULL part)]');
    exception when others then null; end;
    select count(*) into v_n from public.channel_messages;
    if v_n <> 0 then fails := fails || coalesce('[C5b non-team reads channel messages] ', '[helpdesk_chat_kb_regression.sql:305 failure (message had a NULL part)]'); end if;
    select count(*) into v_n from public.channels;
    if v_n <> 0 then fails := fails || coalesce('[C5c non-team sees channels] ', '[helpdesk_chat_kb_regression.sql:307 failure (message had a NULL part)]'); end if;
    select count(*) into v_n from public.channel_members;
    if v_n <> 0 then fails := fails || coalesce('[C5d non-team sees channel members] ', '[helpdesk_chat_kb_regression.sql:309 failure (message had a NULL part)]'); end if;
  end loop;
  perform set_config('role', 'postgres', true); reset role;
  if exists (select 1 from public.channel_members where channel_id = v_ch_priv and user_id = v_part) then
    fails := fails || coalesce('[C5e participant was added to a team channel] ', '[helpdesk_chat_kb_regression.sql:313 failure (message had a NULL part)]');
  end if;

  -- DMs
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  perform public.chat_dm_send(v_mgr, 'Can I swap Friday?');
  begin
    perform public.chat_dm_send(v_part, 'hi');
    fails := fails || coalesce('[C6 DM to a participant] ', '[helpdesk_chat_kb_regression.sql:322 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'person_not_found' then fails := fails || coalesce('[C6 unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:323 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.chat_dm_send(v_mgr_b, 'hi');
    fails := fails || coalesce('[C6b DM across tenants] ', '[helpdesk_chat_kb_regression.sql:326 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'person_not_found' then fails := fails || coalesce('[C6b unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:327 failure (message had a NULL part)]'); end if; end;
  begin
    insert into public.direct_messages (tenant_id, sender_id, recipient_id, body) values (v_a, v_w1, v_mgr_b, 'direct');
    fails := fails || coalesce('[C6c direct DM insert allowed] ', '[helpdesk_chat_kb_regression.sql:330 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w2, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.direct_messages;
  if v_n <> 0 then fails := fails || coalesce('[C6d third party reads a DM] ', '[helpdesk_chat_kb_regression.sql:334 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.chat_dm_thread(v_w1, null, 50)) is distinct from 1 then fails := fails || coalesce('[C6e recipient can''t read the DM] ', '[helpdesk_chat_kb_regression.sql:336 failure (message had a NULL part)]'); end if;
  if (public.chat_dm_mark_read(v_w1)->>'marked')::int is distinct from 1 then fails := fails || coalesce('[C6f mark read] ', '[helpdesk_chat_kb_regression.sql:337 failure (message had a NULL part)]'); end if;

  -- other tenant
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.channels where tenant_id = v_a;
  if v_n <> 0 then fails := fails || coalesce('[C7 other tenant sees channels] ', '[helpdesk_chat_kb_regression.sql:342 failure (message had a NULL part)]'); end if;
  begin
    perform public.chat_messages(v_ch_gen, null, 50);
    fails := fails || coalesce('[C7b other tenant read #general] ', '[helpdesk_chat_kb_regression.sql:345 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    perform public.chat_post(v_ch_gen, 'x');
    fails := fails || coalesce('[C7c other tenant posted] ', '[helpdesk_chat_kb_regression.sql:349 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- K: knowledge base
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.kb_library();
    fails := fails || coalesce('[K1 KB with the module off] ', '[helpdesk_chat_kb_regression.sql:360 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'knowledge_not_enabled' then fails := fails || coalesce('[K1 unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:361 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_a, 'knowledge', true), (v_b, 'knowledge', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  begin
    perform public.kb_save(null, 'Worker wrote this', 'body', 'General', 'team', false);
    fails := fails || coalesce('[K2 worker wrote an article] ', '[helpdesk_chat_kb_regression.sql:370 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[K2 unexpected: ' || sqlerrm || '] ', '[helpdesk_chat_kb_regression.sql:371 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_art := (public.kb_save(null, 'Medication handling', 'Always check the chart first.', 'Medication', 'team', true)->>'id')::uuid;
  v_art_mgr := (public.kb_save(null, 'Disciplinary process', 'Managers only.', 'HR', 'managers', false)->>'id')::uuid;
  perform public.kb_set_status(v_art_mgr, 'published');
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.kb_library()->'articles') is distinct from 0 then fails := fails || coalesce('[K3 worker sees a draft or a managers-only article] ', '[helpdesk_chat_kb_regression.sql:377 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.kb_articles;
  if v_n <> 0 then fails := fails || coalesce('[K3b worker direct-selects hidden articles] ', '[helpdesk_chat_kb_regression.sql:379 failure (message had a NULL part)]'); end if;
  begin
    perform public.kb_acknowledge(v_art);
    fails := fails || coalesce('[K3c confirmed a draft] ', '[helpdesk_chat_kb_regression.sql:382 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.kb_set_status(v_art, 'published');
  if coalesce((v_j->>'notified')::int, 0) < 2 then fails := fails || coalesce('[K4 readers not asked to confirm: ' || (v_j->>'notified') || '] ', '[helpdesk_chat_kb_regression.sql:386 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_j := public.kb_library();
  if jsonb_array_length(v_j->'articles') is distinct from 1 then fails := fails || coalesce('[K4b worker does not see exactly the published team article] ', '[helpdesk_chat_kb_regression.sql:389 failure (message had a NULL part)]'); end if;
  perform public.kb_acknowledge(v_art);
  if (public.kb_library()->'articles'->0->>'my_ack_at') is null then fails := fails || coalesce('[K4c confirmation not recorded] ', '[helpdesk_chat_kb_regression.sql:391 failure (message had a NULL part)]'); end if;
  begin
    insert into public.kb_acknowledgements (tenant_id, article_id, version, user_id) values (v_a, v_art, 1, v_w2);
    fails := fails || coalesce('[K4d direct confirmation insert for someone else] ', '[helpdesk_chat_kb_regression.sql:394 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    perform public.kb_ack_report(v_art);
    fails := fails || coalesce('[K4e worker read the confirmation report] ', '[helpdesk_chat_kb_regression.sql:398 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.kb_ack_report(v_art);
  select count(*) into v_n from jsonb_array_elements(v_j->'people') p where p->>'acknowledged_at' is not null;
  if v_n <> 1 then fails := fails || coalesce('[K5 report confirmations ' || v_n || '] ', '[helpdesk_chat_kb_regression.sql:403 failure (message had a NULL part)]'); end if;
  if (v_j->'people')::text like '%HD Participant%' then fails := fails || coalesce('[K5b participant counted as a reader] ', '[helpdesk_chat_kb_regression.sql:404 failure (message had a NULL part)]'); end if;
  -- K6 editing a published article asks again
  v_j := public.kb_save(v_art, 'Medication handling', 'Always check the chart first. Then sign.', 'Medication', 'team', true);
  if (v_j->>'version')::int is distinct from 2 then fails := fails || coalesce('[K6 version not bumped] ', '[helpdesk_chat_kb_regression.sql:407 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  if (public.kb_library()->'articles'->0->>'my_ack_at') is not null then fails := fails || coalesce('[K6b old confirmation counted for the new version] ', '[helpdesk_chat_kb_regression.sql:409 failure (message had a NULL part)]'); end if;
  -- viewers read; participants, family, auditors and other tenants don't
  perform set_config('request.jwt.claims', json_build_object('sub', v_viewer, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.kb_library()->'articles') is distinct from 1 then fails := fails || coalesce('[K7 viewer can''t read the published article] ', '[helpdesk_chat_kb_regression.sql:412 failure (message had a NULL part)]'); end if;
  foreach v_s in array array[v_part::text, v_fam::text, v_aud::text, v_mgr_b::text] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_s, 'role', 'authenticated')::text, true);
    select count(*) into v_n from public.kb_articles where tenant_id = v_a;
    if v_n <> 0 then fails := fails || coalesce('[K7b ' || v_s || ' reads tenant A articles] ', '[helpdesk_chat_kb_regression.sql:416 failure (message had a NULL part)]'); end if;
    if v_s <> v_mgr_b::text then
      begin
        perform public.kb_library();
        fails := fails || coalesce('[K7c ' || v_s || ' opened the library] ', '[helpdesk_chat_kb_regression.sql:420 failure (message had a NULL part)]');
      exception when others then null; end;
    end if;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin
    perform public.kb_set_status(v_art, 'archived');
    fails := fails || coalesce('[K7d other tenant archived an article] ', '[helpdesk_chat_kb_regression.sql:427 failure (message had a NULL part)]');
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
  if v_s is not null then fails := fails || coalesce('[V1 search_path not pinned: ' || v_s || '] ', '[helpdesk_chat_kb_regression.sql:440 failure (message had a NULL part)]'); end if;
  select string_agg(p.proname, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('helpdesk_raise', 'helpdesk_reply', 'helpdesk_update', 'helpdesk_post', 'helpdesk_log',
                       'chat_overview', 'chat_create_channel', 'chat_join', 'chat_leave', 'chat_add_members', 'chat_archive_channel',
                       'chat_post', 'chat_mark_read', 'chat_dm_send', 'chat_dm_mark_read',
                       'kb_save', 'kb_set_status', 'kb_acknowledge', '_kb_notify_readers');
  if v_s is not null then fails := fails || coalesce('[V2 writer not VOLATILE: ' || v_s || '] ', '[helpdesk_chat_kb_regression.sql:448 failure (message had a NULL part)]'); end if;
  select string_agg(t, ', ') into v_s
    from unnest(array['helpdesk_tickets', 'helpdesk_ticket_messages', 'kb_articles', 'kb_acknowledgements']) t
   where not exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and tgname = 'trg_auditor_read_only');
  if v_s is not null then fails := fails || coalesce('[V3 missing auditor write block: ' || v_s || '] ', '[helpdesk_chat_kb_regression.sql:452 failure (message had a NULL part)]'); end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and (p.proname like 'helpdesk\_%' or p.proname like 'chat\_%' or p.proname like 'kb\_%' or p.proname like '\_helpdesk\_%'
          or p.proname like '\_chat\_%' or p.proname like '\_kb\_%')
     and has_function_privilege('anon', p.oid, 'execute');
  if v_s is not null then fails := fails || coalesce('[V4 anon can execute: ' || v_s || '] ', '[helpdesk_chat_kb_regression.sql:459 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'HELPDESK / CHAT / KB REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'helpdesk / chat / kb regression: all checks passed';
end $$;

rollback;
