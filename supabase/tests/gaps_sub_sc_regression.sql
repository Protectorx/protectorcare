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
  if v_thread2 is distinct from v_thread then fails := fails || '[C1 second thread created] '; end if;
  -- C2: a client without a portal login cannot be messaged
  begin
    perform public.start_subcontractor_client_thread(v_mirror2, 'hello');
    fails := fails || '[C2 no-login client messaged] ';
  exception when others then if sqlerrm <> 'client_has_no_login' then fails := fails || '[C2 unexpected: ' || sqlerrm || '] '; end if; end;
  -- C3: the thread shows as a client conversation in the subcontractor's list
  select t.from_kind into v_s from public.get_my_subcontractor_threads() t where t.id = v_thread;
  if v_s is distinct from 'client' then fails := fails || '[C3 kind ' || coalesce(v_s, 'null') || '] '; end if;
  -- C4: another subcontractor cannot message this client (not its mirror)
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.start_subcontractor_client_thread(v_mirror, 'hello');
    fails := fails || '[C4 other sub messaged the client] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[C4 unexpected: ' || sqlerrm || '] '; end if; end;
  -- C5: PRTCAS staff (not a subcontractor) cannot use it
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.start_subcontractor_client_thread(v_mirror, 'hello');
    fails := fails || '[C5 PRTCAS used the subcontractor RPC] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[C5 unexpected: ' || sqlerrm || '] '; end if; end;

  -- P1: the participant sees it in the phone portal, from GreenLeaf Gardens, 2 unread
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_messages();
  if jsonb_array_length(v_j->'other_threads') <> 1 or (v_j->'other_threads'->0->>'with') <> 'GreenLeaf Gardens'
     or (v_j->'other_threads'->0->>'unread')::int <> 2 or jsonb_array_length(v_j->'other_threads'->0->'messages') <> 2 then
    fails := fails || '[P1 ' || coalesce((v_j->'other_threads')::text, 'null') || '] ';
  end if;
  perform public.mportal_mark_sub_thread_read(v_thread);
  v_j := public.mportal_messages();
  if (v_j->'other_threads'->0->>'unread')::int <> 0 then fails := fails || '[P1b still unread] '; end if;
  -- P2: the participant replies; the subcontractor sees it unread
  perform public.mportal_send_sub_message(v_thread, 'Yes, 10 is fine.');
  -- one transaction = one now(): move the reply a second later so ordering / unread are observable
  perform set_config('role', 'postgres', true); reset role;
  update public.secure_messages set created_at = now() + interval '1 second' where thread_id = v_thread and sender_id = v_part;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  select t.unread || '|' || t.last_message into v_s from public.get_my_subcontractor_threads() t where t.id = v_thread;
  if v_s is distinct from '1|Yes, 10 is fine.' then fails := fails || '[P2 ' || coalesce(v_s, 'null') || '] '; end if;
  -- P3: another participant cannot read or post to it
  perform set_config('role', 'postgres', true); reset role;
  update public.clients set user_id = v_part2 where id = v_p2;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_part2, 'role', 'authenticated')::text, true);
  begin
    perform public.mportal_send_sub_message(v_thread, 'intruder');
    fails := fails || '[P3a other participant posted] ';
  exception when others then if sqlerrm <> 'not_a_participant' then fails := fails || '[P3a unexpected: ' || sqlerrm || '] '; end if; end;
  v_j := public.mportal_messages();
  if jsonb_array_length(v_j->'other_threads') <> 0 then fails := fails || '[P3b other participant sees thread] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  update public.clients set user_id = null where id = v_p2;

  -- ═══ G18 worker app ═══
  insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id) values (v_t, 'Wendy Worker', true, current_date - 100, v_wk) returning id into v_emp;
  insert into public.worker_mobile_credentials (tenant_id, employee_id, pin_hash) values (v_t, v_emp, 'x');
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash) values (v_t, v_emp, encode(digest('tok-1', 'sha256'), 'hex'));
  select count(*) into v_n from public.worker_mobile_validate_session('tok-1');
  if v_n <> 1 then fails := fails || '[W0 session not valid before] '; end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_wk, 'role', 'authenticated')::text, true);
  begin
    perform public.set_portal_access('worker_app', v_emp, 'suspend');
    fails := fails || '[W1 worker suspended themself] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[W1 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.set_portal_access('worker_app', v_emp, 'suspend');
    fails := fails || '[W2 other tenant suspended] ';
  exception when others then if sqlerrm <> 'not_found' then fails := fails || '[W2 unexpected: ' || sqlerrm || '] '; end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_s := public.set_portal_access('worker_app', v_emp, 'suspend', 'Investigation');
  if v_s <> 'suspended' then fails := fails || '[W3 ' || v_s || '] '; end if;
  select a.suspended::text || '|' || a.has_pin::text into v_s from public.portal_worker_app_status() a where a.employee_id = v_emp;
  if v_s is distinct from 'true|true' then fails := fails || '[W3b status ' || coalesce(v_s, 'null') || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.worker_mobile_validate_session('tok-1');
  if v_n <> 0 then fails := fails || '[W4 suspended session still valid] '; end if;
  begin
    insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash) values (v_t, v_emp, encode(digest('tok-2', 'sha256'), 'hex'));
    fails := fails || '[W5 session issued while suspended] ';
  exception when others then if sqlerrm <> 'worker_app_suspended' then fails := fails || '[W5 unexpected: ' || sqlerrm || '] '; end if; end;
  select is_active into v_b from public.employees where id = v_emp;
  if v_b is distinct from true then fails := fails || '[W6 employee deactivated] '; end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_s := public.set_portal_access('worker_app', v_emp, 'reactivate');
  if v_s <> 'reactivated' then fails := fails || '[W7 ' || v_s || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash) values (v_t, v_emp, encode(digest('tok-3', 'sha256'), 'hex'));
  select count(*) into v_n from public.worker_mobile_validate_session('tok-3');
  if v_n <> 1 then fails := fails || '[W8 reactivated session refused] '; end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_s := public.set_portal_access('worker_app', v_emp, 'remove');
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.worker_mobile_credentials where employee_id = v_emp;
  if v_s <> 'removed' or v_n <> 0 then fails := fails || '[W9 remove ' || v_s || '/' || v_n || '] '; end if;
  select count(*) into v_n from public.worker_mobile_validate_session('tok-3');
  if v_n <> 0 then fails := fails || '[W9b session survives removal] '; end if;
  select is_active into v_b from public.employees where id = v_emp;
  if v_b is distinct from true then fails := fails || '[W9c employee deactivated by remove] '; end if;

  -- ═══ G18 client portal ═══
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_s := public.set_portal_access('client_portal', v_p, 'suspend');
  if v_s <> 'suspended' then fails := fails || '[K1 ' || v_s || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.clients where id = v_p;
  if v_n <> 0 then fails := fails || '[K2 suspended participant reads own record] '; end if;
  begin
    perform public.mportal_messages();
    fails := fails || '[K3 phone portal still recognises them] ';
  exception when others then if sqlerrm <> 'not_a_portal_user' then fails := fails || '[K3 unexpected: ' || sqlerrm || '] '; end if; end;
  if public.claim_client_access() is not null then fails := fails || '[K4 claim re-linked while suspended] '; end if;
  -- K4b: a suspended client cannot be messaged by a subcontractor
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  begin
    perform public.start_subcontractor_client_thread(v_mirror, 'hello');
    fails := fails || '[K4b suspended client messaged] ';
  exception when others then if sqlerrm <> 'client_portal_suspended' then fails := fails || '[K4b unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  select banned_until is not null into v_b from auth.users where id = v_part;
  if v_b is distinct from true then fails := fails || '[K5 portal-only login not banned] '; end if;
  select status into v_s from public.clients where id = v_p;
  if v_s is distinct from 'active' then fails := fails || '[K6 client status changed ' || coalesce(v_s, 'null') || '] '; end if;
  -- K7: staff still read the client (the restrictive policy only hides it from its own login)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.clients where id = v_p;
  if v_n <> 1 then fails := fails || '[K7 staff lost the client] '; end if;
  v_s := public.set_portal_access('client_portal', v_p, 'reactivate');
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.clients where id = v_p;
  if v_s <> 'reactivated' or v_n <> 1 then fails := fails || '[K8 reactivate ' || v_s || '/' || v_n || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  select banned_until is null into v_b from auth.users where id = v_part;
  if v_b is distinct from true then fails := fails || '[K8b ban not lifted] '; end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_s := public.set_portal_access('client_portal', v_p, 'remove');
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  if public.claim_client_access() is not null then fails := fails || '[K9 removed login re-linked by email] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  select (user_id is null)::text || '|' || status into v_s from public.clients where id = v_p;
  if v_s is distinct from 'true|active' then fails := fails || '[K10 remove ' || coalesce(v_s, 'null') || '] '; end if;
  -- K11: suspending a client without a login is refused
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.set_portal_access('client_portal', v_p, 'suspend');
    fails := fails || '[K11 suspended a client without a login] ';
  exception when others then if sqlerrm <> 'no_portal_login' then fails := fails || '[K11 unexpected: ' || sqlerrm || '] '; end if; end;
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
  if v_n <> 1 then fails := fails || '[M1 overview ' || coalesce(v_j::text, 'null') || '] '; end if;
  -- M2: the caller's identity is restored after the call
  if current_setting('request.jwt.claims', true) is distinct from '{"role":"anon"}' then fails := fails || '[M2 claims not restored: ' || coalesce(current_setting('request.jwt.claims', true), 'null') || '] '; end if;
  -- M3: post to #general and read it back as mine; DM a manager
  select (c->>'id')::uuid into v_thread from jsonb_array_elements(v_j->'channels') c where c->>'name' = 'general';
  perform public.worker_mobile_chat_join('tok-g16', v_thread);
  perform public.worker_mobile_chat_post('tok-g16', v_thread, 'Running 5 min late');
  v_j := public.worker_mobile_chat_messages('tok-g16', v_thread);
  if jsonb_array_length(v_j) <> 1 or (v_j->0->>'mine')::boolean is distinct from true or v_j->0->>'author' <> 'Wendy Worker' then fails := fails || '[M3 ' || v_j::text || '] '; end if;
  perform public.worker_mobile_chat_dm_send('tok-g16', v_mgr, 'Can I swap Friday?');
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.direct_messages where sender_id = v_wk and recipient_id = v_mgr;
  if v_n <> 1 then fails := fails || '[M3b DM not stored] '; end if;
  -- M4: knowledge base — published team articles only; acknowledgement recorded as the worker
  perform set_config('role', 'anon', true);
  v_j := public.worker_mobile_kb_library('tok-g16');
  if jsonb_array_length(v_j->'articles') <> 1 or v_j->'articles'->0->>'title' <> 'Manual handling' then fails := fails || '[M4 ' || (v_j->'articles')::text || '] '; end if;
  perform public.worker_mobile_kb_acknowledge('tok-g16', v_id);
  v_j := public.worker_mobile_kb_library('tok-g16');
  if v_j->'articles'->0->>'my_ack_at' is null then fails := fails || '[M4b not acknowledged] '; end if;
  -- M5: a bad session is refused
  begin
    perform public.worker_mobile_chat_overview('nope');
    fails := fails || '[M5 bad session accepted] ';
  exception when others then if sqlerrm not like '%Invalid or expired session%' then fails := fails || '[M5 unexpected: ' || sqlerrm || '] '; end if; end;
  -- M6: a read-only viewer is not on the team (owner decision)
  perform set_config('role', 'postgres', true); reset role;
  insert into public.user_roles (user_id, role) values (v_wk, 'viewer') on conflict do nothing;
  perform set_config('role', 'anon', true);
  begin
    perform public.worker_mobile_chat_overview('tok-g16');
    fails := fails || '[M6 viewer reached team chat] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[M6 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  delete from public.user_roles where user_id = v_wk and role = 'viewer';
  -- M7: a suspended worker app is refused
  insert into public.portal_access_suspensions (tenant_id, kind, employee_id, suspended_by) values (v_t, 'worker_app', v_emp, v_mgr);
  perform set_config('role', 'anon', true);
  begin
    perform public.worker_mobile_chat_overview('tok-g16');
    fails := fails || '[M7 suspended worker reached chat] ';
  exception when others then if sqlerrm not like '%Invalid or expired session%' then fails := fails || '[M7 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;

  -- T1: new tables carry the auditor write block; VOLATILE guard for worker-session functions holds
  select count(*) into v_n from public._tables_missing_auditor_write_trigger() t where t.tablename = 'portal_access_suspensions';
  if v_n <> 0 then fails := fails || '[T1 auditor block missing] '; end if;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.provolatile in ('s', 'i')
     and (p.prosrc like '%worker_mobile_validate_session%' or p.prosrc like '%_worker_mobile_user%');
  if v_n <> 0 then fails := fails || '[T2 ' || v_n || ' STABLE worker-session functions] '; end if;

  if fails <> '' then raise exception 'GAPS SUB/SC REGRESSION FAILED: %', fails; end if;
  raise notice 'gaps sub/sc regression: all checks passed';
end $$;

rollback;
