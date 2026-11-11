-- G13 (20261002020200): a subcontractor messages its own clients' portal logins, the participant
-- reads and replies in the phone portal. G18 (20261002020400): suspend / remove worker-app and
-- client-portal access without touching the employee / client record, enforced server-side.
-- G16 (20261002020500): Team Chat and the Knowledge Base through worker_mobile_* session wrappers.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t1 uuid; v_t2 uuid; v_p uuid; v_p2 uuid; v_pr uuid; v_pr2 uuid; v_e uuid; v_e2 uuid;
  v_own uuid; v_mgr uuid; v_x uuid; v_part uuid; v_part2 uuid; v_wk uuid; v_emp uuid; v_mirror uuid; v_mirror2 uuid;
  v_thread uuid; v_thread2 uuid; v_n int; v_s text; v_j jsonb; v_b boolean; v_id uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('GS PRTCAS', 'gs-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  -- BR-1 (20261002020600): only the PRTCAS platform tenant may hold subcontractors — this scratch
  -- umbrella plays PRTCAS for the length of the (rolled-back) transaction.
  update public.tenants set is_platform = false where is_platform and id <> v_t;
  update public.tenants set is_platform = true where id = v_t;
  insert into public.tenants (name, slug, plan) values ('GS GreenLeaf', 'gsg-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t1;
  insert into public.tenants (name, slug, plan) values ('GS Other', 'gso-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t2;
  v_own := gen_random_uuid(); v_mgr := gen_random_uuid(); v_x := gen_random_uuid(); v_part := gen_random_uuid(); v_part2 := gen_random_uuid(); v_wk := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'gs-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_own, v_mgr, v_x, v_part, v_part2, v_wk]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_own, v_t1, 'Priya Green'), (v_mgr, v_t, 'Sam Riley'), (v_x, v_t2, 'Other Owner'), (v_wk, v_t, 'Wendy Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.profiles (id, full_name) values (v_part, 'Margaret Hale'), (v_part2, 'June Okafor')
    on conflict (id) do update set tenant_id = null, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_own, 'company_admin'), (v_mgr, 'manager'), (v_x, 'company_admin'),
    (v_part, 'client'), (v_part2, 'client'), (v_wk, 'employee') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, user_id, email) values (v_t, 'Margaret Hale', 'aged_care', 'active', v_part, (select email from auth.users where id = v_part)) returning id into v_p;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Robert Ellis', 'ndis', 'active') returning id into v_p2;
  insert into ndis.providers (entity_name) values ('GreenLeaf') returning id into v_pr;
  insert into ndis.providers (entity_name) values ('Other') returning id into v_pr2;
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status, provider_id, own_tenant_id)
  values (v_t, 'provider', 'GreenLeaf Pty Ltd', 'GreenLeaf Gardens', 'active', v_pr, v_t1) returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, provider_id, own_tenant_id)
  values (v_t, 'provider', 'Other Pty Ltd', 'active', v_pr2, v_t2) returning id into v_e2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_own, 'owner', true), (v_e2, v_x, 'owner', true);
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_pr, v_p, 'active'), (v_pr, v_p2, 'active');
  select id into v_mirror from public.clients where tenant_id = v_t1 and source_participant_id = v_p;
  select id into v_mirror2 from public.clients where tenant_id = v_t1 and source_participant_id = v_p2;

  -- ═══ G13 ═══
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  v_thread := public.start_subcontractor_client_thread(v_mirror, 'Hi Margaret — Thursday''s visit moves to 10am.');
  -- C1: a reused thread for the same client
  v_thread2 := public.start_subcontractor_client_thread(v_mirror, 'Does that suit?');
  if v_thread2 is distinct from v_thread then fails := fails || coalesce('[C1 second thread created] ', '[gaps_sub_sc_regression.sql:54 failure (message had a NULL part)]'); end if;
  -- C2: a client without a portal login cannot be messaged
  begin
    perform public.start_subcontractor_client_thread(v_mirror2, 'hello');
    fails := fails || coalesce('[C2 no-login client messaged] ', '[gaps_sub_sc_regression.sql:58 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'client_has_no_login' then fails := fails || coalesce('[C2 unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:59 failure (message had a NULL part)]'); end if; end;
  -- C3: the thread shows as a client conversation in the subcontractor's list
  select t.from_kind into v_s from public.get_my_subcontractor_threads() t where t.id = v_thread;
  if v_s is distinct from 'client' then fails := fails || coalesce('[C3 kind ' || coalesce(v_s, 'null') || '] ', '[gaps_sub_sc_regression.sql:62 failure (message had a NULL part)]'); end if;
  -- C4: another subcontractor cannot message this client (not its mirror)
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.start_subcontractor_client_thread(v_mirror, 'hello');
    fails := fails || coalesce('[C4 other sub messaged the client] ', '[gaps_sub_sc_regression.sql:67 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[C4 unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:68 failure (message had a NULL part)]'); end if; end;
  -- C5: PRTCAS staff (not a subcontractor) cannot use it
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.start_subcontractor_client_thread(v_mirror, 'hello');
    fails := fails || coalesce('[C5 PRTCAS used the subcontractor RPC] ', '[gaps_sub_sc_regression.sql:73 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[C5 unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:74 failure (message had a NULL part)]'); end if; end;

  -- P1: the participant sees it in the phone portal, from GreenLeaf Gardens, 2 unread
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_messages();
  if jsonb_array_length(v_j->'other_threads') is distinct from 1 or (v_j->'other_threads'->0->>'with') is distinct from 'GreenLeaf Gardens'
     or (v_j->'other_threads'->0->>'unread')::int is distinct from 2 or jsonb_array_length(v_j->'other_threads'->0->'messages') is distinct from 2 then
    fails := fails || coalesce('[P1 ' || coalesce((v_j->'other_threads')::text, 'null') || '] ', '[gaps_sub_sc_regression.sql:81 failure (message had a NULL part)]');
  end if;
  perform public.mportal_mark_sub_thread_read(v_thread);
  v_j := public.mportal_messages();
  if (v_j->'other_threads'->0->>'unread')::int is distinct from 0 then fails := fails || coalesce('[P1b still unread] ', '[gaps_sub_sc_regression.sql:85 failure (message had a NULL part)]'); end if;
  -- P2: the participant replies; the subcontractor sees it unread
  perform public.mportal_send_sub_message(v_thread, 'Yes, 10 is fine.');
  -- one transaction = one now(): move the reply a second later so ordering / unread are observable
  perform set_config('role', 'postgres', true); reset role;
  update public.secure_messages set created_at = now() + interval '1 second' where thread_id = v_thread and sender_id = v_part;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  select t.unread || '|' || t.last_message into v_s from public.get_my_subcontractor_threads() t where t.id = v_thread;
  if v_s is distinct from '1|Yes, 10 is fine.' then fails := fails || coalesce('[P2 ' || coalesce(v_s, 'null') || '] ', '[gaps_sub_sc_regression.sql:94 failure (message had a NULL part)]'); end if;
  -- P3: another participant cannot read or post to it
  perform set_config('role', 'postgres', true); reset role;
  update public.clients set user_id = v_part2 where id = v_p2;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_part2, 'role', 'authenticated')::text, true);
  begin
    perform public.mportal_send_sub_message(v_thread, 'intruder');
    fails := fails || coalesce('[P3a other participant posted] ', '[gaps_sub_sc_regression.sql:102 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_participant' then fails := fails || coalesce('[P3a unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:103 failure (message had a NULL part)]'); end if; end;
  v_j := public.mportal_messages();
  if jsonb_array_length(v_j->'other_threads') is distinct from 0 then fails := fails || coalesce('[P3b other participant sees thread] ', '[gaps_sub_sc_regression.sql:105 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  update public.clients set user_id = null where id = v_p2;

  -- ═══ G18 worker app ═══
  insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id) values (v_t, 'Wendy Worker', true, current_date - 100, v_wk) returning id into v_emp;
  insert into public.worker_mobile_credentials (tenant_id, employee_id, pin_hash) values (v_t, v_emp, 'x');
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash) values (v_t, v_emp, encode(digest('tok-1', 'sha256'), 'hex'));
  select count(*) into v_n from public.worker_mobile_validate_session('tok-1');
  if v_n <> 1 then fails := fails || coalesce('[W0 session not valid before] ', '[gaps_sub_sc_regression.sql:114 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_wk, 'role', 'authenticated')::text, true);
  begin
    perform public.set_portal_access('worker_app', v_emp, 'suspend');
    fails := fails || coalesce('[W1 worker suspended themself] ', '[gaps_sub_sc_regression.sql:120 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[W1 unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:121 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.set_portal_access('worker_app', v_emp, 'suspend');
    fails := fails || coalesce('[W2 other tenant suspended] ', '[gaps_sub_sc_regression.sql:125 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_found' then fails := fails || coalesce('[W2 unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:126 failure (message had a NULL part)]'); end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_s := public.set_portal_access('worker_app', v_emp, 'suspend', 'Investigation');
  if v_s is distinct from 'suspended' then fails := fails || coalesce('[W3 ' || v_s || '] ', '[gaps_sub_sc_regression.sql:130 failure (message had a NULL part)]'); end if;
  select a.suspended::text || '|' || a.has_pin::text into v_s from public.portal_worker_app_status() a where a.employee_id = v_emp;
  if v_s is distinct from 'true|true' then fails := fails || coalesce('[W3b status ' || coalesce(v_s, 'null') || '] ', '[gaps_sub_sc_regression.sql:132 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.worker_mobile_validate_session('tok-1');
  if v_n <> 0 then fails := fails || coalesce('[W4 suspended session still valid] ', '[gaps_sub_sc_regression.sql:135 failure (message had a NULL part)]'); end if;
  begin
    insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash) values (v_t, v_emp, encode(digest('tok-2', 'sha256'), 'hex'));
    fails := fails || coalesce('[W5 session issued while suspended] ', '[gaps_sub_sc_regression.sql:138 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'worker_app_suspended' then fails := fails || coalesce('[W5 unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:139 failure (message had a NULL part)]'); end if; end;
  select is_active into v_b from public.employees where id = v_emp;
  if v_b is distinct from true then fails := fails || coalesce('[W6 employee deactivated] ', '[gaps_sub_sc_regression.sql:141 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_s := public.set_portal_access('worker_app', v_emp, 'reactivate');
  if v_s is distinct from 'reactivated' then fails := fails || coalesce('[W7 ' || v_s || '] ', '[gaps_sub_sc_regression.sql:146 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash) values (v_t, v_emp, encode(digest('tok-3', 'sha256'), 'hex'));
  select count(*) into v_n from public.worker_mobile_validate_session('tok-3');
  if v_n <> 1 then fails := fails || coalesce('[W8 reactivated session refused] ', '[gaps_sub_sc_regression.sql:150 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_s := public.set_portal_access('worker_app', v_emp, 'remove');
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.worker_mobile_credentials where employee_id = v_emp;
  if v_s is distinct from 'removed' or v_n is distinct from 0 then fails := fails || coalesce('[W9 remove ' || v_s || '/' || v_n || '] ', '[gaps_sub_sc_regression.sql:157 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.worker_mobile_validate_session('tok-3');
  if v_n <> 0 then fails := fails || coalesce('[W9b session survives removal] ', '[gaps_sub_sc_regression.sql:159 failure (message had a NULL part)]'); end if;
  select is_active into v_b from public.employees where id = v_emp;
  if v_b is distinct from true then fails := fails || coalesce('[W9c employee deactivated by remove] ', '[gaps_sub_sc_regression.sql:161 failure (message had a NULL part)]'); end if;

  -- ═══ G18 client portal ═══
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_s := public.set_portal_access('client_portal', v_p, 'suspend');
  if v_s is distinct from 'suspended' then fails := fails || coalesce('[K1 ' || v_s || '] ', '[gaps_sub_sc_regression.sql:167 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.clients where id = v_p;
  if v_n <> 0 then fails := fails || coalesce('[K2 suspended participant reads own record] ', '[gaps_sub_sc_regression.sql:170 failure (message had a NULL part)]'); end if;
  begin
    perform public.mportal_messages();
    fails := fails || coalesce('[K3 phone portal still recognises them] ', '[gaps_sub_sc_regression.sql:173 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_portal_user' then fails := fails || coalesce('[K3 unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:174 failure (message had a NULL part)]'); end if; end;
  if public.claim_client_access() is not null then fails := fails || coalesce('[K4 claim re-linked while suspended] ', '[gaps_sub_sc_regression.sql:175 failure (message had a NULL part)]'); end if;
  -- K4b: a suspended client cannot be messaged by a subcontractor
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  begin
    perform public.start_subcontractor_client_thread(v_mirror, 'hello');
    fails := fails || coalesce('[K4b suspended client messaged] ', '[gaps_sub_sc_regression.sql:180 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'client_portal_suspended' then fails := fails || coalesce('[K4b unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:181 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  select banned_until is not null into v_b from auth.users where id = v_part;
  if v_b is distinct from true then fails := fails || coalesce('[K5 portal-only login not banned] ', '[gaps_sub_sc_regression.sql:184 failure (message had a NULL part)]'); end if;
  select status into v_s from public.clients where id = v_p;
  if v_s is distinct from 'active' then fails := fails || coalesce('[K6 client status changed ' || coalesce(v_s, 'null') || '] ', '[gaps_sub_sc_regression.sql:186 failure (message had a NULL part)]'); end if;
  -- K7: staff still read the client (the restrictive policy only hides it from its own login)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.clients where id = v_p;
  if v_n <> 1 then fails := fails || coalesce('[K7 staff lost the client] ', '[gaps_sub_sc_regression.sql:191 failure (message had a NULL part)]'); end if;
  v_s := public.set_portal_access('client_portal', v_p, 'reactivate');
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.clients where id = v_p;
  if v_s is distinct from 'reactivated' or v_n is distinct from 1 then fails := fails || coalesce('[K8 reactivate ' || v_s || '/' || v_n || '] ', '[gaps_sub_sc_regression.sql:195 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select banned_until is null into v_b from auth.users where id = v_part;
  if v_b is distinct from true then fails := fails || coalesce('[K8b ban not lifted] ', '[gaps_sub_sc_regression.sql:198 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_s := public.set_portal_access('client_portal', v_p, 'remove');
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  if public.claim_client_access() is not null then fails := fails || coalesce('[K9 removed login re-linked by email] ', '[gaps_sub_sc_regression.sql:204 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select (user_id is null)::text || '|' || status into v_s from public.clients where id = v_p;
  if v_s is distinct from 'true|active' then fails := fails || coalesce('[K10 remove ' || coalesce(v_s, 'null') || '] ', '[gaps_sub_sc_regression.sql:207 failure (message had a NULL part)]'); end if;
  -- K11: suspending a client without a login is refused
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.set_portal_access('client_portal', v_p, 'suspend');
    fails := fails || coalesce('[K11 suspended a client without a login] ', '[gaps_sub_sc_regression.sql:213 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'no_portal_login' then fails := fails || coalesce('[K11 unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:214 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ═══ G16 Team Chat + Knowledge Base on the worker phone app ═══
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_t, 'discuss', true), (v_t, 'knowledge', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;
  insert into public.kb_articles (tenant_id, title, body, category, audience, status, requires_ack, published_at)
  values (v_t, 'Manual handling', 'Bend your knees.', 'Safety', 'team', 'published', true, now()) returning id into v_id;
  insert into public.kb_articles (tenant_id, title, body, audience, status) values (v_t, 'Draft policy', 'x', 'team', 'draft');
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash) values (v_t, v_emp, encode(digest('tok-g16', 'sha256'), 'hex'));
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  v_j := public.worker_mobile_chat_overview('tok-g16');
  select count(*) into v_n from jsonb_array_elements(v_j->'channels') c where c->>'name' = 'general';
  if v_n <> 1 then fails := fails || coalesce('[M1 overview ' || coalesce(v_j::text, 'null') || '] ', '[gaps_sub_sc_regression.sql:228 failure (message had a NULL part)]'); end if;
  -- M2: the caller's identity is restored after the call
  if current_setting('request.jwt.claims', true) is distinct from '{"role":"anon"}' then fails := fails || coalesce('[M2 claims not restored: ' || coalesce(current_setting('request.jwt.claims', true), 'null') || '] ', '[gaps_sub_sc_regression.sql:230 failure (message had a NULL part)]'); end if;
  -- M3: post to #general and read it back as mine; DM a manager
  select (c->>'id')::uuid into v_thread from jsonb_array_elements(v_j->'channels') c where c->>'name' = 'general';
  perform public.worker_mobile_chat_join('tok-g16', v_thread);
  perform public.worker_mobile_chat_post('tok-g16', v_thread, 'Running 5 min late');
  v_j := public.worker_mobile_chat_messages('tok-g16', v_thread);
  if jsonb_array_length(v_j) is distinct from 1 or (v_j->0->>'mine')::boolean is distinct from true or v_j->0->>'author' is distinct from 'Wendy Worker' then fails := fails || coalesce('[M3 ' || v_j::text || '] ', '[gaps_sub_sc_regression.sql:236 failure (message had a NULL part)]'); end if;
  perform public.worker_mobile_chat_dm_send('tok-g16', v_mgr, 'Can I swap Friday?');
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.direct_messages where sender_id = v_wk and recipient_id = v_mgr;
  if v_n <> 1 then fails := fails || coalesce('[M3b DM not stored] ', '[gaps_sub_sc_regression.sql:240 failure (message had a NULL part)]'); end if;
  -- M4: knowledge base — published team articles only; acknowledgement recorded as the worker
  perform set_config('role', 'anon', true);
  v_j := public.worker_mobile_kb_library('tok-g16');
  if jsonb_array_length(v_j->'articles') is distinct from 1 or v_j->'articles'->0->>'title' is distinct from 'Manual handling' then fails := fails || coalesce('[M4 ' || (v_j->'articles')::text || '] ', '[gaps_sub_sc_regression.sql:244 failure (message had a NULL part)]'); end if;
  perform public.worker_mobile_kb_acknowledge('tok-g16', v_id);
  v_j := public.worker_mobile_kb_library('tok-g16');
  if v_j->'articles'->0->>'my_ack_at' is null then fails := fails || coalesce('[M4b not acknowledged] ', '[gaps_sub_sc_regression.sql:247 failure (message had a NULL part)]'); end if;
  -- M5: a bad session is refused
  begin
    perform public.worker_mobile_chat_overview('nope');
    fails := fails || coalesce('[M5 bad session accepted] ', '[gaps_sub_sc_regression.sql:251 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%Invalid or expired session%' then fails := fails || coalesce('[M5 unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:252 failure (message had a NULL part)]'); end if; end;
  -- M6: a read-only viewer is not on the team (owner decision)
  perform set_config('role', 'postgres', true); reset role;
  insert into public.user_roles (user_id, role) values (v_wk, 'viewer') on conflict do nothing;
  perform set_config('role', 'anon', true);
  begin
    perform public.worker_mobile_chat_overview('tok-g16');
    fails := fails || coalesce('[M6 viewer reached team chat] ', '[gaps_sub_sc_regression.sql:259 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[M6 unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:260 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  delete from public.user_roles where user_id = v_wk and role = 'viewer';
  -- M7: a suspended worker app is refused
  insert into public.portal_access_suspensions (tenant_id, kind, employee_id, suspended_by) values (v_t, 'worker_app', v_emp, v_mgr);
  perform set_config('role', 'anon', true);
  begin
    perform public.worker_mobile_chat_overview('tok-g16');
    fails := fails || coalesce('[M7 suspended worker reached chat] ', '[gaps_sub_sc_regression.sql:268 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%Invalid or expired session%' then fails := fails || coalesce('[M7 unexpected: ' || sqlerrm || '] ', '[gaps_sub_sc_regression.sql:269 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;

  -- T1: new tables carry the auditor write block; VOLATILE guard for worker-session functions holds
  select count(*) into v_n from public._tables_missing_auditor_write_trigger() t where t.tablename = 'portal_access_suspensions';
  if v_n <> 0 then fails := fails || coalesce('[T1 auditor block missing] ', '[gaps_sub_sc_regression.sql:274 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.provolatile in ('s', 'i')
     and (p.prosrc like '%worker_mobile_validate_session%' or p.prosrc like '%_worker_mobile_user%');
  if v_n <> 0 then fails := fails || coalesce('[T2 ' || v_n || ' STABLE worker-session functions] ', '[gaps_sub_sc_regression.sql:278 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'GAPS SUB/SC REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'gaps sub/sc regression: all checks passed';
end $$;

rollback;
